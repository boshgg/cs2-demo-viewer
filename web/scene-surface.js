// Stationary, pre-lit display surfaces. Keep the collision mesh resident
// for camera and utility queries. A partially decoded world is never shown.
(function(root) {
  'use strict';
  const vertex=`#version 300 es
    layout(location=0) in vec4 xyzCode;
    layout(location=1) in vec2 uv;
    layout(location=2) in vec2 lightCoord;
    uniform mat4 vp;
    uniform vec3 origin,stepSize,eye;
    uniform vec3 atlas;
    out vec3 pos;
    out vec2 st,lm;
    flat out vec2 tilePos;
    flat out float tint;
    flat out int flags;
    void main(){
      int code=int(xyzCode.w);
      flags=(code>>10)&7;
      float id=float(code&1023);
      tilePos=vec2(mod(id,atlas.x),floor(id/atlas.x));
      tint=(115.+20.*float(code>>13))/255.;
      vec3 p=xyzCode.xyz*stepSize+origin;
      gl_Position=vp*vec4(p,1.);
      if((flags&1)!=0) gl_Position.z-=.000006*gl_Position.w;
      pos=p-eye;
      st=uv;
      lm=lightCoord/16383.;
    }`;
  const fragment=`#version 300 es
    precision highp float;
    in vec3 pos;
    in vec2 st,lm;
    flat in vec2 tilePos;
    flat in float tint;
    flat in int flags;
    uniform sampler2D paint;
    uniform sampler2D shade;
    uniform vec3 atlas,sky;
    out vec4 pixel;
    void main(){
      vec2 offset=(tilePos+vec2(atlas.y)+fract(st)*atlas.z)/atlas.x;
      vec2 dx=dFdx(st)*atlas.z/atlas.x,dy=dFdy(st)*atlas.z/atlas.x;
      float d=length(pos);
      vec3 nn=cross(dFdx(pos),dFdy(pos));
      vec3 n=nn*inversesqrt(max(.0000001,dot(nn,nn)));
      vec4 surface=textureGrad(paint,offset,dx,dy);
      vec3 irradiance=texture(shade,lm).rgb*1.518;
      if((flags&4)!=0 && surface.a<.42) discard;
      vec3 light=mix(vec3(.97,.978,1.),vec3(1.08,1.045,1.),max(0.,n.z));
      if ((flags&2)!=0) light=irradiance;
      float facing=.93+.08*n.z+.095*n.x-.08*n.y;
      vec3 base=surface.rgb*tint*light*facing;
      base=base*(1.04-.13*base)+vec3(.009,.013,.019);
      // A gentle shoulder keeps sunlit lettering and off-white walls legible.
      vec3 highlight=max(vec3(0.),base-.62);
      base=min(base,vec3(.62))+highlight/(1.+2.25*highlight);
      pixel=vec4(mix(base,sky,min(.45,.000055*max(0.,d-380.))),1.);
    }`;
  const skyVS=`#version 300 es
    out vec2 screen;
    void main(){
      screen=vec2(gl_VertexID==1?3.:-1.,gl_VertexID==2?3.:-1.);
      gl_Position=vec4(screen,1.,1.);
    }`;
  const skyFS=`#version 300 es
    precision highp float;
    in vec2 screen;
    out vec4 pixel;
    uniform vec3 vertical,sky;
    void main(){
      float h=clamp(dot(vec3(1.,screen),vertical),0.,1.);
      pixel=vec4(mix(mix(sky,vec3(1.),.56),vec3(.43,.65,.87),sqrt(h)),1.);
    }`;
  function create(gl,program,ranges,visible){
    const paint=program(vertex,fragment,['vp','eye','origin','stepSize','atlas','paint','shade','sky']);
    const sky=program(skyVS,skyFS,['vertical','sky']);
    const empty=gl.createVertexArray(), multi=gl.getExtension('WEBGL_multi_draw');
    let active, pending;
    function free(pack) {
      if(!pack) return;
      for (const b of pack.blocks) {
        for(const group of b.groups)gl.deleteVertexArray(group.vao);
        gl.deleteBuffer(b.vbo);gl.deleteBuffer(b.ibo);
      }
      gl.deleteTexture(pack.paint);
      gl.deleteTexture(pack.shade);
    }
    function abort(){free(pending);pending=null;}
    function clear(){abort();free(active);active=null;}
    function check(){
      if(gl.isContextLost() || gl.getError()!==gl.NO_ERROR)throw new Error('gpu');
    }
    function texture(bitmap,levels){
      const out=gl.createTexture();
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D,out);
      gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MAX_LEVEL,levels);
      gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.LINEAR_MIPMAP_LINEAR);
      gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MAG_FILTER,gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_S,gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_T,gl.CLAMP_TO_EDGE);
      gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA,gl.RGBA,gl.UNSIGNED_BYTE,bitmap);
      gl.generateMipmap(gl.TEXTURE_2D);
      gl.bindTexture(gl.TEXTURE_2D,null);
      return out;
    }
    function begin(info,albedo,shade){
      abort();
      pending={info,blocks:[]};
      try{
        pending.paint=texture(albedo,3);
        pending.shade=texture(shade,3);
        check();
      } finally {
        albedo.close?.();shade.close?.();
      }
    }
    function append({vertex,index,chunks,runs}) {
      if(!pending || pending.blocks.length>=pending.info.blocks) throw new Error('sequence');
      const bytes=index.BYTES_PER_ELEMENT;
      const b={groups:[],vbo:gl.createBuffer(),ibo:gl.createBuffer(),bytes,
        type:bytes===2?gl.UNSIGNED_SHORT:gl.UNSIGNED_INT,
        counts:new Int32Array(chunks.length),offsets:new Int32Array(chunks.length)};
      pending.blocks.push(b);
      if(!b.vbo || !b.ibo)throw new Error('gpu');
      gl.bindBuffer(gl.ARRAY_BUFFER,b.vbo);
      gl.bufferData(gl.ARRAY_BUFFER,vertex,gl.STATIC_DRAW);
      for(const {base,first,end} of runs || [{base:0,first:0,end:chunks.length}]){
        const spans=chunks.slice(first,end);
        const box={x0:Infinity,y0:Infinity,z0:Infinity,x1:-Infinity,y1:-Infinity,z1:-Infinity};
        for(const c of spans)for(const axis of ['x','y','z']) {
          box[axis+'0']=Math.min(box[axis+'0'],c[axis+'0']);
          box[axis+'1']=Math.max(box[axis+'1'],c[axis+'1']);
        }
        const vao=gl.createVertexArray();
        if(!vao)throw new Error('gpu');
        b.groups.push({vao,chunks:spans,box});
        gl.bindVertexArray(vao);
        gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER,b.ibo);
        if(b.groups.length===1)gl.bufferData(gl.ELEMENT_ARRAY_BUFFER,index,gl.STATIC_DRAW);
        for(let i=0;i<3;i++)gl.enableVertexAttribArray(i);
        gl.vertexAttribPointer(0,4,gl.UNSIGNED_SHORT,false,16,base*16);
        gl.vertexAttribPointer(1,2,gl.HALF_FLOAT,false,16,base*16+8);
        gl.vertexAttribPointer(2,2,gl.UNSIGNED_SHORT,false,16,base*16+12);
      }
      gl.bindVertexArray(null);
      check();
    }
    function commit(){
      if(!pending || pending.blocks.length!==pending.info.blocks)throw new Error('sequence');
      free(active);active=pending;pending=null;
    }
    function draw(cam,planes,color){
      if(!active)return false;
      const {info}=active;
      gl.depthMask(false);gl.disable(gl.DEPTH_TEST);
      gl.useProgram(sky.prog);gl.bindVertexArray(empty);
      gl.uniform3fv(sky.sky,color);
      gl.uniform3f(sky.vertical,cam.f[2],cam.r[2]/cam.sx,cam.u[2]/cam.sy);
      gl.drawArrays(gl.TRIANGLES,0,3);
      gl.enable(gl.DEPTH_TEST);gl.depthMask(true);
      gl.enable(gl.STENCIL_TEST);
      gl.stencilFunc(gl.ALWAYS,1,255);
      gl.stencilOp(gl.KEEP,gl.KEEP,gl.REPLACE);
      gl.useProgram(paint.prog);
      gl.uniformMatrix4fv(paint.vp,false,cam.matrix);
      gl.uniform3fv(paint.eye,cam.eye);gl.uniform3fv(paint.sky,color);
      gl.uniform3fv(paint.origin,info.origin);gl.uniform3fv(paint.stepSize,info.step);
      const pad=info.border/info.tile;
      gl.uniform3f(paint.atlas,info.grid,pad,1-2*pad);
      gl.activeTexture(gl.TEXTURE0);gl.bindTexture(gl.TEXTURE_2D,active.paint);
      gl.activeTexture(gl.TEXTURE1);gl.bindTexture(gl.TEXTURE_2D,active.shade);
      gl.uniform1i(paint.paint,0);gl.uniform1i(paint.shade,1);
      for(const b of active.blocks)for(const group of b.groups){
        if(!visible(group.box,planes))continue;
        const n=ranges(group.chunks,planes,b.counts,b.offsets,b.bytes);
        if(!n)continue;
        gl.bindVertexArray(group.vao);
        if(multi)multi.multiDrawElementsWEBGL(gl.TRIANGLES,b.counts,0,b.type,b.offsets,0,n);
        else for(let i=0;i<n;i++)gl.drawElements(gl.TRIANGLES,b.counts[i],b.type,b.offsets[i]);
      }
      gl.bindTexture(gl.TEXTURE_2D,null);
      gl.activeTexture(gl.TEXTURE0);gl.bindTexture(gl.TEXTURE_2D,null);
      return true;
    }
    return {begin,append,commit,abort,clear,draw,dispose(){clear();gl.deleteVertexArray(empty);}};
  }
  root.SceneSurface={create};
})(globalThis);
