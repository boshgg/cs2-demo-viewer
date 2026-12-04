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

test('radar draws movement from the active sample on a phone even with names and weapons hidden', () => {
  const { window, document, get } = page();
  for (const name of ['labels.js', 'radar.js']) vm.runInNewContext(source(name), { window, document });
  const drawn = [];
  const ctx = new Proxy({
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
  assert.deepEqual(drawn, ['1', '跑步', '2', '静步']);
  drawn.length = 0;
  state.t = 0.5;
  state.frameIndex = 1;
  radar.draw();
  assert.deepEqual(drawn, ['1', '静止', '2', '空中']);
  drawn.length = 0;
  get('show-movement').checked = false;
  radar.draw();
  assert.deepEqual(drawn, []);
});

test('roster and player details follow the current movement sample across playback and backwards seeking', () => {
  const { window, get } = page();
  const player = { id: 'a', team: 3, alive: true, name: 'Alice' };
  const other = { id: 'b', team: 2, alive: true, name: 'Bob', movement: 'walk' };
  const data = { movementVersion: 1 };
  const render = (time, change, demo = data) => window.ReplayReview.render({
    data: demo, time, frame: { players: [{ ...player, ...change }, other] }, selectedId: 'a'
  });
  const badge = team => get('roster-' + team).children[0].children[0].children.find(node => node.className === 'player-movement');
  const detail = () => get('player-detail').children.find(node => node.className === 'detail-status').textContent;
  const legacyHelp = () => get('player-detail').children.some(node => node.textContent.includes('重新解析'));
  render(2.25, { movement: 'run' });
  const originalBadge = badge('ct');
  assert.equal(originalBadge.textContent, '跑步');
  assert.equal(badge('t').textContent, '静步');
  assert.equal(detail(), '跑步');
  render(2.50, { movement: 'walk' });
  assert.equal(badge('ct'), originalBadge);
  assert.equal(badge('ct').textContent, '静步');
  assert.equal(detail(), '静步');
  render(2.25, { movement: 'run' });
  assert.equal(detail(), '跑步');
  render(2.75, { alive: false, movement: 'walk' });
  assert.equal(badge('ct').hidden, true);
  assert.equal(detail(), '已阵亡');
  render(2.90, {});
  assert.equal(detail(), '移动状态未知');
  assert.equal(legacyHelp(), false);
  render(2.90, {}, {});
  assert.equal(badge('ct').hidden, true);
  assert.equal(detail(), '移动状态未知');
  assert.equal(legacyHelp(), true);
});
