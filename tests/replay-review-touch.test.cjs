const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const source = fs.readFileSync(require.resolve('../web/review.js'), 'utf8');

class Element {
  constructor(tag) { this.tag = tag; }
  listeners = {};
  children = [];
  style = { setProperty() {} };
  classList = { toggle() {} };
  append(...items) {
    for (const child of items) { this.children.push(child); child.parentElement = this; }
  }
  replaceChildren(...items) { this.children = []; this.append(...items); }
  contains(target) { return target === this || this.children.some(child => child.contains(target)); }
  closest(tag) { return tag === this.tag ? this : this.parentElement?.closest(tag); }
  setAttribute(name, value) { this[name] = value; }
  addEventListener(name, fn) { (this.listeners[name] ||= []).push(fn); }
  fire(name, event = {}) { for (const fn of this.listeners[name] || []) fn(event); }
}

function setup() {
  const nodes = {}, calls = [], timers = [];
  const get = id => nodes[id] ||= new Element();
  const document = Object.assign(new Element(), {
    getElementById: get, createElement: tag => new Element(tag), querySelectorAll: () => []
  });
  const window = Object.assign(new Element(), {
    ReplayTouch: { enabled: true }, ReplayMovement: { label: () => '' },
    ReplayIcons: { element: () => new Element() }
  });
  get('round-clock').parentElement = new Element();
  get('utility-filter').value = 'all';
  vm.runInNewContext(source, { window, document, setTimeout: (fn, ms) => timers.push({ fn, ms }) });
  const data = {
    events: [{ type: 'kill', t: 3, round: 1 }, { type: 'kill', t: 5, round: 1 }],
    utilities: [{ id: 'flash', type: 'flash', ownerId: 'a', start: 2, round: 1 }]
  };
  function render(time, changes) {
    window.ReplayReview.render({
      data, time, selectedId: 'a', round: { number: 1, start: 0, end: 10 },
      frame: { players: [{ id: 'a', name: 'Alice', team: 3, alive: true, ammo: 30 - time }] },
      onSelect: id => calls.push(id), onSeek: t => calls.push(t), ...changes
    });
  }
  render(4);
  function down(panel, target, pointerId = 1) {
    panel.fire('pointerdown', { pointerId, target, button: 0, pointerType: 'mouse' });
  }
  function click(target) {
    target.closest('button').fire('click', { target });
    document.fire('click', { target });
  }
  return { document, window, get, render, down, click, calls, timers };
}

test('a mouse-emulated touch preserves the roster button until click and catches up to the latest frame', () => {
  const { get, down, document, render, click, calls, timers } = setup();
  const roster = get('roster-ct'), row = roster.children[0], name = row.children[0].children[1];
  down(roster, name);
  render(5);
  assert.equal(roster.children[0], row);
  assert.equal(get('live-kill-feed').children.length, 2);
  document.fire('pointerup', { pointerId: 1 });
  render(6);
  assert.equal(roster.children[0], row);
  assert.ok(timers[0].ms >= 100);
  assert.deepEqual(calls, []);
  click(name);
  assert.deepEqual(calls, [null]);
  assert.notEqual(roster.children[0], row);
  const equipment = roster.children[0].children[1];
  assert.equal(equipment.children.find(node => node.className === 'player-ammo').textContent, '24');
});

test('detail, live kills and event controls stay clickable across updates and round changes', () => {
  for (const [id, button, expected] of [
    ['player-detail', node => node.children[0].children[2], null],
    ['live-kill-feed', node => node.children[0], 1.5],
    ['kill-feed', node => node.children[0], 1.5],
    ['utility-feed', node => node.children[0].children[1].children[0], 2]
  ]) {
    const { get, down, render, document, click, calls } = setup();
    const panel = get(id), target = button(panel);
    down(panel, target);
    render(12, { round: { number: 2, start: 10, end: 20 } });
    assert.ok(panel.contains(target), id);
    document.fire('pointerup', { pointerId: 1 });
    click(target);
    assert.deepEqual(calls, [expected], id);
    assert.ok(!panel.contains(target), id);
  }
});

test('cancel, blur, a missing click and demo replacement cannot leave stale controls', () => {
  const { get, down, render, document, window, timers, calls } = setup();
  const panel = get('roster-ct'), row = () => panel.children[0];
  for (const release of [
    () => document.fire('pointercancel', { pointerId: 1 }),
    () => window.fire('blur'),
    () => { document.fire('pointerup', { pointerId: 1 }); timers.pop().fn(); },
    () => render(6, { data: {} })
  ]) {
    const button = row();
    down(panel, button);
    render(5);
    document.fire('pointercancel', { pointerId: 2 });
    assert.equal(row(), button);
    release();
    assert.notEqual(row(), button);
    render(4);
  }
  assert.deepEqual(calls, []);
});

test('a previous release timer cannot interrupt a second tap and desktop updates remain immediate', () => {
  const { get, down, render, document, window, timers } = setup();
  const panel = get('roster-ct'), button = panel.children[0];
  down(panel, button);
  document.fire('pointerup', { pointerId: 1 });
  down(panel, button);
  timers[0].fn();
  render(5);
  assert.equal(panel.children[0], button);
  document.fire('pointercancel', { pointerId: 1 });
  window.ReplayTouch.enabled = false;
  const current = panel.children[0];
  down(panel, current);
  render(6);
  assert.notEqual(panel.children[0], current);
});
