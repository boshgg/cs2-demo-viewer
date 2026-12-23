// Shared bilingual vocabulary. Keep aliases in both languages even in /en/.
((root, factory) => {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.MatchQuery = api;
})(globalThis, () => {
  'use strict';
  const groups = {
    kind: [
      ['utility', '道具投掷', 'Utility', '投掷', '道具', 'throws', 'throw', 'grenades'],
      ['kill', '击杀', 'Kills', 'kill', 'kills', '击毙', '杀人'],
      ['death', '死亡', 'Deaths', 'death', 'dies', '被杀'],
      ['fight', '交火', 'Fights', 'fight', 'damage', '伤害'],
      ['shot', '开火', 'Shots', 'shot', 'shoots', '射击'],
      ['position', '站位', 'Positions', 'position', 'stands', '位置', '移动', 'movement'],
    ],
    utility: [
      ['smoke', '烟雾弹', 'Smoke', 'smokes', 'smokegrenade', '烟雾', '烟', '封烟'],
      ['flash', '闪光弹', 'Flash', 'flashes', 'flashbang', '闪光', '闪', '丢闪'],
      ['he', '高爆手雷', 'HE grenade', 'he', 'hegrenade', '手雷', '雷'],
      ['molotov', '燃烧瓶', 'Molotov', 'molly', '火瓶', '火'],
      ['incendiary', '燃烧弹', 'Incendiary', 'incgrenade', 'incendiary grenade', '警火'],
      ['decoy', '诱饵弹', 'Decoy', '诱饵'],
    ],
    state: [
      ['run', '跑步', 'Running', 'run', 'runs', '跑动'],
      ['walk', '静步', 'Walking', 'walk', 'walks', '慢走'],
      ['idle', '静止', 'Stationary', 'idle', '不动'],
      ['air', '空中', 'Airborne', 'jump', 'jumping', '跳跃', '腾空'],
      ['crouch', '蹲下', 'Crouching', 'crouch', '蹲伏', '蹲行', '下蹲'],
      ['blind', '被闪', 'Blinded', 'blind', '致盲', '全白'],
      ['scoped', '开镜', 'Scoped', 'scope'],
      ['bomb', '持包', 'Carrying C4', 'bomb', '携带炸弹', '带包'],
    ],
    side: [
      [3, 'CT', 'CT', '警', '防守方'],
      [2, 'T', 'T', '匪', '进攻方'],
    ],
    phase: [
      ['pre', '下包前', 'Pre-plant', 'preplant', 'before plant'],
      ['post', '下包后', 'Post-plant', 'postplant', 'after plant'],
    ],
    outcome: [
      ['win', '获胜', 'Win', 'won', '赢', '胜利'],
      ['loss', '落败', 'Loss', 'lost', '输', '失败'],
    ],
    headshot: [[true, '爆头', 'Headshot', 'hs']],
    afterKill: [[5, '投掷后5秒内击杀', 'Kill within 5s of throw', 'then kills within 5s', '5秒内击杀']],
  };
  const weapons = [
    ['AK-47', 'ak', 'ak47'],
    ['M4', 'm4'],
    ['M4A1-S', 'm4a1', 'm4a1s', '消音M4'],
    ['M4A4'],
    ['AWP', '大狙'],
    ['Desert Eagle', 'deagle', '沙鹰'],
    ['USP-S', 'usp', 'usps'],
    ['Glock-18', 'glock', '格洛克'],
    ['SSG 08', 'scout', '鸟狙'],
    ['Galil AR', 'galil', '咖喱'],
    ['FAMAS', '法玛斯'],
    ['SG 553', 'sg556'],
    ['AUG'],
    ['G3SG1'],
    ['SCAR-20'],
    ['MAC-10', 'mac10', '吹风机'],
    ['MP9'],
    ['MP5-SD', 'mp5'],
    ['MP7'],
    ['UMP-45'],
    ['PP-Bizon', 'bizon'],
    ['P90'],
    ['Nova'],
    ['XM1014'],
    ['MAG-7'],
    ['Sawed-Off'],
    ['M249'],
    ['Negev'],
    ['P2000'],
    ['P250'],
    ['Five-SeveN', '57'],
    ['Tec-9'],
    ['Dual Berettas', 'dualies', '双枪'],
    ['CZ75-Auto', 'cz75'],
    ['R8 Revolver', 'revolver', '左轮'],
    ['Zeus x27', 'zeus', '电击枪'],
    ['Knife', '刀', '匕首'],
  ];
  const mapNames = {
    mirage: '荒漠迷城',
    inferno: '炼狱小镇',
    dust2: '炙热沙城2',
    cache: '死城之谜',
    nuke: '核子危机',
    ancient: '远古遗迹',
    anubis: '阿努比斯',
    vertigo: '殒命大厦',
    overpass: '死亡游乐园',
    train: '列车停放站',
  };
  const norm = (s) =>
    String(s ?? '')
      .normalize('NFKC')
      .trim()
      .toLowerCase()
      .replace(/\s+/g, ' ');
  const short = (name) => name.replace(/^de_/i, '');
  const mapLabel = (name) =>
    short(name)
      .replace(/^./, (c) => c.toUpperCase())
      .replace(/^Dust2$/, 'Dust II');
  const text = (value, en) => (en ? value.en : value.zh);
  const token = (field, value, label, words = []) => ({
    field,
    value,
    label,
    words: [...new Set([label, ...words].map(norm).filter(Boolean))],
  });
  function catalog(demos, areas, en, teamIdentity) {
    const values = { demos, areas };
    for (const [key, rows] of Object.entries(groups))
      values[key] = rows.map(([v, zh, eng, ...aliases]) => token(key, v, en ? eng : zh, [zh, eng, ...aliases]));
    values.weapon = weapons.map(([name, ...aliases]) =>
      token('weapon', name, name, [...aliases, name.replace(/[- ]/g, '')])
    );
    const people = new Map(),
      teams = new Map(),
      places = new Map(),
      names = new Map();
    const maps = [...new Set(demos.map((d) => d.map).filter(Boolean))];
    values.map = maps.map((m) =>
      token('map', m, mapLabel(m), [m, short(m), mapNames[short(m)], short(m) === 'dust2' ? 'd2' : ''])
    );
    for (const d of demos) {
      for (const p of d.players || []) {
        const id = String(p.id),
          name = p.name || id;
        if (!people.has(id)) people.set(id, token('player', id, name, [id]));
        const person = people.get(id);
        if (!person.words.includes(norm(name))) person.words.push(norm(name));
      }
      for (const t of d.teams || []) {
        const { key, name } = teamIdentity?.(d, t) || { key: t.id || norm(t.name), name: t.name };
        if (!name) continue;
        if (!teams.has(key)) teams.set(key, { ...token('team', key, name, [t.name]), members: new Map() });
        const members = teams.get(key).members;
        members.set(d.id, [...(members.get(d.id) || []), ...(t.playerIds || [])]);
      }
      if (!d.teams && d.frames) {
        const f = d.frames.find((frame) => frame.ctName || frame.tName);
        for (const name of [f?.ctName, f?.tName]) if (name) teams.set(norm(name), token('team', name, name));
      }
    }
    // Group identically named callouts, but resolve their actual IDs *per map*.
    for (const m of maps)
      for (const a of areas.list(m)) {
        const key = norm(text(a, en)),
          words = [a.zh, a.en, ...(a.aliases || [])];
        for (const [i, raw] of words.entries()) {
          const word = norm(raw);
          if (!names.has(word)) names.set(word, new Map());
          if (i < 2 || !names.get(word).has(m)) names.get(word).set(m, a.id);
        }
        if (!places.has(key)) places.set(key, token('place', key, text(a, en), words));
        const option = places.get(key);
        option.words = [...new Set([...option.words, ...words.map(norm).filter(Boolean)])];
        (option.byMap ??= new Map()).set(m, a.id);
      }
    const sorted = (collection) => [...collection.values()].sort((a, b) => a.label.localeCompare(b.label));
    values.player = sorted(people);
    values.team = sorted(teams);
    values.place = sorted(places);
    values.names = names;
    for (const rows of [values.player, values.team]) {
      const duplicates = new Set(),
        seen = new Set();
      for (const p of rows) {
        if (seen.has(norm(p.label))) duplicates.add(norm(p.label));
        seen.add(norm(p.label));
      }
      for (const p of rows) if (duplicates.has(norm(p.label))) p.label += ' · ' + p.value.slice(-6);
    }
    for (const [field, original] of [
      ['area', 'place'],
      ['landing', 'place'],
      ['target', 'player'],
    ])
      values[field] = values[original].map((t) => ({ ...t, field }));
    return values;
  }
  function time(start, end, en) {
    const label = (start ?? 0) + '–' + (end ?? '…') + (en ? 's' : '秒');
    return token('time', { start, end }, label);
  }
  function special(s, en) {
    const round = /^(?:r(?:ound)?\s*|第\s*)(\d{1,3})(?:\s*回合)?(?!\d)/i.exec(s);
    if (round && +round[1] > 0) return [round[0], token('round', +round[1], 'R' + Number(round[1]))];
    const clockRange = /^(\d{1,2}):([0-5]\d)(?:\s*[-~–—至到]\s*(\d{1,2}):([0-5]\d))?(?![\d:])/i.exec(s);
    if (clockRange) {
      const a = 115 - 60 * +clockRange[1] - +clockRange[2],
        b = clockRange[3] ? 115 - 60 * +clockRange[3] - +clockRange[4] : a + 0.999;
      if (a >= 0 && b >= a) return [clockRange[0], token('time', { start: a, end: b }, clockRange[0])];
    }
    const seconds =
      /^(?:开局后?|前|first\s+)?\s*(\d{1,4}(?:\.\d+)?)\s*(?:[-~–—至到]\s*(\d{1,4}(?:\.\d+)?)\s*(?:秒|s(?:ec)?)?|秒|s(?:ec)?)(?!\d)/i.exec(
        s
      );
    if (seconds) {
      const a = +seconds[1],
        b = seconds[2] ? +seconds[2] : null;
      const range = b != null ? [a, b] : /^(前|first)/.test(s) ? [0, a] : [a, a + 0.999];
      if (range[1] >= range[0]) return [seconds[0], token('time', { start: range[0], end: range[1] }, seconds[0])];
    }
    return null;
  }
  const fields = [
    'player',
    'utility',
    'kind',
    'state',
    'weapon',
    'side',
    'team',
    'map',
    'place',
    'phase',
    'outcome',
    'headshot',
    'afterKill',
  ];
  const prefixes = [
    ['area', /^(?:from\b|从|出手点|投掷点|站位[:：])/i],
    ['landing', /^(?:to\b|落点|扔到|丢到|投向)/i],
    ['target', /^(?:target\b|against\b|目标|对手|闪到)/i],
    ['player', /^(?:player\b|选手|玩家)/i],
    ['weapon', /^(?:with\b|武器)/i],
    ['team', /^(?:team:|队伍|战队)/i],
    ['', /^(?:at\b|in\b|on\b|在|的|用|于|到|然后)/i],
  ];
  const clean = (s) => s.replace(/^[\s,，、;；:：→]+/, '');
  const endsWord = (s, word) => !(/[a-z0-9]$/i.test(word) && /^[a-z0-9]/i.test(s.slice(word.length)));
  function options(source, used, forced) {
    if (forced) return source[forced] || [];
    return fields.flatMap((f) => {
      if (f === 'player' && used.player && !used.target) return source.target;
      if (used[f] || (f === 'kind' && used.utility)) return [];
      return source[f] || [];
    });
  }
  function resolve(item, word, source) {
    if (item.byMap && source.names.has(word)) {
      const byMap = source.names.get(word);
      // A local alias (e.g. Scaffolding) is not an alias on every map.
      const same = byMap.size === item.byMap.size && [...byMap].every(([m, id]) => item.byMap.get(m) === id);
      if (!same) return { ...item, byMap, label: word };
    }
    if (item.field === 'player' || item.field === 'target') {
      const people = source[item.field].filter((p) => p.words.includes(word));
      if (people.length > 1)
        return { ...item, label: word + ' × ' + people.length, ids: people.map((p) => p.value) };
    }
    return item;
  }
  function read(input, source, applied, en) {
    const tokens = { ...applied };
    let rest = norm(input),
      forced = '';
    while (rest) {
      if (!forced && rest.startsWith('闪到')) {
        tokens.utility = source.utility.find((u) => u.value === 'flash');
        forced = 'target';
        rest = clean(rest.slice(2));
        continue;
      }
      if (!forced && rest.startsWith('投掷点')) {
        forced = 'area';
        rest = clean(rest.slice(3));
        continue;
      }
      const timeOrRound = !forced && special(rest, en);
      let match = timeOrRound?.[1],
        word = timeOrRound?.[0] || '';
      for (const item of options(source, tokens, forced)) {
        for (const w of item.words)
          if (
            (w.length > word.length || (w === word && item.byMap && match?.byMap && item.value === w)) &&
            rest.startsWith(w) &&
            endsWord(rest, w)
          ) {
            match = item;
            word = w;
          }
      }
      if (!match) {
        const prefix = !forced && prefixes.find(([, regex]) => regex.test(rest));
        if (!prefix) break;
        forced = prefix[0];
        rest = clean(rest.replace(prefix[1], ''));
        continue;
      }
      if (tokens[match.field]) break;
      tokens[match.field] = resolve(match, word, source);
      rest = clean(rest.slice(word.length));
      forced = '';
    }
    return { tokens, rest, forced, complete: !rest && !forced };
  }
  // Pick follow-up suggestions from throws already present in memory. Never
  // request additional replay data for autocomplete or infer flash victims.
  function throwSuggestions(source, tokens) {
    const options = [];
    for (const demo of source.demos) {
      const q = compile(tokens, demo);
      if (!q) continue;
      const locate = (p) => p && source.areas.locate(demo.map, p.x, p.y, p.z);
      for (const u of demo.utilities || []) {
        const id = String(u.ownerId ?? u.playerId);
        if (
          !u.throwObserved ||
          !u.detonated ||
          u.type !== q.utility ||
          (q.player && id !== q.player) ||
          (q.players && !q.players.includes(id)) ||
          (q.round && u.round !== q.round) ||
          (q.side && q.side !== (u.team ?? u.side))
        )
          continue;
        const landing = locate(typeof u.end === 'object' ? u.end : u);
        if (
          !landing ||
          (q.landing && !q.landing.includes(landing.id)) ||
          (q.place && !q.place.includes(landing.id))
        )
          continue;
        if (!q.area && !options.some((t) => t.field === 'area')) {
          const from = locate(typeof u.start === 'object' ? u.start : u.path?.[0]);
          const option = from && source.area.find((t) => t.byMap.get(demo.map) === from.id);
          if (option) options.push(option);
        }
        if (!q.target && !q.targets && !options.some((t) => t.field === 'target')) {
          const victim = u.flashVictims?.find((v) => v.duration > 0);
          const option = victim && source.target.find((t) => t.value === String(victim.id));
          if (option) options.push(option);
        }
        if (options.length >= 2 || (options.length && (q.utility !== 'flash' || !demo.frames))) return options;
      }
    }
    return options;
  }
  function suggest(input, source, applied, en) {
    const { tokens, rest, forced, complete } = read(input, source, applied, en);
    const choices = [];
    const add = (item) => choices.push({ tokens: item ? { ...tokens, [item.field]: item } : tokens, item });
    if (complete && norm(input)) add(null);
    const get = (f, v) => source[f].find((item) => item.value === v);
    if (complete && !rest && (tokens.utility || tokens.kind || tokens.player || tokens.place)) {
      if (tokens.player && !tokens.utility && !tokens.kind) {
        add(get('utility', 'flash'));
        add(get('kind', 'kill'));
        add(get('kind', 'position'));
      }
      if (tokens.utility && !tokens.place && !tokens.landing) {
        for (const a of source.landing
          .filter((a) => ['middle', 'mid', 'a site', 'b site', '中路', 'a包点', 'b包点'].includes(a.value))
          .slice(0, 3))
          add(a);
      }
      if (tokens.utility && (tokens.place || tokens.landing))
        for (const next of throwSuggestions(source, tokens)) add(next);
      if (!tokens.time) add(token('time', { start: 0, end: 30 }, '1:55–1:25'));
      if (tokens.utility && !tokens.afterKill) add(get('afterKill', 5));
      if (tokens.kind?.value === 'kill' && !tokens.headshot) add(get('headshot', true));
      if (!tokens.outcome) {
        add(get('outcome', 'win'));
        add(get('outcome', 'loss'));
      }
    }
    if (!complete || choices.length < 3) {
      const candidates = matches(options(source, tokens, forced), rest, source);
      for (const { item } of candidates.slice(0, 8)) add(item);
    }
    return choices.slice(0, 8);
  }
  function matches(list, rest, source) {
    return list
      .map((item) => {
        let ix = Infinity,
          word;
        for (const w of item.words) {
          const n = w.indexOf(rest);
          if (n >= 0 && n < ix) {
            ix = n;
            word = w;
          }
        }
        return { item: rest && word && item.byMap ? resolve(item, word, source) : item, ix };
      })
      .filter(({ ix }) => Number.isFinite(ix))
      .sort((a, b) => a.ix - b.ix);
  }
  function compile(tokens, demo) {
    const q = {};
    for (const [field, t] of Object.entries(tokens)) {
      const v = t.value;
      if (field === 'map') {
        if (v !== demo.map) return null;
      } else if (field === 'time') Object.assign(q, v);
      else if (t.ids) {
        const ids = t.ids.filter((id) => demo.players.some((p) => String(p.id) === id));
        if (!ids.length) return null;
        if (field === 'player') q.players = q.players ? q.players.filter((id) => ids.includes(id)) : ids;
        else q.targets = ids;
      } else if (field === 'team' && t.members) {
        const ids = t.members.get(demo.id);
        if (!ids) return null;
        q.players = q.players ? q.players.filter((id) => ids.includes(id)) : ids;
      } else if (['area', 'landing', 'place'].includes(field)) {
        const area = t.byMap.get(demo.map);
        if (!area) return null;
        q[field] = [area];
      } else if (field === 'weapon' && v === 'M4') q.weapon = ['M4A1', 'M4A4'];
      else q[field] = v;
    }
    if (q.players && !q.players.length) return null;
    if (q.player && !demo.players?.some((p) => String(p.id) === q.player)) return null;
    return q;
  }
  return { catalog, read, suggest, matches, compile, token, time, mapLabel };
});
