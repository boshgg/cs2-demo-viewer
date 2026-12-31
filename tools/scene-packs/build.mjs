// Run outside the web root. Only the small, untextured output belongs in
// <data-dir>/scene-maps. The game installation is always opened read-only.
import { openAsBlob } from 'node:fs';
import { mkdir, readFile, writeFile, rename } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { constants, zstdCompressSync } from 'node:zlib';
import assert from 'node:assert/strict';
import { MeshoptEncoder, MeshoptSimplifier } from 'meshoptimizer';
import scene from '../../web/scene-map.js';
import geometry from '../../web/scene-geometry.js';
import packets from '../../web/scene-pack.js';
import fzstd from '../../web/vendor/fzstd.js';

const [input,out,...requested] = process.argv.slice(2);
if (!input || !out || resolve(input)===resolve(out)) throw Error('Usage: node build.mjs <csgo/maps> <output> [de_map ...]');
const manifest=JSON.parse(await readFile(new URL('../../web/maps/manifest.json',import.meta.url),'utf8'));
await Promise.all([MeshoptEncoder.ready,MeshoptSimplifier.ready,mkdir(out,{recursive:true})]);
for (const map of requested.length ? requested : Object.keys(manifest)) {
  assert(scene.canonical(map) && Object.hasOwn(manifest,map));
  const file=await openAsBlob(join(input,map+'.vpk'));
  file.name=map+'.vpk';
  const bytes=await scene.readMap(file,map);
  const original=geometry.prepare(scene.decode(bytes,fzstd));
  const {positions,indices,surfaces}=original;
  // Limit simplification error in Source world units, independent of the
  // enclosing sky box. Preserve folds such as stairs, railings and ramps.
  const tolerance = indices.length > 4500000 ? 2.25 : indices.length > 1500000 ? 1.6 : 1;
  const [idx,error]=MeshoptSimplifier.simplify(indices,positions,3,0,tolerance,
    ['ErrorAbsolute','Permissive','PreserveFolds']);
  assert(error<=tolerance+1e-4 && idx.length>0 && idx.length%3===0);
  const [remap,n]=MeshoptEncoder.reorderMesh(idx,true,true);
  const coords=new Int32Array(n*3), tones=new Uint8Array(n);
  for(let i=0;i<remap.length;i++) {
    const k=remap[i];
    if (k>=n) continue;
    for (let j=0;j<3;j++) coords[k*3+j]=Math.round(positions[3*i+j]*32);
    tones[k]=surfaces[i]&15;
  }
  const raw=Buffer.allocUnsafe(n*13+idx.length*4);
  let at=0;
  function delta(d) {
    let value=((d<<1)^(d>>31))>>>0;
    while (value>=128) {raw[at++]=(value&127)|128;value>>>=7;}
    raw[at++]=value;
  }
  for(let j=0;j<3;j++) {
    let prev=0;
    for(let i=j;i<coords.length;i+=3) {delta(coords[i]-prev);prev=coords[i];}
  }
  let prev=0;
  for(const i of idx) {delta(i-prev);prev=i;}
  raw.set(tones,at);at+=n;
  const header=Buffer.alloc(72);
  header.write('CSM1');
  header.write(map,4,'ascii');
  header.writeUInt32LE(n,60);header.writeUInt32LE(idx.length/3,64);header.writeUInt32LE(at,68);
  const compressed=zstdCompressSync(raw.subarray(0,at),{params:{[constants.ZSTD_c_compressionLevel]:14}});
  const pack=Buffer.concat([header,compressed]);
  // Verify every coordinate, index and surface using the same decoder as
  // mobile browsers, including the final spatial partition.
  const result=packets.decode(pack,map,fzstd,geometry);
  const expected=geometry.partition(result.positions,idx,tones);
  assert.deepEqual(result.indices,expected.indices);
  assert.deepEqual(result.surfaces,tones);
  for(let i=0;i<coords.length;i++) assert.equal(result.positions[i],coords[i]/32);
  const path=join(out,map+'.csm');
  await writeFile(path+'.tmp',pack);
  await rename(path+'.tmp',path);
  console.log(JSON.stringify({map,sourceTriangles:indices.length/3,triangles:idx.length/3,
    vertices:n,bytes:pack.length,error,groups:result.chunks.length}));
}
