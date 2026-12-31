(function (root) {
  'use strict';
  const $ = id => document.getElementById(id);
  const team = p => p.team === 3 ? '#86c9ff' : '#ffbe61';
  const utility = {smoke:'烟雾弹', flash:'闪光弹', he:'高爆手雷', molotov:'燃烧瓶', incendiary:'燃烧弹', fire:'燃烧弹', decoy:'诱饵弹', c4:'C4'};
  const text = (element,value) => { if (element.textContent !== value) element.textContent = value; };
  function create(state) {
    const ctx = $('scene-overlay').getContext('2d');
    const player = $('scene-pov'), name = $('scene-name'), health = $('scene-health');
    const weapon = $('scene-weapon'), ammo = $('scene-ammo');
    const hits = [];
    const reduced=root.matchMedia?.('(prefers-reduced-motion: reduce)');
    const tau=Math.PI*2;
    const label = p => state.players.get(p.id)?.name || p.raw.name || p.id;
    function panel(x,y,w,h,r,fill) {
      ctx.fillStyle=fill;
      ctx.beginPath();
      if (ctx.roundRect) ctx.roundRect(x,y,w,h,r); else ctx.rect(x,y,w,h);
      ctx.fill();
    }
    function circle(x,y,r,color,fill=false,portion=1) {
      ctx.beginPath();
      ctx.arc(x,y,r,-Math.PI/2,tau*portion-Math.PI/2);
      if (fill) {ctx.fillStyle=color;ctx.fill();}
      else {ctx.strokeStyle=color;ctx.stroke();}
    }
    function contactMark(x,y,size) {
      ctx.save();
      ctx.translate(x,y);ctx.rotate(Math.PI/4);
      ctx.lineWidth=3;ctx.strokeStyle='#15222ed9';
      ctx.strokeRect(-size,-size,size*2,size*2);
      ctx.lineWidth=1.5;ctx.strokeStyle='#81f8ef';
      ctx.strokeRect(-size,-size,size*2,size*2);
      ctx.restore();
    }
    function coverage(sample,x,y,scale,otherFloor) {
      ctx.save();
      ctx.lineWidth=1;
      for (const effect of sample.effects) {
        const u=effect.origin;
        if (effect.type==='fire') {
          // Sampled inferno cells can sit at different heights on stairs.
          for (const cell of effect.cells) if (!otherFloor(cell))
            circle(x(cell.x),y(cell.y),Math.max(1.25,effect.radius*scale),'#ff873dc0',true);
          if (!effect.cells.length && !otherFloor(u)) circle(x(u.x),y(u.y),1.5,'#ff873d',true);
          continue;
        }
        if (otherFloor(u)) continue;
        const a=x(u.x),b=y(u.y);
        if (effect.type==='flash') {
          circle(a,b,2.7,'#fff9b8',true);
          circle(a,b,3.5+3*effect.age,'#fff9b8');
          continue;
        }
        const smoke=effect.type==='smoke';
        ctx.globalAlpha=smoke ? effect.opacity : Math.min(1,effect.left*3);
        ctx.beginPath();
        const n=effect.reach?.length || 32;
        for (let i=0;i<n;i++) {
          const r=scale*Math.min(effect.radius,effect.reach?.[i] ?? effect.radius);
          ctx.lineTo(a+Math.cos(tau*i/n)*r,b-Math.sin(tau*i/n)*r);
        }
        ctx.closePath();
        ctx.fillStyle=smoke?'#ced9e795':'#fc853548';
        ctx.strokeStyle=smoke?'#e1efff':'#ffa03a';
        ctx.fill();ctx.stroke();
        ctx.globalAlpha=1;
        for (const d of effect.hits || []) if (d.victimPos && !otherFloor(d.victimPos))
          circle(x(d.victimPos.x),y(d.victimPos.y),4.8,'#ff654c');
      }
      for (const {point,age} of sample.contacts) if (!otherFloor(point)) {
        ctx.globalAlpha=Math.min(1,(.48-age)*6);
        contactMark(x(point.x),y(point.y),5);
      }
      ctx.globalAlpha=1;
      // A flash reaches the players that were exposed, not a fixed circle.
      for (const v of sample.blind.values()) {
        if (!v.target || !v.origin || otherFloor(v.target)) continue;
        ctx.strokeStyle='#fff4b8cc';
        ctx.beginPath();
        ctx.moveTo(x(v.origin.x),y(v.origin.y));
        ctx.lineTo(x(v.target.x),y(v.target.y));
        ctx.stroke();
      }
      ctx.restore();
    }
    function radar(width,height,sample,camera,mode) {
      const map=state.map, lower=map && camera.eye[2]-48 < map.lowerMaxZ;
      const image=(lower && state.images.lower) || state.images.upper;
      if (!map || !image) return;
      const pad=width<760?7:12;
      const size=Math.floor(Math.min(179,Math.max(66,Math.min(width*.208,height*.295))));
      const scale=(size-4)/(map.scale*(map.radarSize||1024));
      const x=a=>pad+2+(a-map.posX)*scale, y=b=>pad+2+(map.posY-b)*scale;
      panel(pad,pad,size,size,8,'rgba(13,21,29,.82)');
      ctx.save();ctx.clip();
      ctx.globalAlpha=.88;
      ctx.drawImage(image,pad+2,pad+2,size-4,size-4);
      ctx.globalAlpha=1;
      coverage(sample,x,y,scale,p=>state.images.lower && (p.z<map.lowerMaxZ)!==lower);
      for (const p of sample.actors) {
        if (!p.alive) continue;
        const focus=mode!=='free' && p===sample.focus;
        const px=x(p.x),py=y(p.y);
        hits.push({x:px,y:py,id:p.id});
        ctx.save();
        ctx.translate(px,py);
        ctx.rotate(-p.yaw*Math.PI/180);
        if (state.images.lower && (p.z<map.lowerMaxZ)!==lower) ctx.globalAlpha=.55;
        ctx.fillStyle=team(p);
        ctx.strokeStyle=focus?'#fff':'#161b20';
        ctx.lineWidth=focus?1.6:1;
        const radius=focus?3.85:size<90?1.95:2.85;
        ctx.beginPath(); ctx.arc(0,0,radius,0,2*Math.PI); ctx.fill(); ctx.stroke();
        const flash=sample.blind.get(p.id);
        if (flash) {
          ctx.rotate(p.yaw*Math.PI/180);
          ctx.lineWidth=1.75;
          circle(0,0,radius+2,'#fff7b2',false,flash.remaining/flash.duration);
          ctx.rotate(-p.yaw*Math.PI/180);
        }
        if (focus) {
          ctx.beginPath(); ctx.moveTo(5,-3);ctx.lineTo(10,0);ctx.lineTo(5,3);ctx.fill();
        }
        ctx.restore();
      }
      if (mode==='free') {
        ctx.translate(x(camera.eye[0]),y(camera.eye[1]));
        ctx.rotate(-camera.yaw*Math.PI/180);
        ctx.beginPath();ctx.moveTo(6,0);ctx.lineTo(-4,-4);ctx.lineTo(-4,4);ctx.closePath();
        ctx.fillStyle='#80ffdd';ctx.fill();
      }
      ctx.restore();
    }
    function pill(point,content,color,offset,w,h,id) {
      if (!point || point.x < 0 || point.x > 1 || point.y < 0 || point.y > 1) return;
      const x=point.x*w,y=point.y*h-offset;
      if (y<10 || y>h-9) return;
      const len=Math.min(115,ctx.measureText(content).width+12);
      panel(x-len*.5,y-8,len,16,4,'rgba(12,21,30,.79)');
      ctx.fillStyle=color;
      ctx.fillText(content,x,y+.5,len-9);
      if (id) hits.push({x,y,id});
    }
    function exposure(sample,camera,mode,xray,w,h) {
      const project=root.ScenePose.project;
      ctx.save();
      const v=mode==='pov' && sample.focus?.alive && sample.blind.get(sample.focus.id);
      if (v) {
        const p=v.origin && project(camera,v.origin.x,v.origin.y,v.origin.z);
        const x=w*Math.min(1,Math.max(0,p?.x??.5)), y=h*Math.min(1,Math.max(0,p?.y??.5));
        const glow=ctx.createRadialGradient(x,y,0,x,y,Math.hypot(w,h)*.86);
        glow.addColorStop(0,'#fffef2');glow.addColorStop(1,'#eceadfbd');
        ctx.globalAlpha=(reduced?.matches ? .18 : .70)*Math.min(1,v.remaining/.95);
        ctx.fillStyle=glow;ctx.fillRect(0,0,w,h);
        ctx.globalAlpha=1;
        // Keep a readable recovery arc even when reduced motion is enabled.
        ctx.lineWidth=3;circle(w/2,h/2,17,'#37383490');
        ctx.lineWidth=2;circle(w/2,h/2,17,'#fff6b2',false,v.remaining/v.duration);
      }
      if (xray) for (const actor of sample.actors) {
        const flash=sample.blind.get(actor.id);
        if (!flash || !actor.alive || (actor===sample.focus && mode==='pov')) continue;
        const head=project(camera,actor.x,actor.y,actor.z+actor.height);
        if (!head || head.depth<15) continue;
        const x=head.x*w,y=head.y*h;
        ctx.lineWidth=3;circle(x,y,7,'#343537a0');
        ctx.lineWidth=2;circle(x,y,7,'#fff5b6',false,flash.remaining/flash.duration);
        circle(x,y,3,'#fffde2',true);
      }
      for (const {point,hit,age} of sample.contacts) {
        const own=mode==='pov' && String(hit.victimId)===sample.focus?.id;
        if (!own && !xray) continue;
        const p=own?{x:.5,y:.5}:project(camera,point.x,point.y,point.z);
        if (!p) continue;
        ctx.globalAlpha=Math.min(1,(.48-age)*6);
        contactMark(p.x*w,p.y*h,own?12:7);
        pill(p,'−'+hit.damage+' HP','#83f8e3',own?34:18,w,h);
      }
      for (const e of sample.effects) for (const d of e.hits || []) {
        ctx.globalAlpha=Math.min(1,e.left*4);
        if (mode==='pov' && String(d.victimId)===sample.focus?.id) {
          ctx.lineWidth=4;
          ctx.strokeStyle='#ff774d';
          ctx.beginPath();ctx.arc(w/2,h/2,29,.17*Math.PI,.83*Math.PI);ctx.stroke();
          pill({x:.5,y:.5},'−'+d.damage+' HP','#ffb693',-47,w,h);
        } else if (xray && d.victimPos) {
          const p=d.victimPos;
          pill(project(camera,p.x,p.y,p.z+40),'−'+d.damage+' HP','#ffb693',0,w,h);
        }
      }
      ctx.restore();
    }
    function draw(sample,camera,mode,xray,width,height,scale) {
      const focus=sample.focus, project=root.ScenePose.project;
      ctx.setTransform(scale,0,0,scale,0,0);
      ctx.clearRect(0,0,width+1,height+1);
      hits.length=0;
      ctx.textAlign='center';ctx.textBaseline='middle';
      ctx.font='600 '+(width>720?12:10)+'px system-ui, sans-serif';
      exposure(sample,camera,mode,xray,width,height);
      if (xray) {
        for (const p of sample.actors) {
          if (!p.alive || (p===focus && mode!=='free')) continue;
          const point=project(camera,p.x,p.y,p.z+p.height+9);
          if (point && point.depth>18) pill(point,label(p),team(p),11,width,height,p.id);
        }
      }
      // Floating labels are for analysis only. With X-ray off the opaque
      // geometry and the smoke volume determine which objects are visible.
      if (xray) for (const prop of sample.props) {
        if (![prop.x,prop.y,prop.z].every(Number.isFinite)) continue;
        const point=project(camera,prop.x,prop.y,prop.z+3);
        if (point && point.depth>10) pill(point,utility[prop.type]||prop.type,
          prop.type==='c4'?'#ffc16b':'#a8f4e7',11,width,height);
      }
      if (mode==='pov' && focus?.alive) {
        const x=Math.round(width/2)+.5,y=Math.round(height/2)+.5;
        const length=focus.raw.scoped?17:6;
        ctx.beginPath();
        for (const s of [-1,1]) {
          ctx.moveTo(x+2*s,y);ctx.lineTo(x+length*s,y);
          ctx.moveTo(x,y+2*s);ctx.lineTo(x,y+length*s);
        }
        ctx.strokeStyle='#102e2ed0';ctx.lineWidth=3;ctx.stroke();
        ctx.strokeStyle='#8affdc';ctx.lineWidth=1.3;ctx.stroke();
      }
      radar(width,height,sample,camera,mode);
      player.hidden = mode==='free' || !focus;
      if (!player.hidden) {
        const p=focus.raw;
        if (player.dataset.team!==String(p.team)) player.dataset.team=String(p.team);
        text(name,label(focus));
        text(health,focus.alive ? 'HP '+p.hp+'  ·  '+(p.armor||0)+' AP' : '已阵亡');
        text(weapon,p.weapon || '—');
        text(ammo,!focus.alive ? '—' : p.scoped ? '开镜' : p.ammo>=0 && !/knife|bayonet/i.test(p.weapon) ? p.ammo+' / '+(p.reserve||0) : '—');
      }
    }
    function pick(x,y) {
      let best=14,id=null;
      for (const p of hits) {
        const d=Math.hypot(p.x-x,p.y-y);
        if (d<best) {best=d;id=p.id;}
      }
      return id;
    }
    return {draw,pick};
  }
  root.SceneHud={create};
})(window);
