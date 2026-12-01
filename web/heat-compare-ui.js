(() => {
  'use strict';
  function mount(getScope) {
    const $ = id => document.getElementById(id);
    const cmp = window.ReplayHeatCompare, groups = [null, null], sides = ['a','b'];
    const format = value => value.toLocaleString('zh-CN', {maximumFractionDigits: 2});
    const status = $('compare-status');
    let region = null, view = null, busy = false;
    function render(recalculate = true) {
      const metric = Number($('compare-metric').value);
      if (recalculate) view = cmp.normalizedGroups(groups, metric, window.ReplayHeatmap);
      const unit = metric === 0 ? '秒 / 回合' : '次 / 100 回合';
      $('compare-legend').textContent = groups.some(Boolean) ? '两组共用线性色阶，蓝 → 绿 → 红，平滑后的峰值为 '+format(view.peak)+' '+unit+'。分母为所选队伍、队员及阵营的全部参赛回合，包含零记录回合。点击地图可查区域原始数据。' : '';
      sides.forEach((key,i) => {
        const group = groups[i], raster = view.rasters[i], canvas = $('compare-map-'+key);
        const ctx = canvas.getContext('2d');
        ctx.fillStyle = '#121920'; ctx.fillRect(0,0,256,256);
        if (group?.image) ctx.drawImage(group.image,0,0,256,256);
        const label = $('compare-label-'+key), prefix = key.toUpperCase()+' 组';
        if (!group) { label.textContent = prefix+'待选择'; return; }
        const missing = group.matches.filter(m => m.missing[metric]);
        const partial = raster.known.filter(m => m.partial?.[metric]).length;
        const conditions = metric === 4 ? group.utilityLabel : group.heatLabel;
        const matchCount = raster.known.filter(m => m.rounds > 0).length;
        const sample = raster.rounds === 0 ? '无可比回合' : raster.rounds < 10 ? '少于 10 回合' : '';
        label.textContent = [prefix,group.label,conditions,matchCount+' 场 · '+raster.rounds+' 回合',sample,
          missing.length ? '缺记录排除 '+missing.length+' 场' : '',partial ? partial+' 场仅有部分时间或阶段记录' : ''].filter(Boolean).join(' · ');
        const scope = document.createElement('details'), names = document.createElement('summary');
        names.textContent = '所选录像（'+group.matches.length+' 场）'; scope.append(names);
        for (const m of group.matches) {
          const line = document.createElement('div');
          line.textContent = m.name+' · '+(m.missing[metric] || (m.rounds+' 回合'));
          scope.append(line);
        }
        label.append(scope);
        const layer = document.createElement('canvas'); layer.width = layer.height = 256;
        layer.getContext('2d').putImageData(new ImageData(window.ReplayHeatmap.colorize(raster.pixels,'linear'),256,256),0,0);
        ctx.drawImage(layer,0,0);
        if (region) {
          const stride=256*cmp.regionSize/cmp.size;
          ctx.lineWidth=1.5; ctx.strokeStyle='#fff'; ctx.strokeRect(region.x*stride,region.y*stride,stride,stride);
        }
      });
      const detail = $('compare-details'); detail.replaceChildren();
      if (!region) return;
      sides.forEach((key,i) => {
        if (!groups[i]) return;
        const {known,rounds} = view.rasters[i];
        const list = document.createElement('details'), summary = document.createElement('summary');
        let total = 0;
        for (const m of known) {
          const raw = cmp.regionValue(m, metric, region);
          if (!raw) continue;
          total += raw;
          const link = document.createElement('a');
          link.href = (window.ReplayHostedBase || '/')+'?'+new URLSearchParams({demo:m.synthetic ? 'sample' : m.id});
          link.target = '_blank'; link.rel = 'noopener'; link.textContent = m.name+' · '+format(raw)+(metric===0?' 秒':' 次')+' ↗';
          const p = document.createElement('p'); p.append(link); list.append(p);
        }
        const rate = rounds ? format(total*(metric===0?1:100)/rounds)+' '+unit : '无样本';
        summary.textContent = key.toUpperCase()+' 组 · 区域合计 '+format(total)+(metric===0?' 秒':' 次')+' · '+rounds+' 回合 · '+rate;
        list.prepend(summary); detail.append(list);
      });
    }
    async function capture(i) {
      if (busy) return;
      const scope = getScope(), {filter,geometry} = scope;
      if (!scope.demos.length) {status.textContent='请先在当前地图加入并勾选录像。'; return;}
      const other = groups[1-i], identity = JSON.stringify([filter.map, filter.floor,geometry]);
      if (other && identity !== other.identity) {status.textContent='两组需要使用相同地图、楼层与坐标范围。要更换地图，请先清空对比。';return;}
      busy=true; sides.forEach(k=>$('heat-capture-'+k).disabled=true); $('compare-clear').disabled=true;
      let worker;
      try {
        const matches=[];
        worker = new Worker('./heat-compare-worker.js');
        for (const record of scope.demos) {
          status.textContent='正在读取 '+(matches.length+1)+' / '+scope.demos.length+' · '+record.name;
          let demo=record;
          if (!Array.isArray(demo.roundLineups) && (filter.teamIds || filter.playerIds)) {
            try {
              const response=await fetch('/api/demos/'+encodeURIComponent(demo.id)+'/statistics');
              if (response.ok) demo={...demo,roundLineups:cmp.lineupsFromStatistics(demo, await response.json())};
            } catch { /* The summary will mark this recording's missing denominator. */ }
          }
          const match=await new Promise((resolve,reject)=>{
            worker.onerror=()=>reject(Error('热力图对比计算失败。'));
            worker.onmessage=({data})=>data.error?reject(Error(data.error)):resolve(data.match);
            worker.postMessage({demo,filter,geometry});
          });
          matches.push(match);
        }
        groups[i]={identity,label:scope.label,heatLabel:scope.heatLabel,utilityLabel:scope.utilityLabel,image:scope.image,matches}; region=null;
        render(); status.textContent='已记下 '+sides[i].toUpperCase()+' 组筛选。';
      } catch(error) {status.textContent=error.message;}
      finally {worker?.terminate();busy=false;sides.forEach(k=>$('heat-capture-'+k).disabled=false);$('compare-clear').disabled=false;}
    }
    sides.forEach((key,i)=>{
      $('heat-capture-'+key).addEventListener('click',()=>capture(i));
      $('compare-map-'+key).addEventListener('click',event=>{
        if (!groups[i]) return;
        const box=event.currentTarget.getBoundingClientRect(), count=cmp.size/cmp.regionSize;
        const index=(value,origin,span)=>Math.min(count-1,Math.max(0,Math.floor((value-origin)*count/span)));
        region={x:index(event.clientX,box.left,box.width),y:index(event.clientY,box.top,box.height)}; render(false);
      });
    });
    $('compare-metric').addEventListener('change',render);
    $('compare-clear').addEventListener('click',()=>{groups.fill(null);region=null;status.textContent='已清空。';render();});
  }
  window.ReplayHeatCompareUI={mount};
})();
