// Coordinates stay in CSS pixels. Keep the map point under "from" under "to"
// as the fingers move, even when zoom is clamped by the receiving map.
(() => {
  'use strict';
  const middle = (a, b) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
  const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
  function bind(canvas, { enabled = () => true, navigate, tap, hover, beginTool, finish, wheelZoom }) {
    let first = null, second = null, gesture = null;
    canvas.style.touchAction = 'none';
    function point(e) {
      const r = canvas.getBoundingClientRect();
      return {
        x: Number.isFinite(e.clientX) ? e.clientX - r.left : r.width / 2,
        y: Number.isFinite(e.clientY) ? e.clientY - r.top : r.height / 2
      };
    }
    function release(id) {
      if (canvas.hasPointerCapture?.(id)) canvas.releasePointerCapture(id);
    }
    function cancel() {
      const a = first, b = second;
      first = second = gesture = null;
      a?.tool?.cancel();
      if (a) release(a.id);
      if (b) release(b.id);
      finish?.();
    }
    canvas.addEventListener('pointerdown', e => {
      if (!enabled() || (e.button != null && e.button !== 0)) return;
      const touch = e.pointerType === 'touch';
      if (first && (!touch || !first.touch || first.tool || second || e.pointerId === first.id)) return;
      if (!first && e.isPrimary === false) return;
      const p = point(e), finger = { id: e.pointerId, touch, p, start: p, moved: false };
      canvas.setPointerCapture(e.pointerId);
      if (!first) {
        first = finger;
        first.tool = beginTool?.(e);
      } else {
        second = finger;
        first.moved = second.moved = true;
        gesture = null;
      }
    });
    canvas.addEventListener('pointermove', e => {
      if (!first) { if (e.pointerType !== 'touch') hover?.(e); return; }
      const finger = first.id === e.pointerId ? first : second?.id === e.pointerId ? second : null;
      if (!finger) return;
      if (first.tool) { first.tool.move(e); return; }
      const p = point(e), prev = finger.p;
      if (first.scrolling || gesture) return;
      if (second) {
        const other = finger === first ? second.p : first.p;
        const span = distance(prev, other), next = distance(p, other);
        finger.p = p;
        navigate(span >= 2 && next >= 2 ? next / span : 1, middle(prev, other), middle(p, other));
      } else if (first.moved || distance(p, first.start) >= 5) {
        first.moved = true;
        first.p = p;
        navigate(1, prev, p);
      }
    });
    canvas.addEventListener('pointerup', e => {
      if (!first || (first.id !== e.pointerId && second?.id !== e.pointerId)) return;
      if (second) {
        // Rebase the remaining finger and never turn a pinch into a selection.
        if (first.id === e.pointerId) first = second;
        second = null;
        release(e.pointerId);
        return;
      }
      const done = first;
      first = null;
      release(e.pointerId);
      if (done.tool) done.tool.end(e);
      else if (!done.moved && distance(point(e), done.start) < 5) tap?.(e);
      finish?.();
    });
    for (const type of ['pointercancel', 'lostpointercapture']) {
      canvas.addEventListener(type, e => {
        if (first?.id === e.pointerId || second?.id === e.pointerId) cancel();
      });
    }
    window.addEventListener?.('blur', cancel);

    // Some macOS tablet drivers translate a finger swipe to a scroll, while
    // Chromium/Firefox deliver magnification as Ctrl+wheel. Keep mouse zoom
    // unchanged on ordinary Macs and never apply an active touch pinch twice.
    canvas.addEventListener('wheel', e => {
      if (!enabled()) return;
      e.preventDefault();
      if (gesture || second || first?.tool) return;
      const p = point(e);
      if (e.ctrlKey) {
        if (first) first.moved = true;
        navigate(Math.exp(-e.deltaY * .01), p, p);
      } else if (window.ReplayTouchScreen || e.sourceCapabilities?.firesTouchEvents) {
        if (first?.touch || (first?.moved && !first.scrolling)) return;
        if (first) first.scrolling = first.moved = true;
        const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? canvas.clientHeight : 1;
        navigate(1, p, { x: p.x - (e.deltaX || 0) * unit, y: p.y - e.deltaY * unit });
      } else if (!first && e.deltaY) {
        navigate(wheelZoom(e.deltaY), p, p);
      }
    }, { passive: false });

    // WebKit's scale is cumulative since gesturestart, not an incremental factor.
    for (const type of ['gesturestart', 'gesturechange', 'gestureend']) {
      canvas.addEventListener(type, e => {
        if (type === 'gestureend') {
          if (gesture) { e.preventDefault(); gesture = null; finish?.(); }
          return;
        }
        if (!enabled()) return;
        e.preventDefault();
        if (second || first?.tool || !Number.isFinite(e.scale) || e.scale <= 0) return;
        if (first) first.moved = true;
        const p = point(e);
        if (type === 'gesturechange' && gesture) navigate(e.scale / gesture.scale, gesture.p, p);
        gesture = { scale: e.scale, p };
      }, { passive: false });
    }
    return { cancel, get active() { return first !== null || gesture !== null; } };
  }
  window.ReplayMapGestures = { bind };
})();
