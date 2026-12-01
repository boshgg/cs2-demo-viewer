/* The comparison uses a fixed radar grid, so groups use identical spatial units. */
(function(root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.ReplayHeatCompare = api;
})(typeof self !== 'undefined' ? self : globalThis, function() {
  'use strict';
  const size = 96, regionSize = 8;
  function lineupsFromStatistics(demo, report) {
    if (report.id !== demo.id || !Array.isArray(report.impact?.rounds)) return [];
    const analysisIds = new Set((demo.players || []).map(p => p.id));
    const teams = new Set((demo.teams || []).map(t => t.id));
    const rows = new Map();
    for (const p of report.impact.rounds) {
      if (![2,3].includes(p.side) || !p.playerId) continue;
      const id = analysisIds.has(p.playerId) ? p.playerId : 'demo:'+demo.id+':player:'+p.playerId;
      const key = p.round+'|'+p.side;
      if (!rows.has(key)) rows.set(key,{round:p.round,side:p.side,team:teams.has(p.teamKey) ? p.teamKey : '',players:[]});
      const row = rows.get(key);
      if (row.team !== p.teamKey) row.team = '';
      if (analysisIds.has(id)) row.players.push(id);
    }
    return [...rows.values()];
  }
  function eligibleRounds(demo, filter, core) {
    if (!Number.isSafeInteger(demo.roundCount) || demo.roundCount < 0) return null;
    if (filter.teamIds == null && filter.playerIds == null) return demo.roundCount;
    if (filter.teamIds?.length === 0 || filter.playerIds?.length === 0) return 0;
    const seen = new Set(), covered = new Map();
    for (const row of demo.roundLineups || []) {
      if (!filter.sides.includes(row.side) || !Number.isSafeInteger(row.round) || row.round < 1) continue;
      if ((filter.teamIds && !row.team) || !Array.isArray(row.players) || !row.players.length) continue;
      if (!covered.has(row.side)) covered.set(row.side,new Set());
      covered.get(row.side).add(row.round);
      if (filter.teamIds && !filter.teamIds.includes(core.teamKey(demo.id, row.team, filter.teamAliases))) continue;
      if (filter.playerIds && !row.players.some(id => filter.playerIds.includes(id))) continue;
      seen.add(row.round);
    }
    if (filter.sides.some(side => (covered.get(side)?.size || 0) !== demo.roundCount)) return null;
    return seen.size;
  }
  function gridCell(x, y, geometry) {
    const col = Math.floor((x - geometry.left) * size / geometry.span);
    const row = Math.floor((geometry.top - y) * size / geometry.span);
    return col >= 0 && col < size && row >= 0 && row < size ? row * size + col : -1;
  }
  function summarize(demo, filter, geometry, core) {
    const rounds = eligibleRounds(demo, filter, core);
    const match = {id:demo.id, name:demo.name, synthetic:demo.synthetic, rounds:rounds ?? 0};
    if (rounds === null) return {...match,cells:[],missing:Array(5).fill('阵容或回合记录不完整'),partial:[]};
    const cells = new Map();
    function slot(x, y) {
      const k = gridCell(x, y, geometry);
      if (k < 0) return null;
      if (!cells.has(k)) cells.set(k, [k, 0, 0, 0, 0, 0]);
      return cells.get(k);
    }
    const data = core.aggregate([demo], filter);
    for (const [x,y,,...values] of data.cells) {
      const point = slot(x, y);
      if (point) values.forEach((v,i) => { point[i + 1] += v; });
    }
    for (const u of data.utilities) {
      const point = slot(u.end.x, u.end.y);
      if (point) point[5]++;
    }
    if (!rounds && cells.size) return {...match,cells:[],missing:Array(5).fill('空间记录与阵容不一致'),partial:[]};
    const unknownPhase = data.unknownPlantRounds > 0 && data.plantPhase !== 'all';
    const missing = [], partial = [];
    for (const key of ['movement','engagements','deaths','shots']) {
      const coverage = data.heatmapCoverage?.[key];
      const unavailable = data.missingPlantTimeDemos.length || data.missingPlantPhaseDemos.length ||
        coverage?.missingDemos || coverage?.status === 'missing';
      missing.push(unavailable ? '热力时段记录不足' : '');
      partial.push(unknownPhase || coverage?.status === 'partial');
    }
    const phaseFiltered = data.utilityPlantPhase !== 'all';
    const timeFiltered = filter.utilityTime && !['all','unknown'].includes(filter.utilityTime);
    missing.push((phaseFiltered && demo.utilityPlantPhaseVersion !== 1) || (timeFiltered && demo.utilityTimingVersion !== 1)
      ? '道具出手阶段或时间缺失' : '');
    partial.push((phaseFiltered && data.utilityPlantPhaseCounts.unknown > 0) || (timeFiltered && data.utilityTimeCounts.unknown > 0));
    return {...match, cells: [...cells.values()], missing, partial};
  }
  function normalizedGroups(groups, metric, heat) {
    const scale = metric === 0 ? 1 : 100;
    const rasters = groups.map(group => {
      const known = group?.matches.filter(m => !m.missing[metric]) || [];
      const rounds = known.reduce((sum,m) => sum + m.rounds, 0);
      const tiles = new Float64Array(size * size);
      if (rounds) for (const m of known) for (const cell of m.cells) tiles[cell[0]] += cell[metric+1] * scale / rounds;
      const points = [];
      tiles.forEach((weight,k) => { if (weight) points.push({x:(k%size + .5)/size, y:(Math.floor(k/size) + .5)/size, weight}); });
      return {rounds, known, pixels: heat.density(points, 256, 5)};
    });
    let peak = 0;
    for (const {pixels} of rasters) for (const v of pixels) peak = Math.max(peak,v);
    for (const {pixels} of rasters) if (peak) for (let i=0; i<pixels.length; i++) pixels[i] /= peak;
    return {rasters, peak};
  }
  function regionValue(match, metric, region) {
    let total = 0;
    for (const c of match.cells) {
      if (!region || (Math.floor(c[0]%size/regionSize) === region.x && Math.floor(Math.floor(c[0]/size)/regionSize) === region.y)) total += c[metric+1];
    }
    return total;
  }
  return {size, regionSize, eligibleRounds, lineupsFromStatistics, summarize, normalizedGroups, regionValue};
});
