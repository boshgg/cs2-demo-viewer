// Time-addressed samples for the 3D camera and rig. Seeking is independent
// of the previous draw, including rewinds, looping and skipping whole rounds.
(function (root) {
  'use strict';
  const rad = Math.PI / 180;
  const cap = (n, low, high) => Math.max(low, Math.min(n, high));
  const lerp = (a,b,mix) => a + (b-a)*mix;
  const alive = p => p && p.connected !== false && p.alive !== false && (p.team === 2 || p.team === 3);
  const height = p => p.eyeHeight >= 24 && p.eyeHeight <= 80 ? p.eyeHeight : (p.crouching ? 46 : 64);
  const yawDelta = (a,b) => ((b-a)%360 + 540)%360 - 180;

  function axes(yaw, pitch = 0) {
    const sy = Math.sin(yaw*rad), cy = Math.cos(yaw*rad), sp = Math.sin(pitch*rad), cp = Math.cos(pitch*rad);
    return { f:[cy*cp,sy*cp,-sp], r:[sy,-cy,0], u:[cy*sp,sy*sp,cp] };
  }
  function move(pos, v, scale) {
    return [pos[0]+v[0]*scale, pos[1]+v[1]*scale, pos[2]+v[2]*scale];
  }
  function view(eye, yaw, pitch, aspect, zoom = 1, near = 1.5, far = 12288) {
    const basis = axes(yaw,pitch);
    const sy = Math.min(4/3,aspect*1.06)*zoom, sx = sy/aspect, sz = (far+near)/(far-near);
    const matrix = new Float32Array(16);
    for (let i=0; i<3; i++) {
      matrix[4*i] = basis.r[i]*sx;
      matrix[4*i+1] = basis.u[i]*sy;
      matrix[4*i+2] = basis.f[i]*sz;
      matrix[4*i+3] = basis.f[i];
    }
    for (let j=0; j<4; j++) {
      matrix[12+j] = -matrix[j]*eye[0]-matrix[j+4]*eye[1]-matrix[j+8]*eye[2];
    }
    matrix[14] -= 2*far*near/(far-near);
    return {eye, yaw, pitch, aspect, ...basis, matrix, near, far, sx, sy};
  }

  function project(camera,x,y,z) {
    const m = camera.matrix;
    const depth = m[3]*x + m[7]*y + m[11]*z + m[15];
    if (depth <= camera.near) return null;
    return { x:.5+.5*(m[0]*x+m[4]*y+m[8]*z+m[12])/depth,
      y:.5-.5*(m[1]*x+m[5]*y+m[9]*z+m[13])/depth, depth };
  }

  function interpolate(a, b, elapsed, duration) {
    // Do not sweep a player across the world at respawns, observer changes
    // or missing intervals. Inventory and health change on the recorded tick.
    const next = duration > 0 && duration <= .3 && alive(a) && alive(b) && a.id === b.id &&
      a.team === b.team && (b.x-a.x)**2+(b.y-a.y)**2+(b.z-a.z)**2 <= 128**2 ? b : a;
    const mix = a === next ? 0 : cap(elapsed/duration,0,1);
    const speed = a === next ? 0 : Math.hypot(next.x-a.x,next.y-a.y)/duration;
    return {
      id:String(a.id), team:a.team, raw:a, alive:!!alive(a), speed,
      x:lerp(a.x,next.x,mix), y:lerp(a.y,next.y,mix), z:lerp(a.z,next.z,mix),
      yaw:(a.yaw || 0)+yawDelta(a.yaw||0,next.yaw||0)*mix,
      pitch:cap(lerp(a.pitch||0,next.pitch||0,mix),-89.9,89.9),
      height:lerp(height(a),height(next),mix),
      dx:next.x-a.x, dy:next.y-a.y, recoil:0
    };
  }

  function before(list, t) {
    let lo=0, hi=list.length;
    while (lo<hi) { const mid=(lo+hi)>>>1; if (list[mid].t<=t) lo=mid+1; else hi=mid; }
    return lo-1;
  }
  function byRound(items) {
    const index = new Map();
    for (const item of items || []) {
      if (!index.has(item.round)) index.set(item.round,[]);
      index.get(item.round).push(item);
    }
    return index;
  }
  const position = p=>Number.isFinite(p?.x) && Number.isFinite(p.y) && Number.isFinite(p.z);
  const fireType = type=>type==='molotov' || type==='incendiary' || type==='fire';
  // These are player_hurt weapon names. Keep fire damage ("inferno")
  // distinct from a bottle or canister striking someone in flight.
  function projectile(weapon) {
    switch (String(weapon).toLowerCase().replace(/^weapon_|[ _-]/g,'')) {
      case 'he': case 'hegrenade': case 'highexplosivegrenade': return 'he';
      case 'smoke': case 'smokegrenade': return 'smoke';
      case 'flash': case 'flashbang': return 'flash';
      case 'incgrenade': case 'incendiarygrenade': return 'incendiary';
      case 'molotov': return 'molotov';
      case 'decoy': case 'decoygrenade': return 'decoy';
    }
  }
  function contactsAt(damage,utilities,round,t) {
    const contacts=[];
    for (let i=before(damage,t);i>=0 && t-damage[i].t<.48;i--) {
      const d=damage[i],v=d.victimPos;
      if (d.round!==round || !d.attackerId || !d.victimId || !(d.damage>0) || !position(v)) continue;
      const type=projectile(d.weapon);
      if (!type) continue;
      // Confirm a recorded trajectory near the victim at the hurt tick.
      // A passing grenade on its own never implies contact or HP loss.
      let point,delta=Infinity;
      for (const u of utilities) {
        if (u.type!==type || String(u.ownerId)!==String(d.attackerId) || !u.path?.length ||
            !u.detonated || !(u.start<=d.t && d.t<u.detonate)) continue;
        const k=before(u.path,d.t);
        for (let j=Math.max(0,k);j<=k+1 && j<u.path.length;j++) {
          const p=u.path[j],dt=Math.abs(p.t-d.t);
          if (dt>=delta || dt>.1 || !position(p) || Math.abs(p.z-v.z-36)>54 ||
              Math.hypot(p.x-v.x,p.y-v.y)>38) continue;
          point=p;delta=dt;
        }
      }
      if (point) contacts.push({point,hit:d,age:t-d.t});
    }
    return contacts;
  }
  function sampleEffects(u,t,data,effects,blind) {
    if (!u.detonated || !Number.isFinite(u.detonate) || t<u.detonate || !position(u)) return;
    const age=t-u.detonate, left=u.end-t;
    if (u.type==='flash') {
      // Blindness is per victim and can outlast the brief detonation by seconds.
      for (const v of u.flashVictims || []) {
        const remaining=v.time+v.duration-t;
        if (!(remaining>0 && t>=v.time && v.duration>0)) continue;
        const id=String(v.id);
        if (blind.has(id) && blind.get(id).remaining>=remaining) continue;
        const at=data.frames[before(data.frames,v.time)];
        const target=at?.round===u.round && at.players?.find(p=>String(p.id)===id);
        blind.set(id,{id,remaining,duration:v.duration,origin:u,
          target:position(target)?{x:target.x,y:target.y,z:target.z+height(target)}:null});
      }
    }
    if (!(left>0)) return;
    const effect={type:u.type,origin:u,age,left};
    if (u.type==='smoke') {
      // Same review convention as the radar. A demo has no per-voxel smoke field.
      effect.radius=144*cap(.15+age*1.8,.15,1);
      effect.opacity=cap(left/1.5,0,1);
    } else if (fireType(u.type)) {
      if (u.burnObserved && t<u.burnStart) return;
      const frames=u.fireFrames || [];
      const fire=frames[before(frames,t)];
      if (frames.length && !fire?.points?.length) return;
      effect.cells=fire?.points.filter(position) || [];
      if (frames.length && !effect.cells.length) return;
      // Never invent a pool of fire for old recordings with no cell history.
      effect.radius=effect.cells.length ? 27 : 0;
      effect.type='fire';
    } else if (u.type==='he') {
      effect.radius=350;
      effect.hits=(data.damage || []).filter(d=>d.round===u.round && d.attackerId && u.ownerId &&
        String(d.attackerId)===String(u.ownerId) && d.damage>0 && d.t>=u.detonate && d.t-u.detonate<.12 &&
        d.t<=t && projectile(d.weapon)==='he');
    } else if (u.type!=='flash') return;
    effects.push(effect);
  }
  function timeline(data) {
    const utilities = byRound(data.utilities);
    return function sample(i,t,selected) {
      const shots = data.shots || [];
      const a = data.frames[i], next = data.frames[i+1], b = a.round === next?.round ? next : a;
      const actors = [], props = [], effects=[], blind=new Map();
      for (let j=0;j<a.players.length;j++) {
        const p = a.players[j];
        if (p.connected === false || (p.team !== 2 && p.team !== 3)) continue;
        const target = b.players[j]?.id === p.id ? b.players[j] : b.players.find(q=>q.id === p.id);
        actors.push(interpolate(p,target,t-a.t,b.t-a.t));
      }
      const focus = actors.find(p=>p.id === selected) || actors.find(p=>p.alive) || actors[0];
      for (let k=before(shots,t);k>=0 && t-shots[k].t < .14;k--) {
        const shot = shots[k];
        if (shot.round !== a.round) continue;
        const actor = actors.find(p=>p.id === String(shot.playerId));
        if (actor && !actor.recoil) actor.recoil = (1-(t-shot.t)/.14)**2;
      }
      const seen = new Set();
      const current=utilities.get(a.round) || [];
      for (const u of current) {
        if (u.detonated && t>=u.detonate && u.type!=='decoy') {
          seen.add(u.id);
          if (t<u.end || u.type==='flash') sampleEffects(u,t,data,effects,blind);
          continue;
        }
        if (t < u.start || t >= u.end || !(u.path?.length)) continue;
        const k = before(u.path,t);
        if (k<0) continue;
        const p = u.path[k], q = u.path[k+1] || p;
        const m = q.t>p.t ? cap((t-p.t)/(q.t-p.t),0,1) : 0;
        if (u.detonated && t>=u.detonate) props.push(u);
        else props.push({type:u.type,x:lerp(p.x,q.x,m),y:lerp(p.y,q.y,m),z:lerp(p.z,q.z,m)});
        seen.add(u.id);
      }
      for (const g of a.grenades || []) if (!seen.has(g.id)) props.push(g);
      if (a.bomb && (a.bomb.state==='dropped' || a.bomb.state==='planted')) props.push({ ...a.bomb, type:'c4' });
      for (const p of actors) {
        if (blind.has(p.id) || !p.alive || !Number.isFinite(p.raw.flash)) continue;
        const remaining=p.raw.flash-Math.max(0,t-a.t);
        if (remaining>0) blind.set(p.id,{id:p.id,remaining,duration:p.raw.flash});
      }
      const contacts=contactsAt(data.damage || [],current,a.round,t);
      return {time:t, frame:a, focus, actors, props, effects, blind, contacts};
    };
  }

  function cameraFor(sample, options, aspect, obstruction) {
    const p = sample.focus;
    if (options.mode==='free' && options.free) {
      const {eye,yaw,pitch} = options.free;
      return view(eye,yaw,pitch,aspect);
    }
    if (!p) return null;
    const eye = [p.x,p.y,p.z+p.height];
    if (options.mode==='follow') {
      const yaw = p.yaw+options.yaw, pitch = cap(options.pitch,-82,86);
      const back = axes(yaw,pitch).f.map(x=>-x);
      const distance = obstruction(eye,back,options.distance+6);
      return view(move(eye,back,Math.max(0,distance-6)),yaw,pitch,aspect);
    }
    return view(eye,p.yaw,p.pitch,aspect,p.raw.scoped ? 2.25 : 1);
  }
  const api = { axes, move, view, project, timeline, interpolate, cameraFor, cap, before };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.ScenePose = api;
})(globalThis);
