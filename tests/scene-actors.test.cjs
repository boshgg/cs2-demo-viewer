'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const {createHash,webcrypto}=require('node:crypto');
const actors=require('../web/scene-actors.js');
const reader=require('../web/scene-actor-pack.js');
const fzstd=require('../web/vendor/fzstd.js');
const script=name=>fs.readFileSync(require.resolve('../web/'+name),'utf8');

// A 3-vertex, 3-pose uncompressed Zstd frame. No proprietary assets or
// external encoder are required for the decoder/worker regression tests.
function fixture() {
  const header=Buffer.alloc(128), img=Buffer.alloc(48), block=Buffer.alloc(12);
  const desc=Buffer.alloc(32), poseSize=32+772*4;
  const poses=Buffer.alloc(3*poseSize), vertex=Buffer.alloc(72), index=Buffer.alloc(12);
  desc.write('ak47');desc.writeUInt32LE(3,20);desc.writeUInt32LE(3,28);
  for(const [i,prefix] of ['v','w','c'].entries()){
    const offset=i*poseSize;
    poses.write(prefix+'_ak47',offset);
    poses.writeUInt32LE(64,offset+16);
    poses.writeUInt32LE(1,offset+20);
    poses.writeFloatLE(i+1,offset+32);
  }
  vertex.fill(255,60,63);
  index.set([0,2,2]);
  const raw=Buffer.concat([desc,poses,vertex,index]);
  block.set([0x28,0xb5,0x2f,0xfd,0xa0]);
  block.writeUInt32LE(raw.length,5);block.writeUIntLE(raw.length*8+1,9,3);
  img.write('RIFF');img.writeUInt32LE(img.length-8,4);img.write('WEBPVP8 ',8);
  img.writeUInt32LE(img.length-20,16);img[26]=img[28]=64;
  header.write('CSA1main');
  [1,3,3,3,img.length,1,1,64,raw.length,raw.length+block.length]
    .forEach((v,i)=>header.writeUInt32LE(v,20+4*i));
  return Buffer.concat([header,img,block,raw]);
}
const file=fixture();
const pack={size:file.length,hash:createHash('sha256').update(file).digest('hex')};

test('CSA1 validates draw boundaries, weights, bones, materials and animation data',()=>{
  const part=reader.decode(file,'main',fzstd);
  assert.equal(part.index.BYTES_PER_ELEMENT,2);
  assert.deepEqual([...part.index],[0,1,2]);
  assert.equal(part.vertex[20],255);
  assert.deepEqual([...part.draws.keys()],['ak47']);
  assert.equal(part.poses.get('w_ak47').data[0],2);
  assert.equal(part.poses.get('c_ak47').data.buffer,part.frames);
  assert.equal(part.frames.byteLength,32+3*(32+4*772));
  const p=file.length-84;
  for(const [i,x] of [[0,2],[4,0],[23,2],[28,4],[32,4],[36,80],[40,11],[44,12],[48,63],
      [55,255],[56,1],[128,0],[154,63],[176,1],[188,32],[208,2],[220,115],[236,65],[240,2],
      [255,0x7f],[p+39,1],[p+48,64],[p+60,0],[p+72,12],[p+74,32]]){
    const bad=Buffer.from(file);
    bad[i]=x;
    assert.throws(()=>reader.decode(bad,'main',fzstd),'invalid byte '+i);
  }
  assert.throws(()=>reader.decode(file,'gear',fzstd));
  assert.throws(()=>reader.decode(file.subarray(0,248),'main',fzstd));
  assert.throws(()=>reader.decode(file,'main',{decompress:()=>Buffer.alloc(100)}));
});

test('actor worker verifies bytes and reuses valid offline data without cookies or arbitrary URLs',async()=>{
  const memory=new Map(), out=[], requests=[];
  const env={URL,Uint8Array,Blob,SceneActorPack:reader,fzstd,importScripts(){},
    crypto:webcrypto,clearTimeout,setTimeout,indexedDB:{},
    self:{location:new URL('https://site.test/viewer/en/scene-worker.js')},
    async fetch(url,opt){requests.push([String(url),opt]);return new Response(file);},
    postMessage(msg,transfer){out.push({msg,transfer});}};
  vm.runInNewContext(script('scene-worker.js'),env);
  env.cache=async(op,k,v)=>op==='get'?memory.get(k):memory.set(k,v);
  async function call(extra={}){
    await env.self.onmessage({data:{actors:true,id:'main',base:'/viewer/',pack,...extra}});
    return out.at(-1).msg;
  }
  for (const data of [{id:'../../main'},{base:'https://other.test/viewer/'},
    {pack:{...pack,size:reader.maxFile+1}}, {pack:{...pack,hash:'invalid'}}]){
    assert.equal((await call(data)).type,'error');
  }
  assert.equal(requests.length,0);
  const result=await call();
  assert.equal(result.type,'actors');
  assert.equal(result.layer.id,'main');
  assert.equal(result.bitmap.type,'image/webp');
  assert.equal(out.at(-1).transfer.length,3);
  assert.equal(requests[0][0],'https://site.test/viewer/scene-actors/main/'+pack.hash);
  assert.equal(requests[0][1].credentials,'omit');
  assert.equal(requests[0][1].mode,'same-origin');
  assert.equal(requests[0][1].priority,'auto');
  assert.equal((await call()).type,'actors');
  assert.equal(requests.length,1);
  memory.get('actor:main').bytes[0]=2;
  assert.equal((await call()).type,'actors');
  assert.equal(requests.length,2);
  assert.equal((await call({pack:{...pack,hash:'a'.repeat(64)}})).type,'error');
  assert.equal((await call({retry:true})).type,'actors');
  assert.equal(requests.at(-1)[1].cache,'reload');
});

function environment(){
  const jobs=[], installed=new Set(), events=[], timers=new Map();
  let now=1000;
  const env={window:{},Image:class{}, Date:{now:()=>now},
    setTimeout(f,d){timers.set(f,now+d);return f;}, clearTimeout(k){timers.delete(k);},
    ReplayServiceBase:'/viewer/',ReplaySceneActors:Object.fromEntries(reader.families.map(id=>[id,pack])),
    SceneQuality:{toImage:async bitmap=>bitmap},
    Worker:class{
      constructor(){jobs.push(this);}
      postMessage(req){this.req=req;}
      terminate(){this.stopped=true;}
      finish(type='actors'){
        return this.onmessage({data:{type,layer:{id:this.req.id},bitmap:{close(){events.push('close');}}}});
      }
    }};
  vm.runInNewContext(script('icons.js'),env);
  env.ReplayIcons=env.window.ReplayIcons;
  vm.runInNewContext(script('scene-actors.js'),env);
  const renderer={articulated:()=>({has:id=>installed.has(id),install:layer=>installed.add(layer.id)})};
  const make=(weapon,team=3,alive=true)=>({alive,team,raw:{weapon}});
  const sample={focus:make('AK-47'),actors:[make('P250'),make('P90',2,false)],props:[{type:'he'}]};
  const manager=env.SceneActors.stream('worker',()=>{events.push('refresh');manager.request(renderer,sample);});
  function advance(ms) {
    now+=ms;
    for (const [f,time] of [...timers])if(time<=now){timers.delete(f);f();}
  }
  return {env,jobs,events,timers,installed,manager,request:()=>manager.request(renderer,sample),sample,make,advance};
}

test('replay loads the shared rig, focused weapon, living opponents and flying gear only',async()=>{
  const {env,jobs,events,manager,request,installed,make,timers}=environment();
  const key=env.SceneActors.weapon;
  for(const [w,k] of [['Knife','knifect'],['USP-S','usps'],['M4A1','m4a1s'],['weapon_m4a1','m4a4'],
      ['Dual Berettas','elite'],['Smoke Grenade','smoke'],['Flashbang','flash'],['HE Grenade','he']]){
    assert.equal(key(make(w)),k);
  }
  assert.equal(key(make('knife',2)),'knifet');
  assert.equal(jobs.length,0);
  request();request();
  for (const [i,id] of ['core','main','pistols','gear'].entries()){
    assert.equal(jobs.length,i+1);
    assert.equal(jobs[i].req.id,id);
    assert.equal(jobs[i].req.actors,true);
    await jobs[i].finish();
  }
  assert.deepEqual([...installed],['core','main','pistols','gear']);
  assert.equal(events.filter(e=>e==='close').length,4);
  assert.equal(jobs.length,4);
  assert.equal(timers.size,0);
  manager.reset();
});

test('2D cancels unfinished equipment, keeps the resident rig and rejects late worker messages',async()=>{
  const {jobs,request,manager,installed,timers,sample,make,advance}=environment();
  request();await jobs[0].finish();
  manager.pause();
  assert.ok(jobs[1].stopped);
  await jobs[1].finish();
  advance(120000);
  assert.deepEqual([...installed],['core']);
  assert.equal(timers.size,0);
  assert.equal(jobs.length,2);
  request();
  assert.equal(jobs[2].req.id,'main');
  sample.focus=make('MP9');sample.actors=[];sample.props=[];
  request();
  await jobs[2].finish();
  assert.equal(jobs[3].req.id,'smg');
  manager.reset();
  await jobs[3].finish();
  assert.ok(!installed.has('smg'));
  assert.equal(timers.size,0);
});

test('paused replay retries failed actors once, including when the clock never advances',async()=>{
  const {jobs,request,manager,timers,advance}=environment();
  request();
  await jobs[0].finish('error');
  advance(29999);assert.equal(jobs.length,1);
  advance(1);assert.equal(jobs.length,2);
  assert.ok(jobs[1].req.retry);
  advance(90001);advance(120000);
  request();
  assert.equal(jobs.length,2);
  assert.equal(timers.size,0);
  manager.reset();request();assert.equal(jobs.length,3);
});

test('poses are deterministic under seeking and keep the grip stable as the legs move',()=>{
  const {poses}=reader.decode(file,'main',fzstd);
  // Character code 50 gives the cycle a zero phase offset.
  const actor={height:64,speed:0,id:'12',yaw:0,dx:1,dy:0,raw:{}};
  const get=(time=1)=>{
    const output=new Float32Array(64*12);
    actors.animate(output,actor,time,poses,poses,'ak47');
    return output;
  };
  assert.equal(get()[0],2);
  actor.height=46;assert.equal(get()[0],3);
  actor.height=55;assert.equal(get()[0],2.5);
  actor.height=64;actor.speed=240;
  const stride=9*12+4, data=new Float32Array(stride*2);
  data[0]=6;data[stride]=10;data[stride-4]=4;data[stride*2-4]=8;
  poses.set('run_n',{data,stride,count:2,duration:1});
  const pos=get(1.25);
  assert.equal(pos[0],8);
  assert.equal(pos[9*12+3],6);
  assert.equal(pos[23*12+3],6);
  assert.equal(get(1.5)[0],10);
  assert.deepEqual(get(1.25),pos);
});

if(process.env.CS2_SCENE_ACTOR_DIR) test('all display packs retain the complete equipment set and sampled gait',()=>{
  const packs=new Map();
  for(const id of reader.families){
    const bytes=fs.readFileSync(path.join(process.env.CS2_SCENE_ACTOR_DIR,id+'.csa'));
    const part=reader.decode(bytes,id,fzstd);
    for(const draw of part.draws.values()){
      const section=part.index.subarray(draw.start,draw.start+draw.count);
      assert.ok(section.every(v=>v<draw.length),id+' draw uses local indices');
    }
    packs.set(id,part);
  }
  assert.equal(actors.byKey.size,44);
  const core=packs.get('core');
  for(const [key,id] of actors.byKey){
    const item=packs.get(id);
    assert.ok(item.draws.get(key)?.count>0,key);
    for(const [movement,height,speed] of [['stand',64,0],['air',64,200],['air',46,80],['walk',64,105],['run',64,230],['crouch',46,76]]){
      for(const [dx,dy] of [[1,0],[0,1],[0,-1],[-1,0]]){
        const state={raw:{movement},id:'034',dx,dy,yaw:0,height,speed};
        const output=new Float32Array(64*12);
        actors.animate(output,state,180.12,item.poses,core.poses,key);
        assert.ok(output.every(Number.isFinite),key+' '+movement);
      }
    }
  }
});
