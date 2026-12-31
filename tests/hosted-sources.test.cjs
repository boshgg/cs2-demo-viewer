const test = require('node:test');
const assert = require('node:assert/strict');
const createSources = require('../web/hosted-sources.js');
const {loadReplay} = require('../web/replay-library.js');
const insights = require('../web/hosted-insights.js');
const scope = require('../web/team-economy.js');
const fs = require('node:fs');
const vm = require('node:vm');
const onlineId = 'ca11ab1e', localId = 'local-ca11ab1e';

test('the replay page warms only the catalog, shares the pending request and refreshes explicitly', async () => {
  const js = fs.readFileSync(require.resolve('../web/hosted-sources.js'),'utf8');
  let respond, localReads = 0;
  const calls = [];
  const window = {
    ReplayHosted:true, ReplayServiceBase:'/viewer/',
    document:{getElementById:id=>id==='replay-library',documentElement:{classList:{toggle(){}}}},
    ReplayOfflineStore:{catalog:async()=>{localReads++; return {demos:[]};}},
    fetch:(url,options)=>{calls.push([url,options]);return new Promise(resolve=>{respond=resolve;});}
  };
  vm.runInNewContext(js, {window, Response, AbortController, setTimeout, clearTimeout});
  const sources = window.ReplaySources;
  assert.equal(calls.length,1);
  assert.equal(localReads,0);
  assert.equal(calls[0][0],'/viewer/api/library/demos');
  assert.equal(calls[0][1].cache,'no-store');
  assert.equal(calls[0][1].priority,'high');
  const opening = sources.replayCatalog({useWarm:true});
  const ready = sources.catalogReady();
  assert.equal(calls.length,1);
  respond(Response.json({demos:[{id:onlineId}]}));
  await ready;
  assert.equal((await opening).demos[0].id,onlineId);
  assert.equal((await sources.replayCatalog({useWarm:true})).demos[0].id,onlineId);
  assert.equal(calls.length,1);
  const refresh = sources.replayCatalog();
  assert.equal(calls.length,2);
  respond(Response.json({demos:[]}));
  assert.equal((await refresh).demos.length,0);
  assert.equal(localReads,3);
  assert.ok(calls.every(([path,options])=>path==='/viewer/api/library/demos' && !options.body));
});

test('a late first open can use the page snapshot while revalidating, including a newly empty server', async t => {
  t.mock.timers.enable({apis:['Date'],now:1000});
  let respond, calls=0;
  const sources = createSources(async()=>++calls===1 ? Response.json({demos:[{id:onlineId}]}) :
    new Promise(resolve=>{respond=resolve;}),{catalog:async()=>({demos:[]})});
  await sources.warmReplay();
  t.mock.timers.tick(30000);
  let preview;
  const result=sources.replayCatalog({useWarm:true,onPartial:data=>{preview=data;}});
  await new Promise(setImmediate);
  assert.equal(preview.demos[0].id,onlineId);
  assert.equal(calls,2);
  respond(Response.json({demos:[]}));
  assert.deepEqual((await result).demos,[]);
});

test('a stalled server body times out and retries once, late data cannot replace the successful catalog', async t => {
  t.mock.timers.enable({apis:['setTimeout']});
  const seen = [];
  let resolveBody;
  const server = async (_, options) => {
    seen.push(options.signal);
    if (seen.length===1) return {ok:true,json:()=>new Promise(resolve=>{resolveBody=resolve;})};
    return Response.json({demos:[{id:'fresh'}]});
  };
  const sources = createSources(server, {catalog:async()=>({demos:[]})});
  const job = sources.replayCatalog();
  await new Promise(setImmediate);
  t.mock.timers.tick(6000);
  assert.equal((await job).demos[0].id,'fresh');
  assert.deepEqual(seen.map(signal=>signal.aborted),[true,false]);
  resolveBody({demos:[{id:'stale'}]});
  await new Promise(setImmediate);
  assert.equal((await sources.replayCatalog({useWarm:true})).demos[0].id,'fresh');
  assert.equal(seen.length,2);
});

test('a blocked IndexedDB catalog cannot hold the replay dialog or poller open forever', async t => {
  t.mock.timers.enable({apis:['setTimeout']});
  let blocked = true;
  const network = async()=>Response.json({demos:[{id:onlineId}]});
  const sources = createSources(network,{catalog:async()=>blocked ? new Promise(()=>{}) : {demos:[{id:localId}]}});
  const preview = [];
  const job = sources.replayCatalog({onPartial:data=>preview.push(data)});
  await new Promise(setImmediate);
  assert.equal(preview[0].demos[0].id,onlineId);
  t.mock.timers.tick(5000);
  const result = await job;
  assert.match(result.sourceMessage,/离线录像超时/);
  assert.equal(result.demos[0].id,onlineId);
  blocked=false;
  assert.deepEqual((await sources.replayCatalog()).demos.map(d=>d.id),[onlineId,localId]);
});

function setup(contentSHA256) {
  const networkCalls = [], browserCalls = [], preferences = new Map();
  let joined = true;
  const row = id => ({id, name:'Same map.dem', status:'ready', contentSHA256, analysis:id === localId && joined, map:'de_nuke', sources:[{path:'map/game.dem'}]});
  const stats = id => ({id, rounds:[{number:2, half:1, ct:{teamKey:'name:demo', name:'Demo', type:'eco'}}]});
  const json = value => Response.json(value);
  const catalog = async () => ({demos:[row(localId)]});
  async function network(path, options = {}) {
    networkCalls.push([path,options]);
    assert.ok(!path.includes('local-') && !(options.body instanceof FormData));
    if (path === '/api/library/demos') return json({demos:[row(onlineId)]});
    if (path.endsWith('/statistics')) return json(stats(onlineId));
    if (path.endsWith('/parse')) return json(row(onlineId));
    throw new Error('Unexpected online request ' + path);
  }
  async function local(path, options) {
    browserCalls.push([path, options]);
    if (path === '/api/analyses/'+localId && options?.method === 'DELETE') joined = false;
    if (path.endsWith('/statistics')) return json(stats(localId));
    return json({id:localId,status:'ready'});
  }
  const router = createSources(network,{fetch:local, catalog, analyses:catalog}, {getItem:k=>preferences.get(k),setItem:(k,v)=>preferences.set(k,v)});
  return {router, networkCalls, browserCalls};
}
test('guests can open an unparsed server demo while reparse controls follow the latest catalog permission', async () => {
  const access = [];
  let canReparse = false, unavailable = false;
  const match = {id:onlineId, name:'Public game', status:'discovered'};
  const replay = {id:onlineId, frames:[{t:0}]};
  async function network(path, options = {}) {
    if (path === '/api/library/demos') {
      if (unavailable) return Response.json({}, {status:503});
      return Response.json({demos:[match], canReparse});
    }
    if (path === '/api/library/demos/'+onlineId+'/parse') {
      assert.equal(options.method, 'POST');
      assert.deepEqual(JSON.parse(options.body), {mode:'playback'});
      return Response.json({id:onlineId, status:'queued'}, {status:202});
    }
    if (path === '/api/demos/'+onlineId+'/status') return Response.json({id:onlineId, status:'ready'});
    if (path === '/api/demos/'+onlineId) return Response.json(replay);
    assert.fail('Unexpected network request ' + path);
  }
  const sources = createSources(network, {catalog:async () => ({demos:[]})}, null, value => access.push(value));
  const catalog = async () => (await sources.fetch('/api/library/demos')).json();
  const [demo] = (await catalog()).demos;
  assert.equal(demo.sourceType, 'online');
  assert.deepEqual((await loadReplay(demo.id, {fetch:sources.fetch})).data, replay);
  canReparse = true;
  await catalog();
  unavailable = true;
  assert.equal((await catalog()).demos[0].id, onlineId);
  assert.deepEqual(access, [false, true, false]);
});

test('online and browser-local records with matching filenames stay selectable and aggregate together', async () => {
  const {router,networkCalls} = setup(), demos=(await (await router.fetch('/api/library/demos')).json()).demos;
  assert.deepEqual(demos.map(d=>d.sourceType),['online','offline']);
  assert.equal(new Set(demos.map(d=>d.sources[0].path)).size,2);
  const reports = await Promise.all(demos.map(d => router.fetch('/api/demos/'+d.id+'/statistics').then(r=>r.json())));
  assert.equal(scope.summarize(reports)[0].ct.eco,2);
  assert.deepEqual(networkCalls.map(([p])=>p),['/api/library/demos','/api/demos/'+onlineId+'/statistics']);
});
test('equal content combines both replay sources, selections and statistics without sending a local ID', async () => {
  const {router,networkCalls} = setup('ab'.repeat(32));
  const list = async path => (await (await router.fetch(path)).json()).demos;
  const [demo] = await list('/api/library/demos');
  assert.deepEqual(demo.playbackSources.map(s => s.id),[localId,onlineId]);
  assert.equal(demo.sources.length,2);
  const ids = new Set([onlineId,localId]);
  router.canonicalize(ids);
  assert.deepEqual([...ids],[localId]);
  await router.fetch('/api/library/demos/'+onlineId+'/parse',{method:'POST',body:JSON.stringify({mode:'analysis'})});
  const analysis = await list('/api/analyses');
  assert.deepEqual(analysis.map(d => d.id),[localId]);
  const reports = await Promise.all(analysis.map(d => router.fetch('/api/demos/'+d.id+'/statistics').then(r => r.json())));
  assert.equal(scope.summarize(reports)[0].ct.eco,1);
  await router.fetch('/api/analyses/'+localId,{method:'DELETE'});
  assert.deepEqual(await list('/api/analyses'),[]);
  assert.equal((await list('/api/library/demos')).length,1);
  assert.ok(networkCalls.every(([p]) => !p.includes('local-')));
});
test('tactical queries for the grouped canonical copy stay in its source', async () => {
  const calls = [], hash = 'aa'.repeat(32);
  const row = id => ({id,contentSHA256:hash,status:'ready',analysis:true,name:'match.dem'});
  const json = data => Response.json(data);
  const network = async (url,opts) => {
    calls.push(['network',url]);
    if (url === '/api/library/demos') return json({demos:[row(onlineId)]});
    return json({id:onlineId});
  };
  const offline = {
    catalog:async()=>({demos:[row(localId)]}),
    fetch:async url=>{calls.push(['offline',url]);return json({id:localId});}
  };
  const router = createSources(network,offline);
  const catalog = await (await router.fetch('/api/analyses')).json();
  assert.equal(catalog.demos.length,1);
  assert.equal(catalog.demos[0].id,localId);
  const query={method:'POST',body:JSON.stringify({side:3})};
  await router.fetch('/api/demos/'+catalog.demos[0].id+'/tactics',query);
  assert.deepEqual(calls,[['network','/api/library/demos'],['offline','/api/demos/'+localId+'/tactics']]);
  await router.fetch('/api/demos/'+onlineId+'/tactics',query);
  assert.deepEqual(calls.at(-1),['network','/api/demos/'+onlineId+'/tactics']);
});

test('raw imports, local parse/status and replay always terminate in the browser', async () => {
  const {router,networkCalls,browserCalls} = setup();
  const file = new FormData(); file.append('demo',new Blob(['fixture']),'local.dem');
  await router.fetch('/api/demos?mode=analysis',{method:'POST',body:file});
  for (const part of ['/api/library/demos/'+localId+'/parse','/api/demos/'+localId+'/status','/api/demos/'+localId]) {
    await router.fetch(part);
  }
  assert.equal(networkCalls.length,0);
  assert.equal(browserCalls.length,4);
  assert.equal(browserCalls[0][1].body,file);
});
test('reparse forwards only explicitly selected server IDs even when the same demo is also cached locally', async () => {
  const hash = 'ab'.repeat(32), requests = [];
  const row = id => ({id,name:'game.dem',contentSHA256:hash,status:'ready'});
  const network = async (url, options) => {
    if (url === '/api/library/demos') return Response.json({demos:[row(onlineId)]});
    assert.equal(url,'/api/library/reparse');
    requests.push(JSON.parse(options.body).ids);
    return Response.json({queued:[onlineId],active:[],skipped:[]},{status:202});
  };
  const router = createSources(network,{catalog:async()=>({demos:[row(localId)]})});
  const selected = ids => router.fetch('/api/library/reparse',{method:'POST',body:JSON.stringify({ids})});
  assert.equal((await (await router.fetch('/api/library/demos')).json()).demos.length,1);
  for (const ids of [undefined,[],[null]]) assert.equal((await selected(ids)).status,400);
  const local = await (await selected([localId])).json();
  assert.match(local.skipped[0].error,/重新选择原始 DEM/);
  assert.equal(requests.length,0);
  const mixed = await (await selected([onlineId,localId,onlineId])).json();
  assert.deepEqual(mixed.queued,[onlineId]);
  assert.deepEqual(mixed.skipped,local.skipped);
  assert.deepEqual(requests,[[onlineId]]);
});
test('joining and leaving an online map analysis only changes the browser selection', async () => {
  const {router,networkCalls} = setup();
  const ids = async () => (await (await router.fetch('/api/analyses')).json()).demos.map(d=>d.id);
  assert.deepEqual(await ids(),[localId]);
  await router.fetch('/api/library/demos/'+onlineId+'/parse',{method:'POST',body:JSON.stringify({mode:'analysis'})});
  assert.equal(JSON.parse(networkCalls.find(([p])=>p.endsWith('/parse'))[1].body).mode,'playback');
  assert.deepEqual(await ids(),[onlineId,localId]);
  await router.fetch('/api/analyses/'+onlineId,{method:'DELETE'});
  assert.deepEqual(await ids(),[localId]);
  assert.ok(networkCalls.every(([,opts])=>opts.method!=='DELETE'));
});
test('mixed AI evidence uses native evidence on each side and sums only the selected matches', async () => {
  const match = demoId => ({demoId, players:[{id:'steam',name:'P',matches:1,observedRounds:9,recordedKills:5}],teams:[]});
  const remote=async(p,req)=>{
    assert.equal(p,'/api/insights/evidence');
    assert.deepEqual(req,{demoIds:[onlineId]});
    return {matches:[match(onlineId)],spatial:{groups:[],coverage:[]}};
  };
  const browser={evidence:async id=>{assert.equal(id,localId);return {match:match(id),spatial:{groups:[],coverage:[]}};}};
  const result=await insights.evidence({demoIds:[localId,onlineId]},undefined,remote,browser,[]);
  assert.deepEqual(result.matches.map(m=>m.demoId),[localId,onlineId]);
  assert.equal(result.players[0].matches,2); assert.equal(result.players[0].recordedKills,10);
});
test('model receives the displayed evidence directly only on submit and cannot redirect the key', async () => {
  const data={matches:[{demoId:localId}]};
  const result=await insights.ask({baseUrl:'https://models.example/v1',model:'test',apiKey:'dummy',question:'分析',inputImages:['data:image/png;base64,eA==']},data,undefined,async(url,options)=>{
    assert.equal(url,'https://models.example/v1/chat/completions');
    assert.equal(options.credentials,'omit'); assert.equal(options.redirect,'error');
    assert.equal(options.headers.Authorization,'Bearer dummy');
    const body=JSON.parse(options.body); assert.ok(body.messages[1].content[0].text.includes(localId));
    assert.equal(body.messages[1].content[1].type,'image_url');
    return Response.json({choices:[{message:{content:[{type:'text',text:'报告'}],images:[{image_url:{url:'https://models.example/chart.png'}}]}}]});
  });
  assert.equal(result.answer,'报告'); assert.equal(result.images.length,1);
  await assert.rejects(insights.ask({baseUrl:'http://outside.example',model:'test'},data,undefined,()=>{throw new Error('unexpected');}),/HTTPS/);
});

test('a missing hosted parser cannot fall through to the multipart server upload', () => {
  const transport = require('../web/replay-library.js').importTransport;
  let calls = 0;
  const network = () => { calls++; };
  assert.throws(() => transport('https://boshgg.com/viewer/',null,network), /离线解析器/);
  assert.equal(calls,0);
  assert.equal(transport('http://localhost:8765/',null,network),network);
});
