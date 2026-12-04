'use strict';

window.TacticalPlayer = {
  create({ get, project, drawBase }) {
    let hits = [],
      side = 3,
      screens = [],
      cursor = 0,
      dual = false,
      offset = 0,
      timer = 0,
      previous = 0;
    const cache = new Map();
    let loading, loadMatch;
    const node = (tag, text) => {
      const el = document.createElement(tag);
      el.textContent = text ?? '';
      return el;
    };
    function stop() {
      cancelAnimationFrame(timer);
      timer = 0;
      previous = 0;
      get('toggle').textContent = '播放';
    }
    function close() {
      stop();
      loading?.abort();
      loading = null;
      screens = [];
      get('preview').hidden = true;
    }
    const title = (h) => h.name + ' · R' + h.round;
    function makeScreen(index, options, clip) {
      const hit = hits[index],
        figure = node('figure'),
        canvas = node('canvas');
      canvas.width = canvas.height = 500;
      canvas.setAttribute('aria-label', title(hit) + ' 的雷达回放');
      if (options) {
        const select = node('select');
        select.setAttribute('aria-label', hit.winner === side ? '选择获胜回合' : '选择失利回合');
        for (const i of options) select.add(new Option(title(hits[i]), String(i)));
        select.value = String(index);
        select.onchange = () => {
          const chosen = screens.map((s) => s.index);
          chosen[hit.winner === side ? 0 : 1] = Number(select.value);
          compare(chosen);
        };
        figure.append(select);
      }
      figure.append(
        canvas,
        node('figcaption', (dual ? (hit.winner === side ? '胜 · ' : '负 · ') : '') + title(hit))
      );
      get('screens').append(figure);
      return { index, canvas, clip };
    }
    function render() {
      for (const { index, canvas, clip } of screens) {
        const h = hits[index],
          ctx = drawBase(canvas),
          t = h.anchor + offset;
        const frame = (clip.frames || []).findLast((f) => f.time <= t + 0.0001);
        if (t < h.start || t > h.end || !frame || t - frame.time > 0.7) {
          ctx.fillStyle = '#d1dce0';
          ctx.font = '16px sans-serif';
          ctx.fillText('此时无位置记录', 10, 23);
          continue;
        }
        const dots = [];
        const radius = 5;
        for (const [id, x, y, z, team] of frame.players || []) {
          if (h.zone.floor !== 'all' && z < h.zone.lowerMaxZ !== (h.zone.floor === 'lower')) continue;
          const p = project({ x, y }),
            px = p.x * canvas.width,
            py = p.y * canvas.height;
          const movement = window.ReplayMovement.effect({
            movement: frame.movement?.[id], crouching: frame.crouching?.includes(id)
          });
          const extent = window.ReplayMovement.draw(ctx, px, py, radius, movement, t);
          dots.push({ id, team, px, py, extent });
        }
        for (const { id, team, px, py, extent } of dots) {
          ctx.fillStyle = team === 3 ? '#69c9fa' : '#fac363';
          ctx.beginPath();
          ctx.arc(px, py, radius, 0, 2 * Math.PI);
          ctx.fill();
          ctx.font = '14px sans-serif';
          ctx.fillText(clip.names[id] || '', px + Math.max(radius, extent) + 2, py - 3);
        }
      }
      get('clock').textContent = (offset >= 0 ? '+' : '') + offset.toFixed(1) + ' 秒';
      get('seek').value = String(offset);
    }
    function advance(now) {
      if (previous) offset += (now - previous) / 1000;
      previous = now;
      if (offset >= Number(get('seek').max)) {
        if (!dual && cursor + 1 < hits.length) {
          playlist(cursor + 1);
          return;
        }
        offset = Number(get('seek').max);
        render();
        stop();
        return;
      }
      render();
      timer = requestAnimationFrame(advance);
    }
    function start() {
      stop();
      get('toggle').textContent = '暂停';
      timer = requestAnimationFrame(advance);
    }
    async function open(indices, choices) {
      loading?.abort();
      const request = new AbortController();
      loading = request;
      stop();
      get('screens').replaceChildren();
      get('preview').hidden = false;
      screens = [];
      get('seek').disabled = true;
      get('toggle').disabled = true;
      get('next').hidden = true;
      get('preview-status').textContent = '正在载入所选比赛片段…';
      try {
        const ids = new Set(indices.map((index) => hits[index].id));
        const recordings = new Map();
        for (const id of ids) {
          let recording = cache.get(id);
          if (!recording) recording = await loadMatch(id, request.signal);
          if (loading !== request) return;
          cache.delete(id);
          cache.set(id, recording);
          recordings.set(id, recording);
          if (cache.size > 3) cache.delete(cache.keys().next().value);
        }
        screens = indices.map((index, i) => {
          const h = hits[index],
            recording = recordings.get(h.id);
          const clip = recording.hits.find((c) => c.round === h.round && c.anchor === h.anchor);
          if (!clip || !clip.frames?.length) throw Error('此回合片段不可用，请重新检索。');
          return makeScreen(index, choices?.[i], { frames: clip.frames, names: recording.names });
        });
        get('preview-status').textContent = '';
      } catch (err) {
        if (loading === request) get('preview-status').textContent = err.message || '片段载入失败。';
        return;
      }
      get('seek').disabled = false;
      get('toggle').disabled = false;
      // Use the intersection: both screens always display the same time relative to contact.
      const min = Math.max(...indices.map((i) => hits[i].start - hits[i].anchor));
      const max = Math.min(...indices.map((i) => hits[i].end - hits[i].anchor));
      get('seek').min = String(min);
      get('seek').max = String(max);
      offset = min;
      get('next').hidden = dual || cursor + 1 >= hits.length;
      render();
      start();
    }
    function playlist(index = 0) {
      if (!hits[index]) return;
      dual = false;
      cursor = index;
      return open([index]);
    }
    function compare(chosen) {
      const wins = [],
        losses = [];
      hits.forEach((h, i) => {
        if (h.contact == null) return;
        if (h.winner === side) wins.push(i);
        else if (h.winner === 5 - side) losses.push(i);
      });
      if (!wins.length || !losses.length) return;
      dual = true;
      return open(chosen || [wins[0], losses[0]], [wins, losses]);
    }
    get('next').onclick = () => playlist(cursor + 1);
    get('toggle').onclick = () => {
      if (timer) stop();
      else {
        if (offset >= Number(get('seek').max)) offset = Number(get('seek').min);
        start();
      }
    };
    get('seek').oninput = () => {
      stop();
      offset = Number(get('seek').value);
      render();
    };
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) stop();
    });
    return {
      close,
      playlist,
      compare,
      setHits(rows, ownSide, loader) {
        cache.clear();
        loadMatch = loader;
        close();
        hits = rows;
        side = ownSide;
      }
    };
  }
};
