const test = require('node:test');
const assert = require('node:assert/strict');
const {groups} = require('../web/postplant');
test('groups by team while respecting side switches, map and unknown outcomes', () => {
  const t={name:'One',teamKey:'one'}, ct={name:'Two',teamKey:'two'};
  const postPlant={time:76,site:'B',tAlive:3,ctAlive:2,outcome:'tWin'};
  const rounds=[{number:1,half:1,t,ct,postPlant},{number:13,half:2,t:ct,ct:t,postPlant:{...postPlant,outcome:'unknown'}}];
  const reports=[{id:'x',name:'X',map:'ancient',rounds},{id:'y',name:'Y',map:'ancient',rounds}];
  const result=groups(reports,{team:'one'});
  assert.equal(result.length,2);
  assert.deepEqual(result.map(r=>[r.side,r.won,r.decided,r.examples.length]),[[2,2,2,2],[3,0,0,2]]);
  assert.deepEqual(groups(reports,{team:'one',half:'2',side:'2'}),[]);
});
