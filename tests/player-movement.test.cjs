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

function mountPhoneRadar({ window, document }, state, ctx, onSelect) {
  vm.runInNewContext(source('map-gestures.js'), { window });
  vm.runInNewContext(source('radar.js'), { window, document });
  const canvas = new Element();
  canvas.parentElement = new Element();
  canvas.getContext = () => ctx;
  canvas.getBoundingClientRect = () => ({ left: 0, top: 0, width: 320, height: 350 });
  const events = new Map();
  canvas.addEventListener = (name, fn) => events.set(name, fn);
  canvas.setPointerCapture = () => {};
  canvas.hasPointerCapture = () => false;
  const radar = window.ReplayRadar.create({ canvas, getState: () => state, onSelect });
  return { radar, events };
}

test('radar draws movement from the active sample on a phone even with names and weapons hidden', () => {
  const fixture = page();
  const { window, get } = fixture;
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
  const players = ['a', 'b'].map((id, index) => ({
    id, name: id.toUpperCase(), team: index + 2, x: 2 + index, y: 2, z: 10, yaw: 0, hp: 100, alive: true
  }));
  const frame = (t, modes) => ({ t, round: 1, players: players.map((p, i) => ({ ...p, movement: modes[i] })) });
  const state = {
    data: { frames: [frame(0, ['run', 'walk']), frame(0.5, ['idle', 'air'])] },
    images: {}, players: new Map(), slots: new Map([['a', 1], ['b', 2]]), t: 0.4, frameIndex: 0
  };
  const {radar} = mountPhoneRadar(fixture, state, ctx);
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

function playerLabels(players) {
  const fixture = page(), operations = [], selected = [], saved = [];
  fixture.window.devicePixelRatio = 2;
  let pill, tx = 0, ty = 0;
  const ctx = new Proxy({
    globalAlpha: 1,
    save() { saved.push([this.globalAlpha, tx, ty]); },
    restore() { [this.globalAlpha, tx, ty] = saved.pop(); },
    translate(x, y) { tx += x; ty += y; },
    measureText: value => ({ width: value.length * 5 }),
    fillText(value, x, y) { operations.push({ type: 'text', value, x, y, alpha: this.globalAlpha }); },
    beginPath() { pill = null; },
    roundRect(x, y, w, h) { pill = {x,y,w,h}; },
    fill() { if (pill) operations.push({type:'pill', ...pill, alpha:this.globalAlpha}); },
    arc(x, y, radius, start, end) {
      if (x === 0 && y === 0 && end - start === 2 * Math.PI) {
        operations.push({ type:'dot', x:tx, y:ty, color:this.fillStyle, alpha:this.globalAlpha });
      }
    }
  }, { get: (target, key) => target[key] ?? (() => {}) });
  fixture.window.ReplayIcons = {
    draw(context, value, x, y, w, h) {
      operations.push({ type:'weapon', value, x, y, w, h, alpha:context.globalAlpha });
    }
  };
  const state = {
    bounds:{x:0, y:1024, scale:1}, images:{}, t:0, frameIndex:0,
    players:new Map(), slots:new Map(players.map((p,i) => [p.id, i+1])),
    data:{frames:[{t:0, round:1, players:players.map(p => ({alive:true, hp:100, team:3, ...p}))}]}
  };
  const { radar, events } = mountPhoneRadar(fixture, state, ctx, id => selected.push(id));
  radar.resize();
  function draw(names, weapons) {
    fixture.get('show-names').checked = names;
    fixture.get('map-guns').checked = weapons;
    operations.length = 0;
    radar.draw();
    return { text:operations.filter(op => op.type === 'text'), guns:operations.filter(op => op.type === 'weapon'),
      pills:operations.filter(op => op.type === 'pill'),
      dots:operations.filter(op => op.type === 'dot') };
  }
  function click(x,y) {
    const e = {clientX:x, clientY:y, button:0, pointerId:1};
    events.get('pointerdown')(e);
    events.get('pointerup')(e);
    return selected.at(-1);
  }
  return { draw, click, state, get:fixture.get,
    hover:(x,y) => events.get('pointermove')({clientX:x,clientY:y}),
    zoom:() => events.get('keydown')({key:'+',preventDefault(){}}) };
}

test('radar stacks the translucent weapon above the name without adding their widths or dimming the dot', () => {
  const { draw } = playerLabels([{id:'a',name:'Alice',weapon:'AWP',x:512,y:512}]);
  const names = draw(true,false), guns = draw(false,true), both = draw(true,true), hidden = draw(false,false);
  assert.deepEqual(names.text.map(p => p.value), ['Alice']);
  assert.equal(names.guns.length, 0);
  assert.deepEqual(guns.guns.map(p => p.value), ['AWP']);
  assert.equal(guns.text.length, 0);
  assert.equal(guns.pills.length, 0, 'a weapon by itself needs no nameplate');
  assert.equal(hidden.text.length + hidden.guns.length, 0);
  const [label] = both.text, [gun] = both.guns, [pill] = both.pills, [dot] = both.dots;
  assert.ok(gun.y + gun.h / 2 < label.y, 'the silhouette sits above the name');
  assert.ok(gun.y < pill.y && pill.y <= label.y && label.y <= pill.y + pill.h, 'only the name has a background');
  assert.equal(gun.x, dot.x);
  assert.equal(label.x, dot.x);
  assert.ok(pill.y + pill.h < dot.y);
  assert.equal(names.text[0].y, label.y, 'toggling weapons preserves the name row');
  assert.equal(guns.guns[0].y, gun.y, 'toggling names preserves the weapon row');
  for (const part of [label, gun, pill]) assert.ok(part.alpha > 0 && part.alpha < 1);
  assert.ok(both.dots.length && both.dots.every(p => p.alpha === 1));
});

test('players crossing and overlapping keep both rows fixed to their own moving marker', () => {
  const alice = {id:'a',name:'Alice',weapon:'AWP',x:300,y:512,team:3,hp:100,alive:true};
  const bob = {id:'b',name:'Bob',weapon:'AK',x:700,y:512,team:2,hp:100,alive:true};
  const {draw,state,get,hover,zoom} = playerLabels([alice,bob]);
  get('show-movement').checked = true;
  // The players meet at the middle sample. Their array order changes between samples.
  state.data.frames = [
    {t:0,round:1,players:[alice,bob]},
    {t:.5,round:1,players:[{...bob,x:500},{...alice,x:500}]},
    {t:1,round:1,players:[{...alice,x:700,movement:'run'},{...bob,x:300}]}
  ];
  function positionForAlice() {
    const {text,guns,dots} = draw(true,true);
    const dot = dots.find(d => d.color === '#529fe8');
    const label = text.find(t => t.value === 'Alice'), gun = guns.find(g => g.value === 'AWP');
    assert.equal(label.x, dot.x);
    assert.equal(gun.x, dot.x);
    return {dot, label, nameOffset:label.y-dot.y, gunOffset:gun.y-dot.y};
  }
  const first = positionForAlice();
  const positions = [];
  for (const t of [.2,.45,.49,.5,.51,.55,.8,1]) {
    state.t = t;
    state.frameIndex = state.data.frames.findLastIndex(frame => frame.t <= t);
    const now = positionForAlice();
    assert.equal(now.nameOffset, first.nameOffset);
    assert.equal(now.gunOffset, first.gunOffset);
    positions.push(now.dot.x);
  }
  assert.ok(positions.every((x,i) => i===0 || x>positions[i-1]), 'marker moves during interpolation');
  state.selectedId='a';
  const end=positionForAlice();
  hover(end.label.x,end.label.y);
  zoom();
  const zoomed=positionForAlice();
  assert.equal(zoomed.nameOffset,first.nameOffset);
  assert.equal(zoomed.gunOffset,first.gunOffset);
});

test('labels at the phone edge keep their offsets even when the canvas clips them', () => {
  const {state,draw}=playerLabels([{id:'a',name:'Alice',weapon:'AWP',x:512,y:512}]);
  const center=draw(true,true);
  Object.assign(state.data.frames[0].players[0],{x:-18,y:1090});
  const edge=draw(true,true);
  const [dot]=edge.dots, [label]=edge.text, [gun]=edge.guns;
  assert.ok(dot.x>0 && dot.y>0);
  assert.ok(edge.pills[0].x<0 && gun.y<0);
  assert.equal(label.x,dot.x);
  assert.equal(gun.x,dot.x);
  assert.ok(Math.abs((label.y-dot.y)-(center.text[0].y-center.dots[0].y))<1e-8);
  assert.ok(Math.abs((gun.y-dot.y)-(center.guns[0].y-center.dots[0].y))<1e-8);
});

test('coincident players draw and select the same top name and weapon across frames', () => {
  const players=['A','B','C','D','E'].map(id => ({id,name:'Player'+id,weapon:'weapon-'+id,x:512,y:512}));
  const {state,draw,click}=playerLabels(players);
  for(let i=0;i<2;i++) {
    const {text,guns}=draw(true,true);
    assert.deepEqual(text.map(t=>t.value),players.map(p=>p.name));
    assert.deepEqual(guns.map(g=>g.value),players.map(p=>p.weapon));
    assert.ok(text.every(t=>t.x===text[0].x && t.y===text[0].y));
    assert.ok(guns.every(g=>g.x===guns[0].x && g.y===guns[0].y));
    assert.equal(click(text[0].x,text[0].y),'E');
    assert.equal(click(guns[0].x,guns[0].y),'E');
    state.data.frames[0].players.reverse();
    state.selectedId='A';
  }
});

test('a short name leaves the wider name below it selectable', () => {
  const { draw, click } = playerLabels([
    { id: 'lower', name: 'LongerPlayer', weapon: 'AWP', x: 512, y: 512 },
    { id: 'upper', name: 'I', weapon: 'AK', x: 512, y: 512 }
  ]);
  const { pills, guns, text } = draw(true, true);
  const [lower, upper] = pills;
  const visibleSide = upper.x + upper.w + 1;
  assert.ok(visibleSide < lower.x + lower.w);
  assert.ok(visibleSide < guns[1].x + guns[1].w / 2);
  assert.equal(click(visibleSide, text[0].y), 'lower');
  assert.equal(click(text[1].x, text[1].y), 'upper');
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
