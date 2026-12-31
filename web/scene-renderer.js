// WebGL 2. The collision mesh stays available for camera queries, and the
// optional static detail layer can be replaced without moving the playhead.
(function (root) {
  'use strict';
  const mapVS = '#version 300 es\n' + [
    'layout(location=0) in vec3 position;',
    'layout(location=1) in float surface;',
    'uniform mat4 vp;',
    'uniform vec3 eye;',
    'out vec3 relative;',
    'flat out int material;',
    'void main(){',
    '  relative=position-eye;',
    '  material=int(surface);',
    '  gl_Position=vp*vec4(position,1.);',
    '}'
  ].join('\n');
  const mapFS = '#version 300 es\n' + [
    'precision highp float;',
    'in vec3 relative;',
    'flat in int material;',
    'uniform vec3 palette[16];',
    'uniform vec3 sky;',
    'uniform vec3 eye;',
    'uniform bool fillGaps;',
    'out vec4 pixel;',
    'void main(){',
    '  vec3 n=normalize(cross(dFdx(relative),dFdy(relative)));',
    // Give faces of the same object different fixed values for legibility.
    '  float value=.80+.14*n.z+.075*n.x-.085*n.y;',
    '  vec3 base=palette[material]*value;',
    '  if(n.z>.72) base=mix(base,vec3(.61,.59,.55)*value,.84);',
    '  if(fillGaps){',
    '    if(relative.z>0.) discard;',
    '    vec3 point=eye+relative;',
    '    bool wall=abs(n.z)<.55;',
    '    vec2 p=(wall?vec2(abs(n.x)>abs(n.y)?point.y:point.x,point.z):point.xy)/vec2(48.,36.);',
    '    if(wall) p.x+=.5*mod(floor(p.y),2.);',
    '    vec2 edge=abs(fract(p)-.5);',
    '    float grout=smoothstep(.478,.51,max(edge.x,edge.y));',
    '    float tone=fract(sin(dot(floor(p),vec2(12.75,19.42)))*4096.);',
    '    base=mix(base,vec3(.69,.65,.59),.38)*(.97+.08*tone-.07*grout);',
    '  }',
    '  float depth=1./gl_FragCoord.w;',
    '  pixel=vec4(mix(base,sky,clamp((depth-220.)*.000095,0.,.44)),1.);',
    '}'
  ].join('\n');
  const rigVS = '#version 300 es\n' + [
    'layout(location=0) in vec3 position;',
    'layout(location=1) in vec3 x;',
    'layout(location=2) in vec3 y;',
    'layout(location=3) in vec3 z;',
    'layout(location=4) in vec3 origin;',
    'layout(location=5) in vec4 color;',
    'uniform mat4 vp;',
    'out vec3 face;',
    'flat out vec4 dye;',
    'void main(){',
    '  face=mat3(x,y,z)*position;',
    '  dye=color;',
    '  gl_Position=vp*vec4(origin+face,1.);',
    '}'
  ].join('\n');
  const rigFS = '#version 300 es\n' + [
    'precision highp float;',
    'in vec3 face;',
    'flat in vec4 dye;',
    'uniform bool reveal;',
    'out vec4 pixel;',
    'void main(){',
    '  if(reveal){',
    '    if(dye.w<1.)discard;',
    '    pixel=vec4(dye.w>2.5?vec3(.29,.68,1.):vec3(1.,.64,.17),.56);',
    '  }else{',
    '    vec3 n=normalize(cross(dFdx(face),dFdy(face)));',
    '    pixel=vec4(dye.rgb*(.94+.23*n.z+.105*n.x-.12*n.y),1.);',
    '  }',
    '}'
  ].join('\n');
  const rgb = n=>[(n>>16)/255,(n>>8&255)/255,(n&255)/255];
  function palette(map) {
    const sand = /^de_(anubis|mirage|dust2|inferno)$/.test(map);
    const plant = /^de_(train|nuke|vertigo|cache)$/.test(map);
    const wall = sand ? 0xd6c3a7 : plant ? 0xb6c1c8 : 0xb3ae98;
    const accent = sand ? 0xbf916d : plant ? 0x7292a4 : 0x798a75;
    return new Float32Array([wall,0x93948e,0x949998,0x897860,0x888376,0x80909b,0x777766,
      0xb4a593,0x8f8266,0x8c9a9f,0x687677,accent,0x94866b,0x9b856b,0xb39d88,0xb5b0a5].flatMap(rgb));
  }

  // Extract clip-space planes in world coordinates. A chunk may be omitted
  // only if its entire bounding box is outside a single plane.
  function frustum(m,planes = new Float32Array(24)) {
    let i=0;
    for (let j=0;j<3;j++) for (const sign of [-1,1]) {
      for (let k=0;k<16;k+=4) planes[i++]=m[k+3]+sign*m[k+j];
    }
    return planes;
  }
  function visible(g,planes) {
    for (let j=0;j<24;j+=4) {
      const x=planes[j], y=planes[j+1], z=planes[j+2];
      if (x*(x>0?g.x1:g.x0)+y*(y>0?g.y1:g.y0)+z*(z>0?g.z1:g.z0)+planes[j+3]<-.05) return false;
    }
    return true;
  }
  function ranges(chunks, planes, counts, offsets, bytes=4) {
    let n = 0, end = -1;
    for (const chunk of chunks) {
      if (!visible(chunk,planes)) continue;
      if (chunk.start === end) counts[n-1] += chunk.count;
      else { counts[n] = chunk.count; offsets[n++] = chunk.start*bytes; }
      end = chunk.start+chunk.count;
    }
    return n;
  }

  function create(canvas) {
    const gl=canvas.getContext('webgl2',{alpha:false,depth:true,stencil:true,antialias:false,preserveDrawingBuffer:false});
    if (!gl) throw new Error('webgl');
    const multi = gl.getExtension('WEBGL_multi_draw');
    const actors=root.SceneModels.makeBatch();
    const planes=new Float32Array(24);
    const sky=rgb(0xb1c5d1);
    const dyn=[], programs=[];
    let world=null, counts, offsets;
    function program(v,f,uniforms) {
      const prog=gl.createProgram();
      for (const [type,src] of [[gl.VERTEX_SHADER,v],[gl.FRAGMENT_SHADER,f]]) {
        const shader=gl.createShader(type);
        gl.shaderSource(shader,src);
        gl.compileShader(shader);
        gl.attachShader(prog,shader);
        gl.deleteShader(shader);
      }
      gl.linkProgram(prog);
      if (!gl.getProgramParameter(prog,gl.LINK_STATUS)) {
        const reason=[gl.getProgramInfoLog(prog),...gl.getAttachedShaders(prog).map(s=>gl.getShaderInfoLog(s))].filter(Boolean).join(' ');
        gl.deleteProgram(prog);
        throw new Error('shader '+reason);
      }
      programs.push(prog);
      const result = {prog};
      for (const key of uniforms) result[key]=gl.getUniformLocation(prog,key);
      return result;
    }
    const map=program(mapVS,mapFS,['vp','eye','sky','palette[0]','fillGaps']);
    const rig=program(rigVS,rigFS,['vp','reveal']);
    const effects=root.SceneEffects.create(gl,program);
    let surface,players;
    function articulated() {
      return players??(players=root.SceneActors.create(gl,program));
    }
    function detail() {
      if (!surface) surface=root.SceneSurface.create(gl,program,ranges,visible);
      return surface;
    }
    function allocate() {
      const vao=gl.createVertexArray();
      gl.bindVertexArray(vao);
      return {vao,buffers:[]};
    }
    function buffer(pack,data,kind=gl.ARRAY_BUFFER,usage=gl.STATIC_DRAW) {
      const b=gl.createBuffer();
      pack.buffers.push(b);
      gl.bindBuffer(kind,b);
      gl.bufferData(kind,data,usage);
      return b;
    }
    function attr(slot,len,type=gl.FLOAT,stride=0,offset=0) {
      gl.enableVertexAttribArray(slot);
      gl.vertexAttribPointer(slot,len,type,false,stride,offset);
      if (stride) gl.vertexAttribDivisor(slot,1);
    }
    function release(pack) {
      if (!pack) return;
      gl.deleteVertexArray(pack.vao);
      for (const b of pack.buffers) gl.deleteBuffer(b);
    }
    for (const group of actors.groups) {
      const pack=allocate();
      buffer(pack,group.shape);
      attr(0,3);
      pack.instances=buffer(pack,group.data.byteLength,gl.ARRAY_BUFFER,gl.DYNAMIC_DRAW);
      for (let i=0;i<5;i++) attr(i+1,i===4?4:3,gl.FLOAT,64,i*12);
      dyn.push(pack);
    }
    gl.bindVertexArray(null);
    gl.enable(gl.DEPTH_TEST);
    gl.clearColor(...sky,1);
    gl.blendFunc(gl.SRC_ALPHA,gl.ONE_MINUS_SRC_ALPHA);
    function clear() { surface?.clear();effects.clear();release(world);world=null;counts=offsets=null; }
    function upload(mesh,name) {
      clear();
      world=allocate();
      world.chunks=mesh.chunks;
      world.geometry=mesh;
      counts=new Int32Array(mesh.chunks.length);
      offsets=new Int32Array(mesh.chunks.length);
      buffer(world,mesh.positions);
      attr(0,3);
      buffer(world,mesh.surfaces);
      attr(1,1,gl.UNSIGNED_BYTE);
      buffer(world,mesh.indices,gl.ELEMENT_ARRAY_BUFFER);
      gl.bindVertexArray(null);
      gl.useProgram(map.prog);
      gl.uniform3fv(map['palette[0]'],palette(name));
      gl.uniform3fv(map.sky,sky);
      if (gl.getError()!==gl.NO_ERROR) { clear(); throw new Error('gpu'); }
    }
    function drawGroups(groups,refresh) {
      for (let i=0;i<groups.length;i++) {
        const g=groups[i];
        if (!g.count) continue;
        gl.bindVertexArray(dyn[i].vao);
        if (refresh) {
          gl.bindBuffer(gl.ARRAY_BUFFER,dyn[i].instances);
          gl.bufferSubData(gl.ARRAY_BUFFER,0,g.data,0,g.count*16);
        }
        gl.drawArraysInstanced(gl.TRIANGLES,0,g.shape.length/3,g.count);
      }
    }
    function render(sample,cam,mode,xray) {
      if (!world || !cam || gl.isContextLost()) return;
      gl.viewport(0,0,canvas.width,canvas.height);
      const hasEffects=effects.begin(sample,cam,canvas.width,canvas.height,world.geometry);
      gl.clear(gl.COLOR_BUFFER_BIT|gl.DEPTH_BUFFER_BIT|gl.STENCIL_BUFFER_BIT);
      frustum(cam.matrix,planes);
      const detailed=surface?.draw(cam,planes,sky);
      if (detailed) {
        // Some panels only have a physics face. Fill holes from that
        // face without ever drawing on top of an existing visual surface.
        gl.stencilFunc(gl.EQUAL,0,255);
        gl.stencilOp(gl.KEEP,gl.KEEP,gl.KEEP);
      }
      gl.useProgram(map.prog);
      gl.uniform1i(map.fillGaps,detailed?1:0);
      gl.uniformMatrix4fv(map.vp,false,cam.matrix);
      gl.uniform3fv(map.eye,cam.eye);
      gl.bindVertexArray(world.vao);
      const n=ranges(world.chunks,planes,counts,offsets);
      if (multi && n) multi.multiDrawElementsWEBGL(gl.TRIANGLES,counts,0,gl.UNSIGNED_INT,offsets,0,n);
      else for (let i=0;i<n;i++) gl.drawElements(gl.TRIANGLES,counts[i],gl.UNSIGNED_INT,offsets[i]);
      if (detailed) {
        gl.disable(gl.STENCIL_TEST);
        gl.clear(gl.STENCIL_BUFFER_BIT);
      }
      const groups=actors.world(sample,cam,mode,players?.prepare(sample,cam,mode));
      gl.useProgram(rig.prog);
      gl.uniformMatrix4fv(rig.vp,false,cam.matrix);
      if (xray) {
        // Mark each covered pixel once. Overlapping body parts should not
        // accumulate opacity and turn a silhouette into a solid rectangle.
        gl.enable(gl.BLEND);
        gl.enable(gl.STENCIL_TEST);
        gl.stencilFunc(gl.EQUAL,0,255);
        gl.stencilOp(gl.KEEP,gl.KEEP,gl.INCR);
        gl.depthMask(false);
        gl.depthFunc(gl.GREATER);
        gl.uniform1i(rig.reveal,1);
        drawGroups(groups,true);
        players?.world(cam,1);
        gl.useProgram(rig.prog);
        gl.depthFunc(gl.LESS);
        gl.depthMask(true);
        gl.disable(gl.STENCIL_TEST);
        gl.disable(gl.BLEND);
      }
      gl.uniform1i(rig.reveal,0);
      drawGroups(groups,!xray);
      players?.world(cam,xray?2:0);
      if (hasEffects) {
        effects.finish(sample,cam);
        gl.useProgram(rig.prog);
      }
      if (mode==='pov') {
        gl.clear(gl.DEPTH_BUFFER_BIT);
        if(!players?.hands(sample,cam)){
          gl.useProgram(rig.prog);
          const hands = root.ScenePose.view([0,0,0],0,0,cam.aspect,1,.3,128);
          gl.uniformMatrix4fv(rig.vp,false,hands.matrix);
          drawGroups(actors.hands(sample),true);
        }
      }
      gl.bindVertexArray(null);
    }
    function dispose() {
      clear();
      surface?.dispose();
      players?.dispose();
      effects.dispose();
      for (const d of dyn) release(d);
      for (const p of programs) gl.deleteProgram(p);
    }
    return {upload,render,detail,articulated,clearDetail:()=>surface?.clear(),clear,dispose};
  }
  const api = {create,frustum,visible,ranges};
  if (typeof module==='object' && module.exports) module.exports=api;
  else root.SceneRenderer=api;
})(globalThis);
