// Cache only the viewer's application assets. Private online responses and model requests bypass this worker.
const scope = self.registration.scope;
const namespace = 'cs2-viewer-shell-' + new URL(scope).pathname + '-';
const current = namespace + viewerRelease + (typeof viewerNavigation === 'string' ? '-' + viewerNavigation : '');
self.addEventListener('install', event => event.waitUntil((async () => {
  const res = await fetch(new URL('offline-assets.json',scope),{cache:'no-store'});
  if (!res.ok) throw new Error('Offline asset list unavailable');
  const cache = await caches.open(current);
  const paths = await res.json();
  await cache.addAll(paths.map(path=>new Request(new URL(path,scope),{cache:'reload'})));
  await self.skipWaiting();
})()));
self.addEventListener('activate', event => event.waitUntil((async () => {
  for (const name of await caches.keys()) if (name.startsWith(namespace) && name!==current) await caches.delete(name);
  await self.clients.claim();
})()));
self.addEventListener('fetch', event => {
  if (event.request.method!=='GET' || !event.request.url.startsWith(scope)) return;
  const path = new URL(event.request.url).pathname.slice(new URL(scope).pathname.length);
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
        const live = await fetch(event.request, {cache:'no-cache'});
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
