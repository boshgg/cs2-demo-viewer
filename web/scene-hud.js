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
    const label = p => state.players.get(p.id)?.name || p.raw.name || p.id;
    function panel(x,y,w,h,r,fill) {
      ctx.fillStyle=fill;
      ctx.beginPath();
      if (ctx.roundRect) ctx.roundRect(x,y,w,h,r); else ctx.rect(x,y,w,h);
      ctx.fill();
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
    function draw(sample,camera,mode,xray,width,height,scale) {
      const focus=sample.focus, project=root.ScenePose.project;
      ctx.setTransform(scale,0,0,scale,0,0);
      ctx.clearRect(0,0,width+1,height+1);
      hits.length=0;
      ctx.textAlign='center';ctx.textBaseline='middle';
      ctx.font='600 '+(width>720?12:10)+'px system-ui, sans-serif';
      if (xray) {
        for (const p of sample.actors) {
          if (!p.alive || (p===focus && mode!=='free')) continue;
          const point=project(camera,p.x,p.y,p.z+p.height+9);
          if (point && point.depth>18) pill(point,label(p),team(p),11,width,height,p.id);
        }
      }
      for (const prop of sample.props) {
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
