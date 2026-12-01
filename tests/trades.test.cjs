const test=require('node:test'),assert=require('node:assert/strict');
const {analyze}=require('../web/trades');
const {open,create}=require('../web/replay-clips');
test('five second revenge counts once for latest victim and excludes post-round kills',()=>{
  const k=(index,time,killerId,victimId,killerSide)=>({index,time,killerId,victimId,killerSide,victimSide:5-killerSide,round:1});
  const demo={id:'d',rounds:[{number:1,freezeEnd:1,end:40,combatEnd:30,combatEndEvent:8,t:{teamKey:'T',side:2},ct:{teamKey:'CT',side:3}}],kills:[
    k(0,5,'a','b',2),k(1,6,'a','c',2),k(2,10,'e','a',3),k(3,29,'x','i',2),k(9,30,'y','x',3)
  ]};
  const result=analyze([demo],{team:'CT'},5).rows;
  assert.deepEqual(result.map(r=>[r.first,r.partner,r.examples[0].delta]),[['b','',null],['c','e',4],['i','',null]]);
  assert.ok(analyze([demo],{team:'CT'},3).rows.every(r=>!r.partner));
  assert.equal(analyze([demo],{team:'T',player:'c'},5).rows.length,0);
});
test('clip queue automatically advances same match and across matches, handles pause and boundary',()=>{
  const store=new Map(), sessionStorage={setItem:(k,v)=>store.set(k,v),getItem:k=>store.get(k),removeItem:k=>store.delete(k)};
  const win={sessionStorage,location:{href:'https://site/viewer/statistics.html',assign(url){this.href=url;}},open:()=>null};
  win.history={replaceState(_,__,url){win.location.href=url.href;}};
  const clips=[{id:'one',start:10,end:14},{id:'one',start:40,end:45},{id:'local-two',start:4,end:9}];
  assert.ok(open(clips,win));
  assert.equal(new URL(win.location.href).pathname,'/viewer/');
  const nodes=new Map();const doc={getElementById(id){if(!nodes.has(id))nodes.set(id,{});return nodes.get(id);}};
  let id='one';const starts=[],loads=[],player={id:()=>id,start:t=>starts.push(t),load:x=>loads.push(x),stop:()=>{}};
  const controller=create(win,doc,player);
  controller.ready('one');controller.tick(13,50);assert.deepEqual(starts,[10]);
  controller.tick(14,50);assert.deepEqual(starts,[10,40]);
  controller.tick(46,50);assert.deepEqual(loads,['local-two']);
  id='local-two';controller.ready(id);assert.deepEqual(starts,[10,40,4]);
  controller.tick(8,8);assert.match(nodes.get('clip-label').textContent,/播放完毕/);
  controller.close();assert.equal(new URL(win.location.href).searchParams.has('clip'),false);
});
