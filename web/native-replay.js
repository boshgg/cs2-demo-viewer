/* Open the round in the desktop game. Website links only carry a recording identity and round. */
(function (root, create) {
  if (typeof module === 'object' && module.exports) module.exports = create;
  else root.ReplayNative = {create};
})(typeof window === 'object' ? window : globalThis, function (win, doc, current, pause) {
  'use strict';
  const button = doc.getElementById('native-play-round');
  const link = doc.getElementById('native-play-link');
  const note = doc.getElementById('native-play-note');
  const status = doc.getElementById('native-play-status');
  const setup = doc.getElementById('native-play-setup');
  const windows = /^Win|\bWindows NT\b/i.test(win.navigator.userAgentData?.platform || win.navigator.platform || win.navigator.userAgent);
  // The Windows protocol helper resolves online IDs against this one catalog.
  const publishedLibrary = win.ReplayHosted && new URL(win.location.href).origin === 'https://boshgg.com' && win.ReplayServiceBase === '/viewer/';
  const version = doc.getElementById('viewer-version')?.textContent.trim();
  if (/^v\d+\.\d+\.\d+$/.test(version)) setup.href = 'https://github.com/boshgg/cs2-demo-viewer/releases/tag/' + version;

  const onlineID = /^[a-f0-9]{24}$/;
  const offlineID = /^local-([a-f0-9]{64})$/;
  let data, round, digest = '', loading = false, busy = false, reading = false, request;
  function feedback(text = '', showSetup = false) {
    status.textContent = text;
    status.parentElement.hidden = !text;
    setup.hidden = !showSetup;
  }
  function render() {
    const id = data?.id || '';
    const available = Boolean(id && !data.synthetic && Number.isSafeInteger(round) && round > 0 && !loading);
    let href = '';
    if (windows && win.ReplayHosted && available) {
      if (publishedLibrary && onlineID.test(id)) href = 'cs2replay://online/' + id + '/' + round;
      else if (digest) href = 'cs2replay://offline/' + digest + '/' + round;
    }
    if (href) link.setAttribute('href', href);
    else link.removeAttribute('href');
    link.hidden = !href;
    button.hidden = Boolean(href);
    note.hidden = !(windows && available && (!win.ReplayHosted || href));
    const description = note.hidden ? 'native-play-status' : 'native-play-note native-play-status';
    (href ? link : button).setAttribute('aria-describedby', description);
    button.disabled = !available || busy || reading;
    button.setAttribute('aria-busy', String(busy || reading));
    link.title = id.startsWith('local-') ? '从本机原始录像打开这一回合' : '首次在 CS2 播放这场在线录像时，将下载原始 Demo 到本机。';
    button.title = available ? '在本机的 Counter-Strike 2 中从本回合开局播放' : '选择真实比赛的正式回合后可在 CS2 播放';
  }
  async function readLegacyDigest(selected) {
    try {
      const catalog = await win.ReplayOfflineStore.catalog();
      const value = catalog.demos.find(row => row.id === selected.id)?.contentSHA256;
      if (data === selected && /^[a-f0-9]{64}$/.test(value)) digest = value;
    } catch { /* Re-selecting the source file also repairs missing catalog data. */ }
    finally { if (data === selected) { reading = false; render(); } }
  }
  function update() {
    const selected = current();
    const number = selected.round?.warmup ? null : selected.round?.number;
    if (data === selected.data && round === number && loading === selected.loading) return;
    if (request) { request.abort(); request = null; }
    busy = false;
    feedback();
    let legacy = false;
    if (data !== selected.data) {
      data = selected.data;
      digest = offlineID.exec(data?.id)?.[1] || '';
      legacy = Boolean(windows && win.ReplayHosted && /^local-[a-f0-9]{24}$/.test(data?.id));
      reading = legacy;
    }
    round = number;
    loading = selected.loading;
    render();
    if (legacy) void readLegacyDigest(data);
  }
  link.addEventListener('click', event => {
    update();
    if (link.hidden) { event.preventDefault(); return; }
    pause();
    const tip = data.id.startsWith('local-')
      ? '若本机录像库中没有这场比赛，请在助手中选择原始 DEM 或 ZIP。'
      : '助手会准备这场在线录像并从所选回合启动 CS2。';
    feedback(tip + ' ' + '首次使用请解压并启动一次 Windows 版 Viewer，再点击播放。', true);
    // Keep the real link navigation in the user's click gesture for browser protocol prompts.
  });
  button.addEventListener('click', async () => {
    update();
    if (button.hidden || button.disabled) return;
    if (!windows) { feedback('请在装有 Steam 和 CS2 的 Windows 电脑上打开这场回放。'); return; }
    if (win.ReplayHosted) {
      feedback(!publishedLibrary && onlineID.test(data.id)
        ? '桌面助手只连接 boshgg.com 的在线录像库。要播放此站的比赛，请在本机 Viewer 中打开原始录像。'
        : '请重新导入这场比赛的原始 DEM 或 ZIP，以确认浏览器缓存对应的录像，然后再试。');
      return;
    }
    pause();
    const controller = new AbortController();
    request = controller;
    busy = true;
    render();
    feedback('正在本机准备本回合录像…');
    try {
      const response = await win.fetch('/api/demos/' + encodeURIComponent(data.id) + '/native-play', {
        method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({round}), signal:controller.signal
      });
      if (!response.ok) {
        const body = await response.json().catch(() => ({}));
        // The native helper also serves a bilingual Windows dialog. Pick the page's language here.
        const bilingual = /^([^\n]*[\u3400-\u9fff][^\n]*?) \/ ([A-Za-z].*)$/.exec(body.error);
        const message = bilingual ? bilingual[win.ReplayI18n?.language === 'en' ? 2 : 1] : body.error;
        throw new Error(win.ReplayI18n?.exact(message) || message || '无法在 CS2 中打开本回合。');
      }
      if (request === controller) feedback('已向本机 CS2 发送本回合播放请求。');
    } catch (error) {
      if (request === controller) feedback(error.message || '无法在 CS2 中打开本回合。');
    } finally {
      if (request === controller) { request = null; busy = false; render(); }
    }
  });
  update();
  return {update};
});
