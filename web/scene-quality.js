// Independent of the playback clock. Keep the inexpensive base scene live
// until every checked block is resident. Never replace a user's own VPK.
(function(root) {
  'use strict';
  const preference='cs2-replay-map-quality';
  const tiers=['auto','full','hd','base'];
  const name=tier=>tier==='full'?'完整模型':tier==='hd'?'高清模型':'轻量模型';

  function choose(pref,packs,compact) {
    if (pref==='base') return 'base';
    const target=pref==='auto' ? (compact?'hd':'full') : pref;
    return packs?.[target]?target:packs?.hd?'hd':packs?.full?'full':'base';
  }

  async function toImage(bitmap) {
    if (!(bitmap instanceof Blob)) return bitmap;
    const url=URL.createObjectURL(bitmap);
    try {
      const img=new Image();
      img.src=url;
      await img.decode();
      return img;
    } finally { URL.revokeObjectURL(url); }
  }

  function create({workerURL,refresh,onLoading}) {
    const $=id=>document.getElementById(id);
    const container=$('scene-quality'), control=$('scene-tier'), line=$('scene-tier-state');
    const retry=$('scene-tier-retry'), badge=$('scene-tier-badge'), manage=$('scene-manage');
    let map,renderer,packs,worker,layer,timer,blocks,failed=false,compact=false;
    let active='base',pref='auto',progress=0,deviceLost=false;
    let received=0, retrying=false, stage='', loading=false;
    try {
      const setting=root.localStorage.getItem(preference);
      if (tiers.includes(setting)) pref=setting;
    } catch { /* Browsing without persistent storage is supported. */ }
    control.value=pref;
    const desired=()=>choose(pref,packs,compact);
    function notifyLoading(pending) {
      if (pending===loading) return;
      loading=pending;
      onLoading?.();
    }
    function reason(code) {
      switch(code){
        case 'network':return '下载中断，点重试继续';
        case 'timeout':return '连接超时，点重试继续';
        case 'integrity':return '文件校验失败，请重试';
        case 'detail':return '模型数据无法解析';
        case 'texture':return '纹理解码失败，可尝试其他精度';
        case 'gpu':return '显卡未能载入模型，可尝试其他精度';
        default:return '加载程序异常，请刷新页面';
      }
    }
    function show() {
      const pending=!!worker, next=desired();
      notifyLoading(pending);
      retry.hidden=!failed;
      badge.hidden=!pending && !failed && active!=='base';
      badge.textContent=failed?'加载失败 · 重试':pending?name(next)+' '+progress+'%':name(active);
      manage.classList.toggle('scene-pending',pending);
      manage.style.setProperty('--detail',progress+'%');
      const bytes=stage==='download' && (pending || failed)?(received/1e6).toFixed(1)+' / ':'';
      const size=next==='base'?'':' · '+bytes+(packs[next].size/1e6).toFixed(1)+' MB';
      if (failed) line.textContent=name(next)+size+' · '+reason(failed)+' · 正在使用'+name(active);
      else if (pending) {
        const state=retrying?'正在自动续传':stage==='download'?'正在下载':stage==='texture'?'正在准备纹理':'正在组装场景';
        const percent=stage==='download'?'':' '+progress+'%';
        line.textContent=name(next)+size+' · '+state+percent+' · 当前预览 · '+name(active);
      }
      else line.textContent='正在使用'+name(active)+size;
    }
    function stop(){
      clearTimeout(timer);
      worker?.terminate();
      worker=null;
      layer?.abort();
      layer=null;
    }
    function reset(lost=false) {
      if (lost && (worker || active!=='base')) deviceLost=true;
      stop();
      notifyLoading(false);
      container.hidden=badge.hidden=true;
      manage.classList.remove('scene-pending');
      map=renderer=packs=null;
      active='base';
      failed=false;
    }
    function failure(code='worker') {
      stop();
      failed=code;
      show();
    }
    function activate(retry=false,fresh=false) {
      const tier=desired();
      stop();
      failed=false;
      if (active===tier) {show();return;}
      if (tier==='base') {
        renderer.clearDetail();
        active='base';
        show();refresh();
        return;
      }
      if (retry) deviceLost=false;
      if (deviceLost) {failure('gpu');return;}
      blocks=progress=received=0;retrying=false;stage='download';
      try {
        const job=worker=new Worker(workerURL);
        function watch(){
          clearTimeout(timer);
          timer=setTimeout(()=>{if (worker===job) failure(stage==='download'?'timeout':stage);},90000);
        }
        watch();
        show();
        job.onerror=()=>{if (worker===job) failure();};
        job.onmessage=async({data})=>{
          const release=()=>data.bitmaps?.forEach(b=>b.close?.());
          if (job!==worker) {release();return;}
          watch();
          try {
            switch (data.type) {
              case 'download':
                received=data.received;
                retrying=!!data.retrying;
                progress=Math.min(79,Math.floor(80*data.received/data.total));
                break;
              case 'progress':
                progress=80;stage='texture';retrying=false;
                break;
              case 'surfaces': {
                stage='texture';
                const images=await Promise.all(data.bitmaps.map(toImage));
                if (job!==worker) {release();return;}
                stage='gpu';
                // Do not require two high-resolution scenes to fit in VRAM.
                if (active!=='base') {renderer.clearDetail();active='base';refresh();}
                layer=renderer.detail();
                layer.begin(data.info,...images);
                blocks=data.info.blocks;
                job.postMessage({next:true});
                break;
              }
              case 'block':
                layer.append(data);
                if (data.remaining) {
                  progress=80+Math.floor(20*(blocks-data.remaining)/blocks);
                  job.postMessage({next:true});
                } else {
                  layer.commit();
                  active=tier;
                  stop();
                  show();refresh();
                  return;
                }
                break;
              default: failure(data.code);return;
            }
            show();
          } catch {
            release();
            if (job===worker) failure(stage);
          }
        };
        job.postMessage({detail:true,map,tier,pack:packs[tier],base:root.ReplayServiceBase,retry,fresh,edge:root.ReplayEdge?.origin});
      } catch { failure(); }
    }
    function prepare(id,source,gpu,force=false) {
      if (!['server','server-cache','steam','legacy-cache'].includes(source) || !root.ReplaySceneDetail?.[id]) return;
      if (renderer===gpu && map===id) return;
      reset();
      renderer=gpu;
      map=id;
      packs=root.ReplaySceneDetail[id];
      if (force && pref==='base') {
        pref='auto';
        try { root.localStorage.setItem(preference,pref); } catch {}
      }
      compact=root.matchMedia?.('(pointer:coarse), (max-width: 920px)').matches ||
              root.navigator?.deviceMemory<=4 || root.navigator?.connection?.saveData;
      for(const option of control.options) {
        if (option.value==='hd' || option.value==='full') option.disabled=!packs[option.value];
      }
      if (!packs[pref] && pref!=='base') control.value='auto';
      else control.value=pref;
      container.hidden=false;
      activate(force,force);
    }
    control.addEventListener('change',()=>{
      if (!renderer || !tiers.includes(control.value)) return;
      pref=control.value;
      try { root.localStorage.setItem(preference,pref); } catch {}
      deviceLost=false;
      activate();
    });
    retry.addEventListener('click',()=>{if (renderer) activate(true);});
    return {prepare,reset,get loading(){return loading;}};
  }
  root.SceneQuality={create,choose,toImage};
})(globalThis);
