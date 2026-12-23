const test = require('node:test');
const assert = require('node:assert/strict');
const query = require('../web/search-query.js');
const areas = require('../web/search-areas.js');
const { search } = require('../web/search-engine.js');
const manifest = require('../web/maps/manifest.json');

const demos = Object.keys(manifest).map((map) => ({
  id: map,
  map,
  players: [
    { id: '101', name: 'magixx' },
    { id: '102', name: 'KSCERATO' },
  ],
  teams: [{ name: 'Team Spirit', playerIds: ['101'] }],
}));
const demo = (map) => demos.find((d) => d.map === 'de_' + map);
const source = query.catalog(demos, areas, false);
const resolve = (s, d = demo('mirage'), catalog = source) => {
  const result = query.read(s, catalog, {}, false);
  assert.equal(result.complete, true, 'unparsed: ' + result.rest + ' in ' + s);
  return query.compile(result.tokens, d);
};

test('compose a flash, victim, origin, landing, clock and result in both languages', () => {
  const q = resolve('magixx flashes KSCERATO at Middle from Scaffolding at 1:55-1:25 win', demo('vertigo'));
  assert.deepEqual(q, {
    player: '101',
    utility: 'flash',
    target: '102',
    place: ['mid'],
    area: ['a-short'],
    start: 0,
    end: 30,
    outcome: 'win',
  });
  assert.deepEqual(
    resolve('magixx 闪到 KSCERATO 中路 从脚手架 0-30秒 获胜', demo('vertigo'), query.catalog(demos, areas, true)),
    q
  );
  assert.equal(resolve('magixx flashes Middle from Scaffolding'), null);
  assert.deepEqual(resolve('magixx flashes Middle then kills within 5s'), resolve('magixx 中路 闪光弹 5秒内击杀'));
  assert.deepEqual(resolve('烟雾弹 投掷点:VIP 落点:中路'), {
    utility: 'smoke',
    area: ['window'],
    landing: ['mid'],
  });
});
test('autocomplete is scoped, composes unfinished words, and keeps map-specific aliases', () => {
  const suggestions = query.suggest('MAGI', source, {}, false);
  const p = suggestions.find((c) => c.item.field === 'player');
  assert.equal(p.tokens.player.value, '101');
  const mid = query.suggest('flashes midd', source, p.tokens, false)[0];
  assert.deepEqual(query.compile(mid.tokens, demo('anubis')), { player: '101', utility: 'flash', place: ['mid'] });
  assert.equal(query.compile(mid.tokens, demo('nuke')), null);
  const from = query.suggest('from scaffol', source, mid.tokens, false)[0];
  assert.ok(query.compile(from.tokens, demo('vertigo')));
  assert.equal(query.compile(from.tokens, demo('dust2')), null);
  assert.equal(query.read('magixx unrecognized', source, {}, true).complete, false);
  assert.deepEqual(query.suggest('magixx unrecognized', source, {}, true), []);
  assert.equal(query.read('flashes from', source, {}, true).complete, false);
  assert.equal(query.read('1:75', source, {}, true).complete, false);
});
test('map, side, team, time, weapon and state vocabulary do not override each other', () => {
  assert.deepEqual(resolve('CT Middle'), { side: 3, place: ['mid'] });
  assert.deepEqual(resolve('Team Spirit AK 静步 第3回合 下包前 5-20秒'), {
    players: ['101'],
    weapon: 'AK-47',
    state: 'walk',
    round: 3,
    phase: 'pre',
    start: 5,
    end: 20,
  });
  assert.deepEqual(resolve('T M4 击杀 爆头'), { side: 2, weapon: ['M4A1', 'M4A4'], kind: 'kill', headshot: true });
  assert.deepEqual(resolve('R8 Revolver'), { weapon: 'R8 Revolver' });
  assert.deepEqual(resolve('沙鹰 下包后 空中'), { weapon: 'Desert Eagle', phase: 'post', state: 'air' });
  assert.deepEqual(resolve('荒漠迷城 CT deaths'), { kind: 'death', side: 3 });
  assert.equal(resolve('Ancient shots'), null);
  assert.equal(query.read('1:05-1:55 shots', source, {}, false).complete, false);
});
test('a duplicate nickname matches both IDs across recordings but never bypasses team filtering', () => {
  const other = {
    ...demo('dust2'),
    players: [{ id: '201', name: 'magixx' }],
    teams: [{ name: 'Team Other', playerIds: ['201'] }],
  };
  const catalog = query.catalog([demo('mirage'), other], areas, false);
  assert.deepEqual(resolve('magixx flashes', other, catalog), { players: ['201'], utility: 'flash' });
  assert.equal(resolve('Team Spirit magixx', other, catalog), null);
  assert.deepEqual(resolve('magixx Team Other', other, catalog), { players: ['201'] });
  assert.deepEqual(resolve('KSCERATO flashes magixx', demo('mirage'), catalog), {
    player: '102',
    utility: 'flash',
    targets: ['101'],
  });
  assert.equal(resolve('magixx', other, catalog).players.length, 1);
});
test('same text on two selected maps uses independent world coordinates', () => {
  for (const [m, x, y] of [
    ['mirage', 449, 488],
    ['ancient', 483, 466],
  ]) {
    const d = demo(m),
      map = manifest[d.map];
    const pos = { x: map.posX + x * map.scale, y: map.posY - y * map.scale, z: 20 };
    const data = {
      ...d,
      rounds: [{ number: 1, start: 0, freezeEnd: 5, end: 56 }],
      events: [],
      utilities: [
        {
          ownerId: '101',
          id: 'u1',
          team: 3,
          type: 'flash',
          start: 16,
          detonate: 17,
          round: 1,
          throwObserved: true,
          detonated: true,
          ...pos,
        },
      ],
    };
    assert.equal(search(data, resolve('magixx flashes Middle at 1:55-1:25', d)).total, 1);
    assert.equal(search(data, resolve('magixx flashes Middle at 1:55-1:50', d)).total, 0);
  }
});

test('identically named rosters stay separate unless explicitly grouped', () => {
  const pair = [demo('mirage'), demo('dust2')].map((d, i) => ({
    ...d,
    teams: [{ id: 'roster:' + i, name: 'Roster 1', playerIds: ['101'] }],
  }));
  const catalog = query.catalog(pair, areas, true);
  assert.equal(catalog.team.length, 2);
  assert.notEqual(catalog.team[0].label, catalog.team[1].label);
  assert.equal(query.compile({ team: catalog.team[0] }, pair[1]), null);
  const merged = query.catalog(pair, areas, true, () => ({ key: 'alias:test', name: 'Renamed' }));
  for (const d of pair) assert.deepEqual(resolve('Renamed kills', d, merged), { players: ['101'], kind: 'kill' });
});

test('a completed flash query suggests observed origins and victims without another data request', () => {
  const d = {
    ...demo('mirage'),
    frames: [],
    utilities: [
      {
        ownerId: '101',
        type: 'flash',
        throwObserved: true,
        detonated: true,
        x: -475,
        y: -647,
        z: 25,
        path: [{ x: -1185, y: -547, z: 20 }],
        flashVictims: [{ id: '102', duration: 1 }],
      },
    ],
  };
  const catalog = query.catalog([d], areas, true);
  const suggestions = query.suggest('magixx flashes middle', catalog, {}, true);
  const picks = suggestions.map((option) => query.compile(option.tokens, d));
  assert.ok(picks.some((q) => q.area?.[0] === 'window'));
  assert.ok(picks.some((q) => q.target === '102'));
  assert.ok(picks.some((q) => q.afterKill === 5));
});
