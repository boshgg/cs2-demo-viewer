const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const read = name => fs.readFileSync(require.resolve('../web/' + name), 'utf8');
const turn = Math.PI * 2;
const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-6, `${a} != ${b}`);
const player = (id, yaw, extra = {}) => ({id, name:id, yaw, team:3, alive:true, hp:100, x:512, y:512, z:20, ...extra});

// Record painted geometry in CSS pixels. Accept either a rotated context or
// absolute arc angles, and ignore outlines and player-independent map paths.
function scene(players, width = 800) {
  const paints = [], saved = [], rings = [];
  let x = 0, y = 0, angle = 0, arc;
  const ctx = new Proxy({
    globalAlpha: 1,
    save() { saved.push([x, y, angle, this.globalAlpha, this.fillStyle]); },
    restore() { [x, y, angle, this.globalAlpha, this.fillStyle] = saved.pop(); },
    translate(dx, dy) { x += dx; y += dy; },
    rotate(a) { angle += a; },
    beginPath() { arc = null; },
    arc(cx, cy, r, start, end) {
      arc = {x:x + cx, y:y + cy, r, span:end - start, direction:angle + (start + end) / 2};
    },
    stroke() { if (arc?.span === turn) rings.push(arc.r); },
    fill() {
      if (!arc) return;
      const kind = arc.span < turn - 1e-6 ? 'cone' : 'circle';
      paints.push({...arc, kind, alpha:this.globalAlpha, color:this.fillStyle});
    },
    measureText: text => ({width: text.length * 5}),
    fillText() { paints.push({kind:'label'}); }
  }, {get:(o, k) => o[k] ?? (() => {})});
  const controls = {'show-aim':{checked:true}, 'show-names':{checked:true}, 'floor-select':{value:'upper'}};
  const document = {
    getElementById: id => controls[id] ??= {addEventListener() {}},
    createElement: () => ({getContext: () => ctx})
  };
  const window = {devicePixelRatio:2};
  vm.runInNewContext(read('player-movement.js'), {window});
  vm.runInNewContext(read('map-gestures.js'), {window});
  vm.runInNewContext(read('radar.js'), {window, document});
  const canvas = {
    parentElement:{append() {}}, style:{}, getContext:() => ctx,
    getBoundingClientRect:() => ({width, height:500}), setAttribute() {}, addEventListener() {}
  };
  const state = {
    map:{posX:0, posY:1024, scale:1, lowerMaxZ:0}, images:{},
    data:{frames:[{t:0, round:1, players}]}, players:new Map(), slots:new Map(),
    frameIndex:0, t:0
  };
  const radar = window.ReplayRadar.create({canvas, getState:() => state});
  function draw() {
    rings.length = paints.length = 0;
    radar.resize();
    assert.equal(saved.length, 0);
    const cones = paints.filter(p => p.kind === 'cone');
    const dots = paints.filter(p => p.kind === 'circle' && p.r > 2);
    return {cones, dots, paints:[...paints], rings:[...rings]};
  }
  return {draw, controls, state, radar};
}

test('aim draws a translucent team-colored fan behind each player on desktop and phone', () => {
  const players = [0, 90, 180, -90].map((yaw, i) => player(String(i), yaw, {x:200 + i*200, team:i % 2 ? 2 : 3}));
  for (const width of [800, 375]) {
    const {cones, dots, paints} = scene(players, width).draw();
    assert.equal(cones.length, players.length);
    assert.equal(dots.length, players.length);
    assert.ok(paints.slice(0, players.length).every(p => p.kind === 'cone'));
    assert.equal(paints.filter(p => p.kind === 'label').length, players.length);
    assert.notEqual(cones[0].color, cones[1].color);
    assert.equal(cones[0].color, cones[2].color);
    cones.forEach((cone, i) => {
      near(cone.x, dots[i].x);
      near(cone.y, dots[i].y);
      assert.ok(cone.r > 5 * dots[i].r && cone.span > .4 && cone.span < .9);
      assert.ok(cone.alpha > 0 && cone.alpha < 1);
      near(Math.cos(cone.direction + players[i].yaw * Math.PI / 180), 1);
    });
  }
});

test('overlap and selection keep all ten directions and do not resize the fans', () => {
  const players = Array.from({length:10}, (_, i) => player(String(i), i*36));
  const {draw, state} = scene([players[0]]);
  const single = draw().cones[0];
  state.data.frames[0].players = players;
  state.selectedId = '1';
  const {cones} = draw();
  assert.equal(cones.length, 10);
  cones.forEach((cone, i) => {
    near(cone.r, single.r);
    near(cone.span, single.span);
    near(Math.cos(cone.direction + i * turn / 10), 1);
  });
});

test('aim follows the interpolated dot, taking the short turn through 360° when rewinding too', () => {
  const {draw, state, radar} = scene([player('a', 350, {x:400})]);
  state.data.frames.push({t:1, round:1, players:[player('a', 10, {x:540})]});
  for (const t of [.25, .75, .5]) {
    state.t = t;
    const {cones:[cone], dots:[dot]} = draw();
    near(cone.x, dot.x);
    near(cone.y, dot.y);
    near(Math.cos(cone.direction + (20*t - 10) * Math.PI / 180), 1);
  }
  radar.zoomAt(2);
  const {cones:[cone], dots:[dot]} = draw();
  near(cone.x, dot.x);
  near(cone.y, dot.y);
});

test('dead, disconnected and unknown headings never produce a false aim direction', () => {
  const {draw} = scene([player('a', 0), player('b', 90, {alive:false}), player('c', 45, {connected:false}),
    player('d', undefined), player('e', NaN), player('f', null)]);
  const {cones} = draw();
  assert.equal(cones.length, 1);
  near(cones[0].direction, 0);
});

test('aim defaults on and can be switched off independently of names and movement', () => {
  const input = read('index.html').match(/<input\b[^>]*\bid="show-aim"[^>]*>/)?.[0];
  assert.match(input || '', /\bchecked\b/);
  const {draw, controls} = scene([player('a', 10, {movement:'walk'})]);
  controls['show-movement'] = {checked:true};
  controls['show-aim'].checked = false;
  const off = draw();
  assert.equal(off.cones.length, 0);
  assert.equal(off.dots.length, 1);
  assert.ok(off.paints.some(p => p.kind === 'label'));
  assert.ok(off.rings.some(r => r > off.dots[0].r));
  controls['show-movement'].checked = false;
  controls['show-names'].checked = false;
  controls['show-aim'].checked = true;
  assert.equal(draw().cones.length, 1);
});

test('the fan fades on the opposite floor and recovers when floors switch', () => {
  const {draw, controls, state} = scene([player('a', 10), player('b', 20, {z:-20})]);
  state.images.lower = {};
  const upper = draw().cones;
  controls['floor-select'].value = 'lower';
  const lower = draw().cones;
  assert.equal(upper.length, 2);
  assert.equal(lower.length, 2);
  assert.ok(upper[0].alpha > upper[1].alpha && lower[1].alpha > lower[0].alpha);
});
