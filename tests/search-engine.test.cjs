const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

// Exercise the worker entry and isolate match semantics from callout edits.
const self = { SearchAreas: {
  locate(map, x, y, z) {
    if (map !== 'de_fixture') return null;
    return { id: z < 0 ? 'lower' : x < 0 ? 'origin' : 'mid' };
  }
} };
vm.runInNewContext(fs.readFileSync(require.resolve('../web/search-engine'), 'utf8'), { self });
const engine = self.MatchEngine;
const search = (d, q, options) => JSON.parse(JSON.stringify(engine.search(d, q, options)));
const a = '76561197960690195', b = '76561197960690196';
const source = { x: -100, y: 45, z: 50 }, dest = { x: 250, y: 125, z: 50 };
const frame = (t, changes = {}, round = 1) => ({
  t, round, ctName: round === 1 ? 'Alpha' : 'Beta', tName: round === 1 ? 'Beta' : 'Alpha',
  players: [
    { id: a, ...source, alive: true, connected: true, team: round === 1 ? 3 : 2, weapon: 'M4A1', movement: 'walk', ...changes },
    { id: b, ...dest, alive: true, connected: true, team: round === 1 ? 2 : 3, weapon: 'AK-47', movement: 'run' }
  ]
});
function fixture() {
  const kill = {
    type: 'kill', killerId: a, victimId: b, round: 1, t: 10, killerTeam: 3, victimTeam: 2,
    killerPos: source, victimPos: dest, weapon: 'M4A1', victimWeapon: 'AK-47', headshot: true
  };
  return {
    id: 'game', map: 'de_fixture', movementVersion: 1,
    players: [{ id: a, name: 'Alpha Player' }, { id: b, name: 'Beta Player' }],
    rounds: [
      { number: 1, start: 0, freezeEnd: 4, end: 15, endedAt: 12, winner: 3 },
      { number: 2, start: 15, freezeEnd: 20, end: 40, endedAt: 32, winner: 3 }
    ],
    frames: [frame(2), frame(4), frame(4.1), frame(5, { scoped: true }), frame(5.1), frame(9.9),
      frame(10, { flash: 1.2 }), frame(12.1), frame(20, { hasBomb: true }, 2)],
    events: [{ type: 'bomb_planted', round: 1, t: 10 }, kill],
    utilities: [{
      id: 'grenade-1', ownerId: a, team: 3, type: 'flash', round: 1, start: 5, throwObserved: true,
      path: [{ t: 5, ...source }], detonated: true, detonate: 7, ...dest, flashVictims: [{ id: b, duration: 2, time: 7 }]
    }],
    damage: [{ round: 1, t: 9.9, attackerTeam: 3, victimTeam: 2, attackerId: a, victimId: b,
      damage: 35, weapon: 'M4A1', attackerPos: source, victimPos: dest }],
    shots: [2, 9.7, 9.8, 10, 12.1].map(t => ({ t, round: 1, team: 3, playerId: a, weapon: 'M4A1', ...source }))
  };
}

test('throw filters combine origin, landing, victim, clock, state, winner and follow-up kill', () => {
  const d = fixture();
  const q = {
    utility: 'flash', player: a, target: b, area: ['lower', 'origin'], place: ['mid'], landing: ['mid'],
    state: 'scoped', team: 'alpha', side: 3, start: 1, end: 1, phase: 'pre', outcome: 'win', afterKill: 5
  };
  const { total, hits: [h] } = search(d, q);
  assert.equal(total, 1);
  assert.deepEqual([h.kind, h.name, h.targetName, h.t, h.elapsed, h.killTime, h.utilityId, h.area.id, h.landing.id],
    ['utility', 'Alpha Player', 'Beta Player', 5, 1, 10, 'grenade-1', 'origin', 'mid']);
  assert.equal(search(d, { ...q, afterKill: 4.99 }).total, 0);
  assert.equal(search(d, { ...q, targets: [a] }).total, 0);
  assert.equal(search(d, { ...q, area: ['mid'] }).total, 0);
  assert.equal(search(d, { ...q, place: ['origin'] }).total, 0);
  assert.equal(search(d, { ...q, kind: 'shot' }).total, 0);
  assert.equal(search(d, { ...q, outcome: 'loss' }).total, 0);
  assert.equal(search(d, { ...q, end: .99 }).total, 0);
  assert.equal(search(d, { ...q, start: 1.01 }).total, 0);
  assert.equal(search(d, { ...q, phase: 'post' }).total, 0);
  assert.deepEqual(search({ ...d, frames: [d.frames[0], d.frames[3], d.frames[4]], shots: null, damage: null }, q), search(d, q));
});

test('no invented flash victims, launch point, detonation or follow-up kill', () => {
  const d = fixture(), u = d.utilities[0];
  const q = { utility: 'flash' };
  d.events[1].killerId = b;
  assert.equal(search(d, { ...q, afterKill: 5 }).total, 0);
  u.flashVictims = [];
  assert.equal(search(d, { ...q, target: b }).total, 0);
  u.path[0].t = 5.26;
  assert.equal(search(d, { ...q, area: ['origin'] }).total, 0);
  assert.equal(search(d, { landing: ['mid'] }).total, 1);
  u.detonated = false;
  assert.equal(search(d, { landing: ['mid'] }).total, 0);
  u.throwObserved = false;
  assert.equal(search(d, q).total, 0);
});

test('kill and death use their own player, target, weapon, side, area and round result', () => {
  const d = fixture();
  const kill = search(d, { kind: 'kill', player: a, target: b, side: 3, weapon: ['M4A4', 'M4A1-S'], state: 'blind',
    outcome: 'win', headshot: true, start: 6, phase: 'post', place: ['origin'] });
  assert.equal(kill.total, 1);
  assert.deepEqual(kill.hits[0].states, ['walk', 'blind']);
  assert.equal(search(d, { kind: 'death', weapon: 'M4A1' }).total, 0);
  const death = search(d, { kind: 'death', player: b, target: a, side: 2, weapon: 'ak47', area: ['mid'], outcome: 'loss' });
  assert.equal(death.total, 1);
  assert.equal(death.hits[0].targetName, 'Alpha Player');
  assert.equal(death.hits[0].state, 'run');
  assert.equal(search(d, { kind: 'death', phase: 'pre' }).total, 0);
  delete d.events[1].victimWeapon;
  d.frames[6].players[1].alive = false;
  assert.equal(search(d, { kind: 'death', weapon: 'ak47' }).total, 1);
});

test('actual opposing firearm damage is separate from observed shots and utility damage', () => {
  const d = fixture(), damage = d.damage[0];
  d.damage.push({ ...damage, weapon: 'HE Grenade' }, { ...damage, t: 10, victimTeam: 3 }, { ...damage, t: 10, victimId: a });
  const fight = search(d, { kind: 'fight', target: b, weapon: 'M4A1-S', state: 'walk' });
  assert.equal(fight.total, 1);
  assert.equal(fight.hits[0].damage, 35);
  assert.equal(search(d, { kind: 'fight' }).total, 1);
  assert.equal(search(d, { kind: 'shot' }).total, 3);
  assert.equal(search(d, { kind: 'shot', target: b }).total, 0);
  d.damage = null;
  assert.equal(search(d, { kind: 'fight' }).total, 0);
  assert.equal(search(d, { kind: 'shot', state: 'walk' }).total, 1);
});

test('continuous position matches break on missing, dead or disconnected actor, another area, gaps and halves', () => {
  const d = fixture();
  d.frames = [frame(3.9), frame(4), frame(4.1), frame(4.2, { alive: false }), frame(4.3), frame(4.4, { x: 22 }),
    frame(4.5), frame(4.6, { connected: false }), frame(4.7), frame(5), frame(5.1), frame(20, { hasBomb: true }, 2)];
  const q = { kind: 'position', players: [a], area: ['origin'], team: 'ALPHA' };
  const { hits } = search(d, q);
  assert.deepEqual(hits.map(h => [h.t, h.endT]), [[4,4.1], [4.3,4.3], [4.5,4.5], [4.7,4.7], [5,5.1], [20,20]]);
  assert.equal(search(d, { ...q, round: 2, side: 2, state: 'bomb', outcome: 'loss', phase: 'pre' }).total, 1);
  assert.equal(search(d, { ...q, round: 2, side: 3 }).total, 0);
  assert.deepEqual(search(d, { ...q, start: .1, end: .1, phase: 'pre' }).hits.map(h => h.t), [4.1]);
});

test('legacy and incomplete rounds do not fabricate plant, movement or elapsed-time evidence', () => {
  const d = fixture();
  d.rounds[0].freezeEnd = 0;
  d.events = [{ type: 'bomb_defused', t: 11, round: 1 }];
  delete d.movementVersion;
  for (const f of d.frames) for (const p of f.players) delete p.movement;
  const q = { utility: 'flash' };
  const result = search(d, q);
  assert.equal(result.hits[0].elapsed, null);
  assert.equal(result.hasMovement, false);
  assert.equal(search(d, { ...q, state: 'walk' }).total, 0);
  assert.equal(search(d, { ...q, start: 0 }).total, 0);
  assert.equal(search(d, { ...q, phase: 'pre' }).total, 0);
  d.rounds[0].economy = { source: 'freeze_end', time: 0 };
  assert.equal(search(d, { ...q, start: 5 }).total, 1);
  d.events = [];
  assert.equal(search(d, { ...q, phase: 'pre' }).total, 1);
  d.frames[4].bomb = { state: 'planted' };
  assert.equal(search(d, { ...q, phase: 'pre' }).total, 0);
  d.frames[4].bomb = null;
  d.events = null;
  assert.equal(search(d, { ...q, phase: 'pre' }).total, 0);
});

test('a crouching player in the air counts as airborne; unknown gait never implies running', () => {
  const d = fixture();
  d.frames = [frame(4, { crouching: true, movement: 'air' }), frame(4.1, { crouching: true, movement: 'idle' }),
    frame(4.2, { movement: '' }), frame(4.3, { movement: 'idle' })];
  const results = state => search(d, { kind: 'position', player: a, state }).hits.map(h => h.t);
  assert.deepEqual(results('air'), [4]);
  assert.deepEqual(results('crouch'), [4.1]);
  assert.deepEqual(results('idle'), [4.3]);
  assert.deepEqual(results('run'), []);
});

test('stable paging across combined events, empty sets, identity scoping and normalized weapon aliases', () => {
  const d = fixture();
  d.shots.reverse();
  d.shots.push({ ...d.shots[1] });
  const all = search(d, { player: a });
  const page = search(d, { player: a }, { offset: 2, limit: 3 });
  assert.equal(all.hits.filter(h => h.kind === 'shot').length, 3);
  assert.equal(page.total, all.total);
  assert.deepEqual(page.hits, all.hits.slice(2, 5));
  assert.equal(search(d, { player: a }, { limit: 0 }).total, all.total);
  assert.ok(all.hits.every((h,i) => !i || h.t >= all.hits[i-1].t));
  for (const key of ['players', 'targets', 'landing', 'place', 'area', 'weapon']) assert.equal(search(d, { [key]: [] }).total, 0);
  assert.equal(search(d, { players: [a], player: b }).total, 0);
  d.shots[1].playerId = '0';
  assert.equal(search(d, { kind: 'shot', player: 'demo:game:player:0' }).total, 1);
  assert.equal(search(d, { kind: 'shot', player: 'demo:other:player:0' }).total, 0);
  assert.equal(engine.weaponKey('weapon_m4a1'), 'm4a4');
  assert.equal(engine.weaponKey('M4A1'), 'm4a1s');
  assert.equal(engine.weaponKey('Desert Eagle'), 'deagle');
  assert.equal(engine.weaponKey('weapon_usp_silencer'), 'usps');
});

test('real Mirage projection distinguishes a flash thrown from Window into Middle from standing at Middle', () => {
  const { search } = require('../web/search-engine');
  const d = fixture();
  d.map = 'de_mirage';
  const window = { x: -1185, y: -547, z: -168 };
  const middle = { x: -475, y: -647, z: -260 };
  Object.assign(d.utilities[0], middle, { path: [{ t: 5, ...window }] });
  d.frames = [frame(5, window), frame(5.1, middle)];
  const q = { player: a, utility: 'flash', area: ['window'], landing: ['mid'] };
  const hit = search(d, q).hits[0];
  assert.equal(hit.area.en, 'Window');
  assert.equal(hit.landing.en, 'Middle');
  assert.equal(search(d, { ...q, area: ['mid'] }).total, 0);
  assert.equal(search(d, { kind: 'position', player: a, place: ['mid'] }).hits[0].t, 5.1);
});
