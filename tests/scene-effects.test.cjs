'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const pose=require('../web/scene-pose.js');
const geo=require('../web/scene-geometry.js');
const fx=require('../web/scene-effects.js');
const fs=require('node:fs');
const vm=require('node:vm');

const point={x:100,y:20,z:0};
const victim={...point,id:'4',team:2,alive:true};
const frames=[
  {round:1,t:0,players:[victim]},
  {round:1,t:1,players:[victim],grenades:[{id:'a'}]},
  {round:1,t:1.5,players:[{...victim,x:155}]},
  {round:2,t:3,players:[victim]}
];
const throwAt=(type,fields={})=>({...point,round:1,type,id:'a',ownerId:'2',start:0,end:3,
  detonate:1,detonated:true,path:null,...fields});

test('3D smoke has a growing envelope, an end fade, no duplicate grenade and no history after seeking',()=>{
  const data={frames,utilities:[throwAt('smoke',{end:20,path:[{...point,t:0}]})]};
  const sample=pose.timeline(data);
  assert.equal(sample(0,.99).props.length,1);
  assert.equal(sample(0,.99).effects.length,0);
  const first=sample(1,1);
  assert.equal(first.props.length,0);
  assert.ok(first.effects[0].radius>0 && first.effects[0].radius<144);
  assert.equal(sample(2,1.6).effects[0].radius,144);
  assert.equal(sample(2,19.25).effects[0].opacity,.5);
  assert.equal(sample(2,20).effects.length,0);
  assert.equal(sample(3,3).effects.length,0);
  assert.deepEqual(sample(1,1),first);
  const bad=pose.timeline({frames,utilities:[throwAt('he',{x:NaN}),throwAt('smoke',{detonated:false})]});
  assert.deepEqual(bad(1,1).effects,[]);
});

test('fire follows observed cells independent of projectile paths, including late ignition and extinguishing',()=>{
  const p2={...point,x:170,z:28};
  for(const type of ['incendiary','molotov','fire']){
    const u=throwAt(type,{burnObserved:true,burnStart:1.2});
    const sample=pose.timeline({frames,utilities:[u]});
    // Segmented playback populates these arrays after the timeline is built.
    u.fireFrames=[{t:1.2,points:[point]},{t:1.5,points:[point,p2]},{t:1.75,points:[]}];
    assert.equal(sample(1,1.1).effects.length,0);
    assert.deepEqual(sample(1,1.49).effects[0].cells,[point]);
    assert.equal(sample(2,1.5).effects[0].type,'fire');
    assert.deepEqual(sample(2,1.5).effects[0].cells,[point,p2]);
    assert.equal(sample(2,1.75).effects.length,0);
    assert.deepEqual(sample(1,1.2).effects[0].cells,[point]);
  }
  const old=pose.timeline({frames,utilities:[throwAt('fire')]});
  assert.equal(old(1,1).effects[0].radius,0);
  assert.deepEqual(old(1,1).effects[0].cells,[]);
});

test('a flash can affect individual players longer than the light lasts and retains the original exposure location',()=>{
  const u=throwAt('flash',{end:1.8,flashVictims:[
    {time:1,id:4,duration:2.5},{time:1.05,id:5,duration:.4}
  ]});
  const short=throwAt('flash',{end:1.9,flashVictims:[{time:1.1,id:4,duration:.8}]});
  const sample=pose.timeline({frames,utilities:[u,short]});
  assert.equal(sample(0,.99).blind.size,0);
  assert.equal(sample(1,1).blind.size,1);
  assert.equal(sample(1,1.15).blind.size,2);
  const s=sample(2,2);
  assert.equal(s.effects.length,0);
  assert.equal(s.blind.size,1);
  assert.equal(s.blind.get('4').remaining,1.5);
  assert.deepEqual(s.blind.get('4').target,{x:100,y:20,z:64});
  assert.equal(sample(3,3).blind.size,0);
  assert.deepEqual(sample(2,2),s);
  const old=pose.timeline({frames:[{round:1,t:0,players:[{...victim,flash:.4}]}]});
  assert.equal(old(0,.2).blind.get('4').remaining,.2);
  assert.equal(old(0,.4).blind.size,0);
});

test('HE coverage is separate from recorded damage and never attributes another throw or future hits',()=>{
  const d={attackerId:'2',victimId:'4',victimPos:point,t:1.02,round:1,weapon:'HE Grenade',damage:31};
  const data={frames,utilities:[throwAt('he',{end:1.8})]};
  const sample=pose.timeline(data);
  data.damage=[d,{...d,round:2},{...d,t:1.9},{...d,weapon:'AK-47'},{...d,attackerId:3}];
  assert.deepEqual(sample(1,1).effects[0].hits,[]);
  const e=sample(1,1.08).effects[0];
  assert.equal(e.radius,350);
  assert.deepEqual(e.hits,[d]);
  assert.equal(sample(2,1.8).effects.length,0);
});

test('damage on contact with a player is shown at the projectile rather than counted again at detonation',()=>{
  const hit={attackerId:'2',victimId:'4',victimPos:point,t:.93,round:1,weapon:'HE Grenade',damage:2};
  const blast={...hit,t:1,damage:43};
  const path=[{...point,t:.86,x:155,z:87},{...point,t:.92,x:118,z:72},{...point,t:.98,x:118,z:81}];
  const data={frames,utilities:[throwAt('he',{path})],damage:[hit,blast]};
  const sample=pose.timeline(data);
  assert.deepEqual(sample(0,.92).contacts,[]);
  const early=sample(0,.93);
  assert.deepEqual(early.contacts,[{hit,point:path[1],age:0}]);
  assert.deepEqual(early.effects,[]);
  const at=sample(1,1.08);
  assert.equal(at.contacts.length,1);
  assert.deepEqual(at.effects[0].hits,[blast]);
  assert.equal(sample(1,1.42).contacts.length,0);
  assert.deepEqual(sample(0,.93),early);
  data.utilities[0].path=null;
  assert.equal(sample(0,.93).contacts.length,0);
  assert.deepEqual(sample(1,1.08).effects[0].hits,[blast]);
});

test('a nearby throw, wrong owner, type, floor, time or round cannot create a contact',()=>{
  const d={attackerId:'2',victimId:'4',victimPos:point,t:.5,round:1,damage:1};
  for (const [type,weapon] of [['smoke','Smoke Grenade'],['flash','Flashbang'],['decoy','Decoy Grenade'],
      ['molotov','Molotov'],['incendiary','Incendiary Grenade']]) {
    const path=[{...point,t:.51,z:53}];
    const data={frames,utilities:[throwAt(type,{path})]};
    const sample=pose.timeline(data);
    assert.deepEqual(sample(0,.6).contacts,[]);
    data.damage=[{...d,weapon}];
    assert.equal(sample(0,.6).contacts.length,1);
    for (const edit of [{round:2},{damage:0},{victimPos:null},{victimPos:{...point,x:200}},
        {victimPos:{...point,z:180}},{attackerId:1},{weapon:'inferno'},{weapon:'AK-47'},{t:.2}]) {
      data.damage=[{...d,weapon,...edit}];
      assert.deepEqual(sample(0,.6).contacts,[]);
    }
  }
});

test('static walls shorten coverage only in blocked directions and camera bounds include the inside of a volume',()=>{
  const mesh=geo.partition(Float32Array.of(20,-30,-5,20,30,-5,20,30,80,20,-30,80),
    Uint32Array.of(0,1,2,2,3,0),new Uint8Array(4));
  const reach=fx.footprint(mesh,{x:0,y:0,z:0},144,46);
  assert.equal(reach.length,32);
  assert.equal(reach[0],20);
  assert.equal(reach[16],144);
  assert.equal(reach[8],144);
  for (const aspect of [.55,1,2.2]) {
    const cam=pose.view([0,0,0],0,0,aspect);
    assert.deepEqual(fx.bounds(cam,0,0,0,144).rect,[-1,-1,1,1]);
    assert.equal(fx.bounds(cam,-500,0,0,144),null);
    assert.equal(fx.bounds(cam,140,3000,0,60),null);
    const r=fx.bounds(cam,120,20,0,20).rect;
    assert.ok(r[0]<r[2] && r[1]<r[3] && r.every(x=>x>=-1&&x<=1));
  }
});

test('the 3D overlay keeps recovery and the radar in POV, respects reduced motion and hides wall labels with X-ray off',()=>{
  const labels=[],arcs=[],veils=[],marks=[];
  const reduced={matches:false};
  const ctx=new Proxy({globalAlpha:1,fillText:t=>labels.push(t),measureText:()=>({width:40}),
    arc:(...a)=>arcs.push(a),strokeRect:(...a)=>marks.push(a),createRadialGradient:()=>({addColorStop(){}}),
    fillRect(){veils.push(this.globalAlpha);}
  },{get:(o,k)=>o[k]??(()=>{})});
  const element={dataset:{},getContext:()=>ctx};
  const window={ScenePose:pose,matchMedia:()=>reduced};
  vm.runInNewContext(fs.readFileSync(require.resolve('../web/scene-hud.js'),'utf8'),{
    window,document:{getElementById:()=>element}
  });
  const hud=window.SceneHud.create({images:{upper:{}},map:{posX:0,posY:0,scale:5},players:new Map()});
  const sample=pose.timeline({frames,utilities:[
    throwAt('flash',{flashVictims:[{id:4,time:1,duration:2}]}),
    throwAt('smoke'),throwAt('molotov',{fireFrames:[{t:1,points:[point]}]})
  ]})(1,1.2,'4');
  sample.props.push({x:150,y:20,z:60,type:'smoke'});
  const camera=pose.cameraFor(sample,{mode:'pov'},1.7);
  hud.draw(sample,camera,'pov',false,844,390,1);
  assert.equal(labels.length,0);
  assert.ok(arcs.some(a=>a[2]===17));
  assert.equal(veils.length,1);
  reduced.matches=true;
  hud.draw(sample,camera,'pov',true,844,390,1);
  assert.ok(labels.includes('烟雾弹'));
  assert.ok(veils[0]>veils[1] && veils[0]<1);
  hud.draw(sample,camera,'free',true,844,390,1);
  assert.equal(veils.length,2);
  sample.contacts=[{point:{...point,x:190,z:62},hit:{victimId:'4',damage:2},age:.1}];
  labels.length=0;
  hud.draw(sample,camera,'free',false,844,390,1);
  assert.deepEqual(labels,[]);
  assert.equal(marks.length,2); // Only the radar diamond.
  hud.draw(sample,camera,'pov',false,844,390,1);
  assert.ok(labels.includes('−2 HP'));
  assert.equal(marks.length,6);
});
