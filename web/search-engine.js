/* Match raw replay observations. No UI, network, or per-frame index is required. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./search-areas.js'));
  else root.MatchEngine = factory(root.SearchAreas);
})(typeof window === 'object' ? window : typeof self === 'object' ? self : globalThis, function (areas) {
  'use strict';
  const finite = Number.isFinite;
  const supplied = v => v != null && v !== '';
  const asId = value => String(value ?? '');
  const sideKnown = side => side === 2 || side === 3;
  const teamKey = name => String(name || '').trim().replace(/\s+/g, ' ').toLowerCase();
  const point = p => !!p && finite(p.x) && finite(p.y) && finite(p.z) &&
    Math.max(Math.abs(p.x), Math.abs(p.y), Math.abs(p.z)) <= 1e6;
  const EPS = 1e-7, maxGap = .25;

  // Same item IDs as icons.js, also usable inside a worker without Image/DOM.
  const aliases = new Map(Object.entries({
    deserteagle: 'deagle', dualberettas: 'elite', dualies: 'elite', cz75auto: 'cz75a', cz75: 'cz75a', cz: 'cz75a',
    ppbizon: 'bizon', galilar: 'galil', glock18: 'glock', hkp2000: 'p2000', m4a1: 'm4a1s',
    m4a1silencer: 'm4a1s', m4a1silenceroff: 'm4a1s', mp5: 'mp5sd', r8revolver: 'revolver',
    sg556: 'sg553', scout: 'ssg08', zeus: 'taser', zeusx27: 'taser', usp: 'usps',
    uspsilencer: 'usps', uspsilenceroff: 'usps', bomb: 'c4', smokegrenade: 'smoke', flashbang: 'flash',
    flashgrenade: 'flash', hegrenade: 'he', highexplosive: 'he', highexplosivegrenade: 'he',
    molotovgrenade: 'molotov', incgrenade: 'incendiary', incendiarygrenade: 'incendiary', decoygrenade: 'decoy'
  }));
  const guns = new Set(('ak47 aug awp bizon cz75a deagle elite famas fiveseven g3sg1 galil glock p2000 m249 ' +
    'm4a4 m4a1s mac10 mag7 mp5sd mp7 mp9 negev nova p250 p90 revolver sawedoff scar20 sg553 ssg08 tec9 ump45 usps xm1014').split(' '));
  function weaponKey(name) {
    const raw = String(name ?? '').trim().toLowerCase();
    if (raw === 'weapon_m4a1') return 'm4a4';
    const key = raw.replace(/^weapon_/, '').replace(/[^a-z0-9]/g, '');
    if (key.includes('knife') || key.includes('bayonet')) return 'knife';
    return aliases.get(key) || key;
  }

  // Follow analysisWindows / analysisUtilityTiming. Older replays substituted
  // round.start for a missing freezeEnd. Never assign those an elapsed clock.
  function roundWindows(data) {
    const rounds = new Map(), events = data.events || [];
    for (const r of data.rounds || []) {
      if (!(r.number > 0) || !finite(r.start) || !finite(r.end) || r.end < r.start || r.warmup) continue;
      if (rounds.has(r.number)) {
        rounds.get(r.number).anchor = null;
        rounds.get(r.number).unknown = true;
        continue;
      }
      const anchor = finite(r.freezeEnd) && r.freezeEnd <= r.end && (r.freezeEnd > r.start ||
        (r.freezeEnd === r.start && r.economy?.source === 'freeze_end' && r.economy.time === r.freezeEnd)) ? r.freezeEnd : null;
      const start = anchor ?? r.start;
      const end = finite(r.endedAt) && r.endedAt > r.start && r.endedAt >= start && r.endedAt <= r.end ? r.endedAt : r.end;
      rounds.set(r.number, {
        start, end, anchor, winner: r.winner, number: r.number, raw: r,
        plant: Infinity, unknown: !Array.isArray(data.events),
        implied: r.reason === '#SFUI_Notice_Target_Bombed' || r.reason === '#SFUI_Notice_Bomb_Defused',
        kills: [], teams: {}
      });
    }
    let last = 0;
    for (const e of events) {
      if (finite(e.t)) last = Math.max(last, e.t);
      const r = rounds.get(e.round);
      if (!r) continue;
      if (e.type === 'bomb_planted') {
        if (!finite(e.t) || e.t < r.raw.start || e.t > r.raw.end || (finite(r.plant) && r.plant !== e.t)) r.unknown = true;
        else r.plant = e.t;
      } else if (e.type === 'bomb_defused' || e.type === 'bomb_exploded') r.implied = true;
      else if (e.type === 'kill' && e.t >= r.start && e.t <= r.end) r.kills.push(e);
    }
    for (const r of rounds.values()) {
      if (!finite(r.plant) && (r.implied || (events.length >= 50000 && r.end >= last))) r.unknown = true;
    }
    for (const f of data.frames || []) {
      const r = rounds.get(f.round);
      if (!r) continue;
      if (f.ctName && !r.teams[3]) r.teams[3] = f.ctName;
      if (f.tName && !r.teams[2]) r.teams[2] = f.tName;
      if (f.t < r.start || f.t > r.end) continue;
      if (f.bomb && f.t < r.plant && ['planted', 'defused', 'exploded'].includes(f.bomb.state)) r.unknown = true;
    }
    return rounds;
  }
  const phaseAt = (r, t) => r.unknown ? '' : t >= r.plant ? 'post' : 'pre';
  const outcomeOf = (r, side) => !sideKnown(side) || !sideKnown(r.winner) ? '' : side === r.winner ? 'win' : 'loss';
  const teamAt = (f, r, side) => (side === 2 ? f?.tName : side === 3 ? f?.ctName : '') || r.teams[side] || '';

  function movement(p) {
    if (p?.crouching && p.movement !== 'air') return 'crouch';
    return p?.movement || '';
  }
  function hasState(p, state, blind) {
    if (state === 'blind') return blind || p?.flash > 0;
    if (state === 'scoped') return !!p?.scoped;
    if (state === 'bomb') return !!p?.hasBomb;
    return state === movement(p);
  }
  // Only sample from the event's own round, never after it. A death may
  // already have cleared the player's weapon/state in the same-tick frame.
  function actorAt(frames, r, t, id) {
    let lo = 0, hi = frames.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (frames[mid].t <= t) lo = mid + 1;
      else hi = mid;
    }
    for (let i = lo - 1; i >= 0; i--) {
      const f = frames[i];
      if (f.round !== r.number || f.t < r.start || t - f.t > maxGap + EPS) break;
      const p = f.players?.find(p => asId(p.id) === id);
      if (!p || p.connected === false) break;
      if (p.alive) return { f, p };
      if (f.t < t) break;
    }
    return {};
  }
  function selected(value, convert = v => v) {
    return supplied(value) ? new Set((Array.isArray(value) ? value : [value]).map(convert)) : null;
  }
  // Analysis IDs for bots and sample players deliberately include a demo
  // prefix. Do not accidentally match the same raw ID in another recording.
  function identities(demo, single, multiple) {
    const prefix = 'demo:' + demo + ':player:';
    const raw = id => asId(id).startsWith(prefix) ? asId(id).slice(prefix.length) : asId(id);
    const set = selected(multiple, raw);
    if (!supplied(single)) return set;
    const id = raw(single);
    return new Set(!set || set.has(id) ? [id] : []);
  }

  function search(data, q = {}, options = {}) {
    const limit = Math.max(0, Math.floor(options.limit ?? 300)), offset = Math.max(0, Math.floor(options.offset ?? 0));
    const players = identities(data.id, q.player, q.players), targets = identities(data.id, q.target, q.targets);
    const origins = selected(q.area), landing = selected(q.landing), places = selected(q.place);
    const weapons = selected(q.weapon, weaponKey), team = teamKey(q.team);
    const result = { total: 0, hits: [], hasMovement: data.movementVersion >= 1 };
    if ([players, targets, origins, landing, places, weapons].some(set => set?.size === 0)) return result;
    const throwOnly = !!(q.utility || landing || q.afterKill);
    function wants(kind) {
      if (q.kind && q.kind !== kind) return false;
      if (throwOnly && kind !== 'utility') return false;
      if (q.headshot && !['kill', 'death'].includes(kind) && !(kind === 'utility' && q.afterKill)) return false;
      if (targets && (kind === 'position' || kind === 'shot')) return false;
      return kind !== 'position' || !!(q.kind || players || team || origins || places || q.state || weapons);
    }
    const frames = data.frames || [], rounds = roundWindows(data);
    const names = new Map((data.players || []).map(p => [asId(p.id), p.name]));
    const nameOf = id => names.get(id) || id;
    const locate = p => point(p) ? areas.locate(data.map, p.x, p.y, p.z) : null;
    const weaponIDs = new Map();
    function weaponOf(name) {
      if (!weaponIDs.has(name)) weaponIDs.set(name, weaponKey(name));
      return weaponIDs.get(name);
    }
    const min = supplied(q.start) ? Number(q.start) : -Infinity;
    const max = supplied(q.end) ? Number(q.end) : Infinity;
    const timed = supplied(q.start) || supplied(q.end);
    function inWindow(r, t) {
      if (!r || !finite(t) || t < r.start || t > r.end || (q.round && r.number !== Number(q.round))) return false;
      if (q.phase && phaseAt(r, t) !== q.phase) return false;
      return !timed || (r.anchor != null && t - r.anchor >= min - EPS && t - r.anchor <= max + EPS);
    }
    function matchActor(r, f, p, side, weapon, blind) {
      return (!q.side || Number(q.side) === side) && (!q.outcome || q.outcome === outcomeOf(r, side)) &&
        (!team || team === teamKey(teamAt(f, r, side))) &&
        (!weapons || weapons.has(weaponOf(weapon))) && (!q.state || hasState(p, q.state, blind));
    }
    function matchArea(area, destination) {
      return (!origins || origins.has(area?.id)) && (!places || places.has(destination?.id));
    }
    // The stream is chronological. Count every match, but only materialize
    // details and localized point labels for the requested page.
    function emit(kind, r, t, player, side, f, p, weapon, area, blind) {
      if (result.total++ < offset || result.hits.length >= limit) return null;
      const states = [movement(p), 'blind', 'scoped', 'bomb'].filter(s => s && hasState(p, s, blind));
      const hit = {
        kind, round: r.number, t, elapsed: r.anchor == null ? null : +(t - r.anchor).toFixed(6),
        player, name: nameOf(player), side, team: teamAt(f, r, side), weapon: weapon || '',
        state: q.state || states[0] || '', states, area, landing: null, targetName: '', utility: '', utilityId: '',
        outcome: outcomeOf(r, side), phase: phaseAt(r, t)
      };
      result.hits.push(hit);
      return hit;
    }

    // Use the physical projectile rather than also counting its throw and
    // detonation events. Death and kill are distinct player perspectives.
    const pending = [];
    function enqueue(kind, source, idKey, timeKey = 't') {
      if (!wants(kind)) return;
      for (const e of source || []) {
        if ((kind === 'kill' || kind === 'death') && e.type !== 'kill') continue;
        const player = asId(e[idKey]), t = e[timeKey], r = rounds.get(e.round);
        if (!player || (players && !players.has(player)) || !inWindow(r, t)) continue;
        pending.push({ kind, e, player, t, r });
      }
    }
    enqueue('utility', data.utilities, 'ownerId', 'start');
    enqueue('kill', data.events, 'killerId');
    enqueue('death', data.events, 'victimId');
    enqueue('fight', data.damage, 'attackerId');
    enqueue('shot', data.shots, 'playerId');
    pending.sort((a, b) => a.t - b.t);

    const seen = new Set();
    let lastTime;
    function event({ kind, e, player, t, r }) {
      const thrown = kind === 'utility', death = kind === 'death', kill = kind === 'kill';
      let target = '', targetName = '', victims, pos, impact, nextKill;
      if (thrown) {
        if (!e.throwObserved || (q.utility && e.type !== q.utility)) return;
        if (e.detonated && finite(e.detonate) && e.detonate >= t) impact = e;
        const first = e.path?.[0];
        if (first && finite(first.t) && Math.abs(first.t - t) <= maxGap) pos = first;
        victims = [...new Set((e.type === 'flash' ? e.flashVictims || [] : [])
          .filter(v => v.duration > 0 && (!targets || targets.has(asId(v.id)))).map(v => asId(v.id)).filter(Boolean))];
        if (targets && !victims.length) return;
        target = victims[0] || '';
        targetName = victims.map(nameOf).join(', ');
        if (q.afterKill) {
          nextKill = r.kills.find(k => asId(k.killerId) === player && k.victimId && asId(k.victimId) !== player &&
            sideKnown(k.killerTeam) && sideKnown(k.victimTeam) && k.killerTeam !== k.victimTeam &&
            k.t > t && k.t <= t + Number(q.afterKill) + EPS && (!q.headshot || k.headshot));
          if (!nextKill) return;
        }
      } else {
        target = asId(death ? e.killerId : e.victimId);
        if ((targets && !targets.has(target)) || (q.headshot && !e.headshot)) return;
        if (kill && (!target || target === player)) return;
        if (kind === 'fight' && (!target || target === player || !sideKnown(e.attackerTeam) ||
          !sideKnown(e.victimTeam) || e.attackerTeam === e.victimTeam || !(e.damage >= 0) || !guns.has(weaponOf(e.weapon)))) return;
        targetName = (death ? e.killer : e.victim) || nameOf(target);
        pos = death ? e.victimPos : kill ? e.killerPos : kind === 'shot' ? e : e.attackerPos;
      }
      const { f, p } = actorAt(frames, r, t, player);
      const side = (death ? e.victimTeam : kill ? e.killerTeam : e.attackerTeam || e.team) || p?.team;
      const weapon = (death ? e.victimWeapon : e.weapon) || p?.weapon;
      const blind = kill && e.attackerBlind;
      if (!matchActor(r, f, p, side, weapon, blind)) return;
      const area = locate(pos), landed = locate(impact);
      if (!matchArea(area, thrown ? landed : area) || (landing && !landing.has(landed?.id))) return;
      if (lastTime !== t) { lastTime = t; seen.clear(); }
      const key = JSON.stringify([kind, r.number, player, target, weapon, e.id]);
      if (seen.has(key)) return;
      seen.add(key);
      const hit = emit(kind, r, t, player, side, f, p, weapon, area, blind);
      if (!hit) return;
      hit.name = (death ? e.victim : kill ? e.killer : e.owner) || hit.name;
      hit.target = target;
      hit.targetName = targetName;
      if (thrown) {
        hit.utility = e.type;
        hit.utilityId = e.id;
        hit.landing = landed;
        hit.victims = victims;
        if (nextKill) hit.killTime = nextKill.t;
      }
      if (kind === 'fight') hit.damage = e.damage;
      if (kill || death) hit.headshot = !!e.headshot;
    }

    let cursor = 0;
    function through(t) {
      while (cursor < pending.length && pending[cursor].t <= t) event(pending[cursor++]);
    }
    if (wants('position')) {
      // A segment represents consecutive matching observations, not every
      // sample on a route. A missed frame, gap, or new round breaks continuity.
      const live = new Map();
      for (let i = 0; i < frames.length; i++) {
        const f = frames[i], r = rounds.get(f.round);
        if (!inWindow(r, f.t)) continue;
        through(f.t);
        for (const p of f.players || []) {
          const id = asId(p.id);
          if (!id || !p.alive || p.connected === false || !sideKnown(p.team) || (players && !players.has(id)) ||
              !point(p) || !matchActor(r, f, p, p.team, p.weapon, false)) continue;
          const area = origins || places ? locate(p) : null;
          if (!matchArea(area, area)) continue;
          let segment = live.get(id);
          if (!segment || segment.round !== f.round || segment.index !== i - 1 || f.t - segment.t > maxGap + EPS) {
            const hit = emit('position', r, f.t, id, p.team, f, p, p.weapon, area || locate(p), false);
            live.set(id, segment = { round: f.round, hit });
          }
          segment.index = i;
          segment.t = f.t;
          if (segment.hit) segment.hit.endT = f.t;
        }
      }
    }
    through(Infinity);
    return result;
  }
  return { search, weaponKey };
});
