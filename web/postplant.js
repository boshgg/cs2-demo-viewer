(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.ReplayPostPlant = api;
})(typeof window === 'object' ? window : globalThis, function () {
  'use strict';
  function groups(reports, filter = {}) {
    const rows = new Map();
    for (const demo of reports) {
      for (const round of demo.rounds || []) {
        const p = round.postPlant;
        if (!p || (filter.round && Number(filter.round) !== round.number) || (filter.half && Number(filter.half) !== round.half)) continue;
        for (const [slot, side] of [['t', 2], ['ct', 3]]) {
          const team = round[slot];
          if (!team || (filter.side && filter.side !== 'all' && Number(filter.side) !== side) || (filter.team && filter.team !== team.teamKey) || (filter.selected && !filter.selected(team.teamKey))) continue;
          const strength = Number.isInteger(p.tAlive) && Number.isInteger(p.ctAlive) ? p.tAlive + ' T / ' + p.ctAlive + ' CT' : '人数未知';
          const key = JSON.stringify([demo.map, team.teamKey || demo.id, side, p.site, strength]);
          if (!rows.has(key)) rows.set(key, { map:demo.map, team:team.name, side, site:p.site, strength, won:0, decided:0, defused:0, examples:[] });
          const row = rows.get(key);
          if (p.outcome === 'defused') row.defused++;
          if (p.outcome !== 'unknown') {
            row.decided++;
            if (side === 2 ? p.outcome === 'tWin' : ['ctWin','defused'].includes(p.outcome)) row.won++;
          }
          row.examples.push({ id: demo.id, name:demo.name, round:round.number, time:p.time, outcome:p.outcome });
        }
      }
    }
    return [...rows.values()].sort((a,b) => b.examples.length - a.examples.length || String(a.team).localeCompare(b.team));
  }
  function render(doc, root, reports, filter, replay) {
    if (!root) return;
    const element = (tag, text) => { const node = doc.createElement(tag); if (text != null) node.textContent = text; return node; };
    const rows = groups(reports,filter);
    root.replaceChildren();
    if (!rows.length) { root.textContent = '当前筛选下无已记录下包回合。'; return; }
    for (const row of rows) {
      const details = element('details'), role = row.side === 2 ? 'T 守包' : 'CT 回防';
      const rate = row.decided ? Math.round(row.won * 100 / row.decided) + '%' : '—';
      details.append(element('summary', [row.team, row.map, row.site, role, row.strength, row.examples.length+' 回合', '胜 '+row.won+'/'+row.decided+'（'+rate+'）', '已拆 '+row.defused].join(' · ')));
      details.addEventListener('toggle', () => {
        if (!details.open || details.childElementCount > 1) return;
        const list = element('ul');
        for (const e of row.examples) {
          const li = element('li'), link = element('a', e.name+' · 第 '+e.round+' 回合 · '+({defused:'CT 拆包',ctWin:'CT 胜',tWin:'T 守住',unknown:'结果未知'}[e.outcome])+' ↗');
          link.href = replay(e.id,e.time); link.target = '_blank'; link.rel = 'noopener'; li.append(link); list.append(li);
        }
        details.append(list);
      });
      root.append(details);
    }
  }
  return { groups, render };
});
