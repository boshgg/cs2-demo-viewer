/* Lucian UX/UI Prompt #437 · MIT License (c) 2026 Seokwoooo · https://lucianlabs.dev/uxui-prompt/#437 */
(() => {
  'use strict';
  const $ = id => document.getElementById(id);
  const tools = {
    pan: ['平移地图', 'M12 2v20M2 12h20M8 6l4-4 4 4M8 18l4 4 4-4M6 8l-4 4 4 4M18 8l4 4-4 4'],
    pen: ['手绘', 'M4 16 16 4a3 3 0 0 1 4 4L8 20l-5 1ZM14 6l4 4'],
    line: ['直线', 'M4 20 20 4'],
    arrow: ['手绘箭头', 'M3 19c1-9 12 5 12-5S5 8 8 5c3-3 10-1 13 3m-6 0h6V2'],
    'straight-arrow': ['直线箭头', 'M4 20 20 4M9 4h11v11'],
    stamps: ['插入标记', 'M19 10c0 5-7 12-7 12S5 15 5 10a7 7 0 1 1 14 0ZM9.5 10a2.5 2.5 0 1 0 5 0 2.5 2.5 0 1 0-5 0'],
    erase: ['橡皮擦', 'm4 16 10-12a2 2 0 0 1 3 0l4 4a2 2 0 0 1 0 3L12 21H8l-4-4ZM9 10l7 7M12 21h9'],
    undo: ['撤销', 'M9 5 3 11l6 6M3 11h11a6 6 0 0 1 6 6v2', 'Z'],
    redo: ['重做', 'm15 5 6 6-6 6M21 11H10a6 6 0 0 0-6 6v2', '⇧ Z'],
    clear: ['清空标记', 'M3 6h18M9 6V3h6v3M6 6l1 15h10l1-15M10 10v7m4-7v7']
  };
  const stamps = {
    smoke: '烟雾弹', flash: '闪光弹', he: '高爆手雷', molotov: '燃烧瓶',
    incendiary: '燃烧弹', decoy: '诱饵弹', fight: '交火', death: '死亡'
  };
  const compactLabels = {
    pan: '平移', pen: '画笔', line: '直线', arrow: '曲箭头', 'straight-arrow': '直箭头', stamps: '标记', erase: '擦除'
  };
  const symbols = {
    fight: 'M4 3l3 1 12 13-2 2L4 6ZM15 20l5-5M18 18l3 3M14 9l4-5 3-1-1 3-4 5M10 15l-3 4-2-2 3-4M4 15l5 5M6 18l-3 3',
    death: 'M7 17a8 8 0 1 1 10 0v4H7ZM7 11a1.5 1.5 0 1 0 3 0 1.5 1.5 0 0 0-3 0M14 11a1.5 1.5 0 1 0 3 0 1.5 1.5 0 0 0-3 0M10 21v-3m4 3v-3'
  };
  const colors = {
    '#ff615f': '红色', '#ffcf53': '黄色', '#62e1bc': '绿色', '#5eb0ff': '蓝色', '#ffffff': '白色'
  };
  function icon(path) {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    const line = document.createElementNS(svg.namespaceURI, 'path');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('aria-hidden', 'true');
    line.setAttribute('d', path);
    svg.append(line);
    return svg;
  }

  // One moving tooltip for pointer and keyboard users. Touch uses the current tool label.
  function setupTips(root) {
    const tip = $('ink-tip');
    let current, muted, openTimer, closeTimer, lastClose = 0;
    function hide() {
      clearTimeout(openTimer);
      clearTimeout(closeTimer);
      if (!current) return;
      current.removeAttribute('aria-describedby');
      current.classList.remove('is-on');
      current = null;
      lastClose = Date.now();
      tip.classList.remove('is-on');
    }
    function show(button) {
      const glide = !!current;
      hide();
      if (root.hidden) return;
      current = button;
      tip.querySelector('span').textContent = button.getAttribute('aria-label');
      const key = button.dataset.key;
      const kbd = tip.querySelector('kbd');
      kbd.hidden = !key;
      if (key) kbd.textContent = (/Mac|iPhone|iPad/.test(navigator.platform) ? '⌘ ' : 'Ctrl ') + key;
      const rect = root.getBoundingClientRect(), target = button.getBoundingClientRect();
      const center = target.left - rect.left + target.width / 2;
      const x = Math.max(8, Math.min(root.offsetWidth - 8 - tip.offsetWidth, center - tip.offsetWidth / 2));
      tip.style.setProperty('--x', x + 'px');
      tip.style.setProperty('--y', (target.top - rect.top - tip.offsetHeight - 10) + 'px');
      tip.style.setProperty('--ax', (center - x) + 'px');
      button.setAttribute('aria-describedby', tip.id);
      button.classList.add('is-on');
      tip.classList.toggle('is-glide', glide);
      tip.classList.add('is-on');
    }
    for (const button of root.querySelectorAll('.u437-b')) {
      function want() {
        clearTimeout(closeTimer);
        clearTimeout(openTimer);
        if (current === button || button === muted) return;
        if (current || Date.now() - lastClose < 300) show(button);
        else openTimer = setTimeout(() => show(button), 400);
      }
      function leave() {
        if (muted === button) muted = null;
        clearTimeout(openTimer);
        clearTimeout(closeTimer);
        closeTimer = setTimeout(hide, 100);
      }
      button.addEventListener('pointerenter', e => { if (e.pointerType !== 'touch') want(); });
      button.addEventListener('pointerleave', leave);
      button.addEventListener('focus', () => { if (button.matches(':focus-visible')) want(); });
      button.addEventListener('blur', leave);
      button.addEventListener('pointerdown', () => { muted = button; hide(); });
    }
    root.addEventListener('keydown', e => {
      if (e.key === 'Escape' && current) {
        e.preventDefault();
        muted = current;
        hide();
      }
    });
    return hide;
  }

  function create({ replay, readMap, currentRound, getRadar, pause }) {
    const panel = $('tactic-tools'), toggle = $('tactic-toggle'), menu = $('ink-stamps');
    const mapSelect = $('board-map'), floorSelect = $('board-floor'), picker = $('ink-color');
    const canvas = $('radar');
    let replayLabel;
    const buttons = new Map();
    const ink = window.TacticInk.create({ onChange: updateHistory });
    let tool = 'pen', board = null, controller, lastMap, previousTool, returnFocus;
    let initialized = false;
    function updateHistory() {
      buttons.get('undo').disabled = !ink.canUndo;
      buttons.get('redo').disabled = !ink.canRedo;
      buttons.get('clear').disabled = !ink.hasMarks;
    }
    function syncScope(scene, floor) {
      if (!initialized || scene.loading) return;
      if (scene.board) {
        ink.setScope('map:' + scene.map.name + ':' + floor);
      } else {
        const id = scene.data.synthetic ? 'sample' : scene.data.id || scene.generation;
        ink.setScope('demo:' + id + ':' + (currentRound()?.index ?? 0) + ':' + floor);
      }
    }
    function menuOpen(open) {
      menu.hidden = !open;
      buttons.get('stamps').setAttribute('aria-expanded', String(open));
      if (open) buttons.get(stamps[tool] ? tool : 'smoke').focus();
    }
    function choose(name) {
      tool = name;
      getRadar().cancelPointer();
      for (const [id, button] of buttons) {
        if (button.hasAttribute('aria-pressed')) {
          button.setAttribute('aria-pressed', String(id === name || (id === 'stamps' && !!stamps[name])));
        }
      }
      const locked = !panel.hidden && name !== 'pan';
      $('ink-current').textContent = name === 'pan' ? '单指平移 · 双指缩放' : (stamps[name] || tools[name][0]) + ' · 地图已锁定';
      for (const id of ['zoom-in', 'zoom-out', 'zoom-reset', 'board-zoom-in', 'board-zoom-out', 'board-zoom-reset']) {
        $(id).disabled = locked;
      }
      if (!menu.hidden) {
        menuOpen(false);
        buttons.get('stamps').focus();
      }
    }
    function edit(action) {
      if (board?.loading) return;
      getRadar().cancelPointer();
      ink[action]();
      getRadar().draw();
    }
    for (const [id, [name, path, key]] of Object.entries(tools)) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'u437-b';
      button.setAttribute('aria-label', name);
      button.append(icon(path));
      buttons.set(id, button);
      const history = ['undo', 'redo', 'clear'].includes(id);
      if (key) button.dataset.key = key;
      if (history) {
        button.addEventListener('click', () => edit(id));
      } else {
        const caption = document.createElement('span');
        caption.className = 'ink-label';
        caption.textContent = compactLabels[id];
        button.append(caption);
        button.setAttribute('aria-pressed', 'false');
        button.dataset.tool = id;
        if (id === 'stamps') {
          button.setAttribute('aria-controls', menu.id);
          button.setAttribute('aria-expanded', 'false');
          button.addEventListener('click', () => menuOpen(menu.hidden));
        } else button.addEventListener('click', () => choose(id));
      }
      $(history ? 'ink-history' : 'ink-brushes').append(button);
    }
    for (const [id, name] of Object.entries(stamps)) {
      const button = document.createElement('button');
      button.type = 'button';
      button.dataset.tool = id;
      button.setAttribute('aria-pressed', 'false');
      const mark = symbols[id] ? icon(symbols[id]) : window.ReplayIcons.element(id, {decorative:true, title:''});
      button.append(mark, name);
      button.addEventListener('click', () => choose(id));
      buttons.set(id, button);
      menu.append(button);
    }
    function showColor() {
      for (const swatch of $('ink-colors').querySelectorAll('button')) {
        swatch.setAttribute('aria-pressed', String(swatch.value === picker.value));
      }
      picker.parentElement.style.setProperty('--ink', picker.value);
    }
    for (const [value, name] of Object.entries(colors)) {
      const swatch = document.createElement('button');
      swatch.type = 'button';
      swatch.value = value;
      swatch.setAttribute('aria-label', name);
      swatch.style.setProperty('--ink', value);
      swatch.addEventListener('click', () => { picker.value = value; showColor(); });
      $('ink-colors').insertBefore(swatch, picker.parentElement);
    }
    picker.addEventListener('input', showColor);
    showColor();
    updateHistory();
    const hideTip = setupTips(panel);
    function setOpen(open) {
      panel.hidden = !open;
      replayLabel ||= canvas.getAttribute('aria-label');
      canvas.setAttribute('aria-label', open ? '战术绘图。选中平移后单指拖动、双指缩放。绘制和放置标记时地图锁定。' : replayLabel);
      initialized ||= open;
      toggle.setAttribute('aria-expanded', String(open));
      toggle.querySelector('span').textContent = open ? '完成绘图' : '绘图';
      document.body.classList.toggle('is-drawing', open);
      hideTip();
      menuOpen(false);
      choose(tool);
      getRadar().resize();
    }
    function updateAvailability() {
      toggle.hidden = !replay.data || replay.loading;
    }
    function close() {
      if (board) leaveBoard();
      if (!panel.hidden) setOpen(false);
    }
    function boardStatus(message) {
      $('board-message').textContent = message;
      $('board-message').hidden = !message;
      panel.inert = !!board?.loading;
      floorSelect.disabled = !!board?.loading;
    }
    async function loadBoard(name) {
      controller?.abort();
      const request = new AbortController();
      controller = request;
      board.loading = true;
      getRadar().cancelPointer();
      boardStatus('正在载入地图…');
      try {
        if (!mapSelect.options.length) {
          const res = await fetch((window.ReplayServiceBase || '/') + 'maps/manifest.json', { signal: request.signal });
          if (!res.ok) throw new Error();
          const maps = await res.json();
          if (request.signal.aborted) return;
          for (const [key, map] of Object.entries(maps)) {
            if (map.radar) mapSelect.add(new Option(map.displayName || key, key));
          }
        }
        if (!mapSelect.options.length) throw new Error();
        mapSelect.value = name || '';
        if (!mapSelect.value) mapSelect.selectedIndex = 0;
        const selected = mapSelect.value;
        const result = await readMap(selected, request.signal);
        if (request.signal.aborted) return;
        lastMap = selected;
        board = { board: true, ...result, floor: 'upper' };
        floorSelect.hidden = !result.images.lower;
        floorSelect.value = board.floor;
        boardStatus('');
        getRadar().reset();
        getRadar().draw();
      } catch {
        if (request.signal.aborted) return;
        if (board.map) {
          mapSelect.value = board.map.name;
          board.loading = false;
        } else {
          mapSelect.selectedIndex = -1;
        }
        boardStatus('地图加载失败，请重新选择地图或重新打开战术板。');
      }
    }
    function openBoard() {
      if (replay.loading || board) return;
      returnFocus = document.activeElement;
      previousTool = panel.hidden ? null : tool;
      pause();
      $('settings-close').click();
      $('review-close').click();
      board = { board: true, images: {}, loading: true };
      document.body.classList.add('board-mode');
      $('board-header').hidden = false;
      floorSelect.hidden = true;
      $('board-back').textContent = replay.data ? '返回回放' : '返回';
      tool = 'pen';
      setOpen(true);
      mapSelect.focus();
      void loadBoard(lastMap || replay.data?.map);
    }
    function leaveBoard() {
      controller?.abort();
      board = null;
      boardStatus('');
      document.body.classList.remove('board-mode');
      $('board-header').hidden = true;
      tool = previousTool || 'pen';
      getRadar().reset();
      setOpen(!!previousTool);
      returnFocus?.focus();
    }
    mapSelect.addEventListener('change', () => loadBoard(mapSelect.value));
    floorSelect.addEventListener('change', () => {
      getRadar().cancelPointer();
      board.floor = floorSelect.value;
      getRadar().draw();
    });
    $('board-zoom-in').addEventListener('click', () => getRadar().zoomAt(1.3));
    $('board-zoom-out').addEventListener('click', () => getRadar().zoomAt(1 / 1.3));
    $('board-zoom-reset').addEventListener('click', () => { if (tool === 'pan') getRadar().reset(); });
    $('empty-board').addEventListener('click', openBoard);
    $('board-open').addEventListener('click', openBoard);
    $('board-back').addEventListener('click', leaveBoard);
    toggle.addEventListener('click', () => setOpen(panel.hidden));
    document.addEventListener('pointerdown', e => {
      if (menu.hidden || menu.contains(e.target) || buttons.get('stamps').contains(e.target)) return;
      menuOpen(false);
      // A tap on the map dismisses the palette without placing the previous stamp.
      if (e.target === canvas) e.stopPropagation();
    }, true);
    window.addEventListener('keydown', e => {
      if (panel.hidden || e.defaultPrevented || $('replay-library').open || e.target.closest('input,select,textarea,[contenteditable="true"]')) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        if (!menu.hidden) {
          menuOpen(false);
          buttons.get('stamps').focus();
        } else if (ink.cancel()) {
          getRadar().cancelPointer();
        } else {
          if (board) leaveBoard();
          else setOpen(false);
        }
      } else if ((e.ctrlKey || e.metaKey) && !e.altKey) {
        const key = e.key.toLowerCase();
        if (key !== 'z' && key !== 'y') return;
        e.preventDefault();
        edit(key === 'y' || e.shiftKey ? 'redo' : 'undo');
      }
    });
    return {
      ink, syncScope, close, updateAvailability,
      get board() { return board; },
      get open() { return !panel.hidden; },
      get tool() { return panel.hidden ? 'pan' : tool; },
      get color() { return picker.value; }
    };
  }
  window.TacticBoard = { create };
})();
