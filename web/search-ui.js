/* Lucian UX/UI Prompt #429 · MIT License (c) 2026 Seokwoooo · https://lucianlabs.dev/uxui-prompt/#429 */
(() => {
  'use strict';
  const query = window.MatchQuery,
    areas = window.SearchAreas;
  const en = document.documentElement.lang === 'en';
  const tr = (zh, english) => (en ? english : zh);
  const labels = {
    kind: tr('类别', 'Event'),
    map: tr('地图', 'Map'),
    player: tr('选手', 'Player'),
    target: tr('目标 / 对手', 'Target / opponent'),
    team: tr('战队', 'Team'),
    side: tr('阵营', 'Side'),
    utility: tr('道具', 'Utility'),
    area: tr('站位 / 出手点', 'Position / from'),
    landing: tr('落点', 'Landing'),
    place: tr('区域', 'Area'),
    weapon: tr('武器', 'Weapon'),
    state: tr('状态', 'State'),
    outcome: tr('回合胜负', 'Round result'),
    phase: tr('下包阶段', 'Bomb phase'),
    round: tr('回合', 'Round'),
    time: tr('时段', 'Time'),
    headshot: tr('爆头', 'Headshot'),
    afterKill: tr('投掷后击杀', 'Follow-up kill'),
  };
  const el = (tag, cls, txt) => {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (txt != null) n.textContent = txt;
    return n;
  };
  function button(txt, cls, action, title) {
    const b = el('button', cls, txt);
    b.type = 'button';
    if (title) {
      b.title = title;
      b.setAttribute('aria-label', title);
    }
    b.onclick = action;
    return b;
  }
  function mount({ scope, jump, teamIdentity }) {
    const root = document.getElementById('match-search');
    if (!root) return;
    const replay = !!jump;
    const pageSize = 60;
    let demos = [],
      currentMap,
      aliases,
      selected = [],
      source,
      applied = {},
      panel = '',
      active = -1,
      choices = [],
      tab = '';
    let generation = 0,
      controller,
      worker,
      pending = false,
      sections = [],
      failures = [],
      finished = 0,
      jobs = 0,
      cursor = -1;
    const blobs = new Map();
    const box = el('div', 'u429-w'),
      line = el('div', 'ms-row'),
      tokens = el('div', 'ms-tokens');
    const filter = button(tr('筛选', 'Filter'), 'ms-filter', () => (panel === 'filters' ? close() : filters()));
    const field = el('label', 'u429-f');
    field.innerHTML =
      '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="6.5"/><path d="m20 20-4.2-4.2"/></svg>';
    const input = el('input', 'u429-in');
    input.type = 'text';
    input.autocomplete = 'off';
    input.spellcheck = false;
    input.maxLength = 220;
    input.placeholder = tr('搜索选手、道具、点位、武器或时间', 'Player, utility, callout, weapon or time');
    input.setAttribute('aria-label', tr('搜索回合与点位', 'Search rounds and callouts'));
    input.setAttribute('role', 'combobox');
    input.setAttribute('aria-expanded', 'false');
    input.setAttribute('aria-autocomplete', 'list');
    input.setAttribute('aria-controls', 'ms-suggestions');
    const kbd = el('kbd', 'u429-kb', /Mac|iPhone|iPad/.test(navigator.platform) ? '⌘ K' : 'Ctrl K');
    kbd.setAttribute('aria-hidden', 'true');
    field.append(input, kbd);
    const submit = button(tr('搜索', 'Search'), 'ms-go', () => run());
    const reset = button(
      '×',
      'ms-x',
      () => {
        clear();
        input.focus();
      },
      tr('清空搜索', 'Clear search')
    );
    const switcher = el('select', 'ms-scope');
    switcher.setAttribute('aria-label', tr('搜索地图范围', 'Search map scope'));
    if (!replay) line.append(switcher);
    line.append(filter, field, submit, reset);
    const body = el('div', 'ms-pop'),
      content = el('div', 'ms-content');
    const dd = el('div', 'u429-dd'),
      pill = el('i', 'u429-pill'),
      lb = el('div', 'u429-lb');
    lb.id = 'ms-suggestions';
    lb.setAttribute('role', 'listbox');
    pill.setAttribute('aria-hidden', 'true');
    dd.append(pill, lb);
    const live = el('div', 'u429-live');
    live.setAttribute('role', 'status');
    const foot = el('div', 'ms-foot'),
      summary = button('', 'ms-summary', () => (panel === 'results' ? close() : showResults()));
    const previous = button('‹', 'ms-step', () => go(cursor - 1), tr('上一条', 'Previous match'));
    const next = button('›', 'ms-step', () => go(cursor + 1), tr('下一条', 'Next match'));
    const stop = button(tr('停止', 'Stop'), 'ms-cancel', () => {
      cancel();
      update();
    });
    foot.append(summary, stop);
    if (replay) foot.append(previous, next);
    const tabs = el('div', 'ms-tabs'),
      note = el('div', 'ms-note');
    const dismiss = button('×', 'ms-x', close, tr('收起', 'Collapse'));
    body.append(tabs, dd, content, note);
    box.append(line, tokens, foot, body, live);
    root.append(box);
    const count = () => sections.reduce((n, g) => n + g.total, 0);
    const label = (field, value) => source[field]?.find((item) => item.value === value)?.label || '';
    const areaName = (p) => p && (en ? p.en : p.zh);
    function keyLabel(t) {
      return ['area', 'landing', 'target', 'team'].includes(t.field) ? labels[t.field] + ' · ' + t.label : t.label;
    }
    const describe = (items) => Object.values(items).map(keyLabel).join('  ');
    function close() {
      panel = '';
      body.hidden = true;
      root.classList.remove('is-open', 'ms-visible');
      filter.setAttribute('aria-expanded', 'false');
      input.setAttribute('aria-expanded', 'false');
      input.removeAttribute('aria-activedescendant');
    }
    function show(mode) {
      if (panel !== mode) body.scrollTop = 0;
      panel = mode;
      body.hidden = false;
      root.classList.add('ms-visible');
      root.classList.toggle('is-open', mode === 'suggest');
      filter.setAttribute('aria-expanded', String(mode === 'filters'));
      input.setAttribute('aria-expanded', String(mode === 'suggest'));
      if (mode !== 'suggest') input.removeAttribute('aria-activedescendant');
      dd.hidden = mode !== 'suggest';
      content.hidden = mode === 'suggest';
      note.textContent = '';
      tabs.replaceChildren();
      content.replaceChildren();
      const rect = root.getBoundingClientRect(),
        above = rect.top,
        below = innerHeight - rect.bottom;
      const up = replay ? above >= Math.min(255, below) : below < 255 && above > below;
      root.classList.toggle('ms-up', up);
      body.style.maxHeight = Math.min(504, Math.max(185, (up ? above : below) - 16)) + 'px';
    }
    function cancel() {
      generation++;
      controller?.abort();
      worker?.terminate();
      worker = null;
      pending = false;
    }
    function invalidate() {
      cancel();
      sections = [];
      failures = [];
      finished = jobs = 0;
      cursor = -1;
      foot.hidden = true;
    }
    function clear() {
      close();
      invalidate();
      applied = {};
      tab = '';
      input.value = '';
      live.textContent = '';
      chips();
    }
    function chips() {
      tokens.replaceChildren();
      for (const [key, t] of Object.entries(applied)) {
        const b = button(
          keyLabel(t) + ' ×',
          'ms-tag',
          () => {
            delete applied[key];
            invalidate();
            chips();
            if (Object.keys(applied).length) run(applied);
            else {
              close();
              input.focus();
            }
          },
          tr('移除 ', 'Remove ') + keyLabel(t)
        );
        tokens.append(b);
      }
      tokens.hidden = !tokens.childElementCount;
      reset.hidden = !input.value && tokens.hidden;
      input.placeholder = tokens.hidden
        ? tr('搜索选手、道具、点位、武器或时间', 'Player, utility, callout, weapon or time')
        : tr('继续添加条件…', 'Add another condition…');
    }
    function setSource() {
      selected = !replay && switcher.value !== '*' ? demos.filter((d) => d.map === currentMap) : demos;
      source = query.catalog(selected, areas, en, teamIdentity);
      clear();
      filter.disabled = input.disabled = submit.disabled = !selected.length;
      if (!selected.length) input.placeholder = tr('先在比赛来源中勾选录像', 'Select recordings to search');
    }
    switcher.onchange = setSource;
    function refresh() {
      const data = scope();
      if (
        currentMap === data.map &&
        aliases === data.aliases &&
        demos.length === data.demos.length &&
        demos.every((d, i) => d === data.demos[i]) &&
        source
      )
        return;
      currentMap = data.map;
      aliases = data.aliases;
      demos = data.demos;
      blobs.clear();
      root.hidden = replay && !demos.length;
      if (!replay) {
        const all = switcher.value === '*';
        const here = demos.filter((d) => d.map === currentMap).length;
        switcher.replaceChildren(
          new Option(tr('当前地图', 'Current map') + ' · ' + here, 'current'),
          new Option(tr('全部已选地图', 'All selected maps') + ' · ' + demos.length, '*')
        );
        switcher.value = all || (!here && demos.length) ? '*' : 'current';
      }
      setSource();
    }
    function paint(jumpTo) {
      [...lb.children].forEach((n, i) => n.setAttribute('aria-selected', String(i === active)));
      if (jumpTo) {
        pill.style.transition = 'none';
        void pill.offsetWidth;
      }
      pill.style.setProperty('--py', Math.max(0, active) * 40 + 'px');
      pill.style.setProperty('--po', active >= 0 ? 1 : 0);
      if (jumpTo) {
        void pill.offsetWidth;
        pill.style.transition = '';
      }
      if (active >= 0) input.setAttribute('aria-activedescendant', 'ms-choice-' + active);
      else input.removeAttribute('aria-activedescendant');
    }
    function parsed() {
      return query.read(input.value, source, applied, en);
    }
    function suggest() {
      if (input.disabled) return;
      show('suggest');
      reset.hidden = !input.value && tokens.hidden;
      const draft = parsed();
      const all = query.suggest(input.value, source, applied, en);
      const categories = ['', 'player', 'utility', 'place', 'kind', 'state', 'weapon', 'team', 'time'];
      const group = (field) =>
        ['landing', 'area'].includes(field) ? 'place' : field === 'target' ? 'player' : field;
      for (const key of categories) {
        const b = button(key ? labels[key] : tr('全部', 'All'), 'ms-tab', () => {
          tab = key;
          input.focus();
          suggest();
        });
        b.setAttribute('aria-pressed', String(key === tab));
        tabs.append(b);
      }
      tabs.append(dismiss);
      choices = all;
      if (tab) {
        const key =
          group(draft.forced) === tab
            ? draft.forced
            : tab === 'player' && draft.tokens.player
              ? 'target'
              : tab === 'place' && (draft.tokens.landing || draft.tokens.place) && draft.tokens.utility
                ? 'area'
                : tab;
        const list =
          key === 'time'
            ? [query.time(0, 5, en), query.time(5, 20, en), query.time(20, 50, en), query.time(50, null, en)]
            : source[key];
        choices = all.filter((c) => c.item?.field === key);
        for (const { item } of query.matches(list, draft.rest, source)) {
          if (
            choices.some((c) => c.item === item || (c.item?.value === item.value && c.item.label === item.label))
          )
            continue;
          choices.push({ tokens: { ...draft.tokens, [item.field]: item }, item });
          if (choices.length >= 30) break;
        }
      }
      lb.replaceChildren();
      active = choices.length ? 0 : -1;
      const term = draft.rest || input.value.trim().split(/\s+/).pop().toLowerCase();
      choices.forEach(({ tokens: items, item }, i) => {
        const option = el('div', 'u429-o');
        option.setAttribute('role', 'option');
        option.id = 'ms-choice-' + i;
        option.style.setProperty('--i', Math.min(i, 5));
        const s = describe(items),
          ix = s.toLowerCase().indexOf(term),
          desc = el('span', 'u429-t');
        if (term && ix >= 0)
          desc.append(s.slice(0, ix), el('mark', '', s.slice(ix, ix + term.length)), s.slice(ix + term.length));
        else desc.textContent = s;
        const icon = el(
          'span',
          'u429-ic is-av',
          item?.field === 'player' ? item.label[0].toUpperCase() : item ? '＋' : '↵'
        );
        icon.setAttribute('aria-hidden', 'true');
        option.title = s;
        option.append(
          icon,
          desc,
          el('span', 'u429-m', item ? labels[item.field] : tr('搜索', 'Search')),
          el('span', 'u429-en', '↵')
        );
        option.onpointermove = () => {
          if (i !== active) {
            active = i;
            paint(false);
          }
        };
        option.onclick = () => choose(i, true);
        lb.append(option);
      });
      if (!choices.length)
        lb.append(
          el(
            'div',
            'u429-no',
            tr('未找到这个条件，试试筛选或用空格分词。', 'Unknown term. Try Filter or separate terms with spaces.')
          )
        );
      note.textContent = tr(
        '例如「闪光弹 中路 0-30秒」或「CT AK 击杀」 · Tab 补全',
        'Try “flashes middle 1:55-1:25” or “CT AK kills” · Tab to complete'
      );
      paint(true);
      live.textContent = choices.length + tr(' 条联想', ' suggestions');
    }
    function choose(i, submitNow) {
      const c = choices[i];
      if (!c) return;
      if (submitNow) run(c.tokens);
      else {
        invalidate();
        applied = c.tokens;
        input.value = '';
        tab = '';
        chips();
        input.focus();
        suggest();
      }
    }
    dd.onmousedown = (e) => e.preventDefault();
    input.oninput = (e) => {
      if (!e.isComposing) {
        tab = '';
        suggest();
      }
    };
    input.oncompositionend = suggest;
    input.onclick = () => {
      if (panel !== 'suggest') suggest();
    };
    input.onkeydown = (e) => {
      if (e.isComposing || e.keyCode === 229) return;
      if (['ArrowDown', 'ArrowUp'].includes(e.key)) {
        e.preventDefault();
        if (panel !== 'suggest') {
          suggest();
          return;
        }
        if (!choices.length) return;
        active = (active + (e.key === 'ArrowDown' ? 1 : -1) + choices.length) % choices.length;
        paint(false);
        lb.children[active].scrollIntoView({ block: 'nearest' });
      } else if (
        e.key === 'Enter' ||
        (e.key === 'Tab' && !e.shiftKey && input.value && panel === 'suggest' && active >= 0)
      ) {
        e.preventDefault();
        if (panel === 'suggest' && active >= 0 && (input.value || tab || active > 0))
          choose(active, e.key === 'Enter');
        else run();
      } else if (e.key === 'Backspace' && !input.value && !tokens.hidden) {
        delete applied[Object.keys(applied).pop()];
        invalidate();
        chips();
        suggest();
      }
    };
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && panel) {
        e.preventDefault();
        close();
        input.focus({ preventScroll: true });
      } else if (
        (e.ctrlKey || e.metaKey) &&
        e.key.toLowerCase() === 'k' &&
        !input.disabled &&
        root.getClientRects().length &&
        !document.querySelector('dialog[open]')
      ) {
        e.preventDefault();
        input.focus();
        input.select();
        suggest();
      }
    });
    document.addEventListener('pointerdown', (e) => {
      if (panel && !root.contains(e.target)) close();
    });
    root.addEventListener('focusout', (e) => {
      if (e.relatedTarget && !root.contains(e.relatedTarget)) close();
    });
    function title(text) {
      tabs.append(el('strong', '', text), dismiss);
    }
    function filters() {
      const draft = parsed(),
        selectedTokens = draft.complete ? draft.tokens : applied;
      show('filters');
      title(tr('筛选回合', 'Filter rounds'));
      const form = el('form', 'ms-grid'),
        dropdowns = {};
      function field(name, control) {
        const wrap = el('label', '', name);
        wrap.append(control);
        form.append(wrap);
        return control;
      }
      for (const f of [
        'kind',
        'player',
        'team',
        'side',
        'utility',
        'landing',
        'area',
        'state',
        'weapon',
        'target',
        'phase',
        'outcome',
        'place',
        'map',
        'headshot',
        'afterKill',
      ]) {
        const list = source[f].slice();
        if (selectedTokens[f] && !list.includes(selectedTokens[f])) list.unshift(selectedTokens[f]);
        if (!list.length || (f === 'map' && list.length === 1)) continue;
        const select = el('select');
        select.append(new Option(tr('不限', 'Any'), ''));
        for (const [i, opt] of list.entries()) {
          const mapList =
            opt.byMap && source.map.length > 1 ? ' · ' + [...opt.byMap.keys()].map(query.mapLabel).join('/') : '';
          const option = new Option(opt.label + mapList, String(i));
          option.selected = selectedTokens[f] === opt;
          select.append(option);
        }
        dropdowns[f] = { control: field(labels[f], select), list };
      }
      function numberField(name, val, min, step) {
        const n = el('input');
        n.type = 'number';
        n.min = min;
        n.step = step;
        n.value = val ?? '';
        n.placeholder = tr('不限', 'Any');
        return field(name, n);
      }
      const round = numberField(labels.round, selectedTokens.round?.value, 1, 1);
      const start = numberField(
        tr('开局后起始秒', 'From (elapsed s)'),
        selectedTokens.time?.value.start,
        0,
        'any'
      );
      const end = numberField(tr('开局后结束秒', 'To (elapsed s)'), selectedTokens.time?.value.end, 0, 'any');
      const actions = el('div', 'ms-actions');
      const apply = button(tr('显示结果', 'Show matches'), 'ms-go');
      apply.type = 'submit';
      actions.append(
        button(tr('重置', 'Reset'), 'ms-cancel', () => {
          clear();
          filters();
        }),
        apply
      );
      form.append(actions);
      content.append(form);
      note.textContent = tr(
        '区域按雷达近似划分。道具按出手时间检索，站位指投掷起点，落点指生效位置。',
        'Approximate radar areas. Utility time is release time. Filter origin and landing separately.'
      );
      if (!draft.complete) note.textContent = tr('未识别的输入未加入筛选。', 'Unrecognized text is not applied.');
      form.onsubmit = (e) => {
        e.preventDefault();
        const next = {};
        for (const [key, { control, list }] of Object.entries(dropdowns))
          if (control.value !== '') next[key] = list[+control.value];
        if (round.value) next.round = query.token('round', +round.value, 'R' + round.value);
        if (start.value || end.value) {
          const a = +start.value || 0,
            b = end.value ? +end.value : null;
          if (b != null && b < a) {
            note.textContent = tr('结束秒不能早于起始秒。', 'End must be at or after the start.');
            end.focus();
            return;
          }
          next.time = query.time(a, b, en);
        }
        run(next);
      };
    }
    function statusText() {
      const n = count();
      if (pending) return tr('检索中 ', 'Searching ') + finished + '/' + jobs + ' · ' + n + tr(' 条', ' matches');
      const ntext = n + tr(' 条结果', ' matches');
      return (
        (cursor >= 0 ? cursor + 1 + ' / ' + n : ntext) +
        (!replay ? ' · ' + sections.filter((g) => g.total).length + tr(' 场', ' demos') : '') +
        (finished < jobs ? tr(' · 已停止', ' · Stopped') : '') +
        (failures.length ? ' · ' + failures.length + tr(' 场失败', ' failed') : '')
      );
    }
    function update() {
      foot.hidden = false;
      summary.textContent = statusText();
      live.textContent = summary.textContent;
      previous.disabled = cursor <= 0 || pending;
      next.disabled = cursor >= count() - 1 || pending;
      stop.hidden = !pending;
      if (panel === 'results') showResults();
    }
    function go(index) {
      const g = sections[0];
      if (!g || pending || index < 0 || index >= g.total) return;
      if (index < g.offset || index >= g.offset + g.hits.length) {
        const offset = Math.floor(index / pageSize) * pageSize;
        g.hits = window.MatchEngine.search(g.demo, g.q, { offset, limit: pageSize }).hits;
        g.offset = offset;
      }
      jump(g.hits[index - g.offset]);
      cursor = index;
      close();
      update();
    }
    function hitView(g, h, i) {
      const row = el(replay ? 'button' : 'a', 'ms-hit');
      if (replay) {
        row.type = 'button';
        row.onclick = () => go(i);
        if (cursor === i) row.setAttribute('aria-current', 'true');
      } else {
        const params = new URLSearchParams({
          demo: g.demo.synthetic ? 'sample' : g.demo.id,
          round: h.round,
          t: h.t,
        });
        if (h.utilityId) params.set('utility', h.utilityId);
        else if (h.player) params.set('focusPlayer', h.player);
        row.href = (window.ReplayHostedBase || '/') + '?' + params;
        row.target = '_blank';
        row.rel = 'noopener';
      }
      const stamp = el('span', 'ms-when');
      stamp.append(
        el('b', '', 'R' + h.round),
        el('span', '', h.elapsed == null ? '—' : '+' + Number(h.elapsed.toFixed(2)) + 's')
      );
      const text = el('span', 'ms-desc');
      const headline = el('span', '');
      const actor = el('strong', h.side === 3 ? 'ms-ct' : h.side === 2 ? 'ms-t' : '', h.name || '—');
      const what = h.utility ? label('utility', h.utility) || h.utility : label('kind', h.kind);
      headline.append(actor, '  ' + what + (h.headshot ? ' · ' + labels.headshot : ''));
      if (h.targetName) headline.append('  ' + (h.kind === 'death' ? '← ' : '→ ') + h.targetName);
      const parts = [];
      if (h.utility) parts.push((areaName(h.area) || '?') + ' → ' + (areaName(h.landing) || '?'));
      else if (h.area) parts.push(areaName(h.area));
      if (h.kind === 'position' && h.endT > h.t) parts.push((h.endT - h.t).toFixed(1) + 's');
      if (h.weapon && !h.utility) parts.push(h.weapon);
      if (h.state) parts.push(label('state', h.state));
      if (h.phase) parts.push(label('phase', h.phase));
      if (h.team) parts.push(h.team);
      if (h.side) parts.push(label('side', h.side));
      if (h.outcome) parts.push(label('outcome', h.outcome));
      text.append(headline, el('small', '', parts.filter(Boolean).join(' · ')));
      row.append(stamp, text, el('span', 'ms-arrow', replay ? '›' : '↗'));
      return row;
    }
    function renderGroup(group) {
      const g = el('div', 'ms-group');
      if (!replay)
        g.append(
          el('strong', 'ms-demo', query.mapLabel(group.demo.map) + ' · ' + group.demo.name + ' · ' + group.total)
        );
      const list = el('div', 'ms-list');
      group.hits.forEach((h, i) => list.append(hitView(group, h, group.offset + i)));
      g.append(list);
      if (group.total > pageSize) {
        const nav = el('div', 'ms-pager');
        const back = button(tr('上一页', 'Prev'), 'ms-cancel', () => page(group, -1));
        const more = button(tr('下一页', 'Next'), 'ms-cancel', () => page(group, 1));
        back.disabled = group.offset === 0 || pending;
        more.disabled = group.offset + group.hits.length >= group.total || pending;
        nav.append(
          back,
          el('span', '', group.offset + 1 + '–' + (group.offset + group.hits.length) + ' / ' + group.total),
          more
        );
        g.append(nav);
      }
      return g;
    }
    function showResults() {
      const last = panel === 'results' ? body.scrollTop : 0;
      show('results');
      title(statusText());
      const results = sections.filter((g) => g.total);
      if (!results.length)
        content.append(
          el(
            'p',
            'ms-info',
            pending
              ? tr('正在读取比赛数据…', 'Reading match data…')
              : tr('没有符合条件的记录。试试移除部分条件。', 'No matching observations. Try removing a filter.')
          )
        );
      // Keep large multi-map searches navigable without rendering thousands of rows.
      for (const g of results) {
        if (results.length > 1) {
          const details = el('details', 'ms-match');
          details.append(
            el('summary', '', query.mapLabel(g.demo.map) + ' · ' + g.demo.name + '  (' + g.total + ')')
          );
          details.ontoggle = () => {
            g.open = details.open;
            if (details.open && !details.querySelector('.ms-group')) details.append(renderGroup(g));
          };
          details.open = g.open ?? g === results[0];
          content.append(details);
        } else content.append(renderGroup(g));
      }
      if (failures.length)
        content.append(
          el(
            'p',
            'ms-warning',
            tr('未能读取，请确认解析完成后重试。', 'Could not read. Check parsing and retry. ') +
              failures.join(' / ')
          )
        );
      if (
        applied.state &&
        sections.some((g) => !g.hasMovement) &&
        ['idle', 'run', 'walk', 'air', 'crouch'].includes(applied.state.value)
      ) {
        content.append(
          el(
            'p',
            'ms-warning',
            tr(
              '部分旧缓存缺少移动记录，重新解析可补齐。',
              'Some old caches lack movement data. Reparse them to update.'
            )
          )
        );
      }
      note.textContent =
        tr('时间从冻结结束起算。点位为雷达近似区域。', 'Times start at freeze end. Radar areas are approximate.') +
        (replay ? '' : tr(' 点击记录打开对应回合。', ' Open a hit to replay the round.'));
      if (applied.target && applied.utility?.value === 'flash')
        note.textContent += tr(
          ' 仅统计有致盲记录的目标，旧缓存可能缺失。',
          ' Flash targets require recorded blindness. Old caches may lack it.'
        );
      if (sections.some((g) => g.hits.some((h) => h.kind === 'position')))
        note.textContent += tr(
          ' 连续站位合并，显示段首信息。',
          ' Position intervals show the first matching sample.'
        );
      body.scrollTop = last;
    }
    async function searchOne(demo, q, offset, signal) {
      const options = { limit: pageSize, offset };
      // A streamed replay only has the current round expanded. Search the
      // full projection (or the original private Blob) like map analysis.
      if (replay && !demo.stream) return window.MatchEngine.search(demo, q, options);
      const local = demo.id.startsWith('local-');
      const light = q.kind === 'utility' || q.utility || q.landing || q.afterKill;
      const suffix = new URLSearchParams();
      if (light) suffix.set('utility', '1');
      if (demo.synthetic && en) suffix.set('lang', 'en');
      const path = demo.synthetic ? '/api/sample' : '/api/demos/' + encodeURIComponent(demo.id);
      const url = local ? path : path + '/search' + (suffix.size ? '?' + suffix : '');
      let blob = blobs.get(url);
      if (!blob) {
        // Local IDs must never be sent to the hosted API, even if storage fails.
        const res = await (local ? window.ReplayOfflineStore.fetch(url, { signal }) : fetch(url, { signal }));
        if (!res.ok) throw new Error('Search data unavailable');
        blob = await res.blob();
        signal.throwIfAborted();
        const budget = 48 * 1024 * 1024;
        if (blob.size <= budget) {
          let bytes = blob.size;
          for (const entry of blobs.values()) bytes += entry.size;
          while (bytes > budget) {
            const key = blobs.keys().next().value;
            bytes -= blobs.get(key).size;
            blobs.delete(key);
          }
          blobs.set(url, blob);
        }
      }
      return new Promise((resolve, reject) => {
        worker ??= new Worker('./search-worker.js');
        const cancelled = () => reject(signal.reason);
        signal.addEventListener('abort', cancelled, { once: true });
        worker.onerror = () => {
          signal.removeEventListener('abort', cancelled);
          worker.terminate();
          worker = null;
          reject(new Error('Search failed'));
        };
        worker.onmessage = ({ data }) => {
          signal.removeEventListener('abort', cancelled);
          if (data.error) reject(new Error('Bad search data'));
          else resolve(data);
        };
        worker.postMessage({ blob, query: q, options, map: demo.map });
      });
    }
    async function page(g, direction) {
      if (pending) return;
      const ticket = generation,
        offset = g.offset + direction * pageSize;
      if (offset < 0 || offset >= g.total) return;
      controller = new AbortController();
      pending = true;
      update();
      try {
        const data = await searchOne(g.demo, g.q, offset, controller.signal);
        if (ticket !== generation) return;
        Object.assign(g, data, { offset });
      } catch {
        if (ticket === generation) failures.push(g.demo.name);
      } finally {
        if (ticket === generation) {
          pending = false;
          worker?.terminate();
          worker = null;
          update();
          const group = content.querySelectorAll('.ms-match')[[...sections.filter((s) => s.total)].indexOf(g)];
          body.scrollTop = group?.offsetTop || 0;
        }
      }
    }
    async function run(items) {
      if (!items) {
        const result = parsed();
        if (!result.complete) {
          input.focus();
          suggest();
          return;
        }
        items = result.tokens;
      }
      if (!Object.keys(items).length) {
        input.focus();
        suggest();
        return;
      }
      invalidate();
      applied = items;
      tab = '';
      input.value = '';
      input.blur();
      chips();
      const ticket = generation;
      const tasks = selected.map((demo) => ({ demo, q: query.compile(items, demo) })).filter((task) => task.q);
      jobs = tasks.length;
      controller = new AbortController();
      pending = true;
      showResults();
      update();
      for (const { demo, q } of tasks) {
        if (ticket !== generation) return;
        try {
          const data = await searchOne(demo, q, 0, controller.signal);
          if (ticket !== generation) return;
          sections.push({ demo, q, ...data, offset: 0 });
        } catch {
          if (ticket !== generation) return;
          failures.push(demo.name);
        }
        finished++;
        if (finished < jobs) update();
      }
      if (ticket !== generation) return;
      pending = false;
      worker?.terminate();
      worker = null;
      update();
    }
    refresh();
    return { refresh };
  }
  window.MatchSearch = { mount };
})();
