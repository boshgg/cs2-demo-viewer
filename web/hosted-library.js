'use strict';

(() => {
  if (!window.ReplayHosted) return;
  const byId = id => document.getElementById(id);
  const labels = {
    'open-replay-library':'录像库', 'empty-replay-library':'打开录像库 ↗',
    'replay-library-title':'录像库', 'open-analysis-library':'从录像库选择',
    'empty-open-analysis-library':'从录像库选择', 'replay-library-refresh':'刷新列表',
    'refresh-library':'刷新列表', 'analysis-library-refresh':'刷新列表',
    'stats-refresh-library':'刷新列表', 'multi-refresh-library':'刷新列表'
  };
  for (const [id, label] of Object.entries(labels)) if (byId(id)) byId(id).textContent = label;
  const reparseAll = byId('stats-reparse-all')?.closest('.reparse-library-actions');
  if (reparseAll) reparseAll.hidden = true;
  const local = document.querySelector('.app-local');
  if (local) local.textContent = '服务器在线 · 浏览器离线';
  for (const label of document.querySelectorAll('label[for="file-input"], label[for="analysis-files"]')) {
    label.textContent = '导入本地离线 Demo';
  }
  for (const id of ['analysis-files','file-input']) if (byId(id)) byId(id).accept = '.dem,.zip';
  const aiMessage = byId('library-message');
  const containers = [...document.querySelectorAll('[data-directory-control]')];
  if (aiMessage && byId('demo-list')) {
    const row = document.createElement('div');
    aiMessage.before(row);
    containers.push(row);
  }

  for (const control of containers) {
    const input = document.createElement('input');
    input.type = 'file'; input.accept = '.dem,.zip'; input.multiple = true; input.hidden = true;
    const pick = document.createElement('button');
    pick.type = 'button'; pick.textContent = '导入本地离线 Demo'; pick.className = 'button secondary compact';
    const status = document.createElement('p');
    status.className = 'micro'; status.setAttribute('role', 'status');
    const folder = document.createElement('input');
    folder.type = 'file'; folder.multiple = true; folder.hidden = true; folder.setAttribute('webkitdirectory', '');
    const chooseFolder = document.createElement('button');
    chooseFolder.type = 'button'; chooseFolder.textContent = '导入本地文件夹'; chooseFolder.className = pick.className;
    chooseFolder.hidden = !('webkitdirectory' in folder);
    chooseFolder.addEventListener('click', () => folder.click());
    pick.addEventListener('click', () => input.click());
    async function importSelected(event) {
      const files = [...event.target.files].filter(f => /\.(dem|zip)$/i.test(f.name));
      event.target.value = '';
      if (!files.length) { status.textContent = '所选范围内没有 .dem 或 .zip 文件。'; return; }
      chooseFolder.disabled = pick.disabled = true;
      const failed = [];
      let imported = 0;
      try {
        for (const [index, file] of files.entries()) {
          status.textContent = '正在本机解析 ' + (index + 1) + ' / ' + files.length + ' · ' + file.name;
          try {
            const form = new FormData();
            form.append('demo', file);
            const res = await window.ReplayOfflineStore.fetch('/api/demos', {method:'POST', body:form});
            const job = await res.json();
            if (!res.ok) throw new Error(job.error || '导入失败');
            // Storage implementations may start a background job instead of waiting for parsing.
            for (const id of job.ids?.length ? job.ids : [job.id]) {
              if (!id) throw new Error('未返回录像编号');
              let progress;
              do {
                const info = await window.ReplayOfflineStore.fetch('/api/demos/' + encodeURIComponent(id) + '/status');
                progress = await info.json();
                if (!info.ok) throw new Error(progress.error || '读取进度失败');
                if (['queued','parsing'].includes(progress.status)) await new Promise(resolve => setTimeout(resolve, 500));
              } while (['queued','parsing'].includes(progress.status));
              if (progress.status === 'ready') imported++;
              else failed.push(file.name + ' · ' + (progress.error || '解析失败'));
            }
          } catch (err) { failed.push(file.name + ' · ' + err.message); }
        }
      } finally {
        status.textContent = '本地已导入 ' + imported + ' 场。' + failed.join('；');
        chooseFolder.disabled = pick.disabled = false;
        document.dispatchEvent(new Event('library-directory-change'));
      }
    }
    input.addEventListener('change', importSelected);
    folder.addEventListener('change', importSelected);
    const login = document.createElement('a');
    login.textContent = '登录个人网站，查看服务器录像'; login.href = '/admin.html';
    login.hidden = true; login.target = '_blank'; login.rel = 'noopener';
    document.addEventListener('viewer-source-access', event => { login.hidden = !event.detail.requiresLogin; });
    control.replaceChildren(pick, chooseFolder, input, folder, login, status);
  }
})();
