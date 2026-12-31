/* On the hosted site raw imports and browser-scoped IDs always go to IndexedDB/WASM. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory;
  else if (root.ReplayHosted) {
    let storage;
    try { storage = root.localStorage; } catch { /* Browser may disable persistence. */ }
    const nativeFetch = root.fetch.bind(root);
    const base = (root.ReplayServiceBase || '/').replace(/\/$/, '');
    const network = (url, opts) => nativeFetch(typeof url === 'string' && url.startsWith('/api/') ? base + url : url, opts);
    const setReparseAccess = allowed => root.document.documentElement.classList.toggle('viewer-readonly-library', !allowed);
    setReparseAccess(false);
    const sources = factory(network, root.ReplayOfflineStore, storage, setReparseAccess);
    root.ReplaySources = sources;
    root.fetch = sources.fetch;
    // Replay normally waits for a click. Start the small public catalog before
    // the offline installer competes for bandwidth. Never prefetch demo data.
    if (root.document.getElementById('replay-library')) void sources.warmReplay();
  }
})(typeof window === 'object' ? window : globalThis, function (network, offline, storage, setReparseAccess) {
  'use strict';
  const directory = '服务器在线录像 · 此浏览器离线录像';
  const selectionKey = 'cs2-online-analysis-demos-v1';
  const isLocal = id => typeof id === 'string' && id.startsWith('local-');
  const response = (data, status = 200) => Response.json(data, { status });
  const scopedName = (demo, local) => {
    const label = local ? '本地离线' : '服务器在线';
    const paths = demo.sources?.length ? demo.sources : [{path: demo.name || demo.id}];
    return { ...demo, sourceType: local ? 'offline' : 'online', name: '【' + label + '】' + (demo.name || demo.id),
      sources: paths.map(origin => ({...origin, path: label + '/' + (origin.path || demo.name || demo.id)})) };
  };
  let volatileSelection = new Set();
  function selections() {
    try { return storage ? new Set(JSON.parse(storage.getItem(selectionKey) || '[]')) : new Set(volatileSelection); } catch { return new Set(volatileSelection); }
  }
  function select(id, on) {
    const ids = selections();
    if (on) ids.add(id); else ids.delete(id);
    volatileSelection = ids;
    try { storage?.setItem(selectionKey, JSON.stringify([...ids])); } catch { /* Keep this tab usable. */ }
  }
  function bounded(task, ms, message, controller) {
    let timer;
    const deadline = new Promise((_, reject) => {
      timer = setTimeout(() => {
        reject(new Error(message));
        controller?.abort();
      }, ms);
    });
    return Promise.race([task, deadline]).finally(() => clearTimeout(timer));
  }

  // Keep only an in-page snapshot. The catalog can contain owner-only entries,
  // so it must never enter the service worker cache or persistent storage.
  let pendingRemote, lastRemote, freshUntil = 0;
  async function requestCatalog(signal) {
    const res = await network('/api/library/demos', {cache:'no-store', priority:'high', signal});
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const data = await res.json();
    if (!Array.isArray(data.demos)) throw new Error('录像目录格式无效');
    return data;
  }
  async function readOnline() {
    for (let attempt = 0; ; attempt++) {
      const controller = new AbortController();
      try {
        const data = await bounded(requestCatalog(controller.signal), 6000, '读取服务器录像列表超时。', controller);
        setReparseAccess?.(data.canReparse === true);
        lastRemote = {demos:data.demos, scanning:!!data.scanning};
        freshUntil = Date.now() + 10000;
        return lastRemote;
      } catch (err) {
        if (!attempt && controller.signal.aborted) continue;
        freshUntil = 0;
        setReparseAccess?.(false);
        return {demos:lastRemote?.demos || [], scanning:false,
          error:'服务器录像库暂不可用，可继续使用本地离线录像。' + err.message};
      }
    }
  }
  function onlineCatalog(useWarm = false) {
    if (pendingRemote) return pendingRemote;
    if (useWarm && lastRemote && Date.now() < freshUntil && !lastRemote.scanning) return Promise.resolve(lastRemote);
    pendingRemote = readOnline().finally(() => { pendingRemote = null; });
    return pendingRemote;
  }
  async function localCatalog(replay = false) {
    try {
      const task = offline.catalog();
      return await (replay ? bounded(task, 5000, '读取本机离线录像超时，可刷新重试。') : task);
    } catch (error) {
      return {demos:[],scanning:false,error:'此浏览器无法访问离线存储。' + error.message};
    }
  }
  let sourceGroups = new Map();
  function canonicalId(id) { return sourceGroups.get(id)?.id || id; }
  function canonicalize(ids) {
    if (!ids) return;
    for (const id of [...ids]) {
      const current = canonicalId(id);
      if (id !== current) { ids.delete(id); ids.add(current); }
    }
  }
  function groupCopies(rows) {
    const groups = new Map(), index = new Map();
    for (const row of rows) {
      const key = /^[a-f0-9]{64}$/.test(row.contentSHA256) ? 'sha256:' + row.contentSHA256 : 'id:' + row.id;
      if (!groups.has(key)) groups.set(key,[]);
      groups.get(key).push(row);
    }
    const demos = [];
    for (const copies of groups.values()) {
      if (copies.length === 1) { demos.push(copies[0]); continue; }
      // Prefer a cached replay; a browser-local copy remains playable if connectivity changes.
      const priority = d => (d.status === 'ready' ? 4 : d.available !== false ? 2 : 0) + Number(isLocal(d.id));
      copies.sort((a,b) => priority(b) - priority(a) || a.id.localeCompare(b.id));
      const first = copies[0], sources = copies.flatMap(d => d.sources);
      const both = copies.some(d => !isLocal(d.id)) && copies.some(d => isLocal(d.id));
      const group = {...first, name:both ? first.name.replace(/^【[^】]*】/, '【在线 · 离线】') : first.name,
        analysis:copies.some(d => d.analysis), sources, sourceCount:sources.length,
        playbackSources:copies.map(d => ({id:d.id,sourceType:d.sourceType}))};
      for (const copy of copies) index.set(copy.id, group);
      demos.push(group);
    }
    sourceGroups = index;
    return demos;
  }
  function mergeCatalog(remote, local, analyses) {
    const ids = selections();
    const rows = remote.demos.map(demo => ({ ...scopedName(demo, false), analysis: ids.has(demo.id) }));
    rows.push(...local.demos.map(demo => scopedName(demo, true)));
    const merged = groupCopies(rows);
    const legacyCount = local.demos.filter(row => row.status === 'ready' && !row.contentSHA256).length;
    const identityMessage = legacyCount ? `${legacyCount} 场旧离线缓存待校验。重新选择原文件即可补全跨来源去重。` : '';
    return { demos: analyses ? merged.filter(d => d.analysis) : merged, scanning: !!(remote.scanning || local.scanning), maxDemos: 0, sourceMessage:[remote.error, local.error].filter(Boolean).join(' '), identityMessage };
  }
  async function list(analyses) {
    const [remote, local] = await Promise.all([onlineCatalog(), localCatalog()]);
    return mergeCatalog(remote, local, analyses);
  }
  // Only replay may display a partial catalog. Analysis workspaces require
  // both sources before resolving duplicate IDs and pruning selections.
  async function replayCatalog({useWarm = false, onPartial} = {}) {
    const remote = onlineCatalog(useWarm), local = localCatalog(true);
    let preview;
    if (onPartial) {
      // The user may open the library long after the page loaded. Show the
      // in-memory result while revalidating, but never use it as the final list.
      if (useWarm && pendingRemote && lastRemote?.demos.length) {
        onPartial({...mergeCatalog(lastRemote,{demos:[]},false), directory, waiting:'both'});
      }
      const {first, online} = await Promise.race([
        remote.then(first => ({first,online:true})),
        local.then(first => ({first,online:false})),
      ]);
      if (first.demos.length && (online || !useWarm || !lastRemote?.demos.length)) {
        const empty = {demos:[]};
        preview = online ? mergeCatalog(first,empty,false) : mergeCatalog(empty,first,false);
        onPartial({...preview, directory, waiting:online ? 'offline' : 'online'});
      }
    }
    const [server, browser] = await Promise.all([remote, local]);
    if (preview && (!browser.demos.length || !server.demos.length)) {
      return {...preview, directory, scanning:!!(server.scanning || browser.scanning),
        sourceMessage:[server.error,browser.error].filter(Boolean).join(' ')};
    }
    return {...mergeCatalog(server,browser,false),directory};
  }
  async function fetchSource(input, options = {}) {
    // Application API calls use root-relative paths. Assets and provider requests pass through.
    if (typeof input !== 'string' || !input.startsWith('/api/')) return network(input, options);
    const path = input.split('?')[0], method = (options.method || 'GET').toUpperCase();
    if (method === 'POST' && path === '/api/demos') return offline.fetch(input, options);
    const remove = /^\/api\/analyses\/([^/]+)$/.exec(path);
    if (method === 'DELETE' && remove) {
      const id = decodeURIComponent(remove[1]);
      const copies = sourceGroups.get(id)?.playbackSources || [{id}];
      for (const copy of copies) {
        if (isLocal(copy.id)) {
          const res = await offline.fetch('/api/analyses/'+encodeURIComponent(copy.id),options);
          if (!res.ok && res.status !== 404) return res;
        } else select(copy.id, false);
      }
      return response({removed:true});
    }
    if (/^\/api\/(?:library\/demos|analyses|demos)\/local-/.test(path)) return offline.fetch(input, options);
    if (method === 'GET' && ['/api/library/demos', '/api/analyses'].includes(path)) return response(await list(path === '/api/analyses'));
    if (path === '/api/library' || path === '/api/library/refresh') {
      const { demos, scanning, sourceMessage, identityMessage } = await list(false);
      const result = { count: demos.length, errors: sourceMessage ? [sourceMessage] : [] };
      return response({ enabled: true, directory, scanning, identityMessage, ...result, result });
    }
    if (path === '/api/session-settings') return response({});
    if (path === '/api/insights/config') return response({configured:false});
    if (method === 'POST' && path === '/api/library/reparse') {
      let ids;
      try { ids = JSON.parse(options.body)?.ids; } catch { /* Return the selection error below. */ }
      if (!Array.isArray(ids) || !ids.length || !ids.every(id => typeof id === 'string' && id.length)) {
        return response({error:'请选择要重新解析的录像。'},400);
      }
      const selected = [...new Set(ids)];
      const remote = selected.filter(id => !isLocal(id));
      const skipped = selected.filter(isLocal).map(id => ({id,error:'请重新选择原始 DEM 或 ZIP 文件以更新浏览器中的回放。'}));
      if (!remote.length) return response({queued:[],active:[],skipped},202);
      const res = await network(input, {...options, body:JSON.stringify({ids:remote})});
      if (!res.ok || !skipped.length) return res;
      const result = await res.json();
      return response({...result,skipped:[...result.skipped,...skipped]},res.status);
    }
    const parse = /^\/api\/library\/demos\/([^/]+)\/parse$/.exec(path);
    if (parse && method === 'POST') {
      const add = JSON.parse(options.body || '{}').mode === 'analysis';
      const res = await network(input, {...options, body: JSON.stringify({mode: 'playback'})});
      if (res.ok && add) select(decodeURIComponent(parse[1]), true);
      return res;
    }
    if (method === 'POST' && path === '/api/insights/evidence' && !(JSON.parse(options.body).demoIds || []).some(isLocal)) return network(input, options);
    if (method === 'POST' && (path === '/api/sample/tactics' || /^\/api\/demos\/[^/]+\/tactics$/.test(path))) return network(input, options);
    if (method !== 'GET') return response({error:'此操作仅适用于桌面版查看器。'}, 403);
    return network(input, options);
  }
  return { fetch: fetchSource, isLocal, canonicalId, canonicalize, replayCatalog,
    warmReplay: () => onlineCatalog(true), catalogReady: () => pendingRemote };
});
