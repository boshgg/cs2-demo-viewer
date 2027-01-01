// Time-addressable skeletal replay. Poses are aligned with one shared
// viewer skeleton, including independent left/right weapon sockets.
(function(root){
  'use strict';
  const byKey=new Map();
  for(const [family,keys] of Object.entries({
    core:'knifet knifect glock usps',
    main:'ak47 m4a1s m4a4 awp ssg08',
    gear:'he flash smoke decoy incendiary molotov c4',
    pistols:'deagle elite p250 tec9 fiveseven p2000 cz75a revolver taser',
    smg:'mac10 mp9 mp7 mp5sd ump45 bizon p90',
    rifles:'aug famas galil sg553 g3sg1 scar20',
    heavy:'mag7 nova xm1014 sawedoff m249 negev'
  }))for(const key of keys.split(' '))byKey.set(key,family);
  const weapon=p=>{
    const key=root.ReplayIcons?.key(p.raw.weapon);
    return key==='knife'?(p.team===3?'knifect':'knifet'):key;
  };
  const clamp=x=>Math.max(0,Math.min(x,1)), rad=Math.PI/180;
  const mix=(a,b,t)=>a+(b-a)*t;
  const rows=64*12;
  function animate(output,actor,time,item,base,key) {
    const stand=item.get('w_'+key).data, duck=item.get('c_'+key).data;
    const crouch=clamp((64-actor.height)/18);
    for (let k=0;k<rows;k++)output[k]=mix(stand[k],duck[k],crouch);
    const air=actor.raw.movement==='air';
    const move=air?1:clamp((actor.speed-4)/55);
    if(!move)return;
    const style=air?(crouch>.5?'inair_crouch':'inair'):
      crouch>.5?'crouch':actor.raw.movement==='walk'||actor.speed<136?'walk':'run';
    const yaw=actor.yaw*rad, c=Math.cos(yaw), s=Math.sin(yaw);
    const forward=actor.dx*c+actor.dy*s, right=actor.dx*s-actor.dy*c;
    const dir=Math.abs(forward)>=Math.abs(right)?forward<0?'s':'n':right<0?'w':'e';
    const gait=base.get(style+'_'+dir);
    const phase=(actor.id?.charCodeAt(actor.id.length-1)||0)%10*.1;
    const pos=(Math.max(0,time)/gait.duration+phase)*gait.count, f=Math.floor(pos), blend=pos-f;
    const i=f%gait.count*gait.stride, j=(f+1)%gait.count*gait.stride;
    const legs=9*12, data=gait.data;
    for(let k=0;k<legs;k++) output[k]=mix(output[k],mix(data[i+k],data[j+k],blend),move);
    // Keep both hands, their weapons and the shoulders together as the
    // pelvis moves. No simulation history or per-frame IK is needed.
    for(let axis=0;axis<3;axis++) {
      const delta=(mix(data[i+legs+axis],data[j+legs+axis],blend)-
        mix(stand[rows+axis],duck[rows+axis],crouch))*move;
      for(let k=legs+3+axis*4;k<rows;k+=12) output[k]+=delta;
    }
  }

  // A single job follows the current loadout. Prioritize the observed
  // player, then the remaining players. Unused classes cost no bandwidth.
  function stream(workerURL,refresh) {
    let job,current,timer,retryTimer,gpu,queue=[],disabled=false;
    const attempts=new Map();
    function stop(){
      clearTimeout(timer);
      job?.terminate();
      job=current=null;
    }
    function pause(){
      clearTimeout(retryTimer);
      queue=[];
      // A view change isn't a network failure. Keep installed models and
      // allow the unfinished class to be requested again immediately.
      if(current)attempts.delete(current);
      stop();
    }
    function reset(){
      pause();
      gpu=null;disabled=false;attempts.clear();
    }
    function next(){
      if(job || !gpu || disabled)return;
      clearTimeout(retryTimer);
      let delay=Infinity;
      const id=queue.find(key=>{
        if(gpu.has(key) || !root.ReplaySceneActors[key])return false;
        const wait=(attempts.get(key)||0)-Date.now();
        if(wait<=0)return true;
        delay=Math.min(delay,wait);
        return false;
      });
      if(!id){
        if(Number.isFinite(delay))retryTimer=setTimeout(next,delay);
        return;
      }
      const retry=attempts.has(id);
      current=id;
      function fail(){
        stop();
        attempts.set(id,retry?Infinity:Date.now()+30000);
        next();
      }
      try{
        const task=job=new Worker(workerURL);
        function watch(){
          clearTimeout(timer);
          timer=setTimeout(()=>{if(task===job)fail();},90000);
        }
        watch();
        task.onerror=()=>{if(task===job)fail();};
        task.onmessage=async({data})=>{
          const {bitmap,layer}=data;
          if(task!==job){bitmap?.close?.();return;}
          if(data.type==='download'){watch();return;}
          try {
            if(data.type!=='actors'||layer.id!==id)throw new Error('actors');
            const image=await root.SceneQuality.toImage(bitmap);
            if(task!==job)return;
            gpu.install(layer,image);
            stop();
            refresh();
            next();
          } catch {
            if(task===job)fail();
          } finally {bitmap?.close?.();}
        };
        task.postMessage({actors:true,id,pack:root.ReplaySceneActors[id],base:root.ReplayServiceBase,retry,edge:root.ReplayEdge?.origin});
      } catch {fail();}
    }
    function request(renderer,sample) {
      if(!root.ReplaySceneActors?.core || disabled)return;
      if(!gpu) {
        try {gpu=renderer.articulated();}
        catch {disabled=true;return;}
      }
      const wanted=new Set(['core']);
      const consider=p=>{if(p?.alive) {
        const group=byKey.get(weapon(p));
        if(group)wanted.add(group);
      }};
      consider(sample.focus);
      for(const p of sample.actors) consider(p);
      if(sample.props.some(p=>byKey.get(p.type)==='gear'))wanted.add('gear');
      queue=gpu.has('core')?[...wanted]:['core'];
      next();
    }
    return {request,pause,reset};
  }

  const vs=`#version 300 es
    precision highp float;
    layout(location=0) in vec3 xyz;
    layout(location=1) in vec2 tex;
    layout(location=2) in vec3 normal;
    layout(location=3) in float surface;
    layout(location=4) in vec4 joint;
    layout(location=5) in vec4 weight;
    layout(location=6) in float pitchInfluence;
    uniform vec4 bones[192];
    uniform vec4 turn;
    uniform vec4 translate;
    uniform vec3 eye;
    uniform mat4 vp;
    out vec3 face,ray;
    out vec2 st;
    flat out float cell;
    mat3x4 jointMatrix(float id) {
      int i=3*int(id);
      return mat3x4(bones[i],bones[i+1],bones[i+2]);
    }
    void main(){
      vec4 w=weight/dot(weight,vec4(1.));
      mat3x4 skin=jointMatrix(joint.x)*w.x;
      if(w.y>0.)skin+=jointMatrix(joint.y)*w.y;
      if(w.z>0.)skin+=jointMatrix(joint.z)*w.z;
      if(w.w>0.)skin+=jointMatrix(joint.w)*w.w;
      vec3 p=vec4(xyz*(1./256.),1.)*skin;
      vec3 n=vec4(normal,0.)*skin;
      mat2 yaw=mat2(turn.x,turn.y,-turn.y,turn.x);
      mat2 angle=mat2(turn.z,-turn.w,turn.w,turn.z);
      float pivot=translate.w;
      float lean=pivot<0.?1.:pitchInfluence;
      vec2 hinge=vec2(0.,max(pivot,0.));
      p.xz=mix(p.xz,angle*(p.xz-hinge)+hinge,lean);
      n.xz=mix(n.xz,angle*n.xz,lean);
      p.xy=yaw*p.xy;
      n.xy=yaw*n.xy;
      p+=translate.xyz;
      face=n;
      ray=p-eye;
      st=tex*(1./2048.);
      cell=surface;
      gl_Position=vp*vec4(p,1.);
    }`;
  const fs=`#version 300 es
    precision highp float;
    in vec3 face,ray;
    in vec2 st;
    flat in float cell;
    uniform sampler2D paint;
    uniform vec3 grid;
    uniform vec3 identification;
    uniform int pass;
    out vec4 color;
    void main(){
      vec3 normal=normalize(face);
      float rim=pow(1.-clamp(abs(dot(normal,normalize(ray))),0.,1.),3.);
      if(pass==1){
        color=vec4(identification*(.86+.38*rim),.34+.36*rim);
        return;
      }
      vec2 tile=vec2(mod(cell,grid.x),floor(cell/grid.x));
      vec2 uv=(tile+grid.z+fract(st)*(1.-2.*grid.z))/grid.xy;
      vec3 albedo=textureGrad(paint,uv,dFdx(st)/grid.xy,dFdy(st)/grid.xy).rgb;
      float key=dot(normal,vec3(.27,-.42,.865));
      float shade=.77+.27*normal.z+.24*max(key,0.);
      float bevel=pow(max(0.,dot(normal,normalize(vec3(-.3,-.45,.84)-normalize(ray)))),18.);
      vec3 lit=albedo*shade+vec3(.031,.041,.056)+(.105*bevel+.062*rim);
      if(pass==2)lit=mix(lit,identification,.076+.64*rim);
      color=vec4(lit,1.);
    }`;

  function create(gl,program) {
    const shader=program(vs,fs,['vp','turn','translate','eye','bones[0]','paint','grid','identification','pass']);
    const loaded=new Map(), instances=new Map(), storage=[], resolved=new Set(), props=[];
    const loose=new Float32Array(rows);
    // Slot 23 holds ordinary items. The bottle uses 63. Its lighter (62)
    // stays in the player's hand and contributes no triangles in flight.
    for(const slot of [23,63])loose.set([1,0,0,0,0,1,0,0,0,0,1,0],12*slot);
    function release(part){
      for(const vao of part.vaos.values())gl.deleteVertexArray(vao);
      gl.deleteBuffer(part.vertices);
      gl.deleteBuffer(part.indices);
      gl.deleteTexture(part.texture);
    }
    function install(data,bitmap){
      const {id,draws,poses,vertex,index,cols,rows,tile}=data;
      if(loaded.has(id))return;
      const bytes=index.BYTES_PER_ELEMENT;
      const shape={vaos:new Map(),vertices:gl.createBuffer(),indices:gl.createBuffer(),
        texture:gl.createTexture(),draws,poses,cols,rows,tile,bytes};
      try {
        if(!shape.vertices || !shape.indices || !shape.texture ||
            bitmap.width!==cols*tile || bitmap.height!==rows*tile)throw new Error('actors');
        gl.bindBuffer(gl.ARRAY_BUFFER,shape.vertices);
        gl.bufferData(gl.ARRAY_BUFFER,vertex,gl.STATIC_DRAW);
        // WebGL2 has no portable base-vertex parameter. Each VAO points
        // into the same pair of buffers at its own first vertex.
        for(const [key,draw] of draws){
          const vao=gl.createVertexArray();
          if(!vao)throw new Error('actors');
          shape.vaos.set(key,vao);
          gl.bindVertexArray(vao);
          gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER,shape.indices);
          if(shape.vaos.size===1)gl.bufferData(gl.ELEMENT_ARRAY_BUFFER,index,gl.STATIC_DRAW);
          function attr(slot,n,type,offset,normalized=false) {
            gl.enableVertexAttribArray(slot);
            gl.vertexAttribPointer(slot,n,type,normalized,24,draw.first*24+offset);
          }
          attr(0,3,gl.SHORT,0);
          attr(1,2,gl.SHORT,6);
          attr(2,3,gl.BYTE,10,true);
          attr(3,1,gl.UNSIGNED_BYTE,13);
          attr(4,4,gl.UNSIGNED_BYTE,16);
          attr(5,4,gl.UNSIGNED_BYTE,20,true);
          attr(6,1,gl.UNSIGNED_BYTE,14,true);
        }
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D,shape.texture);
        gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MAX_LEVEL,3);
        gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.LINEAR_MIPMAP_LINEAR);
        gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MAG_FILTER,gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_S,gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_T,gl.CLAMP_TO_EDGE);
        gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA,gl.RGBA,gl.UNSIGNED_BYTE,bitmap);
        gl.generateMipmap(gl.TEXTURE_2D);
        if(gl.getError()!==gl.NO_ERROR)throw new Error('gpu');
        loaded.set(id,shape);
      } catch(e) {release(shape);throw e;}
      finally {gl.bindVertexArray(null);gl.bindTexture(gl.TEXTURE_2D,null);}
    }

    function prepare(sample,cam,mode){
      instances.clear();
      resolved.clear();
      props.length=0;
      const core=loaded.get('core');
      if(!core)return resolved;
      const gear=loaded.get('gear');
      if(gear)for(const p of sample.props) {
        if(!gear.draws.has(p.type) || ![p.x,p.y,p.z].every(Number.isFinite))continue;
        props.push(p);
        resolved.add(p);
      }
      for(const p of sample.actors){
        if(!p.alive)continue;
        const key=weapon(p), family=loaded.get(byKey.get(key));
        if(!family?.draws.has(key))continue;
        resolved.add(p);
        if(p===sample.focus && (mode==='pov' || mode==='follow' &&
           Math.hypot(cam.eye[0]-p.x,cam.eye[1]-p.y,cam.eye[2]-p.z-p.height)<15))continue;
        const point=root.ScenePose.project(cam,p.x,p.y,p.z+p.height*.5);
        if(point) {
          const margin=70/Math.max(1,point.depth);
          if(point.x< -margin || point.x>1+margin || point.y< -margin || point.y>1+margin)continue;
        } else if(Math.hypot(cam.eye[0]-p.x,cam.eye[1]-p.y,cam.eye[2]-p.z)>96) continue;
        const k=instances.size;
        const palette=storage[k]??(storage[k]=new Float32Array(rows));
        animate(palette,p,sample.time,family.poses,core.poses,key);
        instances.set(p,{family,key,palette});
      }
      return resolved;
    }
    function begin(camera,pass){
      gl.useProgram(shader.prog);
      gl.uniformMatrix4fv(shader.vp,false,camera.matrix);
      gl.uniform3fv(shader.eye,camera.eye);
      gl.uniform1i(shader.pass,pass);
      gl.activeTexture(gl.TEXTURE0);
      gl.uniform1i(shader.paint,0);
    }
    function draw(part,key) {
      const surface=part.draws.get(key);
      if(!surface)return;
      gl.bindVertexArray(part.vaos.get(key));
      gl.bindTexture(gl.TEXTURE_2D,part.texture);
      gl.uniform3f(shader.grid,part.cols,part.rows,4/part.tile);
      gl.drawElements(gl.TRIANGLES,surface.count,part.bytes===2?gl.UNSIGNED_SHORT:gl.UNSIGNED_INT,surface.start*part.bytes);
    }
    function pose(yaw,pitch,x,y,z,pivot,bones) {
      gl.uniform4fv(shader['bones[0]'],bones,0,rows);
      gl.uniform4f(shader.turn,Math.cos(yaw),Math.sin(yaw),Math.cos(pitch),Math.sin(pitch));
      gl.uniform4f(shader.translate,x,y,z,pivot);
    }
    function world(cam,pass){
      if(!instances.size && (!props.length || pass===1))return;
      const core=loaded.get('core');
      begin(cam,pass);
      for(const [p,{family,key,palette}] of instances){
        const pitch=Math.min(68,Math.max(-68,p.pitch-p.recoil*4))*rad;
        if(p.team===3)gl.uniform3f(shader.identification,.32,.69,1);
        else gl.uniform3f(shader.identification,1,.68,.22);
        pose(p.yaw*rad,pitch,p.x,p.y,p.z,p.height-10,palette);
        draw(core,p.team===3?'ct':'t');
        if(p.raw.defuseKit && p.team===3)draw(core,'kit');
        draw(family,key);
      }
      if(props.length && pass!==1) {
        gl.uniform1i(shader.pass,0);
        for(const p of props) {
          // Placement is recorded. These frames have no item orientation.
          const bomb=p.type==='c4';
          pose(0,0,p.x,p.y-(bomb?4:0),p.z+(bomb?4.6:0),-1,loose);
          draw(loaded.get('gear'),p.type);
        }
      }
    }
    function hands(sample,cam){
      const p=sample.focus;
      if(!resolved.has(p) || p.raw.scoped)return false;
      const key=weapon(p), family=loaded.get(byKey.get(key));
      const motion=clamp(p.speed/230), cycle=sample.time*8, kick=p.recoil;
      const dual=key==='elite';
      const view=root.ScenePose.view([0,0,0],0,0,cam.aspect,1.47,.3,128);
      begin(view,0);
      pose(0,-kick*.085,1.55-kick*1.1,(dual?0:-1.15)+motion*Math.sin(cycle)*.24,
        -.64+motion*Math.sin(cycle*2)*.22,-1,family.poses.get('v_'+key).data);
      draw(loaded.get('core'),p.team===3?'cthands':'thands');
      draw(family,key);
      return true;
    }
    function dispose(){
      for(const layer of loaded.values()) release(layer);
      loaded.clear();instances.clear();resolved.clear();storage.length=props.length=0;
    }
    return {install,prepare,world,hands,has:id=>loaded.has(id),dispose};
  }
  const api={create,animate,stream,weapon,byKey};
  if(typeof module==='object' && module.exports)module.exports=api;
  else root.SceneActors=api;
})(globalThis);
