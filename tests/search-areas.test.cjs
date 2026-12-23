const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const maps = require('../web/maps/manifest.json');
const areas = require('../web/search-areas.js');

// Use the radar's own calibration, independently from the callout module.
function at(map, u, v, z) {
  const {posX, posY, scale} = maps[map];
  return areas.locate(map, posX + u * scale, posY - v * scale, z);
}

test('all bundled maps have bilingual, unambiguous local names and IDs', () => {
  for (const [map, config] of Object.entries(maps)) {
    const places = areas.list(map), names = new Map();
    assert.equal(areas.list(config.displayName), places);
    assert.ok(places.length >= 20, map);
    const ids = new Set(places.map(p => p.id));
    assert.equal(ids.size, places.length);
    for (const id of ['a-site', 'b-site', 'ct-spawn', 't-spawn']) assert.ok(ids.has(id), map + ' ' + id);
    for (const area of places) {
      assert.match(area.en, /[a-z]/i);
      assert.ok(area.zh && area.aliases.every(Boolean));
      for (const word of [area.zh, area.en, ...area.aliases]) {
        const key = word.trim().toLowerCase();
        assert.ok(!names.has(key) || names.get(key) === area, map + ' ' + word);
        names.set(key, area);
      }
    }
  }
});

test('BoshGG lineup radar landmarks and positions use the same XY projection', () => {
  const points = [
    ['de_mirage', 409,464,'VIP'], ['de_mirage', 515,509,'拱门'], ['de_mirage', 535,475,'中路'],
    ['de_mirage', 480,375,'B小'], ['de_mirage', 661,798,'A2'],
    ['de_inferno', 473,470,'香蕉道'], ['de_inferno', 519,134,'棺材'], ['de_inferno', 638,806,'VIP'],
    ['de_dust2', 468,365,'中门'], ['de_dust2', 274,229,'B门'], ['de_dust2', 253,111,'狗洞'],
    ['de_cache', 401,348,'叉车'], ['de_cache', 528,492,'山上'], ['de_cache', 283,593,'VIP'],
    ['de_nuke', 551,564,'黄房',-400],
    ['de_ancient', 416,468,'甜甜圈'], ['de_ancient', 697,392,'黑屋'], ['de_ancient', 840,489,'B坡'],
    ['de_ancient', 837,371,'二道'], ['de_ancient', 726,348,'一道'],
    ['de_anubis', 522,480,'VIP'], ['de_anubis', 358,570,'黑屋'], ['de_anubis', 640,386,'A链接'],
  ];
  for (const [map,u,v,label,z] of points) {
    const area = at(map,u,v,z);
    assert.equal(area?.zh, label, map + ' ' + label);
    assert.ok(areas.list(map).includes(area));
  }
  assert.ok(areas.locate('de_mirage',-475,-647,-260).aliases.includes('Mid'));
});

test('upper/lower thresholds agree with ReplayRadar, and missing altitude never guesses between two floors', () => {
  for (const [map,u,v,upper,lower] of [
    ['de_nuke',587,521,'a-site','b-site'],
    ['de_vertigo',319,471,'t-mid','b-hall'],
    ['de_train',394,412,'b-halls','a-main'],
  ]) {
    const split = maps[map].lowerMaxZ;
    assert.equal(at(map,u,v,split)?.id, upper);
    assert.equal(at(map,u,v,split-1)?.id, lower);
    assert.equal(at(map,u,v), null);
  }
  assert.equal(at('de_train',644,525,-130)?.id,'a-site');
  assert.equal(at('de_train',556,826,30)?.id,'b-site');
  assert.equal(at('de_vertigo',586,246,12000)?.id,'ct-spawn');
  assert.equal(at('de_vertigo',420,740,11500)?.id,'t-spawn');
  assert.equal(at('de_overpass',721,328,100)?.id,'b-site');
  assert.equal(at('de_overpass',497,197,500)?.id,'a-site');
  assert.equal(at('de_overpass',830,438,100)?.id,'monster');
});

test('height also separates stacked paths on single-radar maps', () => {
  assert.equal(at('de_mirage',432,365,-368)?.id, 'underpass');
  assert.equal(at('de_mirage',432,365,-168)?.id, 'ladder');
  assert.equal(at('de_cache',278,728,1612)?.id, 'b-hell');
  assert.equal(at('de_cache',278,728,1804)?.id, 'b-heaven');
});

test('unknown maps, invalid positions and distant voids do not produce callouts', () => {
  for (const map of ['__proto__', 'workshop/de_mirage', 'de_unknown', null]) {
    assert.deepEqual(areas.list(map), []);
    assert.equal(areas.locate(map,-475,-647,-260), null);
  }
  assert.equal(areas.locate('de_mirage',NaN,0), null);
  assert.equal(areas.locate('de_mirage',0,null), null);
  assert.equal(at('de_mirage',-5,150), null);
  assert.equal(at('de_mirage',15,12), null);
});

test('same API is available to replay pages and search workers without DOM access', () => {
  const code = fs.readFileSync(require.resolve('../web/search-areas.js'), 'utf8');
  for (const scope of [{window:{}}, {}]) {
    vm.runInNewContext(code,scope);
    assert.equal((scope.window || scope).SearchAreas.locate('de_mirage',-475,-647,-260).en, 'Middle');
  }
});
