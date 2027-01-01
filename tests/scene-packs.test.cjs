'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const {createHash,webcrypto}=require('node:crypto');
const SceneMap=require('../web/scene-map.js');
const SceneGeometry=require('../web/scene-geometry.js');
const ScenePack=require('../web/scene-pack.js');
const fzstd=require('../web/vendor/fzstd.js');
const worker=fs.readFileSync(require.resolve('../web/scene-worker.js'),'utf8');
const map='de_ancient';
const base='/viewer/';
const origin='https://boshgg.com';
function triangle() {
  const header=Buffer.alloc(72);
  header.write('CSM1'+map);
  [3,1,15].forEach((n,i)=>header.writeUInt32LE(n,60+4*i));
  return Buffer.concat([header,Buffer.from([0x28,0xb5,0x2f,0xfd,0x20,15,121,0,0,
    0,64,63,0,0,64,0,0,0,0,2,2,1,2,3])]);
}
const info=bytes=>({hash:createHash('sha256').update(bytes).digest('hex'),size:bytes.length});
const file=triangle();
const query={hosted:true,map,base,pack:info(file)};
const decode=b=>ScenePack.decode(b,map,fzstd,SceneGeometry);

test('compact mesh decodes world coordinates, indexes and material codes; rejects mismatches and invalid data',()=>{
  const mesh=decode(file);
  assert.deepEqual([...mesh.positions],[0,0,0,1,0,0,0,1,0]);
  assert.deepEqual([...mesh.indices],[0,1,2]);
  assert.deepEqual([...mesh.surfaces],[1,2,3]);
  assert.equal(mesh.chunks.length,1);
  for(const [offset,value] of [[3,88],[5,90],[59,1],[60,1],[67,255],[68,1],[72,1],[92,40],[95,16]]) {
    const changed=Buffer.from(file);
    changed[offset]=value;
    assert.throws(()=>decode(changed));
  }
  assert.throws(()=>decode(file.subarray(0,72)));
  assert.throws(()=>ScenePack.decode(file,'de_nuke',fzstd,SceneGeometry));
});

function harness({store,respond,location=origin+'/viewer/en/scene-worker.js',overrides}={}) {
  const messages=[], requests=[];
  const env={SceneMap,SceneGeometry,ScenePack,fzstd,self:{location:new URL(location)},crypto:webcrypto,
    setTimeout,clearTimeout,Uint8Array,URL,importScripts(){},
    fetch:async(url,options)=>{
      requests.push({url:String(url),options});
      return respond ? respond() : new Response(file);
    },
    postMessage:(message,buffers)=>messages.push({...message,buffers}),
    ...overrides};
  vm.createContext(env);
  vm.runInContext(worker,env);
  if (store) {
    env.indexedDB={};
    env.cache=async (op,key,value)=>{
      if (op==='purge') return key.forEach(k=>store.delete(k));
      return op==='get'?store.get(key):op==='delete'?store.delete(key):store.set(key,value);
    };
  }
  async function prepare(options) {
    messages.length=0;
    await env.self.onmessage({data:{...query,...options}});
    return messages.at(-1);
  }
  return {prepare,messages,requests};
}

test('shared classic worker decodes the base map without calling importScripts even when opening a new equipment group',async()=>{
  const scripts=['vendor/fzstd','scene-map','scene-geometry','scene-pack','scene-detail','scene-actor-pack','viewer-edge','scene-worker'];
  const code="'use strict';\n"+scripts.map(name=>fs.readFileSync(require.resolve('../web/'+name+'.js'),'utf8')).join('\n;\n');
  const messages=[];
  let imports=0;
  const env={location:new URL(origin+base+'scene-runtime.'+'f'.repeat(64)+'.js'),
    Uint8Array,URL,TextDecoder,TextEncoder,Blob,crypto:webcrypto,clearTimeout,setTimeout,
    importScripts(){imports++;},async fetch(){return new Response(file);},
    postMessage:m=>messages.push(m)};
  env.self=env;
  vm.runInNewContext(code,env);
  await env.onmessage({data:query});
  assert.equal(messages.at(-1).type,'ready');
  assert.deepEqual([...messages.at(-1).world.indices],[0,1,2]);
  assert.equal(typeof env.SceneDetail.open,'function');
  assert.equal(typeof env.SceneActorPack.decode,'function');
  await env.onmessage({data:{actors:true,id:'unknown'}});
  await env.onmessage({data:{detail:true,map:'invalid'}});
  assert.equal(imports,0);
});

test('hosted mobile worker loads only the requested public map without cookies or local files, including private mode',async()=>{
  const h=harness();
  const result=await h.prepare();
  assert.equal(result.type,'ready');
  assert.equal(result.buffers.length,3);
  assert.equal(result.source,'server');
  assert.equal(h.requests.length,1);
  const [{url,options}]=h.requests;
  assert.equal(url,origin+base+'scene-maps/'+map+'/'+query.pack.hash);
  assert.equal(options.credentials,'omit');
  assert.equal(options.priority,'high');
  assert.equal(options.mode,'same-origin');
  assert.equal(options.redirect,'error');
  assert.equal(options.referrerPolicy,'no-referrer');
  assert.ok(h.messages.some(m=>m.type==='download' && m.total===file.length && m.received===file.length));
  assert.deepEqual([...result.world.indices],[0,1,2]);
});

test('a suspended IndexedDB request cannot hold up a fresh map',async()=>{
  let opened=0;
  const h=harness({overrides:{indexedDB:{open(){opened++;return {};}},
    setTimeout:fn=>setTimeout(fn,1)}});
  assert.equal((await h.prepare()).source,'server');
  assert.equal(opened,1);
  assert.equal(h.requests.length,1);
});

test('reuses verified data offline, replaces stale or damaged cache and respects retry',async()=>{
  const store=new Map(), key='hosted:'+map;
  const h=harness({store});
  assert.equal((await h.prepare()).source,'server');
  assert.equal((await h.prepare()).source,'server-cache');
  assert.equal(h.requests.length,1);
  const offline=harness({store,respond(){throw new Error('offline');}});
  assert.equal((await offline.prepare()).source,'server-cache');
  assert.equal(offline.requests.length,0);
  store.get(key).bytes[3]^=8;
  assert.equal((await h.prepare()).source,'server');
  store.get(key).hash='0'.repeat(64);
  assert.equal((await h.prepare()).source,'server');
  assert.equal((await h.prepare({retry:true})).source,'server');
  assert.equal(h.requests.length,4);
  assert.equal(h.requests.at(-1).options.cache,'reload');
});

test('declines external URLs, invalid identifiers, oversized packets and incomplete or modified responses',async()=>{
  const h=harness();
  for(const fields of [{map:'../de_nuke'},{base:'https://example.org/'},{pack:{...query.pack,hash:'../x'}},
    {pack:{...query.pack,size:ScenePack.maxFile+1}},{pack:null}]) {
    assert.equal((await h.prepare(fields)).type,'error');
  }
  assert.equal(h.requests.length,0);
  const damaged=Buffer.from(file);
  damaged[85]^=1;
  for(const bytes of [damaged,file.subarray(1),Buffer.concat([file,file]),null]){
    const store=new Map();
    const bad=harness({store,respond:()=>bytes?new Response(bytes):new Response(null,{status:404})});
    assert.equal((await bad.prepare()).code,'network');
    assert.equal(store.size,0);
  }
});

test('manual overrides keep priority, never upload and can be removed to restore the online map',async()=>{
  const store=new Map([[map,file]]);
  const h=harness({store,overrides:{SceneMap:{...SceneMap,decode},SceneGeometry:{...SceneGeometry,prepare:m=>m}}});
  assert.equal((await h.prepare()).source,'cached');
  assert.equal(h.requests.length,0);
  assert.equal((await h.prepare({remove:true})).source,'server');
  assert.equal(store.has(map),false);
  assert.equal(h.requests.length,1);
  assert.equal((await h.prepare({file:{name:'wrong.vpk'}})).code,'mismatch');
  assert.equal(h.requests.length,1);
});

test('old collision-only imports can acquire detail, newly selected VPKs stay explicit overrides',async()=>{
  const store=new Map([[map,file]]);
  const h=harness({store,overrides:{
    SceneMap:{...SceneMap,decode,readMap:async()=>file},SceneGeometry:{...SceneGeometry,prepare:m=>m}
  }});
  assert.equal((await h.prepare({detailAvailable:true})).source,'legacy-cache');
  assert.equal((await h.prepare({detailAvailable:true,file:{name:map+'.vpk'}})).source,'cached');
  assert.equal((await h.prepare({detailAvailable:true})).source,'cached');
  assert.equal(h.requests.length,0);
});

test('model refresh evicts only the active map and requests a fresh copy even with a matching digest',async()=>{
  const keys=['detail:hd:','detail:full:','hosted:'];
  const untouched=[map,'actor:core',...keys.map(p=>p+'de_nuke'),'part:de_nuke:hd:0','user-data'];
  const remove=[...keys.map(p=>p+map),'part:'+map+':hd:0','part:'+map+':full:39'];
  const store=new Map([...untouched,...remove].map(key=>[key,file]));
  const h=harness({store});
  assert.equal((await h.prepare({remove:'models'})).source,'server');
  for (const k of untouched) assert.equal(store.get(k),file,k);
  for (const k of remove) assert.notEqual(store.get(k),file,k);
  assert.equal(h.requests[0].options.cache,'reload');
  assert.equal(store.get('hosted:'+map).hash,query.pack.hash);
});

function sceneUI(view='2d') {
  const workers=[],elements=new Map(),state={data:null};
  const element=id=>{
    if (!elements.has(id)) {
      const listeners={};
      elements.set(id,{style:{},dataset:{},classList:{toggle(){},contains(){return false;}},
        addEventListener(name,listener){listeners[name]=listener;},click(){listeners.click?.();},
        querySelectorAll(){return [];},setAttribute(){}});
    }
    return elements.get(id);
  };
  element('view-2d').parentElement=element('switch');
  const env={
    URL,location:{href:origin+base+'?view='+view},history:{replaceState(){}},
    window:{SceneMap,ScenePose:{timeline:()=>()=>({}),cameraFor:()=>null},
      SceneHud:{create:()=>({})},SceneRenderer:{create:()=>({upload(){},clear(){}})},
      ReplayHosted:true,ReplayScenePacks:{[map]:query.pack},ReplayServiceBase:base,addEventListener(){}},
    document:{body:element('body'),documentElement:element('html'),currentScript:{src:origin+base+'scene-viewer.js'},
      getElementById:element,addEventListener(){},querySelector:element},
    Worker:class {
      constructor(){workers.push(this);}
      terminate(){this.stopped=true;}
      postMessage(data){this.request=data;}
      send(data){this.onmessage({data});}
    },
    performance,ResizeObserver:class{observe(){}},setTimeout(){},clearTimeout(){}
  };
  vm.runInNewContext(fs.readFileSync(require.resolve('../web/scene-viewer.js'),'utf8'),env);
  const scene=env.window.ReplayScene.create({state,radar:{resize(){},cancelPointer(){}},updateUI(){}});
  return {state,scene,workers,element};
}

test('2D skips map requests, 3D requests only that map, a late result cannot replace a retry',()=>{
  const {state,scene,workers,element}=sceneUI();
  scene.prime(map);
  state.data={map,id:'local-abc'};
  scene.prepare();
  assert.equal(workers.length,0);
  element('view-3d').click();
  const first=workers[0];
  assert.equal(first.request.map,map);
  assert.equal(first.request.pack.hash,query.pack.hash);
  assert.ok(!JSON.stringify(first.request).includes(state.data.id));
  first.send({type:'download',source:'server',received:25,total:100});
  assert.match(element('scene-message').textContent,/25%/);
  element('view-2d').click();
  assert.ok(first.stopped);
  element('view-3d').click();
  workers[1].send({type:'error',code:'network'});
  assert.equal(element('scene-retry').hidden,false);
  assert.equal(element('scene-guide').hidden,true);
  element('scene-retry').click();
  assert.ok(workers[2].request.retry);
  first.send({type:'ready',source:'server',world:{}});
  assert.ok(scene.blocked);
  workers[2].send({type:'ready',source:'server-cache',world:{}});
  assert.equal(scene.blocked,false);
  element('scene-manage').click();
  assert.match(element('scene-message').textContent,/已缓存的在线地图/);
  assert.equal(element('scene-guide').hidden,true);
  assert.equal(element('scene-online').hidden,false);
  assert.equal(element('scene-browse').textContent,'选用其他地图版本');
  element('scene-close').click();
  element('view-2d').click();
  element('view-3d').click();
  assert.equal(workers.length,3);
});

test('refreshing the map keeps the replay at the selected time and survives a network failure',()=>{
  const {state,scene,workers,element}=sceneUI('3d');
  state.data={map,id:'test'};
  state.t=37;
  scene.prepare();
  workers[0].send({type:'ready',source:'server-cache',world:{}});
  element('scene-manage').click();
  const clear=element('scene-forget');
  assert.equal(clear.hidden,false);
  assert.match(clear.textContent,/重载模型/);
  clear.click();
  assert.equal(workers[1].request.remove,'models');
  assert.equal(workers[1].request.retry,true);
  workers[1].send({type:'error',code:'network'});
  assert.equal(element('scene-close').hidden,false);
  element('scene-close').click();
  assert.equal(scene.blocked,false);
  assert.equal(state.t,37);
  assert.equal(state.data.id,'test');
  assert.match(element('scene-notice').textContent,/保留原地图/);
});

test('3D direct links prime exactly one worker and keep the active match until a new one is ready',()=>{
  const {state,scene,workers}=sceneUI('3d');
  const controller=new AbortController();
  scene.prime(map,controller.signal);
  controller.abort();
  assert.ok(workers[0].stopped);
  scene.prime(map);
  state.data={map,id:'online'};
  scene.prepare();
  assert.equal(workers.length,2);
  workers[1].send({type:'ready',source:'server',world:{}});
  scene.prime('de_other');
  assert.equal(scene.blocked,false);
  scene.prepare();
  assert.equal(workers.length,2);
});

if (process.env.CS2_SCENE_PACK_DIR) {
  test('every exported online map passes the real worker and cache paths',async()=>{
    for (const name of Object.keys(require('../web/maps/manifest.json'))) {
      const bytes=fs.readFileSync(path.join(process.env.CS2_SCENE_PACK_DIR,name+'.csm'));
      const h=harness({store:new Map(),respond:()=>new Response(bytes)});
      const data={map:name,pack:info(bytes)};
      const msg=await h.prepare(data);
      assert.equal(msg.source,'server',name);
      assert.ok(msg.world.indices.length>3000);
      assert.ok(msg.world.indices.every(i=>i<msg.world.surfaces.length));
      assert.equal((await h.prepare(data)).source,'server-cache');
      assert.equal(h.requests.length,1);
    }
  });
}
