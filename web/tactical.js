'use strict';

window.TacticalSearch = {
  mount({ getScope, unproject }) {
    const get = (id) => document.getElementById('tactic-' + id);
    const key = 'cs2-tactical-zones-v1',
      coords = ['minX', 'maxX', 'minY', 'maxY'];
    const dialog = get('dialog'),
      radar = get('radar'),
      zoneList = get('zones');
    let zones = [],
      scope = null,
      region = null,
      drag = null,
      search = null,
      report = null,
      origin,
      extent;
    try {
      const v = JSON.parse(localStorage.getItem(key));
      if (Array.isArray(v)) zones = v;
    } catch {}
    const floorName = { all: '全部楼层', lower: '下层', upper: '上层' };
    const project = (p) => ({ x: (p.x - origin.x) / extent, y: (origin.y - p.y) / extent });
    const world = (p) => ({ x: origin.x + p.x * extent, y: origin.y - p.y * extent });
    const node = (tag, text) => {
      const el = document.createElement(tag);
      el.textContent = text ?? '';
      return el;
    };
    const putStatus = (text) => {
      get('status').textContent = text;
    };
    function valid(r) {
      return r && coords.every((k) => Number.isFinite(r[k])) && r.minX < r.maxX && r.minY < r.maxY;
    }
    function drawBase(canvas) {
      const ctx = canvas.getContext('2d'),
        w = canvas.width,
        h = canvas.height;
      ctx.fillStyle = '#111a20';
      ctx.fillRect(0, 0, w, h);
      if (scope.image) ctx.drawImage(scope.image, 0, 0, w, h);
      else {
        ctx.strokeStyle = '#364754';
        ctx.lineWidth = 1;
        for (let i = 0; i < 16; i++) {
          ctx.beginPath();
          ctx.moveTo((i * w) / 16, 0);
          ctx.lineTo((i * w) / 16, h);
          ctx.moveTo(0, (i * h) / 16);
          ctx.lineTo(w, (i * h) / 16);
          ctx.stroke();
        }
      }
      if (valid(region)) {
        const a = project({ x: region.minX, y: region.maxY }),
          b = project({ x: region.maxX, y: region.minY });
        ctx.fillStyle = 'rgba(42,201,183,.24)';
        ctx.strokeStyle = '#71e9de';
        ctx.lineWidth = 2;
        ctx.fillRect(a.x * w, a.y * h, (b.x - a.x) * w, (b.y - a.y) * h);
        ctx.strokeRect(a.x * w, a.y * h, (b.x - a.x) * w, (b.y - a.y) * h);
      }
      return ctx;
    }
    const player = window.TacticalPlayer.create({ get, project, drawBase });
    function stopQuery() {
      if (search) search.abort();
      search = null;
      get('cancel').hidden = true;
      get('search').disabled = false;
    }
    function clearResults() {
      stopQuery();
      player.setHits([], 3);
      report = null;
      get('results').hidden = true;
      get('hits').replaceChildren();
      get('failures').textContent = '';
    }
    function edit() {
      clearResults();
      putStatus('条件已更新，点击检索查看回合。');
    }
    function pick(r) {
      region = r ? Object.fromEntries(coords.map((k) => [k, r[k]])) : null;
      for (const k of coords) get(k).value = region ? String(region[k]) : '';
      drawBase(radar);
    }
    function populateZones(selected = '') {
      zoneList.replaceChildren(new Option('临时框选区域', ''));
      for (const z of zones)
        if (z.map === scope.map && z.floor === scope.floor && valid(z)) {
          zoneList.add(new Option(z.name, z.name));
        }
      zoneList.value = selected;
    }
    function open() {
      scope = getScope();
      origin = unproject({ x: 0, y: 0 });
      extent = unproject({ x: 1, y: 0 }).x - origin.x;
      clearResults();
      drag = null;
      const both = scope.demos.some((d) => d.synthetic) && scope.demos.some((d) => !d.synthetic);
      if (both) scope.demos = scope.demos.filter((d) => !d.synthetic);
      get('scope').textContent =
        (scope.map || '未选择地图') +
        ' · ' +
        floorName[scope.floor] +
        ' · ' +
        scope.demos.length +
        ' 场' +
        (both ? ' · 已排除合成示例' : '');
      get('team').replaceChildren(new Option('所选阵营全部战队', ''));
      for (const team of scope.teams) get('team').add(new Option(team.name, team.id));
      if (scope.selectedTeams?.size === 1) get('team').value = [...scope.selectedTeams][0];
      get('side').value = scope.side === '2' ? '2' : '3';
      populateZones();
      pick(null);
      get('name').value = '';
      putStatus(scope.demos.length ? '选择已有报点或拖动框选区域。' : '请先选择地图并将录像加入分析。');
      dialog.showModal();
    }
    function pointer(e) {
      const b = radar.getBoundingClientRect(),
        clamp = (n) => Math.max(0, Math.min(1, n));
      return world({ x: clamp((e.clientX - b.left) / b.width), y: clamp((e.clientY - b.top) / b.height) });
    }
    function dragging(e) {
      if (!drag || drag.id !== e.pointerId) return;
      const p = pointer(e),
        a = drag.start;
      pick({
        minX: Math.floor(Math.min(p.x, a.x)),
        maxX: Math.ceil(Math.max(p.x, a.x)),
        minY: Math.floor(Math.min(p.y, a.y)),
        maxY: Math.ceil(Math.max(p.y, a.y))
      });
    }
    get('open').onclick = open;
    get('close').onclick = () => dialog.close();
    dialog.addEventListener('close', () => {
      stopQuery();
      player.close();
      drag = null;
    });
    radar.onpointerdown = (e) => {
      if (!scope.map || !e.isPrimary || e.button !== 0) return;
      edit();
      zoneList.value = '';
      drag = { id: e.pointerId, start: pointer(e), old: region };
      radar.setPointerCapture(e.pointerId);
    };
    radar.onpointermove = dragging;
    radar.onpointerup = (e) => {
      if (drag?.id === e.pointerId) {
        dragging(e);
        drag = null;
      }
    };
    radar.onpointercancel = (e) => {
      if (drag?.id === e.pointerId) {
        pick(drag.old);
        drag = null;
      }
    };
    for (const k of coords)
      get(k).oninput = () => {
        edit();
        zoneList.value = '';
        region = Object.fromEntries(coords.map((i) => [i, get(i).valueAsNumber]));
        drawBase(radar);
      };
    zoneList.onchange = () => {
      edit();
      const saved = zones.find(
        (z) => z.map === scope.map && z.floor === scope.floor && z.name === zoneList.value
      );
      pick(saved);
      get('name').value = saved?.name || '';
    };
    get('save').onclick = () => {
      const name = get('name').value.trim();
      if (!scope.map || !valid(region) || !name) {
        putStatus('请先框选区域并填写报点名称。');
        return;
      }
      const z = { ...region, map: scope.map, floor: scope.floor, name };
      zones = zones.filter((o) => o.map !== z.map || o.floor !== z.floor || o.name !== z.name);
      zones.push(z);
      populateZones(name);
      try {
        localStorage.setItem(key, JSON.stringify(zones));
        putStatus('已保存报点 ' + name + '。');
      } catch {
        putStatus('报点已在当前页面保存，浏览器未允许持久保存。');
      }
    };
    for (const id of ['side', 'team', 'players', 'seconds', 'contact', 'name'])
      get(id).addEventListener('input', edit);
    function queryParameters() {
      const seconds = get('seconds').valueAsNumber,
        minPlayers = get('players').valueAsNumber;
      if (!scope.demos.length) throw Error('请先在地图分析中选择已解析的比赛。');
      if (!valid(region)) throw Error('请先框选有面积的区域，或输入完整坐标。');
      if (
        !Number.isInteger(seconds) ||
        seconds < 1 ||
        seconds > 180 ||
        !Number.isInteger(minPlayers) ||
        minPlayers < 1 ||
        minPlayers > 5
      )
        throw Error('开局时间为 1–180 秒，人数为 1–5 人。');
      return {
        map: scope.map,
        zone: { ...region, floor: scope.floor, lowerMaxZ: scope.lowerMaxZ },
        side: Number(get('side').value),
        seconds,
        minPlayers,
        firstContact: get('contact').checked
      };
    }
    async function queryDemo(id, query, signal) {
      const url =
        id === 'sample' ? '/api/sample/tactics' + (window.ReplayI18n?.sampleQuery || '') : '/api/demos/' + encodeURIComponent(id) + '/tactics';
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(query),
        signal
      });
      const data = await res.json();
      if (!res.ok || data.id !== id || !Array.isArray(data.hits)) throw Error(data.error || '录像无法读取');
      return data;
    }
    async function runSearch() {
      clearResults();
      let q;
      try {
        q = queryParameters();
      } catch (err) {
        putStatus(err.message);
        return;
      }
      const request = new AbortController();
      search = request;
      get('cancel').hidden = false;
      get('search').disabled = true;
      const summary = {
        q,
        name: get('name').value.trim() || '临时选区',
        team: get('team').selectedOptions[0].textContent,
        queries: new Map(),
        ids: [],
        hits: [],
        eligible: 0,
        unknown: 0,
        failed: [],
        synthetic: scope.demos.every((d) => d.synthetic)
      };
      const selectedKey = get('team').value;
      for (const [i, d] of scope.demos.entries()) {
        putStatus('正在检索 ' + (i + 1) + ' / ' + scope.demos.length + ' · ' + d.name);
        const teamIds = selectedKey ? scope.rawTeamIDs(d, selectedKey) : null;
        if (teamIds && !teamIds.length) continue;
        try {
          const data = await queryDemo(d.id, { ...q, teamIds }, request.signal);
          if (search !== request) return;
          summary.queries.set(d.id, { ...q, teamIds });
          summary.ids.push(d.id);
          summary.eligible += data.eligible;
          summary.unknown += data.unknown;
          for (const h of data.hits) summary.hits.push({ ...h, id: d.id, name: d.name, zone: q.zone });
        } catch (err) {
          if (search !== request) return;
          summary.failed.push(d.name + '（' + err.message + '）');
        }
      }
      if (search !== request) return;
      search = null;
      get('cancel').hidden = true;
      get('search').disabled = false;
      showResults(summary);
    }
    function description(r) {
      const h = r.hits,
        matched = new Set(h.map((x) => x.id)).size,
        wins = h.filter((x) => x.winner === r.q.side).length;
      const known = h.filter((x) => x.winner === 2 || x.winner === 3).length;
      return (
        '命中 ' +
        h.length +
        ' / ' +
        r.eligible +
        ' 个所选阵营回合，涉及 ' +
        matched +
        ' 场 · 获胜 ' +
        wins +
        ' / ' +
        known +
        ' 个已知胜负回合 · 证据不足 ' +
        r.unknown +
        ' 回合'
      );
    }
    function replayLink(h) {
      return (
        (window.ReplayHostedBase || '/') +
        '?' +
        new URLSearchParams({ demo: h.id, round: String(h.round), t: String(h.start) })
      );
    }
    function showResults(r) {
      report = r;
      putStatus(description(r));
      get('failures').textContent = r.failed.length
        ? '读取失败 ' +
          r.failed.length +
          ' 场，以上统计仅含成功读取的比赛。' +
          r.failed.slice(0, 3).join('、')
        : '';
      get('results').hidden = !r.hits.length;
      const side = r.q.side;
      get('compare').disabled = ![side, 5 - side].every((w) =>
        r.hits.some((h) => h.contact != null && h.winner === w)
      );
      get('compare').title = get('compare').disabled
        ? '需要至少一胜一负且均有首次交火时间'
        : '在两场雷达回放中同时比较';
      player.setHits(r.hits, side, (id, signal) =>
        queryDemo(id, { ...r.queries.get(id), withClips: true }, signal)
      );
      // Render the list incrementally while preserving access to every matching round.
      let cursor = 0;
      function more() {
        const fragment = document.createDocumentFragment(),
          end = Math.min(cursor + 50, r.hits.length);
        for (; cursor < end; cursor++) {
          const index = cursor,
            h = r.hits[index],
            row = node('div');
          row.className = 'tactic-hit';
          const a = node('a', '完整回放 ↗');
          a.href = replayLink(h);
          a.target = '_blank';
          a.rel = 'noopener';
          const name = node('button', h.name + ' · 第 ' + h.round + ' 回合');
          name.type = 'button';
          name.className = 'text-button';
          name.onclick = () => player.playlist(index);
          const result = h.winner === side ? '胜' : h.winner === 5 - side ? '负' : '未知';
          row.append(
            name,
            node(
              'p',
              (side === 3 ? 'CT' : 'T') +
                ' ' +
                result +
                ' · ' +
                h.entrants +
                ' 人进区 · ' +
                (h.contact != null
                  ? '首交火 ' + (h.contact - h.freezeEnd).toFixed(1) + ' 秒'
                  : '未记录首次交火')
            ),
            a
          );
          fragment.append(row);
        }
        if (cursor < r.hits.length) {
          const next = node('button', '继续显示回合');
          next.className = 'button quiet';
          next.onclick = () => {
            next.remove();
            more();
          };
          fragment.append(next);
        }
        get('hits').append(fragment);
      }
      more();
    }
    get('search').onclick = runSearch;
    get('cancel').onclick = () => {
      stopQuery();
      putStatus('检索已停止。');
    };
    get('playlist').onclick = () => player.playlist();
    get('compare').onclick = () => player.compare();
    get('ai').onclick = () => {
      if (!report) return;
      const r = report, q = r.q, z = q.zone;
      // Show both outcomes when present, then cover other matches before repeating a match.
      const examples = new Set([r.hits.find(h=>h.winner === q.side), r.hits.find(h=>h.winner === 5-q.side)].filter(Boolean));
      const represented = new Set([...examples].map(h=>h.id));
      for (const hit of r.hits) {
        if (examples.size>=8) break;
        if (!represented.has(hit.id)) { examples.add(hit); represented.add(hit.id); }
      }
      for(const hit of r.hits) { if(examples.size>=8) break; examples.add(hit); }
      const links = [...examples].map(h=>({id:h.id,name:h.name.slice(0,80),round:h.round,start:h.start}));
      const ids = [...new Set([...links.map(h=>h.id),...r.ids])].slice(0,8);
      const side = q.side === 3 ? 'CT' : 'T';
      const title = `${q.map} · ${r.team} ${side} · ${r.name}`;
      const text = [
        (r.synthetic ? '合成示例 · ' : '')+title,
        `${floorName[z.floor]}，X ${z.minX} 至 ${z.maxX}，Y ${z.minY} 至 ${z.maxY}。`,
        `冻结结束后的前 ${q.seconds} 秒，至少 ${q.minPlayers} 名不同存活队员进区。`+
          (q.firstContact ? '第一次敌对枪械命中时本方队员也在区内且在该时段内。' : '首次交火位置不限。'),
        description(r),
        `成功读取 ${r.ids.length} 场，读取失败 ${r.failed.length} 场。以下为代表回合。`
      ];
      for (const h of examples) {
        const outcome=h.winner === q.side ? '胜' : h.winner === 5-q.side ? '负' : '胜负未知';
        text.push(`${h.name.slice(0,80)} R${h.round} · ${h.entrants} 人 · ${outcome} ${replayLink(h)}`);
      }
      try {
        sessionStorage.setItem('cs2-tactical-handoff',JSON.stringify({ids,title,links,evidence:text.join('\n').slice(0,4000)}));
        location.assign((window.ReplayHostedBase || '/') + 'insights.html?tactics=1');
      } catch {
        putStatus('浏览器未允许传递检索证据。');
      }
    };
  }
};
