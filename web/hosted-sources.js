/* On the hosted site raw imports and browser-scoped IDs always go to IndexedDB/WASM. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory;
  else if (root.ReplayHosted) {
    let storage;
    try { storage = root.localStorage; } catch { /* Browser may disable persistence. */ }
    const nativeFetch = root.fetch.bind(root);
    const base = (root.ReplayHostedBase || '/').replace(/\/$/, '');
    const network = (url, opts) => nativeFetch(typeof url === 'string' && url.startsWith('/api/') ? base + url : url, opts);
    const sources = factory(network, root.ReplayOfflineStore, storage);
    root.ReplaySources = sources;
    root.fetch = sources.fetch;
  }
})(typeof window === 'object' ? window : globalThis, function (network, offline, storage) {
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
  function notifyAccess(requiresLogin) {
    if (typeof document !== 'undefined') document.dispatchEvent(new CustomEvent('viewer-source-access', {detail: {requiresLogin}}));
  }
  let pendingRemote, previousRemote = [], sourceMessage = '';
  async function onlineCatalog() {
    if (!pendingRemote) pendingRemote = (async () => {
      try {
        const res = await network('/api/library/demos', {cache: 'no-store'});
        if (!res.ok) throw new Error('HTTP ' + res.status);
        const data = await res.json();
        if (!Array.isArray(data.demos)) throw new Error('录像目录格式无效');
        previousRemote = data.demos;
        sourceMessage = '';
        notifyAccess(!!data.requiresLogin);
        return { demos: previousRemote, scanning: !!data.scanning };
      } catch (err) {
        sourceMessage = '服务器录像库暂不可用，可继续使用本地离线录像。' + err.message;
        return { demos: previousRemote, scanning: false };
      } finally { pendingRemote = null; }
    })();
    return pendingRemote;
  }
  async function list(analyses) {
    let offlineMessage = '';
    const localCatalog = async () => {
      try { return await (analyses ? offline.analyses() : offline.catalog()); }
      catch (error) {
        offlineMessage = '此浏览器无法访问离线存储。' + error.message;
        return {demos:[],scanning:false};
      }
    };
    const [remote, local] = await Promise.all([onlineCatalog(), localCatalog()]);
    const ids = selections();
    let rows = remote.demos.map(demo => ({ ...scopedName(demo, false), analysis: ids.has(demo.id) }));
    if (analyses) rows = rows.filter(demo => demo.analysis);
    rows.push(...local.demos.map(demo => scopedName(demo, true)));
    return { demos: rows, scanning: !!(remote.scanning || local.scanning), maxDemos: 0, sourceMessage:[sourceMessage, offlineMessage].filter(Boolean).join(' ') };
  }
  async function fetchSource(input, options = {}) {
    // Application API calls use root-relative paths. Assets and provider requests pass through.
    if (typeof input !== 'string' || !input.startsWith('/api/')) return network(input, options);
    const path = input.split('?')[0], method = (options.method || 'GET').toUpperCase();
    if (method === 'POST' && path === '/api/demos') return offline.fetch(input, options);
    if (/^\/api\/(?:library\/demos|analyses|demos)\/local-/.test(path)) return offline.fetch(input, options);
    if (method === 'GET' && ['/api/library/demos', '/api/analyses'].includes(path)) return response(await list(path === '/api/analyses'));
    if (path === '/api/library' || path === '/api/library/refresh') {
      const { demos, scanning, sourceMessage } = await list(false);
      const result = { count: demos.length, errors: sourceMessage ? [sourceMessage] : [] };
      return response({ enabled: true, directory, scanning, ...result, result });
    }
    if (path === '/api/session-settings') return response({});
    if (path === '/api/insights/config') return response({configured:false});
    if (path === '/api/library/reparse') {
      const { ids } = JSON.parse(options.body);
      const skipped = ids.map(id => ({id, reason: isLocal(id) ? '请先移除本地回放缓存，再导入原文件。' : '在线录像由服务器管理。'}));
      return response({queued: [], active: [], skipped});
    }
    const parse = /^\/api\/library\/demos\/([^/]+)\/parse$/.exec(path);
    if (parse && method === 'POST') {
      const add = JSON.parse(options.body || '{}').mode === 'analysis';
      const res = await network(input, {...options, body: JSON.stringify({mode: 'playback'})});
      if (res.ok && add) select(decodeURIComponent(parse[1]), true);
      return res;
    }
    const remove = /^\/api\/analyses\/([^/]+)$/.exec(path);
    if (method === 'DELETE' && remove) {
      select(decodeURIComponent(remove[1]), false);
      return response({removed:true});
    }
    if (method === 'POST' && path === '/api/insights/evidence' && !(JSON.parse(options.body).demoIds || []).some(isLocal)) return network(input, options);
    if (method !== 'GET') return response({error:'此操作仅适用于桌面版查看器。'}, 403);
    return network(input, options);
  }
  return { fetch: fetchSource, isLocal };
});
