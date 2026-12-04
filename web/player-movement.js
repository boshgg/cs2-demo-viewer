(() => {
  'use strict';
  const labels = { run: '跑步', walk: '静步', idle: '静止', crouch: '蹲行', air: '空中' };

  function label(player) {
    if (!player || player.alive === false || player.connected === false) return '';
    return Object.hasOwn(labels, player.movement) ? labels[player.movement] : '';
  }

  window.ReplayMovement = { label };
})();
