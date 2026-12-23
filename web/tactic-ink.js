/* Coordinates belong to the radar artwork. Pen and badge sizes are in CSS pixels. */
(() => {
  'use strict';
  const stamps = new Set(['smoke', 'flash', 'he', 'molotov', 'incendiary', 'decoy', 'fight', 'death']);
  const strokes = new Set(['pen', 'line', 'arrow', 'straight-arrow']);
  const badgeRadius = 13;
  const eraserRadius = 8;
  const historyLimit = 64;
  const validPoint = p => p && Number.isFinite(p.x) && Number.isFinite(p.y);

  function arrowhead({ tool, points }, scale) {
    if ((tool !== 'arrow' && tool !== 'straight-arrow') || points.length < 2) return null;
    const tip = points.at(-1);
    // Look back along the stroke so a tiny wobble on release won't turn the arrow.
    let i = points.length - 2;
    while (i > 0 && Math.hypot(tip.x - points[i].x, tip.y - points[i].y) * scale < 10) i--;
    const dx = tip.x - points[i].x, dy = tip.y - points[i].y;
    const distance = Math.hypot(dx, dy);
    if (!distance) return null;
    const length = Math.min(11 / scale, distance * .8);
    const x = dx * length / distance, y = dy * length / distance;
    return [
      {x: tip.x - x - y * .55, y: tip.y - y + x * .55},
      tip,
      {x: tip.x - x + y * .55, y: tip.y - y - x * .55}
    ];
  }

  function drawStroke(ctx, mark, scale) {
    const { points, color } = mark;
    ctx.beginPath();
    if (points.length === 1) {
      ctx.arc(points[0].x, points[0].y, 2 / scale, 0, Math.PI * 2);
      ctx.fillStyle = color;
      ctx.fill();
      return;
    }
    ctx.moveTo(points[0].x, points[0].y);
    for (let i = 1; i < points.length; i++) ctx.lineTo(points[i].x, points[i].y);
    const head = arrowhead(mark, scale);
    if (head) {
      ctx.moveTo(head[0].x, head[0].y);
      ctx.lineTo(head[1].x, head[1].y);
      ctx.lineTo(head[2].x, head[2].y);
    }
    ctx.strokeStyle = 'rgba(10,15,22,.72)';
    ctx.lineWidth = 5 / scale;
    ctx.stroke();
    ctx.strokeStyle = color;
    ctx.lineWidth = 3 / scale;
    ctx.stroke();
  }

  function drawFight(ctx) {
    for (const side of [-1, 1]) {
      ctx.save();
      ctx.scale(side, 1);
      ctx.rotate(Math.PI / 4);
      ctx.beginPath();
      ctx.moveTo(0, -11);
      ctx.lineTo(1.4, -8);
      ctx.lineTo(1.4, 5);
      ctx.lineTo(-1.4, 5);
      ctx.lineTo(-1.4, -8);
      ctx.closePath();
      ctx.fill();
      ctx.fillRect(-4, 5, 8, 1.8);
      ctx.fillRect(-1, 6, 2, 4);
      ctx.restore();
    }
  }

  function drawDeath(ctx) {
    ctx.beginPath();
    ctx.arc(0, -1, 7.5, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillRect(-4.5, 3, 9, 5);
    ctx.fillStyle = '#111820';
    for (const side of [-1, 1]) {
      ctx.beginPath();
      ctx.arc(side * 3, -.5, 2.1, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillRect(side * 1.5 - .6, 5, 1.2, 3);
    }
  }

  function drawStamp(ctx, {tool, color, points}, scale) {
    ctx.save();
    ctx.translate(points[0].x, points[0].y);
    ctx.scale(1 / scale, 1 / scale);
    ctx.beginPath();
    ctx.arc(0, 0, badgeRadius, 0, Math.PI * 2);
    ctx.fillStyle = '#111820';
    ctx.fill();
    ctx.strokeStyle = color;
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.fillStyle = '#fff';
    if (tool === 'fight') drawFight(ctx);
    else if (tool === 'death') drawDeath(ctx);
    else window.ReplayIcons.draw(ctx, tool, 0, 0, 18, 19);
    ctx.restore();
  }

  function distanceToSegment(p, a, b) {
    const x = b.x - a.x, y = b.y - a.y;
    const length2 = x * x + y * y;
    const t = length2 ? Math.max(0, Math.min(1, ((p.x - a.x) * x + (p.y - a.y) * y) / length2)) : 0;
    return Math.hypot(p.x - a.x - t * x, p.y - a.y - t * y);
  }

  function side(a, b, p) {
    return (b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x);
  }

  // Test the entire eraser sweep, including crossings between sparse pointer events.
  function touches(mark, a, b, scale) {
    const {tool, points} = mark;
    const radius = (eraserRadius + (stamps.has(tool) ? badgeRadius : 2)) / scale;
    function hitsPath(path) {
      if (distanceToSegment(path[0], a, b) <= radius) return true;
      for (let i = 1; i < path.length; i++) {
        const p = path[i - 1], q = path[i];
        if (distanceToSegment(q, a, b) <= radius || distanceToSegment(a, p, q) <= radius ||
            distanceToSegment(b, p, q) <= radius ||
            (side(a, b, p) * side(a, b, q) < 0 && side(p, q, a) * side(p, q, b) < 0)) return true;
      }
      return false;
    }
    if (hitsPath(points)) return true;
    const head = arrowhead(mark, scale);
    return head && hitsPath(head);
  }

  function create({ onChange = () => {} } = {}) {
    const scopes = new Map();
    let current, draft = null;

    function setScope(key) {
      if (!scopes.has(key)) scopes.set(key, {marks: [], undo: [], redo: []});
      if (current === scopes.get(key)) return;
      current = scopes.get(key);
      draft = null;
      onChange();
    }

    function cancel() {
      if (!draft) return false;
      draft = null;
      onChange();
      return true;
    }

    // Committed marks are immutable, so undo history only copies references.
    function commit(marks) {
      current.undo.push(current.marks);
      if (current.undo.length > historyLimit) current.undo.shift();
      current.redo.length = 0;
      current.marks = marks;
      onChange();
      return true;
    }

    function restore(from, to) {
      if (draft) return cancel();
      if (!current?.[from].length) return false;
      current[to].push(current.marks);
      current.marks = current[from].pop();
      onChange();
      return true;
    }

    function clear() {
      if (!current?.marks.length) return cancel();
      draft = null;
      return commit([]);
    }

    function begin(tool, color, point, scale = 1) {
      if (!current || draft || !validPoint(point) || !(scale > 0)) return false;
      if (tool === 'erase') {
        draft = {tool, last: point, kept: current.marks};
        return move(point, scale);
      }
      if (!stamps.has(tool) && !strokes.has(tool)) return false;
      draft = {tool, color, points: [point]};
      return true;
    }

    function move(point, scale = 1) {
      if (!draft || !validPoint(point) || !(scale > 0)) return false;
      const {tool, points} = draft;
      if (tool === 'erase') {
        draft.kept = draft.kept.filter(mark => !touches(mark, draft.last, point, scale));
        draft.last = point;
      } else if (stamps.has(tool)) {
        points[0] = point;
      } else if (tool === 'line' || tool === 'straight-arrow') {
        points[1] = point;
      } else {
        const last = points.at(-1);
        if (Math.hypot(point.x - last.x, point.y - last.y) * scale < .75) return false;
        points.push(point);
      }
      return true;
    }

    function end(point, scale = 1) {
      if (!draft) return false;
      if (!validPoint(point) || !(scale > 0)) return cancel();
      move(point, scale);
      const mark = draft;
      if (mark.tool === 'erase') {
        if (mark.kept.length === current.marks.length) return cancel();
        draft = null;
        return commit(mark.kept);
      }
      const [start, next] = mark.points;
      if (mark.tool === 'arrow' && !next) return cancel();
      if ((mark.tool === 'line' || mark.tool === 'straight-arrow') &&
          Math.hypot(next.x - start.x, next.y - start.y) * scale < 1) return cancel();
      draft = null;
      return commit([...current.marks, mark]);
    }

    function draw(ctx, {left, top, scale}) {
      if (!current || (!current.marks.length && !draft) || !(scale > 0)) return;
      ctx.save();
      ctx.translate(left, top);
      ctx.scale(scale, scale);
      ctx.lineJoin = ctx.lineCap = 'round';
      function paint(mark) {
        if (stamps.has(mark.tool)) drawStamp(ctx, mark, scale);
        else drawStroke(ctx, mark, scale);
      }
      for (const mark of draft?.kept || current.marks) paint(mark);
      if (draft && draft.tool !== 'erase') paint(draft);
      ctx.restore();
    }

    return {
      setScope, begin, move, end, cancel, clear, draw,
      undo: () => restore('undo', 'redo'),
      redo: () => restore('redo', 'undo'),
      get canUndo() { return !!current?.undo.length; },
      get canRedo() { return !!current?.redo.length; },
      get hasMarks() { return !!current?.marks.length; }
    };
  }
  window.TacticInk = Object.freeze({ create });
})();
