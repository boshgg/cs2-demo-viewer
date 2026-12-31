// CSA1 replay display data. No scene graph, authoring rig or native assets
// are interpreted on the browser thread. Ranges are checked before use.
(function(root){
  'use strict';
  const maxFile=8*1024*1024;
  const check=ok=>{if (!ok) throw new Error('actors');};
  const families=['core','main','gear','pistols','smg','rifles','heavy'];
  function name(bytes,offset) {
    let value='';
    for(let i=0;i<16;i++) {
      const c=bytes[offset+i];
      if(!c)break;
      value+=String.fromCharCode(c);
    }
    check(/^[a-z][a-z0-9_]{0,14}$/.test(value));
    return value;
  }
  function decode(bytes,id,zstd) {
    check(bytes instanceof Uint8Array && bytes.length>=256 && bytes.length<=maxFile && families.includes(id));
    const head=new DataView(bytes.buffer,bytes.byteOffset,bytes.length);
    const u=i=>head.getUint32(i,true);
    check(u(0)===0x31415343 && name(bytes,4)===id);
    const shapes=u(20),animations=u(24),nv=u(28),ni=u(32),paint=u(36);
    const cols=u(40),rows=u(44),tile=u(48),size=u(52),compressed=u(56);
    check(shapes>0 && shapes<=32 && animations>0 && animations<=96 &&
      nv>=3 && nv<=300000 && ni>=3 && ni<=1200000 && ni%3===0);
    check(cols && rows && cols*rows<=64 && tile>=64 && tile<=512 && cols*tile<=3072 && rows*tile<=3072);
    check(size>=32*(shapes+animations)+nv*24+ni*4 && size<=16*1024*1024 &&
      paint>30 && compressed>4 && 128+paint+compressed===bytes.length);
    check(u(128)===0x46464952 && u(132)+8===paint && u(136)===0x50424557 && u(140)===0x20385056 &&
      head.getUint16(154,true)===cols*tile && head.getUint16(156,true)===rows*tile && u(128+paint)===0xfd2fb528);
    const buf=zstd.decompress(bytes.subarray(128+paint),new Uint8Array(size));
    check(buf.length===size && buf.byteOffset%4===0);
    const view=new DataView(buf.buffer,buf.byteOffset,size);
    const draws=new Map(), poses=new Map();
    let at=0,v=0,i=0;
    for(let s=0;s<shapes;s++,at+=32) {
      const key=name(buf,at);
      const start=view.getUint32(at+16,true), count=view.getUint32(at+20,true);
      const first=view.getUint32(at+24,true), length=view.getUint32(at+28,true);
      check(!draws.has(key) && start===i && first===v && count%3===0 && count>=3 && length>=3);
      draws.set(key,{start,count,first,length});
      i+=count;v+=length;
    }
    check(i===ni && v===nv);
    const end=size-24*nv-4*ni;
    for(let a=0;a<animations;a++) {
      check(at+32<=end);
      const key=name(buf,at);
      const joints=view.getUint32(at+16,true),count=view.getUint32(at+20,true),duration=view.getFloat32(at+24,true);
      at+=32;
      const stride=joints*12+4, length=count*stride;
      check(!poses.has(key) && (joints===64 && count===1 && duration===0 ||
        joints===9 && count>=1 && count<=120 && duration>0 && duration<=10) && at+length*4<=end);
      const data=new Float32Array(buf.buffer,buf.byteOffset+at,length);
      for(let j=0;j<data.length;j++)check(Math.abs(data[j])<=512);
      poses.set(key,{joints,count,duration,stride,data});
      at+=4*length;
    }
    check(at===end);
    if (id==='core') {
      for(const part of ['ct','t','cthands','thands','knifet','knifect'])check(draws.has(part));
      for(const action of ['run','walk','crouch','inair','inair_crouch'])
        for(const dir of 'nesw')check(poses.get(action+'_'+dir)?.joints===9);
    }
    for(const key of draws.keys()) {
      if(id==='core' && ['ct','t','cthands','thands','kit'].includes(key))continue;
      for(const prefix of ['v_','w_','c_'])check(poses.get(prefix+key)?.joints===64);
    }
    // Equipment never shares vertices with another draw. Address each
    // submesh locally so mobile GPUs need half the index storage with the
    // same topology. WebGL reserves 0xffff for primitive restart.
    const short=[...draws.values()].every(d=>d.length<=65535);
    const vertex=new Uint8Array(nv*24),index=short?new Uint16Array(ni):new Uint32Array(ni);
    for(let col=0;col<24;col++)
      for(let j=col;j<vertex.length;j+=24)vertex[j]=buf[at++];
    for(let j=0;j<vertex.length;j+=24) {
      check(vertex[j+13]<cols*rows && Math.max(vertex[j+16],vertex[j+17],vertex[j+18],vertex[j+19])<64);
      const weight=vertex[j+20]+vertex[j+21]+vertex[j+22]+vertex[j+23];
      check(weight>=252 && weight<=258);
    }
    let last=0;
    for (const draw of draws.values()) {
      const hi=draw.first+draw.length;
      for(let k=draw.start;k<draw.start+draw.count;k++) {
        const z=buf[at]|buf[at+ni]<<8|buf[at+2*ni]<<16|buf[at+3*ni]<<24;
        at++;
        last+=(z>>>1)^-(z&1);
        check(last>=draw.first && last<hi);
        index[k]=last-draw.first;
      }
    }
    // Retain only the palettes, never the full decompression scratch buffer.
    const frames=buf.buffer.slice(buf.byteOffset,buf.byteOffset+end);
    for(const p of poses.values())p.data=new Float32Array(frames,p.data.byteOffset-buf.byteOffset,p.data.length);
    return {id,cols,rows,tile,draws,poses,frames,vertex,index,atlas:bytes.subarray(128,128+paint)};
  }
  const api={decode,maxFile,families};
  if(typeof module==='object' && module.exports)module.exports=api;
  else root.SceneActorPack=api;
})(globalThis);
