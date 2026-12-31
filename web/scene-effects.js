// Screen-bounded 3D volumes. Intersect each camera ray with both the
// effect and the actual opaque depth, before drawing the first-person hands.
// No particle state, readbacks or simulation steps when the playhead moves.
(function(root) {
  'use strict';
  const geo=typeof module==='object' && module.exports ? require('./scene-geometry.js') : root.SceneGeometry;
  const cos=Math.cos,sin=Math.sin;
  const count=32;
  function footprint(mesh,origin,radius,height) {
    const reach=new Float32Array(count);
    const eye=[origin.x,origin.y,origin.z+height];
    for (let i=0;i<count;i++) {
      const angle=i*2*Math.PI/count;
      reach[i]=geo.obstruction(mesh,eye,[cos(angle),sin(angle),0],radius);
    }
    return reach;
  }
  function bounds(camera,x,y,z,r) {
    const {eye,f,u, sx,sy}=camera;
    const dx=x-eye[0],dy=y-eye[1],dz=z-eye[2];
    const dot=a=>a[0]*dx+a[1]*dy+a[2]*dz;
    const d=dot(f);
    if (d+r<=camera.near) return null;
    const l=dot(camera.r),h=dot(u);
    if (Math.abs(l)>r+(d+r)/sx || Math.abs(h)>r+(d+r)/sy) return null;
    const lo=Math.max(d-r,camera.near),hi=d+r;
    return {dist:d, rect:[
      Math.max(-1,(l-r)*sx/(l<r?lo:hi)),Math.max(-1,(h-r)*sy/(h<r?lo:hi)),
      Math.min(1,(l+r)*sx/(l>-r?lo:hi)),Math.min(1,(h+r)*sy/(h>-r?lo:hi))
    ]};
  }
  const vs=`#version 300 es
    uniform vec4 rect;
    out vec2 screen;
    void main(){
      screen=mix(rect.xy,rect.zw,vec2(gl_VertexID & 1,gl_VertexID >> 1));
      gl_Position=vec4(screen,0.,1.);
    }`;
  const fs=`#version 300 es
    precision highp float;
    precision highp sampler3D;
    precision highp sampler2D;
    uniform sampler2D zbuffer;
    uniform sampler3D field;
    uniform vec3 forwardAxis,rightAxis,upAxis,eye,center,depthParams;
    uniform float age,opacity,radius,clockTime;
    uniform float reach[32];
    uniform int kind;
    uniform bool defense;
    in vec2 screen;
    out vec4 pixel;
    float fieldAt(vec3 p) { return textureLod(field,p/32.,0.).r; }
    float limitAt(vec2 pos) {
      float d=atan(pos.y,pos.x+.0001)*5.09295818;
      int i=int(floor(d));
      return mix(reach[i&31],reach[(i+1)&31],fract(d));
    }
    vec2 intersect(vec3 org,vec3 ray,vec3 extent,float wall) {
      vec3 a=org/extent,b=ray/extent;
      float k=dot(b,b);
      float d=-dot(a,b)/k;
      float delta=d*d-(dot(a,a)-1.)/k;
      if (delta<=0.) return vec2(1.,0.);
      float s=sqrt(delta);
      return vec2(max(0.,d-s),min(wall,d+s));
    }
    vec4 smoke(vec3 org,vec3 ray,float wall) {
      vec3 radii=vec3(radius,radius,.72*radius);
      vec2 hit=intersect(org,ray,radii,wall);
      if (hit.y<=hit.x) discard;
      float light=0.,mass=0.;
      vec3 wind=vec3(.08,-.055,-.12)*age;
      for (int j=0;j<6;j++) {
        vec3 p=org+ray*mix(hit.x,hit.y,(float(j)+.5)/6.);
        vec3 q=p/radii;
        float edge=limitAt(p.xy);
        float cover=1.-smoothstep(edge-8.,edge+1.,length(p.xy));
        vec3 scale=p*.018+wind+center*.006;
        float clouds=.61*fieldAt(scale)+.26*fieldAt(scale*2.4+wind)+.13*fieldAt(scale*5.3);
        float density=cover*smoothstep(.0,.36,1.-length(q)+.49*(clouds-.55));
        mass+=density;
        light+=density*(.58+.20*q.z+.48*(clouds-.5)-.055*q.y);
      }
      if(mass<.001) discard;
      float a=1.-exp(-mass*(hit.y-hit.x)*length(ray)*.0088);
      vec3 tone=defense?vec3(.82,.92,1.):vec3(1.,.925,.825);
      return vec4(tone*(light/mass+.07),a*opacity);
    }
    vec4 flame(vec3 org,vec3 ray,float wall) {
      vec3 ground=org+ray*wall;
      float pool=(1.-smoothstep(.50,1.26,length(ground.xy)/radius))*(1.-smoothstep(3.,15.,abs(ground.z)));
      vec3 lift=vec3(0.,0.,.78*radius);
      vec2 hit=intersect(org-lift,ray,vec3(radius,radius,1.32*radius),wall);
      if (pool<.001 && hit.y<=hit.x) discard;
      float core=pool*(.39+.38*fieldAt(ground*.12+center*.07+vec3(0.,0.,clockTime*1.8)));
      if(hit.y>hit.x){
        for (int j=0;j<5;j++){
          vec3 p=org+ray*mix(hit.x,hit.y,(float(j)+.5)/5.);
          vec3 q=p/radius;
          vec3 uv=p*vec3(.12,.12,.048)+center*.13-vec3(0.,0.,clockTime*2.85);
          float n=.65*fieldAt(uv)+.35*fieldAt(uv*2.2);
          float h=q.z+.03;
          float flameShape=1.-length(q.xy+vec2(.12*sin(uv.z),.06)*h)-.61*h+(n-.48)*(1.1+.57*h);
          core=max(core,flameShape*smoothstep(-.12,.05,h));
        }
      }
      if (core<.01) discard;
      vec3 heat=mix(vec3(.92,.115,.008),vec3(1.,.59,.06),smoothstep(.08,.66,core));
      heat=mix(heat,vec3(1.,.96,.63),smoothstep(.63,1.13,core));
      return vec4(heat,opacity*smoothstep(.0,.48,core)*.91);
    }
    vec4 burst(vec3 org,vec3 ray,float wall,bool flash) {
      float d=clamp(-dot(org,ray)/dot(ray,ray),0.,wall);
      vec3 q=org+ray*d;
      float r=length(q);
      float start=1.-exp(-age*13.);
      float flashSize=flash?41.:30.+53.*start;
      float heat=exp(-2.45*r/flashSize)*(1.-smoothstep(.08,.66,age));
      if(!flash) heat*=.53+fieldAt(q*.072+vec3(age*2.));
      vec3 p=org+ray*wall;
      float dist=length(p);
      float limit=flash?radius:min(radius,limitAt(p.xy)+4.);
      float edge=1.-smoothstep(limit-6.,limit+2.,length(p.xy));
      float falloff=1.-smoothstep(.05,1.,dist/radius);
      float ring=1.-smoothstep(1.,6.,abs(dist-radius*start));
      float outline=1.-smoothstep(2.,8.,abs(dist-radius));
      float wave=flash?falloff*.37:edge*(.27*falloff+.68*ring+.36*outline);
      vec3 color=flash?vec3(1.,.976,.79):mix(vec3(1.,.28,.04),vec3(1.,.94,.57),smoothstep(.18,.64,heat));
      return vec4(color,clamp(heat*2.25+wave,0.,1.)*opacity);
    }
    void main(){
      vec3 ray=forwardAxis+screen.x*rightAxis+screen.y*upAxis;
      float depth=texelFetch(zbuffer,ivec2(gl_FragCoord.xy),0).r;
      float wall=depthParams.x/(depthParams.y-(2.*depth-1.)*depthParams.z);
      vec3 org=eye-center;
      if(kind==0) pixel=smoke(org,ray,wall);
      else if(kind==1) pixel=flame(org,ray,wall);
      else pixel=burst(org,ray,wall,kind==3);
    }`;
  function create(gl,program) {
    const uniforms='rect forwardAxis rightAxis upAxis eye center depthParams age opacity radius clockTime reach[0] kind defense zbuffer field';
    const shader=program(vs,fs,uniforms.split(' '));
    const vao=gl.createVertexArray(), field=gl.createTexture();
    const noise=new Uint8Array(32*32*32);
    let seed=5731;
    for (let i=0;i<noise.length;i++) {
      seed=(Math.imul(seed,1664525)+1013904223)>>>0;
      noise[i]=seed>>>24;
    }
    gl.bindTexture(gl.TEXTURE_3D,field);
    gl.texImage3D(gl.TEXTURE_3D,0,gl.R8,32,32,32,0,gl.RED,gl.UNSIGNED_BYTE,noise);
    gl.texParameteri(gl.TEXTURE_3D,gl.TEXTURE_MIN_FILTER,gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_3D,gl.TEXTURE_MAG_FILTER,gl.LINEAR);
    gl.bindTexture(gl.TEXTURE_3D,null);
    let target, mesh, footprints=new WeakMap(), disabled=false;
    const list=[];
    function release() {
      if (!target) return;
      gl.deleteFramebuffer(target.fbo);
      gl.deleteRenderbuffer(target.color);
      gl.deleteTexture(target.depth);
      target=null;
    }
    function allocate(w,h) {
      if (target && target.w===w && target.h===h) return true;
      release();
      const fbo=gl.createFramebuffer(), color=gl.createRenderbuffer(),depth=gl.createTexture();
      target={w,h,fbo,color,depth};
      gl.bindFramebuffer(gl.FRAMEBUFFER,fbo);
      gl.bindRenderbuffer(gl.RENDERBUFFER,color);
      gl.renderbufferStorage(gl.RENDERBUFFER,gl.RGBA8,w,h);
      gl.framebufferRenderbuffer(gl.FRAMEBUFFER,gl.COLOR_ATTACHMENT0,gl.RENDERBUFFER,color);
      gl.bindTexture(gl.TEXTURE_2D,depth);
      gl.texStorage2D(gl.TEXTURE_2D,1,gl.DEPTH24_STENCIL8,w,h);
      gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MAG_FILTER,gl.NEAREST);
      gl.framebufferTexture2D(gl.FRAMEBUFFER,gl.DEPTH_STENCIL_ATTACHMENT,gl.TEXTURE_2D,depth,0);
      gl.bindTexture(gl.TEXTURE_2D,null);
      gl.bindRenderbuffer(gl.RENDERBUFFER,null);
      const ok=gl.checkFramebufferStatus(gl.FRAMEBUFFER)===gl.FRAMEBUFFER_COMPLETE;
      gl.bindFramebuffer(gl.FRAMEBUFFER,null);
      if (!ok) {release();disabled=true;}
      return ok;
    }
    function begin(sample,cam,w,h,world) {
      if (mesh!==world) {footprints=new WeakMap();mesh=world;}
      list.length=0;
      if (disabled || !sample.effects?.length) return false;
      function add(e,kind,p,z,r,b,opacity) {
        const visible=bounds(cam,p.x,p.y,z,b);
        if (!visible) return;
        list.push({e,kind,p,z,r,opacity,...visible});
      }
      for (const e of sample.effects) {
        const u=e.origin;
        if (e.type==='fire') {
          const fade=Math.min(1,e.left*6);
          if (e.cells.length) {
            for (const p of e.cells) add(e,1,p,p.z,e.radius,e.radius*2.4,fade);
          } else add(e,1,u,u.z,9,24,.58*fade);
        } else if (e.type==='flash') {
          // This is the visible burst. Exposure is drawn per recorded victim.
          add(e,3,u,u.z,126,150,Math.min(1,e.left*2.2)*Math.max(0,1-e.age*.95));
        } else {
          const smoke=e.type==='smoke';
          let reach=footprints.get(u);
          if (!reach) {
            reach=footprint(world,u,smoke?144:e.radius,smoke?46:2);
            footprints.set(u,reach);
          }
          e.reach=reach;
          if (smoke) add(e,0,u,u.z+.42*e.radius,e.radius,e.radius,e.opacity);
          else add(e,2,u,u.z,e.radius,e.radius+10,Math.min(1,e.left*2.25));
        }
      }
      if (!list.length || !allocate(w,h)) return false;
      gl.bindFramebuffer(gl.FRAMEBUFFER,target.fbo);
      return true;
    }
    function finish(sample,cam) {
      const {w,h,depth}=target;
      gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER,null);
      gl.blitFramebuffer(0,0,w,h,0,0,w,h,gl.COLOR_BUFFER_BIT,gl.NEAREST);
      gl.bindFramebuffer(gl.READ_FRAMEBUFFER,null);
      gl.disable(gl.DEPTH_TEST);
      gl.depthMask(false);
      gl.enable(gl.BLEND);
      gl.useProgram(shader.prog);
      gl.bindVertexArray(vao);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D,depth);
      gl.uniform1i(shader.zbuffer,0);
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_3D,field);
      gl.uniform1i(shader.field,1);
      gl.uniform3fv(shader.eye,cam.eye);
      gl.uniform3fv(shader.forwardAxis,cam.f);
      gl.uniform3fv(shader.rightAxis,cam.r.map(v=>v/cam.sx));
      gl.uniform3fv(shader.upAxis,cam.u.map(v=>v/cam.sy));
      gl.uniform3f(shader.depthParams,2*cam.near*cam.far,cam.far+cam.near,cam.far-cam.near);
      gl.uniform1f(shader.clockTime,sample.time);
      list.sort((a,b)=>b.dist-a.dist);
      for (const item of list) {
        const {e,kind,p,z,r,opacity,rect}=item;
        gl.uniform4fv(shader.rect,rect);
        gl.uniform3f(shader.center,p.x,p.y,z);
        gl.uniform1i(shader.kind,kind);
        gl.uniform1f(shader.radius,r);
        gl.uniform1f(shader.opacity,opacity);
        gl.uniform1f(shader.age,e.age);
        gl.uniform1i(shader.defense,e.origin.team===3?1:0);
        if(e.reach) gl.uniform1fv(shader['reach[0]'],e.reach);
        gl.drawArrays(gl.TRIANGLE_STRIP,0,4);
      }
      gl.bindTexture(gl.TEXTURE_3D,null);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D,null);
      gl.bindVertexArray(null);
      gl.depthMask(true);
      gl.disable(gl.BLEND);
      gl.enable(gl.DEPTH_TEST);
    }
    function clear() {
      mesh=null;list.length=0;footprints=new WeakMap();
      release();
    }
    function dispose() {clear();gl.deleteTexture(field);gl.deleteVertexArray(vao);}
    return {begin,finish,clear,dispose};
  }
  const api={create,bounds,footprint};
  if (typeof module==='object' && module.exports) module.exports=api;
  else root.SceneEffects=api;
})(globalThis);
