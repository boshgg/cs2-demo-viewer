const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const source = fs.readFileSync(require.resolve('../web/radar.js'), 'utf8');

function mountRadar({ board = true, touchScreen = false } = {}) {
  const rect = { width: 375, height: 420, left: 16, top: 133 };
  const state = {
    board, map: { posX: -1000, posY: 2300, scale: 4 },
    images: { upper: { name: 'upper' }, lower: { name: 'lower' } }
  };
  if (!board) {
    const player = { id: 'alice', alive: true, hp: 100, team: 3, x: 1048, y: 252, z: 0 };
    state.data = { frames: [{ t: 0, round: 1, players: [player] }] };
    state.t = state.frameIndex = 0;
    state.players = new Map([[player.id, player]]);
    state.slots = new Map([[player.id, 1]]);
  }

  const events = new Map(), captured = new Set(), selected = [], calls = [];
  const view = {};
  const ctx = new Proxy({
    globalAlpha: 1,
    drawImage(image, left, top, width, height) { view.map = { image, left, top, width, height }; }
  }, { get: (target, key) => target[key] ?? (() => {}) });
  const canvas = {
    style: {}, parentElement: { append() {} },
    getContext: () => ctx, getBoundingClientRect: () => rect, setAttribute() {},
    addEventListener(name, fn) { events.set(name, fn); },
    setPointerCapture(id) { captured.add(id); },
    hasPointerCapture(id) { return captured.has(id); },
    releasePointerCapture(id) { captured.delete(id); }
  };
  const document = {
    getElementById: () => ({ checked: false, value: '', addEventListener() {} }),
    createElement: () => ({
      style: {}, append() {}, replaceChildren() {},
      getContext: () => ({ drawImage() {}, getImageData() { throw new Error('No pixel data'); } })
    })
  };
  const drawing = {
    tool: 'pen', color: '#66dacc',
    syncScope(active, floor) { assert.equal(active, state); view.floor = floor; },
    ink: {
      begin(tool, color, point, scale) { calls.push({ name: 'begin', tool, color, point, scale }); },
      move(point, scale) { calls.push({ name: 'move', point, scale }); },
      end(point, scale) { calls.push({ name: 'end', point, scale }); },
      cancel() { calls.push({ name: 'cancel' }); },
      draw(context, tr) { assert.equal(context, ctx); view.transform = tr; }
    }
  };
  const window = { devicePixelRatio: 2, ReplayTouchScreen: touchScreen };
  vm.runInNewContext(fs.readFileSync(require.resolve('../web/map-gestures.js'), 'utf8'), { window });
  vm.runInNewContext(source, { window, document });
  const radar = window.ReplayRadar.create({
    canvas, getState: () => state, drawing,
    onSelect: id => selected.push(id), onUtilitySelect: () => assert.fail('Unexpected utility selection')
  });
  radar.resize();
  calls.length = 0;
  function send(type, x, y, pointerId = 1, options = {}) {
    if (type === 'lostpointercapture' || type === 'pointercancel') captured.delete(pointerId);
    events.get(type)({
      pointerId, isPrimary: pointerId === 1, pointerType: 'touch', button: 0,
      clientX: rect.left + x, clientY: rect.top + y, preventDefault() {}, deltaY: -330, ...options
    });
  }
  return { radar, rect, state, view, calls, send, drawing, selected, captured };
}

function close(actual, expected) {
  assert.ok(Math.abs(actual - expected) < 1e-6, `expected ${expected}, received ${actual}`);
}

function checkProjection(view, call, x, y) {
  const { left, top, width, height } = view.map;
  close(call.scale, width / 1024);
  close(left + call.point.x * width / 1024, x);
  close(top + call.point.y * height / 1024, y);
  close(view.transform.left + call.point.x * view.transform.scale, x);
  close(view.transform.top + call.point.y * view.transform.scale, y);
}

test('touch drawing on a standalone map follows its image after zoom, pan, floor changes and resize', () => {
  const { radar, rect, state, view, calls, send, drawing, selected } = mountRadar();
  assert.equal(view.map.image, state.images.upper);
  assert.equal(view.floor, 'upper');
  const initial = view.map;
  drawing.tool = 'pan';
  send('wheel', 85, 115);
  radar.draw();
  const zoomed = view.map;
  assert.ok(zoomed.width > initial.width);
  send('pointerdown', 130, 110);
  send('pointermove', 150, 124);
  send('pointerup', 150, 124);
  radar.draw();
  close(view.map.left, zoomed.left + 20);
  close(view.map.top, zoomed.top + 14);
  assert.deepEqual(calls, []);

  drawing.tool = 'pen';
  const before = view.map;
  send('pointerdown', 103, 91);
  send('pointermove', 149, 181);
  send('pointerup', 162, 195);
  radar.draw();
  assert.deepEqual(view.map, before);
  assert.deepEqual(calls.map(c => c.name), ['begin', 'move', 'end']);
  assert.equal(calls[0].color, drawing.color);
  assert.equal(calls[0].tool, 'pen');
  checkProjection(view, calls[0], 103, 91);
  checkProjection(view, calls[1], 149, 181);
  checkProjection(view, calls[2], 162, 195);
  assert.deepEqual(selected, []);

  state.floor = 'lower';
  rect.width = 580;
  radar.resize();
  assert.equal(view.map.image, state.images.lower);
  assert.equal(view.floor, 'lower');
  drawing.tool = 'smoke';
  send('pointerdown', 200, 125);
  send('pointerup', 200, 125);
  assert.equal(calls.at(-2).tool, 'smoke');
  checkProjection(view, calls.at(-1), 200, 125);
});

test('secondary touches cannot move or finish the active stroke, and interrupted strokes cancel', () => {
  const { calls, send, captured } = mountRadar();
  send('pointerdown', 150, 200);
  assert.ok(captured.has(1));
  send('pointerdown', 120, 130, 2);
  send('pointermove', 220, 205, 2);
  send('pointerup', 220, 205, 2);
  assert.deepEqual(calls.map(c => c.name), ['begin']);
  send('pointerup', 155, 210);
  send('lostpointercapture', 155, 210);
  assert.deepEqual(calls.map(c => c.name), ['begin', 'end']);
  for (const interruption of ['pointercancel', 'lostpointercapture']) {
    calls.length = 0;
    send('pointerdown', 140, 140);
    send(interruption, 150, 165);
    send('pointerup', 160, 170);
    assert.deepEqual(calls.map(c => c.name), ['begin', 'cancel']);
  }
});

test('switching maps abandons an unfinished stroke and loading suppresses new marks', () => {
  const { radar, state, calls, send, captured } = mountRadar();
  send('pointerdown', 120, 180);
  state.images = { upper: { name: 'another map' } };
  radar.draw();
  assert.equal(captured.size, 0);
  send('pointerup', 165, 125);
  state.loading = true;
  send('pointerdown', 120, 180);
  send('pointerup', 180, 145);
  assert.deepEqual(calls.map(c => c.name), ['begin', 'cancel']);
});

test('replay markers accept stamps without selecting a player and return to normal hit testing in pan mode', () => {
  const { calls, send, drawing, view, selected, radar, rect } = mountRadar({ board: false });
  const x = rect.width / 2, y = rect.height / 2, before = view.map;
  drawing.tool = 'death';
  send('pointerdown', x, y);
  send('pointerup', x, y);
  send('dblclick', x, y);
  radar.draw();
  assert.deepEqual(selected, []);
  assert.deepEqual(view.map, before);
  assert.equal(calls[0].tool, 'death');
  checkProjection(view, calls[0], x, y);
  drawing.tool = 'pan';
  send('pointerdown', x, y);
  send('pointerup', x, y);
  assert.deepEqual(selected, ['alice']);
  assert.deepEqual(calls.map(c => c.name), ['begin', 'end']);
});

test('one finger pans, two pinch around their moving midpoint, either finger can resume panning', () => {
  for (const lift of [1, 2]) {
    const { view, send, drawing, selected, captured } = mountRadar({ board: false });
    drawing.tool = 'pan';
    const start = view.map;
    send('pointerdown', 75, 80);
    send('pointermove', 100, 110);
    close(view.map.width, start.width);
    close(view.map.left, start.left + 25);
    close(view.map.top, start.top + 30);
    const before = view.map;
    send('pointerdown', 200, 110, 2);
    send('pointermove', 300, 110, 2);
    close(view.map.width, before.width * 2);
    close(view.map.left, 200 + (before.left - 150) * 2);
    close(view.map.top, 110 + (before.top - 110) * 2);
    const zoomed = view.map;
    send('wheel', 200, 110, 1, { ctrlKey: true });
    send('pointerdown', 120, 120, 3);
    send('pointermove', 220, 150, 3);
    assert.deepEqual(view.map, zoomed);
    send('pointerup', lift === 1 ? 100 : 300, 110, lift);
    send('lostpointercapture', 0, 0, lift);
    const x = lift === 1 ? 300 : 100;
    send('pointermove', x - 15, 132, 3 - lift);
    close(view.map.width, zoomed.width);
    close(view.map.left, zoomed.left - 15);
    close(view.map.top, zoomed.top + 22);
    send('pointerup', x - 15, 132, 3 - lift);
    assert.equal(captured.size, 0);
    assert.deepEqual(selected, []);
  }
});

test('interrupted pinch releases both captures without leaving the next tap stuck', () => {
  for (const type of ['pointercancel', 'lostpointercapture']) {
    const { send, drawing, selected, captured, rect } = mountRadar({ board: false });
    drawing.tool = 'pan';
    send('pointerdown', 100, 100);
    send('pointerdown', 200, 100, 2);
    send(type, 200, 100, 2);
    assert.equal(captured.size, 0);
    send('pointerup', 100, 100);
    send('pointerdown', rect.width / 2, rect.height / 2);
    send('pointerup', rect.width / 2, rect.height / 2);
    assert.deepEqual(selected, ['alice']);
  }
});

test('macOS touchscreen scroll translation pans on both axes and browser pinch zooms the map', () => {
  const { send, drawing, view, selected } = mountRadar({ board: false, touchScreen: true });
  drawing.tool = 'pan';
  const before = view.map, mouse = { pointerType: 'mouse' };
  send('pointerdown', 140, 120, 1, mouse);
  for (let i = 0; i < 3; i++) send('wheel', 140, 120, 1, { deltaX: -6, deltaY: 9 });
  send('pointerup', 140, 120, 1, mouse);
  close(view.map.width, before.width);
  close(view.map.left, before.left + 18);
  close(view.map.top, before.top - 27);
  assert.deepEqual(selected, []);
  const after = view.map;
  send('wheel', 140, 120, 1, { ctrlKey: true, deltaY: -100 * Math.log(2) });
  close(view.map.width, before.width * 2);
  close(view.map.left, 140 + (after.left - 140) * 2);
  close(view.map.top, 120 + (after.top - 120) * 2);
});

test('Safari gesture scale is cumulative and simultaneous wheel events do not double-zoom', () => {
  const { send, view, drawing } = mountRadar({ touchScreen: true });
  drawing.tool = 'pan';
  const start = view.map.width;
  send('gesturestart', 80, 85, 1, { scale: 1 });
  send('gesturechange', 80, 85, 1, { scale: 1.4 });
  send('wheel', 80, 85, 1, { ctrlKey: true, deltaY: -40 });
  send('gesturechange', 80, 85, 1, { scale: 2 });
  close(view.map.width, start * 2);
  send('gesturechange', 80, 85, 1, { scale: 1.25 });
  send('gestureend', 80, 85);
  close(view.map.width, start * 1.25);
  const after = view.map;
  send('wheel', 80, 85, 1, { deltaY: 18 });
  close(view.map.top, after.top - 18);
});
