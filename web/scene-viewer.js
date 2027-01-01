/* Lucian UX/UI Prompt #047 · MIT License (c) 2026 Seokwoooo · https://lucianlabs.dev/uxui-prompt/#047 */
(function (root) {
  'use strict';
  const $ = id => document.getElementById(id);
  const workerURL = new URL(root.ReplaySceneWorker || './scene-worker.js', document.currentScript.src);
  const {cap,move,axes} = root.ScenePose;
  const visibility = () => new URL(location.href).searchParams.get('view') === '3d';

  function create({state, drawing, radar, selectPlayer, updateUI, reload}) {
    const scene=$('scene'), canvas=$('scene-world'), overlay=$('scene-overlay');
    const switches=[$('view-2d'),$('view-3d')], group=switches[0].parentElement;
    const actions=Array.from($('scene-tools').querySelectorAll('[data-camera]'));
    const hud=root.SceneHud.create(state);
    const pointers=new Map(), keys=new Set();
    const camera={mode:'pov',yaw:0,pitch:14,distance:112,free:null};
    let enabled=visibility(), xray=true, managing=false, dirty=true, activeMap='', source='', status='idle', reparse;
    let worker, background, timer, importTimer, notification, sampleAt, mesh, renderer, percent=0, automatic=false;
    let sampleGround=new WeakMap();
    let width=0,height=0,scale=1,lastTime=-1,lastSelection=null,previous=0;
    const ready=()=>status==='ready' && mesh && renderer;
    const selectedMap=()=>String(state.data?.map||'').toLowerCase();
    const desktop=()=>root.ReplayHosted !== true;
    const packInfo=()=>desktop()?undefined:root.ReplayScenePacks?.[activeMap];
    const busy=()=>status==='reading'||status==='downloading'||status==='decoding';
    const quality=root.SceneQuality?.create({workerURL,onLoading:prioritizeMap,refresh(){dirty=true;draw();}});
    const players=root.SceneActors?.stream(workerURL,()=>{dirty=true;draw();});
    function prioritizeMap() {
      state.data?.stream?.setMapLoading?.(!!(enabled && (busy() || quality?.loading)));
    }
    function detail(force=false) {
      if (enabled && ready() && state.data && selectedMap()===activeMap)
        quality?.prepare(activeMap,source,renderer,force);
    }

    function notify(value) {
      clearTimeout(notification);
      const el=$('scene-notice');
      el.textContent=value;
      el.hidden=!value;
      if (value) notification=setTimeout(()=>{el.hidden=true;},4200);
    }
    function message() {
      switch (status) {
        case 'idle':case 'reading':return '正在查找三维地图…';
        case 'downloading':return '正在加载在线地图 · '+percent+'%';
        case 'network':return '在线地图加载失败，请重试或先用 2D 观看。';
        case 'decoding':return '正在准备地图，完成后可随时跳转回合。';
        case 'missing':return desktop()?'未找到本机地图，请选择对应的 VPK 文件。':'暂无这张在线地图，可返回 2D 或选择本机的 VPK 文件。';
        case 'mismatch':return '所选文件与当前比赛地图不匹配。';
        case 'storage':return '无法操作浏览器缓存，请检查本机存储权限。';
        case 'webgl':case 'gpu':return '无法启用 WebGL 2，请开启硬件加速或使用 2D 回放。';
        case 'lost':return '图形设备暂时不可用，恢复后将自动重建画面。';
        case 'timeout':return packInfo()?'在线地图加载失败，请重试或先用 2D 观看。':'读取超时，请重新选择地图或返回 2D。';
        case 'ready':
          if (source==='server') return '地图来源 · 服务器';
          if (source==='server-cache') return '地图来源 · 已缓存的在线地图';
          if (source==='legacy-cache') return '旧版缓存仅用于碰撞检测，画面使用所选精度。';
          return source==='steam'?'地图来源 · 本机 Steam':source==='cached'?'地图来源 · 此浏览器的缓存':'本次可用，浏览器未保存地图缓存。';
        default:return '无法解析地图。请使用匹配的原始 CS2 单文件 VPK。';
      }
    }
    function sync() {
      prioritizeMap();
      document.body.classList.toggle('scene-mode',enabled);
      switches.forEach((button,i)=>{
        const chosen=Number(enabled)===i;
        button.setAttribute('aria-checked',String(chosen));
        button.tabIndex=chosen?0:-1;
      });
      group.classList.toggle('go-r',enabled);
      group.classList.toggle('go-l',!enabled);
      switches[1].dataset.ready=String(!!ready());
      scene.hidden=!enabled || !state.data;
      scene.dataset.camera=camera.mode;
      const showing=!!ready() && !managing;
      $('scene-setup').hidden=showing;
      $('scene-no-camera').hidden=!showing || canvas.style.visibility!=='hidden';
      $('scene-tools').hidden=!showing;
      $('scene-pov').hidden=!showing || camera.mode==='free';
      $('scene-flight').hidden=!showing || camera.mode!=='free';
      canvas.tabIndex=showing?0:-1;
      $('scene-close').hidden=!ready();
      const online=source==='server'||source==='server-cache';
      $('scene-retry').hidden=!packInfo() || !['network','timeout','format'].includes(status);
      $('scene-browse').hidden=busy() || ['webgl','lost','gpu'].includes(status);
      $('scene-browse').textContent=online && ready()?'选用其他地图版本':'选择地图文件';
      $('scene-browse').classList.toggle('scene-primary',!ready() && $('scene-retry').hidden);
      $('scene-guide').hidden=$('scene-browse').hidden || online || source==='legacy-cache' || !$('scene-retry').hidden ||
        (source==='steam' && !!root.ReplaySceneDetail?.[activeMap]);
      $('scene-online').hidden=!(online && ready());
      const hasDetails=!!root.ReplaySceneDetail?.[activeMap];
      const canRefresh=online || (hasDetails && (source==='steam' || source==='legacy-cache'));
      $('scene-forget').hidden=!ready() || (!canRefresh && source!=='cached');
      $('scene-forget').textContent=canRefresh?'清除缓存并重载模型':
        packInfo()?'清除本机版本并使用在线地图':'清除此地图缓存';
      $('scene-usage').hidden=!ready();
      $('scene-coverage').hidden=!ready();
      $('scene-map').textContent=state.map?.displayName || activeMap;
      $('scene-message').textContent=message();
      $('scene-filename').textContent=activeMap+'.vpk';
      $('scene-manage').setAttribute('aria-expanded',String(managing));
      $('scene-xray').setAttribute('aria-pressed',String(xray));
      for (const button of actions) button.setAttribute('aria-pressed',String(camera.mode===button.dataset.camera));
      const note=$('scene-caveat'), data=state.data;
      const legacy=!!data && !data.synthetic && !data.viewVersion;
      const offline=String(data?.id).startsWith('local-');
      const canParse=!offline && (desktop() || !document.documentElement.classList.contains('viewer-readonly-library'));
      $('scene-legacy').hidden=!legacy;
      $('scene-legacy').textContent=offline ? '重新选择原始离线 Demo 即可补充俯仰角。' :
        canParse ? '可重新解析本场补充俯仰角，完成后回到当前进度。' : '此录像缺少俯仰角，目前仅还原水平朝向。';
      $('scene-reparse').hidden=!legacy || !canParse;
      $('scene-reparse').disabled=!!reparse;
      note.textContent=state.data?.synthetic ? '合成示例 · 路线仅供演示' :
        legacy ? '缺少俯仰角 · 见地图选项' : '';
      note.hidden=!showing || !note.textContent;
      dirty=true;
    }
    function resize() {
      const stage=$('map-stage');
      // On a portrait phone the transport is sticky. Reserve its actual
      // footprint, including any wrapped touch controls and language changes.
      if (enabled && state.data && root.innerWidth<=700) {
        const pinned=['.app-topbar','.replay-toolbar','.playback-panel']
          .reduce((sum,sel)=>sum+(document.querySelector(sel)?.offsetHeight||0),0);
        const available=Math.max(300,Math.min(root.innerHeight*.66,root.innerHeight-pinned));
        document.body.style.setProperty('--scene-mobile-height',Math.floor(available)+'px');
      }
      width=Math.max(1,stage.clientWidth);
      height=Math.max(1,stage.clientHeight);
      scale=Math.min(root.devicePixelRatio||1,1.75,Math.sqrt(2400000/(width*height)));
      if (!renderer) return;
      for (const c of [canvas,overlay]) {
        const w=Math.max(1,Math.round(width*scale)),h=Math.max(1,Math.round(height*scale));
        if (c.width!==w) c.width=w;
        if (c.height!==h) c.height=h;
      }
      dirty=true;
    }
    function groundOffset(p) {
      const drop=root.SceneGeometry.obstruction(mesh,[p.x,p.y,48],[0,0,-1],800);
      return drop<800 ? 48-drop : 0;
    }
    function samplePoint(p) {
      if (!sampleGround.has(p)) sampleGround.set(p,{...p,z:p.z+groundOffset(p)});
      return sampleGround.get(p);
    }
    function sample() {
      const s=sampleAt(state.frameIndex,state.t,state.selectedId);
      // The bundled 2D sample has no floor elevations. Ground it only for
      // the synthetic preview. Never alter the recorded coordinates of a demo.
      if (state.data.synthetic && mesh) {
        for (const p of s.actors) p.z+=groundOffset(p);
        s.props=s.props.map(p=>({...p,z:p.z+groundOffset(p)}));
        for (const e of s.effects) {
          e.origin=samplePoint(e.origin);
          if (e.cells) e.cells=e.cells.map(samplePoint);
        }
      }
      return s;
    }
    function getCamera(s) {
      return root.ScenePose.cameraFor(s,camera,width/height,
        (eye,dir,d)=>root.SceneGeometry.obstruction(mesh,eye,dir,d));
    }
    function draw(warm=false) {
      if ((!enabled || managing || state.loading) && !warm) return;
      if (!ready() || !sampleAt || !state.data || activeMap!==selectedMap()) return;
      const now=performance.now();
      if (keys.size && camera.mode==='free') fly(Math.min(.05,(now-previous)/1000));
      previous=now;
      if (!dirty && lastTime===state.t && lastSelection===state.selectedId) return;
      dirty=false; lastTime=state.t;lastSelection=state.selectedId;
      const s=sample();
      const cam=getCamera(s);
      $('scene-no-camera').hidden=managing || !!cam;
      if (!cam) {
        canvas.style.visibility=overlay.style.visibility='hidden';
        $('scene-pov').hidden=true;
        return;
      }
      if (canvas.style.visibility==='hidden') canvas.style.visibility=overlay.style.visibility='';
      if(enabled)players?.request(renderer,s);
      renderer.render(s,cam,camera.mode,xray);
      hud.draw(s,cam,camera.mode,xray,width,height,scale);
    }
    function initialize(force=false) {
      try {
        if (!renderer) renderer=root.SceneRenderer.create(canvas);
        resize();
        quality?.reset();
        renderer.upload(mesh,activeMap);
        status='ready';
        sync();
        draw(true);
        detail(force);
      } catch (e) {
        if (e.message?.startsWith('shader ')) console.warn(e.message);
        players?.reset();
        renderer?.dispose();
        mesh=renderer=null;
        status=e.message==='webgl'?'webgl':'gpu';
        sync();
      }
    }
    function stopWorker() {
      clearTimeout(timer);
      worker?.terminate();worker=null;automatic=false;
    }
    function load(file,remove=false,retry=false) {
      stopWorker();
      if (!root.SceneMap.canonical(activeMap)) {status='mismatch';sync();return;}
      const oldSource=source;
      function failure(code) {
        stopWorker();
        if (mesh && renderer) {
          source=oldSource; status='ready'; managing=true;
          detail();
          notify(code==='mismatch'?'所选文件与当前比赛地图不匹配。':'读取失败，已保留原地图。');
        } else status=code;
        sync();
      }
      status='reading';managing=false;source='';sync();
      try {
        const task=worker=new Worker(workerURL);
        automatic=!desktop() && !file && !remove;
        function timeout() {
          clearTimeout(timer);
          timer=setTimeout(()=>failure('timeout'),60000);
        }
        timeout();
        task.onmessage=({data})=>{
          if (worker!==task) return;
          if (data.type==='error') {failure(data.code);return;}
          source=data.source;
          timeout();
          if (data.type==='download') {
            percent=Math.min(99,Math.floor(100*data.received/data.total));
            if (status!=='downloading') { status='downloading';sync(); }
            else $('scene-message').textContent=message();
            return;
          }
          if (data.type==='progress') {status='decoding';sync();return;}
          if (data.type!=='ready') return;
          stopWorker();
          mesh=data.world;
          sampleGround=new WeakMap();
          initialize(!!remove);
        };
        task.onerror=()=>{if (worker===task) failure('format');};
        task.postMessage({map:activeMap,hosted:!desktop(),file,remove,retry,detailAvailable:!!root.ReplaySceneDetail?.[activeMap],
          pack:packInfo(),base:root.ReplayServiceBase,edge:root.ReplayEdge?.origin});
      } catch { failure('format'); }
    }
    // On a direct 3D link, fetch the first map alongside the first round.
    // Keep an existing match intact until a replacement has actually loaded.
    function prime(name,signal) {
      const map=String(name).toLowerCase();
      if (!enabled || state.data || desktop() || !root.ReplayScenePacks?.[map] ||
          !root.SceneMap.canonical(map) || signal?.aborted) return;
      if (map===activeMap && (ready() || busy())) return;
      activeMap=map;
      quality?.reset();
      renderer?.clear();mesh=null;
      load();
      const task=worker;
      signal?.addEventListener('abort',()=>{
        if (!state.data && task && task===worker) {stopWorker();status='idle';source='';sync();}
      },{once:true});
    }
    function prepare() {
      const map=selectedMap();
      reparse=null;
      sampleAt=root.ScenePose.timeline(state.data);
      resetInput();
      camera.free=null;
      if (camera.mode==='free') camera.mode='pov';
      camera.yaw=0;camera.pitch=14;
      managing=false;
      if (map===activeMap && (ready() || busy())) {sync();detail();return;}
      stopWorker();
      activeMap=map;
      quality?.reset();
      renderer?.clear();mesh=null;
      // A 2D-only session must not download any 3D geometry.
      if (!desktop() && !enabled) {status='idle';source='';sync();return;}
      load();
    }
    function preload(files) {
      clearTimeout(importTimer);
      background?.terminate();
      if (!files.length) return;
      const task=background=new Worker(workerURL);
      function finish(saved) {
        clearTimeout(importTimer);
        task.terminate();
        if (background===task) background=null;
        notify('已缓存地图 '+saved+' / '+files.length);
      }
      let saved=0;
      function timeout() {
        clearTimeout(importTimer);
        importTimer=setTimeout(()=>finish(saved),60000);
      }
      timeout();
      task.onerror=()=>finish(saved);
      task.onmessage=({data})=>{
        if (task!==background) return;
        if (data.type==='saved') {
          saved=data.saved;
          if (data.map===activeMap && status==='missing') load();
          timeout();
        } else finish(data.saved||saved);
      };
      task.postMessage({files});
    }
    function importMaps(list) {
      const files=Array.from(list);
      if (!files.length) return;
      setView(true);
      const chosen=files.find(f=>f.name.toLowerCase()===activeMap+'.vpk');
      if (!chosen || !state.data) {
        notify('所选文件与当前比赛地图不匹配。');
        return;
      }
      if (files.length>32) {notify('每次最多选择 32 张地图。');return;}
      load(chosen);
      preload(files.filter(f=>f!==chosen && f.name.toLowerCase()!==chosen.name.toLowerCase()));
    }

    function setView(on) {
      if (on) {
        drawing?.close();
        radar.cancelPointer();
        $('review-close')?.click();
        $('settings-close')?.click();
      }
      enabled=on;managing=false;
      if (!on) players?.pause();
      if (on && state.data && activeMap && status==='idle') load();
      if (!on && automatic) {stopWorker();status='idle';source='';}
      resetInput();sync();resize();
      const url=new URL(location.href);
      if (on) url.searchParams.set('view','3d'); else url.searchParams.delete('view');
      history.replaceState(null,'',url);
      if (!on) radar.resize();
      else {draw();detail();}
      updateUI(true);
    }
    function setCamera(mode) {
      resetInput();
      if (mode==='free') {
        const initial=getCamera(sample());
        if (!initial) return;
        // Start behind the current player and stop at the nearest surface.
        const back=initial.f.map(x=>-x);
        const length=root.SceneGeometry.obstruction(mesh,initial.eye,back,75);
        camera.free={eye:move(initial.eye,back,Math.max(0,length-5)),yaw:initial.yaw,pitch:initial.pitch};
      } else {
        camera.free=null;
        camera.yaw=0;camera.pitch=14;
      }
      camera.mode=mode;
      sync();draw();
    }
    function focusPlayer() {
      if (!enabled) return;
      if (camera.mode==='free') setCamera('pov');
      camera.yaw=0;dirty=true;
    }
    function cycle(delta) {
      const s=sample(), list=s.actors.filter(p=>p.alive);
      if (!list.length) return;
      const i=list.indexOf(s.focus);
      selectPlayer(list[i<0 ? (delta>0 ? 0 : list.length-1) : (i+delta+list.length)%list.length].id);
      draw();
    }
    switches.forEach((b,i)=>b.addEventListener('click',()=>setView(i===1)));
    group.addEventListener('keydown',e=>{
      if (!['ArrowLeft','ArrowRight','Home','End'].includes(e.key)) return;
      e.preventDefault();
      setView(e.key==='End' || (e.key!=='Home' && !enabled));
      switches[Number(enabled)].focus();
    });
    for (const id of ['tactic-toggle','empty-board','board-open']) {
      $(id)?.addEventListener('click',()=>{if (enabled) setView(false);},true);
    }
    for (const b of actions) b.addEventListener('click',()=>setCamera(b.dataset.camera));
    $('scene-manage').addEventListener('click',()=>{managing=true;resetInput();sync();});
    $('scene-close').addEventListener('click',()=>{managing=false;sync();draw();});
    $('scene-back').addEventListener('click',()=>setView(false));
    $('scene-xray').addEventListener('click',()=>{xray=!xray;sync();draw();});
    $('scene-prev').addEventListener('click',()=>cycle(-1));
    $('scene-next').addEventListener('click',()=>cycle(1));
    $('scene-browse').addEventListener('click',()=>$('scene-files').click());
    $('scene-retry').addEventListener('click',()=>load(null,false,true));
    $('scene-files').addEventListener('change',e=>{importMaps(e.target.files);e.target.value='';});
    $('scene-forget').addEventListener('click',()=>{
      if (!ready()) return;
      // Keep the current GPU scene until the replacement actually arrives.
      const clearLocal=source==='cached' || (source==='legacy-cache' && packInfo());
      load(null,clearLocal?true:'models',true);
    });
    // Reuse the existing staged single-demo reparse. No library-wide migration
    // on launch, and the old recording remains usable until the new one commits.
    $('scene-reparse').addEventListener('click',async ()=>{
      const data=state.data, id=data?.id;
      if (!id || data.synthetic || data.viewVersion || reparse) return;
      reparse=data;
      const button=$('scene-reparse');
      button.disabled=true;
      try {
        const res=await fetch('/api/library/reparse',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({ids:[id]})});
        const info=await res.json();
        if (!res.ok || ![...(info.queued||[]),...(info.active||[])].includes(id)) throw new Error('unavailable');
        for (let i=0;i<720 && data===state.data;i++) {
          button.textContent='正在重新解析…';
          await new Promise(resolve=>setTimeout(resolve,1250));
          if (data!==state.data || state.loading) return;
          const progress=await fetch('/api/demos/'+encodeURIComponent(id)+'/status',{cache:'no-store'});
          const result=(await progress.json()).reparse;
          if (!progress.ok || !result || result.status==='error') throw new Error('reparse');
          if (result.status!=='ready') continue;
          if (data!==state.data || state.loading) return;
          const url=new URL(location.href);
          url.searchParams.set('t',state.t.toFixed(3));
          url.searchParams.set('demo',id);
          url.searchParams.delete('round');
          url.searchParams.delete('utility');
          if (state.selectedId) url.searchParams.set('focusPlayer',state.selectedId);
          else url.searchParams.delete('focusPlayer');
          history.replaceState(null,'',url);
          await reload(id);
          return;
        }
        throw new Error('timeout');
      } catch {
        if (data===state.data) notify('未能刷新回放。请检查原始 Demo 或稍后重试。');
      } finally {
        if (reparse===data) reparse=null;
        if (!reparse) {button.disabled=false;button.textContent='重新解析本场';}
      }
    });
    canvas.addEventListener('webglcontextlost',e=>{
      e.preventDefault();resetInput();quality?.reset(true);players?.reset();renderer=null;status='lost';sync();
    });
    canvas.addEventListener('webglcontextrestored',()=>{if (mesh) initialize();else if (state.data) load();});
    function resetInput() {
      keys.clear();
      for (const id of pointers.keys()) if (canvas.hasPointerCapture(id)) canvas.releasePointerCapture(id);
      pointers.clear();
    }
    function fly(dt) {
      const free=camera.free;
      if (!free) return;
      const d=dt*340*(keys.has('ShiftLeft') || keys.has('ShiftRight') ? 2 : 1);
      const {f,r}=axes(free.yaw,free.pitch);
      const axis=(pos,neg)=>(Number(keys.has(pos))-Number(keys.has(neg)))*d;
      free.eye=move(move(free.eye,f,axis('KeyW','KeyS')),r,axis('KeyD','KeyA'));
      free.eye[2]+=axis('KeyE','KeyQ');
      dirty=true;
    }
    function zoom(factor) {
      if (camera.mode==='follow') camera.distance=cap(camera.distance/factor,30,425);
      if (camera.mode==='free' && camera.free) {
        const free=camera.free;
        free.eye=move(free.eye,axes(free.yaw,free.pitch).f,Math.log(factor)*280);
      }
      dirty=true;
    }
    function orbit(dx,dy) {
      const target=camera.free||camera;
      target.yaw-=dx*.28;
      target.pitch=cap(target.pitch+dy*.24,-84,84);
      dirty=true;
    }
    function span() {
      const [a,b]=pointers.values();
      return Math.hypot(a.x-b.x,a.y-b.y);
    }
    canvas.addEventListener('pointerdown',e=>{
      if (e.button!==0 || !ready() || managing) return;
      canvas.setPointerCapture(e.pointerId);
      pointers.set(e.pointerId,{x:e.clientX,y:e.clientY,drag:0});
      if (pointers.size>1) for (const p of pointers.values()) p.drag=20;
    });
    canvas.addEventListener('pointermove',e=>{
      const p=pointers.get(e.pointerId);
      if (!p) return;
      const last=pointers.size===2?span():0;
      const dx=e.clientX-p.x,dy=e.clientY-p.y;
      p.drag+=Math.hypot(dx,dy);p.x=e.clientX;p.y=e.clientY;
      if (camera.mode==='pov') return;
      if (pointers.size===1) orbit(dx,dy);
      else if (last>5 && span()>5) zoom(span()/last);
    });
    canvas.addEventListener('pointerup',e=>{
      const p=pointers.get(e.pointerId);
      pointers.delete(e.pointerId);
      if (p && p.drag<7) {
        const rect=canvas.getBoundingClientRect();
        const id=hud.pick(e.clientX-rect.left,e.clientY-rect.top);
        if (id) selectPlayer(id);
      }
    });
    for (const event of ['pointercancel','lostpointercapture']) canvas.addEventListener(event,e=>pointers.delete(e.pointerId));
    canvas.addEventListener('wheel',e=>{
      if (camera.mode==='pov' || !ready()) return;
      e.preventDefault();
      const d=e.deltaMode===1?16:1;
      if (root.ReplayTouch?.enabled && !e.ctrlKey && !e.metaKey) orbit(-e.deltaX*d,-e.deltaY*d);
      else zoom(Math.exp(cap(-e.deltaY*d*(e.ctrlKey ? .01 : .0015),-.5,.5)));
    },{passive:false});
    for (const button of $('scene-flight').querySelectorAll('[data-fly]')) {
      const code=button.dataset.fly;
      button.addEventListener('pointerdown',e=>{
        button.setPointerCapture(e.pointerId);
        keys.add(code);
        fly(.035);
      });
      for (const action of ['pointerup','pointercancel','lostpointercapture']) button.addEventListener(action,()=>keys.delete(code));
      button.addEventListener('click',e=>{
        if (e.detail===0) { keys.add(code);fly(.15);keys.delete(code); }
      });
    }
    root.addEventListener('keydown',e=>{
      if (!enabled || state.loading || !ready() || e.metaKey || e.ctrlKey || e.altKey || e.defaultPrevented ||
        $('replay-library').open || e.target.closest('input,select,textarea,[contenteditable="true"]')) return;
      if (managing && e.key==='Escape') { e.preventDefault();managing=false;sync();return; }
      if (managing || camera.mode!=='free') return;
      if (['KeyW','KeyA','KeyS','KeyD','KeyQ','KeyE','ShiftLeft','ShiftRight'].includes(e.code)) {
        e.preventDefault();keys.add(e.code);
      }
    });
    root.addEventListener('keyup',e=>keys.delete(e.code));
    root.addEventListener('blur',resetInput);
    document.addEventListener('visibilitychange',()=>{resetInput();dirty=true;});
    root.addEventListener('resize',resize);
    const dimensions=new ResizeObserver(resize);
    for (const sel of ['.app-topbar','.replay-toolbar','.playback-panel']) dimensions.observe(document.querySelector(sel));
    sync();
    return {get active(){return enabled;}, get blocked(){return enabled && (!ready() || managing);},
      prime,prepare,resize,draw,focusPlayer,importMaps};
  }
  root.ReplayScene={create};
})(window);
