const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { webcrypto } = require('node:crypto');

const assets = path.resolve(__dirname, '../web');
const fixture = process.env.CS2_OFFLINE_TEST_DEMO;

// Run the actual WASM and worker under Node with a range-readable disk File.
// Like a browser File, copying the whole source into Go memory is unnecessary.
test('offline worker parses a local recording using only same-directory runtime assets', { skip: !fixture }, async () => {
  const fd = fs.openSync(fixture, 'r');
  try {
    class DiskFile extends Blob {
      size = fs.fstatSync(fd).size;
      name = path.basename(fixture);
      slice(start, end) { return { start, end: Math.min(end, this.size) }; }
    }
    class FileReaderSync {
      readAsArrayBuffer({ start, end, memory }) {
        if (memory) return memory.slice(start, end).buffer;
        const bytes = new Uint8Array(end - start);
        assert.equal(fs.readSync(fd, bytes, 0, bytes.length, start), bytes.length);
        return bytes.buffer;
      }
    }
    let result;
    const fetches = [];
    const sandbox = {
      URL, Blob, Response, crypto: webcrypto, Date, performance, WebAssembly, Uint8Array, ArrayBuffer, console,
      FileReaderSync, TextDecoder, TextEncoder, setTimeout, clearTimeout,
      location: { href: 'https://fixture.invalid/viewer/offline-worker.js' },
      fetch(url) {
        fetches.push(url.href);
        assert.equal(url.href, 'https://fixture.invalid/viewer/offline-parser.wasm');
        return new Response(fs.readFileSync(path.join(assets, 'offline-parser.wasm')));
      },
      importScripts(url) {
        assert.equal(url, 'https://fixture.invalid/viewer/offline-go.js');
        vm.runInContext(fs.readFileSync(path.join(assets, 'offline-go.js'), 'utf8'), context);
      },
      postMessage(message) { if (message.type !== 'progress') result = message; },
    };
    sandbox.self = sandbox;
    const context = vm.createContext(sandbox);
    vm.runInContext(fs.readFileSync(path.join(assets, 'offline-worker.js'), 'utf8'), context);
    const file = new DiskFile();
    await sandbox.onmessage({ data: { type:'fingerprint', file } });
    assert.equal(result.type,'fingerprint',result.error);
    assert.ok(result.members.length);
    for (const m of result.members) assert.match(m.contentSHA256,/^[0-9a-f]{64}$/);
    if (process.env.CS2_OFFLINE_TEST_SHA256) assert.equal(result.members[0].contentSHA256,process.env.CS2_OFFLINE_TEST_SHA256);
    let member;
    if (/\.zip$/i.test(fixture)) {
      await sandbox.onmessage({ data: { type: 'list', file } });
      assert.equal(result.type, 'list', result.error);
      member = result.members[0].name;
    }
    await sandbox.onmessage({ data: { type: 'parse', file, id: 'offline-fixture', member, encoding: 'json-bytes' } });
    assert.equal(result.type, 'result', result.error);
    const replay = JSON.parse(new TextDecoder().decode(result.replay));
    const analysis = JSON.parse(new TextDecoder().decode(result.analysis));
    const stats = JSON.parse(new TextDecoder().decode(result.statistics));
    assert.ok(replay.frames.length > 0);
    assert.ok(replay.rounds.length > 0);
    assert.equal(replay.id, 'offline-fixture');
    assert.equal(analysis.id, replay.id);
    assert.equal(stats.id, replay.id);
    assert.equal(stats.map, replay.map);
    assert.equal(result.map, replay.map);
    assert.ok(result.movementVersion >= 1);
    assert.equal(result.movementVersion, replay.movementVersion);
    assert.equal(result.viewVersion, 1);
    assert.equal(replay.viewVersion, result.viewVersion);
    assert.ok(replay.frames.some(frame => frame.players.some(p => p.pitch && Math.abs(p.pitch) <= 90)));
    // The same browser-only data must be searchable without another request.
    const engine = require('../web/search-engine.js');
    const searchQuery = require('../web/search-query.js');
    const areas = require('../web/search-areas.js');
    const source = searchQuery.catalog([analysis], areas, true);
    const found = engine.search(replay, {kind:'position'}, {limit:1}).hits[0];
    assert.ok(found);
    const person = source.player.find(p => p.value === found.player ||
      p.value === 'demo:' + analysis.id + ':player:' + found.player);
    assert.ok(person);
    const filters = searchQuery.compile({player:person,kind:source.kind.find(k=>k.value==='position')},analysis);
    assert.equal(engine.search(replay,filters).hits[0].player,found.player);
    const movementCounts = new Map();
    for (const frame of replay.frames) {
      for (const player of frame.players) {
        if (!player.movement) continue;
        assert.ok(player.alive && player.connected);
        assert.ok(['run', 'walk', 'idle', 'crouch', 'air'].includes(player.movement));
        movementCounts.set(player.movement, (movementCounts.get(player.movement) || 0) + 1);
      }
    }
    console.log('Movement observations:', Object.fromEntries(movementCounts));
    assert.equal(analysis.roundCount, stats.rounds.length);
    assert.ok(analysis.series.length);
    const replayBytes = result.replay;
    class ReplayCache extends Blob {
      size = replayBytes.length;
      slice(start, end) { return { start, end: Math.min(end, this.size), memory: replayBytes }; }
    }
    for (const part of ['analysis', 'statistics']) {
      await sandbox.onmessage({data:{type:'derive',id:replay.id,file:new ReplayCache(),part,encoding:'json-bytes'}});
      assert.equal(result.type,'derive',result.error);
      const rebuilt = JSON.parse(new TextDecoder().decode(result[part]));
      assert.equal(rebuilt.id,replay.id);
      if (part === 'analysis') assert.equal(rebuilt.flashEffectVersion,analysis.flashEffectVersion);
      else assert.deepEqual(rebuilt.rounds.map(r=>r.postPlant),stats.rounds.map(r=>r.postPlant));
    }
    const query = {map: replay.map, side: 3, seconds: 120, minPlayers: 1, firstContact: false, withClips:true,
      zone: {minX: -16000, maxX: 16000, minY: -16000, maxY: 16000, floor:'all'}};
    await sandbox.onmessage({data:{type:'tactics', id:replay.id, file:new ReplayCache(), query:JSON.stringify(query)}});
    assert.equal(result.type,'tactics',result.error);
    assert.ok(result.result.eligible > 0 && result.result.hits.length > 0);
    assert.ok(result.result.hits.some(hit => hit.frames.length));
    const team = stats.teams[0];
    assert.ok(team);
    await sandbox.onmessage({ data: { type: 'evidence', id: replay.id, team: team.teamKey, file: new ReplayCache() } });
    assert.equal(result.type, 'evidence', result.error);
    assert.equal(result.match.demoId, replay.id);
    assert.equal(result.match.teams.length, 1);
    assert.equal(result.match.teams[0].id, team.teamKey);
    assert.ok(result.spatial);
    assert.deepEqual(fetches, ['https://fixture.invalid/viewer/offline-parser.wasm']);
    console.log(`Offline fixture: ${file.size} bytes, ${replay.map}, ${stats.rounds.length} rounds, ${replay.frames.length} frames.`);
  } finally {
    fs.closeSync(fd);
  }
});
