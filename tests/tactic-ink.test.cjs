const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const code = fs.readFileSync(require.resolve('../web/tactic-ink.js'), 'utf8');
const origin = {x: 0, y: 0};
const color = '#6dd8cf';

function fixture() {
  const window = {ReplayIcons: {draw(ctx, name) { ctx.icon(name); }}};
  vm.runInNewContext(code, {window});
  const changes = [];
  const ink = window.TacticInk.create({onChange: () => changes.push(ink.hasMarks)});
  ink.setScope('replay-a');
  function paint(scale = 1) {
    const calls = [];
    const ctx = new Proxy({}, {
      get: (target, key) => target[key] ?? ((...args) => calls.push([key, ...args]))
    });
    ink.draw(ctx, {left: 15, top: -40, scale});
    return {calls, ctx};
  }
  return {ink, changes, paint};
}

test('a path follows the map transform, with CSS-sized lines and independent arrowheads', () => {
  for (const tool of ['pen', 'arrow', 'line', 'straight-arrow']) {
    const {ink, paint} = fixture();
    ink.begin(tool, color, origin, 2);
    ink.move({x: 10, y: 12}, 2);
    assert.ok(paint(2).calls.some(([name]) => name === 'stroke'));
    assert.equal(ink.canUndo, false);
    ink.end({x: 30, y: 40}, 2);
    for (const scale of [.5, 2]) {
      const {calls, ctx} = paint(scale);
      assert.deepEqual(calls.slice(1, 3), [['translate', 15, -40], ['scale', scale, scale]]);
      assert.equal(ctx.lineWidth * scale, 3);
      assert.equal(ctx.strokeStyle, color);
      const lines = calls.filter(([name]) => name === 'lineTo');
      const freehand = tool === 'pen' || tool === 'arrow';
      if (freehand) assert.deepEqual(lines[0], ['lineTo', 10, 12]);
      assert.deepEqual(lines[Number(freehand)], ['lineTo', 30, 40]);
      assert.equal(lines.length, 1 + Number(freehand) + (tool.endsWith('arrow') ? 2 : 0));
    }
  }
});

test('dragging a badge moves its preview, then stamps it once at release', () => {
  for (const tool of ['smoke', 'flash', 'molotov', 'incendiary', 'he', 'decoy', 'fight', 'death']) {
    const {ink, paint} = fixture();
    ink.begin(tool, color, origin, 1);
    ink.move({x: 5, y: 6});
    assert.deepEqual(paint().calls.filter(([name]) => name === 'translate').at(-1), ['translate', 5, 6]);
    ink.end({x: 7, y: 8});
    const {calls} = paint(4);
    assert.deepEqual(calls.filter(([name]) => name === 'translate').at(-1), ['translate', 7, 8]);
    assert.deepEqual(calls.filter(([name]) => name === 'scale')[1], ['scale', .25, .25]);
    if (tool === 'fight') assert.equal(calls.filter(([name]) => name === 'rotate').length, 2);
    else if (tool === 'death') assert.equal(calls.filter(([name]) => name === 'arc').length, 4);
    else assert.deepEqual(calls.filter(([name]) => name === 'icon'), [['icon', tool]]);
    ink.undo();
    assert.equal(ink.hasMarks, false);
  }
});

test('an eraser sweep crosses whole strokes between pointer events as a single undoable edit', () => {
  const {ink, paint} = fixture();
  for (const y of [50, 100]) {
    ink.begin('line', color, {x: 0, y});
    ink.end({x: 120, y});
  }
  const start = {x: 60, y: 0}, end = {x: 60, y: 160};
  ink.begin('erase', color, start);
  ink.move(end);
  assert.equal(paint().calls.some(([key]) => key === 'lineTo'), false);
  ink.cancel();
  assert.equal(paint().calls.filter(([key]) => key === 'lineTo').length, 2);
  ink.begin('erase', color, start);
  ink.end(end);
  assert.equal(ink.hasMarks, false);
  ink.undo();
  assert.equal(paint().calls.filter(([key]) => key === 'lineTo').length, 2);
  ink.redo();
  assert.equal(ink.hasMarks, false);
});

test('eraser uses display pixels and a missed erase preserves redo', () => {
  const {ink} = fixture();
  ink.begin('smoke', color, origin);
  ink.end(origin);
  ink.clear();
  ink.undo();
  const nearby = {x: 15, y: 0};
  ink.begin('erase', color, nearby, 2);
  ink.end(nearby, 2);
  assert.ok(ink.hasMarks && ink.canRedo);
  ink.begin('erase', color, nearby, 1);
  ink.end(nearby, 1);
  assert.ok(!ink.hasMarks && !ink.canRedo);
});

test('map and replay histories are independent and a cancelled stroke never crosses scopes', () => {
  const {ink, changes, paint} = fixture();
  ink.begin('pen', color, origin);
  ink.setScope('replay-a');
  ink.end(origin);
  ink.clear();
  assert.deepEqual(changes, [false, true, false]);
  ink.undo();
  ink.begin('arrow', color, origin);
  ink.move({x: 60, y: 20});
  ink.setScope('empty-map');
  assert.equal(ink.end(origin), false);
  assert.ok(!ink.canUndo && !ink.canRedo && !ink.hasMarks);
  ink.begin('flash', color, origin);
  ink.end(origin);
  ink.setScope('replay-a');
  assert.ok(ink.hasMarks && ink.canRedo);
  assert.equal(paint().calls.some(([key]) => key === 'lineTo' || key === 'icon'), false);
  ink.redo();
  assert.equal(ink.hasMarks, false);
  ink.setScope('empty-map');
  assert.deepEqual(paint().calls.find(([key]) => key === 'icon'), ['icon', 'flash']);
});
