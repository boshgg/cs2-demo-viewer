'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {webcrypto,createHash}=require('node:crypto');
const fs=require('node:fs'),vm=require('node:vm'),path=require('node:path');
const SceneMap=require('../web/scene-map.js'), SceneDetail=require('../web/scene-detail.js');
const fzstd=require('../web/vendor/fzstd.js');
const worker=fs.readFileSync(require.resolve('../web/scene-worker.js'),'utf8');
const size=2*1024*1024, map='de_ancient', tier='hd';
const info=b=>({size:b.length,hash:createHash('sha256').update(b).digest('hex')});
const url='https://viewer.test/viewer/';
const key=i=>'part:'+map+':'+tier+':'+i;
const file=Buffer.alloc(size*4+53,24);
file.write('model');
const pack=info(file);

// A deterministic model-only IDB. Keep the actual transaction and cache code
// under test, including the final replacement of the temporary records.
function db(store){
  return {open(name){
    assert.equal(name,'cs2-viewer-geometry-v1');
    const req={result:{
      close(){},
      transaction(id){
        assert.equal(id,'maps');
        const tx={objectStore(){return {
          get(k){return {result:store.get(k)};},
          delete(k){store.delete(k);return {};},
          put(value,k){store.set(k,value);return {result:k};}
        };}};
        queueMicrotask(()=>tx.oncomplete());
        return tx;
      }
    }};
    queueMicrotask(()=>req.onsuccess());
    return req;
  }};
}

function machine(store,input=file,custom){
  const calls=[],messages=[];
  const ctx={SceneMap,SceneDetail,fzstd,Uint8Array,URL,Blob,crypto:webcrypto,AbortController,clearTimeout,setTimeout,
    indexedDB:db(store),importScripts(){},postMessage:v=>messages.push(v), self:{location:new URL(url+'scene-runtime.js')},
    async fetch(href,opt){
      assert.equal(new URL(href).origin,'https://viewer.test');
      assert.equal(opt.credentials,'omit');
      const range=opt.headers?.Range;
      if(!range){calls.push('full');return new Response(input);}
      const [a,b]=range.slice(6).split('-').map(Number);
      calls.push(a/size);
      if(custom)return custom(a,b,opt);
      return new Response(input.subarray(a,b+1),{status:206,headers:{'Content-Range':'bytes '+a+'-'+b+'/'+input.length}});
    }};
  vm.runInNewContext(worker,ctx);
  const read=()=>ctx.download(map,info(input),'/viewer/',false,true,undefined,tier);
  return {ctx,read,messages,calls};
}

test('a new worker resumes completed parts and replaces old revisions and truncated parts',async()=>{
  const entries=new Map([[key(0),{hash:pack.hash,bytes:file.slice(0,size)}],
    [key(1),{hash:'f'.repeat(64),bytes:Buffer.alloc(size)}],
    [key(2),{hash:pack.hash,bytes:Buffer.alloc(43)}]]);
  const first=machine(entries);
  assert.ok(Buffer.from(await first.read()).equals(file));
  assert.deepEqual(first.calls.sort(),[1,2,3,4]);
  assert.equal(entries.get(key(4)).bytes.buffer.byteLength,53);
  const resumed=machine(entries);
  assert.ok(Buffer.from(await resumed.read()).equals(file));
  assert.equal(resumed.calls.length,0);
  assert.equal(resumed.messages.at(-1).received,file.length);
});

test('corrupt bytes are never decoded and a proxy without ranges falls back to one whole response', async()=>{
  const entries=new Map([[key(0),{hash:pack.hash,bytes:Buffer.alloc(size,9)}]]);
  const bad=machine(entries);
  const data=await bad.read();
  assert.ok(Buffer.from(data).equals(file));
  assert.equal(bad.calls.at(-1),'full');
  assert.equal(entries.size,0);
  const legacy=machine(entries,file,()=>new Response('range unsupported'));
  assert.ok(Buffer.from(await legacy.read()).equals(file));
  assert.equal(legacy.calls.filter(r=>r==='full').length,1);
});

test('wrong or truncated range cannot enter the cache',async()=>{
  for(const mode of ['offset','truncated','oversized']){
    const store=new Map();
    const h=machine(store,file,(a,b)=>new Response(Buffer.alloc(b-a+(mode==='oversized'?2:0)),
      {status:206,headers:{'Content-Range':'bytes '+(mode==='offset'?a+1:a)+'-'+b+'/'+file.length}}));
    await assert.rejects(h.read(),/network/);
    assert.equal(store.size,0);
  }
});

test('a reset deletes both tiers and partial data for exactly one map',async()=>{
  const keep=['de_ancient','actor:gear','part:de_nuke:hd:0','detail:full:de_nuke','hosted:de_ancient2'];
  const drop=['hosted:de_ancient','detail:full:de_ancient','detail:hd:de_ancient',key(0),key(39),'part:de_ancient:full:5'];
  const store=new Map([...keep,...drop].map(k=>[k,1]));
  const {ctx}=machine(store);
  await ctx.cache('purge',ctx.mapKeys(map,false));
  assert.deepEqual([...store.keys()],keep);
});

test('real Ancient HD survives interruption, resumes only missing ranges, then loads offline',
  {skip:!process.env.CS2_SCENE_DETAIL_DIR},async()=>{
    const bytes=fs.readFileSync(path.join(process.env.CS2_SCENE_DETAIL_DIR,map+'.hd.csh'));
    const stats=info(bytes);
    const store=new Map(), controller={};
    const stop=machine(store,bytes,(a,b)=>{
      if(a>=size*3)throw Error('interrupted');
      return new Response(bytes.subarray(a,b+1),{status:206,headers:{'Content-Range':'bytes '+a+'-'+b+'/'+bytes.length}});
    });
    await assert.rejects(stop.read(),/interrupted/);
    const preserved=[...store.keys()].filter(s=>s.startsWith('part:'));
    assert.ok(preserved.length>0 && preserved.length<=3);
    const req={detail:true,map,tier,pack:stats,base:'/viewer/'};
    for (const phase of ['resume','offline']) {
      const {ctx,calls,messages}=machine(store,bytes);
      await ctx.self.onmessage({data:req});
      assert.equal(messages.at(-1).type,'surfaces');
      const meta=messages.at(-1).info;
      let indices=0;
      for(let i=0;i<meta.blocks;i++) {
        await ctx.self.onmessage({data:{next:true}});
        const block=messages.at(-1);
        assert.equal(block.type,'block');
        indices+=block.index.length;
      }
      assert.ok(indices>3000);
      assert.equal(indices,meta.ni);
      assert.equal(calls.length,phase==='resume'?Math.ceil(bytes.length/size)-preserved.length:0);
      for(const k of preserved) assert.ok(!calls.includes(Number(k.split(':').at(-1))));
      assert.deepEqual([...store.keys()],['detail:hd:'+map]);
      controller[phase]=indices;
    }
    assert.equal(controller.offline,controller.resume);
  });
