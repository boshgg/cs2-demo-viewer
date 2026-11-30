/* Parsed browser-owned records. Raw input is a File passed only to a local worker. */
(function () {
  'use strict';
  if (!window.ReplayHosted) return;
  const workerURL = new URL('./offline-worker.js', document.currentScript.src);
  const pending = new Map();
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
    for (const [id, job] of pending) rows.set(id, { ...job.info });
    return { demos: [...rows.values()], scanning: false };
  }
  async function analyses() {
    return { demos: (await catalog()).demos.filter(row => row.analysis), maxDemos: 0 };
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
      try { worker.postMessage(message); } catch (error) { done(reject,error); }
    });
  }
  const json = (value, status=200) => Response.json(value, {status});
  const error = (message, status=400) => json({error:message},status);
  const hex = buffer => [...new Uint8Array(buffer)].map(byte => byte.toString(16).padStart(2,'0')).join('');
  async function fileDigest(file, signal) {
    // Hash fixed-size chunks to identify duplicate content without reading a whole match into memory.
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
  function enqueue(file, member, info) {
    const controller = new AbortController();
    const job = {info,controller};
    pending.set(info.id,job);
    queue = queue.then(async () => {
      if (controller.signal.aborted) return;
      try {
        info.status = 'parsing'; info.message = '正在浏览器中解析，请保留此页直到完成';
        const result = await callWorker({type:'parse',file,id:info.id,name:info.name,member,encoding:'json-bytes'}, controller.signal,
          value => { info.progress = value; });
        controller.signal.throwIfAborted();
        const ready = {...info,map:result.map || '',status:'ready',progress:1,message:'已保存在此浏览器'};
        await transaction(['catalog',...parts],'readwrite',tx=>{
          for (const part of parts) tx.objectStore(part).put(asBlob(result[part]),info.id);
          tx.objectStore('catalog').put(ready,info.id);
        });
        pending.delete(info.id);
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
    const members = zipped ? (await callWorker({type:'list',file},signal)).members.map(row=>row.name) : [''];
    if (!members.length) return error('压缩包中没有可用的 Demo');
    const digest = await fileDigest(file,signal);
    const ids = [];
    let shared = true;
    for (const member of members) {
      signal?.throwIfAborted();
      const key = member ? hex(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(digest+'|'+member))) : digest;
      const id = 'local-'+key.slice(0,24);
      ids.push(id);
      const row = await read('catalog',id) || pending.get(id)?.info;
      if (row && row.status!=='error') { if (active) await setAnalysis(id,true); continue; }
      shared=false;
      const path=file.webkitRelativePath || file.name;
      const info={id,name:member.split('/').pop() || file.name,map:'',revision:id,status:'queued',progress:0,analysis:active,
        message:'等待浏览器解析',available:true,sourceCount:1,sources:[{path,member,kind:zipped?'zip':'dem',available:true}]};
      enqueue(file,member,info);
    }
    return json({id:ids[0],ids,shared},202);
  }
  async function evidence(id,scope={},signal) {
    const file=await read('replay',id);
    if (!file) throw new Error('本机没有此录像的回放缓存');
    return callWorker({type:'evidence',id,file,team:scope.team || '',playerId:scope.playerId || ''},signal);
  }
  async function route(path,opts={}) {
    const url=new URL(path,location.origin), method=(opts.method || 'GET').toUpperCase();
    if (url.pathname==='/api/demos' && method==='POST') return importFile(opts.body?.get('demo'),url.searchParams.get('mode')==='analysis',opts.signal);
    const m=url.pathname.match(/^\/api\/(library\/demos|demos|analyses)\/(local-[a-f0-9]+)(?:\/(status|parse|analysis|statistics))?$/);
    if (!m) return error('未知的离线录像请求',404);
    const [,group,id,operation]=m;
    const row=pending.get(id)?.info || await read('catalog',id);
    if (!row) return error('本浏览器中没有这场录像，请重新选择原文件',404);
    if (method==='GET' && operation==='status') return json(row);
    if (method==='POST' && group==='library/demos' && operation==='parse') {
      if (JSON.parse(opts.body || '{}').mode==='analysis') await setAnalysis(id,true);
      return json({...row,cached:row.status==='ready'});
    }
    if (method==='DELETE' && !operation) {
      if (group==='analyses') await setAnalysis(id,false);
      else if (group==='library/demos' || pending.has(id)) {
        pending.get(id)?.controller.abort(); pending.delete(id);
        await transaction(['catalog',...parts],'readwrite',tx=>{ for(const name of ['catalog',...parts]) tx.objectStore(name).delete(id); });
      }
      return new Response(null,{status:204});
    }
    if (method==='GET' && group==='demos' && (!operation || parts.includes(operation))) {
      const blob=await read(operation || 'replay',id);
      return blob ? new Response(blob,{headers:{'Content-Type':'application/json'}}) : error('请等待本机解析完成',409);
    }
    return error('未提供这个离线操作',405);
  }
  window.ReplayOfflineStore={catalog,analyses,evidence,fetch:async (path,opts)=>{
    try {return await route(path,opts);} catch (e) {if(e.name==='AbortError') throw e; return error(e.message || '浏览器无法读取本地录像');}
  }};
})();
