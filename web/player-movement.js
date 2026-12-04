(() => {
  'use strict';
  const labels = { run: '跑步', walk: '静步', idle: '静止', crouch: '蹲行', air: '空中' };
  const reducedMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)');
  const ripples = {
    run: { color: '#ffdb59', period: 1.20, waves: 2, reach: 2.35 },
    walk: { color: '#65b5ff', period: 1.65, waves: 1, reach: 1.45 },
    crouch: { color: '#f4f7ff', period: 2.80, waves: 1, reach: 1.0 }
  };

  function state(player) {
    if (!player || player.alive === false || player.connected === false) return '';
    if (!Object.hasOwn(labels, player.movement)) return '';
    if (player.crouching && player.movement !== 'air') return 'crouch';
    return player.movement;
  }

  function label(player) {
    const mode = state(player);
    if (mode === 'crouch' && player.movement === 'idle') return '蹲伏';
    return labels[mode] || '';
  }

  function effect(player) {
    const mode = state(player);
    return mode === 'idle' ? '' : mode;
  }

  function wings(ctx, x, y, radius) {
    const span = Math.max(5, radius * 1.65);
    ctx.fillStyle = '#e4f5ff';
    ctx.strokeStyle = '#263c50';
    ctx.lineWidth = 1;
    ctx.lineJoin = 'round';
    for (const side of [-1, 1]) {
      const root = x + side * (radius - .5);
      const w = side * span;
      ctx.beginPath();
      ctx.moveTo(root, y + radius * .38);
      ctx.quadraticCurveTo(root + w * .7, y + radius * .48, root + w * .87, y - span * .20);
      ctx.lineTo(root + w * .58, y - span * .18);
      ctx.quadraticCurveTo(root + w * .96, y - span * .42, root + w, y - span * .84);
      ctx.quadraticCurveTo(root + w * .62, y - span * .58, root + w * .25, y - span * .54);
      ctx.quadraticCurveTo(root, y - span * .42, root, y + radius * .38);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
    }
    return radius + span;
  }

  // Draw behind the player dot. The fixed outer extent lets name labels avoid
  // the effect without changing their layout as a wave expands.
  function draw(ctx, x, y, radius, movement, time, still = reducedMotion?.matches) {
    if (movement === 'air') {
      ctx.save();
      const extent = wings(ctx, x, y, radius);
      ctx.restore();
      return extent;
    }
    if (!Object.hasOwn(ripples, movement)) return 0;
    const { color, period, waves, reach } = ripples[movement];
    const inner = radius + 2;
    const travel = (radius + 1) * reach;
    const cycle = still ? .35 : time / period;
    ctx.save();
    const opacity = ctx.globalAlpha;
    ctx.strokeStyle = color;
    // This faint inner rim keeps the movement legible even when a player
    // pauses the replay as the outer wave fades.
    ctx.globalAlpha = opacity * .65;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.arc(x, y, inner, 0, Math.PI * 2);
    ctx.stroke();
    for (let i = 0; i < waves; i++) {
      const phase = (cycle + i / waves) % 1;
      ctx.globalAlpha = opacity * (1 - phase);
      ctx.lineWidth = movement === 'run' ? 1.8 : 1.5;
      ctx.beginPath();
      ctx.arc(x, y, inner + phase * travel, 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.restore();
    return inner + travel;
  }

  window.ReplayMovement = { label, effect, draw };
})();
