/* Parsed browser-owned records. Raw input is a File passed only to a local worker. */
(function () {
  'use strict';
  if (!window.ReplayHosted) return;
  const workerURL = new URL('./offline-worker.js', document.currentScript.src);
  const pending = new Map();
  // Earlier browser caches do not include sampled player movement modes.
  const requiredMovementVersion = 1;
  const requiredViewVersion = 1;
  const derivedVersions = {statistics:2,analysis:1};
  const parts = ['replay', 'analysis', 'statistics'];
  let dbPromise, queue = Promise.resolve();

  function database() {
    if (dbPromise) return dbPromise;
    dbPromise = new Promise((resolve, reject) => {
      const open = indexedDB.open('cs2-viewer-offline-v1', 1);
      open.onupgradeneeded = () => {
        for (const name of ['catalog', ...parts]) open.result.createObjectStore(name);
      };
      open.onsuccess = () => {
        const db = open.result;
        db.onversionchange = () => { db.close(); dbPromise = null; };
        resolve(db);
      };
      open.onerror = () => reject(open.error);
    }).catch(error => { dbPromise = null; throw error; });
    return dbPromise;
  }
  async function transaction(names, mode, fn) {
    const db = await database();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(names, mode);
      tx.onabort = () => reject(tx.error || new Error('浏览器存储事务中断'));
      tx.oncomplete = () => resolve(request?.result);
      let request;
      try { request = fn(tx); } catch (error) { tx.abort(); reject(error); }
    });
  }
  const read = (store, id) => transaction([store], 'readonly', tx => tx.objectStore(store).get(id));
  async function setAnalysis(id, active) {
    const job = pending.get(id);
    if (job) job.info.analysis = active;
    await transaction(['catalog'], 'readwrite', tx => {
      const store = tx.objectStore('catalog'), req = store.get(id);
      req.onsuccess = () => { if (req.result) store.put({ ...req.result, analysis: active }, id); };
    });
  }
  async function catalog() {
    const saved = await transaction(['catalog'], 'readonly', tx => tx.objectStore('catalog').getAll());
    const rows = new Map(saved.map(row => [row.id, row]));
    for (const [id, job] of pending) {
      if (!job.upgrading || !rows.has(id)) rows.set(id, { ...job.info });
    }
    return { demos: [...rows.values()], scanning: false };
  }
  async function analyses() {
    return { demos: (await catalog()).demos.filter(row => row.analysis), maxDemos: 0 };
  }
  // Read the blob and any byte offsets from the same IndexedDB snapshot.
  // Saving offsets is optional. A later parse must never inherit old slices.
  async function playback(id) {
    if (!/^local-[a-f0-9]+$/.test(id)) throw new Error('本机没有此录像的回放缓存');
    let meta;
    const blob=await transaction(['catalog','replay'],'readonly',tx=>{
      meta=tx.objectStore('catalog').get(id);
      return tx.objectStore('replay').get(id);
    });
    const row=meta.result;
    if (!row || !blob) return {};
    const save = ranges => transaction(['catalog'],'readwrite',tx=>{
      const store=tx.objectStore('catalog'), req=store.get(id);
      req.onsuccess=()=>{
        const current=req.result;
        if (current && current.revision===row.revision && current.parsedAt===row.parsedAt)
          store.put({...current,playbackRanges:ranges},id);
      };
    });
    return {blob,ranges:row.playbackRanges,save};
  }
  function callWorker(message, signal, progress) {
    return new Promise((resolve, reject) => {
      signal?.throwIfAborted();
      const worker = new Worker(workerURL);
      const done = (f, value) => { worker.terminate(); signal?.removeEventListener('abort', abort); f(value); };
      const abort = () => done(reject, new DOMException('已取消', 'AbortError'));
      signal?.addEventListener('abort', abort, { once: true });
      worker.onerror = e => done(reject, new Error(e.message || '浏览器解析器停止，请检查文件或可用内存'));
      worker.onmessageerror = () => done(reject, new Error('浏览器无法读取解析结果'));
      worker.onmessage = ({data}) => {
        if (data.type === 'progress') { progress?.(data.progress); return; }
        if (data.type === 'error') done(reject, new Error(data.error));
        else if (data.type === (message.type === 'parse' ? 'result' : message.type) && data.id === message.id) done(resolve, data);
        else done(reject, new Error('离线解析结果与请求不匹配'));
      };
      try { worker.postMessage(window.ReplayEdge?{...message,edge:window.ReplayEdge}:message); } catch (error) { done(reject,error); }
    });
  }
  const json = (value, status=200) => Response.json(value, {status});
  const error = (message, status=400) => json({error:message},status);
  const hex = buffer => [...new Uint8Array(buffer)].map(byte => byte.toString(16).padStart(2,'0')).join('');
  async function legacyFileDigest(file, signal) {
    // v4.6 used the container's chunk-tree digest; recover its cache ID only on reimport.
    const blocks = [];
    for (let start=0; start<file.size; start+=4*1024*1024) {
      signal?.throwIfAborted();
      const chunk = await file.slice(start,start+4*1024*1024).arrayBuffer();
      blocks.push(hex(await crypto.subtle.digest('SHA-256',chunk)));
    }
    return hex(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(blocks.join(''))));
  }
  function asBlob(value) {
    if (!(ArrayBuffer.isView(value) || value instanceof ArrayBuffer) || !value.byteLength) {
      throw new Error('离线解析结果缺少数据，请重新选择录像');
    }
    return new Blob([value], {type:'application/json'});
  }
  function addOrigin(row, origin) {
    const sources = row.sources || [];
    if (!sources.some(x => x.path === origin.path && (x.member || '') === origin.member)) row.sources = [...sources,origin];
    row.sourceCount = row.sources?.length || 0;
  }
  async function reuse(id, digest, origin, active) {
    const update = row => {
      row.contentSHA256 = digest;
      if (active) row.analysis = true;
      addOrigin(row, origin);
    };
    const job = pending.get(id);
    if (job) update(job.info);
    await transaction(['catalog'], 'readwrite', tx => {
      const store = tx.objectStore('catalog'), req = store.get(id);
      req.onsuccess = () => {
        if (req.result) { update(req.result); store.put(req.result,id); }
      };
    });
  }
  function enqueue(file, member, info, upgrading) {
    const controller = new AbortController();
    const job = {info,controller,upgrading};
    pending.set(info.id,job);
    queue = queue.then(async () => {
      if (controller.signal.aborted) return;
      try {
        info.status = 'parsing'; info.message = '正在浏览器中解析，请保留此页直到完成';
        const result = await callWorker({type:'parse',file,id:info.id,name:info.name,member,encoding:'json-bytes'}, controller.signal,
          value => { info.progress = value; });
        controller.signal.throwIfAborted();
        if (!(result.movementVersion >= requiredMovementVersion && result.viewVersion >= requiredViewVersion)) throw new Error('浏览器仍在使用旧解析器，请刷新页面后重新选择录像。');
        const ready = {...info,movementVersion:result.movementVersion,viewVersion:result.viewVersion,derivedVersions:{...derivedVersions},map:result.map || '',status:'ready',progress:1,message:'已保存在此浏览器'};
        ready.playbackRanges=result.playbackRanges || null;
        ready.parsedAt=Date.now();
        const blobs = parts.map(part => asBlob(result[part]));
        await transaction(['catalog',...parts],'readwrite',tx=>{
          const store = tx.objectStore('catalog'), previous = store.get(info.id);
          previous.onsuccess = () => {
            // Do not resurrect a removed cache or downgrade a newer tab's parse.
            if ((upgrading && !previous.result) || previous.result?.movementVersion > ready.movementVersion || previous.result?.viewVersion > ready.viewVersion) return;
            parts.forEach((part,i) => tx.objectStore(part).put(blobs[i],info.id));
            // Another tab can have completed an import of these same bytes.
            for (const origin of previous.result?.sources || []) addOrigin(ready,origin);
            if (upgrading) ready.analysis = previous.result.analysis;
            else if (previous.result?.analysis) ready.analysis = true;
            store.put(ready,info.id);
          };
        });
        if (pending.get(info.id) === job) pending.delete(info.id);
      } catch (err) {
        if (!controller.signal.aborted) {
          info.status='error';
          info.error=err.name==='QuotaExceededError' ? '浏览器存储空间不足，请移除旧录像后重新选择文件' : err.message;
        }
      }
    });
  }
  async function importFile(file, active, signal) {
    if (!file || !file.size || !/\.(dem|zip)$/i.test(file.name)) return error('请选择非空 .dem 或 .zip 文件');
    const zipped = /\.zip$/i.test(file.name);
    const members = (await callWorker({type:'fingerprint',file},signal)).members;
    if (!members.length) return error('压缩包中没有可用的 Demo');
    const rows = (await catalog()).demos;
    const legacy = rows.some(row => row.status === 'ready' && !row.contentSHA256) ? await legacyFileDigest(file,signal) : '';
    const byHash = new Map(rows.filter(row => row.contentSHA256).map(row => [row.contentSHA256,row.id]));
    const ids = new Set();
    let shared = true;
    for (const {name:member, contentSHA256:digest} of members) {
      signal?.throwIfAborted();
      if (!/^[a-f0-9]{64}$/.test(digest)) throw new Error('无法校验录像内容，请刷新后重试');
      let id = byHash.get(digest) || 'local-'+digest;
      if (legacy) {
        const key = member ? hex(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(legacy+'|'+member))) : legacy;
        const old = rows.find(row => row.id === 'local-'+key.slice(0,24) && !row.contentSHA256 && row.status === 'ready');
        if (old) id = old.id;
      }
      ids.add(id);
      byHash.set(digest,id);
      const origin = {path:file.webkitRelativePath || file.name,member,kind:zipped?'zip':'dem',available:true};
      const saved = await read('catalog',id);
      const running = pending.get(id);
      if ((running && running.info.status !== 'error') || (saved?.movementVersion >= requiredMovementVersion && saved?.viewVersion >= requiredViewVersion)) {
        await reuse(id,digest,origin,active);
        continue;
      }
      if (!saved) shared = false;
      const info = {...saved,id,name:saved?.name || member.split('/').pop() || file.name,map:saved?.map || '',
        revision:id+'-m'+requiredMovementVersion+'-v'+requiredViewVersion,status:'queued',progress:0,analysis:active || !!saved?.analysis,
        contentSHA256:digest,message:'等待浏览器解析',available:true};
      addOrigin(info,origin);
      // Fingerprinting is asynchronous. Claim the ID before awaiting more I/O
      // so parallel imports in this tab do not enqueue the same upgrade twice.
      enqueue(file,member,info,!!saved);
      if (saved) await reuse(id,digest,origin,active);
    }
    const imported = [...ids];
    return json({id:imported[0],ids:imported,shared},202);
  }
  async function evidence(id,scope={},signal) {
    const file=await read('replay',id);
    if (!file) throw new Error('本机没有此录像的回放缓存');
    return callWorker({type:'evidence',id,file,team:scope.team || '',playerId:scope.playerId || ''},signal);
  }
  async function route(path,opts={}) {
    const url=new URL(path,location.origin), method=(opts.method || 'GET').toUpperCase();
    if (url.pathname==='/api/demos' && method==='POST') return importFile(opts.body?.get('demo'),url.searchParams.get('mode')==='analysis',opts.signal);
    const m=url.pathname.match(/^\/api\/(library\/demos|demos|analyses)\/(local-[a-f0-9]+)(?:\/(status|parse|analysis|statistics|tactics))?$/);
    if (!m) return error('未知的离线录像请求',404);
    const [,group,id,operation]=m;
    const job = pending.get(id);
    // Importers poll the new job. Ordinary playback keeps using the last
    // successful cache until all three replacement blobs commit together.
    const row = job && (!job.upgrading || operation === 'status') ? job.info : await read('catalog',id);
    if (!row) return error('本浏览器中没有这场录像，请重新选择原文件',404);
    if (method==='POST' && group==='demos' && operation==='tactics') {
      const file=await read('replay',id);
      if (!file) return error('本机没有此录像的回放缓存',409);
      const {result}=await callWorker({type:'tactics',id,file,query:opts.body},opts.signal);
      return json(result);
    }
    if (method==='GET' && operation==='status') return json(row);
    if (method==='POST' && group==='library/demos' && operation==='parse') {
      if (JSON.parse(opts.body || '{}').mode==='analysis') await setAnalysis(id,true);
      return json({...row,cached:row.status==='ready'});
    }
    if (method==='DELETE' && !operation) {
      if (group==='analyses') await setAnalysis(id,false);
      else if (group==='library/demos' || pending.has(id)) {
        pending.get(id)?.controller.abort(); pending.delete(id);
        if (group==='demos' && job?.upgrading) return new Response(null,{status:204});
        await transaction(['catalog',...parts],'readwrite',tx=>{ for(const name of ['catalog',...parts]) tx.objectStore(name).delete(id); });
      }
      return new Response(null,{status:204});
    }
    if (method==='GET' && group==='demos' && (!operation || parts.includes(operation))) {
      const wanted = derivedVersions[operation];
      if (row.status === 'ready' && wanted && (row.derivedVersions?.[operation] || 0) < wanted) {
        const file = await read('replay',id);
        if (!file) return error('本机回放缓存缺失，请重新导入录像',409);
        const result = await callWorker({type:'derive', id, file, part:operation, encoding:'json-bytes'},opts.signal);
        const upgraded = asBlob(result[operation]);
        await transaction(['catalog',operation],'readwrite', tx => {
          const catalog = tx.objectStore('catalog'), existing = catalog.get(id);
          existing.onsuccess = () => {
            if (!existing.result || (existing.result.derivedVersions?.[operation] || 0) >= wanted) return;
            tx.objectStore(operation).put(upgraded,id);
            catalog.put({...existing.result,derivedVersions:{...existing.result.derivedVersions,[operation]:wanted}},id);
          };
        });
      }
      const blob=await read(operation || 'replay',id);
      return blob ? new Response(blob,{headers:{'Content-Type':'application/json'}}) : error('请等待本机解析完成',409);
    }
    return error('未提供这个离线操作',405);
  }
  window.ReplayOfflineStore={catalog,analyses,evidence,playback,fetch:async (path,opts)=>{
    try {return await route(path,opts);} catch (e) {if(e.name==='AbortError') throw e; return error(e.message || '浏览器无法读取本地录像');}
  }};
})();
