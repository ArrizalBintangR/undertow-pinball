// Keyboard, mouse and touch.
//
// createInput(el, {flipper(side, on), plunger(pull), launch(), nudge(dx, dy), start(), photo(), pause(), camera()})
//   -> {setBallWaiting(b), setMode('play'|'photo'), releaseAll(), dispose()}
// setBallWaiting(true) turns the lower right corner into a plunger you drag. nudge gets a direction in -1..1.
// setMode('photo') leaves pointers and game keys to the photo mode; P and Esc still work.

const FLIP = { ShiftLeft: 'left', KeyZ: 'left', ArrowLeft: 'left', ShiftRight: 'right', Slash: 'right', ArrowRight: 'right' };
const PLUNGE = new Set(['Space', 'ArrowDown']);
const NUDGE = { ArrowUp: [0, 1], KeyX: [0, 1], KeyA: [-1, 0.3], KeyD: [1, 0.3] };   // A shoves the table left, D right
const PULL_TIME = 1100;       // ms from rest to a full pull
const NUDGE_GAP = 180;        // ms between nudges

export function createInput(el, on) {
  const off = new AbortController(), opt = { signal: off.signal };
  const held = { left: new Set(), right: new Set() };
  const pointers = new Map();
  let mode = 'play', waiting = false, plunge = null, pull = 0, raf = 0, lastNudge = 0;

  const call = (name, ...a) => on[name]?.(...a);
  function flip(side, src, down) {
    const s = held[side], was = s.size > 0;
    down ? s.add(src) : s.delete(src);
    if (was !== s.size > 0) call('flipper', side, s.size > 0);
  }
  function nudge(dx, dy) {
    const t = performance.now();
    if (t - lastNudge < NUDGE_GAP) return;
    lastNudge = t; call('nudge', dx, dy);
  }

  // Plunger: one owner at a time, a key (ramps with time) or a pointer (follows the drag).
  function setPull(v) { v = Math.max(0, Math.min(1, v)); if (v !== pull) { pull = v; call('plunger', v); } }
  function holdPlunger(src) {
    if (plunge) return;
    plunge = src; const t0 = performance.now();
    if (typeof src !== 'string') return;
    const ramp = now => {
      if (plunge !== src) return;
      const k = Math.min(1, Math.max(0, now - t0) / PULL_TIME);
      setPull(k * (1.6 - 0.6 * k));                       // springs stiffen: quick at first, slow at the end
      if (k < 1) raf = requestAnimationFrame(ramp);
    };
    raf = requestAnimationFrame(ramp);
  }
  function dropPlunger(src, fire) {
    if (plunge !== src) return;
    plunge = null; cancelAnimationFrame(raf);
    if (fire && pull > 0.04) { pull = 0; call('launch'); } else setPull(0);
  }

  function releaseAll() {
    for (const side of ['left', 'right']) if (held[side].size) { held[side].clear(); call('flipper', side, false); }
    if (plunge != null) dropPlunger(plunge, false);
    pointers.clear();
  }

  // ---- Keyboard ----------------------------------------------------------------------------
  const inControl = t => t instanceof Element && t.closest('button, input, select, textarea, a[href], [contenteditable], dialog');
  // Holding both Shift keys can swallow one keyup (Windows). Any later event that says Shift is up settles it.
  const settleShift = e => { if (e.shiftKey === false) { flip('left', 'ShiftLeft', false); flip('right', 'ShiftRight', false); } };

  addEventListener('keydown', e => {
    if (e.defaultPrevented || document.querySelector('dialog[open]')) return;
    if (!e.code.startsWith('Shift')) settleShift(e);
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.code === 'Escape' || e.code === 'KeyP') {
      if (e.repeat) return;
      e.preventDefault(); releaseAll(); call(e.code === 'KeyP' ? 'photo' : 'pause'); return;
    }
    if (inControl(e.target)) return;
    if (e.code === 'Enter' || e.code === 'NumpadEnter') { if (!e.repeat && mode === 'play') { e.preventDefault(); call('start'); } return; }
    if (mode !== 'play') return;
    const side = FLIP[e.code], n = NUDGE[e.code], p = PLUNGE.has(e.code);
    if (!side && !n && !p && e.code !== 'KeyC') return;
    e.preventDefault();                                    // stops page scroll and the "/" quick find
    if (e.repeat) return;
    if (side) flip(side, e.code, true);
    else if (p) holdPlunger(e.code);
    else if (n) nudge(...n);
    else call('camera');
  }, opt);
  // Releases always count, wherever focus has gone in the meantime.
  addEventListener('keyup', e => {
    if (FLIP[e.code]) flip(FLIP[e.code], e.code, false);
    if (PLUNGE.has(e.code)) dropPlunger(e.code, true);
    settleShift(e);
  }, opt);

  // ---- Pointers ----------------------------------------------------------------------------
  el.style.touchAction = 'none';
  el.addEventListener('pointerdown', e => {
    window.focus(); el.focus({ preventScroll: true });      // inside an iframe the keyboard only follows after this
    if (mode !== 'play') return;
    const mouse = e.pointerType === 'mouse';
    if (mouse && e.button !== 0 && e.button !== 2) return;
    e.preventDefault(); settleShift(e);
    const r = el.getBoundingClientRect(), x = (e.clientX - r.left) / r.width, y = (e.clientY - r.top) / r.height;
    const id = mouse ? 'm' + e.button : e.pointerId;
    if (waiting && plunge == null && e.button === 0 && x > 0.62 && y > 0.55) {
      pointers.set(id, { plunge: true, y0: e.clientY, reach: Math.max(60, Math.min(170, (r.bottom - e.clientY) * 0.8)) });
      holdPlunger(id); capture(e); return;
    }
    const side = mouse ? (e.button === 0 ? 'left' : 'right') : x < 0.5 ? 'left' : 'right';
    pointers.set(id, { side, x0: e.clientX, y0: e.clientY, t0: e.timeStamp, touch: !mouse });
    flip(side, id, true); capture(e);
  }, opt);
  function capture(e) { try { el.setPointerCapture(e.pointerId); } catch { /* pointer already gone */ } }

  addEventListener('pointermove', e => {
    if (e.pointerType === 'mouse') {
      // A second mouse button arrives as a move, not as pointerdown, while the first is held.
      if (mode === 'play' && pointers.size) for (const [bit, b, side] of [[1, 0, 'left'], [2, 2, 'right']]) {
        const id = 'm' + b, down = !!(e.buttons & bit);
        if (down && !pointers.has(id)) { pointers.set(id, { side }); flip(side, id, true); }
        else if (!down && pointers.has(id)) lift(id, true);
      }
    }
    const p = pointers.get(e.pointerType === 'mouse' ? 'm0' : e.pointerId);
    if (!p) return;
    if (p.plunge) { setPull((e.clientY - p.y0 - 8) / p.reach); return; }
    if (p.touch && !p.swiped && e.timeStamp - p.t0 < 320 && p.y0 - e.clientY > 56) {
      p.swiped = true; nudge(Math.max(-1, Math.min(1, (e.clientX - p.x0) / 90)), 1);
    }
  }, opt);
  function lift(id, fire) {
    const p = pointers.get(id); if (!p) return;
    pointers.delete(id);
    if (p.plunge) dropPlunger(id, fire); else flip(p.side, id, false);
  }
  const up = fire => e => {
    if (e.pointerType !== 'mouse') return lift(e.pointerId, fire);
    lift('m0', fire); lift('m2', fire);                    // pointerup means the last mouse button is up
  };
  addEventListener('pointerup', up(true), opt);
  addEventListener('pointercancel', up(false), opt);
  el.addEventListener('contextmenu', e => e.preventDefault(), opt);
  // iOS: stop double tap zoom and the callout on the table itself.
  for (const t of ['touchstart', 'touchmove', 'touchend']) el.addEventListener(t, e => e.cancelable && e.preventDefault(), { ...opt, passive: false });

  addEventListener('blur', releaseAll, opt);
  addEventListener('pagehide', releaseAll, opt);
  document.addEventListener('visibilitychange', () => document.hidden && releaseAll(), opt);

  return {
    setBallWaiting(b) { waiting = !!b; },
    setMode(m) { if (m !== mode) { mode = m; releaseAll(); } },
    releaseAll,
    dispose() { releaseAll(); off.abort(); },
  };
}
