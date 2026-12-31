// Overlay: loading, start, HUD, pause, game over, settings, photo bar.
//
// createUI({onStart, onPhoto, onQuality, onSetting, onCamera?}) -> {update, setPhoto, setLoading, setFps, setSettings, settings}
//   onSetting(key, value) keys: ao shadows caustics volumetrics reflections dof motionBlur bloom grain ca vignette grading
//     sound reducedMotion (booleans), pause (boolean), fStop (number), fog (boolean), focusAt ({x, y} in NDC, photo mode click).
//   Saved choices are replayed through onQuality / onSetting when setLoading(1) arrives, i.e. once the renderers exist.
//   update(state, messages): game.state plus `paused`. If state.balls is the live ball array the plunger hint appears by itself;
//     otherwise pass state.ballWaiting.
//   setPhoto({samples, target?, preparing?, error?} | null).  setSettings(obj): show values a quality tier has changed.

const TOGGLES = [
  ['Light', [['shadows', 'Soft shadows'], ['ao', 'Ambient occlusion'], ['caustics', 'Caustics'], ['volumetrics', 'Volumetric light'], ['reflections', 'Reflections']]],
  ['Lens', [['dof', 'Depth of field'], ['motionBlur', 'Motion blur'], ['bloom', 'Bloom'], ['ca', 'Chromatic aberration'], ['vignette', 'Vignette'], ['grain', 'Film grain'], ['grading', 'Color grading']]],
  ['Sound and motion', [['sound', 'Sound'], ['reducedMotion', 'Reduce motion']]],
];
const TIERS = [['low', 'Low'], ['medium', 'Medium'], ['high', 'High'], ['ultra', 'Ultra']];
const QUALITY_NOTE = 'Until you choose a tier, the picture adjusts itself to this device.';
const STOPS = [1.4, 2, 2.8, 4, 5.6, 8, 11, 16];
const ICONS = {
  camera: 'M3 12c3-5 6-7 9-7s6 2 9 7c-3 5-6 7-9 7s-6-2-9-7Zm9-3a3 3 0 1 0 0 6 3 3 0 0 0 0-6Z',
  photo: 'M4 8h3l2-3h6l2 3h3v11H4ZM12 10a3.4 3.4 0 1 0 0 6.8 3.4 3.4 0 0 0 0-6.8Z',
  pause: 'M7 5h3v14H7ZM14 5h3v14h-3Z',
  close: 'M6 6l12 12M18 6L6 18',
};
const KEYS = [['Flippers', 'Left and right Shift, or Z and /'], ['Launch', 'Hold Space, then let go'], ['Nudge', 'A, X and D'], ['View, photo, pause', 'C, P and Esc']];
const TOUCH = [['Flippers', 'Tap the left or right half'], ['Launch', 'Drag down at the lower right'], ['Nudge', 'Swipe up']];

const store = {
  get(k, d) { try { return JSON.parse(localStorage.getItem('undertow.' + k)) ?? d; } catch { return d; } },
  set(k, v) { try { localStorage.setItem('undertow.' + k, JSON.stringify(v)); } catch { /* private or sandboxed: keep it for this visit only */ } },
};
const fmt = n => Math.round(n || 0).toString().replace(/\B(?=(\d{3})+$)/g, ',');

function h(tag, cls, ...kids) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  e.append(...kids.filter(k => k != null));
  return e;
}
function svg(d, box = '0 0 24 24') {
  const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg'), p = document.createElementNS(s.namespaceURI, 'path');
  s.setAttribute('viewBox', box); s.setAttribute('aria-hidden', 'true'); p.setAttribute('d', d); s.append(p);
  return s;
}
function btn(label, fn, cls = '') {
  const b = h('button', 'btn ' + cls, label); b.type = 'button'; b.addEventListener('click', fn); return b;
}
function icon(name, label, fn) {
  const b = h('button', 'icon', svg(ICONS[name])); b.type = 'button'; b.title = label; b.setAttribute('aria-label', label);
  b.addEventListener('click', fn); return b;
}
const keys = (rows, cls) => h('dl', 'keys ' + cls, ...rows.flatMap(([a, b]) => [h('dt', '', a), h('dd', '', b)]));
const text = (e, s) => { if (e.textContent !== s) e.textContent = s; };

// Figures sit in fixed cells, so a rolling count never jitters whatever font loads.
function setFigures(el, s) {
  if (el.dataset.v === s) return;
  el.dataset.v = s;
  while (el.children.length > s.length) el.lastChild.remove();
  while (el.children.length < s.length) el.append(h('span'));
  [...s].forEach((c, i) => { const n = el.children[i], cls = c === ',' ? 'c' : 'd'; if (n.className !== cls) n.className = cls; text(n, c); });
  el.classList.toggle('long', s.length > 9);
}

export function createUI(on = {}) {
  const root = document.getElementById('ui') || document.body.appendChild(Object.assign(h('div'), { id: 'ui' }));
  const canvas = document.getElementById('view');
  const setting = (k, v) => on.onSetting?.(k, v);
  const focusTable = () => canvas?.focus({ preventScroll: true });
  if (matchMedia('(pointer: coarse)').matches) document.body.classList.add('touch');
  addEventListener('pointerdown', e => document.body.classList.toggle('touch', e.pointerType === 'touch'), true);

  // ---- State -------------------------------------------------------------------------------
  const chosen = store.get('settings', {}) || {};            // only what the player picked explicitly
  let tier = TIERS.some(t => t[0] === store.get('quality', null)) ? store.get('quality', null) : null;
  const settings = { reducedMotion: matchMedia('(prefers-reduced-motion: reduce)').matches };
  for (const [, rows] of TOGGLES) for (const [k] of rows) settings[k] = typeof chosen[k] === 'boolean' ? chosen[k] : settings[k] ?? true;
  let high = +store.get('high', 0) || 0, highBefore = high;
  let ready = false, screen = '', photoOn = false, barHidden = false, last = {}, shown = 0, clock = performance.now();
  const motion = () => document.documentElement.classList.toggle('reduced', settings.reducedMotion);
  motion();

  // ---- Loading -----------------------------------------------------------------------------
  let loading = document.getElementById('loading');
  if (!loading) {
    const reload = btn('Reload', () => location.reload(), 'main'); reload.hidden = true;
    const what = h('p', 'what'); what.setAttribute('role', 'status');
    loading = h('section', 'loading', h('div', 'line', h('i')), h('div', 'weight', h('p', 'pct', '0%'), what, reload));
    loading.id = 'loading'; root.append(loading);
  }

  // ---- HUD ---------------------------------------------------------------------------------
  const score = h('p', 'score'), ballN = h('span'), mult = h('span', 'mult'), bonus = h('span', 'bonus'), best = h('span', 'best');
  const statusText = h('span'), saveLine = h('i'), status = h('div', 'status', statusText, saveLine);
  const msg = h('p', 'msg'); msg.setAttribute('role', 'status');
  const plungeText = h('span'), plunge = h('div', 'plunge', plungeText, svg('M9 2v40M3 35l6 7 6-7', '0 0 18 46'));
  const tools = h('div', 'tools',
    on.onCamera ? icon('camera', 'Change camera (C)', () => { on.onCamera(); focusTable(); }) : null,
    icon('photo', 'Take a photo (P)', () => { on.onPhoto?.(); focusTable(); }),
    icon('pause', 'Pause (Esc)', () => { setting('pause', true); focusTable(); }));
  const hud = h('div', 'hud', h('div', 'read', score, h('div', 'facts', ballN, mult, bonus, best), status), msg, plunge, tools);

  // ---- Menus -------------------------------------------------------------------------------
  const play = () => { on.onStart?.(); focusTable(); };
  const photoBtn = () => btn('Photo mode', () => { on.onPhoto?.(); focusTable(); });
  const settingsBtn = () => btn('Settings', () => { sheet.showModal(); });
  const controls = () => [keys(KEYS, 'kb'), keys(TOUCH, 'tp')];

  const below = h('span', 'below', 'Undertow'); below.setAttribute('aria-hidden', 'true');
  const startBest = h('p', 'record'), playBtn = btn('Play', play, 'main');
  const start = h('section', 'menu start', h('h1', 'name', h('span', 'above', 'Undertow'), below),
    h('div', 'col', h('p', 'lead', 'A salvage dive on a steel ball. Drop the four targets, ride the clear ramp and bring up the wreck before the tide takes it.'),
      startBest, h('div', 'acts', playBtn, photoBtn(), settingsBtn()), ...controls()));

  const resumeBtn = btn('Resume', () => { setting('pause', false); focusTable(); }, 'main');
  const pause = h('section', 'menu', h('div', 'col', h('h2', '', 'Paused'),
    h('div', 'acts', resumeBtn, btn('Start over', play), photoBtn(), settingsBtn()), ...controls()));

  const final = h('p', 'final'), record = h('p', 'record'), againBtn = btn('Play again', play, 'main');
  const over = h('section', 'menu', h('div', 'col', h('h2', '', 'Game over'), final, record, h('div', 'acts', againBtn, photoBtn(), settingsBtn())));
  const screens = { start, pause, over };
  start.setAttribute('aria-label', 'Start'); pause.setAttribute('aria-label', 'Paused'); over.setAttribute('aria-label', 'Game over');

  // ---- Settings ----------------------------------------------------------------------------
  const boxes = {}, radios = {}, fpsNote = h('p', 'note', QUALITY_NOTE);
  const tiers = h('fieldset', 'tiers', ...TIERS.map(([k, label]) => {
    const r = radios[k] = h('input'); r.type = 'radio'; r.name = 'tier'; r.value = k; r.checked = tier === k;
    r.addEventListener('change', () => { tier = k; store.set('quality', k); sync(on.onQuality?.(k)); replay(); });
    return h('label', '', r, label);
  }));
  tiers.setAttribute('aria-label', 'Picture quality');
  const rows = TOGGLES.flatMap(([title, list]) => [h('h3', '', title), ...list.map(([k, label]) => {
    const c = boxes[k] = h('input', 'sw'); c.type = 'checkbox'; c.setAttribute('role', 'switch'); c.checked = settings[k];
    c.addEventListener('change', () => {
      settings[k] = chosen[k] = c.checked; store.set('settings', chosen);
      if (k === 'reducedMotion') motion();
      setting(k, c.checked);
    });
    return h('label', 'row', h('span', '', label), c);
  })]);
  const sheetTitle = h('h2', '', 'Settings'); sheetTitle.id = 'settings-title';
  const sheet = h('dialog', 'sheet', h('header', '', sheetTitle, icon('close', 'Close settings', () => sheet.close())),
    h('div', 'body', h('h3', '', 'Picture quality'), tiers, fpsNote, ...rows));
  sheet.setAttribute('aria-labelledby', 'settings-title');
  sheet.addEventListener('click', e => { if (e.target === sheet) sheet.close(); });

  function sync(o) {
    if (!o || typeof o !== 'object') return;
    if (radios[o.quality]) radios[o.quality].checked = true;
    for (const k in boxes) if (typeof o[k] === 'boolean') { settings[k] = o[k]; boxes[k].checked = o[k]; }
  }
  // A tier resets the effects; the player's own choices go back on top.
  function replay() {
    for (const k in boxes) if (typeof chosen[k] === 'boolean') { settings[k] = boxes[k].checked = chosen[k]; setting(k, chosen[k]); }
  }

  // ---- Photo mode --------------------------------------------------------------------------
  const devText = h('p', '', 'Preparing the picture'), devBar = h('i'), ap = h('input'), apOut = h('output'), fog = h('input', 'sw');
  ap.type = 'range'; ap.min = 0; ap.max = STOPS.length - 1; ap.step = 1; ap.value = STOPS.indexOf(4); ap.id = 'aperture';
  fog.type = 'checkbox'; fog.setAttribute('role', 'switch'); fog.checked = true;
  const showStop = () => { const s = 'f/' + STOPS[ap.value]; text(apOut, s); ap.setAttribute('aria-valuetext', s); };
  showStop();
  ap.addEventListener('input', () => { showStop(); setting('fStop', STOPS[ap.value]); });
  fog.addEventListener('change', () => setting('fog', fog.checked));
  const apLabel = h('label', '', 'Aperture'); apLabel.htmlFor = 'aperture';
  const focusHint = h('p', 'hint', 'Select any part of the table to focus on it.');
  const bar = h('section', 'photo',
    h('div', 'dev', devText, h('div', 'bar', devBar), focusHint),
    h('div', 'ap', apLabel, apOut, ap), h('label', 'row', h('span', '', 'Fog'), fog),
    h('div', 'acts', btn('Hide controls', () => hideBar(true)), btn('Exit photo', () => { on.onPhoto?.(); focusTable(); }, 'main')));
  bar.setAttribute('aria-label', 'Photo mode');
  const toast = h('p', 'toast'); toast.setAttribute('role', 'status');
  let toastT = 0;
  function say(s, ms = 1800) { text(toast, s); toast.classList.add('on'); clearTimeout(toastT); toastT = setTimeout(() => toast.classList.remove('on'), ms); }
  function hideBar(v) {
    barHidden = v; bar.hidden = v;
    if (v) { say(document.body.classList.contains('touch') ? 'Tap to bring the controls back' : 'Click or press any key to bring the controls back'); focusTable(); }
  }
  for (const type of ['pointerdown', 'keydown']) addEventListener(type, e => {
    if (!photoOn || !barHidden) return;
    e.stopImmediatePropagation(); e.preventDefault(); toast.classList.remove('on'); hideBar(false); swallow = true; setTimeout(() => { swallow = false; }, 400);
  }, true);
  let swallow = false, downAt = null;
  canvas?.addEventListener('pointerdown', e => { downAt = [e.clientX, e.clientY]; });
  canvas?.addEventListener('pointerup', e => {
    if (!photoOn || barHidden || swallow || !downAt || Math.hypot(e.clientX - downAt[0], e.clientY - downAt[1]) > 8) return;
    const r = canvas.getBoundingClientRect();
    setting('focusAt', { x: (e.clientX - r.left) / r.width * 2 - 1, y: 1 - (e.clientY - r.top) / r.height * 2 });
  });

  root.append(hud, start, pause, over, bar, toast, sheet);
  for (const e of [hud, start, pause, over, bar]) e.hidden = true;
  if (loading.parentNode === root) root.append(loading);

  // ---- Screens -----------------------------------------------------------------------------
  let focusT = 0;
  function show(name) {
    if (name === screen) return;
    screen = name;
    for (const k in screens) { screens[k].hidden = k !== name; screens[k].classList.toggle('enter', k === name); }
    hud.hidden = name !== 'play';
    clearTimeout(focusT);
    const main = { start: playBtn, pause: resumeBtn, over: againBtn }[name];
    // Game over waits a moment, so a player still hammering Space does not restart by accident.
    if (main) focusT = setTimeout(() => { if (screen === name && !sheet.open) main.focus({ preventScroll: true }); }, name === 'over' ? 900 : 60);
    else if (name === 'play') focusTable();
  }

  // ---- Messages ----------------------------------------------------------------------------
  const queue = []; let msgEnd = 0, msgOn = false;
  function runMessages(messages, now) {
    if (messages) while (messages.length) {
      const m = messages.shift(), t = typeof m === 'string' ? { text: m } : m;
      if (t?.text) queue.push(t);
    }
    // Under pressure keep what matters: drop the oldest small lines.
    while (queue.length > 3) { const i = queue.findIndex(m => !m.big); queue.splice(Math.max(i, 0), 1); }
    if (msgOn && now > msgEnd) { msgOn = false; msg.classList.add('out'); }
    if (queue.length && (!msgOn || (queue[0].big && now > msgEnd - 900))) {
      const m = queue.shift(); msgOn = true;
      msgEnd = now + (m.big ? 2300 : 1700) * (queue.length ? 0.6 : 1);
      msg.className = 'msg' + (m.big ? ' big' : '') + (String(m.text).length > 16 ? ' long' : ''); text(msg, String(m.text));
      void msg.offsetWidth; msg.classList.add('in');
    }
  }

  function saveHigh(v) { if (v > high) { high = v; store.set('high', high); } }

  let saveMax = 0;
  function update(state = {}, messages) {
    const now = performance.now(), dt = Math.min((now - clock) / 1000, 0.1); clock = now;
    if (!ready || photoOn) return;
    if (state.phase !== last.phase) {
      if (state.phase === 'play') { highBefore = high; shown = 0; queue.length = 0; msgOn = false; msg.className = 'msg out'; }
      if (state.phase === 'over') {
        saveHigh(Math.max(state.score || 0, state.high || 0));
        setFigures(final, fmt(state.score));
        text(record, state.score > highBefore ? 'A new high score' : `High score ${fmt(high)}`);
      }
    } else if (state.phase === 'play' && state.score < last.score) { shown = 0; saveHigh(last.score); highBefore = high; }
    saveMax = state.phase === 'play' && state.ballSave > 0 ? Math.max(saveMax, +state.ballSave) : 0;
    last = { phase: state.phase, score: state.score || 0 };

    show(state.phase === 'over' ? 'over' : state.phase === 'play' ? (state.paused ? 'pause' : 'play') : 'start');
    if (screen === 'start') { startBest.hidden = !high; if (high) text(startBest, `High score ${fmt(high)}`); }
    if (screen !== 'play') return;

    const target = state.score || 0;
    shown = settings.reducedMotion || Math.abs(target - shown) < 1 ? target : shown + (target - shown) * (1 - Math.exp(-dt * 11));
    if (target - shown < 5) shown = target;
    setFigures(score, fmt(shown));
    const total = Array.isArray(state.balls) || !state.balls ? 3 : state.balls;
    text(ballN, `Ball ${Math.min(state.ball || 1, total)} of ${total}`);
    mult.hidden = !(state.mult > 1); text(mult, `${state.mult}x`);
    bonus.hidden = !(state.bonus > 0); text(bonus, `Bonus ${fmt(state.bonus)}`);
    best.hidden = !high; text(best, `High ${fmt(Math.max(high, target))}`);

    const save = +state.ballSave || 0, tilt = state.tilt === true || state.tilt?.tilted === true;
    text(statusText, tilt ? 'Tilt. Flippers are dead' : state.multiball ? 'Multiball' : save > 0 ? 'Ball save on' : '');
    status.classList.toggle('hot', tilt || !!state.multiball);
    saveLine.hidden = !(save > 0) || state.ballSave === true || tilt;
    if (!saveLine.hidden) saveLine.style.transform = `scaleX(${Math.min(1, save / saveMax).toFixed(3)})`;

    const waiting = state.ballWaiting ?? (Array.isArray(state.balls) && state.balls.some(b => b.state === 'lane' && Math.hypot(b.vx, b.vy) < 0.05 && b.y < 0.2));
    plunge.hidden = !waiting;
    if (waiting) text(plungeText, document.body.classList.contains('touch') ? 'Drag down here, then let go' : 'Hold Space, then let go');
    runMessages(messages, now);
  }

  return {
    update, settings,
    get quality() { return tier; },
    get high() { return high; },
    setSettings: sync,
    openSettings: () => { if (!sheet.open) sheet.showModal(); },
    setPhoto(info) {
      if (info?.error) { photoOn = false; bar.hidden = true; barHidden = false; screen = ''; say(info.error, 5000); return; }
      if (!info) { if (photoOn) { photoOn = false; barHidden = false; bar.hidden = true; screen = ''; clock = performance.now(); } return; }
      if (!photoOn) {
        photoOn = true; barHidden = false; bar.hidden = false; screen = 'photo'; hud.hidden = true; clearTimeout(focusT);
        for (const k in screens) screens[k].hidden = true;
        focusTable();
      }
      const n = Math.floor(info.samples || 0), target = info.target || 400;
      text(devText, info.preparing ? 'Preparing the picture' : n >= target ? `Finished, ${fmt(n)} samples` : `Tracing light, ${fmt(n)} samples`);
      devBar.style.transform = `scaleX(${Math.min(1, n / target)})`;
    },
    setLoading(p, label = '') {
      if (window.__noWebGL2) return;                        // index.html already explains why
      if (p <= 0 && /^could not/i.test(label)) { loading.hidden = false; loading.classList.remove('done'); window.__uiFail?.(label, true); return; }
      p = Math.max(0, Math.min(1, p));
      loading.style.setProperty('--p', p);
      text(loading.querySelector('.pct'), `${Math.round(p * 100)}%`);
      text(loading.querySelector('.what'), label);
      if (p < 1 || ready) return;
      ready = true; clock = performance.now();
      if (tier && !new URLSearchParams(location.search).has('q')) sync(on.onQuality?.(tier));
      replay();
      if (settings.reducedMotion) setting('reducedMotion', true);
      loading.classList.add('done'); setTimeout(() => { loading.hidden = true; }, 650);
      if (!screen) show('start');
      startBest.hidden = !high; text(startBest, `High score ${fmt(high)}`);
    },
    setFps(n) { if (sheet.open) text(fpsNote, `Running at ${n} frames per second. ${tier ? '' : QUALITY_NOTE}`); },
  };
}
