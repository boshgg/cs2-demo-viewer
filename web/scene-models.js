// Original low-poly articulated models. A shared unit box and octagonal
// prism cover the whole match. Per-frame data consists only of transforms,
// colors and team IDs. There are no per-player textures, skins or assets.
(function (root) {
  'use strict';
  const pose = typeof module === 'object' && module.exports ? require('./scene-pose.js') : root.ScenePose;
  const {axes, move, cap} = pose;
  const UP = [0,0,1], FEET = axes(0);
  const diff = (a,b) => [a[0]-b[0], a[1]-b[1], a[2]-b[2]];
  const cross = (a,b) => [a[1]*b[2]-a[2]*b[1],a[2]*b[0]-a[0]*b[2],a[0]*b[1]-a[1]*b[0]];
  const unit = a => { const n = Math.hypot(...a) || 1; return [a[0]/n,a[1]/n,a[2]/n]; };
  const tint = {he:0xc19a51,flash:0xe8f3ef,smoke:0x8faba9,incendiary:0xff663f,molotov:0xff9740,decoy:0x6389a5,c4:0xf4b146};
  const black = 0x1b2026, steel = 0x454d54, grip = 0x30343a, cloth = 0x323f49, leather = 0x262a30;

  function prism(n) {
    const ring = [];
    for (let i=0;i<n;i++) {
      const a = (i+.5)*Math.PI*2/n;
      ring.push([Math.cos(a)*.5/Math.cos(Math.PI/n),Math.sin(a)*.5/Math.cos(Math.PI/n)]);
    }
    const vertices = [];
    for (let i=0;i<n;i++) {
      const a = ring[i], b = ring[(i+1)%n];
      vertices.push(...a,-.5,...b,-.5,...b,.5, ...a,-.5,...b,.5,...a,.5);
      if (i>0 && i<n-1) vertices.push(...ring[0],.5,...a,.5,...b,.5, ...ring[0],-.5,...b,-.5,...a,-.5);
    }
    return new Float32Array(vertices);
  }

  function makeBatch() {
    const groups = [4,8].map(n=>({shape:prism(n), data:new Float32Array(16*2048), count:0}));
    let team = 0;
    // Instance columns are full-size local basis vectors, then origin and RGBA.
    function shape(center, basis, length, width, height, color, rounded = false) {
      const g = groups[rounded?1:0], data = g.data;
      if (g.count*16 >= data.length) return;
      let n = (g.count++)*16;
      for (const [axis,size] of [[basis.f,length],[basis.r,width],[basis.u,height]]) {
        data[n++] = axis[0]*size; data[n++] = axis[1]*size; data[n++] = axis[2]*size;
      }
      data[n++] = center[0]; data[n++] = center[1]; data[n++] = center[2];
      data[n++] = (color>>16)/255; data[n++] = (color>>8 & 255)/255; data[n++] = (color & 255)/255;
      data[n] = team;
    }
    function segment(a,b,diameter,color,flat=1) {
      const dir = diff(b,a), length = Math.hypot(...dir);
      if (length < .001) return;
      const u = unit(dir), r = unit(cross(u,Math.abs(u[2])>.98?[1,0,0]:UP));
      shape(move(a,dir,.5), {f:cross(u,r),r,u},diameter,diameter*flat,length,color,true);
    }
    function rig(o, basis) {
      const {f,r,u}=basis;
      const at = (x,y,z) => [o[0]+x*f[0]+y*r[0]+z*u[0], o[1]+x*f[1]+y*r[1]+z*u[1], o[2]+x*f[2]+y*r[2]+z*u[2]];
      const part = (x,y,z,l,w,h,c,round=false) => shape(at(x,y,z),basis,l,w,h,c,round);
      const rod = (x0,x1,z,d,c) => segment(at(x0,0,z),at(x1,0,z),d,c);
      return {at,part,rod};
    }
    // Dimensions are in the same units as the world. The grip is the origin.
    function weapon(name, origin, orientation, first) {
      const {at,part,rod} = rig(origin,orientation);
      if (/knife|bayonet/i.test(name)) {
        rod(-3,3,0,1.25,black);
        part(2.6,0,0,.5,1,3.5,steel);
        part(6.2,0,.1,7,.32,1.65,0xacb7b9);
        part(6.4,0,.78,7,.36,.38,0xe1ebe5);
        segment(at(9,0,.55),at(11,0,.8),.46,0xc5d0d1);
        return null;
      }
      if (/grenade|flashbang|molotov|decoy/i.test(name)) {
        const type = /smoke/i.test(name)?'smoke':/flash/i.test(name)?'flash':/molotov/i.test(name)?'molotov':/incendiary/i.test(name)?'incendiary':'he';
        part(0,0,1,3.4,3.4,5.1,0x4e5b4a,true);
        part(0,0,2.2,3.55,3.55,.8,tint[type],true);
        part(0,0,4.15,2.2,2.2,1.4,black,true);
        part(1,0,4.9,3,.85,.4,steel);
        part(2.2,0,3.1,.5,.85,3.5,steel);
        return null;
      }
      if (/c4/i.test(name)) {
        part(1,-2,1,4,9,6,0x64684a,true);
        part(-1.1,-2,1.4,1,5,4,black);
        part(-1.68,-2,2.3,.2,4,.92,0xa7c88b);
        return at(1,-6,0);
      }
      const pistol = /glock|usp|p2000|dual|five.seven|p250|tec.9|cz75|deagle|desert|r8|revolver/i.test(name);
      const sniper = /awp|ssg|scar|g3sg/i.test(name);
      const short = /mp[579]|mp-?7|mac|ump|p90|bizon/i.test(name);
      const ak = /ak-?47/i.test(name), suppressor = /m4a1|usp/i.test(name);
      const metal = /desert/i.test(name)?0x909698:sniper?0x62694d:steel;
      if (!name) return null;
      part(0,0,-.8,2.2,1.5,4.8,grip,true);
      if (pistol) {
        part(1.7,0,1.85,8,1.65,1.75,metal,true);
        part(2.7,0,.9,5.5,1.42,.9,black);
        if (suppressor) rod(5.7,12,1.8,1.4,grip);
        if (first) {
          part(-1.8,0,2.87,.88,1.46,.4,black);
          part(5.15,0,2.87,.51,.3,.43,black);
          part(-.9,0,1.88,1.9,1.72,.18,0x626970);
          part(3.5,0,0,.33,.75,1.8,black);
        }
        return /dual/i.test(name) ? null : at(.4,-1.25,-1.1);
      }
      const barrel = sniper?32:short?13:22;
      const finish = ak?0x93583a:sniper?0x6b7650:0x383f48;
      part(-7,0,1.05,9,2.15,3.35,finish,true);
      part(-11.55,0,1,.85,2.5,4.4,black,true);
      part(2.65,0,1.67,12.2,2.35,3.15,metal,true);
      part(2.65,0,3.25,11.3,1.65,.41,black);
      part(5.1,0,-1.6,2.85,1.74,4.9,black,true);
      if (ak) part(6,0,-4.6,2.8,1.7,2,black,true);
      part(short?9:12,0,1.84,short?3.7:9.1,2.45,2.58,finish,true);
      rod(9,barrel,2,1.15,black);
      if (suppressor) rod(barrel-2,barrel+6,2,1.92,grip);
      else if (!short) rod(barrel-1.55,barrel+1,2,1.62,steel);
      if (sniper || /aug|sg ?55/i.test(name)) {
        part(3,0,3.75,5.8,1.32,1.25,black);
        rod(-3.5,11,5,2.5,black);
        rod(-4,-1,5,3.3,grip);
        rod(-4.11,-4,5,2.58,0x172b33);
        rod(9,13,5,3.75,black);
        part(4,0,6.55,1.5,1.5,1.8,steel,true);
      } else {
        part(0,0,3.96,1.32,1.4,1.12,black);
        part(short?10:16,0,3.72,.7,.65,1.9,black);
      }
      if (first) {
        part(2,1.19,1.95,4.1,.33,.82,black);
        part(-1,0,2.4,.7,2.98,.6,steel);
        for (let i=0;i<6;i++) part(8.1+i*1.26,0,2.9,.76,1.6,.42,ak?steel:black);
      }
      return at(short?8.8:11,-.85,.22);
    }
    function arm(shoulder,elbow,wrist,color) {
      segment(shoulder, elbow,5.85,color);
      segment(elbow,wrist,4.9,color);
      segment(move(wrist,diff(elbow,wrist),.27),wrist,5,leather);
      shape(wrist,FEET,4.4,4,4.4,grip,true);
    }
    function actor(p,time) {
      team = p.team;
      const ct = team===3, main = ct?0x436688:0xa67849, detail=ct?0x82c6fb:0xf0b461;
      const suit = ct?0x354866:0x75614b, armor=ct?0x253448:0x4b3f35;
      const root = [p.x,p.y,p.z], flat = axes(p.yaw), {part,at} = rig(root,flat);
      const h = p.height, duck = cap((64-h)/18,0,1), air = p.raw.movement==='air';
      const stride = cap(p.speed/200,0,1), wave = Math.sin(time*(p.raw.movement==='walk'?10:15));
      const hip = h-30+duck*6+(air?3:0), amp = air?0:stride*wave;
      const dir = p.dx || p.dy ? unit([p.dx,p.dy,0]) : flat.f;
      for (const s of [-1,1]) {
        const foot = move(at(-3*duck,s*5.1,air?(s<0?14:8):3+Math.max(0,s*amp)*4),dir,s*amp*11);
        const knee = move(at(2+duck*11+(air?9:0),s*5.2,hip*.5+2+(air?3:0)),dir,s*amp*6);
        segment(at(-1,s*4,hip),knee,7.3,suit);
        segment(knee,foot,6.25,suit);
        shape(move(knee,flat.f,2),flat,5.6,6.35,7.5,armor,true);
        shape(move(foot,flat.f,1.8),flat,10.5,6.4,5.6,leather,true);
      }
      part(-1,0,hip+1,11.5,16,9,suit,true);
      part(0,0,hip+4.6,12,17.3,3,black,true);
      part(0,0,h-17,13.8,18,20-duck*4,main,true);
      part(.8,0,h-16,15,17.6,15,armor,true);
      part(-7.8,0,h-15,4,13.8,14,cloth,true);
      part(-10,0,h-12,1.4,11,2.9,detail);
      for (const s of [-1,0,1]) part(8.4,s*4.4,h-19,3,3.9,7,cloth,true);
      if (p.raw.hasBomb) part(-10.3,0,h-18,2.5,10,7,0xa29153);
      const head = rig(at(2.1,0,h-.2),axes(p.yaw,p.pitch*.7));
      head.part(-.5,0,-.7,10.5,10,12.3,ct?leather:0x745645,true);
      head.part(4.77,0,.25,1.32,9.45,3.6,0x162533,true);
      head.part(5.5,0,.78,.25,7.2,.8,ct?0x89abc0:0xd0ab87);
      if (ct || p.raw.helmet) {
        head.part(-.9,0,3.7,12.4,11.6,6.9,armor,true);
        head.part(-.9,0,6.52,9.5,9.5,2.3,suit,true);
      } else head.part(-1,0,4,10.8,10.6,4.6,armor,true);
      head.part(-1,0,1.9,11.7,11.4,.95,main,true);
      const aim = axes(p.yaw,p.pitch-p.recoil*4);
      const gripAt = move(at(2,5.2,h-7.9),aim.f,11-p.recoil);
      const target = weapon(p.raw.weapon,gripAt,aim,false);
      arm(at(1,9,h-10),at(3,12,h-21),gripAt,main);
      arm(at(1,-9,h-10),at(8,-11,h-21),target || at(13,-5,h-14),main);
      for (const s of [-1,1]) part(1,s*9.7,h-10.5,7,6,6,main,true);
      for (const s of [-1,1]) part(1,s*12.7,h-11,4.75,.77,3.1,detail);
    }
    function reset() { groups[0].count=groups[1].count=team=0; }
    function world(sample, camera, mode, articulated) {
      reset();
      for (const p of sample.actors) {
        if (!p.alive || articulated?.has(p)) continue;
        if (p===sample.focus && (mode==='pov' || (mode==='follow' &&
          Math.hypot(camera.eye[0]-p.x,camera.eye[1]-p.y,camera.eye[2]-p.z-p.height)<15))) continue;
        actor(p,sample.time);
      }
      team = 0;
      for (const p of sample.props) {
        if (articulated?.has(p) || ![p.x,p.y,p.z].every(Number.isFinite)) continue;
        const at = [p.x,p.y,p.z];
        if (p.type==='c4') {
          shape(move(at,UP,2.5), FEET,13,9,5,0x7c7947,true);
          shape(move(at,UP,5.2), FEET,7,4,1,tint.c4);
        } else {
          shape(at,FEET,4,4,5.4,grip,true);
          shape(move(at,UP,1),FEET,4.3,4.3,2,tint[p.type]||0xeeefea,true);
        }
      }
      return groups;
    }
    function hands(sample) {
      reset();
      const p = sample.focus;
      if (!p || !p.alive || p.raw.scoped || !p.raw.weapon) return groups;
      const wave = cap(p.speed/220,0,1), t = sample.time, recoil = p.recoil;
      const knife = /knife/i.test(p.raw.weapon), compact = /knife|grenade|flashbang|molotov|c4/i.test(p.raw.weapon);
      const origin = [compact?16:18-recoil*1.6,-(compact?7.4:6.6)+wave*Math.sin(t*7)*.34,
        (compact?-6.8:-7.7)+recoil*.8+wave*Math.sin(t*14)*.29];
      const orientation = axes(knife?14:8,(knife?-27:-3.1)-recoil*6);
      const target = weapon(p.raw.weapon,origin,orientation,true);
      const sleeve = p.team===3 ? 0x3a4e66 : 0x715948;
      const hand = (from,to) => {
        const wrist = move(to,diff(from,to),.29);
        segment(from,wrist,5.25,sleeve);
        segment(move(wrist,diff(from,wrist),.2),wrist,5.54,0x222c37);
        segment(move(wrist,diff(from,wrist),.14),move(wrist,diff(from,wrist),.08),5.6,0x515861);
        segment(wrist,move(to,diff(from,to),.09),4.85,leather);
        shape(to,orientation,3.6,3.55,3.8,black,true);
        const side = Math.sign(to[1]-from[1]);
        for (let i=0;i<4;i++) {
          const knuckle = move(move(to,orientation.u,1.38-i*.93),orientation.r,side*.31);
          shape(knuckle,orientation,4.19,3.73,.79,0x373d43,true);
        }
        const thumb = move(move(to,orientation.r,-side*1.62),orientation.u,1.1);
        segment(move(thumb,orientation.f,-1.48),move(move(thumb,orientation.f,.94),orientation.u,.82),1.45,0x292f35);
      };
      hand([3,-10,-12],move(origin,orientation.u,-1));
      let left = target || [16,5.5,-7.1];
      if (/dual/i.test(p.raw.weapon)) {
        left = [origin[0],-origin[1],origin[2]];
        weapon('P250',left,axes(-8,-3),true);
      }
      hand([5,4,-12],move(left,orientation.u,-.65));
      return groups;
    }
    return {world,hands,groups};
  }
  const api = {makeBatch, tint};
  if (typeof module === 'object' && module.exports) module.exports=api;
  else root.SceneModels=api;
})(globalThis);
