// Wires the modules together. See CONTRACTS.md for each module's interface.
import * as THREE from 'three';
import { HDRLoader } from 'three-addons';
import { FIELD, BALL, toLocal } from './config.js';
import { createPhysics } from './physics.js';
import { createRules } from './rules.js';
import { createMaterials } from './scene/materials.js';
import { createTable } from './scene/table.js';
import { createBall } from './scene/ball.js';
import { paintPlayfield, applyArt } from './scene/art.js';
import { createPlay } from './render/play.js';
import { createPhoto } from './render/photo.js';
import { createUI } from './ui.js';
import { createAudio } from './audio.js';
import { createInput } from './input.js';

const HDRI = 'assets/hdr/circus_arena_1k.hdr';
const query = new URLSearchParams(location.search);
const canvas = document.getElementById('view');

let photoMode = false, photoBusy = false, paused = false;
let notice = null;
let play, photo, table, mats, world, scene, camera, renderer, input;
const balls = [];
const audio = createAudio();

const ui = createUI({
  onStart: startGame,
  onPhoto: togglePhoto,
  onQuality: q => { play?.setQuality(q); fitTextures(q); return play?.settings; },
  onCamera: nextCamera,
  onSetting: applySetting,
});

const game = createRules({ high: ui.high });

function applySetting(key, value) {
  if (key === 'sound') return audio.setMuted(!value);
  if (key === 'pause') return setPaused(value);
  if (key === 'reducedMotion') { instantCamera = value; return; }
  if (key === 'focusAt') { const d = pickDistance(value); if (d && photo) photo.settings.focus = d; return; }
  if (photo && key in photo.settings) photo.settings[key] = value;
  else if (play && key in play.settings) play.settings[key] = value;
}

function startGame() {
  if (!world || photoMode) return;
  audio.resume();
  setPaused(false);
  game.start(world);
  if (notice) { game.messages.push(notice); notice = null; }   // start() empties the queue
}

// Boot loads 512 px maps; the upper tiers and photo mode swap in the full ones.
function fitTextures(tier) {
  return tier === 'high' || tier === 'ultra' || tier === 'photo' ? mats?.setTextureSize(1024) : undefined;
}

function setPaused(v) {
  paused = v && game.state.phase === 'play';
  game.state.paused = paused;
}

// Distance along the view axis to whatever the player tapped (x, y in NDC).
const ray = new THREE.Raycaster(), forward = new THREE.Vector3();
function pickDistance({ x, y }) {
  ray.setFromCamera(new THREE.Vector2(x, y), camera);
  const hit = ray.intersectObject(table.root, true).find(h => h.object.visible && h.object.name !== 'glass');
  return hit && hit.point.sub(camera.position).dot(camera.getWorldDirection(forward));
}

// ---- Camera ---------------------------------------------------------------------------------
const VIEWS = [
  { eye: [0, 0.86, 1.02], at: [0, -0.03, 0.02], fov: 40 },    // player
  { eye: [0, 1.62, 0.30], at: [0, 0, 0.0], fov: 38 },         // overhead
  { eye: [-0.30, 0.34, 0.72], at: [0.02, 0.0, 0.02], fov: 42 }, // low three-quarter
];
let view = 0, instantCamera = false;
function nextCamera() {
  if (!play || photoMode) return;
  view = (view + 1) % VIEWS.length;
  camera.fov = VIEWS[view].fov; camera.updateProjectionMatrix();
}
const eye = new THREE.Vector3(...VIEWS[0].eye), at = new THREE.Vector3(...VIEWS[0].at);
const goal = new THREE.Vector3(), corner = new THREE.Vector3();

// Pull the eye back along its view line until the whole playfield fits, so portrait phones see everything.
function fitDistance(v) {
  const dir = new THREE.Vector3(...v.eye).sub(new THREE.Vector3(...v.at));
  const probe = camera.clone();
  for (let k = 0.7; k < 4; k *= 1.03) {
    probe.position.set(...v.at).addScaledVector(dir, k);
    probe.lookAt(...v.at); probe.updateMatrixWorld();
    let ok = true;
    for (const x of [-0.262, 0.262]) for (const y of [0.0, FIELD.L]) {
      corner.set(...toLocal(x, y)).applyMatrix4(table.playfield.matrixWorld).project(probe);
      if (Math.abs(corner.x) > 0.97 || corner.y < -0.95 || corner.y > 0.86) ok = false;
    }
    if (ok) return k;
  }
  return 1;
}
const fits = [];
function layoutCamera() {
  camera.aspect = innerWidth / innerHeight;
  VIEWS.forEach((v, i) => { camera.fov = v.fov; camera.updateProjectionMatrix(); fits[i] = i === 2 ? 1 : fitDistance(v); });
  camera.fov = VIEWS[view].fov; camera.updateProjectionMatrix();
}
function moveCamera(dt, snap) {
  const v = VIEWS[view], a = snap || instantCamera ? 1 : 1 - Math.exp(-dt * 4);
  goal.set(...v.eye).sub(corner.set(...v.at)).multiplyScalar(fits[view]).add(corner);
  eye.lerp(goal, a); at.lerp(corner, a);
  camera.position.copy(eye); camera.lookAt(at);
}

function resize() {
  layoutCamera(); moveCamera(0, true);
  const dpr = Math.min(devicePixelRatio || 1, 2);
  play.setSize(innerWidth, innerHeight, dpr);
  photo.setSize(innerWidth, innerHeight, dpr);
}

// ---- Photo mode -----------------------------------------------------------------------------
async function togglePhoto() {
  if (!photo || photoBusy) return;
  photoBusy = true;
  try {
    if (photoMode) { photo.exit(); photoMode = false; input.setMode('play'); ui.setPhoto(null); resize(); }
    else {
      syncScene();
      photoMode = true; input.setMode('photo'); ui.setPhoto({ samples: 0, preparing: true });
      await fitTextures('photo');
      await photo.enter({ scene, camera, table });
    }
  } catch (e) {
    console.error(e);
    photo.exit(); photoMode = false; input.setMode('play');
    ui.setPhoto({ error: 'This device could not start the path tracer.' });
  } finally { photoBusy = false; }
}

// ---- Frame ----------------------------------------------------------------------------------
function syncScene() {
  table.sync(world); table.setLamps(game.lamps);
  while (balls.length < world.balls.length) { const m = createBall(mats); balls.push(m); table.playfield.add(m); }
  balls.forEach((m, i) => {
    const b = world.balls[i];
    m.visible = !!b && b.state !== 'dead';
    if (!m.visible) return;
    m.position.set(...toLocal(b.x, b.y, b.h)); m.quaternion.fromArray(b.q);
  });
}

let last = 0, fpsT = 0, fpsN = 0;
const info = { balls, flash: 0, paused: false };
function frame(now) {
  requestAnimationFrame(frame);
  const dt = Math.min((now - last) / 1000, 0.05); last = now;
  if (photoMode) { if (!photoBusy) ui.setPhoto(photo.sample()); return; }
  tick(dt);
  play.render(dt, info);
  fpsN++; fpsT += dt;
  if (fpsT > 0.5) { ui.setFps(Math.round(fpsN / fpsT)); fpsN = fpsT = 0; }
}
function tick(dt) {
  let events = [];
  if (!paused) {
    world.step(dt);
    events = world.drainEvents();
    game.handle(events, world, dt);
  }
  info.flash *= Math.exp(-dt * 9);
  for (const e of events) {
    audio.play(e);
    if (e.type === 'bumper' || e.type === 'sling') info.flash = Math.min(1, info.flash + 0.5);
  }
  info.paused = paused;
  audio.update({ ...game.state, balls: world.balls, paused });
  syncScene();
  moveCamera(dt);
  const ballWaiting = world.balls.some(b => b.state === 'lane' && Math.hypot(b.vx, b.vy) < 0.05);
  input?.setBallWaiting(ballWaiting);
  ui.update({ ...game.state, ballWaiting }, game.messages);
}

// ---- Boot -----------------------------------------------------------------------------------
async function boot() {
  renderer = new THREE.WebGLRenderer({ canvas, antialias: false, alpha: false, stencil: false, powerPreference: 'high-performance' });
  scene = new THREE.Scene();
  camera = new THREE.PerspectiveCamera(40, innerWidth / innerHeight, 0.05, 30);

  ui.setLoading(0.05, 'Loading captured light');
  const texLoader = new THREE.TextureLoader();
  const loadBake = async () => {
    try {
      const meta = await (await fetch('assets/bake/bake.json')).json();
      const load = files => Promise.all(files.map(f => texLoader.loadAsync('assets/bake/' + f)));
      const [rgb, m] = await load(['playfield_gi.png', 'playfield_gi_m.png']);
      let bulbs;   // the GI bulbs' share alone, so lamps.gi can dim it
      if (meta.bulbs) { const [r, k] = await load([meta.bulbs.rgb, meta.bulbs.m]); bulbs = { rgb: r, m: k, range: meta.bulbs.range }; }
      return { rgb, m, range: meta.range, bulbs };
    } catch (e) { console.warn('No baked light, using image based light only', e); return null; }
  };
  const [envMap, lightmap] = await Promise.all([new HDRLoader().loadAsync(HDRI), loadBake()]);
  envMap.mapping = THREE.EquirectangularReflectionMapping;

  ui.setLoading(0.3, 'Preparing materials');
  mats = await createMaterials({ size: 512, maxAnisotropy: renderer.capabilities.getMaxAnisotropy(), onProgress: p => ui.setLoading(0.3 + p * 0.3, 'Preparing materials') });
  const art = document.createElement('canvas');
  const big = renderer.capabilities.maxTextureSize >= 4096 && innerWidth > 700;
  art.width = big ? 2048 : 1024; art.height = Math.round(art.width * FIELD.L / FIELD.W);
  paintPlayfield(art);
  mats.setPlayfieldArt(art);
  if (lightmap) mats.setLightmap(lightmap.rgb, lightmap.m, lightmap.range, lightmap.bulbs);

  ui.setLoading(0.65, 'Building the table');
  await new Promise(r => setTimeout(r));
  table = createTable(mats);
  applyArt(table, { anisotropy: renderer.capabilities.getMaxAnisotropy(), scale: big ? 1 : 0.5 });
  scene.add(table.root);
  scene.updateMatrixWorld(true);
  world = createPhysics({ seed: query.has('seed') ? +query.get('seed') : (Math.random() * 2 ** 31) | 0 });
  syncScene();

  ui.setLoading(0.8, 'Warming up the renderer');
  play = createPlay({ renderer, scene, camera, table, envMap, lightmap, mats });
  photo = createPhoto({ renderer, mats });
  // Everyone starts on the lightest tier; a tier saved in the settings panel is replayed later and wins.
  const start = query.get('q') || 'low';
  play.setQuality(start); ui.setSettings({ quality: start }); fitTextures(start);
  resize();
  addEventListener('resize', () => !photoMode && resize());

  input = createInput(canvas, {
    flipper: (side, on) => { if (!photoMode && !paused) { world.setFlipper(side, on && game.state.phase === 'play' && !game.state.tilt); } },
    plunger: pull => { if (!paused && !photoMode) world.setPlunger(pull); },
    launch: () => { if (!paused && !photoMode) world.releasePlunger(); },
    nudge: (dx, dy) => { if (!paused && !photoMode) world.nudge(dx, dy); },
    start: () => { if (game.state.phase !== 'play') startGame(); else if (paused) setPaused(false); },
    photo: togglePhoto,
    pause: () => (photoMode ? togglePhoto() : setPaused(!paused)),
    camera: nextCamera,
  });
  document.addEventListener('visibilitychange', () => document.hidden && setPaused(true));

  window.__game = { world, game, get play() { return play; }, get photo() { return photo; }, tick, scene, camera, togglePhoto, startGame, setPaused, renderer, setView: i => { view = i; layoutCamera(); moveCamera(0, true); } };
  // Balls are normally added when served; one is made now so its shader is compiled behind the loading screen.
  if (!balls.length) { const m = createBall(mats); m.visible = false; balls.push(m); table.playfield.add(m); }
  await play.warmup(info);
  // Time a few real frames and settle on the tier this device can hold.
  const cal = !query.has('q') && play.calibrate ? await play.calibrate(info) : null;
  if (cal) {
    fitTextures(cal.tier);
    ui.setSettings({ quality: cal.tier === 'potato' ? 'low' : cal.tier });
    if (cal.software) notice = { text: 'Your browser is not using the graphics card. Turn on graphics acceleration in its settings.' };
  }
  ui.setLoading(1, 'Ready');
  if (query.has('manual')) { tick(1 / 60); play.render(1 / 60, info); window.__render = dt => play.render(dt, info); }
  else { last = performance.now(); requestAnimationFrame(frame); }
  window.__ready = true;
}
boot().catch(e => { console.error(e); ui.setLoading(0, 'Could not start: ' + e.message); });
