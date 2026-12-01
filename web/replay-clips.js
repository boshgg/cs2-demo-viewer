(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.ReplayClips = api;
})(typeof window === 'object' ? window : globalThis, function () {
  'use strict';
  const key = 'cs2-viewer-clips-v1';
  function valid(clip) {
    return clip && typeof clip.id === 'string' && clip.id.length > 0 && Number.isFinite(clip.start) && Number.isFinite(clip.end) && clip.start >= 0 && clip.end > clip.start;
  }
  function urlFor(base, clip, index) {
    const url = new URL('./',base);
    url.searchParams.set('demo',clip.id); url.searchParams.set('t',String(clip.start)); url.searchParams.set('clip',String(index));
    return url;
  }
  function open(clips, win = window) {
    const queue = clips.filter(valid);
    if (!queue.length) return false;
    // Store the list in the playback tab only, including when it references local DEMs.
    const child = win.open('about:blank','_blank');
    const tab = child || win;
    try {
      if (child) child.opener = null;
      tab.sessionStorage.setItem(key, JSON.stringify(queue));
      const url = urlFor(win.location.href,queue[0],0);
      if (child) child.location.replace(url.href); else win.location.assign(url.href);
      return true;
    } catch {
      child?.close();
      return false;
    }
  }
  function create(win,doc,player) {
    const box = doc.getElementById('replay-clips');
    const url = new URL(win.location.href);
    if (!box || !url.searchParams.has('clip')) return null;
    let clips;
    try { clips = JSON.parse(win.sessionStorage.getItem(key)); } catch { return null; }
    let index = Number(url.searchParams.get('clip'));
    if (!Array.isArray(clips) || !clips.every(valid) || !Number.isInteger(index) || !clips[index] || clips[index].id !== url.searchParams.get('demo')) return null;
    box.hidden = false;
    let active = false, closed = false;
    const prev=doc.getElementById('clip-prev'), next=doc.getElementById('clip-next'), label=doc.getElementById('clip-label');
    function heading(suffix='') {
      prev.disabled = index===0; next.disabled = index===clips.length-1;
      label.textContent = (index+1)+' / '+clips.length+' · '+(clips[index].label || '回放片段')+suffix;
    }
    function ready(id) {
      if (closed || clips[index].id !== id) return;
      active = true; heading(); player.start(clips[index].start);
    }
    function go(to) {
      if (closed || !clips[to]) return;
      active=false; player.stop(); index=to; heading();
      const clip=clips[index];
      win.history.replaceState(null,'',urlFor(win.location.href,clip,index));
      if (player.id() === clip.id) ready(clip.id); else player.load(clip.id);
    }
    function tick(time,duration) {
      if (!active || player.id() !== clips[index].id || time < Math.min(duration,clips[index].end)) return;
      active = false;
      if (index+1 < clips.length) go(index+1);
      else { player.stop(); heading(' · 播放完毕'); }
    }
    function close() {
      active=false; closed=true; box.hidden=true;
      try {win.sessionStorage.removeItem(key);} catch {}
      const url=new URL(win.location.href); url.searchParams.delete('clip'); win.history.replaceState(null,'',url);
    }
    prev.onclick=()=>go(index-1); next.onclick=()=>go(index+1); doc.getElementById('clip-exit').onclick=close;
    heading();
    return {ready,tick,close};
  }
  return {open,create};
});
