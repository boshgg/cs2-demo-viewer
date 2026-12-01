(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.ReplayTrades = api;
})(typeof window === 'object' ? window : globalThis, function () {
  'use strict';
  const matches = (value, selected) => !selected || selected === 'all' || String(value) === String(selected);
  const identity = (id, demo) => /^\d{17}$/.test(id) ? id : demo + ':' + id;
  function analyze(reports, filter = {}, seconds = 5) {
    const pairs = new Map();
    let unknownRounds = 0;
    for (const demo of reports) {
      const byRound = new Map();
      for (const k of demo.kills || []) {
        if (!byRound.has(k.round)) byRound.set(k.round,[]);
        byRound.get(k.round).push(k);
      }
      for (const r of demo.rounds || []) {
        if (!matches(r.number,filter.round) || !matches(r.half,filter.half)) continue;
        const teamAllowed = team => team && matches(team.side,filter.side) && matches(team.teamKey,filter.team) && (!filter.selected || filter.selected(team.teamKey));
        if (![r.ct,r.t].some(teamAllowed)) continue;
        if (!Number.isFinite(r.combatEnd)) { unknownRounds++; continue; }
        const kills = (byRound.get(r.number) || []).filter(k =>
          Number.isFinite(k.time) && k.time >= r.freezeEnd && (k.time < r.combatEnd || (k.time === r.combatEnd && k.index < r.combatEndEvent)) &&
          k.killerId && k.victimId && k.killerId !== k.victimId &&
          [2,3].includes(k.killerSide) && [2,3].includes(k.victimSide) && k.killerSide !== k.victimSide
        ).sort((a,b) => a.time-b.time || a.index-b.index);
        // A revenge kill credits only the latest as-yet untraded death to this opponent.
        const byKiller = new Map(), responses = new Map();
        for (const k of kills) {
          const previous = byKiller.get(k.victimId);
          if (previous && previous.victimSide === k.killerSide && k.killerId !== previous.victimId && k.time-previous.time <= seconds + 1e-6) {
            responses.set(previous, k);
          }
          byKiller.delete(k.victimId);
          byKiller.set(k.killerId,k);
        }
        for (const k of kills) {
          const team = k.victimSide === 3 ? r.ct : r.t, reply = responses.get(k);
          if (!teamAllowed(team) || (filter.player && filter.player !== k.victimId && filter.player !== reply?.killerId)) continue;
          const key = JSON.stringify([team.teamKey || demo.id,k.victimSide,identity(k.victimId,demo.id),reply ? identity(reply.killerId,demo.id) : null]);
          if (!pairs.has(key)) pairs.set(key,{team:team.name,side:k.victimSide,first:k.victim || k.victimId,partner:reply ? reply.killer || reply.killerId : '',seconds:0,examples:[]});
          const row = pairs.get(key), delta = reply ? reply.time-k.time : null;
          if (reply) row.seconds += delta;
          row.examples.push({id:demo.id,name:demo.name,map:demo.map,round:r.number,time:k.time,start:r.freezeEnd,end:r.end,killer:k.killer || k.killerId,delta});
        }
      }
    }
    return { rows: [...pairs.values()].sort((a,b)=>b.examples.length-a.examples.length || a.first.localeCompare(b.first)), unknownRounds };
  }
  function render(doc, container, reports, filter, replay) {
    if (!container) return;
    const element = (tag,text) => {const n=doc.createElement(tag); if (text != null) n.textContent = text; return n;};
    let select = container.querySelector('select');
    if (!select) {
      const label = element('label','补枪窗口 ');
      select = element('select');
      for (const value of [3,5]) { const option=element('option',value+' 秒'); option.value=String(value); select.append(option); }
      select.value='5'; label.append(select); container.append(label,element('div'));
    }
    const result = container.lastElementChild;
    function update() {
      const { rows, unknownRounds } = analyze(reports,filter,Number(select.value));
      result.replaceChildren();
      const deaths=rows.reduce((n,r)=>n+r.examples.length,0), trades=rows.filter(r=>r.partner).reduce((n,r)=>n+r.examples.length,0);
      const note=element('p','敌方击杀 '+deaths+' 次 · 已补 '+trades+' · 未补 '+(deaths-trades)+' · 缺少交战时间边界 '+unknownRounds+' 回合');
      note.className='micro'; result.append(note);
      for (const row of rows) {
        const details=element('details');
        const title=[row.team, row.side===3?'CT':'T', row.first+' → '+(row.partner || '未补枪'), row.examples.length+' 次'];
        if (row.partner) title.push('平均 '+(row.seconds/row.examples.length).toFixed(2)+' 秒');
        details.append(element('summary',title.join(' · ')));
        details.addEventListener('toggle',()=> {
          if (!details.open || details.childElementCount > 1) return;
          const play = element('button','连续回看这组片段'), status=element('span','');
          play.type='button'; play.className='button secondary';
          play.onclick=()=> {
            const ok=doc.defaultView.ReplayClips.open(row.examples.map(e=>({
              id:e.id,start:Math.max(e.start,e.time-3),end:Math.min(e.end,e.time+Number(select.value)+2),
              label:row.first+' · 第 '+e.round+' 回合 · '+(row.partner || '未补枪')
            })));
            if (!ok) status.textContent='无法打开片段列表，可点击下方回放。';
          };
          details.append(play,status);
          const list=element('ul');
          for (const e of row.examples) {
            const li=element('li'), link=element('a',e.name+' · '+e.map+' · 第 '+e.round+' 回合 · 对手 '+e.killer+(e.delta == null?'':' · '+e.delta.toFixed(2)+' 秒后补枪')+' ↗');
            link.href=replay(e.id,Math.max(0,e.time-3)); link.target='_blank'; link.rel='noopener'; li.append(link); list.append(li);
          }
          details.append(list);
        });
        result.append(details);
      }
    }
    select.onchange=update;
    update();
  }
  return {analyze, render};
});
