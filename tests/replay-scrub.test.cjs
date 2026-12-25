const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const source = fs.readFileSync(path.join(__dirname, '../web/replay-scrub.js'), 'utf8');

function fixture() {
  function target() {
    const listeners = {};
    return {
      addEventListener(type, fn, capture) {
        const list = listeners[type] ??= [];
        if (capture === true) list.unshift(fn);
        else list.push(fn);
      },
      removeEventListener(type, fn) {
        listeners[type] = (listeners[type] || []).filter(listener => listener !== fn);
      },
      emit(type, data = {}) {
        const event = {
          type, pointerId: 1, button: 0, clientX: 121, deltaX: 0, deltaY: 0,
          preventDefault() { this.defaultPrevented = true; },
          stopImmediatePropagation() { this.stopped = true; },
          ...data,
        };
        for (const listener of listeners[type] || []) {
          listener(event);
          if (event.stopped) break;
        }
        return event;
      },
    };
  }
  const window = target(), document = target(), timers = new Set(), calls = [];
  const slider = Object.assign(target(), {
    enabled: true, min: '0', max: '120', step: '0.01', thumb: '22px',
    focus() {},
    getBoundingClientRect: () => ({ left: 10, width: 222 }),
    setPointerCapture(id) { this.captured = id; },
    hasPointerCapture(id) { return id === this.captured; },
    releasePointerCapture() { this.captured = null; },
  });
  let value = '24';
  Object.defineProperty(slider, 'value', {
    get() { return value; },
    set(raw) {
      const min = +slider.min, step = +slider.step;
      value = String(min + Math.round((+raw - min) / step) * step);
    },
  });
  vm.runInNewContext(source, {
    window, document, getComputedStyle: () => ({ getPropertyValue: () => slider.thumb }),
    setTimeout(fn) { const timer = { fn }; timers.add(timer); return timer; },
    clearTimeout(timer) { timers.delete(timer); },
  });
  slider.addEventListener('input', () => calls.push('native input'));
  slider.addEventListener('change', () => calls.push('native change'));
  const scrub = window.ReplayScrub.bind({
    slider, enabled: () => slider.enabled,
    onStart() { assert.equal(scrub.active, true); calls.push('start'); },
    onInput(value) { assert.equal(value, +slider.value); calls.push(value); },
    onEnd() { assert.equal(scrub.active, false); calls.push('end'); },
  });
  return { slider, window, document, scrub, calls, timers };
}

test('touch taps and mouse drags use the thumb center, clamp, and ignore native duplicate events', () => {
  const { slider, calls } = fixture();
  assert.ok(slider.emit('pointerdown', { pointerType: 'touch' }).defaultPrevented);
  assert.equal(slider.captured, 1);
  assert.ok(slider.emit('touchstart').defaultPrevented);
  slider.value = '61';
  slider.emit('input');
  slider.emit('change');
  assert.equal(slider.value, '60');
  slider.emit('pointerup');
  assert.equal(slider.captured, null);
  slider.thumb = '42px';
  slider.emit('pointerdown', { pointerType: 'mouse', clientX: 76 });
  slider.emit('pointermove', { clientX: -15 });
  slider.emit('pointermove', { clientX: 500 });
  slider.emit('pointerup', { clientX: 500 });
  slider.emit('lostpointercapture');
  assert.deepEqual(calls, ['start', 60, 'end', 'start', 30, 0, 120, 'end']);
});

test('secondary contacts and wheel events cannot take over a drag', () => {
  const { slider, scrub, calls } = fixture();
  slider.emit('pointerdown', { isPrimary: false });
  slider.emit('pointerdown', { button: 2 });
  assert.equal(scrub.active, false);
  slider.emit('pointerdown');
  for (const type of ['pointerdown', 'pointermove', 'pointerup', 'pointercancel', 'lostpointercapture']) {
    slider.emit(type, { clientX: 200, pointerId: 2 });
  }
  assert.ok(slider.emit('wheel', { deltaX: 100 }).defaultPrevented);
  assert.deepEqual(calls, ['start', 60]);
  scrub.cancel();
  scrub.cancel();
  assert.deepEqual(calls, ['start', 60, 'end']);
});

test('interruptions release capture and finish only once without seeking to a cancellation coordinate', () => {
  for (const type of ['blur', 'visibilitychange', 'pointercancel', 'lostpointercapture', 'disabled']) {
    const { slider, window, document, calls } = fixture();
    slider.emit('pointerdown');
    if (type === 'blur') window.emit(type);
    else if (type === 'visibilitychange') { document.hidden = true; document.emit(type); }
    else if (type === 'disabled') { slider.disabled = true; slider.emit('pointermove'); }
    else slider.emit(type, { clientX: 0 });
    slider.emit('pointerup', { clientX: 0 });
    assert.equal(slider.captured, null);
    assert.deepEqual(calls, ['start', 60, 'end'], type);
  }
});

test('a failed pointer capture still permits dragging past the track and ending outside it', () => {
  const { slider, window, calls } = fixture();
  slider.setPointerCapture = () => { throw Error('capture unavailable'); };
  slider.emit('pointerdown');
  window.emit('pointermove', { clientX: 1 });
  window.emit('pointerup', { clientX: 300 });
  assert.deepEqual(calls, ['start', 60, 0, 120, 'end']);
});

test('horizontal or vertical scrolling creates one seek session and honors fine, line and page deltas', () => {
  const { slider, scrub, calls, timers } = fixture();
  slider.emit('wheel', { ctrlKey: true, deltaY: 100 });
  assert.equal(scrub.active, false);
  assert.ok(slider.emit('wheel', { deltaX: 100, deltaY: -30 }).defaultPrevented);
  slider.emit('wheel', { deltaY: 5, deltaMode: 1 });
  slider.emit('wheel', { deltaY: -1, deltaMode: 2 });
  assert.equal(timers.size, 1);
  for (const timer of timers) timer.fn();
  assert.deepEqual(calls, ['start', 29, 25, 30, 'end']);
  Object.assign(slider, { min: '3', max: '9', step: '0.5', value: '5' });
  for (let i = 0; i < 10; i++) slider.emit('wheel', { deltaX: 10 });
  slider.emit('pointerdown');
  assert.equal(timers.size, 0);
  slider.emit('pointerup');
  assert.deepEqual(calls.slice(5), ['start', 5.5, 6, 'end']);
});

test('desktop and disabled ranges keep default behavior, keyboard input stays native after scrolling', () => {
  const { slider, calls } = fixture();
  for (const state of [{ enabled: false }, { enabled: true, disabled: true }]) {
    Object.assign(slider, state);
    for (const type of ['pointerdown', 'touchstart', 'pointermove', 'pointerup', 'wheel']) {
      assert.ok(!slider.emit(type, { deltaY: 50 }).defaultPrevented);
    }
  }
  slider.disabled = false;
  slider.emit('wheel', { deltaY: 100 });
  assert.ok(!slider.emit('keydown', { key: 'ArrowRight' }).defaultPrevented);
  slider.emit('input');
  slider.emit('change');
  assert.deepEqual(calls, ['start', 19, 'end', 'native input', 'native change']);
});
