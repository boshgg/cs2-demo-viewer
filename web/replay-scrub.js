(() => {
  'use strict';

  function bind({ slider, enabled, onStart, onInput, onEnd }) {
    let gesture = null;
    let wheelTimer;
    const available = () => enabled() && !slider.disabled;

    function start(pointerId) {
      if (!gesture) {
        gesture = { pointerId, position: Number(slider.value), value: Number(slider.value) };
        onStart?.();
      } else {
        // A press may follow the last wheel event before its idle timeout.
        clearTimeout(wheelTimer);
        gesture.pointerId = pointerId;
      }
    }

    function cancel() {
      if (!gesture) return;
      const { pointerId } = gesture;
      gesture = null;
      clearTimeout(wheelTimer);
      if (pointerId !== null) {
        if (slider.hasPointerCapture?.(pointerId)) slider.releasePointerCapture(pointerId);
        window.removeEventListener('pointermove', move);
        window.removeEventListener('pointerup', move);
        window.removeEventListener('pointercancel', interrupted);
      }
      onEnd?.();
    }

    function write(position) {
      // Keep sub-step wheel motion, but send only changes to the native range value.
      gesture.position = Math.min(Number(slider.max), Math.max(Number(slider.min), position));
      slider.value = String(gesture.position);
      const value = Number(slider.value);
      if (value === gesture.value) return;
      gesture.value = value;
      onInput(value);
    }

    function point(event) {
      const { left, width } = slider.getBoundingClientRect();
      const thumb = parseFloat(getComputedStyle(slider).getPropertyValue('--replay-thumb')) || 22;
      if (width <= thumb) return;
      const ratio = (event.clientX - left - thumb / 2) / (width - thumb);
      const min = Number(slider.min);
      write(min + ratio * (Number(slider.max) - min));
    }

    function move(event) {
      if (gesture?.pointerId !== event.pointerId) return;
      if (!available()) return cancel();
      event.preventDefault();
      point(event);
      if (event.type === 'pointerup') cancel();
    }

    function interrupted(event) {
      if (gesture?.pointerId === event.pointerId) cancel();
    }

    slider.addEventListener('pointerdown', event => {
      if (!available() || event.button !== 0) return;
      event.preventDefault();
      if (event.isPrimary === false || gesture && gesture.pointerId !== null) return;
      slider.focus({ preventScroll: true });
      start(event.pointerId);
      try {
        slider.setPointerCapture(event.pointerId);
      } catch {
        // Some mouse bridges expose pointer events but cannot retain capture.
        window.addEventListener('pointermove', move);
        window.addEventListener('pointerup', move);
        window.addEventListener('pointercancel', interrupted);
      }
      point(event);
    });
    slider.addEventListener('pointermove', move);
    slider.addEventListener('pointerup', move);
    slider.addEventListener('pointercancel', interrupted);
    slider.addEventListener('lostpointercapture', interrupted);

    // A Mac touch bridge can deliver one-finger swipes as scroll deltas.
    slider.addEventListener('wheel', event => {
      if (!available()) return cancel();
      event.preventDefault();
      if (event.ctrlKey || gesture && gesture.pointerId !== null) return;
      const delta = Math.abs(event.deltaX) > Math.abs(event.deltaY) ? event.deltaX : -event.deltaY;
      if (!delta) return;
      const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? 100 : 1;
      const pixels = Math.max(-200, Math.min(200, delta * unit));
      const scale = Math.min((Number(slider.max) - Number(slider.min)) / 1200, 1 / 20);
      start(null);
      wheelTimer = setTimeout(cancel, 160);
      write(gesture.position + pixels * scale);
    }, { passive: false });

    // WebKit can also run its native range drag for the same touch.
    slider.addEventListener('touchstart', event => {
      if (available()) event.preventDefault();
    }, { passive: false });
    for (const type of ['input', 'change']) {
      slider.addEventListener(type, event => {
        if (!gesture) return;
        slider.value = String(gesture.value);
        event.stopImmediatePropagation();
      }, true);
    }
    slider.addEventListener('keydown', cancel);
    window.addEventListener('blur', cancel);
    document.addEventListener('visibilitychange', () => { if (document.hidden) cancel(); });

    return { cancel, get active() { return !!gesture; } };
  }

  window.ReplayScrub = { bind };
})();
