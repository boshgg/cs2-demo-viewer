// Build a view of the visible world surfaces without game files, materials,
// authoring metadata, model names, entities, scripts or native shaders.
import {readFileSync as read, mkdirSync, writeFileSync, renameSync} from 'node:fs';
import {resolve,join} from 'node:path';
import {zstdCompressSync, constants} from 'node:zlib';
import assert from 'node:assert/strict';
import {MeshoptSimplifier as reduce, MeshoptEncoder as order} from 'meshoptimizer';
await Promise.all([reduce.ready,order.ready]);
const [input,dest,map,budget]=process.argv.slice(2);
assert(input && dest && /^de_[a-z0-9_]{1,40}$/.test(map),'Expected scratch folder, output folder and map');
const base=resolve(input,map);
mkdirSync(dest,{recursive:true});
const file=read(join(base,'display.bin')), paint=read(join(base,'paint.webp')), shade=read(join(base,'shade.webp'));
const {grid,tile,border,count}=JSON.parse(read(join(base,'info.json')));
assert(grid>=1 && grid<=32 && grid*tile<=4096 && count<=grid*grid && border*4<tile);
assert(paint.length<=16*1024*1024 && shade.length<=8*1024*1024);
const low=[Infinity,Infinity,Infinity], high=low.map(()=>-Infinity);
const groups=[];
let source=0;
for(let off=0;off<file.length;){
  const nv=file.readUInt32LE(off),ni=file.readUInt32LE(off+4),id=file.readUInt32LE(off+8);
  assert(nv<=file.length/32 && ni<=file.length/4 && nv>=3 && ni%3===0 && ni>=3 && id<count);off+=12;
  const v=new Float32Array(file.buffer,file.byteOffset+off,nv*8);
  const color=file.readUInt32LE(off+28);
  const flags=color>>>24;
  const tint=Math.min(7,Math.max(0,Math.round((((color&255)+(color>>8&255)+(color>>16&255))/3-115)/20)));
  off+=nv*32;
  const indices=new Uint32Array(file.buffer,file.byteOffset+off,ni);
  off+=ni*4;
  const lo=[1e7,1e7,1e7],hi=[-1e7,-1e7,-1e7];
  for(let k=0;k<v.length;k+=8)for(let a=0;a<3;a++){
    const p=v[k+a];lo[a]=Math.min(lo[a],p);hi[a]=Math.max(hi[a],p);
  }
  for(let j=0;j<3;j++) {
    assert(Number.isFinite(lo[j]+hi[j]) && lo[j]>=-131072 && hi[j]<=131072);
    low[j]=Math.min(low[j],lo[j]);high[j]=Math.max(high[j],hi[j]);
  }
  const cell=j=>Math.floor((lo[j]+hi[j])/768)+256;
  groups.push({v,indices,bits:id|flags<<10|tint<<13,cell:cell(0)+cell(1)*1024+cell(2)*1048576,
    radius:Math.hypot(...hi.map((p,j)=>p-lo[j]))});
  source+=ni/3;
}
const tolerance=Number(budget??(source>6000000 ? .45 : source>3500000 ? .32 : .18));
assert(tolerance>=0 && tolerance<=1);
groups.sort((a,b)=>(b.bits&1024)-(a.bits&1024)||a.cell-b.cell);
const step=low.map((p,i)=>Math.ceil(Math.max(1,high[i]-p)*128/65534)/128);
const header=Buffer.alloc(128);
header.write('CSH1');header.write(map,4,'ascii');
[paint.length,shade.length,grid,tile,border,count].forEach((x,i)=>header.writeUInt32LE(x,72+i*4));
[...low,...step].forEach((v,i)=>header.writeFloatLE(v,96+i*4));
const result=[header,paint,shade];
let num=0,vertices=0,indices=0,blockV=0,blockI=0,peak=0;
const vert=new Uint16Array(850000*8), f16=new Float16Array(vert.buffer), triangles=new Uint32Array(2200000*3);
function flush(){
  if (!blockV) return;
  // Delta each lane separately. A block has a fixed maximum size and can
  // be decoded, checked and sent to the GPU without expanding the full level.
  const raw=Buffer.allocUnsafe(blockV*16+blockI*3);
  let at=0;
  for(let lane=0;lane<8;lane++){
    let prev=0;
    for(let i=lane;i<blockV*8;i+=8) {
      const value=vert[i];
      const diff=(value-prev)<<16>>16;
      const zig=(diff<<1)^(diff>>31);
      raw[at]=zig;raw[at+blockV]=zig>>>8;at++;
      prev=value;
    }
    at+=blockV;
  }
  let previous=0;
  for(let j=0;j<blockI;j++){
    const d=triangles[j]-previous;
    let z=(d<<1)^(d>>31);
    while(z>=128){raw[at++]=z|128;z>>>=7;}
    raw[at++]=z;
    previous=triangles[j];
  }
  const packed=zstdCompressSync(raw.subarray(0,at),{params:{[constants.ZSTD_c_compressionLevel]:9}});
  const part=Buffer.alloc(16);
  [packed.length,at,blockV,blockI].forEach((v,i)=>part.writeUInt32LE(v,i*4));
  result.push(part,packed);
  num++;vertices+=blockV;indices+=blockI;
  blockV=blockI=0;
}
for(const {v,indices:original,bits,radius} of groups){
  let idx=original;
  // Keep cut-outs, decals and light geometry intact. Never target a global
  // triangle percentage. Only merge features under the world-space tolerance.
  if(tolerance>0 && idx.length>256 && !(bits&5120)){
    const err=Math.min(tolerance,radius*.0035);
    // A perfectly flat surface can still contain separate UV charts (signs,
    // windows, box panels). Preserve seams and both texture projections.
    const attributes=new Float32Array(v.length/2);
    for (let i=0;i<v.length;i+=8) {
      const a=i/2;
      attributes[a]=v[i+3];attributes[a+1]=v[i+4];
      attributes[a+2]=v[i+5];attributes[a+3]=v[i+6];
    }
    const [out,error]=reduce.simplifyWithAttributes(idx,v,8,attributes,4,[3,3,8,8],null,
      Math.max(48,Math.ceil(idx.length*.066/3)*3),err,['ErrorAbsolute','PreserveFolds']);
    assert(error<=err+.0001);
    peak=Math.max(peak,error);
    if(out.length)idx=out;
  }
  if(idx===original)idx=idx.slice();
  const [remap,n]=order.reorderMesh(idx,true,true);
  if(blockV+n>131072 || blockI+idx.length>600000)flush();
  assert(n*8<=vert.length && idx.length<=triangles.length);
  for(let k=0;k<remap.length;k++){
    const index=remap[k];
    if(index>=n)continue;
    const j=k*8,p=(blockV+index)*8;
    for(let a=0;a<3;a++)vert[p+a]=Math.round((v[j+a]-low[a])/step[a]);
    vert[p+3]=bits;
    for(let a=0;a<2;a++) {
      let t=v[j+3+a];
      assert(Number.isFinite(t));
      f16[p+4+a]=Math.min(60000,Math.max(-60000,Math.round(t*2048)/2048));
      vert[p+6+a]=Math.round(16383*Math.max(0,Math.min(1,v[j+5+a])));
    }
  }
  for(let i=0;i<idx.length;i++)triangles[blockI+i]=idx[i]+blockV;
  blockI+=idx.length;blockV+=n;
}
flush();
[num,vertices,indices].forEach((n,i)=>header.writeUInt32LE(n,60+4*i));
assert(num>0 && num<=128 && vertices<=10000000 && indices<=36000000);
assert(tolerance>0 || indices===source*3);
const output=Buffer.concat(result);
assert(output.length<=80*1024*1024);
const dst=join(resolve(dest),map+(tolerance>0?'.hd.csh':'.full.csh'));
writeFileSync(dst+'.tmp',output);renameSync(dst+'.tmp',dst);
console.log(JSON.stringify({map,source,triangles:indices/3,vertices,blocks:num,step,peak,bytes:output.length}));
