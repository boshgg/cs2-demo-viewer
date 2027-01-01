(() => {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const canvas = $('radar');
  const controls = ['play-button', 'previous-round', 'next-round', 'backward', 'forward', 'timeline', 'speed-select', 'round-select', 'round-timeline', 'skip-freeze'];
  const state = { data: null, map: null, images: {}, t: 0, speed: 1, playing: false, frameIndex: 0, generation: 0, activeJob: null, controller: null, loading: false, players: new Map(), slots: new Map(), bounds: null, lastUI: 0, lastRoster: '', lastFeed: '', lastRound: null, mapLoad: 0 };
  const clipPlayer = window.ReplayClips?.create(window, document, {
    id: () => !state.loading && (state.data?.synthetic ? 'sample' : state.data?.id),
    start: time => { seek(time); setPlaying(true); updateUI(true); },
    stop: () => setPlaying(false), load: id => { void restoreDemo(id); }
  });
  const nativePlayer = window.ReplayNative?.create(window, document,
    () => ({ data: state.data, round: currentRound(), loading: state.loading }),
    () => setPlaying(false));
  let dragDepth = 0;
  let lastTime = 0;
  let seekSerial = 0, preparedMap;
  const online = id => window.ReplayHosted && id && !String(id).startsWith('local-') && id !== 'sample';
  const playbackTitle = id => online(id) ? '正在载入在线回放' : '正在载入本地回放';
  state.selectedId = null;
  state.utilityId = null;
  const drawing = window.TacticBoard?.create({
    replay: state, readMap, currentRound, getRadar: () => radar, pause: () => setPlaying(false)
  });
  const radar = window.ReplayRadar.create({
    canvas, drawing, getState: () => drawing?.board || state, onSelect: selectPlayer, onUtilitySelect: selectUtility
  });
  const scene = window.ReplayScene?.create({state, drawing, radar, selectPlayer, updateUI, reload:restoreDemo});
  const search = window.MatchSearch?.mount({
    scope: () => ({ map: state.data?.map, demos: !state.loading && state.data ? [state.data] : [] }),
    jump(hit) {
      if (state.loading || !state.data) return;
      if (new URL(location.href).searchParams.has('clip')) clipPlayer?.close();
      setPlaying(false);
      seek(hit.t);
      if (hit.utilityId) selectUtility(hit.utilityId);
      else selectPlayer(hit.player);
    }
  });

  function selectPlayer(id) {
    state.selectedId = id ? String(id) : null;
    state.utilityId = null;
    if (id && scene?.active) scene.focusPlayer();
    else if (id) radar.revealPlayer(String(id));
    updateUI(true);
  }
  function selectUtility(id) {
    state.utilityId = id || null;
    // Round buttons also clear the active utility. Keep the chosen 3D POV.
    if (id || !scene?.active) state.selectedId = null;
    if (id && $('utility-filter')) $('utility-filter').value = 'all';
    if (id && (!drawing || drawing.tool === 'pan')) {
      const u = state.data.utilities.find(u => u.id === id);
      if (u && state.images.lower && Number.isFinite(state.map?.lowerMaxZ)) $('floor-select').value = u.z < state.map.lowerMaxZ ? 'lower' : 'upper';
      if (scene?.active && u?.ownerId) {
        state.selectedId = String(u.ownerId);
        scene.focusPlayer();
      } else radar.focusUtility(id);
    }
    updateUI(true);
  }
  function updateReview(frame, round) {
    window.ReplayReview?.render({ data: state.data, frame, round, time: state.t,
      selectedId: state.selectedId, utilityId: state.utilityId, slots: state.slots, players: state.players, threeD: scene?.active,
      onSeek: seek, onSelect: selectPlayer, onUtilitySelect: selectUtility });
    const slider = $('round-timeline');
    if (slider && round) {
      slider.max = String(Math.max(.01, round.end - round.start));
      slider.value = String(state.t - round.start);slider.disabled = state.loading;
      const pct = clamp((state.t - round.start) / Math.max(.01, round.end - round.start) * 100, 0, 100);
      slider.style.background = `linear-gradient(to right, var(--accent) ${pct}%, #35412f ${pct}%)`;
      slider.setAttribute('aria-valuetext', `本回合 ${fmt(state.t - round.start)} / ${fmt(round.end - round.start)}`);
    }
    if ($('skip-freeze')) $('skip-freeze').disabled = state.loading || !round?.freezeEnd || state.t >= round.freezeEnd;
  }

  function teamOf(team) {
    if (team === 3 || /^(ct|counter.?terrorists?|counter.?terrorist)$/i.test(String(team))) return 'ct';
    if (team === 2 || /^(t|terrorists?)$/i.test(String(team))) return 't';
    return 'other';
  }
  function fmt(seconds) {
    seconds = Math.max(0, Math.floor(Number(seconds) || 0));
    const h = Math.floor(seconds / 3600);
    return `${h ? `${h}:` : ''}${String(Math.floor(seconds / 60) % (h ? 60 : 100000)).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}`;
  }
  const clamp = (n, low, high) => Math.max(low, Math.min(high, n));
  const finite = (n) => Number.isFinite(n);
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const serverText = value => window.ReplayI18n?.exact(value) ?? value;
  function error(message) { $('error-text').textContent = message; $('error-box').hidden = false; }
  function clearError() { $('error-box').hidden = true; }
  function setLoading(loading, message = '', progress = 0) {
    state.loading = loading;
    if (loading) cancelScrubs();
    else state.data?.stream?.start();
    search?.refresh();
    drawing?.updateAvailability();
    $('loading-state').hidden = !loading;
    $('empty-state').hidden = loading || !!state.data;
    $('loading-message').textContent = message;
    const percent = Math.round(clamp(progress, 0, loading ? .99 : 1) * 100);
    $('loading-progress').style.width = `${percent}%`;
    $('loading-percent').textContent = progress > 0 ? `${percent}%` : '请稍候';
    $('cancel-import').hidden = !loading;
    controls.forEach((id) => { $(id).disabled = loading || !state.data; });
    nativePlayer?.update();
  }
  async function json(response) {
    const body = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(serverText(body.error || body.message) || `本地服务返回错误（${response.status}）`);
    return body;
  }
  async function discardJob(id) {
    if (!id) return;
    try { await fetch(`/api/demos/${encodeURIComponent(id)}`, { method: 'DELETE' }); } catch { /* The server may already have stopped. */ }
  }
  function beginRequest() {
    drawing?.close();
    ++seekSerial;
    state.buffering = false;
    $('round-buffering').hidden = true;
    preparedMap = null;
    state.data?.stream?.pause();
    const generation = ++state.generation;
    state.controller?.abort();
    state.controller = new AbortController();
    const previousJob = state.activeJob;
    state.activeJob = null;
    void discardJob(previousJob);
    $('cancel-import').textContent = '取消导入';
    $('cancel-import').title = '';
    setPlaying(false);
    clearError();
    return { generation, signal: state.controller.signal };
  }
  async function readPlayback(id, generation, signal, position) {
    $('loading-title').textContent = playbackTitle(id);
    if (!window.ReplayParts) return json(await fetch(`/api/demos/${encodeURIComponent(id)}`, { signal }));
    return window.ReplayParts.open(id, {
      signal, position, offline: window.ReplayOfflineStore,
      onHeader(data) {
        if (generation !== state.generation || !data.map) return;
        scene?.prime?.(data.map,signal);
        preparedMap = {generation, name:data.map, task:readMap(data.map,signal).catch(() => null)};
      },
      onProgress: p => { if (generation === state.generation) setLoading(true,p.message,p.progress); },
    });
  }
  function setDemoQuery(id) {
    const url = new URL(window.location.href);
    if (url.searchParams.has('clip')) { clipPlayer?.close(); url.searchParams.delete('clip'); }
    url.searchParams.delete('t');
    url.searchParams.delete('utility');
    url.searchParams.delete('focusPlayer');
    url.searchParams.delete('round');
    if (id) url.searchParams.set('demo', id);
    else url.searchParams.delete('demo');
    window.history.replaceState(null, '', url);
  }
  async function importFile(file) {
    if (!file) return;
    if (!(window.ReplayHosted ? /\.(dem|zip)$/i : /\.dem$/i).test(file.name)) { error('请选择 .dem 格式的 CS2 Demo 文件。压缩包请先解压。'); return; }
    if (!file.size) { error('这个文件是空的，请选择完整的 .dem 文件。'); return; }
    if (file.size > 2 * 1024 * 1024 * 1024) { error('这个 Demo 超过 2 GB，当前版本支持导入不大于 2 GB 的 .dem 文件。'); return; }
    const { generation, signal } = beginRequest();
    $('loading-title').textContent = '正在导入 Demo';
    setLoading(true, `${file.name} · ${(file.size / 1048576).toFixed(1)} MB · ${window.ReplayHosted ? '在浏览器中解析' : '传送至本机解析器'}`);
    try {
      const form = new FormData();
      form.append('demo', file);
      const send = window.ReplayLibrary.importTransport(window.location.href, window.ReplayOfflineStore, fetch);
      const result = await json(await send('/api/demos', { method: 'POST', body: form, signal }));
      if (!result.id) throw new Error('解析器没有返回任务编号，请重试。');
      // Identical uploads can reuse a catalog job owned by other pages. Only
      // a newly created upload belongs to this request's cancellation cleanup.
      if (generation !== state.generation) { if (!result.shared) void discardJob(result.id); return; }
      state.activeJob = result.shared ? null : result.id;
      if (result.shared) {
        $('cancel-import').textContent = '停止等待';
        $('cancel-import').title = '停止等待后，本地录像库会继续在后台解析，可稍后再次打开。';
      }
      $('loading-title').textContent = '正在解析比赛';
      setLoading(true, '提取玩家位置与回合数据…');
      while (generation === state.generation) {
        const status = await json(await fetch(`/api/demos/${encodeURIComponent(result.id)}/status`, { cache: 'no-store', signal }));
        if (generation !== state.generation) return;
        if (status.status === 'error') throw new Error(serverText(status.error || status.message) || 'Demo 解析失败，请检查文件是否完整。');
        if (status.status === 'ready') {
          setLoading(true, '解析完成，正在载入回放…');
          const data = await readPlayback(result.id,generation,signal);
          if (generation !== state.generation) return;
          state.activeJob = null;
          await loadDemo(data, generation, signal);
          if (generation === state.generation) setDemoQuery(result.id);
          return;
        }
        setLoading(true, serverText(status.message) || (status.status === 'queued' ? '正在排队等待解析…' : '提取玩家位置与回合数据…'), Number(status.progress) || 0);
        await sleep(650);
      }
    } catch (err) {
      if (generation !== state.generation) return;
      const job = state.activeJob;
      state.activeJob = null;
      state.controller = null;
      void discardJob(job);
      setLoading(false);
      error(`导入失败：${err.message || '无法连接本地解析服务，请确认程序正在运行。'}`);
    }
  }
  async function loadSample() {
    const { generation, signal } = beginRequest();
    setDemoQuery(null);
    $('loading-title').textContent = '正在载入交互示例';
    setLoading(true, '示例是合成数据，用于体验播放操作。');
    try {
      const data = await json(await fetch('/api/sample' + (window.ReplayI18n?.sampleQuery || ''), { signal }));
      if (generation !== state.generation) return;
      data.synthetic = true;
      await loadDemo(data, generation, signal);
    } catch (err) {
      if (generation !== state.generation) return;
      state.controller = null;
      setLoading(false);
      error(`示例载入失败：${err.message}`);
    }
  }
  async function openLibraryDemo(demo, requestedPosition = null) {
    const { generation, signal } = beginRequest();
    $('loading-title').textContent = demo.status === 'ready' ? playbackTitle(demo.id) : '正在准备所选录像';
    $('cancel-import').textContent = '停止等待';
    $('cancel-import').title = '停止等待后，本地录像库会继续在后台解析，可稍后再次打开。';
    setLoading(true, `${demo.name || '所选 Demo'} · 其他未选择的录像不会解析`);
    // Shared catalog jobs are never assigned to activeJob: switching or stopping
    // a wait must not DELETE a library record used by analysis or another page.
    try {
      const result = demo.status === 'ready' && window.ReplayParts && !requestedPosition
        ? { id:demo.id,data:await readPlayback(demo.id,generation,signal) }
        : await window.ReplayLibrary.loadReplay(demo.id, {
        signal, isCurrent: () => generation === state.generation,
        readPlayback: id => readPlayback(id,generation,signal,requestedPosition),
        onProgress: status => { if (generation === state.generation) setLoading(true, serverText(status.message) || (status.status === 'queued' ? '所选录像正在等待解析…' : '正在提取所选录像的玩家位置与回合…'), Number(status.progress) || 0); },
      });
      if (generation !== state.generation) return;
      await loadDemo(result.data, generation, signal);
      if (generation !== state.generation) return;
      if (requestedPosition && result.id === demo.id) restoreReplayPosition(requestedPosition);
      else {
        setDemoQuery(result.id);
        if (!requestedPosition) { setPlaying(true); updateUI(true); }
      }
    } catch (err) {
      if (generation !== state.generation) return;
      if (err.status === 409 && demo.status === 'ready' && !requestedPosition)
        return openLibraryDemo({ ...demo,status:'discovered' });
      state.controller = null;
      setLoading(false);
      error(`录像载入失败：${err.message || '请刷新录像库后重试。'}`);
    }
  }
  function restoreReplayPosition(params) {
    const t = params.get('t'), requestedRound = params.get('round');
    const round = requestedRound === null ? null : state.data.rounds.find(r => r.number === Number(requestedRound));
    const utilityId = params.get('utility');
    const utility = utilityId && state.data.utilities?.find(u => u.id === utilityId && (!round || u.round === round.number));
    let time = t !== null && Number.isFinite(Number(t)) ? Number(t) : null;
    if (utility) {
      const observedTime = utility.throwObserved ? utility.start : utility.detonate;
      if (Number.isFinite(observedTime)) time = observedTime;
    }
    if (round && (time === null || time < round.start || time > round.end)) time = round.start;
    if (time !== null) seek(time);
    if (utility) selectUtility(utility.id);
    else if (state.players.has(params.get('focusPlayer'))) selectPlayer(params.get('focusPlayer'));
    if (params.has('clip')) clipPlayer?.ready(params.get('demo'));
  }
  async function restoreDemo(id) {
    const { generation, signal } = beginRequest();
    const params = new URL(window.location.href).searchParams;
    $('loading-title').textContent = '正在恢复比赛';
    setLoading(true, online(id) ? '正在读取回合目录…' : '从本机缓存载入上次导入的 Demo…');
    try {
      let data;
      if (id !== 'sample' && window.ReplayParts) {
        data = await readPlayback(id,generation,signal,params);
      } else {
        const response = await fetch(id === 'sample' ? '/api/sample' + (window.ReplayI18n?.sampleQuery || '') : `/api/demos/${encodeURIComponent(id)}`, { signal });
        if (generation !== state.generation) return;
        if ([404,409,410].includes(response.status)) throw Object.assign(new Error(),{status:response.status});
        data = await json(response);
      }
      if (generation !== state.generation) return;
      await loadDemo(data, generation, signal);
      if (generation === state.generation) restoreReplayPosition(params);
    } catch (err) {
      if (generation !== state.generation) return;
      if (err.status === 409 && id !== 'sample') return openLibraryDemo({ id }, params);
      state.controller = null;
      setLoading(false);
      setDemoQuery(null);
      if ([404,410].includes(err.status)) return error('该录像暂时不可用，请刷新录像库后重新选择。');
      error(`无法恢复比赛：${err.message || '请确认本地服务正在运行，然后重新导入 .dem 文件。'}`);
    }
  }
  async function loadDemo(data, generation, signal) {
    if (!Array.isArray(data.frames) || !data.frames.length) throw new Error('Demo 中没有可回放的玩家帧。');
    if (!data.frames.every((frame, i) => finite(frame.t) && (!i || frame.t >= data.frames[i - 1].t))) throw new Error('Demo 的时间数据不完整，无法建立回放。');
    state.data?.stream?.stop();
    state.data = data;
    const analysisLink = document.querySelector('.app-nav a[href$="/analysis.html"]');
    if (analysisLink) analysisLink.href = data.synthetic ? './analysis.html' : `./analysis.html?demo=${encodeURIComponent(data.id)}`;
    const statisticsLink = $('statistics-link');
    if (statisticsLink) statisticsLink.href = data.synthetic ? './statistics.html' : `./statistics.html?demo=${encodeURIComponent(data.id)}`;
    const insightsLink = $('insights-link');
    if (insightsLink) insightsLink.href = `./insights.html?demo=${data.synthetic ? 'sample' : encodeURIComponent(data.id)}`;
    state.t = data.stream?.initialTime || 0;
    state.frameIndex = frameAt(state.t);
    state.speed = 1;
    state.map = null;
    state.images = {};
    state.lastFeed = null;
    state.lastRoster = '';
    state.lastRound = null;
    state.selectedId = null;
    state.utilityId = null;
    window.ReplayReview?.reset();
    $('speed-select').value = '1';
    $('floor-select').value = 'upper';
    $('floor-select').hidden = true;
    state.players = new Map((data.players || []).map((p) => [String(p.id), p]));
    state.slots = new Map();
    let ctIndex = 0;
    let tIndex = 0;
    for (const p of data.players || []) state.slots.set(String(p.id), teamOf(p.team) === 'ct' ? ++ctIndex : ++tIndex + 5);
    data.frames.forEach((frame) => {
      (frame.players || []).forEach((p) => {
        const id = String(p.id);
        if (!state.players.has(id)) state.players.set(id, { id, name: p.name || `玩家 ${state.players.size + 1}`, team: p.team });
        if (!state.slots.has(id)) state.slots.set(id, state.slots.size + 1);
      });
    });
    data.duration = Math.max(Number(data.duration) || 0, data.frames[data.frames.length - 1].t, 0.01);
    data.rounds = Array.isArray(data.rounds) ? data.rounds : [];
    data.events = Array.isArray(data.events) ? data.events.slice().sort((a, b) => a.t - b.t) : [];
    data.killEvents = data.events.filter((e) => /kill|death/i.test(e.type));
    data.utilities = Array.isArray(data.utilities) ? data.utilities : [];
    data.shots = Array.isArray(data.shots) ? data.shots.slice().sort((a, b) => a.t - b.t) : [];
    scene?.prepare();
    computeBounds();
    $('match-title').textContent = data.synthetic ? '交互示例 · Mirage' : (data.name || 'CS2 比赛回放');
    $('match-subtitle').textContent = `${data.synthetic ? '合成数据示例' : online(data.id) ? '服务器 Demo' : '本地 Demo'} · ${data.map || '未知地图'} · ${fmt(data.duration)} · ${state.players.size} 名玩家`;
    $('demo-label').hidden = !data.synthetic;
    $('map-name').textContent = data.map || '未知地图';
    $('map-mode').textContent = '2D 回放';
    $('time-duration').textContent = fmt(data.duration);
    $('tick-label').textContent = data.tickRate ? `${Math.round(data.tickRate)} TICK` : '';
    $('sample-rate').textContent = `${(data.stream?.total || data.frames.length).toLocaleString()} 帧`;
    $('round-count').textContent = `${data.rounds.filter((r) => r.number > 0 && !r.warmup).length} 回合`;
    $('timeline').max = String(data.duration);
    const select = $('round-select');
    select.replaceChildren();
    data.rounds.forEach((round, index) => {
      const option = document.createElement('option');
      option.value = String(index);
      option.textContent = `${round.warmup || round.number === 0 ? '热身' : `第 ${round.number} 回合`} · ${fmt(round.start)}`;
      select.append(option);
    });
    if (!data.rounds.length) select.append(new Option('完整回放', '-1'));
    const markers = $('round-markers');
    markers.replaceChildren();
    data.rounds.forEach((round) => {
      const mark = document.createElement('span');
      mark.className = 'round-marker';
      mark.style.left = `${clamp(round.start / data.duration * 100, 0, 100)}%`;
      markers.append(mark);
    });
    if (data.stream) setLoading(true,'正在加载雷达图…',.96);
    await loadMap(data.map, generation, signal);
    if (generation !== state.generation) return;
    radar.reset();
    scene?.resize();
    const warnings = (data.warnings || []).filter(Boolean).map(serverText);
    $('warning-box').textContent = warnings.join('；');
    $('warning-box').hidden = !warnings.length;
    state.controller = null;
    setLoading(false);
    setPlaying(false);
    updateUI(true);
  }
  function computeBounds() {
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (const frame of state.data.frames) for (const p of frame.players || []) {
      if (!finite(p.x) || !finite(p.y) || (!p.x && !p.y) || p.connected === false) continue;
      minX = Math.min(minX, p.x); maxX = Math.max(maxX, p.x); minY = Math.min(minY, p.y); maxY = Math.max(maxY, p.y);
    }
    if (!finite(minX)) { minX = -2000; maxX = 2000; minY = -2000; maxY = 2000; }
    const extent = Math.max(maxX - minX, maxY - minY, 1000) * 1.15;
    state.bounds = { x: (minX + maxX) / 2 - extent / 2, y: (minY + maxY) / 2 + extent / 2, scale: extent / 1024 };
  }
  async function readMap(mapName, signal) {
    const loadImage = async (src) => await globalThis.ViewerEdge?.radar(src) || new Promise((resolve) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => resolve(null);
      img.src = src;
    });
    const map = await json(await fetch(`/api/maps/${encodeURIComponent(mapName || 'unknown')}`, { signal }));
    if (!finite(map.posX) || !finite(map.posY) || !(map.scale > 0) || !map.radar) throw new Error('地图坐标不可用');
    const [upper, lower] = await Promise.all([loadImage(map.radar), map.lowerRadar ? loadImage(map.lowerRadar) : Promise.resolve(null)]);
    if (!upper) throw new Error('底图读取失败');
    return { map, images: { upper, lower } };
  }
  function updateMapNote() {
    if (!state.map) return;
    $('map-note').textContent = window.ReplayTouch?.enabled
      ? '单指平移 · 双指缩放 · 轻点选中，重复点按切换重叠目标'
      : state.images.lower ? '滚轮缩放 · 拖动平移 · 另一楼层淡化 · 道具效果为示意' : '滚轮缩放 · 拖动平移 · 点击选中（重叠可循环）· 道具效果为示意';
  }
  async function loadMap(mapName, generation, signal) {
    const loadNumber = ++state.mapLoad;
    try {
      const pending = preparedMap?.generation === generation && preparedMap.name === mapName ? preparedMap.task : null;
      preparedMap = null;
      const result = await (pending || readMap(mapName,signal));
      if (!result) throw new Error('底图读取失败');
      const { map, images } = result;
      if (generation !== state.generation || loadNumber !== state.mapLoad) return;
      state.map = map;
      state.images = images;
      const lower = images.lower;
      $('map-name').textContent = map.displayName || mapName;
      $('floor-select').hidden = !lower;
      updateMapNote();
    } catch {
      if (generation !== state.generation || loadNumber !== state.mapLoad) return;
      state.map = null;
      state.images = {};
      $('map-mode').textContent = '坐标视图';
      $('map-note').textContent = '此地图暂无雷达底图，已按玩家坐标范围显示网格。';
    }
  }
  function frameAt(t) {
    const frames = state.data.frames;
    let low = 0, high = frames.length - 1;
    while (low < high) { const mid = Math.ceil((low + high) / 2); if (frames[mid].t <= t) low = mid; else high = mid - 1; }
    return low;
  }
  function currentRound() {
    if (!state.data) return null;
    const rounds = state.data.rounds;
    for (let i = rounds.length - 1; i >= 0; i--) if (state.t >= rounds[i].start) return { ...rounds[i], index: i };
    return rounds.length ? { ...rounds[0], index: 0 } : null;
  }
  function applyTime(t) {
    state.t = t;
    state.frameIndex = frameAt(state.t);
    if (state.utilityId && !state.data.utilities.some(u => u.id === state.utilityId && u.round === state.data.frames[state.frameIndex].round)) state.utilityId = null;
    if (state.t >= state.data.duration) setPlaying(false);
  }
  function moveTo(t) {
    const pending = state.data.stream?.activate(t);
    if (!pending && !state.buffering) { applyTime(t);return true; }
    const serial=++seekSerial;
    const finish=()=>{
      if (serial !== seekSerial) return false;
      state.buffering=false;
      $('round-buffering').hidden=true;
      return true;
    };
    if (!pending) { finish();applyTime(t);return true; }
    state.buffering=true;
    $('round-buffering').hidden=false;
    pending.then(()=>{
      if (!finish()) return;
      applyTime(t);
      lastTime=performance.now();
      updateUI(true);
    },err=>{
      if (!finish()) return;
      setPlaying(false);
      error(err.status === 409 ? '录像已更新，请重新打开' : '回合载入失败，请重试。');
      updateUI(true);
    });
    return false;
  }
  function seek(t) {
    if (!state.data || state.loading) return;
    if (moveTo(clamp(Number(t) || 0, 0, state.data.duration))) updateUI(true);
  }
  function setPlaying(playing) {
    state.playing = !!playing && !!state.data && !state.loading;
    if (state.playing && state.t >= state.data.duration) moveTo(0);
    $('play-icon').innerHTML = state.playing ? '<path d="M6 5h4v14H6zm8 0h4v14h-4z" fill="currentColor"/>' : '<path d="m8 5 11 7-11 7z" fill="currentColor"/>';
    $('play-button').setAttribute('aria-label', state.playing ? '暂停' : '播放');
  }
  function changeRound(delta) {
    if (!state.data || state.loading) return;
    const round = currentRound();
    if (!round) return;
    const target = state.data.rounds[clamp(round.index + delta, 0, state.data.rounds.length - 1)];
    seek(target.start);
  }
  function resize() { radar.resize(); scene?.resize(); }
  function draw() { if (scene?.active && !drawing?.board) scene.draw(); else radar.draw(); }
  function updateUI(force = false) {
    if (!state.data) return;
    const now = performance.now();
    if (!force && now - state.lastUI < 100) return;
    state.lastUI = now;
    const frame = state.data.frames[state.frameIndex];
    const round = currentRound();
    nativePlayer?.update();
    $('time-current').textContent = fmt(state.t);
    $('timeline').value = String(state.t);
    $('timeline').style.background = `linear-gradient(to right, var(--accent) ${state.t / state.data.duration * 100}%, #35412f ${state.t / state.data.duration * 100}%)`;
    $('timeline').setAttribute('aria-valuetext', `${fmt(state.t)} / ${fmt(state.data.duration)}`);
    $('timeline-status').textContent = `${state.playing ? '正在播放' : state.t >= state.data.duration ? '回放结束' : '已暂停'}${state.data.synthetic ? ' · 合成示例' : ''}`;
    $('frame-label').textContent = `FRAME ${String((state.data.stream?.offset || 0) + state.frameIndex + 1).padStart(5, '0')} / ${state.data.stream?.total || state.data.frames.length}`;
    if (round) {
      $('current-round').textContent = round.warmup || round.number === 0 ? '热身阶段' : `第 ${round.number} 回合`;
      $('round-time').textContent = fmt(state.t - round.start);
      $('round-select').value = String(round.index);
      $('previous-round').disabled = round.index === 0 || state.loading;
      $('next-round').disabled = round.index === state.data.rounds.length - 1 || state.loading;
    } else { $('current-round').textContent = '完整回放'; $('round-time').textContent = fmt(state.t); }
    // The scoreboard belongs to the teams currently occupying each side. Summing
    // CT/T round wins would assign the wrong score after halftime or overtime.
    $('score-ct').textContent = finite(frame.ctScore) ? String(frame.ctScore) : '—';
    $('score-t').textContent = finite(frame.tScore) ? String(frame.tScore) : '—';
    $('score-ct').title = finite(frame.ctScore) ? '当前 CT 队伍比分' : '此回放没有逐帧比分数据';
    $('score-t').title = finite(frame.tScore) ? '当前 T 队伍比分' : '此回放没有逐帧比分数据';
    updateReview(frame, round);
  }
  function renderEmptyRosters() {
    for (const team of ['ct', 't']) for (let i = 0; i < 5; i++) {
      const row = document.createElement('div');row.className = 'skeleton-row';
      const icon = document.createElement('span');icon.className = 'skeleton-icon';const text = document.createElement('span');text.className = 'skeleton-text';text.style.width = `${42 + ((i * 13) % 28)}%`;
      row.append(icon, text);$(`roster-${team}`).append(row);
    }
  }
  $('file-input').addEventListener('change', (event) => { void importFile(event.target.files[0]);event.target.value = ''; });
  $('sample-button').addEventListener('click', () => void loadSample());
  $('dismiss-error').addEventListener('click', clearError);
  $('cancel-import').addEventListener('click', () => {
    ++state.generation;
    state.controller?.abort();
    state.controller = null;
    const job = state.activeJob;
    state.activeJob = null;
    void discardJob(job);
    setLoading(false);
  });
  $('play-button').addEventListener('click', () => { setPlaying(!state.playing);updateUI(true); });
  $('speed-select').addEventListener('change', (event) => { state.speed = Number(event.target.value) || 1; });
  $('timeline').addEventListener('input', (event) => seek(event.target.value));
  $('round-select').addEventListener('change', (event) => { const round = state.data?.rounds[Number(event.target.value)];if (round) seek(round.start); });
  $('previous-round').addEventListener('click', () => changeRound(-1));
  $('next-round').addEventListener('click', () => changeRound(1));
  $('backward').addEventListener('click', () => seek(state.t - 5));
  $('forward').addEventListener('click', () => seek(state.t + 5));
  $('floor-select').addEventListener('change', () => { radar.cancelPointer(); draw(); });
  $('focus-mode')?.addEventListener('click', () => {
    const focused = document.body.classList.toggle('focus-mode');
    $('focus-mode').setAttribute('aria-pressed', String(focused));
    $('focus-mode').textContent = focused ? '退出专注' : '专注地图';
    resize();
  });
  $('skip-freeze')?.addEventListener('click', () => { const round = currentRound();if (round?.freezeEnd) seek(round.freezeEnd); });
  function seekRound(round, offset) {
    if (!round || !state.data) return;
    const next = state.data.rounds[round.index + 1];
    const last = next ? Math.min(round.end, next.start) - .001 : round.end;
    seek(clamp(round.start + Number(offset), round.start, last));
  }
  $('round-timeline')?.addEventListener('input', e => seekRound(currentRound(), e.target.value));
  const scrubs = [];
  function cancelScrubs() { for (const scrub of scrubs) scrub.cancel(); }
  if (window.ReplayScrub) {
    const enabled = () => !!window.ReplayTouch?.enabled;
    for (const id of ['round-timeline', 'timeline']) {
      let round, resume;
      const scrub = window.ReplayScrub.bind({
        slider: $(id), enabled: () => enabled() && !!state.data && !state.loading,
        onStart() {
          for (const other of scrubs) if (other !== scrub) other.cancel();
          round = currentRound();
          resume = state.playing;
          setPlaying(false);
        },
        onInput(value) { if (id === 'timeline') seek(value); else seekRound(round, value); },
        onEnd() {
          if (state.loading || !state.data) return;
          lastTime = performance.now();
          if (resume && state.t < state.data.duration) setPlaying(true);
          updateUI(true);
        }
      });
      scrubs.push(scrub);
    }
    scrubs.push(window.ReplayScrub.bind({ slider: $('marker-size'), enabled, onInput: draw }));
  }
  window.addEventListener('replay-touch-change', () => {
    cancelScrubs();
    radar.cancelPointer();
    updateMapNote();
    resize();
  });
  $('utility-filter')?.addEventListener('change', () => updateUI(true));
  window.addEventListener('replay-icons-ready', () => {updateUI(true);draw();});
  window.addEventListener('keydown', (event) => {
    if (event.defaultPrevented || drawing?.board) return;
    if (!state.data || state.loading || $('replay-library').open || event.ctrlKey || event.metaKey || event.altKey || event.target.closest('input, select, textarea, button, a, [contenteditable="true"]')) return;
    if (event.code === 'Space') {event.preventDefault();setPlaying(!state.playing);updateUI(true);}
    else if (event.code === 'ArrowLeft') {event.preventDefault();seek(state.t - 5);}
    else if (event.code === 'ArrowRight') {event.preventDefault();seek(state.t + 5);}
    else if (event.code === 'Escape') {selectPlayer(null);}
  });
  window.addEventListener('dragenter', (event) => {if (!event.dataTransfer.types.includes('Files')) return;event.preventDefault();dragDepth++;$('drop-overlay').hidden = false;});
  window.addEventListener('dragover', (event) => {if (event.dataTransfer.types.includes('Files')) {event.preventDefault();event.dataTransfer.dropEffect = 'copy';}});
  window.addEventListener('dragleave', (event) => {event.preventDefault();dragDepth = Math.max(0, dragDepth - 1);if (!dragDepth) $('drop-overlay').hidden = true;});
  window.addEventListener('drop', (event) => {
    event.preventDefault();dragDepth = 0;$('drop-overlay').hidden = true;
    const files = event.dataTransfer.files;
    if (scene && files.length && Array.from(files).every(file=>/\.vpk$/i.test(file.name))) {
      if (!state.data || state.loading) error('请先打开一场比赛，再选择对应的三维地图。');
      else scene.importMaps(files);
    } else if (files.length > 1) error('一次请选择一个 .dem 文件。');
    else if (files.length) void importFile(files[0]);
  });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) radar.cancelPointer();
    lastTime = performance.now();
  });
  function loop(now) {
    const elapsed = lastTime ? Math.min((now - lastTime) / 1000, .25) : 0;
    lastTime = now;
    if (state.playing && !state.loading && !state.buffering && !scene?.blocked) {
      const round = currentRound();
      let t = Math.min(state.t + elapsed * state.speed, state.data.duration);
      if ($('loop-round')?.checked && round && t >= round.end) t = round.start + (t - round.end) % Math.max(.01, round.end - round.start);
      if (moveTo(t)) {
        clipPlayer?.tick(state.t, state.data.duration);
        updateUI();
      }
    }
    draw();
    requestAnimationFrame(loop);
  }
  renderEmptyRosters();
  document.addEventListener('viewer-language-change', event => {
    if (!state.data) return;
    const params = event.detail.searchParams;
    params.set('demo', state.data.synthetic ? 'sample' : state.data.id);
    params.set('t', state.t.toFixed(3));
    if (scene?.active) params.set('view','3d');
    if (state.selectedId) params.set('focusPlayer',state.selectedId);
    const round = currentRound();
    if (round) params.set('round', round.number);
    params.delete('utility');
  });
  new ResizeObserver(resize).observe($('map-stage'));
  requestAnimationFrame(loop);
  window.ReplayLibrary.create({ onSelect: demo => { void openLibraryDemo(demo); }, onOpen: () => { setPlaying(false); updateUI(true); } });
  const savedDemo = new URL(window.location.href).searchParams.get('demo');
  if (savedDemo) void restoreDemo(savedDemo);
})();
