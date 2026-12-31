/* Lucian UX/UI Prompt #412 · MIT License (c) 2026 Seokwoooo · https://lucianlabs.dev/uxui-prompt/#412 */
(() => {
  'use strict';
  const $ = id => document.getElementById(id);
  const body = document.body;
  const landscape = matchMedia('(orientation: landscape) and (max-height: 560px) and (max-width: 1180px)');
  const nav = $('wide-nav'), button = $('wide-toggle'), tray = $('wide-tray');
  const content = $('wide-content'), round = $('wide-round'), scores = $('wide-score');
  const dock = document.querySelector('.playback-main');
  const stage = $('map-stage');
  const library = document.querySelector('.replay-library-inner');
  const tools = document.querySelector('.playback-tools');
  const side = document.createElement('div'), results = document.createElement('div');
  side.id = 'wide-sources';
  results.id = 'wide-results';
  const locations = [];
  let wide = false;

  // Keep the same inputs, range bindings, menus and canvases across rotations.
  // A placeholder preserves the original order, even when a parent moves too.
  function move(node, parent, before = null) {
    const anchor = document.createComment('landscape');
    node.before(anchor);
    locations.push([node, anchor]);
    parent.insertBefore(node, before);
  }
  function lineups() {
    const view3D = body.classList.contains('scene-mode');
    const shown = view3D ? body.classList.contains('wide-lineups') : !body.classList.contains('focus-mode');
    scores.setAttribute('aria-pressed', String(shown));
  }
  function refresh() {
    const loaded = $('empty-state').hidden && $('loading-state').hidden;
    body.classList.toggle('wide-idle', !loaded);
    if (body.classList.contains('wide-lineups') && (!loaded || !body.classList.contains('scene-mode'))) {
      body.classList.remove('wide-lineups');
    }
    if (!$('loading-state').hidden || body.classList.contains('board-mode')) setMenu(false);
    lineups();
  }
  function updateScores() {
    for (const side of ['ct','t']) {
      const text = $('score-' + side).textContent, dest = $('wide-' + side);
      if (text !== dest.textContent) dest.textContent = text;
    }
  }
  function setMenu(open, returnFocus = false) {
    if (open === !tray.hidden) return;
    nav.classList.toggle('is-open', open);
    tray.classList.toggle('is-open', open);
    tray.hidden = !open;
    document.querySelector('.viewer-layout').inert = open;
    button.setAttribute('aria-expanded', String(open));
    button.setAttribute('aria-label', open ? '关闭回放菜单' : '打开回放菜单');
    if (open) {
      if (!$('settings-panel').hidden) $('settings-close').click();
      if (!$('review-drawer').hidden) $('review-close').click();
      body.classList.remove('wide-lineups');
      content.scrollTop = 0;
      const active = $('round-strip').querySelector('[aria-current="step"]');
      if (active) {
        const strip = $('round-strip');
        strip.scrollLeft = active.offsetLeft - strip.offsetLeft - (strip.clientWidth - active.offsetWidth) / 2;
      }
    } else if (returnFocus) button.focus({preventScroll:true});
  }

  const layoutObserver = new MutationObserver(refresh);
  const scoreObserver = new MutationObserver(updateScores);
  // In a short dock keep a usable range control, and put the same five-second
  // skip buttons in the menu. Measure available width after safe-area padding.
  function fitSteps() {
    if (!wide) return;
    const width = dock.clientWidth;
    if (!width) return;
    const back = $('backward'), forward = $('forward');
    if (width <= 760 && back.parentElement !== tools) tools.prepend(back, forward);
    if (width > 760 && back.parentElement === tools) {
      $('play-button').before(back);
      $('play-button').after(forward);
    }
  }
  const sizeObserver = new ResizeObserver(fitSteps);
  function fit() {
    if (wide === landscape.matches) return;
    wide = landscape.matches;
    if (wide) {
      // Move only control nodes. The renderer, replay and current round stay live.
      move($('view-switch'), dock, dock.firstElementChild);
      move(document.querySelector('.match-clock'), round);
      move($('round-select'), round);
      move(round, dock, dock.querySelector('.round-timeline-wrap'));
      move(scores, dock);
      move(nav, dock);
      for (const selector of ['.app-topbar', '#match-search', '.replay-toolbar', '#warning-box',
        '.rounds-bar', '.playback-tools', '#native-play-note', '.native-play-feedback']) {
        const node = document.querySelector(selector);
        if (node) move(node, content);
      }
      move($('demo-label'), stage);
      library.append(side, results);
      for (const selector of ['#replay-library-directory', '.directory-picker', '.replay-library-view',
        '#replay-library-folder-note', '#replay-library-message']) {
        const node = library.querySelector(selector);
        if (node) move(node, side);
      }
      for (const selector of ['.replay-library-toolbar', '.replay-library-list-heading',
        '#replay-library-expansion-controls', '#replay-library-list']) {
        const node = library.querySelector(selector);
        if (node) move(node, results);
      }
      body.classList.add('wide-replay');
      sizeObserver.observe(dock);
      fitSteps();
      for (const id of ['empty-state','loading-state']) {
        layoutObserver.observe($(id), {attributes:true, attributeFilter:['hidden']});
      }
      layoutObserver.observe(body, {attributes:true, attributeFilter:['class']});
      for (const id of ['score-ct','score-t']) scoreObserver.observe($(id), {childList:true});
      updateScores();
      refresh();
    } else {
      layoutObserver.disconnect();
      scoreObserver.disconnect();
      sizeObserver.disconnect();
      setMenu(false);
      if ($('backward').parentElement === tools) {
        $('play-button').before($('backward'));
        $('play-button').after($('forward'));
      }
      while (locations.length) {
        const [node, anchor] = locations.pop();
        anchor.replaceWith(node);
      }
      side.remove();
      results.remove();
      body.classList.remove('wide-replay','wide-idle','wide-lineups');
    }
    // An orientation change can occur while a touch drag is captured.
    window.dispatchEvent(new Event('replay-touch-change'));
  }
  button.addEventListener('click', e => {
    setMenu(tray.hidden, true);
    if (!tray.hidden && e.detail === 0) content.querySelector('a,button')?.focus({preventScroll:true});
  });
  scores.addEventListener('click', () => {
    setMenu(false);
    if (body.classList.contains('scene-mode')) body.classList.toggle('wide-lineups');
    else $('focus-mode').click();
  });
  tray.addEventListener('click', e => {
    if (e.target.closest('#tactic-toggle, #open-replay-library, label[for="file-input"], #settings-toggle, ' +
      '#review-toggle, #skip-freeze, #focus-mode, .seek-step, #round-strip button, .ms-hit, #clip-prev, #clip-next')) {
      setMenu(false);
    }
  });
  document.addEventListener('click', e => {
    if (!wide) return;
    const path = e.composedPath();
    if (!path.includes(nav) && !path.includes(tray)) setMenu(false);
    if (!path.includes(scores) && (path.includes(stage) || path.some(el => el.classList?.contains('player-row')))) {
      body.classList.remove('wide-lineups');
    }
  }, true);
  document.addEventListener('keydown', e => {
    if (!wide || $('replay-library').open || e.defaultPrevented) return;
    if (e.key === 'Escape') {
      if (!tray.hidden) setMenu(false, true);
      else body.classList.remove('wide-lineups');
    }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k' && !$('match-search').hidden) {
      setMenu(true);
      e.preventDefault();
      $('match-search').querySelector('input')?.focus({preventScroll:true});
    }
  });
  landscape.addEventListener('change', fit);
  fit();
})();
