// Only display geometry. These packets contain no VPK, textures, scripts,
// entity records or player data. Decoding runs in the existing map worker.
(function(root) {
  'use strict';
  const valid = ok => { if (!ok) throw new Error('pack'); };
  const headerSize = 72, maxFile = 8 * 1024 * 1024;
  function decode(bytes, map, zstd, geometry) {
    valid(bytes instanceof Uint8Array && bytes.length >= headerSize+5 && bytes.length <= maxFile);
    const header = new DataView(bytes.buffer,bytes.byteOffset,headerSize);
    valid(header.getUint32(0,false) === 0x43534d31); // CSM1
    valid(map.length < 56 && bytes.subarray(4+map.length,60).every(b=>b===0));
    for (let i=0;i<map.length;i++) valid(bytes[4+i] === map.charCodeAt(i));
    valid(new DataView(bytes.buffer,bytes.byteOffset+headerSize,4).getUint32(0,true)===0xfd2fb528);
    const nv=header.getUint32(60,true), nt=header.getUint32(64,true), size=header.getUint32(68,true);
    valid(nv>=3 && nv<=1500000 && nt>=1 && nt<=2000000);
    valid(size>=nv*4+nt*3 && size<=nv*13+nt*12 && size<=32*1024*1024);
    const raw=zstd.decompress(bytes.subarray(headerSize),new Uint8Array(size));
    valid(raw.byteLength===size);
    const positions=new Float32Array(3*nv),indices=new Uint32Array(3*nt);
    let at=0;
    function delta() {
      let n=0;
      for(let shift=0;shift<28;shift+=7) {
        valid(at<size-nv);
        const byte=raw[at++];
        n|=(byte&127)<<shift;
        if (byte<128) return (n>>>1)^-(n&1);
      }
      throw new Error('pack');
    }
    for(let axis=0;axis<3;axis++) {
      let value=0;
      for(let i=axis;i<positions.length;i+=3) {
        value+=delta();
        valid(Math.abs(value)<=131072*32);
        positions[i]=value/32;
      }
    }
    let index=0;
    for(let k=0;k<indices.length;k++) {
      index+=delta();
      valid(index>=0 && index<nv);
      indices[k]=index;
    }
    valid(at===size-nv);
    const surfaces=raw.slice(at);
    for (let i=0;i<nv;i++) valid(surfaces[i]<16);
    return geometry.partition(positions,indices,surfaces);
  }
  const api={decode,maxFile};
  if (typeof module==='object' && module.exports) module.exports=api;
  else root.ScenePack=api;
})(globalThis);
