import {readFileSync, mkdirSync, writeFileSync, renameSync} from 'node:fs';
import {join} from 'node:path';
import {zstdCompressSync, constants} from 'node:zlib';
import assert from 'node:assert/strict';

const [src,dest]=process.argv.slice(2);
assert(src && dest,'Expected a scratch directory and a destination');
mkdirSync(dest,{recursive:true});
for (const id of ['core','main','gear','pistols','smg','rifles','heavy']) {
  const file=readFileSync(join(src,id+'.display'));
  assert.equal(file.toString('ascii',0,4),'CSA1');
  assert.equal(file.toString('ascii',4,4+id.length),id);
  const n=file.readUInt32LE(28), m=file.readUInt32LE(32);
  const start=128+file.readUInt32LE(36);
  const raw=file.subarray(start), packed=Buffer.allocUnsafe(raw.length);
  const v=raw.length-m*4-n*24, i=v+n*24;
  assert(v>0 && n<=300000 && m<=1200000);
  raw.copy(packed,0,0,v);
  // Shuffle by byte lane, keeping the original full topology and UV seams.
  // Zigzag deltas improve locality, especially along repeated small details.
  for (let col=0;col<24;col++) {
    for (let k=0;k<n;k++) packed[v+col*n+k]=raw[v+k*24+col];
  }
  let last=0;
  for(let k=0;k<m;k++) {
    const next=raw.readUInt32LE(i+k*4), d=next-last;
    assert(next<n);
    const z=(d<<1)^(d>>31);
    for(let col=0;col<4;col++)packed[i+col*m+k]=z>>>(8*col);
    last=next;
  }
  const block=zstdCompressSync(packed,{params:{[constants.ZSTD_c_compressionLevel]:15}});
  const header=file.subarray(0,start);
  header.writeUInt32LE(packed.length,52);
  header.writeUInt32LE(block.length,56);
  const out=Buffer.concat([header,block]);
  assert(out.length<=8*1024*1024);
  const target=join(dest,id+'.csa');
  writeFileSync(target+'.tmp',out);
  renameSync(target+'.tmp',target);
  console.log(id,n,m/3,out.length);
}
