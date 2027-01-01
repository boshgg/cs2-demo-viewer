// Only content whose digest was supplied by the viewer origin can come from
// the mirror. No headers, credentials, file handles or user URLs are forwarded.
(function(root) {
  'use strict';
  const digest=/^[0-9a-f]{64}$/;
  const validHost=/^https:\/\/(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
  const staticName=/^(?:offline-parser\.wasm|maps\/[a-z0-9_]+\.png|icons\/[a-z0-9_]+\.svg)$/;
  const sceneName=/^scene-(?:maps|detail|actors)\/[a-z0-9_]{1,56}$/;
  const roundPath=/^edge-v1\/round\/([0-9a-f]{24})\/\1(?:-[0-9]{1,20})?\/(?:[1-5]?[0-9])$/;
  let unavailableUntil=0;

  async function read(res,limit,heartbeat,progress) {
    if(res.status!==200 || !res.body?.getReader) throw Error('unavailable');
    const stream=res.body.getReader();
    // Allocate only a known-length asset in advance. Rounds have a strict
    // upper bound but variable sizes. Never trust an intermediary's length.
    const target=progress?new Uint8Array(limit):null;
    const chunks=[];
    let offset=0,last=0;
    try {
      for(;;) {
        const {done,value}=await stream.read();
        if(done)break;
        if(value.byteLength>limit-offset)throw Error('oversize');
        if(target)target.set(value,offset);
        else chunks.push(value);
        offset+=value.byteLength;
        heartbeat();
        if(progress && (offset-last>=limit/50 || offset===limit)){progress(offset);last=offset;}
      }
      if(!offset || (target && offset!==limit))throw Error('truncated');
      if(target)return target;
      const bytes=new Uint8Array(offset);
      let at=0;
      for(const chunk of chunks){bytes.set(chunk,at);at+=chunk.byteLength;}
      return bytes;
    } finally {stream.releaseLock();}
  }

  async function checked(origin,path,hash,limit,{signal,priority='auto',progress}={}) {
    if(!validHost.test(origin) || !digest.test(hash) || !Number.isSafeInteger(limit) ||
       limit<=0 || limit>80*1024*1024 || !root.crypto?.subtle ||
       root.navigator?.onLine===false || Date.now()<unavailableUntil || signal?.aborted)return null;
    const controller=new AbortController();
    const abort=()=>controller.abort();
    let timer;
    const arm=(ms)=>{clearTimeout(timer);timer=setTimeout(abort,ms);};
    signal?.addEventListener('abort',abort,{once:true});
    try {
      arm(2200);
      const res=await root.fetch(origin+'/viewer/'+path,{
        mode:'cors',credentials:'omit',referrerPolicy:'no-referrer',redirect:'error',
        cache:roundPath.test(path)?'no-store':'default',priority,signal:controller.signal
      });
      arm(4000);
      const bytes=await read(res,limit,()=>arm(4000),progress);
      clearTimeout(timer);
      const sum=await root.crypto.subtle.digest('SHA-256',bytes);
      if(Array.from(new Uint8Array(sum),n=>n.toString(16).padStart(2,'0')).join('')!==hash)throw Error('integrity');
      return bytes;
    }catch {
      abort();
      if(!signal?.aborted)unavailableUntil=Date.now()+60000;
      return null;
    }finally{
      clearTimeout(timer);
      signal?.removeEventListener('abort',abort);
    }
  }

  function scene(origin,name,pack,options) {
    if(!sceneName.test(name) || !pack)return null;
    return checked(origin,name+'/'+pack.hash,pack.hash,pack.size,options);
  }
  async function asset(config,name,priority='low') {
    const file=config?.files?.[name];
    if(!file || !staticName.test(name))return null;
    const bytes=await checked(config.origin,'edge-v1/static/'+file.hash+'/'+name,file.hash,file.size,{priority});
    if(!bytes || bytes.length!==file.size)return null;
    // Use an origin-local Response so the offline cache never adopts
    // foreign headers, a Set-Cookie, or a redirected response URL.
    const mime=name.endsWith('.wasm')?'application/wasm':name.endsWith('.png')?'image/png':'image/svg+xml';
    return new Response(bytes,{headers:{'Content-Type':mime,'Content-Length':String(bytes.length)}});
  }
  // First visit, before the offline worker has installed its local artwork.
  // Decode a verified local blob so canvas exports remain origin-clean.
  async function radar(path) {
    if(!root.ReplayEdge || root.navigator?.serviceWorker?.controller ||
        !/^\/viewer\/maps\/[a-z0-9_]+\.png$/.test(path))return null;
    let url;
    try {
      const response=await asset(root.ReplayEdge,path.slice('/viewer/'.length),'high');
      if(!response)return null;
      url=URL.createObjectURL(await response.blob());
      const image=new Image();
      image.src=url;
      await image.decode();
      return image;
    } catch {return null;}
    finally {if(url)URL.revokeObjectURL(url);}
  }
  async function round(config,id,revision,part,hash,opts) {
    const path='edge-v1/round/'+id+'/'+revision+'/'+part;
    if(!config || !roundPath.test(path) || !Number.isInteger(part) || !root.DecompressionStream)return null;
    if(!/^[a-zA-Z0-9+/]{43}=$/.test(hash))return null;
    const hex=Array.from(atob(hash),c=>c.charCodeAt(0).toString(16).padStart(2,'0')).join('');
    const bytes=await checked(config.origin,path,hex,8*1024*1024,opts);
    if(!bytes || opts.signal?.aborted)return null;
    try {
      const stream=new Response(bytes).body.pipeThrough(new DecompressionStream('gzip'));
      return await new Response(stream).blob();
    } catch {return null;}
  }
  root.ViewerEdge={scene,asset,radar,round};
})(globalThis);
