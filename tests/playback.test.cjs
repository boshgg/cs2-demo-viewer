const test=require('node:test');
const assert=require('node:assert/strict');
const replay=require('../web/playback.js');
function match() {
  return {revision:'a-99',demo:{id:'a',name:'Map',map:'de_ancient',duration:59,
    rounds:[1,2,3].map((number,i)=>({number,start:20*i,end:20*i+19})),events:[{type:'kill',round:3,t:48}],
    utilities:[{id:'smoke',round:2,start:21,detonate:24,throwObserved:true}]},
    parts:[0,1,2].map(i=>({start:20*i,offset:i*2,count:2}))};
}
function packet(i) {
  return {states:[{id:'76561198012345678',team:i===1?2:3,weapon:'AK-47',weapons:[{slot:'primary'}]}],
    frames:[0,1].map(k=>({t:i*20+k,round:i+1,poses:[[0,-3+k,4,5,-90,12,64,0.8]]})),
    shots:[{round:i+1,t:i*20+1}],damage:[],paths:i===1?[{index:0,path:[{t:21,x:7}],fireFrames:[{t:24}]}]:[]};
}
function response(obj){
  const text=JSON.stringify(obj);
  return new Response(text,{headers:{'X-Replay-Bytes':String(Buffer.byteLength(text))}});
}
const next=()=>new Promise(r=>setImmediate(r));

test('during a 3D transfer only the next round is prefetched, seeks stay live and remaining rounds resume',async()=>{
  const calls=[];
  const fetch=async(url,opt)=>{
    if (url.endsWith('/playback')) return response(match());
    const i=Number(new URL(url,'https://test').searchParams.get('part'));
    calls.push([i,opt.priority]);
    return response(packet(i));
  };
  const data=await replay.open('a',{fetch});
  data.stream.setMapLoading(true);
  data.stream.start();await next();
  assert.deepEqual(calls,[[0,'high'],[1,'low']]);
  await data.stream.activate(43);await next();
  assert.deepEqual(calls.at(-1),[2,'high']);
  data.stream.stop();
  calls.length=0;
  const other=await replay.open('a',{fetch});
  other.stream.setMapLoading(true);
  other.stream.start();await next();
  other.stream.setMapLoading(false);await next();
  assert.deepEqual(calls,[[0,'high'],[1,'low'],[2,'low']]);
  other.stream.stop();
});

test('online play gets only the index and requested round before rendering, with full precision and no original DEM',async()=>{
  const calls=[], progress=[];
  const fetch=async(url,opt)=>{
    calls.push([url,opt?.priority]);
    return response(url.endsWith('/playback')?match():packet(Number(new URL(url,'https://test').searchParams.get('part'))));
  };
  const data=await replay.open('a',{fetch,position:new URLSearchParams('round=2&utility=smoke'),onProgress:p=>progress.push(p)});
  assert.deepEqual(calls,[['/api/demos/a/playback','high'],['/api/demos/a/playback?part=1&rev=a-99','high']]);
  assert.equal(data.stream.total,6);assert.equal(data.stream.offset,2);
  assert.equal(data.frames[1].players[0].id,'76561198012345678');
  assert.equal(data.frames[1].players[0].x,-2);
  assert.equal(data.frames[1].players[0].pitch,12);
  assert.equal(data.frames[1].players[0].flash,.8);
  assert.equal(data.frames[1].players[0].weapons[0].slot,'primary');
  assert.equal(data.utilities[0].path[0].x,7);
  assert.equal(data.utilities[0].fireFrames[0].t,24);
  assert.equal(data.events.length,1);
  assert.ok(progress.length>=2 && progress.every(p=>p.progress<1));
  await data.stream.activate(40);
  assert.equal(data.shots[0].round,3);assert.equal(data.frames[0].round,3);assert.equal(data.stream.offset,4);
  assert.equal(data.stream.activate(20),null);assert.equal(data.frames[0].round,2);
  assert.equal(calls.length,3);
  data.stream.stop();
});

test('seeking past a pending load aborts it and a late response never takes over the screen',async()=>{
  let finish,signal;
  const fetch=async(url,opt)=>{
    if (url.endsWith('/playback')) return response(match());
    if (url.includes('part=1')) { signal=opt.signal;return new Promise(resolve=>{finish=resolve;}); }
    return response(packet(url.includes('part=0')?0:2));
  };
  const data=await replay.open('a',{fetch});
  const old=data.stream.activate(24);
  await next();await data.stream.activate(49);
  assert.equal(signal.aborted,true);finish(response(packet(1)));await old.catch(()=>{});
  assert.equal(data.frames[0].round,3);
  data.stream.stop();
});

test('offline Blob slicing handles multibyte names and split delimiters without calling the network',async()=>{
  const m=match().demo;
  const raw={id:'local-ab',name:'比赛 😀 "frames":[ {',map:m.map,rounds:m.rounds,
    frames:m.rounds.flatMap(r=>[0,1].map(k=>({t:r.start+k,round:r.number,ctScore:1,tScore:0,players:[{id:'a',x:k,name:'中文'}]}))),
    events:m.events,utilities:m.utilities,shots:[{round:2,t:21}],duration:59};
  const blob=new Blob([JSON.stringify(raw)]);
  const ranges=await replay.indexBlob(blob,null,null,67);
  assert.deepEqual(ranges.parts.map(p=>p.count),[2,2,2]);
  const data=await replay.open('local-ab',{fetch:()=>assert.fail('offline traffic'),offline:{playback:async()=>({blob,ranges})},position:new URLSearchParams('t=41')});
  assert.equal(data.frames.length,2);assert.equal(data.frames[0].round,3);
  await data.stream.activate(20);
  assert.deepEqual(data.frames,raw.frames.slice(2,4));
  assert.deepEqual(data.events,raw.events);assert.deepEqual(data.shots,raw.shots);
  data.stream.stop();
});

test('legacy offline data with a different JSON order uses the original private blob, never an upload',async()=>{
  const data={id:'local-ab',frames:[{t:0,players:[]}],duration:1};
  const got=await replay.open('local-ab',{fetch:()=>assert.fail(),offline:{playback:async()=>({blob:new Blob([JSON.stringify(data)])})}});
  assert.deepEqual(got,data);
});

test('an unavailable segment route falls back to the legacy playback route, a changed revision cannot mix matches',async()=>{
  const calls=[];
  const data=await replay.open('a',{fetch:async url=>{calls.push(url);return url.endsWith('/playback')?new Response('',{status:404}):response({id:'a',frames:[{t:0}]});}});
  assert.deepEqual(calls,['/api/demos/a/playback','/api/demos/a']);assert.equal(data.id,'a');
  await assert.rejects(replay.open('a',{fetch:async url=>url.endsWith('/playback')?response(match()):new Response('',{status:409})}),e=>e.status===409);
});

test('background prefetch is serial and cancellable, a failed part is retried in the foreground',async()=>{
  const calls=[];
  let resolved;
  const done=new Promise(r=>resolved=r);
  const data=await replay.open('a',{fetch:async(url,opt)=>{
    if (url.endsWith('/playback'))return response(match());
    const n=+new URL(url,'https://test').searchParams.get('part');
    calls.push([n,opt.priority]);
    if(n===1&&opt.priority==='low'){resolved();throw Error('network');}
    return response(packet(n));
  }});
  data.stream.start();await done;await next();
  await data.stream.activate(29);
  assert.deepEqual(calls.slice(0,3),[[0,'high'],[1,'low'],[1,'high']]);
  assert.equal(data.frames[0].round,2);data.stream.stop();
});
