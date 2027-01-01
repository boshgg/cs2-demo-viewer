// A match has one timeline. Only the current and neighboring rounds need
// expanded player objects. Online packets and local Blob slices share seeking.
(function(root, factory) {
  'use strict';
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.ReplayParts = api;
})(globalThis, () => {
  'use strict';
  const abort = () => new DOMException('已停止等待', 'AbortError');
  const check = signal => { if (signal?.aborted) throw abort(); };
  function failure(status, message) {
    return Object.assign(new Error(message), { status });
  }
  function startTime(data, params) {
    if (!params) return 0;
    const target = params.get('round');
    const round = target == null ? null : data.rounds?.find(r => r.number === Number(target));
    const utility = params.get('utility') && data.utilities?.find(u => u.id === params.get('utility') && (!round || round.number === u.round));
    const observed = utility && (utility.throwObserved ? utility.start : utility.detonate);
    const t = Number.isFinite(observed) ? observed : params.has('t') ? Number(params.get('t')) : NaN;
    if (round && (!Number.isFinite(t) || t < round.start || t > round.end)) return round.start;
    return Number.isFinite(t) ? Math.max(0, Math.min(t, data.duration)) : 0;
  }

  // Offsets are byte positions in the compact JSON produced by the WASM
  // encoder. Work directly on bytes so UTF-8 names don't shift offsets and
  // we never have to build a string the size of the entire match.
  // Search small overlapping windows so a frame split between reads is seen
  // exactly once. Other layouts keep the original whole-Blob reader.
  async function indexBlob(blob, signal, onRead, block = 2 * 1024 * 1024) {
    const parts = [], size = blob.size ?? blob.byteLength;
    const decoder = new TextDecoder(), singleByte = new TextDecoder('windows-1252');
    let from = -1, end = -1, count = 0;
    for (let base = 0; base < size && end < 0; base += block) {
      check(signal);
      const bytes = blob.subarray ? blob.subarray(base,base+block+128) :
        new Uint8Array(await blob.slice(base,base+block+128).arrayBuffer());
      // Most frame windows are ASCII. The single-byte fallback preserves
      // exact positions in windows containing player or team names in UTF-8.
      let text=decoder.decode(bytes);
      if (text.length !== bytes.length) text=singleByte.decode(bytes);
      if (from < 0) {
        const start=text.indexOf(',"frames":[');
        if (start<0 || start>=block) continue;
        from=base+start+11;
      }
      const stop=text.indexOf('],"events":', Math.max(0,from-base));
      if (stop>=0 && stop<block) end=base+stop;
      const pattern=/\{"t":([\d.eE+-]+),"round":(-?\d+),"ctScore":/g;
      pattern.lastIndex=Math.max(0,from-base);
      for (let match;(match=pattern.exec(text)) && match.index<block;) {
        const offset=base+match.index,round=Number(match[2]);
        if (end>=0 && offset>=end) break;
        if (!Number.isInteger(round) || (!count && from !== offset)) return null;
        const prev = parts[parts.length - 1];
        if (!prev || round !== prev.round) {
          const t=Number(match[1]);
          if (!Number.isFinite(t)) return null;
          if (prev) prev.to = offset - 1;
          parts.push({ from:offset, offset:count, start:prev ? t : 0, round, count:0 });
        }
        parts[parts.length - 1].count++;
        count++;
      }
      onRead?.(Math.min(1, (base + block) / size));
    }
    check(signal);
    if (!parts.length || end <= from) return null;
    parts[parts.length - 1].to = end;
    return { size, from, end, parts };
  }

  async function offlineSource(id, store, signal, report) {
    if (!store?.playback) throw failure(404, '本机没有此录像的回放缓存');
    const { blob, ranges:cached, save } = await store.playback(id);
    if (!blob) throw failure(404, '本机没有此录像的回放缓存');
    check(signal);
    const ranges = cached?.size === blob.size ? cached : await indexBlob(blob, signal,
      n => report('正在定位本机录像的回合…', 0.05 + n * 0.56));
    if (ranges) {
      try {
        const demo = await new Response(new Blob([blob.slice(0, ranges.from), blob.slice(ranges.end)])).json();
        if (demo.id !== id || !Array.isArray(demo.frames) || demo.frames.length) throw Error();
        const parts = ranges.parts.map((p,i) => {
          const round = demo.rounds?.find(r => r.number === p.round);
          return { ...p, start:i && round && round.start > ranges.parts[i-1].start && round.start <= p.start ? round.start : p.start };
        });
        if (cached !== ranges) void save?.(ranges).catch(() => {});
        return { local:true, demo, parts, async read(i) {
          const p = parts[i];
          return new Blob(['[',blob.slice(p.from,p.to),']']);
        }};
      } catch (err) { check(signal); }
    }
    report('正在读取本机回放…', 0.7);
    return { demo:await new Response(blob).json() };
  }

  async function fetchPacket(fetcher, url, signal, priority, progress, headers) {
    const res = await fetcher(url, { signal, priority, cache:'no-store' });
    if (!res.ok) throw failure(res.status, res.status === 409 ? '录像已更新，请重新打开' : '暂时无法分段读取回放');
    headers?.(res.headers);
    const size = Number(res.headers?.get('X-Replay-Bytes'));
    if (!progress || !res.body?.getReader || !(size > 0)) return res.blob();
    const reader = res.body.getReader(), chunks = [];
    let total = 0, previous = 0;
    try {
      while (true) {
        const {value,done} = await reader.read();
        if (done) break;
        check(signal);
        chunks.push(value);
        total += value.byteLength;
        const n = Math.min(1,total / size);
        if (n === 1 || n - previous >= .04) {progress(n); previous = n;}
      }
      if (total !== size) throw failure(502,'回放数据不完整，请重试');
      return new Blob(chunks);
    } finally { reader.releaseLock(); }
  }

  async function onlineSource(id, fetcher, signal, report) {
    const url = '/api/demos/' + encodeURIComponent(id), path = url + '/playback';
    let packet,hashes;
    try {
      packet = await fetchPacket(fetcher, path, signal, 'high', n => report('正在读取回合目录…', .05 + n * .22), headers=>{
        if(globalThis.ReplayEdge)hashes=headers?.get('X-Viewer-Round-Hashes')?.split(',');
      });
    } catch (err) {
      check(signal);
      if (![404, 405, 503].includes(err.status)) throw err;
      // Older servers and read-only installations retain the original API.
      report('正在载入完整回放…', .35);
      const res = await fetcher(url, {signal, priority:'high', cache:'no-store'});
      if (!res.ok) throw failure(res.status,'无法读取回放，请重新打开录像库。');
      return { demo:await res.json() };
    }
    const index = await new Response(packet).json();
    if (index.demo?.id !== id || !index.parts?.length || typeof index.revision !== 'string') throw failure(502,'回放数据不完整，请重试');
    return { ...index, async read(part, cancel, priority, progress) {
      if (hashes?.length===index.parts.length && hashes[part] && globalThis.ViewerEdge) {
        const result=await globalThis.ViewerEdge.round(globalThis.ReplayEdge,id,index.revision,part,hashes[part],{signal:cancel,priority});
        check(cancel);
        if(result){progress?.(1);return result;}
      }
      return fetchPacket(fetcher, path + '?part=' + part + '&rev=' + encodeURIComponent(index.revision), cancel, priority, progress);
    }};
  }

  function expand(part, range) {
    if (!part.frames?.length || part.frames.length !== range.count) throw failure(502,'回放数据不完整，请重试');
    let t = -Infinity;
    for (const f of part.frames) {
      if (!Number.isFinite(f.t) || f.t < t) throw failure(502,'回放数据不完整，请重试');
      t = f.t;
      if (!f.poses) continue;
      f.players = f.poses.map(([slot,x,y,z,yaw,pitch,eyeHeight,flash]) => {
        const state = part.states[slot];
        if (!state) throw failure(502,'回放数据不完整，请重试');
        return { ...state,x,y,z,yaw,pitch,eyeHeight,flash };
      });
      f.poses = null;
    }
    return part;
  }

  function timeline(source, signal, report) {
    const {demo,parts,local} = source;
    const packed = new Map(), decoded = new Map(), jobs = new Map();
    const total = parts.reduce((s,p) => s + p.count,0);
    // Prefetch one round at a time. Keep packets only in this tab, never
    // in a shared browser cache. Only the adjacent round is decoded ahead.
    const budget = 64 * 1024 * 1024;
    let current = -1, target = -1, serial = 0, bytes = 0, running = false, stopped = false, mapLoading = false;
    const indexAt = t => {
      for (let i = parts.length - 1; i > 0; --i) if (t >= parts[i].start) return i;
      return 0;
    };
    function cancelExcept(i) {
      for (const [key,job] of jobs) if (key !== i) {
        jobs.delete(key);
        job.controller.abort();
      }
    }
    function request(i, low, progress) {
      if (packed.has(i)) return Promise.resolve(packed.get(i));
      if (jobs.has(i)) return jobs.get(i).promise;
      const controller = new AbortController();
      const promise = source.read(i, controller.signal, low ? 'low' : 'high',progress).then(blob => {
        check(controller.signal);
        if (stopped) throw abort();
        if (!local && bytes + blob.size <= budget) {packed.set(i,blob);bytes += blob.size;}
        return blob;
      }).finally(() => {
        if (jobs.get(i)?.controller === controller) jobs.delete(i);
      });
      jobs.set(i,{controller,promise});
      return promise;
    }
    async function decode(i, blob) {
      const data = await new Response(blob).json();
      if (stopped) throw abort();
      const part = expand(local ? {frames:data} : data, parts[i]);
      decoded.set(i, part);
      while (decoded.size > 3) {
        const old = [...decoded.keys()].find(k => k !== current && k !== target && k !== i);
        if (old == null) break;
        decoded.delete(old);
      }
      return part;
    }
    function apply(i, part) {
      current = i;
      demo.frames = part.frames;
      if (!local) {
        demo.shots = part.shots || [];
        demo.damage = part.damage || [];
        for (const p of part.paths || []) {
          const u = demo.utilities[p.index];
          u.path = p.path;
          u.fireFrames = p.fireFrames;
        }
      }
    }
    async function prepare() {
      if (!started || running || stopped || current < 0 || target !== current) return;
      running = true;
      const here = current;
      try {
        for (let k = 1; k < parts.length; k++) {
          if (!started || stopped || current !== here || target !== here) break;
          const i = (here+k)%parts.length;
          if (decoded.has(i)) continue;
          if (k > 1 && (local || mapLoading || bytes >= budget || globalThis.navigator?.connection?.saveData)) break;
          const blob = await request(i,true);
          if (k === 1 && current === here && target === here && !decoded.has(i)) await decode(i,blob);
        }
      } catch { /* Retry an unavailable round only when requested. */ }
      finally {
        running = false;
        if (current !== here && target === current) void prepare();
      }
    }
    let started = false;
    function activate(t) {
      const i = indexAt(t);
      if (i === current && target === current) return null;
      const nonce = ++serial;
      if (i !== target) cancelExcept(i);
      target = i;
      if (decoded.has(i)) {
        apply(i,decoded.get(i));
        if (started) void prepare();
        return null;
      }
      const initial = current < 0;
      if (initial) report(local ? '正在读取本机回合…' : '正在下载所选回合…', local ? .68 : .28);
      return request(i,false,initial ? n => report('正在下载所选回合…', .28 + .6*n) : null)
        .then(blob => {
          if (nonce !== serial) throw abort();
          if (initial) report('正在准备回放画面…',.9);
          return decode(i,blob);
        }).then(part => {
          if (stopped || nonce !== serial) throw abort();
          apply(i,part);
          if (started) void prepare();
        }).catch(err => {
          if (nonce === serial && !stopped) {
            target = current;
            if (packed.has(i)) {bytes -= packed.get(i).size;packed.delete(i);}
          }
          throw err;
        });
    }
    function stop() {
      stopped = true;
      serial++;
      cancelExcept(-1);
      packed.clear();decoded.clear();
      signal?.removeEventListener('abort',stop);
    }
    signal?.addEventListener('abort',stop,{once:true});
    return { total, get offset(){return parts[current]?.offset || 0;}, activate, stop,
      // Keep the next round ready but leave the rest of the connection to
      // the requested 3D map. A direct seek always bypasses this restriction.
      setMapLoading(value) {
        if (local || mapLoading===value) return;
        mapLoading=value;
        // The base map and the display model can hand off in the same turn.
        if (!value && started) void Promise.resolve().then(prepare);
      },
      pause(){started=false;serial++;target=current;cancelExcept(-1);},
      start(){ started = true;void prepare(); } };
  }

  async function open(id, options = {}) {
    const {signal,position,onProgress,onHeader} = options;
    const report = (message,progress) => onProgress?.({message,progress,stage:'playback'});
    const local = id.startsWith('local-');
    check(signal);
    report(local ? '正在读取本机回放…' : '正在读取回合目录…',.05);
    const source = local ? await offlineSource(id, options.offline, signal, report)
      : await onlineSource(id,options.fetch || fetch,signal,report);
    check(signal);
    const {demo,parts} = source;
    if (demo?.id !== id) throw failure(502,'回放数据不完整，请重试');
    onHeader?.(demo);
    if (!parts) return demo;
    const stream = timeline(source,signal,report);
    try {
      stream.initialTime = startTime(demo,position);
      await stream.activate(stream.initialTime);
      check(signal);
      // Cancelling a later selection must leave the previous replay usable.
      signal?.removeEventListener('abort',stream.stop);
      Object.defineProperty(demo,'stream',{value:stream});
      return demo;
    } catch (err) {stream.stop();throw err;}
  }
  return { open, startTime, indexBlob };
});
