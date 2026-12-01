const test = require('node:test'), assert = require('node:assert/strict');
const compare = require('../web/heat-compare.js'), core = require('../web/analysis-core.js'), heat = require('../web/heatmap.js');
test('team, side and participant denominator includes eligible rounds without the event', () => {
  const demo={id:'match',roundCount:3,roundLineups:[
    {round:1,side:3,team:'a',players:['1','2']},{round:2,side:3,team:'a',players:['1']},
    {round:3,side:3,team:'b',players:['3']},{round:3,side:2,team:'a',players:['1']}]};
  assert.equal(compare.eligibleRounds(demo,{sides:[3],teamIds:['alias:a'],teamAliases:{a:'A'},playerIds:['1']},core),2);
});
test('legacy player exposure, scoped bot IDs and missing roster coverage are handled independently per match',()=>{
  const demo = {id:'m',name:'m.dem',map:'de_nuke',roundCount:2,players:[{id:'demo:m:player:bot'}],teams:[{id:'a'}]};
  const filter = {sides:[3],teamIds:['a'],playerIds:['demo:m:player:bot']};
  const report = {id:'m',impact:{rounds:[1,2].map(round=>({round,side:3,teamKey:'a',playerId:'bot',eligible:false}))}};
  demo.roundLineups = compare.lineupsFromStatistics(demo,report);
  assert.equal(compare.eligibleRounds(demo,filter,core),2);
  demo.roundLineups.pop();
  const match = compare.summarize(demo,filter,{left:0,top:100,span:100},core);
  assert.ok(match.missing.every(Boolean));
  assert.equal(compare.normalizedGroups([{matches:[match]}],1,heat).rasters[0].rounds,0);
});
test('utility filter coverage does not suppress complete heat data',()=>{
  const demo={id:'m',map:'de_nuke',roundCount:4,utilities:[],series:[]};
  const match=compare.summarize(demo,{map:demo.map,sides:[2,3],utilityTime:'0-5'},{left:0,top:100,span:100},core);
  assert.equal(match.missing[0],'');
  assert.ok(match.missing[4]);
});
test('equal raw counts in unequal samples use one peak and preserve regional totals',()=>{
  const m=rounds=>({rounds,missing:[],cells:[[0,0,0,6,0,0],[95,0,0,3,0,0]]});
  const {rasters}=compare.normalizedGroups([{matches:[m(4)]},{matches:[m(8)]}],2,heat);
  assert.equal(Math.max(...rasters[0].pixels),1);
  assert.equal(Math.max(...rasters[1].pixels),.5);
  assert.equal(compare.regionValue(m(4),2,{x:0,y:0}),6);
});
