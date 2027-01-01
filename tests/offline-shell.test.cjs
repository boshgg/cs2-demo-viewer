const {test}=require('node:test');
const assert=require('node:assert/strict'), fs=require('node:fs'), vm=require('node:vm');
function worker(online,installed=true) {
  const scope='https://example.test/viewer/', handlers={}, cached=installed?new Response('installed bundle'):undefined;
  const sandbox={viewerRelease:'next', URL, Request, Response, self:{registration:{scope},addEventListener:(type,fn)=>handlers[type]=fn},
    caches:{match:async()=>cached}, fetch:async()=>{if(!online)throw Error('offline');return new Response('deployed version');}};
  vm.runInNewContext(fs.readFileSync(require.resolve('../web/offline-shell.js'),'utf8'),sandbox);
  return path=>{let res;handlers.fetch({request:new Request(scope+path),respondWith:r=>{res=r}});return res;};
}
test('online pages and workers follow deployment, offline reload uses installed bundle, private API bypasses cache',async()=>{
  assert.equal(await (await worker(true)('statistics.html?demo=one')).text(),'deployed version');
  assert.equal(await (await worker(false)('hosted-config.js')).text(),'installed bundle');
  assert.equal(worker(false)('api/demos/private'),undefined);
});

test('only versioned workers and page bundles are cache-first, with a network fallback during updates',async()=>{
  const script='scene-runtime.'+'a'.repeat(64)+'.js';
  for(const file of [script,'page-index.'+'b'.repeat(64)+'.js','en/page-statistics.'+'1'.repeat(64)+'.js',
      'page-index.'+'c'.repeat(64)+'.css','en/page-bootstrap.'+'9'.repeat(64)+'.js']){
    for (const online of [true,false]) assert.equal(await (await worker(online)(file)).text(),'installed bundle');
    assert.equal(await (await worker(true,false)(file)).text(),'deployed version');
  }
  for(const other of ['scene-runtime.js',script.slice(1),'en/'+script,'scene-worker.js',script.replace('a.','X.'),
      'page-index.css','page-index.'+'0'.repeat(63)+'.css','scene-runtime.'+'a'.repeat(64)+'.css']){
    assert.equal(await (await worker(true)(other)).text(),'deployed version');
  }
});

test('versioned 3D payloads bypass the shell while decoder scripts remain available offline',async()=>{
  for(const folder of ['scene-maps','scene-detail','scene-actors']){
    assert.equal(worker(true)(folder+'/id/hash'),undefined);
    assert.equal(worker(false)(folder+'/id/hash'),undefined);
  }
  assert.equal(await (await worker(false)('scene-actors.js')).text(),'installed bundle');
});

const {webcrypto,createHash}=require('node:crypto');
const source=fs.readFileSync(require.resolve('../web/offline-shell.js'),'utf8');
const scope='https://example.test/viewer/', href=path=>new URL(path,scope).href;
const parser='offline-parser.wasm';
const digest=text=>createHash('sha256').update(text).digest('hex');
test('a stalled navigation can use its own installed shell while a fresh response or explicit reload wins',async()=>{
  const events={},timers=new Set(),calls=[],matches=[];
  let answer;
  const sandbox={viewerRelease:'new',URL,Response,
    self:{registration:{scope},addEventListener:(name,fn)=>events[name]=fn},
    fetch:req=>new Promise(resolve=>{calls.push(req.url);answer=body=>resolve(new Response(body));}),
    caches:{match:async(url,opts)=>{
      assert.equal(opts.cacheName,'cs2-viewer-shell-/viewer/-new');
      matches.push(url);
      if(url!==href('statistics.html'))return new Response('cached '+url);
    }},
    setTimeout:(fn,ms)=>{assert.equal(ms,2500);timers.add(fn);return fn;},
    clearTimeout:fn=>timers.delete(fn)};
  vm.runInNewContext(source,sandbox);
  const load=(path,cache='default',mode='navigate')=>{
    let result;
    events.fetch({request:{url:href(path),method:'GET',mode,cache},respondWith:v=>result=v});
    return result;
  };
  const expire=()=>{assert.equal(timers.size,1);for(const fn of timers)fn();};
  const slow=load('en/?demo=local-example&round=17');
  expire();
  assert.equal(await (await slow).text(),'cached '+href('en/'));
  answer('late');
  assert.equal(timers.size,0);
  assert.deepEqual(matches,[href('en/')]);
  const fast=load('analysis.html');
  answer('live');
  assert.equal(await (await fast).text(),'live');
  assert.equal(timers.size,0);
  const missing=load('statistics.html?mode=multi');
  expire();
  await new Promise(resolve=>setImmediate(resolve));
  answer('eventual');
  assert.equal(await (await missing).text(),'eventual');
  for(const [path,cache,mode] of [['','reload'],['en/','no-store'],['index.html','default','cors'],['unknown.html'],['offline-worker.js']]){
    const res=load(path,cache,mode);
    assert.equal(timers.size,0);
    answer('fresh');assert.equal(await (await res).text(),'fresh');
  }
  assert.equal(load('api/library/demos'),undefined);
  assert.deepEqual(matches,[href('en/'),href('statistics.html')]);
  assert.equal(calls.length,8);
});
function installer(oldParser) {
  const assets=['./','en/',...Array.from({length:212},(_,i)=>'app-'+i+'.js')];
  assets.splice(55,0,parser);
  const previous='cs2-viewer-shell-/viewer/-old';
  const events={}, batches=[], stored=new Map();
  let installed=false, interrupted=false;
  const cache={
    keys:async()=>[...stored.keys()].map(url=>new Request(url)),
    addAll:async requests=>{
      const paths=Array.from(requests,r=>r.url.slice(scope.length));
      batches.push(paths);
      if (interrupted && paths.includes('app-19.js')) throw Error('interrupted');
      for (const req of requests) stored.set(req.url,new Response(req.url));
    },
    put:async(url,res)=>stored.set(String(url),res),
  };
  const sandbox={viewerRelease:'new', viewerParser:digest('matching'), crypto:webcrypto, URL,Request,Response,
    self:{registration:{scope},addEventListener:(name,fn)=>events[name]=fn,skipWaiting:()=>{installed=true;}},
    caches:{open:async()=>cache, keys:async()=>['unrelated-cache',previous,'cs2-viewer-shell-/viewer/-new'],
      match:async (url,options)=>{
        assert.equal(options.cacheName,previous);
        assert.equal(String(url),href(parser));
        return oldParser && new Response(oldParser);
      }},
    fetch:async url=>{assert.equal(String(url),href('offline-assets.json'));return Response.json(assets);}
  };
  vm.runInNewContext(source,sandbox);
  return {batches,stored,installed:()=>installed,install(fail=false) {
    interrupted=fail;
    let done;
    events.install({waitUntil:promise=>done=promise});
    return done;
  }};
}
test('offline preparation runs in small batches, resumes completed assets and never activates an incomplete bundle',async()=>{
  const run=installer();
  await assert.rejects(run.install(true),/interrupted/);
  assert.equal(run.installed(),false);
  assert.ok(run.stored.size>0 && run.stored.size<215);
  const completed=[...run.stored.keys()];
  run.batches.length=0;
  await run.install();
  assert.ok(run.installed());
  assert.equal(run.stored.size,215);
  assert.ok(run.batches.every(batch=>batch.length<=4));
  assert.deepEqual(run.batches.at(-1),[parser]);
  assert.ok(run.batches.flat().every(path=>!completed.includes(href(path))));
});
test('only an identical, previously installed offline parser can skip the large download',async()=>{
  for(const prior of ['matching','outdated']){
    const run=installer(prior);
    await run.install();
    assert.ok(run.installed());
    assert.equal(run.stored.size,215);
    assert.equal(run.batches.flat().includes(parser),prior!=='matching');
    assert.equal(await run.stored.get(href(parser)).text(),prior==='matching'?'matching':href(parser));
  }
});
