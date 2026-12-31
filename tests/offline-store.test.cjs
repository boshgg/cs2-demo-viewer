const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { webcrypto, createHash } = require('node:crypto');
const digest = data => createHash('sha256').update(data).digest('hex');
const createSources = require('../web/hosted-sources.js');
const source = fs.readFileSync(path.join(__dirname, '../web/offline-store.js'), 'utf8');
const tick = () => new Promise(resolve => setImmediate(resolve));

// Model just the store calls used here, including transaction rollback. The
// same tests can run against fake-indexeddb using CS2_TEST_INDEXEDDB_MODULE.
function indexFactory() {
  if (process.env.CS2_TEST_INDEXEDDB_MODULE) return new (require(process.env.CS2_TEST_INDEXEDDB_MODULE).IDBFactory)();
  const stores = new Map();
  let queue = Promise.resolve();
  const db = {
    createObjectStore(name) { stores.set(name, new Map()); },
    transaction(names) {
      const actions = [];
      let aborted = false;
      const tx = {
        abort() { aborted = true; },
        objectStore(name) {
          assert.ok(names.includes(name));
          const request = fn => {
            const req = {};
            actions.push(tables => { req.result = fn(tables.get(name)); req.onsuccess?.(); });
            return req;
          };
          return {
            put: (value, key) => request(table => table.set(key, structuredClone(value))),
            delete: key => request(table => table.delete(key)),
            get: key => request(table => structuredClone(table.get(key))),
            getAll: () => request(table => [...table.values()].map(value => structuredClone(value))),
          };
        },
      };
      queue = queue.then(async () => {
        await tick();
        if (aborted) return tx.onabort();
        const tables = new Map(names.map(name => [name, new Map(stores.get(name))]));
        for (const run of actions) run(tables);
        for (const [name, table] of tables) stores.set(name, table);
        tx.oncomplete();
      });
      return tx;
    },
  };
  return { open() {
    const req = {result:db};
    setImmediate(() => { if (!stores.size) req.onupgradeneeded(); req.onsuccess(); });
    return req;
  } };
}

function load(indexedDB, options = {}) {
  const messages = [], network = [];
  const root = {ReplayHosted:true};
  class Worker {
    constructor(url) { assert.equal(url.href, 'https://fixture.invalid/viewer/offline-worker.js'); }
    terminate() { this.closed = true; }
    async postMessage(req) {
      messages.push(req);
      const send = data => setImmediate(() => { if (!this.closed) this.onmessage({data}); });
      if (req.type === 'fingerprint') {
        const zip = req.file.name.endsWith('.zip');
        return send({type:'fingerprint',members:zip ? [
          {name:'Ancient/first.dem',contentSHA256:digest('one')},
          {name:'Cache/second.dem',contentSHA256:digest('two')},
        ] : [{name:'',contentSHA256:digest(Buffer.from(await req.file.arrayBuffer()))}]});
      }
      if (req.type === 'list') return send({type:'list', members:[{name:'Ancient/first.dem'}, {name:'Cache/second.dem'}]});
      if (req.type === 'derive') {
        Promise.resolve(options.duringDerive?.()).then(() => send({
          type:'derive', id:req.id, [req.part]:new TextEncoder().encode(JSON.stringify({id:req.id,derived:req.part}))
        }));
        return;
      }
      if (req.type === 'evidence') {
        assert.equal(req.file.type,'application/json');
        return send({type:'evidence',id:req.id,match:{team:req.team},spatial:{}});
      }
      const result = {type:'result',id:req.id,map:'de_ancient',movementVersion:options.movementVersion ?? 1,viewVersion:options.viewVersion ?? 1};
      for (const key of ['replay','analysis','statistics']) {
        if (options.omit === key) continue;
        result[key] = new TextEncoder().encode(JSON.stringify({id:req.id,kind:key,map:result.map}));
      }
      send(result);
    }
  }
  vm.runInNewContext(source, {
    window:root, indexedDB, Worker, URL, Blob, Uint8Array, ArrayBuffer, Response, TextEncoder,
    AbortController, DOMException, crypto:webcrypto, location:{origin:'https://fixture.invalid'},
    document:{currentScript:{src:'https://fixture.invalid/viewer/offline-store.js'}},
  });
  const online = async (url, opts) => {
    network.push([url,opts]);
    assert.equal(url,'/api/library/demos');
    assert.equal(opts.body,undefined);
    return Response.json({demos:[{id:'server-id',name:'online.dem'}]});
  };
  const api = createSources(online,root.ReplayOfflineStore);
  return {...api, store:root.ReplayOfflineStore,messages,network};
}

async function upload(page, file) {
  const form = new FormData();
  form.set('demo', file);
  const res = await page.fetch('/api/demos?mode=analysis', {method:'POST',body:form});
  assert.equal(res.status,202);
  return res.json();
}

async function waitReady(page, id, expected = 'ready') {
  for (let n = 0; n < 100; n++) {
    const row = await (await page.fetch('/api/demos/' + id + '/status')).json();
    if (['ready','error'].includes(row.status)) {
      assert.equal(row.status,expected,row.error);
      return row;
    }
    await tick();
  }
  assert.fail('The offline queue did not settle.');
}

test('offline import survives refresh with all three reports, and combined catalogs namespace both sources', async () => {
  const db = indexFactory(), page = load(db);
  const file = new File(['non-network demo bytes'], 'team.dem');
  const {id} = await upload(page,file);
  assert.equal(id,'local-'+digest('non-network demo bytes'));
  assert.equal((await waitReady(page,id)).map,'de_ancient');
  assert.equal(page.network.length,0);
  assert.equal(page.messages[0].file.name,file.name);
  assert.equal(page.messages.find(m => m.type === 'parse').encoding,'json-bytes');

  const refresh = load(db);
  for (const key of ['replay','analysis','statistics']) {
    const tail = key === 'replay' ? '' : '/' + key;
    const res = await refresh.fetch('/api/demos/'+id+tail);
    assert.deepEqual(await res.json(),{id,kind:key,map:'de_ancient'});
  }
  assert.equal((await refresh.store.evidence(id,{team:'team-id'})).match.team,'team-id');
  const cached=await refresh.store.playback(id);
  assert.equal((await new Response(cached.blob).json()).id,id);
  await cached.save({size:cached.blob.size,parts:[{count:5}]});
  assert.equal((await refresh.store.playback(id)).ranges.parts[0].count,5);
  assert.equal((await upload(refresh,file)).shared,true);
  assert.ok(refresh.messages.every(m=>['evidence','fingerprint'].includes(m.type)));
  assert.equal(refresh.network.length,0);
  const { demos } = await (await refresh.fetch('/api/library/demos')).json();
  assert.deepEqual(demos.map(d=>d.sourceType),['online','offline']);
  assert.equal(demos[1].sources[0].path,'本地离线/team.dem');
  assert.equal(demos[1].analysis,true);
  assert.equal(refresh.network.length,1);
});

test('missing statistics aborts the entire indexed transaction; a subsequent import retries cleanly', async () => {
  const db = indexFactory(), bad = load(db,{omit:'statistics'});
  const file = new File(['same file'], 'retry.dem');
  const {id} = await upload(bad,file);
  await waitReady(bad,id,'error');
  const fresh = load(db);
  assert.equal((await fresh.store.catalog()).demos.length,0);
  await assert.rejects(fresh.store.evidence(id), /没有此录像的回放缓存/);
  for (const tail of ['', '/analysis','/statistics']) assert.equal((await fresh.fetch('/api/demos/'+id+tail)).status,404);
  assert.equal((await upload(fresh,file)).shared,false);
  await waitReady(fresh,id);
  assert.equal((await fresh.fetch('/api/library/demos/'+id,{method:'DELETE'})).status,204);
  assert.equal((await load(db).store.catalog()).demos.length,0);
  assert.equal(fresh.network.length,0);
});

test('a ZIP imports every member with a stable separate offline ID and source path', async () => {
  const page = load(indexFactory()), file = new File(['two compressed demos'], 'series.zip');
  const {ids} = await upload(page,file);
  assert.equal(new Set(ids).size,2);
  for (const id of ids) await waitReady(page,id);
  const list = await page.store.catalog();
  assert.deepEqual(Array.from(list.demos,row=>row.sources[0].member).sort(), ['Ancient/first.dem','Cache/second.dem']);
  assert.equal((await upload(page,file)).shared,true);
  const standalone = await upload(page,new File(['one'],'renamed.dem'));
  assert.equal(standalone.id,ids[0]);
  assert.equal(standalone.shared,true);
  assert.equal((await page.store.catalog()).demos.find(d => d.id === ids[0]).sourceCount,2);
  assert.equal(page.messages.filter(m=>m.type==='parse').length,2);
  assert.equal(page.network.length,0);
});

test('reselecting an older offline demo upgrades movement in place and preserves the cached replay if the parser is stale', async () => {
  const db = indexFactory(), page = load(db);
  const bytes = 'old demo', id = 'local-'+digest(digest(bytes)).slice(0,24);
  await page.store.catalog();
  await new Promise((resolve,reject) => {
    const open = db.open('cs2-viewer-offline-v1',1);
    open.onsuccess = () => {
      const tx = open.result.transaction(['catalog','replay'],'readwrite');
      tx.oncomplete = resolve; tx.onabort = reject;
      tx.objectStore('catalog').put({id,status:'ready',name:'old.dem',sources:[{path:'old.dem',member:''}]},id);
      tx.objectStore('replay').put(new Blob(['{"original":true}']),id);
    };
  });
  const listBefore = await (await page.fetch('/api/library/demos')).json();
  assert.match(listBefore.identityMessage,/旧离线缓存/);
  const file = new File([bytes],'renamed.dem');
  const staleParser = load(db,{movementVersion:0});
  assert.equal((await upload(staleParser,file)).id,id);
  assert.match((await waitReady(staleParser,id,'error')).error,/旧解析器/);
  assert.equal((await staleParser.store.catalog()).demos[0].status,'ready');
  assert.deepEqual(await (await staleParser.fetch('/api/demos/'+id)).json(),{original:true});
  assert.equal((await staleParser.fetch('/api/demos/'+id,{method:'DELETE'})).status,204);
  assert.deepEqual(await (await page.fetch('/api/demos/'+id)).json(),{original:true});

  assert.equal((await upload(page,file)).id,id);
  assert.equal((await waitReady(page,id)).movementVersion,1);
  assert.equal((await waitReady(page,id)).viewVersion,1);
  const [row] = (await page.store.catalog()).demos;
  assert.equal(row.contentSHA256,digest(bytes));
  assert.equal(row.name,'old.dem');
  assert.equal(row.sourceCount,2);
  assert.equal(row.analysis,true);
  assert.deepEqual(await (await page.fetch('/api/demos/'+id)).json(),{id,kind:'replay',map:'de_ancient'});
  assert.equal((await upload(page,file)).shared,true);
  assert.equal(page.messages.filter(m => m.type === 'parse').length,1);
});

test('local derived reports migrate forward and a late worker cannot overwrite a newer report', async () => {
  const db = indexFactory(), page = load(db);
  const {id}=await upload(page,new File(['fixture'], 'migration.dem'));
  await waitReady(page,id);
  const open=db.open('cs2-viewer-offline-v1',1);
  const handle=await new Promise(resolve=>{open.onsuccess=()=>resolve(open.result);});
  const original=(await page.store.catalog()).demos[0];
  const put=(version,text)=>new Promise((resolve,reject)=>{
    const tx=handle.transaction(['catalog','statistics'],'readwrite');
    tx.oncomplete=resolve; tx.onabort=()=>reject(tx.error);
    tx.objectStore('catalog').put({...original,derivedVersions:{...original.derivedVersions,statistics:version}},id);
    tx.objectStore('statistics').put(new Blob([JSON.stringify({text})]),id);
  });
  const version=original.derivedVersions.statistics, fresh=version+1;
  await put(fresh,'newer');
  assert.deepEqual(await (await page.fetch('/api/demos/'+id+'/statistics')).json(),{text:'newer'});
  await put(0,'old');
  const racing=load(db,{duringDerive:()=>put(fresh,'concurrent newer')});
  assert.deepEqual(await (await racing.fetch('/api/demos/'+id+'/statistics')).json(),{text:'concurrent newer'});
  const actual=(await racing.store.catalog()).demos[0];
  assert.equal(actual.derivedVersions.statistics,fresh);
  assert.equal(actual.id,original.id); assert.equal(actual.revision,original.revision);
  assert.equal(actual.contentSHA256,original.contentSHA256); assert.deepEqual(actual.sources,original.sources);
  // A tab still running the old bundle can write its own older version marker.
  await put(version-1,'older client finished last');
  const current=load(db);
  assert.deepEqual(await (await current.fetch('/api/demos/'+id+'/statistics')).json(),{id,derived:'statistics'});
  const recovered=(await current.store.catalog()).demos[0];
  assert.equal(recovered.derivedVersions.statistics,version); assert.deepEqual(recovered.sources,original.sources);
  assert.equal(recovered.contentSHA256,original.contentSHA256); assert.equal(recovered.id,id);
});
