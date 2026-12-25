const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const source = fs.readFileSync(require.resolve('../web/radar.js'), 'utf8');

function mountRadar({ board = true, touchMode = false } = {}) {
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
    open: true, tool: 'pen', color: '#66dacc',
    syncScope(active, floor) { assert.equal(active, state); view.floor = floor; },
    ink: {
      begin(tool, color, point, scale) { calls.push({ name: 'begin', tool, color, point, scale }); },
      move(point, scale) { calls.push({ name: 'move', point, scale }); },
      end(point, scale) { calls.push({ name: 'end', point, scale }); },
      cancel() { calls.push({ name: 'cancel' }); },
      draw(context, tr) { assert.equal(context, ctx); view.transform = tr; }
    }
  };
  const window = { devicePixelRatio: 2, ReplayTouch: { enabled: touchMode } };
  vm.runInNewContext(source, { window, document });
  const radar = window.ReplayRadar.create({
    canvas, getState: () => state, drawing,
    onSelect: id => selected.push(id), onUtilitySelect: () => assert.fail('Unexpected utility selection')
  });
  radar.resize();
  calls.length = 0;
  function send(type, x, y, pointerId = 1, extra = {}) {
    if (type === 'lostpointercapture' || type === 'pointercancel') captured.delete(pointerId);
    const pointer = type.startsWith('pointer') || type === 'lostpointercapture';
    let prevented = false;
    events.get(type)({
      ...(pointer ? { pointerId, isPrimary: pointerId === 1, pointerType: 'touch' } : {}),
      clientX: rect.left + x, clientY: rect.top + y, button: 0,
      preventDefault() { prevented = true; }, deltaY: -330, deltaX: 0, deltaMode: 0, ...extra
    });
    return prevented;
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
  send('pointerdown', 85, 115);
  send('pointerdown', 185, 115, 2);
  send('pointermove', 245, 115, 2);
  send('pointerup', 245, 115, 2);
  send('pointerup', 85, 115);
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

for (const board of [true, false]) {
  const mode = board ? 'board' : 'replay';
  test(mode + ' pans with one finger, scales at the moving midpoint, then resumes dragging without a jump', () => {
    const { view, send, drawing, calls, captured, selected } = mountRadar({ board });
    drawing.tool = 'pan';
    const start = view.map;
    send('pointerdown', 100, 90);
    send('pointermove', 100, 130);
    close(view.map.width, start.width);
    close(view.map.top, start.top + 40);
    close(view.map.left, start.left);

    const before = view.map;
    send('pointerdown', 160, 210, 2);
    send('pointermove', 90, 120);
    send('pointermove', 210, 280, 2);
    // Separation doubles from 100 to 200 while the midpoint goes (130,170) -> (150,200).
    const zoomed = view.map;
    close(zoomed.width, before.width * 2);
    close(zoomed.height, before.height * 2);
    close(zoomed.left + (130 - before.left) * 2, 150);
    close(zoomed.top + (170 - before.top) * 2, 200);

    // Exercise both lift orders, including continuation with the non-primary touch.
    const [lift, keep] = board ? [[90, 120, 1], [210, 280, 2]] : [[210, 280, 2], [90, 120, 1]];
    send('pointerup', ...lift);
    send('lostpointercapture', ...lift);
    const [x, y, id] = keep;
    send('pointermove', x + 17, y - 12, id);
    send('pointerup', x + 17, y - 12, id);
    close(view.map.width, zoomed.width);
    close(view.map.left, zoomed.left + 17);
    close(view.map.top, zoomed.top - 12);
    assert.equal(captured.size, 0);
    assert.deepEqual(calls, []);
    assert.deepEqual(selected, []);
  });

  test(mode + ' drawing and stamping lock the map against extra touches, wheel and double click', () => {
    for (const tool of ['pen', 'straight-arrow', 'smoke']) {
      const { radar, view, send, drawing, calls, selected } = mountRadar({ board });
      drawing.tool = tool;
      const start = view.map;
      send('pointerdown', 95, 130);
      send('pointerdown', 175, 130, 2);
      send('pointermove', 275, 180, 2);
      send('pointermove', 80, 145);
      send('pointerup', 275, 180, 2);
      send('pointerup', 80, 145);
      assert.deepEqual(calls.map(c => c.name), ['begin', 'move', 'end']);
      assert.equal(calls[0].tool, tool);
      checkProjection(view, calls[0], 95, 130);
      checkProjection(view, calls[2], 80, 145);
      assert.deepEqual(view.map, start, tool);
      assert.deepEqual(selected, []);
      send('dblclick', 80, 145);
      send('wheel', 80, 145);
      radar.draw();
      assert.deepEqual(view.map, start, tool);
    }
  });
}

test('multi-touch never selects a player and cancelled gestures release the map for the next tap', () => {
  for (const finish of ['pointerup', 'pointercancel', 'lostpointercapture']) {
    const { rect, drawing, send, captured, selected } = mountRadar({ board: false });
    drawing.tool = 'pan';
    const x = rect.width / 2, y = rect.height / 2;
    send('pointerdown', x, y);
    send('pointerdown', x + 70, y, 2);
    send(finish, x + 70, y, 2);
    send('pointerup', x, y);
    assert.deepEqual(selected, [], finish);
    assert.equal(captured.size, 0);
    send('pointerdown', x, y);
    send('pointerup', x, y);
    assert.deepEqual(selected, ['alice']);
  }
});

test('scroll input pans in the drawing toolbar, Ctrl+wheel zooms, regular replay keeps wheel zoom', () => {
  const { drawing, view, send } = mountRadar({ board: false });
  drawing.tool = 'pan';
  const start = view.map;
  assert.ok(send('wheel', 105, 160, 1, {deltaX: 26, deltaY: -31}));
  close(view.map.width, start.width);
  close(view.map.left, start.left - 26);
  close(view.map.top, start.top + 31);
  const before = view.map;
  assert.ok(send('wheel', 105, 160, 1, {ctrlKey: true, deltaY: -20}));
  assert.ok(view.map.width > before.width);
  close((105 - view.map.left) / view.map.width, (105 - before.left) / before.width);
  close((160 - view.map.top) / view.map.height, (160 - before.top) / before.height);
  const zoomed = view.map.width;
  drawing.open = false;
  send('wheel', 105, 160);
  assert.ok(view.map.width > zoomed);
});

test('touch replay without drawing pans on scroll, ignores double tap zoom and pinches at the contact', () => {
  const { drawing, view, send } = mountRadar({ board: false, touchMode: true });
  drawing.tool = 'pan';
  drawing.open = false;
  const initial = view.map;
  send('wheel', 80, 140, 1, { deltaX: 14, deltaY: -27 });
  send('dblclick', 80, 140);
  close(view.map.width, initial.width);
  close(view.map.left, initial.left - 14);
  close(view.map.top, initial.top + 27);
  send('pointerdown', 40, 140);
  send('pointerdown', 120, 140, 2);
  send('pointermove', 160, 140, 2);
  close(view.map.width, initial.width * 1.5);
  send('pointerup', 40, 140);
  send('pointerup', 160, 140, 2);
  send('wheel', 80, 140, 1, { ctrlKey: true, deltaY: -10 });
  assert.ok(view.map.width > initial.width * 1.5);
});

test('touch replay taps the moving player seen on contact, tolerates jitter and never selects on drag', () => {
  for (const pointerType of ['touch', 'mouse']) {
    const { drawing, view, send, radar, state, selected } = mountRadar({ board: false, touchMode: true });
    drawing.open = false;
    drawing.tool = 'pan';
    const player = view.transform.point(state.data.frames[0].players[0]);
    const x = player.x + 16, y = player.y;
    const start = view.map;
    send('pointerdown', x, y, 1, {pointerType});
    state.data.frames[0].players[0].x -= 500;
    radar.draw();
    send('pointermove', x + 6, y, 1, {pointerType});
    send('pointerup', x + 6, y, 1, {pointerType});
    close(view.map.left, start.left);
    assert.deepEqual(selected, ['alice']);
    send('pointerdown', x, y, 1, {pointerType});
    send('pointermove', x + 51, y, 1, {pointerType});
    send('pointerup', x + 51, y, 1, {pointerType});
    close(view.map.left, start.left + 51);
    send('pointerdown', x, y, 1, {pointerType});
    send('pointerup', x + 30, y, 1, {pointerType});
    assert.deepEqual(selected, ['alice']);
  }
});

test('Safari pinch uses cumulative scale only once and respects toolbar changes', () => {
  const { radar, drawing, view, send } = mountRadar();
  drawing.tool = 'pan';
  const initial = view.map;
  assert.ok(send('gesturestart', 80, 140));
  assert.ok(send('gesturechange', 80, 140, 1, {scale: 1.2}));
  close(view.map.width, initial.width * 1.2);
  send('gesturechange', 80, 140, 1, {scale: 2});
  send('wheel', 80, 140, 1, {ctrlKey: true});
  close(view.map.width, initial.width * 2);
  close(view.map.left, 80 - (80 - initial.left) * 2);
  assert.ok(send('gestureend', 80, 140));
  const zoomed = view.map;
  for (const tool of ['pen', 'line', 'arrow', 'straight-arrow', 'smoke', 'death', 'erase']) {
    drawing.tool = tool;
    radar.cancelPointer();
    assert.ok(send('wheel', 80, 140, 1, {ctrlKey: true}));
    assert.ok(send('gesturestart', 80, 140));
    assert.ok(send('gesturechange', 80, 140, 1, {scale: 2}));
    assert.ok(send('gestureend', 80, 140));
    send('keydown', 80, 140, 1, {key:'0'});
    radar.zoomAt(1.3);
    radar.draw();
    assert.deepEqual(view.map, zoomed);
  }
});

test('switching away from Pan releases both contacts and ignores stale input', () => {
  const { radar, drawing, view, send, captured, calls } = mountRadar();
  drawing.tool = 'pan';
  send('pointerdown', 85, 100);
  send('pointerdown', 190, 100, 2);
  send('pointermove', 220, 100, 2);
  const before = view.map;
  drawing.tool = 'pen';
  radar.cancelPointer();
  assert.equal(captured.size, 0);
  send('pointermove', 200, 230, 2);
  send('pointerup', 85, 100);
  send('pointerup', 200, 230, 2);
  send('pointerdown', 85, 100);
  send('pointerup', 105, 155);
  assert.deepEqual(calls.map(c => c.name), ['begin', 'end']);
  assert.deepEqual(view.map, before);
});
