(() => {
  'use strict';
  const toggle = document.getElementById('touch-mode');
  const strip = document.getElementById('round-strip');
  const key = 'cs2.replay.touch';
  // Some tablet drivers on macOS advertise only a mouse and a fine pointer.
  function initialMode() {
    try {
      const saved = localStorage.getItem(key);
      if (saved === 'on' || saved === 'off') return saved === 'on';
    } catch { /* Storage can be unavailable in a private window. */ }
    return navigator.maxTouchPoints > 0 || /^Mac/i.test(navigator.platform) ||
      !!window.matchMedia?.('(any-pointer: coarse)').matches;
  }
  let enabled = initialMode();
  window.ReplayTouch = { get enabled() { return enabled; } };
  function render() {
    document.body.classList.toggle('touch-replay', enabled);
    toggle.setAttribute('aria-pressed', String(enabled));
  }
  render();
  toggle.addEventListener('click', () => {
    enabled = !enabled;
    render();
    try { localStorage.setItem(key, enabled ? 'on' : 'off'); } catch {}
    window.dispatchEvent(new Event('replay-touch-change'));
  });

  // A native touchscreen scrolls the strip with pan-x. A mouse bridge needs
  // a drag handler and may also report a one-finger swipe as wheel input.
  let press = null, tap = null;
  function clearTap() {
    clearTimeout(tap?.timer);
    tap = null;
  }
  function reset() {
    press = null;
    clearTap();
  }
  strip.addEventListener('wheel', event => {
    if (!enabled || event.ctrlKey || strip.scrollWidth <= strip.clientWidth) return;
    event.preventDefault();
    reset();
    const delta = Math.abs(event.deltaX) > Math.abs(event.deltaY) ? event.deltaX : event.deltaY;
    strip.scrollLeft += delta * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? strip.clientWidth : 1);
  }, { passive: false });

  // Keep native activation for links, file pickers, select elements and
  // shortcuts. Only a short, stationary button press can be a fallback tap.
  document.addEventListener('pointerdown', event => {
    reset();
    if (event.button !== 0 || event.isPrimary === false) return;
    const button = event.target.closest('button');
    if (!enabled && button !== toggle) return;
    const rounds = strip.contains(event.target);
    if (!rounds && (!button || button.disabled || !button.closest(
      '.replay-toolbar, .playback-panel, .arena-side, .floating-panel, .map-stage, .replay-library, #tactic-tools, #board-header, #live-kill-feed, #match-search, #wide-tray'))) return;
    press = { button, rounds, id: event.pointerId, x: event.clientX, y: event.clientY,
      left: strip.scrollLeft, drag: false };
  }, true);
  document.addEventListener('pointermove', event => {
    if (!press || press.id !== event.pointerId) return;
    const dx = event.clientX - press.x, dy = event.clientY - press.y;
    if (Math.hypot(dx, dy) > 9) press.drag = true;
    if (press.drag && press.rounds && event.pointerType !== 'touch') {
      if (!strip.hasPointerCapture(event.pointerId)) {
        try { strip.setPointerCapture(event.pointerId); } catch { /* Mouse bridge */ }
      }
      strip.scrollLeft = press.left - dx;
    }
  }, true);
  document.addEventListener('pointerup', event => {
    if (!press || press.id !== event.pointerId) return;
    const { button, x, y, drag, rounds, left } = press;
    press = null;
    const moved = drag || Math.hypot(event.clientX - x, event.clientY - y) > 9 ||
      (rounds && Math.abs(left - strip.scrollLeft) > 2);
    if (!button || button.disabled || !button.isConnected) return;
    if (!moved && event.target.closest('button') !== button) return;
    tap = { button, suppress: moved, timer: setTimeout(() => {
      // Prefer the browser's click. Some bridges deliver only pointer events.
      if (!tap.suppress && button.isConnected && !button.disabled) {
        tap.suppress = true;
        button.click();
      }
      if (tap) tap.timer = setTimeout(clearTap, 450);
    }, 60) };
  }, true);
  document.addEventListener('click', event => {
    if (!tap || event.detail === 0 || !tap.button.contains(event.target)) return;
    if (tap.suppress) {
      event.preventDefault();
      event.stopImmediatePropagation();
    }
    clearTap();
  }, true);
  document.addEventListener('pointercancel', reset, true);
  document.addEventListener('wheel', () => { if (press) press.drag = true; }, {capture: true, passive: true});
  window.addEventListener('blur', reset);
  document.addEventListener('visibilitychange', () => { if (document.hidden) reset(); });
})();
