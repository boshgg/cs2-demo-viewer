// CSH1 is a view-only, chunked static display layer. Decode one small block
// at a time on the map worker, and release the CPU copy after GPU upload.
(function(root){
  'use strict';
  const maxFile=80*1024*1024;
  const valid=ok=>{if (!ok) throw new Error('detail');};
  // Draw consecutive chunks relative to their lowest referenced vertex.
  // Native 16-bit indices cut GPU memory without welding vertices or losing
  // any faces. WebGL2 reserves 0xffff for primitive restart. A future pack
  // with a single very wide chunk can still use the original 32-bit path.
  function compact(index,chunks){
    const runs=[];
    let run;
    for(let n=0;n<chunks.length;n++){
      const {start,count}=chunks[n];
      let lo=Infinity,hi=-1;
      for(let j=start,end=start+count;j<end;j++){
        lo=Math.min(lo,index[j]);hi=Math.max(hi,index[j]);
      }
      if(hi-lo>=65535)return {index,runs:[{base:0,first:0,end:chunks.length}]};
      if(!run || Math.max(hi,run.high)-Math.min(lo,run.base)>=65535){
        run={first:n,end:n,base:lo,high:hi};
        runs.push(run);
      }
      run.base=Math.min(run.base,lo);run.high=Math.max(run.high,hi);run.end++;
    }
    const local=new Uint16Array(index.length);
    for(const {base,first,end} of runs){
      const last=chunks[end-1],stop=last.start+last.count;
      for(let j=chunks[first].start;j<stop;j++)local[j]=index[j]-base;
    }
    return {index:local,runs};
  }
  function open(bytes,map) {
    valid(bytes instanceof Uint8Array && bytes.length>=256 && bytes.length<=maxFile);
    const h=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
    const u=i=>h.getUint32(i,true),f=i=>h.getFloat32(i,true);
    valid(u(0)===0x31485343 && map.length<56);
    for(let i=0;i<56;i++) valid(bytes[i+4]===(map.charCodeAt(i)||0));
    const blocks=u(60),nv=u(64),ni=u(68),paint=u(72),light=u(76);
    const grid=u(80),tile=u(84),border=u(88),surfaces=u(92);
    const origin=[f(96),f(100),f(104)],step=[f(108),f(112),f(116)];
    valid(blocks>0 && blocks<=128 && nv>=3 && nv<=10000000 && ni>=3 && ni<=36000000 && ni%3===0);
    valid(paint>12 && paint<=16*1024*1024 && light>12 && light<=8*1024*1024 &&
      128+paint+light+16*blocks<bytes.length);
    valid(grid>0 && grid<=32 && tile>=32 && tile<=512 && border>0 && 4*border<tile &&
      grid*tile<=4096 && surfaces>0 && surfaces<=grid*grid);
    valid(origin.every(n=>Math.abs(n)<=131072) && step.every(n=>n>0 && n<=4));
    const info={blocks,nv,ni,grid,tile,border,surfaces,origin,step};
    function webp(offset,length) {
      valid(u(offset)===0x46464952 && u(offset+8)===0x50424557 && u(offset+4)+8===length);
      return bytes.subarray(offset,offset+length);
    }
    const albedo=webp(128,paint),shade=webp(128+paint,light);
    let at=128+paint+light,v=0,i=0,n=0;
    function next(zstd) {
      valid(n<blocks && at+20<=bytes.length);
      const len=u(at),rawSize=u(at+4),numV=u(at+8),numI=u(at+12);
      at+=16;
      valid(len>=5 && at+len<=bytes.length && u(at)===0xfd2fb528);
      valid(numV>=3 && numV<=850000 && numI>=3 && numI%3===0 && numI<=6600000 &&
        v+numV<=nv && i+numI<=ni && rawSize>=16*numV+numI && rawSize<=16*numV+3*numI);
      const raw=zstd.decompress(bytes.subarray(at,at+len),new Uint8Array(rawSize));
      valid(raw.length===rawSize);
      at+=len;
      const vertex=new Uint16Array(numV*8),index=new Uint32Array(numI);
      let k=0;
      for(let lane=0;lane<8;lane++){
        let last=0;
        for(let j=lane;j<vertex.length;j+=8) {
          const z=raw[k]|raw[k+numV]<<8;
          last=last+((z>>>1)^-(z&1))&65535;
          vertex[j]=last;
          k++;
        }
        k+=numV;
      }
      for(let j=0;j<vertex.length;j+=8) {
        valid((vertex[j+3]&1023)<surfaces && (vertex[j+4]&31744)!==31744 && (vertex[j+5]&31744)!==31744);
        valid(vertex[j+6]<16384 && vertex[j+7]<16384);
      }
      let last=0;
      const chunks=[];
      // Short spans keep visibility tight even for a single draw that
      // distributes thousands of props throughout a whole map.
      for(let start=0;start<numI;start+=3072) {
        let x0=65535,y0=x0,z0=x0,x1=0,y1=0,z1=0;
        const end=Math.min(numI,start+3072);
        for(let j=start;j<end;j++){
          let z=raw[k++];
          if(z>=128) {
            const b=raw[k++];
            z=(z&127)|(b&127)<<7;
            if(b>=128) {const c=raw[k++];valid(c<128);z|=c<<14;}
          }
          last+=(z>>>1)^-(z&1);
          valid(last>=0 && last<numV);
          index[j]=last;
          const p=last*8,x=vertex[p],y=vertex[p+1],zv=vertex[p+2];
          x0=Math.min(x0,x);x1=Math.max(x1,x);
          y0=Math.min(y0,y);y1=Math.max(y1,y);
          z0=Math.min(z0,zv);z1=Math.max(z1,zv);
        }
        chunks.push({start,count:end-start,
          x0:origin[0]+step[0]*x0,y0:origin[1]+step[1]*y0,z0:origin[2]+step[2]*z0,
          x1:origin[0]+step[0]*x1,y1:origin[1]+step[1]*y1,z1:origin[2]+step[2]*z1});
      }
      valid(k===rawSize);
      v+=numV;i+=numI;n++;
      if(n===blocks) valid(at===bytes.length && v===nv && i===ni);
      return {vertex,chunks,...compact(index,chunks)};
    }
    return {info,albedo,shade,next};
  }
  const api={maxFile,open,compact};
  if(typeof module==='object' && module.exports)module.exports=api;
  else root.SceneDetail=api;
})(globalThis);
