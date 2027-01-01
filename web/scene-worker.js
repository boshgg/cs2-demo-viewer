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
        // A group of exact keys is removed atomically, in this map store only.
        let query;
        if (op==='get') query=store.get(map);
        else if (op==='put') {
          const detail=/^detail:(hd|full):([a-z0-9_]+)$/.exec(map);
          // Commit the completed pack and retire its temporary ranges in one
          // transaction. A quota error leaves the resumable copy usable.
          if (detail) for (const key of segmentKeys(detail[2],detail[1])) store.delete(key);
          query=store.put(value,map);
        }
        else if (op==='purge') {
          for (const key of map) query=store.delete(key);
        } else query=store.delete(map);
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
      const largeWrite=args[0]==='put' && args[2]?.bytes?.byteLength>4*1024*1024;
      timer=setTimeout(()=>{slowStorage=true;resolve();},largeWrite?3500:650);
    })]);
  } catch { return; }
  finally { clearTimeout(timer); }
}

async function verified(bytes,pack) {
  if (!(bytes instanceof Uint8Array) || bytes.length!==pack.size) return false;
  const digest=await crypto.subtle.digest('SHA-256',bytes);
  return Array.from(new Uint8Array(digest),n=>n.toString(16).padStart(2,'0')).join('')===pack.hash;
}

const segmentSize=2*1024*1024;
const detailKey=(map,tier)=>'detail:'+tier+':'+map;
const partKey=(map,tier,i)=>'part:'+map+':'+tier+':'+i;
// Bound each map's temporary storage, including after a model revision.
function segmentKeys(map,tier) {
  return Array.from({length:40},(_,i)=>partKey(map,tier,i));
}
function mapKeys(map,includeLocal) {
  return [...(includeLocal?[map]:[]),'hosted:'+map,
    ...['hd','full'].flatMap(tier=>[detailKey(map,tier),...segmentKeys(map,tier)])];
}

// Persist only complete ranges. A page reload, a map change or an interrupted
// connection can reuse them. A complete SHA-256 check precedes any decoding.
async function segmentedMap(url,map,tier,pack,options,onProgress) {
  const bytes=new Uint8Array(pack.size);
  const count=Math.ceil(pack.size/segmentSize);
  let next=0, received=0, last=0, lastAt=Date.now();
  const controller=new AbortController();
  function advance(n) {
    received+=n;
    if (received-last>=256*1024 || received===pack.size || Date.now()-lastAt>=3000) {
      lastAt=Date.now();
      last=received;
      onProgress(received);
    }
  }
  async function lane() {
    while (next<count && !controller.signal.aborted) {
      const i=next++, start=i*segmentSize, end=Math.min(start+segmentSize,pack.size);
      const key=partKey(map,tier,i);
      const saved=await optionalCache('get',key);
      if (saved?.hash===pack.hash && saved.bytes instanceof Uint8Array && saved.bytes.length===end-start) {
        bytes.set(saved.bytes,start);
        advance(end-start);
        continue;
      }
      if (controller.signal.aborted) return;
      const range='bytes='+start+'-'+(end-1);
      const res=await fetch(url,{...options,cache:'no-store',signal:controller.signal,headers:{Range:range}});
      if (res.status!==206 || res.headers.get('Content-Range')!=='bytes '+start+'-'+(end-1)+'/'+pack.size) {
        // Some older proxies return 200 for every range. Drop those streams
        // and let the normal single request handle the whole file instead.
        throw new Error(res.status===200?'whole':'network');
      }
      const reader=res.body?.getReader();
      if (!reader) throw new Error('whole');
      let offset=start;
      try {
        for (;;) {
          const {value,done}=await reader.read();
          if (done) break;
          if (offset+value.byteLength>end) throw new Error('network');
          bytes.set(value,offset);
          offset+=value.byteLength;
          advance(value.byteLength);
        }
      } finally {reader.releaseLock();}
      if (offset!==end) throw new Error('network');
      // A subarray would clone the backing buffer of the entire map into
      // IndexedDB for every single part.
      await optionalCache('put',key,{hash:pack.hash,bytes:bytes.slice(start,end)});
    }
  }
  try {
    await Promise.all([lane(),lane(),lane()]);
  } catch (e) {
    controller.abort();
    if (e.message==='whole') return null;
    throw e;
  }
  if (!await verified(bytes,pack)) {
    await optionalCache('purge',segmentKeys(map,tier));
    return null;
  }
  return bytes;
}

async function download(map,pack,base,retry,detail=false,edge,tier) {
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
  const options={mode:'same-origin',credentials:'omit',referrerPolicy:'no-referrer',
    redirect:'error',cache:retry?'reload':'default',priority};
  if (detail===true && total>2*segmentSize && typeof AbortController!=='undefined') {
    const parts=await segmentedMap(url,map,tier,pack,options,n=>{received=n;progress();});
    if (parts) return parts;
    received=0;
    options.cache='reload';
    progress();
  }
  const response=await fetch(url,options);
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
  if (saved && !cached) await optionalCache('delete',key);
  const bytes=cached?saved.bytes:await download(map,pack,base,retry,false,edge);
  if (!cached && !await verified(bytes,pack)) throw new Error('pack');
  const source=cached?'server-cache':'server';
  postMessage({type:'progress',source});
  const world=ScenePack.decode(bytes,map,fzstd,SceneGeometry);
  if (!cached) await optionalCache('put',key,{hash:pack.hash,bytes});
  return {source,world};
}

async function prepare({ map, hosted, file, remove, pack, base, retry, edge, detailAvailable }) {
  if (!SceneMap.canonical(map)) throw new Error('mismatch');
  if (remove) {
    // Discard derived geometry and resumable downloads for this map only.
    // Explicitly selected local files are removed only by the local reset.
    await optionalCache('purge',mapKeys(map,remove!=='models'));
    retry=true;
  }
  let bytes, source, world;
  if (file) {
    bytes = await SceneMap.readMap(file, map);
    source = 'file';
  } else {
    const saved=(!remove || (remove==='models' && !pack && hosted)) && await optionalCache('get',map);
    // Older viewers stored only the raw collision section. It can still
    // ground the camera, but must not suppress a published detail layer.
    // Explicit VPK selections made with this version remain overrides.
    bytes=saved?.manual ? saved.bytes : saved;
    source=bytes && !saved?.manual && detailAvailable?'legacy-cache':'cached';
    if (!bytes && !hosted) {
      bytes = await desktopMap(map);
      source = 'steam';
    }
  }
  if (bytes) {
    postMessage({ type:'progress', source });
    try { world = SceneGeometry.prepare(SceneMap.decode(bytes, fzstd)); }
    catch (err) {
      if (file || source==='steam') throw err;
      if (!hosted) {
        source='steam';
        world=SceneGeometry.prepare(SceneMap.decode(await desktopMap(map),fzstd));
      } else if (!pack) throw err;
    }
  }
  if (!world) {
    if (!hosted || !pack) throw new Error('missing');
    try { ({source,world}=await hostedWorld(map,pack,base,retry,edge)); }
    catch { throw new Error('network'); }
  }
  if (file) {
    // Store only the compressed section, and only after a successful decode.
    // Storage denial must not prevent use for the current session.
    try { await cache('put', map, {manual:true,bytes}); source = 'cached'; } catch { /* private session */ }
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
      await cache('put', map, {manual:true,bytes});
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
  const key=detailKey(map,tier);
  const saved=!retry && await optionalCache('get',key);
  const cached=saved?.hash===pack.hash && await verified(saved.bytes,pack);
  if (saved && !cached) await optionalCache('delete',key);
  const bytes=cached?saved.bytes:await download(map,pack,base,retry,true,edge,tier);
  if(!cached && !await verified(bytes,pack))throw new Error('detail');
  detailStream=SceneDetail.open(bytes,map);
  const {info,albedo,shade}=detailStream;
  remaining=info.blocks;
  postMessage({type:'progress',cached});
  if(!cached) {
    // Finish the write before transferring the final block. On slower
    // devices the UI can otherwise terminate the worker during the write.
    await optionalCache('put',key,{hash:pack.hash,bytes});
  }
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
