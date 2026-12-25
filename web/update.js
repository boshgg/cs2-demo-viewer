/* Lucian UX/UI Prompt #004 · MIT License (c) 2026 Seokwoooo · https://lucianlabs.dev/uxui-prompt/#004 */
// Only the local desktop server inserts this script. Keep the per-process
// update token in this closure and use the local origin for every request.
(() => {
  'use strict';
  const brand = document.querySelector('.app-topbar .app-brand');
  if (!brand || window.ReplayHosted || location.protocol !== 'http:' ||
      !['127.0.0.1', 'localhost', '[::1]'].includes(location.hostname)) return;

  const en = document.documentElement.lang === 'en';
  const tr = (zh, english) => en ? english : zh;
  const errors = {
    network: tr('无法连接 GitHub，请检查网络后重试。', 'Could not reach GitHub. Check your connection and try again.'),
    rate_limit: tr('GitHub 暂时限制了请求次数，请稍后再试。', 'GitHub request limit reached. Try again later.'),
    missing_asset: tr('此版本尚未提供适合这台电脑的安装包。', 'This version has no package for this computer yet.'),
    invalid: tr('未通过更新校验，已停止安装。', 'Update verification failed. Installation stopped.'),
    write: tr('无法写入安装目录，请检查磁盘空间和文件夹权限。', 'Cannot write to the installation folder. Check free space and permissions.'),
    busy: tr('录像库正在处理任务，请在任务完成后重试。', 'The library is busy. Try again when its work finishes.'),
    stale: tr('发布版本已变化，请重新检查更新。', 'The release has changed. Check for updates again.'),
    restart: tr('无法确认重启结果。请从原安装目录重新启动 Viewer 并核对版本。', 'Could not confirm the restart. Reopen Viewer from its original folder and check the version.'),
    rollback: tr('新版未能正常启动，已恢复旧版。', 'The new version failed to start. The previous version was restored.'),
    forbidden: tr('本地会话已过期，请刷新页面后重试。', 'Your local session expired. Refresh the page and try again.'),
    unsupported: tr('这个版本暂不支持在线更新。', 'This build does not support in-app updates.'),
    local: tr('无法连接本机 Viewer，请确认程序正在运行。', 'Cannot reach the local Viewer. Make sure it is running.')
  };
  const checkLabel = tr('检查更新', 'Check for updates');
  const installLabel = tr('立即更新', 'Update now');
  const trigger = document.createElement('button');
  trigger.type = 'button';
  trigger.className = 'viewer-update';
  trigger.setAttribute('aria-haspopup', 'dialog');
  trigger.setAttribute('aria-controls', 'viewer-update-dialog');
  trigger.innerHTML = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 10a8.2 8.2 0 0 0-14-4l-2 2m0-5v5h5M4 14a8.2 8.2 0 0 0 14 4l2-2m0 5v-5h-5"/></svg><span></span><b></b>`;

  const dialog = document.createElement('dialog');
  dialog.id = 'viewer-update-dialog';
  dialog.className = 'ux u004';
  dialog.setAttribute('aria-labelledby', 'viewer-update-title');
  // Static UI only. Release notes, versions and other network data use textContent.
  dialog.innerHTML = `
    <div class="u004-head">
      <h2 id="viewer-update-title">${tr('Viewer 更新', 'Viewer updates')}</h2>
      <button type="button" class="u004-close" autofocus aria-label="${tr('关闭', 'Close')}">×</button>
    </div>
    <p class="u004-file"></p>
    <p class="u004-live" role="status" aria-live="polite"></p>
    <div class="u004-notes" tabindex="0" aria-label="${tr('版本说明', 'Release notes')}" hidden></div>
    <p class="u004-hint"></p>
    <button class="u004-btn" type="button" hidden>
      <span class="u004-track" aria-hidden="true"><span class="u004-bar"></span></span>
      <span class="u004-idle" aria-hidden="true">
        <span class="u004-arw"><svg viewBox="0 0 24 24"><g class="u004-a"><path d="M12 4.5v11M7 11l5 5 5-5"/></g><path d="M5 19.5h14"/></svg></span>
        <b>${installLabel}</b><small></small>
      </span>
      <span class="u004-run" aria-hidden="true"><b class="u004-pct"></b><small class="u004-eta"></small></span>
      <span class="u004-ok" aria-hidden="true"><i><svg viewBox="0 0 16 16"><path d="M3.5 8.4l3 3 6-6.4"/></svg></i><span>${tr('更新成功', 'Updated')}</span></span>
    </button>
    <button type="button" class="u004-check">${checkLabel}</button>`;
  const get = name => dialog.querySelector('.u004-' + name);
  const check = get('check'), install = get('btn');
  const active = status => ['downloading', 'installing', 'restarting'].includes(status);
  // A check can run before this computer reconnects. Keep checking on the
  // normal cadence, but leave installation and rollback errors for the user.
  const canCheck = s => ['idle', 'current', 'available'].includes(s.status) ||
    (s.status === 'error' && !s.latest && ['network', 'rate_limit', 'missing_asset', 'invalid'].includes(s.error));
  let state, timer, token, expected, restartDeadline, pending = false;

  function render(s) {
    state = s;
    const updating = active(s.status), available = s.status === 'available' && !!s.latest;
    const checking = s.status === 'checking';
    const label = available ? tr('有新版本', 'Update available') : updating ? tr('更新中', 'Updating') : checkLabel;
    trigger.title = available ? label + ' · v' + s.latest : label;
    trigger.setAttribute('aria-label', trigger.title);
    trigger.querySelector('span').textContent = label;
    trigger.querySelector('b').textContent = available ? tr('有更新', 'New') : tr('更新', 'Update');
    trigger.dataset.ready = String(available || updating);
    const platform = {'windows/amd64':'Windows x64', 'darwin/arm64':'macOS · Apple Silicon', 'darwin/amd64':'macOS · Intel'}[s.platform];
    get('file').textContent = ['CS2 Replay v' + s.current, platform].filter(Boolean).join(' · ');
    const summary = {
      idle: tr('从 GitHub 检查最新稳定版。', 'Check GitHub for the latest stable release.'),
      checking: tr('正在检查 GitHub 最新版本…', 'Checking GitHub for updates…'),
      current: tr('已是最新版本。', 'You’re up to date.'),
      available: tr('发现新版本 v', 'New version available · v') + s.latest,
      downloading: tr('正在下载 v', 'Downloading v') + s.latest,
      installing: tr('正在安装更新…', 'Installing update…'),
      restarting: tr('正在重启 Viewer…', 'Restarting Viewer…'),
      done: tr('更新成功，正在刷新…', 'Update complete. Reloading…'),
      error: errors[s.error] || tr('更新失败，请重试。', 'Update failed. Try again.')
    };
    dialog.dataset.error = String(s.status === 'error');
    const status = summary[s.status] || errors.local;
    if (get('live').textContent !== status) get('live').textContent = status;
    get('notes').hidden = !available || !s.notes;
    if (available) get('notes').textContent = s.notes || '';
    get('hint').textContent = available
      ? tr('更新会重启本机 Viewer 并刷新页面。录像、缓存和设置会保留，请先保存临时内容。', 'Viewer will restart and reload this page. Recordings, caches and settings are kept. Save any temporary work first.')
      : updating ? tr('请保持程序运行，完成后页面会自动刷新。', 'Keep Viewer running. This page will reload automatically.') : '';
    check.hidden = updating || s.status === 'done';
    check.disabled = checking;
    check.textContent = checking ? tr('检查中…', 'Checking…') : checkLabel;
    install.hidden = !available && !updating && s.status !== 'done';
    install.disabled = !available;
    const fraction = s.status === 'downloading'
      ? (s.total > 0 ? Math.min(1, Math.max(0, (s.received || 0) / s.total)) : 0) : 1;
    const pct = s.status === 'downloading' && !s.total ? '…' : Math.floor(100 * fraction) + '%';
    install.style.setProperty('--p', updating ? fraction.toFixed(4) : '0');
    install.setAttribute('aria-label', available ? installLabel + ' v' + s.latest : status + ' ' + pct);
    get('idle small').textContent = s.total ? (s.total / 1048576).toFixed(1) + ' MB' : '';
    get('pct').textContent = pct;
    get('eta').textContent = s.status === 'downloading' ? tr('正在下载', 'Downloading') : status;
    dialog.dataset.state = updating ? 'run' : s.status === 'done' ? 'fold' : 'idle';
  }

  async function request(path, data) {
    // The backend verifies Origin even for local POSTs. Send only the origin,
    // never the current recording's URL or parameters.
    const options = {cache: 'no-store', mode: 'same-origin', referrerPolicy: 'origin', redirect: 'error', signal: AbortSignal.timeout(8000)};
    if (data) {
      options.method = 'POST';
      options.headers = {'Content-Type': 'application/json', 'X-Viewer-Update': token};
      options.body = JSON.stringify(data);
    }
    const res = await fetch('/api/' + path, options);
    if (res.status === 403) return {status: 'error', error: 'forbidden'};
    const result = await res.json();
    if (!res.ok && !result.status) throw new Error('Viewer unavailable');
    return result;
  }

  function finish(version) {
    render({...state, status: 'done', current: version});
    const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    setTimeout(() => { dialog.dataset.state = 'done'; }, reduced ? 100 : 650);
    setTimeout(() => location.reload(), reduced ? 300 : 1600);
  }

  // One request at a time, including across clicks and progress polls. After
  // the process exits, temporary connection failures are expected. Only reload
  // when the replacement service proves it is running the selected version.
  async function refresh(action = '', auto = false) {
    if (pending || state?.status === 'done') return;
    pending = true;
    clearTimeout(timer);
    try {
      if (action === 'install') {
        if (state?.status !== 'available' || !state.latest) return;
        expected = state.latest;
        restartDeadline = 0;
        render({...state, status: 'downloading', received: 0});
      } else if (action === 'check') {
        expected = null;
        restartDeadline = 0;
        if (!auto || state.status === 'idle') render({...state, status: 'checking'});
      }
      if (state?.status === 'restarting') {
        const health = await request('health');
        if (expected && health.app === 'cs2-local-viewer' && health.version === expected) return finish(expected);
      }
      const s = action ? await request('update/' + action, action === 'install' ? {version:expected} : auto ? {auto:true} : {})
        : await request('update');
      if (!state && (!s.supported || !s.token)) return;
      if (!state) {
        brand.after(trigger);
        document.body.append(dialog);
      }
      if (expected && token && s.token && s.token !== token && s.current !== expected) {
        s.status = 'error';
        s.error = 'rollback';
      }
      token = s.token || token;
      if (expected && s.current === expected) {
        const health = await request('health');
        if (health.app === 'cs2-local-viewer' && health.version === expected) return finish(expected);
        throw new Error('Viewer restarting');
      }
      if (active(s.status)) expected = s.latest || expected;
      else expected = null;
      render({...s, current: s.current || state?.current, platform: s.platform || state?.platform});
      if (auto && !action && canCheck(s)) {
        timer = setTimeout(() => refresh('check', true), 0);
      } else if (active(s.status) || s.status === 'checking') {
        if (s.status !== 'restarting') restartDeadline = 0;
        else restartDeadline ||= Date.now() + 90000;
        if (restartDeadline && Date.now() > restartDeadline) render({...state, status:'error', error:'restart'});
        else timer = setTimeout(refresh, 750);
      } else if (canCheck(s)) {
        timer = setTimeout(() => refresh('check', true), 6 * 60 * 60 * 1000);
      }
    } catch {
      if (expected && active(state?.status)) {
        restartDeadline ||= Date.now() + 90000;
        if (Date.now() < restartDeadline) {
          render({...state, status:'restarting'});
          timer = setTimeout(refresh, 1000);
          return;
        }
      }
      if (state) render({...state, status:'error', error: expected ? 'restart' : 'local'});
    } finally {
      pending = false;
    }
  }

  trigger.addEventListener('click', () => {
    dialog.showModal();
    if (canCheck(state) && state.status !== 'available') refresh('check');
  });
  dialog.addEventListener('keydown', event => event.stopPropagation());
  get('close').addEventListener('click', () => dialog.close());
  check.addEventListener('click', () => refresh('check'));
  install.addEventListener('click', () => refresh('install'));
  refresh('', true);
})();
