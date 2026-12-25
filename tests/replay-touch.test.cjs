const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const script = fs.readFileSync(require.resolve('../web/replay-touch.js'), 'utf8');

function mount(platform = 'MacIntel', points = 0, pref = new Map()) {
  const element = () => ({
    events: {}, clicks: 0, isConnected: true,
    addEventListener(type, fn) { this.events[type] = fn; },
    dispatchEvent(e) { this.events[e.type]?.(e); },
    setAttribute(k, v) { this[k] = v; },
    contains(target) { return target === this; },
    closest() { return this; },
    click() { this.clicks++; this.events.click?.(); }
  });
  const toggle = element(), button = element(), round = element(), win = element();
  const strip = Object.assign(element(), {
    scrollLeft: 100, clientWidth: 140, scrollWidth: 800,
    contains: target => target === round,
    hasPointerCapture: () => false, setPointerCapture() {}
  });
  const document = Object.assign(element(), {
    body: { classList: { toggle(k, v) { this[k] = v; } } },
    getElementById: id => ({ 'touch-mode': toggle, 'round-strip': strip })[id]
  });
  const timers = new Set();
  const tick = () => { for (const t of [...timers]) { timers.delete(t); t(); } };
  vm.runInNewContext(script, {
    window: win, document, navigator: { platform, maxTouchPoints: points }, Event,
    localStorage: { getItem: k => pref.get(k), setItem: (k, v) => pref.set(k, v) },
    setTimeout: fn => { timers.add(fn); return fn; }, clearTimeout: id => timers.delete(id)
  });
  function send(type, target = button, x = 60, extra = {}) {
    const e = { type, target, button: 0, pointerId: 1, pointerType: 'mouse', clientX: x, clientY: 10,
      detail: 1, preventDefault() { this.prevented = true; }, stopImmediatePropagation() {}, ...extra };
    (type === 'wheel' ? strip : document).dispatchEvent(e);
    if (type === 'click' && !e.prevented) target.click();
    return !!e.prevented;
  }
  return {win, document, toggle, button, round, strip, send, tick};
}

test('touch mode defaults on for a Mac mouse bridge or a touchscreen, and remembers an override', () => {
  const pref = new Map();
  const { win, document, toggle } = mount('MacIntel', 0, pref);
  assert.equal(win.ReplayTouch.enabled, true);
  assert.equal(document.body.classList['touch-replay'], true);
  assert.equal(toggle['aria-pressed'], 'true');
  toggle.click();
  assert.equal(toggle['aria-pressed'], 'false');
  assert.equal(mount('MacIntel', 0, pref).win.ReplayTouch.enabled, false);
  assert.equal(mount('Win32', 0).win.ReplayTouch.enabled, false);
  assert.equal(mount('Win32', 10).win.ReplayTouch.enabled, true);
});

test('native tap, bridge without click, late native click and keyboard each give a single action', () => {
  const { button, send, tick } = mount();
  send('pointerdown'); send('pointerup'); send('click'); tick();
  assert.equal(button.clicks, 1);
  send('pointerdown'); send('pointerup', button, 66); tick();
  assert.equal(button.clicks, 2);
  assert.equal(send('click'), true);
  send('click', button, 60, { detail: 0 });
  assert.equal(button.clicks, 3);
  send('pointerdown'); send('pointercancel'); send('pointerup'); tick();
  assert.equal(button.clicks, 3);
});

test('scrolling rounds does not jump to the round under the finger', () => {
  const { strip, round, send, tick } = mount();
  send('pointerdown', round); send('pointermove', round, 20); send('pointerup', round, 20);
  assert.equal(strip.scrollLeft, 140);
  assert.equal(send('click', round), true);
  tick();
  assert.equal(round.clicks, 0);
  assert.equal(send('wheel', round, 20, { deltaY: 30, deltaX: 0 }), true);
  assert.equal(strip.scrollLeft, 170);
  send('pointerdown', round); send('pointerup', round); tick();
  assert.equal(round.clicks, 1);
});

test('desktop mode leaves clicks, drag and scroll to the browser', () => {
  const { button, round, strip, send, tick } = mount('Win32');
  send('pointerdown'); send('pointerup'); tick();
  assert.equal(button.clicks, 0);
  assert.equal(send('wheel', round, 20, {deltaX: 55, deltaY: 0}), false);
  assert.equal(strip.scrollLeft, 100);
});
