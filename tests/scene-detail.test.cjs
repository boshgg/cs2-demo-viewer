'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const path=require('node:path');
const {createHash,webcrypto}=require('node:crypto');
const detail=require('../web/scene-detail.js');
const renderer=require('../web/scene-renderer.js');
const SceneMap=require('../web/scene-map.js');
const fzstd=require('../web/vendor/fzstd.js');
const script=name=>fs.readFileSync(require.resolve('../web/'+name),'utf8');
const map='de_mirage';
function fixture(){
  const header=Buffer.alloc(128);
  header.write('CSH1'+map);
  [1,3,3,48,48,1,64,4,1].forEach((x,i)=>header.writeUInt32LE(x,60+4*i));
  [1,2,3,.5,.5,.5].forEach((x,i)=>header.writeFloatLE(x,96+4*i));
  const img=Buffer.alloc(48);
  img.write('RIFF');img.writeUInt32LE(40,4);img.write('WEBPVP8X',8);
  img.writeUInt32LE(10,16);img[24]=img[27]=63;
  const block=Buffer.alloc(16);
  [60,51,3,3].forEach((x,i)=>block.writeUInt32LE(x,i*4));
  const data=Buffer.alloc(51);
  data.set([0,8,7,0,0,0,0,0,8]);
  data.set([0,2,2],48);
  return Buffer.concat([header,img,img,block,Buffer.from([0x28,0xb5,0x2f,0xfd,0x20,51,153,1,0]),data]);
}
const file=fixture(),pack={size:file.length,hash:createHash('sha256').update(file).digest('hex')};

test('map batches preserve shared vertices and never emit the 16-bit restart index',()=>{
  const chunks=[0,3,6,9].map(start=>({start,count:3,x0:0,x1:1,y0:0,y1:1,z0:0,z1:1}));
  // First two spans share vertex 30 and use a decreasing lower bound.
  const original=new Uint32Array([30,31,32, 30,13,65547, 65548,65549,65550, 131000,131001,131002]);
  const {index,runs}=detail.compact(original,chunks);
  assert.equal(index.BYTES_PER_ELEMENT,2);
  assert.deepEqual(runs.map(r=>r.base),[13,65548]);
  assert.equal(index.includes(65535),false);
  const decoded=[];
  for (const r of runs)for (let i=r.first;i<r.end;i++){
    const {start,count}=chunks[i];
    for(let k=start;k<start+count;k++)decoded.push(r.base+index[k]);
  }
  assert.deepEqual(decoded,[...original]);
  const counts=new Int32Array(4),offsets=new Int32Array(4);
  const lastGroup=chunks.slice(runs[1].first);
  assert.equal(renderer.ranges(lastGroup,new Float32Array(24),counts,offsets,2),1);
  assert.equal(offsets[0],12);assert.equal(counts[0],6);
  const wide=detail.compact(new Uint32Array([3,4,65538]),chunks.slice(0,1));
  assert.equal(wide.index.BYTES_PER_ELEMENT,4);
  assert.deepEqual([...wide.index],[3,4,65538]);
  assert.equal(wide.runs[0].base,0);
});

test('CSH1 streams one block in world coordinates with a bounded triangle list',()=>{
  const stream=detail.open(file,map);
  const result=stream.next(fzstd);
  assert.deepEqual([...result.index],[0,1,2]);
  assert.deepEqual(result.chunks,[{start:0,count:3,x0:1,y0:2,z0:3,x1:3,y1:4,z1:3}]);
  assert.throws(()=>stream.next(fzstd));
  assert.throws(()=>detail.open(file,'de_nuke'));
  for(const [index,value] of [[0,6],[4,1],[45,21],[63,255],[71,1],[72,7],[79,4],[80,62],[99,255],[111,0],
       [128,33],[176,2],[224,65],[228,9],[240,0],[267,2],[299,99]]){
    const copy=Buffer.from(file);
    copy[index]=value;
    assert.throws(()=>detail.open(copy,map).next(fzstd),'invalid byte '+index);
  }
  assert.throws(()=>detail.open(Buffer.concat([file,Buffer.from([1])]),map).next(fzstd));
});

test('worker validates same-origin digests and asks for acknowledgment before moving geometry',async()=>{
  const memory=new Map(), messages=[], requests=[];
  const context={URL,Uint8Array,Blob,SceneMap,SceneDetail:detail,fzstd,importScripts(){},
    crypto:webcrypto,clearTimeout,setTimeout,indexedDB:{},
    self:{location:new URL('https://site.test/viewer/en/scene-worker.js')},
    async fetch(url,opt){requests.push([String(url),opt]);return new Response(file);},
    postMessage(d){messages.push(d);}};
  vm.runInNewContext(script('scene-worker.js'),context);
  context.cache=async(op,k,v)=>op==='get'?memory.get(k):memory.set(k,v);
  async function call(extra={}){
    await context.self.onmessage({data:{detail:true,base:'/viewer/',map,tier:'full',pack,...extra}});
    return messages.at(-1);
  }
  assert.equal((await call({base:'https://bad.test/'})).type,'error');
  assert.equal((await call({tier:'other'})).type,'error');
  assert.equal(requests.length,0);
  const first=await call();
  assert.equal(first.type,'surfaces');
  assert.ok(first.bitmaps.every(b=>b instanceof Blob));
  assert.equal(requests[0][0],'https://site.test/viewer/scene-detail/'+map+'/'+pack.hash);
  assert.equal(requests[0][1].credentials,'omit');
  assert.equal(requests[0][1].priority,'auto');
  await context.self.onmessage({data:{next:true}});
  assert.equal(messages.at(-1).remaining,0);
  await call();
  assert.equal(requests.length,1);
  await call({retry:true,fresh:false});
  assert.equal(requests.length,1,'renderer retries reuse a verified download');
  assert.equal((await call({pack:{...pack,hash:'a'.repeat(64)}})).type,'error');
  assert.equal((await call({retry:true})).type,'surfaces');
  assert.equal(requests.at(-1)[1].cache,'reload');
});

function ui(compact=false){
  const workers=[],els={},events=[],prefs=new Map();
  const el=id=>els[id]??={style:{setProperty(){}},classList:{remove(){},toggle(){}},
    options:['auto','full','hd','base'].map(value=>({value})),addEventListener(k,f){this[k]=f;}};
  const gpu={
    clearDetail(){events.push('clear');},
    detail(){return {begin(){events.push('start');},append(){events.push('upload');},
      abort(){events.push('abort');},commit(){events.push('commit');}};}
  };
  const env={document:{getElementById:el},localStorage:{getItem:k=>prefs.get(k),setItem:(k,v)=>prefs.set(k,v)},
    matchMedia:()=>({matches:compact}),Blob,clearTimeout(){},setTimeout(){},ReplayServiceBase:'/viewer/',
    ReplaySceneDetail:{[map]:{hd:pack,full:pack},de_nuke:{hd:pack}},
    Worker:class{
      constructor(){workers.push(this);}
      postMessage(m){this.req=m;}
      send(data){return this.onmessage({data});}
      terminate(){this.stopped=true;}
    }};
  vm.runInNewContext(script('scene-quality.js'),env);
  const transfers=[];
  const manager=env.SceneQuality.create({workerURL:'worker',refresh(){events.push('redraw');},
    onLoading(){transfers.push(manager.loading);}});
  const change=v=>{const e=el('scene-tier');e.value=v;e.change();};
  return {el,events,workers,manager,gpu,change,prefs,transfers};
}
const surfaces=()=>({type:'surfaces',info:{blocks:2},bitmaps:[{},{}]});
test('download retries leave the selected tier active and release round prefetch on success or failure',async()=>{
  const {manager,gpu,workers,change,el,transfers}=ui(true);
  manager.prepare(map,'server',gpu);
  change('full');
  const w=workers.at(-1), status=el('scene-tier-state');
  assert.equal(w.req.tier,'full');
  assert.equal(w.req.fresh,false);
  await w.send({type:'download',received:60,total:300,retrying:true});
  assert.match(status.textContent,/正在自动续传/);
  assert.doesNotMatch(status.textContent,/%/);
  assert.match(el('scene-tier-badge').textContent,/16%/);
  assert.equal(el('scene-tier-retry').hidden,true);
  assert.deepEqual(transfers,[true]);
  await w.send({type:'error',code:'network'});
  assert.match(status.textContent,/下载中断/);
  assert.equal(el('scene-tier-retry').hidden,false);
  el('scene-tier-retry').click();
  const resumed=workers.at(-1);
  assert.equal(resumed.req.tier,'full');
  assert.equal(resumed.req.fresh,false);
  await resumed.send({type:'progress'});
  assert.match(status.textContent,/正在准备纹理/);
  await resumed.send(surfaces());
  await resumed.send({type:'block',remaining:1});
  await resumed.send({type:'block',remaining:0});
  assert.match(status.textContent,/正在使用完整模型/);
  assert.deepEqual(transfers,[true,false,true,false]);
  change('hd');
  gpu.detail=()=>({begin(){throw Error('gpu');},abort(){}});
  await workers.at(-1).send(surfaces());
  assert.match(status.textContent,/显卡/);
  assert.equal(manager.loading,false);
});
test('manual files are preserved, device default can be overridden, canceled loads never swap the live scene',async()=>{
  const {manager,gpu,workers,change,events,el,prefs}=ui(true);
  for(const source of ['file','cached'])manager.prepare(map,source,gpu);
  assert.equal(workers.length,0);
  manager.prepare(map,'server',gpu);
  manager.prepare(map,'server-cache',gpu);
  assert.equal(workers.length,1);
  assert.equal(workers[0].req.tier,'hd');
  const late=workers[0].send(surfaces());
  change('full');
  await late;
  assert.ok(workers[0].stopped);
  assert.equal(events.length,0);
  const w=workers[1];
  assert.equal(w.req.tier,'full');
  await w.send(surfaces());
  assert.equal(w.req.next,true);
  await w.send({type:'block',remaining:1});
  assert.deepEqual(events,['start','upload']);
  await w.send({type:'block',remaining:0});
  assert.match(el('scene-tier-state').textContent,/正在使用完整模型/);
  assert.equal(events.filter(s=>s==='commit').length,1);
  change('hd');
  await workers[2].send({type:'error'});
  assert.equal(el('scene-tier-retry').hidden,false);
  assert.match(el('scene-tier-state').textContent,/正在使用完整模型/);
  el('scene-tier-retry').click();
  assert.equal(workers[3].req.retry,true);
  change('base');
  assert.ok(workers[3].stopped);
  assert.equal(prefs.get('cs2-replay-map-quality'),'base');
  assert.ok(events.includes('clear'));
  manager.reset();
  assert.ok(el('scene-quality').hidden);
});
test('an unversioned VPK cache no longer prevents the selected display model from loading',async()=>{
  const {manager,gpu,workers,el,change}=ui(true);
  manager.prepare(map,'legacy-cache',gpu);
  assert.equal(workers[0].req.tier,'hd');
  assert.match(el('scene-tier-state').textContent,/当前预览 · 轻量模型/);
  change('base');
  assert.equal(el('scene-tier-badge').textContent,'轻量模型');
  manager.reset();
  manager.prepare(map,'server',gpu,true);
  assert.equal(workers[1].req.retry,true);
  assert.equal(workers[1].req.tier,'hd');
  assert.equal(el('scene-tier').value,'auto');
});

test('GPU loss after a detail load leaves the restored base playable until an explicit retry',async()=>{
  const {manager,gpu,workers,el}=ui();
  manager.prepare(map,'steam',gpu);
  assert.equal(workers[0].req.tier,'full');
  manager.reset(true);
  manager.prepare(map,'steam',gpu);
  assert.equal(workers.length,1);
  assert.equal(el('scene-tier-retry').hidden,false);
  el('scene-tier-retry').click();
  assert.equal(workers.length,2);
  manager.reset();
  manager.prepare('de_nuke','server',gpu);
  assert.equal(workers[2].req.tier,'hd');
});

test('all installed visible worlds decode fully with a lighter mobile tier',{skip:!process.env.CS2_SCENE_DETAIL_DIR},()=>{
  const manifest=JSON.parse(script('maps/manifest.json'));
  for(const id of Object.keys(manifest)){
    let prior=Infinity;
    for(const tier of ['full','hd']){
      const data=fs.readFileSync(path.join(process.env.CS2_SCENE_DETAIL_DIR,id+'.'+tier+'.csh'));
      const stream=detail.open(data,id);
      assert.ok(stream.info.ni<=prior);
      prior=stream.info.ni;
      let count=0;
      for(let i=0;i<stream.info.blocks;i++) {
        const {index,runs,chunks,vertex}=stream.next(fzstd);
        let end=0;
        for(const run of runs){
          assert.equal(run.first,end);
          end=run.end;
          assert.ok(end>run.first);
          const last=chunks[end-1];
          for(let p=chunks[run.first].start;p<last.start+last.count;p++){
            if(index[p]+run.base>=vertex.length/8 || index.BYTES_PER_ELEMENT===2 && index[p]===65535){
              assert.fail('invalid local vertex '+id+' '+tier);
            }
            count++;
          }
        }
        assert.equal(end,chunks.length);
      }
      assert.equal(count,prior);
    }
  }
});
