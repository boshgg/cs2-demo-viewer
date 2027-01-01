const {test}=require('node:test');
const assert=require('node:assert/strict');
const {createHash,webcrypto}=require('node:crypto');
const {gzipSync}=require('node:zlib');
const fs=require('node:fs'),vm=require('node:vm');
const script=name=>fs.readFileSync(require.resolve('../web/'+name+'.js'),'utf8');
const origin='https://media.example.org',id='aaaabbbbccccddddeeeeffff',rev=id+'-12233';
const sha=(b,encoding='hex')=>createHash('sha256').update(b).digest(encoding);
const file=Buffer.from('public-data');
const pack={hash:sha(file),size:file.length};
function page(fetch){
  const env={fetch,AbortController,Response,Request,crypto:webcrypto,URL,URLSearchParams,Blob,
    TextDecoder,TextEncoder,Uint8Array,Headers,setTimeout,clearTimeout,atob,DecompressionStream,DOMException,
    ReplayEdge:{origin,files:{'offline-parser.wasm':pack,'maps/de_dust2.png':pack}}};
  vm.createContext(env);
  vm.runInContext(script('viewer-edge'),env);
  return env;
}

test('only exact assets are verified and fetched without browser credentials or URLs',async()=>{
  const requests=[];
  const env=page(async(url,options)=>{requests.push([url,options]);return new Response(file);});
  const client=env.ViewerEdge;
  const clean=await client.asset(env.ReplayEdge,'offline-parser.wasm');
  assert.equal(clean.headers.get('Content-Type'),'application/wasm');
  assert.equal(await clean.text(),String(file));
  const image=await client.asset(env.ReplayEdge,'maps/de_dust2.png');
  assert.equal(image.headers.get('Content-Type'),'image/png');
  const result=await client.scene(origin,'scene-actors/main',pack,{priority:'high',progress(){}});
  assert.deepEqual(Buffer.from(result),file);
  assert.equal(requests[0][0],origin+'/viewer/edge-v1/static/'+pack.hash+'/offline-parser.wasm');
  assert.equal(requests[2][0],origin+'/viewer/scene-actors/main/'+pack.hash);
  for(const [,options] of requests){
    assert.equal(options.credentials,'omit');
    assert.equal(options.redirect,'error');
    assert.equal(options.referrerPolicy,'no-referrer');
    assert.equal(options.mode,'cors');
    assert.equal(options.body,undefined);
    assert.equal(options.headers,undefined);
  }
  for(const p of ['app.js','../admin','api/demos','/maps/de_dust2.png','icons/z.svg?auth','demo.dem']){
    assert.equal(await client.asset({origin,files:{[p]:pack}},p),null);
  }
  for(const p of ['scene-maps/../../key','api/demos','scene-detail/new?q=1','//test']){
    assert.equal(await client.scene(origin,p,pack,{}),null);
  }
  for(const host of ['http://other.example','https://host.test/','https://localhost:8080','https://a@example.org']){
    assert.equal(await client.scene(host,'scene-maps/de_nuke',pack,{}),null);
  }
  assert.equal(requests.length,3);
});

test('a first visit uses a verified radar image and installed browsers reuse their local assets', async()=>{
  let hits=0;
  const env=page(async()=>{hits++; return new Response(file);});
  env.Image=class{async decode(){assert.match(this.src,/^blob:/);}};
  assert.equal(await env.ViewerEdge.radar('/viewer/maps/other.png'),null);
  assert.equal(await env.ViewerEdge.radar('https://example.org/viewer/maps/de_dust2.png'),null);
  const img=await env.ViewerEdge.radar('/viewer/maps/de_dust2.png');
  assert.ok(img instanceof env.Image);
  env.navigator={serviceWorker:{controller:{}}};
  assert.equal(await env.ViewerEdge.radar('/viewer/maps/de_dust2.png'),null);
  assert.equal(hits,1);
});

test('timeouts, redirects, wrong length and wrong digest do not reach any decoder; failures back off',async()=>{
  for(const failure of [
    ()=>new Response('changed-dat'),
    ()=>new Response('bad'),
    ()=>new Response('bad-too-long-for-this-file'),
    ()=>new Response(file,{status:206}),
    ()=>new Response(file,{status:302}),
    ()=>{throw Error('offline')},
    (_,opt)=>new Promise((_,reject)=>opt.signal.addEventListener('abort',()=>reject(Error('timeout'))))
  ]){
    let count=0;
    const env=page(async(...args)=>{count++;return failure(...args);});
    env.setTimeout=fn=>setTimeout(fn,10);
    for(let i=0;i<2;i++)assert.equal(await env.ViewerEdge.asset(env.ReplayEdge,'offline-parser.wasm'),null);
    assert.equal(count,1);
  }
});

test('scene worker automatically falls back to the exact same-origin object after corrupt edge bytes',async()=>{
  const header=Buffer.alloc(72);
  header.write('CSM1de_ancient');[3,1,15].forEach((n,i)=>header.writeUInt32LE(n,60+4*i));
  const triangle=Buffer.concat([header,Buffer.from([0x28,0xb5,0x2f,0xfd,0x20,15,121,0,0,0,64,63,0,0,64,0,0,0,0,2,2,1,2,3])]);
  const metadata={size:triangle.length,hash:sha(triangle)};
  for(const bad of [true,false]){
    const msgs=[],urls=[];
    const env=page(async(url,opt)=>{
      urls.push(String(url));
      return new Response(bad && opt.mode==='cors'? Buffer.alloc(triangle.length):triangle);
    });
    env.self=env;env.location=new URL('https://boshgg.com/viewer/scene-runtime.js');
    env.postMessage=m=>msgs.push(m);env.importScripts=()=>assert.fail('standalone worker');
    for(const name of ['vendor/fzstd','scene-map','scene-geometry','scene-pack','scene-worker'])vm.runInContext(script(name),env);
    await env.onmessage({data:{map:'de_ancient',hosted:true,base:'/viewer/',edge:origin,pack:metadata}});
    assert.equal(msgs.at(-1).type,'ready');
    const p='/viewer/scene-maps/de_ancient/'+metadata.hash;
    assert.deepEqual(urls,bad?[origin+p,'https://boshgg.com'+p]:[origin+p]);
  }
});

test('only guest-authorized, revision-bound rounds use the mirror; failures restore the primary packet',async()=>{
  const part={frames:[{round:1,t:1,players:[]}],paths:[],damage:[]};
  const bytes=gzipSync(JSON.stringify(part));
  const header={demo:{id,rounds:[{number:1,start:0,end:2}],duration:2,utilities:[],events:[]},
    revision:rev,parts:[{start:0,offset:0,count:1}]};
  for(const mode of ['private','public','changed','denied','unsupported']){
    const calls=[],edge=[];
    const env=page(async(url,opt)=>{
      edge.push(url);
      assert.equal(opt.credentials,'omit');
      assert.equal(opt.cache,'no-store');
      if(mode==='denied')return new Response('',{status:403});
      return new Response(mode==='changed'?gzipSync('false'):bytes);
    });
    if(mode==='unsupported')env.DecompressionStream=undefined;
    vm.runInContext(script('playback'),env);
    const data=await env.ReplayParts.open(id,{fetch:async url=>{
      calls.push(url);
      if(url.endsWith('/playback'))return Response.json(header,{headers:mode==='private'?{}:{'X-Viewer-Round-Hashes':sha(bytes,'base64')}});
      return Response.json(part);
    },position:new URLSearchParams('round=1')});
    assert.equal(data.frames[0].round,1);
    assert.equal(calls[0],'/api/demos/'+id+'/playback');
    assert.equal(calls.length,mode==='public'?1:2);
    assert.deepEqual(edge,['private','unsupported'].includes(mode)?[]:[origin+'/viewer/edge-v1/round/'+id+'/'+rev+'/0']);
  }
});

test('local IDs and unrelated revisions never leave the primary origin; user cancellation aborts an outstanding request',async()=>{
  let count=0;
  const env=page((_,opt)=>new Promise((_,reject)=>{count++;opt.signal.addEventListener('abort',()=>reject(Error('cancel')));}));
  const round=(k,r,i,ctrl)=>env.ViewerEdge.round(env.ReplayEdge,k,r,i,sha(file,'base64'),{signal:ctrl.signal});
  const controller=new AbortController();
  for(const [k,r,i] of [['local-'+id,rev,1],[id,'f'.repeat(24),1],[id,rev,60],[id,rev,-1],[id,rev,'0']]){
    assert.equal(await round(k,r,i,controller),null);
  }
  assert.equal(count,0);
  const p=round(id,rev,2,controller);
  controller.abort();
  assert.equal(await p,null);
  assert.equal(await round(id,rev,0,controller),null);
  assert.equal(count,1);
});
