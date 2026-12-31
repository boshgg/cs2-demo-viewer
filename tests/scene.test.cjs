'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const maps = require('../web/scene-map.js');
const geo = require('../web/scene-geometry.js');
const pose = require('../web/scene-pose.js');
const models = require('../web/scene-models.js');
const render = require('../web/scene-renderer.js');
const zstd = require('../web/vendor/fzstd.js');

function exampleKV3() {
  // v5 uncompressed record with one integer member. No game data in fixtures.
  const bytes=new Uint8Array(120+12+18), h=new DataView(bytes.buffer);
  const word=(i,v)=>h.setUint32(i,v,true);
  word(0,0x4b563305);word(28,6);word(32,1);word(40,2);word(48,30);
  word(72,12);word(80,18);word(96,2);word(108,1);
  bytes.set(new TextEncoder().encode('field\0'),120);
  word(128,1);word(132,1);word(136,0);word(140,193);
  bytes.set([9,11],144);word(146,0xffeedd00);
  return bytes;
}
function fixture(block=exampleKV3()) {
  const names=Buffer.from('vmdl_c\0maps/de_fixture\0world_physics\0');
  const tree=Buffer.concat([names,Buffer.alloc(21)]);
  tree.writeUInt16LE(0x7fff,names.length+6);
  tree.writeUInt32LE(28+block.length,names.length+12);
  tree.writeUInt16LE(0xffff,names.length+16);
  const vpk=Buffer.alloc(28), model=Buffer.alloc(28);
  vpk.writeUInt32LE(0x55aa1234);vpk.writeUInt32LE(2,4);vpk.writeUInt32LE(tree.length,8);
  model.writeUInt16LE(12,4);model.writeUInt32LE(8,8);model.writeUInt32LE(1,12);
  model.write('PHYS',16);model.writeUInt32LE(8,20);model.writeUInt32LE(block.length,24);
  const file=new Blob([vpk,tree,model,block,'unrelated member']);
  file.name='de_fixture.vpk';
  return file;
}

test('map file uses bounded slices of matching VPK and validates the KV3 lanes',async()=>{
  const file=fixture();
  file.arrayBuffer=()=>assert.fail('must not read the whole VPK');
  const bytes=await maps.readMap(file,'de_fixture');
  assert.deepEqual(bytes,exampleKV3());
  assert.equal(maps.decode(bytes,zstd).field,193);
  await assert.rejects(maps.readMap(file,'de_wrong'),/mismatch/);
  file.name='de_wrong.vpk';
  await assert.rejects(maps.readMap(file,'de_wrong'),/mismatch/);
  assert.throws(()=>maps.decode(bytes.subarray(0,130),zstd));
  new DataView(bytes.buffer).setUint32(60,0xffffffff,true);
  assert.throws(()=>maps.decode(bytes,zstd),/size/);
  assert.equal(maps.canonical('../maps/de_mirage'),false);
  for (const map of Object.keys(require('../web/maps/manifest.json'))) assert.ok(maps.canonical(map));
});

test('hosted map selection never fetches the game folder, even without IndexedDB',async()=>{
  const messages=[], requests=[];
  const env={SceneMap:maps, SceneGeometry:geo, fzstd:zstd, self:{}, importScripts(){},
    fetch:(...args)=>{requests.push(args);throw new Error('unexpected network');},
    postMessage:m=>messages.push(m)};
  vm.runInNewContext(fs.readFileSync(require.resolve('../web/scene-worker.js'),'utf8'),env);
  await env.self.onmessage({data:{map:'de_fixture',hosted:true}});
  assert.equal(messages.pop().code,'missing');
  await env.self.onmessage({data:{map:'de_fixture',hosted:true,file:fixture()}});
  assert.equal(messages.pop().code,'geometry');
  assert.equal(messages.pop().source,'file');
  assert.equal(requests.length,0);
});

function worldData() {
  const points = new Uint8Array(new Float32Array([10,-10,-10, 10,10,-10, 10,10,10, 10,-10,10]).buffer);
  const triangles = new Uint8Array(new Uint32Array([0,1,2,2,3,0]).buffer);
  const shape = {m_meshes:[{m_nCollisionAttributeIndex:0,m_Mesh:{
    m_Vertices:points,m_Triangles:triangles,m_Materials:[0,1]
  }},{m_nCollisionAttributeIndex:1}],m_hulls:[]};
  return {m_collisionAttributes:[{m_InteractAsStrings:['solid']},{m_InteractAsStrings:['playerclip']}],
    m_parts:[{m_rnShape:shape}],m_bindPose:[],m_surfacePropertyHashes:[4096,8192]};
}
test('map conserves coordinates, splits only material seams and rejects corrupt indices',()=>{
  const data=worldData(), mesh=geo.prepare(data);
  assert.equal(mesh.positions.length/3,6);
  assert.deepEqual(Array.from(mesh.indices,i=>mesh.surfaces[i]),[1,1,1,2,2,2]);
  assert.equal(geo.obstruction(mesh,[0,0,0],[1,0,0],100),10);
  assert.equal(geo.obstruction(mesh,[0,0,0],[-1,0,0],100),100);
  assert.equal(geo.obstruction(mesh,[0,0,0],[1,0,0],5),5);
  data.m_parts[0].m_rnShape.m_meshes[0].m_Mesh.m_Triangles[0]=10;
  assert.throws(()=>geo.prepare(data),/geometry/);
});

test('convex half-edge hulls preserve their perimeter and malformed loops stop',()=>{
  const data=worldData(),shape=data.m_parts[0].m_rnShape;
  const hull={m_VertexPositions:shape.m_meshes[0].m_Mesh.m_Vertices,
    m_Faces:Uint8Array.of(0),m_Edges:Uint8Array.of(1,0,0,0, 2,0,1,0, 3,0,2,0, 0,0,3,0)};
  shape.m_meshes=[];shape.m_hulls=[{m_nCollisionAttributeIndex:0,m_Hull:hull}];
  assert.deepEqual([...geo.prepare(data).indices],[0,1,2,0,2,3]);
  hull.m_Edges[4]=1;
  assert.throws(()=>geo.prepare(data),/geometry/);
});

const player=(id,fields={})=>({id,x:100,y:20,z:10,yaw:359,pitch:0,team:3,alive:true,connected:true,weapon:'AK-47',hp:100,...fields});
const a=player('A'), b=player('A',{x:110,yaw:1,pitch:-18,eyeHeight:46});
test('pose follows recorded eyes and takes the short arc, without interpolating deaths or teleports',()=>{
  const p=pose.interpolate(a,b,.05,.1);
  assert.equal(p.x,105);assert.equal(p.yaw,360);assert.equal(p.pitch,-9);
  assert.equal(p.height,55);
  for (const target of [{...b,id:'b'},{...b,alive:false},{...b,x:1600},{...b,team:2},null]) {
    assert.equal(pose.interpolate(a,target,.05,.1).x,100);
  }
  assert.equal(pose.interpolate(a,{...b,eyeHeight:0,crouching:true},.1,.1).height,46);
  assert.equal(pose.interpolate(a,b,.05,1).x,100);
});

function demo() {
  const c=player('B',{x:200,team:2});
  return {
    frames:[
      {round:1,t:0,players:[a,c],bomb:{state:'carried'},grenades:[{id:'G'}]},
      {round:1,t:.1,players:[c,b],bomb:{state:'planted',x:101,y:0,z:30}},
      {round:2,t:.15,players:[a,c]}
    ],
    shots:[{t:.045,playerId:'A',round:1}],
    utilities:[{round:1,id:'G',type:'smoke',start:0,end:.1,path:[{x:0,y:10,z:20,t:0},{x:20,y:40,z:50,t:.1}]}]
  };
}
test('seeking far ahead and back yields identical actor, throw, C4 and recoil state',()=>{
  const data=demo(),before=JSON.stringify(data),sample=pose.timeline(data);
  const first=sample(0,.05,'A');
  assert.equal(first.focus.x,105);
  assert.ok(first.focus.recoil>.75);
  assert.equal(first.props.length,1);
  assert.equal(first.props[0].x,10);
  assert.equal(sample(1,.14,'A').focus.x,110);
  assert.equal(sample(1,.12,'B').props[0].type,'c4');
  assert.equal(sample(2,.15,'A').focus.recoil,0);
  assert.deepEqual(sample(0,.05,'A'),first);
  assert.equal(JSON.stringify(data),before);
});

test('positive Source pitch looks down, yaw 90 looks north, chase camera respects cover',()=>{
  const pov=pose.view([0,0,0],0,0,16/9);
  const center=pose.project(pov,50,0,0);
  assert.equal(center.x,.5);assert.equal(center.y,.5);
  assert.ok(pose.project(pov,50,-5,0).x>.5);
  assert.ok(pose.project(pov,50,0,5).y<.5);
  assert.equal(pose.project(pov,-50,0,0),null);
  assert.ok(pose.axes(90,12).f[2]<0 && pose.axes(90).f[1]>.999);
  const sample=pose.timeline(demo())(0,.05,'A');
  const view=pose.cameraFor(sample,{mode:'follow',pitch:0,yaw:0,distance:120},1.6,()=>36);
  assert.equal(view.eye[0],75);
  assert.equal(view.eye[2],65);
  const real=pose.cameraFor(sample,{mode:'pov'},1.6);
  assert.deepEqual(real.eye,[105,20,65]);
  const free=pose.cameraFor(sample,{mode:'free',free:{eye:[12,23,34],yaw:0,pitch:20}},1.6);
  assert.deepEqual(free.eye,[12,23,34]);
});

test('frustum culling keeps intersecting chunks, coalesces visible draws, and skips back-facing cells',()=>{
  const m=pose.view([0,0,0],0,0,16/9).matrix, planes=render.frustum(m);
  const chunk=(x0,x1,start)=>({x0,x1,y0:-10,y1:10,z0:-10,z1:10,start,count:3});
  const counts=new Int32Array(4),offsets=new Int32Array(4);
  const list=[chunk(10,15,0),chunk(-3,15,3),chunk(-30,-20,6),chunk(10,30,9)];
  assert.equal(render.ranges(list,planes,counts,offsets),2);
  assert.deepEqual([...counts],[6,3,0,0]);
  assert.deepEqual([...offsets],[0,36,0,0]);
});

test('low-poly body and weapon rigs reuse the same finite buffers, with no hands for dead or scoped POV',()=>{
  const batch=models.makeBatch(),s=pose.timeline(demo())(0,.05,'A');
  const buffers=batch.groups.map(g=>g.data);
  for (const weapon of ['Knife','AK-47','M4A1','AWP','USP-S','Dual Berettas','Smoke Grenade','C4','MP9','']) {
    s.focus={...s.focus,raw:{...s.focus.raw,weapon}};
    s.actors[0]=s.focus;
    const groups=batch.world(s,pose.view([0,0,0],0,0,1.5),'follow');
    assert.ok(groups.reduce((n,g)=>n+g.count*g.shape.length/9,0)<3000);
    for(const [i,g] of batch.hands(s).entries()){
      assert.equal(g.data,buffers[i]);
      assert.ok(g.data.subarray(0,g.count*16).every(Number.isFinite));
    }
  }
  s.focus.raw.weapon='AWP';s.focus.raw.scoped=true;
  assert.ok(batch.hands(s).every(g=>g.count===0));
  s.focus.raw.scoped=false;s.focus.alive=false;
  assert.ok(batch.hands(s).every(g=>g.count===0));
});

if (process.env.CS2_SCENE_MAP_DIR) {
  test('all local map packages decode into bounded, contiguous triangle batches', {timeout:180000}, async()=>{
    for (const map of Object.keys(require('../web/maps/manifest.json'))) {
      const file=await fs.openAsBlob(path.join(process.env.CS2_SCENE_MAP_DIR,map+'.vpk'));
      file.name=map+'.vpk';
      const block=await maps.readMap(file,map);
      const m=geo.prepare(maps.decode(block,zstd));
      assert.ok(m.indices.length>3000 && m.positions.length>3000);
      assert.ok(m.indices.every(i=>i<m.surfaces.length && m.surfaces[i]<16));
      assert.equal(m.indices.length,m.chunks.reduce((n,c)=>n+c.count,0));
    }
  });
}
