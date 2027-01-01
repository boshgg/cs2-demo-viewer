// One background job per map. Only compact, transferable draw buffers leave
// the worker. User-selected VPKs are sliced locally, never uploaded.
'use strict';
// The content-addressed worker includes these dependencies. Keep standalone
// operation for older pages that still use the unversioned worker URL.
if (!globalThis.ScenePack) {
  importScripts('./scene-map.js', './scene-geometry.js', './scene-pack.js', './vendor/fzstd.js');
}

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

// Another tab or a suspended WebKit storage process can hold an IndexedDB
// request indefinitely. An optional cache must never block online playback.
let slowStorage=false;
async function optionalCache(...args) {
  if (slowStorage || typeof indexedDB==='undefined') return;
  let timer;
  try {
    return await Promise.race([cache(...args),new Promise(resolve=>{
      timer=setTimeout(()=>{slowStorage=true;resolve();},650);
    })]);
  } catch { return; }
  finally { clearTimeout(timer); }
}

async function verified(bytes,pack) {
  if (!(bytes instanceof Uint8Array) || bytes.length!==pack.size) return false;
  const digest=await crypto.subtle.digest('SHA-256',bytes);
  return Array.from(new Uint8Array(digest),n=>n.toString(16).padStart(2,'0')).join('')===pack.hash;
}

async function download(map,pack,base,retry,detail=false,edge) {
  const root=new URL(base,self.location.href);
  if (root.origin!==self.location.origin || !root.pathname.endsWith('/')) throw new Error('network');
  const route=detail==='actors'?'scene-actors/':detail?'scene-detail/':'scene-maps/';
  // Prioritize the playable base, then visible equipment, then the HD background.
  const priority=detail==='actors'?'auto':detail?'low':'high';
  const url=new URL(route+map+'/'+pack.hash,root);
  const total=pack.size;
  let received=0, next=0;
  const progress=()=>postMessage({type:'download',source:'server',received,total});
  progress();
  if(edge && !retry && globalThis.ViewerEdge) {
    const bytes=await ViewerEdge.scene(edge,route+map,pack,{priority,progress(n){received=n;progress();}});
    if(bytes)return bytes;
    received=0;
    progress();
  }
  const response=await fetch(url,{mode:'same-origin',credentials:'omit',referrerPolicy:'no-referrer',
    redirect:'error',cache:retry?'reload':'default',priority});
  if (!response.ok) throw new Error('network');
  const reader=response.body?.getReader();
  if (!reader) {
    if (Number(response.headers.get('Content-Length'))!==total) throw new Error('network');
    return new Uint8Array(await response.arrayBuffer());
  }
  const bytes=new Uint8Array(total);
  for (;;) {
    const {done,value}=await reader.read();
    if (done) break;
    if (value.length>total-received) { await reader.cancel(); throw new Error('network'); }
    bytes.set(value,received);
    received+=value.length;
    if (received>=next || received===total) {progress();next=received+total/50;}
  }
  if (received!==total) throw new Error('network');
  return bytes;
}

async function hostedWorld(map,pack,base,retry,edge) {
  if (!/^[a-f0-9]{64}$/.test(pack.hash) || !Number.isInteger(pack.size) ||
      pack.size<77 || pack.size>ScenePack.maxFile) throw new Error('pack');
  const key='hosted:'+map;
  const saved=!retry && await optionalCache('get',key);
  const cached=saved?.hash===pack.hash && await verified(saved.bytes,pack);
  const bytes=cached?saved.bytes:await download(map,pack,base,retry,false,edge);
  if (!cached && !await verified(bytes,pack)) throw new Error('pack');
  const source=cached?'server-cache':'server';
  postMessage({type:'progress',source});
  const world=ScenePack.decode(bytes,map,fzstd,SceneGeometry);
  if (!cached) await optionalCache('put',key,{hash:pack.hash,bytes});
  return {source,world};
}

async function prepare({ map, hosted, file, remove, pack, base, retry, edge }) {
  if (!SceneMap.canonical(map)) throw new Error('mismatch');
  if (remove) await cache('delete', map);
  let bytes, source, world;
  if (file) {
    bytes = await SceneMap.readMap(file, map);
    source = 'file';
  } else {
    // Explicitly selected versions, e.g. an older map, take precedence.
    bytes = hosted && pack ? await optionalCache('get',map) : await cache('get', map).catch(() => null);
    source = 'cached';
    if (!bytes && !hosted) {
      bytes = await desktopMap(map);
      source = 'steam';
    }
  }
  if (bytes) {
    postMessage({ type:'progress', source });
    try { world = SceneGeometry.prepare(SceneMap.decode(bytes, fzstd)); }
    catch (err) { if (file || !hosted || !pack) throw err; }
  }
  if (!world) {
    if (!hosted || !pack) throw new Error('missing');
    try { ({source,world}=await hostedWorld(map,pack,base,retry,edge)); }
    catch { throw new Error('network'); }
  }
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

// The base layer stays interactive while a separate instance of this worker
// prepares detail. The GPU acknowledges each transfer before we decode more.
let detailStream,remaining;
async function startDetail({map,pack,base,tier,retry,edge}) {
  if (!globalThis.SceneDetail) importScripts('./scene-detail.js');
  if (!SceneMap.canonical(map) || !['hd','full'].includes(tier) || !/^[a-f0-9]{64}$/.test(pack.hash) ||
      !Number.isInteger(pack.size) || pack.size<256 || pack.size>SceneDetail.maxFile) throw new Error('detail');
  const key='detail:'+tier+':'+map;
  const saved=!retry && await optionalCache('get',key);
  const cached=saved?.hash===pack.hash && await verified(saved.bytes,pack);
  const bytes=cached?saved.bytes:await download(map,pack,base,retry,true,edge);
  if(!cached && !await verified(bytes,pack))throw new Error('detail');
  detailStream=SceneDetail.open(bytes,map);
  const {info,albedo,shade}=detailStream;
  remaining=info.blocks;
  postMessage({type:'progress',cached});
  if(!cached) void optionalCache('put',key,{hash:pack.hash,bytes});
  const bitmaps=[];
  for(const channel of [albedo,shade]){
    const blob=new Blob([channel],{type:'image/webp'});
    const edge=info.grid*info.tile;
    const down=tier==='hd' && edge>2560 && channel===albedo;
    try{
      const options={premultiplyAlpha:'none',colorSpaceConversion:'none'};
      if(down) Object.assign(options,{resizeWidth:edge/2,resizeHeight:edge/2,resizeQuality:'medium'});
      bitmaps.push(await createImageBitmap(blob,options));
    }catch {
      // Some older mobile browsers implement image decoding on the window only.
      bitmaps.push(blob);
    }
  }
  postMessage({type:'surfaces',bitmaps,info},bitmaps.filter(b=>!(b instanceof Blob)));
}
function detailNext(){
  if(!detailStream || remaining<=0)throw new Error('detail');
  const block=detailStream.next(fzstd);
  remaining--;
  postMessage({type:'block',remaining,...block},[block.vertex.buffer,block.index.buffer]);
  if (!remaining)detailStream=null;
}

async function actorBatch({id,pack,base,retry,edge}) {
  if (!globalThis.SceneActorPack) importScripts('./scene-actor-pack.js');
  if(!SceneActorPack.families.includes(id) || !/^[a-f0-9]{64}$/.test(pack.hash) ||
      !Number.isInteger(pack.size) || pack.size<256 || pack.size>SceneActorPack.maxFile) throw new Error('actors');
  const key='actor:'+id;
  const saved=!retry && await optionalCache('get',key);
  const cached=saved?.hash===pack.hash && await verified(saved.bytes,pack);
  const bytes=cached?saved.bytes:await download(id,pack,base,retry,'actors',edge);
  if(!cached && !await verified(bytes,pack))throw new Error('actors');
  const {atlas,...layer}=SceneActorPack.decode(bytes,id,fzstd);
  const blob=new Blob([atlas],{type:'image/webp'});
  let bitmap;
  try {
    bitmap=await createImageBitmap(blob,{premultiplyAlpha:'none',colorSpaceConversion:'none'});
  } catch { bitmap=blob; }
  if(!cached)await optionalCache('put',key,{hash:pack.hash,bytes});
  const transfer=[layer.frames,layer.vertex.buffer,layer.index.buffer];
  if(!(bitmap instanceof Blob)) transfer.push(bitmap);
  postMessage({type:'actors',layer,bitmap},transfer);
}

self.onmessage = async ({data}) => {
  try {
    if (data.actors) await actorBatch(data);
    else if (data.detail) await startDetail(data);
    else if(data.next) detailNext();
    else if (data.files) await preload(data.files);
    else await prepare(data);
  } catch (e) {
    postMessage({ type:'error', code:e.message || 'format' });
  }
};
