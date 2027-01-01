// Cache only the viewer's application assets. Private online responses and model requests bypass this worker.
const scope = self.registration.scope;
const namespace = 'cs2-viewer-shell-' + new URL(scope).pathname + '-';
const current = namespace + viewerRelease + (typeof viewerNavigation === 'string' ? '-' + viewerNavigation : '');
const versionedCode = /^(?:(?:scene-runtime|(?:en\/)?page-[a-z]+)\.[0-9a-f]{64}\.js|page-[a-z]+\.[0-9a-f]{64}\.css)$/;
const pagePath = /^(?:en\/)?(?:(?:index|analysis|statistics|insights)\.html)?$/;

// A connection can remain open for minutes without delivering headers.
// Only a normal page visit can use this timeout. Keep the network request
// if there is no installed HTML, and always honor an explicit hard reload.
async function revalidate(request,path,cacheKey) {
  const live=fetch(request,{cache:'no-cache'});
  if(request.mode!=='navigate' || !pagePath.test(path) || request.cache==='reload' || request.cache==='no-store')return live;
  let timer;
  try {
    const fallback=new Promise(resolve=>{
      timer=setTimeout(()=>resolve(caches.match(cacheKey,{cacheName:current}).catch(()=>null)),2500);
    });
    return (await Promise.race([live,fallback])) || live;
  } finally {clearTimeout(timer);}
}
// Offline parsers are large and rarely change for UI releases. Reuse bytes
// only from this viewer installation and only after checking the new digest.
async function reuseParser(cache, url) {
  if (typeof viewerParser !== 'string' || !viewerParser) return false;
  try {
    for (const name of (await caches.keys()).reverse()) {
      if (!name.startsWith(namespace) || name === current) continue;
      const prior = await caches.match(url, {cacheName:name});
      if (!prior?.ok) continue;
      const digest = await crypto.subtle.digest('SHA-256', await prior.clone().arrayBuffer());
      const hash = Array.from(new Uint8Array(digest), b=>b.toString(16).padStart(2,'0')).join('');
      if (hash !== viewerParser) continue;
      await cache.put(url, prior);
      return true;
    }
  } catch { /* Unreadable cache. Fall back to a normal download. */ }
  return false;
}
self.addEventListener('install', event => event.waitUntil((async () => {
  const res = await fetch(new URL('offline-assets.json',scope),{cache:'no-store',priority:'low'});
  if (!res.ok) throw new Error('Offline asset list unavailable');
  const cache = await caches.open(current);
  const paths = await res.json();
  // Do not flood a mobile connection with every map, language and the WASM
  // parser at once. An interrupted installation can resume this version only.
  const saved = new Set((await cache.keys()).map(request=>request.url));
  const request = path=>new Request(new URL(path,scope),{cache:versionedCode.test(path)?'default':'no-cache',priority:'low'});
  const assets = paths.filter(path=>path!=='offline-parser.wasm' && !saved.has(new URL(path,scope).href));
  const store = async batch=>{
    if(!self.ReplayEdge)return cache.addAll(batch.map(request));
    await Promise.all(batch.map(async path=>{
      const res=await self.ViewerEdge?.asset(self.ReplayEdge,path);
      if(res)await cache.put(new URL(path,scope).href,res);
      else await cache.addAll([request(path)]);
    }));
  };
  for (let i=0; i<assets.length; i+=4) await store(assets.slice(i,i+4));
  const parser = 'offline-parser.wasm', url = new URL(parser,scope).href;
  if (paths.includes(parser) && !saved.has(url) && !await reuseParser(cache,url)) {
    await store([parser]);
  }
  // No activation or removal of the old working cache until all batches succeed.
  await self.skipWaiting();
})()));
self.addEventListener('activate', event => event.waitUntil((async () => {
  for (const name of await caches.keys()) if (name.startsWith(namespace) && name!==current) await caches.delete(name);
  await self.clients.claim();
})()));
self.addEventListener('fetch', event => {
  if (event.request.method!=='GET' || !event.request.url.startsWith(scope)) return;
  const path = new URL(event.request.url).pathname.slice(new URL(scope).pathname.length);
  if(self.ReplayEdge && (path==='offline-parser.wasm' || path==='en/offline-parser.wasm')){
    const file='offline-parser.wasm';
    event.respondWith((async()=>{
      const saved=await caches.match(new URL(file,scope).href,{cacheName:current}).catch(()=>null);
      return saved || await self.ViewerEdge?.asset(self.ReplayEdge,file,'high') || fetch(event.request);
    })());
    return;
  }
  // The 3D worker owns the verified, on-demand map and equipment caches.
  if (path.startsWith('scene-maps/') || path.startsWith('scene-detail/') || path.startsWith('scene-actors/')) return;
  if (versionedCode.test(path)) {
    // A new decoder has a different URL. A cache miss during a deployment
    // must go to the requested hash, never to another installed version.
    event.respondWith(caches.match(event.request,{cacheName:current})
      .catch(()=>null).then(saved=>saved || fetch(event.request)));
    return;
  }
  if (path.startsWith('api/')) {
    // Map metadata can be reconstructed completely from the public, versioned map manifest.
    if (!/^api\/maps\/\w+$/.test(path)) return;
    event.respondWith(fetch(event.request).catch(async () => {
      const cache=await caches.open(current);
      const res=await cache.match(new URL('maps/manifest.json',scope));
      const config=res && (await res.json())[path.split('/').pop()];
      if(!config) return Response.json({error:'缺少此地图的雷达图'},{status:404});
      for(const key of ['radar','lowerRadar']) if(config[key]) config[key]=new URL(config[key].slice(1),scope).pathname;
      return Response.json(config);
    }));
    return;
  }
  // Only paths from the install manifest can be served from cache.
  event.respondWith((async () => {
    const url = new URL(event.request.url); url.search='';
    // Both interfaces share the same artwork, styles and WASM runtime.
    if (path.startsWith('en/') && (/\.(?:css|png|svg|webp|wasm|json)$/.test(path) || path.endsWith('/offline-go.js'))) {
      url.pathname = new URL(path.slice(3), scope).pathname;
      const cache = await caches.open(current);
      return await cache.match(url.href) || fetch(url);
    }
    // Revalidate application code while online even if installation of the
    // next offline bundle is still in progress. Keep the installed bundle for
    // disconnected sessions. Immutable radar artwork can stay cache-first.
    if (!path.startsWith('maps/') && !path.startsWith('icons/')) {
      try {
        const live = await revalidate(event.request,path,url.href);
        if (live.ok || live.status < 500) return live;
        return await caches.match(url.href, {cacheName:current}) || live;
      } catch (error) {
        const saved = await caches.match(url.href, {cacheName:current});
        if (saved) return saved;
        throw error;
      }
    }
    const cache=await caches.open(current);
    return await cache.match(url.href) || fetch(event.request);
  })());
});
