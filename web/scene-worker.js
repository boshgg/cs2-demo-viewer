// One background job per map. Only compact, transferable draw buffers leave
// the worker. User-selected VPKs are sliced locally, never uploaded.
'use strict';
importScripts('./scene-map.js', './scene-geometry.js', './vendor/fzstd.js');

function cache(op, map, value) {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('cs2-viewer-geometry-v1', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('maps');
    request.onerror = request.onblocked = () => reject(new Error('storage'));
    request.onsuccess = () => {
      const db = request.result;
      try {
        const tx = db.transaction('maps', op === 'get' ? 'readonly' : 'readwrite');
        const store = tx.objectStore('maps');
        const query = op === 'get' ? store.get(map) : op === 'put' ? store.put(value, map) : store.delete(map);
        tx.oncomplete = () => resolve(query.result);
        tx.onabort = () => reject(new Error('storage'));
      } catch (e) { reject(e); }
      finally { db.close(); }
    };
  });
}

async function desktopMap(map) {
  const res = await fetch('/api/replay/geometry/' + map, {
    headers: { 'X-Replay-Map': '1' }, cache: 'no-store', redirect: 'error', mode: 'same-origin'
  });
  if (res.status === 404) throw new Error('missing');
  if (!res.ok || !(Number(res.headers.get('Content-Length')) <= 96*1024*1024)) throw new Error('format');
  return new Uint8Array(await res.arrayBuffer());
}

async function prepare({ map, hosted, file, remove }) {
  if (!SceneMap.canonical(map)) throw new Error('mismatch');
  if (remove) await cache('delete', map);
  let bytes, source;
  if (file) {
    bytes = await SceneMap.readMap(file, map);
    source = 'file';
  } else {
    bytes = await cache('get', map).catch(() => null);
    source = 'cached';
    if (!bytes) {
      if (hosted) throw new Error('missing');
      bytes = await desktopMap(map);
      source = 'steam';
    }
  }
  postMessage({ type:'progress', source });
  const world = SceneGeometry.prepare(SceneMap.decode(bytes, fzstd));
  if (file) {
    // Store only the compressed section, and only after a successful decode.
    // Storage denial must not prevent use for the current session.
    try { await cache('put', map, bytes); source = 'cached'; } catch { /* private session */ }
  }
  postMessage({ type:'ready', source, world },
    [world.positions.buffer, world.indices.buffer, world.surfaces.buffer]);
}

async function preload(files) {
  // Other explicitly selected maps are prepared one at a time. Never keep
  // several decompressed maps or GPU scenes alive together on a tablet.
  let saved = 0;
  for (const file of files) {
    const map = file.name.toLowerCase().replace(/\.vpk$/, '');
    try {
      const bytes = await SceneMap.readMap(file, map);
      SceneGeometry.prepare(SceneMap.decode(bytes, fzstd));
      await cache('put', map, bytes);
      ++saved;
    } catch { /* count individually, preserve all previously usable entries */ }
    postMessage({ type:'saved', saved, map });
  }
  postMessage({ type:'done', saved, total:files.length });
}

self.onmessage = async ({data}) => {
  try {
    if (data.files) await preload(data.files);
    else await prepare(data);
  } catch (e) {
    postMessage({ type:'error', code:e.message || 'format' });
  }
};
