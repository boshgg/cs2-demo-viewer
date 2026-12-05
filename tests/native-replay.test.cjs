const test = require('node:test');
const assert = require('node:assert/strict');
const create = require('../web/native-replay.js');

const matchID = '159f894faca9a34862504006';
const hash = '27'.repeat(32);
function page({hosted = false, platform = 'Win32', fetch, catalog, href = 'https://boshgg.com/viewer/', base = '/viewer/'} = {}) {
  const elements = new Map();
  const doc = { getElementById(id) {
    if (!elements.has(id)) elements.set(id, {
      parentElement: {}, textContent: '', setAttribute(k,v) { this[k] = v; },
      removeAttribute(k) { delete this[k]; }, addEventListener(event,fn) { this[event] = fn; }
    });
    return elements.get(id);
  }};
  const get = id => doc.getElementById(id);
  get('viewer-version').textContent = 'v4.16.0';
  const state = {data:null, round:null, loading:false};
  const win = {ReplayHosted:hosted, ReplayServiceBase:base, location:{href}, navigator:{platform}, fetch, ReplayOfflineStore:{catalog}};
  const api = create(win, doc, () => state, () => {});
  return {
    state, ...api, button:get('native-play-round'), link:get('native-play-link'), note:get('native-play-note'), status:get('native-play-status'), setup:get('native-play-setup'),
    open(id, number) {state.data = {id}; state.round = {number}; api.update();}
  };
}
test('hosted round links carry only the current recording and round and never navigate for samples or warmup', () => {
  const p = page({hosted:true});
  assert.ok(p.button.disabled);
  p.open(matchID,12);
  assert.equal(p.note.hidden, false);
  assert.match(p.link['aria-describedby'], /native-play-note/);
  assert.equal(p.link.href, 'cs2replay://online/'+matchID+'/12');
  // The playhead can cross a round boundary between the last paint and the click.
  p.state.round.number = 13;
  p.link.click({preventDefault:assert.fail});
  assert.equal(p.link.href, 'cs2replay://online/'+matchID+'/13');
  assert.equal(p.setup.href, 'https://github.com/boshgg/cs2-demo-viewer/releases/tag/v4.16.0');
  p.open('local-'+hash,3);
  assert.equal(p.link.href, 'cs2replay://offline/'+hash+'/3');
  assert.equal(p.status.textContent,'');
  for (const change of [{round:{number:0,warmup:true}}, {round:{number:2},data:{id:matchID,synthetic:true}}, {loading:true}]) {
    Object.assign(p.state,change); p.update();
    assert.equal(p.link.href,undefined); assert.ok(p.button.disabled); assert.ok(p.note.hidden);
  }
});
test('local launch posts one click to the selected demo, suppressing duplicate and stale responses', async () => {
  let done, requests = [];
  const p = page({fetch:async (url,init) => {
    requests.push([url,init]); await new Promise(resolve => {done=resolve;}); return {ok:true};
  }});
  p.open(matchID,4);
  assert.equal(p.note.hidden, false);
  const pending = p.button.click();
  await p.button.click();
  assert.equal(requests.length,1);
  const [url,init] = requests[0];
  assert.equal(url,'/api/demos/'+matchID+'/native-play');
  assert.equal(init.method,'POST'); assert.equal(init.headers['Content-Type'],'application/json');
  assert.deepEqual(JSON.parse(init.body),{round:4});
  p.open('aa'.repeat(12),7); assert.ok(init.signal.aborted);
  done(); await pending;
  assert.equal(p.status.textContent,''); assert.equal(p.button.disabled,false);
});
test('legacy offline IDs must resolve to the original content digest and ignore lookups for past matches', async () => {
  const resolves = [];
  const p = page({hosted:true,catalog:() => new Promise(resolve => resolves.push(resolve))});
  const old = 'local-'+matchID;
  p.open(old,3); assert.ok(p.button.disabled);
  p.open(matchID,2);
  resolves.shift()({demos:[{id:old,contentSHA256:hash}]}); await Promise.resolve();
  assert.equal(p.link.href,'cs2replay://online/'+matchID+'/2');
  p.open(old,4);
  resolves.shift()({demos:[{id:old,contentSHA256:hash}]}); await Promise.resolve();
  assert.equal(p.link.href,'cs2replay://offline/'+hash+'/4');
  p.open(old,4);
  resolves.shift()({demos:[]}); await Promise.resolve();
  assert.equal(p.link.href,undefined);
  await p.button.click(); assert.match(p.status.textContent,/重新导入/);
});
test('non-Windows devices explain desktop requirements without launching or contacting a local service', async () => {
  for (const hosted of [false,true]) {
    const p=page({hosted,platform:'iPhone',fetch:assert.fail});
    p.open(matchID,5); assert.equal(p.link.href,undefined); assert.ok(p.note.hidden);
    await p.button.click(); assert.match(p.status.textContent,/Windows/);
  }
});

test('only the published online library can pass online IDs to the helper, while offline hashes work on other sites', async () => {
  for (const [href,base] of [['https://viewer.example.org/viewer/','/viewer/'],['https://boshgg.com/other/','/other/'],['http://boshgg.com/viewer/','/viewer/']]) {
    const p = page({hosted:true,href,base,fetch:assert.fail});
    p.open(matchID,5); assert.equal(p.link.href,undefined); assert.ok(p.note.hidden);
    await p.button.click(); assert.match(p.status.textContent,/boshgg\.com/);
    p.open('local-'+hash,3);
    assert.equal(p.link.href,'cs2replay://offline/'+hash+'/3');
  }
});
