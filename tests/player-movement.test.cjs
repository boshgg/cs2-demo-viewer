const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const source = name => fs.readFileSync(require.resolve('../web/' + name), 'utf8');
const english = require('../web/locales/replay.en.json');

class Element {
  children = [];
  textContent = '';
  hidden = false;
  style = { setProperty() {} };
  classList = { toggle() {} };
  append(...nodes) { this.children.push(...nodes); }
  replaceChildren(...nodes) { this.children = nodes; }
  setAttribute(key, value) { this[key] = value; }
  addEventListener() {}
}

function page() {
  const elements = new Map();
  const get = id => {
    if (!elements.has(id)) elements.set(id, new Element());
    return elements.get(id);
  };
  get('round-clock').parentElement = new Element();
  const document = {
    getElementById: get, createElement: () => new Element(),
    addEventListener() {}, querySelectorAll: () => []
  };
  const window = {};
  for (const name of ['player-movement.js', 'review.js']) vm.runInNewContext(source(name), { document, window });
  return { window, document, get };
}

test('shared movement labels cover both locales and exclude absent, dead and disconnected players', () => {
  const { label } = page().window.ReplayMovement;
  for (const [movement, zh, en] of [
    ['run', '跑步', 'Run'], ['walk', '静步', 'Walk'], ['idle', '静止', 'Still'],
    ['crouch', '蹲行', 'Crouch walk'], ['air', '空中', 'Airborne']
  ]) {
    assert.equal(label({ alive: true, movement }), zh);
    assert.equal(english[zh], en);
  }
  for (const player of [null, {}, { movement: 'unknown' }, { movement: 'toString' },
    { alive: false, movement: 'run' }, { connected: false, movement: 'walk' }]) {
    assert.equal(label(player), '');
  }
});

test('ripples stay centered, follow replay time and distinguish speed and posture', () => {
  const { effect, draw } = page().window.ReplayMovement;
  assert.equal(effect({ movement: 'idle', crouching: true }), 'crouch');
  assert.equal(effect({ movement: 'air', crouching: true }), 'air');
  assert.equal(effect({ movement: 'idle' }), '');
  assert.equal(effect({ movement: 'walk', alive: false }), '');
  assert.equal(effect({ movement: 'run', connected: false }), '');
  function sample(mode, t, still) {
    const rings = [];
    const ctx = new Proxy({
      globalAlpha: 1,
      arc(x, y, radius) {
        assert.equal(x, 47);
        assert.equal(y, 61);
        rings.push({ radius, color: this.strokeStyle });
      }
    }, { get: (target, key) => target[key] ?? (() => {}) });
    draw(ctx, 47, 61, 5, mode, t, still);
    return rings;
  }
  const rates = [];
  const reaches = [];
  const colors = new Set();
  for (const mode of ['crouch', 'walk', 'run']) {
    let resets = 0, maxRadius = 0, previous = 0;
    for (let i = 0; i <= 500; i++) {
      const rings = sample(mode, i / 30, false);
      const radius = Math.max(...rings.map(ring => ring.radius));
      if (radius < previous - .5) resets++;
      previous = radius;
      maxRadius = Math.max(maxRadius, radius);
      for (const ring of rings) colors.add(ring.color);
    }
    rates.push(resets);
    reaches.push(maxRadius);
    assert.deepEqual(sample(mode, .28, true), sample(mode, .81, true));
  }
  assert.ok(rates[2] > rates[1] && rates[1] > rates[0] && rates[0] > 0);
  assert.ok(reaches[2] > reaches[1] && reaches[1] > reaches[0]);
  assert.equal(colors.size, 3);
  assert.deepEqual(sample('idle', .5, false), []);
});

test('radar draws movement from the active sample on a phone even with names and weapons hidden', () => {
  const { window, document, get } = page();
  for (const name of ['labels.js', 'radar.js']) vm.runInNewContext(source(name), { window, document });
  const drawn = [];
  const effects = [];
  const drawEffect = window.ReplayMovement.draw;
  window.ReplayMovement.draw = (ctx, x, y, radius, movement, time, reducedMotion) => {
    if (movement && movement !== 'idle') effects.push([movement, time]);
    return drawEffect(ctx, x, y, radius, movement, time, reducedMotion);
  };
  const ctx = new Proxy({
    globalAlpha: 1,
    measureText: value => ({ width: value.length * 10 }),
    fillText: value => drawn.push(value)
  }, { get: (target, key) => target[key] ?? (() => {}) });
  const canvas = new Element();
  canvas.parentElement = new Element();
  canvas.getContext = () => ctx;
  canvas.getBoundingClientRect = () => ({ width: 320, height: 350 });
  const players = ['a', 'b'].map((id, index) => ({
    id, name: id.toUpperCase(), team: index + 2, x: 2 + index, y: 2, z: 10, yaw: 0, hp: 100, alive: true
  }));
  const frame = (t, modes) => ({ t, round: 1, players: players.map((p, i) => ({ ...p, movement: modes[i] })) });
  const state = {
    data: { frames: [frame(0, ['run', 'walk']), frame(0.5, ['idle', 'air'])] },
    images: {}, players: new Map(), slots: new Map([['a', 1], ['b', 2]]), t: 0.4, frameIndex: 0
  };
  const radar = window.ReplayRadar.create({ canvas, getState: () => state });
  get('show-movement').checked = true;
  radar.resize();
  assert.deepEqual(drawn, []);
  assert.deepEqual(effects.splice(0), [['run', 0.4], ['walk', 0.4]]);
  state.t = 0.5;
  state.frameIndex = 1;
  radar.draw();
  assert.deepEqual(drawn, []);
  assert.deepEqual(effects.splice(0), [['air', 0.5]]);
  state.t = 0.4;
  state.frameIndex = 0;
  radar.draw();
  assert.deepEqual(effects.splice(0), [['run', 0.4], ['walk', 0.4]]);
  get('show-movement').checked = false;
  radar.draw();
  assert.deepEqual(drawn, []);
  assert.deepEqual(effects, []);
});

test('roster describes movement to screen readers while the visible details only show match information', () => {
  const { window, get } = page();
  const player = { id: 'a', team: 3, alive: true, name: 'Alice' };
  const other = { id: 'b', team: 2, alive: true, name: 'Bob', movement: 'walk' };
  const data = { movementVersion: 1 };
  const render = (time, change, demo = data) => window.ReplayReview.render({
    data: demo, time, frame: { players: [{ ...player, ...change }, other] }, selectedId: 'a'
  });
  const description = team => {
    const row = get('roster-' + team).children[0];
    return row.children[0].children.find(node => node.id === row['aria-describedby'] && node.hidden);
  };
  const detail = () => get('player-detail').children.find(node => node.className === 'detail-status')?.textContent;
  const legacyHelp = () => get('player-detail').children.some(node => node.textContent.includes('重新解析'));
  render(2.25, { movement: 'run' });
  const originalDescription = description('ct');
  assert.equal(originalDescription.textContent, '跑步');
  assert.equal(description('t').textContent, '静步');
  assert.equal(detail(), undefined);
  render(2.50, { movement: 'walk' });
  assert.equal(description('ct'), originalDescription);
  assert.equal(description('ct').textContent, '静步');
  assert.equal(detail(), undefined);
  render(2.25, { movement: 'run' });
  assert.equal(description('ct').textContent, '跑步');
  assert.equal(detail(), undefined);
  render(2.75, { alive: false, movement: 'walk' });
  assert.equal(description('ct').textContent, '');
  assert.equal(detail(), '已阵亡');
  render(2.90, { scoped: true });
  assert.equal(detail(), '开镜');
  assert.equal(legacyHelp(), false);
  render(2.90, {}, {});
  assert.equal(description('ct').textContent, '');
  assert.equal(detail(), undefined);
  assert.equal(legacyHelp(), true);
});
