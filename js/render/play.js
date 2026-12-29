// The real-time renderer. Per frame, in order:
//   caustic cookie, lamp light map, key shadow map (cached table + moving parts) > ball cube faces > planar reflection > HDR scene > AO, haze, velocity >
//   resolve (AO + haze + motion blur) > half res colour + CoC > bloom, bokeh > lens + tone map + grade > SMAA + grain.
import * as THREE from 'three';
import { MipmapBlurPass, SMAAEffect, SMAAPreset } from 'postprocessing';
import { N8AOPostPass } from 'n8ao';
import { BALL, FIELD, GI_BULBS, INSERTS } from '../config.js';
import { ENV_LIGHT, bulbIntensity } from './keylight.js';
import { createKeyLight, createShadowCache, patchShadowChunks } from './shadow.js';
import { Fullscreen, target } from './passes.js';
import { createReflections } from './reflect.js';
import { createGradeLUT } from './grade.js';
import { ORDER, TIERS, cost, createAutoQuality, pick } from './autoquality.js';
import * as S from './shaders.js';

const V = v => ({ value: v });
const SHUTTER = 0.5 / 60;                 // seconds the film is exposed: 180 degrees at 60 fps
const GLASS = /glass/i;

export function createPlay({ renderer, scene, camera, table, envMap, lightmap, mats }) {
  // Real switches, read every frame. `auto` lets the renderer lower tier and resolution by itself.
  const settings = {
    ao: true, shadows: true, caustics: true, volumetrics: true, reflections: true, dof: true, motionBlur: true, bloom: true,
    grain: true, ca: true, vignette: true, grading: true, auto: true, exposure: 1,
  };

  // The PCSS patch needs the raw depth texture that BasicShadowMap provides.
  patchShadowChunks();
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.BasicShadowMap;

  // ---- Light ------------------------------------------------------------------------------------------------------------
  if (envMap) {
    if (envMap.mapping === THREE.UVMapping) envMap.mapping = THREE.EquirectangularReflectionMapping;
    scene.environment = envMap; scene.environmentIntensity = ENV_LIGHT.intensity; scene.environmentRotation.y = ENV_LIGHT.rotationY;
    if (!scene.background) { scene.background = envMap; scene.backgroundBlurriness = 0.32; }
    scene.backgroundIntensity = ENV_LIGHT.intensity * 0.55; scene.backgroundRotation.y = ENV_LIGHT.rotationY;
  }
  const cookieRT = target('caustics', { wrapS: THREE.ClampToEdgeWrapping });
  cookieRT.setSize(512, 512);
  const key = createKeyLight(cookieRT.texture);
  scene.add(key, key.target);
  key.updateMatrixWorld(); key.target.updateMatrixWorld();
  scene.traverse(o => { if (o.isLight && o !== key) o.castShadow = false; });   // the filter is compiled for the key light alone

  const refl = createReflections({ renderer, scene, table, keyLight: key });
  const shadows = createShadowCache({ renderer, scene, keyLight: key });
  shadows.classify(scene);
  const panes = [];                        // the cover glass: a full screen of shading for a faint glint, so light tiers skip it
  table.root.traverse(o => { if (o.isMesh && /^glass/i.test(o.name)) panes.push(o); });
  scene.traverse(o => {                    // a sheet of glass must not own the depth buffer: AO, haze and focus look through it
    if (o.isMesh && (GLASS.test(o.name) || GLASS.test(o.material?.name || '')) && o.material.transparent) o.material.depthWrite = false;
  });

  // ---- Targets ----------------------------------------------------------------------------------------------------------
  const sceneRT = target('scene', { depth: true });
  sceneRT.depthTexture = new THREE.DepthTexture(1, 1, THREE.UnsignedIntType);
  const depthTex = sceneRT.depthTexture;
  const volRT = target('haze'), velRT = target('velocity', { filter: THREE.NearestFilter }), hdrRT = target('resolved'), halfRT = target('half'), dofRT = target('bokeh');
  const ldrRT = target('graded', { type: THREE.UnsignedByteType });
  const lampRT = target('lamps'); lampRT.setSize(96, 200);
  refl.uniforms.uLampMap.value = lampRT.texture;

  // ---- Passes -----------------------------------------------------------------------------------------------------------
  const nearFar = V(new THREE.Vector2()), texel = V(new THREE.Vector2()), halfTexel = V(new THREE.Vector2()), size = V(new THREE.Vector2());
  const depth = { tDepth: V(depthTex), uNearFar: nearFar };
  const focus = V(new THREE.Vector2(1, 1)), aperture = V(0), time = V(0);

  const cookie = new Fullscreen('play.cookie', S.COOKIE, { uTime: time, uAmount: V(0) });
  const volume = new Fullscreen('play.volume', S.VOLUME, {
    ...depth, tShadow: V(null), tCookie: V(cookieRT.texture), uInvViewProj: V(new THREE.Matrix4()), uShadowMatrix: V(key.shadow.matrix), uCam: V(new THREE.Vector3()),
    uKeyPos: refl.uniforms.uKeyPos, uKeyDir: refl.uniforms.uKeyDir, uKeyColor: refl.uniforms.uKeyColor, uKeyCone: refl.uniforms.uKeyCone,
    uDensity: V(0.18), uShadowOn: V(1), uTime: time, uSteps: V(16),
  });
  const resolve = new Fullscreen('play.resolve', S.RESOLVE, {
    ...depth, tColor: V(sceneRT.texture), tAO: V(null), tAODepth: V(null), tVol: V(volRT.texture), tVel: V(velRT.texture), uTexel: texel,
    uAO: V(0), uAOHalf: V(0), uVol: V(0), uObjBlur: V(0), uCamBlur: V(0), uSamples: V(8), uReproject: V(new THREE.Matrix4()),
  });
  const half = new Fullscreen('play.half', S.HALF, { ...depth, tColor: V(hdrRT.texture), uTexel: texel, uFocus: focus, uAperture: aperture });
  const dof = new Fullscreen('play.dof', S.DOF, { tHalf: V(halfRT.texture), uTexel: halfTexel, uSamples: V(24), uMaxCoc: V(4) });
  const lut = createGradeLUT();
  const grade = new Fullscreen('play.grade', S.GRADE, {
    ...depth, tColor: V(hdrRT.texture), tDof: V(dofRT.texture), tBloom: V(null), tLut: V(lut), uSize: size,
    uCA: V(0), uDof: V(0), uBloom: V(0), uVignette: V(0), uGrade: V(0), uExposure: V(1), uFocus: focus, uAperture: aperture, toneMappingExposure: V(1),
  });
  const final = new Fullscreen('play.final', S.FINAL, { tColor: V(ldrRT.texture), tWeights: V(null), uTexel: texel, uSmaa: V(0), uGrain: V(0), uSeed: V(0) });

  const bloom = new MipmapBlurPass(); bloom.levels = 6; bloom.radius = 0.72;      // the same for every tier: changing it recompiles
  bloom.initialize(renderer, false, THREE.HalfFloatType);
  const smaa = new SMAAEffect({ preset: SMAAPreset.MEDIUM });   // one preset for all tiers: changing it recompiles
  let smaaReady = false; smaa.addEventListener('load', () => { smaaReady = true; });
  final.u.tWeights.value = smaa.weightsTexture;

  // N8AO at metric scale. Its compositor is bypassed: the AO is applied in the resolve pass, so lamps stay lit and one pass is saved.
  const ao = new N8AOPostPass(scene, camera, 2, 2);
  ao.autoDetectTransparency = false; ao.configuration.transparencyAware = false;
  ao.autoDetectTransparency = false;
  ao.configuration.aoRadius = 0.032; ao.configuration.distanceFalloff = 2.5; ao.configuration.biasOffset = 0.0003; ao.configuration.denoiseRadius = 8; ao.configuration.denoiseIterations = 2;
  ao.configuration.gammaCorrection = false;
  ao.effectCompositerQuad.render = () => {}; ao.copyQuad.render = () => {};
  ao.setDepthTexture(depthTex);

  // ---- Lamp light: inserts (live), plus the GI bulbs when no bake supplies them ------------------------------------------
  const lamps = INSERTS.map(i => ({ x: i.x, z: FIELD.L / 2 - i.y, h: 0.010 + i.r * 0.5, r: i.r, mesh: table.inserts?.[i.key], off: 0.02, gain: 0.55 }));
  if (!lightmap) for (const b of GI_BULBS) lamps.push({ x: b.x, z: FIELD.L / 2 - b.y, h: b.h, r: 0.02, color: new THREE.Color(b.color).multiplyScalar(bulbIntensity(b.lumens) / (b.h * b.h)) });
  // Light tiers drop the flash lights from every material; their glow on the wood comes from the lamp map instead.
  const flashes = (Array.isArray(table.lights) ? table.lights : []).filter(l => l.isLight && l !== key);
  scene.updateMatrixWorld(true);
  for (const f of flashes) { const p = table.playfield.worldToLocal(new THREE.Vector3().setFromMatrixPosition(f.matrixWorld)); lamps.push({ x: p.x, z: p.z, h: Math.max(p.y, 0.02), r: 0.02, flash: f }); }
  const lampPos = lamps.map(l => new THREE.Vector4(l.x, l.z, l.h, l.r)), lampColor = lamps.map(() => new THREE.Vector3());
  const lampPass = new Fullscreen('play.lamps', S.LAMPS.replaceAll('LAMP_COUNT', String(lamps.length)), {
    uLamp: V(lampPos), uLampColor: V(lampColor), uField: V(new THREE.Vector2(FIELD.W, FIELD.L)), uTime: time, uRipple: V(1),
  });
  function updateLamps() {
    for (let i = 0; i < lamps.length; i++) {
      const l = lamps[i], c = lampColor[i];
      if (l.flash) { const f = l.flash; if (f.visible || !(f.intensity > 0)) c.set(0, 0, 0); else c.set(f.color.r, f.color.g, f.color.b).multiplyScalar(f.intensity / (l.h * l.h)); continue; }
      if (l.color) { c.set(l.color.r, l.color.g, l.color.b); continue; }
      const m = l.mesh?.material, e = m ? Math.max(0, m.emissiveIntensity - l.off) * l.gain : 0;
      if (e > 0) c.set(m.emissive.r, m.emissive.g, m.emissive.b).multiplyScalar(e); else c.set(0, 0, 0);
    }
  }

  // ---- Velocity: swept proxies of the balls and the fast mechanisms -----------------------------------------------------
  const velScene = new THREE.Scene(); velScene.matrixWorldAutoUpdate = false;
  const velMat = new THREE.ShaderMaterial({
    name: 'play.velocity', vertexShader: S.VEL_VERT, fragmentShader: S.VEL_FRAG, depthTest: false, depthWrite: false, blending: THREE.NoBlending,
    uniforms: { ...depth, uSize: size, uPrev: V(null), uCur: V(null), uK: V(0), uSweep: V(1) },
  });
  const ballProxy = new THREE.SphereGeometry(BALL.r * 0.9995, 40, 28);
  const movers = [], tracked = new Set();
  const a = new THREE.Vector3(), b = new THREE.Vector3();
  function track(mesh, geometry = mesh.geometry, isBall = false) {
    if (tracked.has(mesh)) return;
    tracked.add(mesh);
    const p = new THREE.Mesh(geometry, velMat), m = { mesh, proxy: p, prev: mesh.matrixWorld.clone(), fresh: true, isBall, reach: 0 };
    geometry.computeBoundingSphere(); m.reach = geometry.boundingSphere.radius;
    p.frustumCulled = false; p.matrixAutoUpdate = false; p.visible = false;
    p.onBeforeRender = () => { velMat.uniforms.uPrev.value = m.prev; velMat.uniforms.uCur.value = mesh.matrixWorld; velMat.uniformsNeedUpdate = true; };
    velScene.add(p); movers.push(m);
  }
  const dyn = table.dynamic || {};
  for (const g of [dyn.flipperL, dyn.flipperR, dyn.spinner, dyn.plunger]) g?.traverse?.(o => o.isMesh && track(o));

  const shown = o => { for (; o; o = o.parent) if (!o.visible) return false; return true; };
  function markMovers() {
    let any = false;
    for (const m of movers) {
      const vis = shown(m.mesh), was = m.prev.elements, now = m.mesh.matrixWorld.elements;
      let d = 0;
      if (vis && !m.fresh) {
        // Distance moved plus a bound on how far rotation carried the surface. A rolling ball looks the same, so only its path counts.
        d = Math.hypot(now[12] - was[12], now[13] - was[13], now[14] - was[14]);
        if (d > 0.15) d = 0;                                             // teleport
        else if (!m.isBall) for (let i = 0; i < 11; i++) d = Math.max(d, Math.abs(now[i] - was[i]) * m.reach);
      }
      m.proxy.visible = d > 0.0004;
      if (m.isBall && m.proxy.visible) { const x = was[12], y = was[13], z = was[14]; m.prev.copy(m.mesh.matrixWorld).setPosition(x, y, z); }
      any ||= m.proxy.visible;
    }
    return any;
  }
  function storeMovers() { for (const m of movers) { m.prev.copy(m.mesh.matrixWorld); m.fresh = !shown(m.mesh); } }

  // ---- Material detail ----------------------------------------------------------------------------------------------------
  let detail = '';
  const warm = new Set();                  // levels whose programs exist, so switching to them does not stall
  const parallel = !!renderer.getContext().getExtension('KHR_parallel_shader_compile');
  function setDetail(level) {
    if (level === detail) return;
    detail = level; mats?.setDetail?.(level);
    for (const f of flashes) f.visible = level === 'full';
  }
  // Starts compiling one level and resolves when the driver is done, or false after `limit` ms. The level in use does not change.
  const compiling = {};
  async function compileDetail(level, limit = Infinity) {
    if (warm.has(level)) return true;
    compiling[level] ??= (async () => {
      const was = detail || level, rt = renderer.getRenderTarget(), tone = renderer.toneMapping;
      setDetail(level); renderer.toneMapping = THREE.NoToneMapping; renderer.setRenderTarget(sceneRT);
      renderer.compile(scene, camera);
      renderer.setRenderTarget(rt); renderer.toneMapping = tone; setDetail(was);
      const pending = [...renderer.info.programs];
      while (!pending.every(p => p.isReady())) await new Promise(r => setTimeout(r, 10));
      warm.add(level); return true;
    })();
    return limit === Infinity ? compiling[level] : Promise.race([compiling[level], new Promise(r => setTimeout(r, limit, false))]);
  }

  // ---- Size and quality -------------------------------------------------------------------------------------------------
  const auto = createAutoQuality('high');
  let css = { w: 2, h: 2, dpr: 1 }, tier = TIERS.high, tierName = 'high', w = 0, h = 0, applied = '';
  // Solids front to back, the wood last because it lies behind everything.
  const last = o => (o === refl.surface ? 1 : 0);
  const frontToBack = (p, q) => p.groupOrder - q.groupOrder || p.renderOrder - q.renderOrder || last(p.object) - last(q.object) || p.z - q.z || p.id - q.id;
  const eachTarget = [volRT, velRT, hdrRT, halfRT, dofRT, ldrRT];

  function applySize() {
    tierName = auto.state.tier; tier = TIERS[tierName];
    const canvasDpr = Math.min(css.dpr, tier.dpr);
    const W = Math.max(2, Math.floor(css.w * canvasDpr)), H = Math.max(2, Math.floor(css.h * canvasDpr));
    const cap = Math.min(1, Math.sqrt(tier.mp * 1e6 / (W * H))) * auto.state.scale;
    const nw = Math.max(2, Math.round(W * cap)), nh = Math.max(2, Math.round(H * cap));
    const stamp = `${tierName}/${nw}/${nh}/${css.w}/${css.h}/${canvasDpr}`;
    if (stamp === applied) return;
    applied = stamp; w = nw; h = nh;
    renderer.setPixelRatio(canvasDpr); renderer.setSize(css.w, css.h);
    const hw = Math.max(1, w >> 1), hh = Math.max(1, h >> 1);

    if (sceneRT.samples !== tier.aa) { sceneRT.samples = tier.aa; sceneRT.dispose(); }
    sceneRT.setSize(w, h); hdrRT.setSize(w, h); ldrRT.setSize(w, h); velRT.setSize(w, h);
    halfRT.setSize(hw, hh); dofRT.setSize(hw, hh);
    volRT.setSize(Math.max(1, Math.round(w * tier.volScale)), Math.max(1, Math.round(h * tier.volScale)));
    texel.value.set(1 / w, 1 / h); halfTexel.value.set(1 / hw, 1 / hh); size.value.set(w, h);

    bloom.setSize(hw, hh); grade.u.tBloom.value = bloom.texture;
    smaa.setSize(w, h);
    if (tier.ao) {
      const c = ao.configuration;
      c.halfRes = tier.ao.half; c.aoSamples = tier.ao.samples; c.denoiseSamples = tier.ao.denoise;
      ao.setSize(w, h); ao.outputTargetInternal.setSize(1, 1);
      if (!c.accumulate) ao.accumulationRenderTarget.setSize(1, 1);
      ao.effectCompositerQuad.render = ao.copyQuad.render = () => {};
    }
    cookieRT.setSize(tier.cookie, tier.cookie);
    if (key.shadow.mapSize.x !== tier.shadowMap) key.shadow.mapSize.set(tier.shadowMap, tier.shadowMap);
    key.shadow.radius = tier.pcss;
    key.shadow.bias = -0.00012 * Math.sqrt(2048 / tier.shadowMap);
    refl.setSize(w, h, tier.planar, tier.cubeSize);
    setDetail(tier.detail); shadows.invalidate();
  }

  // ---- Focus ------------------------------------------------------------------------------------------------------------
  const forward = new THREE.Vector3(), eye = new THREE.Vector3(), sharp = focus.value;
  const corners = [[-0.2, 0.10], [0.2, 0.10], [0, 0.45]].map(([x, y]) => new THREE.Vector3(x, 0, FIELD.L / 2 - y));
  const viewZ = v => v.sub(eye).dot(forward);
  // Everything the player acts on stays sharp: flippers, mid field and every ball. Only what lies outside that range blurs.
  function updateFocus(balls, dt, snap) {
    eye.setFromMatrixPosition(camera.matrixWorld); camera.getWorldDirection(forward);
    let near = Infinity, far = 0;
    for (const c of corners) { const z = viewZ(a.copy(c).applyMatrix4(table.playfield.matrixWorld)); near = Math.min(near, z); far = Math.max(far, z); }
    for (let i = 0; i < balls.length; i++) {
      if (!balls[i].visible) continue;
      const z = viewZ(a.setFromMatrixPosition(balls[i].matrixWorld)); near = Math.min(near, z - 0.03); far = Math.max(far, z + 0.04);
    }
    near = Math.max(near, camera.near * 1.5); far = Math.max(far, near);
    // Opens at once so a ball is never soft, closes slowly.
    const k = snap ? 1 : 1 - Math.exp(-dt * 2.5);
    sharp.x = near < sharp.x ? near : sharp.x + (near - sharp.x) * k;
    sharp.y = far > sharp.y ? far : sharp.y + (far - sharp.y) * k;
  }

  // ---- Frame ------------------------------------------------------------------------------------------------------------
  const prevViewProj = new THREE.Matrix4(), viewProj = new THREE.Matrix4(), inv = new THREE.Matrix4(), prevEye = new THREE.Vector3(), prevForward = new THREE.Vector3();
  const NO_BALLS = [];
  let frameNo = 0, lastTime = 0, haveFrame = false, timing = false;
  const onRestored = () => { shadows.invalidate(); refl.reset(); warm.clear(); applied = ''; applySize(); };
  renderer.domElement.addEventListener?.('webglcontextrestored', onRestored);
  const keepMasks = [];

  function render(dt, info = {}) {
    const now = performance.now();
    if (settings.auto && !timing && haveFrame && lastTime) {
      const { tier: t0, scale: s0 } = auto.state;
      if (auto.push(now - lastTime, now)) {
        const need = TIERS[auto.state.tier].detail;
        // A step up may need programs that do not exist yet. Stay here and compile them in the background; the next try succeeds.
        if (need === detail || warm.has(need) || need === 'lite') applySize();
        else { auto.state.tier = t0; auto.state.scale = s0; if (parallel) compileDetail(need); }
      }
    }
    lastTime = now;
    if (!w) applySize();
    dt = Math.min(Math.max(dt || 0, 0), 0.1);
    const balls = info.balls && info.balls.length && info.balls[0].isMesh ? info.balls : NO_BALLS, flash = info.flash || 0;
    if (!info.paused) time.value = (time.value + dt) % 3600;

    // Photo mode uses the same renderer, so claim the state we rely on and hand it back afterwards.
    const keep = { autoClear: renderer.autoClear, auto: renderer.shadowMap.autoUpdate, tone: renderer.toneMapping, exposure: renderer.toneMappingExposure };
    renderer.autoClear = false; renderer.shadowMap.autoUpdate = false; renderer.toneMapping = THREE.NoToneMapping;
    if (renderer.shadowMap.type !== THREE.BasicShadowMap) renderer.shadowMap.type = THREE.BasicShadowMap;
    key.visible = true;

    if (balls.length) { refl.adoptBalls(balls); for (let i = 0; i < balls.length; i++) { if (!tracked.has(balls[i])) shadows.classify(balls[i]); track(balls[i], ballProxy, true); } }
    if (frameNo % 120 === 0) { refl.refresh(); shadows.classify(table.root); }
    scene.updateMatrixWorld(); if (!camera.parent) camera.updateMatrixWorld();
    refl.update(balls);
    updateFocus(balls, dt, !haveFrame);
    nearFar.value.set(camera.near, camera.far);

    // Light inputs
    cookie.u.uAmount.value = settings.caustics ? 0.34 : 0; if (frameNo % tier.cookieEvery === 0 || !haveFrame) cookie.render(renderer, cookieRT);
    refl.uniforms.uBallCaustic.value = settings.caustics ? 1.6 : 0;
    updateLamps(); lampPass.u.uRipple.value = settings.caustics ? 1 : 0; if (tier.cookieEvery === 1 || frameNo % 2 || !haveFrame) lampPass.render(renderer, lampRT); refl.uniforms.uLampGain.value = 1;
    key.shadow.intensity = settings.shadows ? 1 : 0;
    refl.uniforms.uBallAO.value = settings.ao ? 1 : 0;

    // Reflections
    const wasMatrix = scene.matrixWorldAutoUpdate; scene.matrixWorldAutoUpdate = false;
    renderer.setOpaqueSort(frontToBack);
    shadows.update(timing);
    if (settings.reflections && balls.length && (!haveFrame || frameNo % tier.cubeEvery === 0)) refl.renderCubes(balls, tier.cube, frameNo === 0);
    refl.setCubesOn(settings.reflections);
    if (settings.reflections && tier.planar > 0) refl.renderPlanar(camera); else refl.uniforms.uPlanarOn.value = 0;

    // Scene
    renderer.setRenderTarget(sceneRT); renderer.clear();
    if (!tier.glass) for (let i = 0; i < panes.length; i++) { keepMasks[i] = panes[i].layers.mask; panes[i].layers.mask = 4; }
    renderer.render(scene, camera);
    if (!tier.glass) for (let i = 0; i < panes.length; i++) panes[i].layers.mask = keepMasks[i];
    renderer.setOpaqueSort(null);
    scene.matrixWorldAutoUpdate = wasMatrix;

    // Ambient occlusion
    const useAO = settings.ao && tier.ao !== null;
    if (useAO) {
      ao.render(renderer, sceneRT, null);
      resolve.u.tAO.value = ao.writeTargetInternal.texture;
      resolve.u.uAOHalf.value = tier.ao.half ? 1 : 0;
      if (tier.ao.half) resolve.u.tAODepth.value = ao.depthDownsampleTarget.textures[0];
    }
    resolve.u.uAO.value = useAO ? 1.6 : 0;

    // Haze
    viewProj.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse); inv.copy(viewProj).invert();
    const useVol = settings.volumetrics && tier.vol > 0 && key.shadow.map !== null;
    if (useVol) {
      volume.u.tShadow.value = key.shadow.map.depthTexture; volume.u.uInvViewProj.value.copy(inv);
      volume.u.uCam.value.setFromMatrixPosition(camera.matrixWorld); volume.u.uSteps.value = tier.vol;
      volume.u.uShadowOn.value = settings.shadows ? 1 : 0; volume.u.uDensity.value = 0.18 * (1 + flash * 0.35);
      volume.render(renderer, volRT);
    }
    resolve.u.uVol.value = useVol ? 1 : 0;

    // Motion
    const k = settings.motionBlur && tier.mb > 0 && !info.paused && haveFrame && dt > 0 ? Math.min(1, SHUTTER / dt) : 0;
    const objects = k > 0 && markMovers();
    if (objects) {
      velMat.uniforms.uK.value = k;
      renderer.setRenderTarget(velRT); renderer.getClearColor(clearColor); const ca = renderer.getClearAlpha();
      renderer.setClearColor(0x000000, 0); renderer.clear(true, false, false); renderer.setClearColor(clearColor, ca);
      velMat.uniforms.uSweep.value = 1; renderer.render(velScene, camera);
      velMat.uniforms.uSweep.value = 0; renderer.render(velScene, camera);
    }
    const moved = eye.distanceTo(prevEye), turned = forward.distanceTo(prevForward);
    resolve.u.uObjBlur.value = objects ? 1 : 0;
    resolve.u.uCamBlur.value = k > 0 && moved + turned > 2e-4 && moved < 0.12 && turned < 0.12 ? k : 0;   // cuts are not motion
    resolve.u.uReproject.value.multiplyMatrices(prevViewProj, inv);
    resolve.u.uSamples.value = tier.mb;
    // With nothing to resolve the scene goes straight to the lens.
    const resolved = useAO || useVol || objects || resolve.u.uCamBlur.value > 0;
    if (resolved) resolve.render(renderer, hdrRT);
    half.u.tColor.value = grade.u.tColor.value = resolved ? hdrRT.texture : sceneRT.texture;

    // Lens
    const useDof = settings.dof && tier.dof > 0, useBloom = settings.bloom;
    aperture.value = useDof ? 0.0028 * camera.projectionMatrix.elements[5] * 0.5 * h : 0;
    if (useDof || useBloom) half.render(renderer, halfRT);
    if (useBloom) bloom.render(renderer, halfRT, null);
    if (useDof) { dof.u.uSamples.value = tier.dof; dof.u.uMaxCoc.value = Math.min(9, Math.max(1.5, 5 * h / 1080)); dof.render(renderer, dofRT); }
    const g = grade.u;
    g.uDof.value = useDof ? 1 : 0; g.uBloom.value = useBloom ? 0.04 + 0.03 * flash : 0;
    g.uCA.value = settings.ca ? 0.0030 : 0; g.uVignette.value = settings.vignette ? 1 : 0; g.uGrade.value = settings.grading ? 1 : 0;
    g.uExposure.value = settings.exposure; renderer.toneMappingExposure = 1;
    grade.render(renderer, tier.direct ? null : ldrRT);

    const useSmaa = tier.smaa > 0 && smaaReady;
    if (useSmaa) smaa.update(renderer, ldrRT, dt);
    final.u.uSmaa.value = useSmaa ? 1 : 0; final.u.uGrain.value = settings.grain ? 0.024 : 0;
    final.u.uSeed.value = (frameNo * 0.6180339887) % 1;
    if (!tier.direct) final.render(renderer, null);

    storeMovers(); warm.add(detail); prevViewProj.copy(viewProj); prevEye.copy(eye); prevForward.copy(forward);
    renderer.autoClear = keep.autoClear; renderer.shadowMap.autoUpdate = keep.auto; renderer.toneMapping = keep.tone; renderer.toneMappingExposure = keep.exposure;
    frameNo++; haveFrame = true;
  }
  const clearColor = new THREE.Color();

  // Builds every program up front, without blocking where the driver compiles in parallel. Pass the frame info so the
  // ball's own material is ready too.
  async function warmup(info = {}) {
    if (!w) applySize();
    if (info.balls?.[0]?.isMesh) refl.adoptBalls(info.balls);
    const rt = renderer.getRenderTarget();
    refl.collect();
    const world = compileDetail(tier.detail);
    for (const p of [cookie, volume, resolve, half, dof, grade, lampPass]) { renderer.setRenderTarget(hdrRT); p.compile(renderer); }
    renderer.setRenderTarget(null); final.compile(renderer); grade.compile(renderer);      // potato grades straight to the canvas
    renderer.setRenderTarget(rt);
    await world;
    render(0, info); haveFrame = false;
    // Run the library passes once at a token size, so a later step up in quality does not compile them during play.
    const c = ao.configuration, m = TIERS.medium.ao, was = renderer.autoClear;
    c.halfRes = m.half; c.aoSamples = m.samples; c.denoiseSamples = m.denoise; renderer.autoClear = false;
    ao.setSize(16, 16); ao.effectCompositerQuad.render = ao.copyQuad.render = () => {}; ao.render(renderer, sceneRT, null);
    smaa.setSize(16, 16); smaa.update(renderer, ldrRT, 0);
    renderer.setRenderTarget(velRT); renderer.compile(velScene, camera);
    renderer.setRenderTarget(null); renderer.autoClear = was;
    applied = ''; applySize();
  }

  // Times real frames with a forced GPU sync, then picks and applies tier and scale. Call behind the loading screen, after warmup.
  const pixel = new Uint8Array(4);
  function timeFrames(info, count, limit) {
    const gl = renderer.getContext(), list = [], begin = performance.now();
    for (let i = 0; i <= count; i++) {
      const t0 = performance.now(); render(0, info);
      renderer.setRenderTarget(null); gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
      if (i) list.push(performance.now() - t0);           // the first frame only fills caches and clears the driver's backlog
      if (i && performance.now() - begin > limit) break;
    }
    return list.sort((x, y) => x - y)[list.length >> 1];
  }
  async function calibrate(info = {}, { ceiling = 'high', target: goal = 11 } = {}) {
    const gl = renderer.getContext(), ext = gl.getExtension('WEBGL_debug_renderer_info');
    const name = String(gl.getParameter(ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER));
    const software = /swiftshader|llvmpipe|softpipe|basic render|software/i.test(name);
    const use = l => { auto.reset(ceiling, performance.now(), l.tier, l.scale); applySize(); };
    let ms = 0;
    timing = true;
    try {
      if (software) { use({ tier: 'potato', scale: 0.6 }); ms = timeFrames(info, 1, 300); }
      else {
        use({ tier: 'low', scale: 1 }); ms = timeFrames(info, 6, 250);
        let want = pick(cost('low', 1) * goal / ms, ceiling);
        if (TIERS[want.tier].detail === 'full' && !(parallel && await compileDetail('full', 700))) want = pick(1e9, 'medium');
        for (let i = 0; i < 2 && (want.tier !== auto.state.tier || want.scale !== auto.state.scale); i++) {
          use(want); ms = timeFrames(info, 4, 150);
          if (ms > goal * 1.2) want = pick(cost(want.tier, want.scale) * goal / ms, want.tier);     // the estimate was too hopeful
        }
        use(want);
      }
    } finally { timing = false; haveFrame = false; }
    return { tier: auto.state.tier, scale: auto.state.scale, ms: +ms.toFixed(1), renderer: name, software };
  }

  function setSize(cw, ch, dpr = 1) { css = { w: Math.max(2, Math.floor(cw)), h: Math.max(2, Math.floor(ch)), dpr }; applied = ''; applySize(); haveFrame = false; }
  function setQuality(q) { if (!ORDER.includes(q)) return; auto.reset(q, performance.now()); applySize(); }

  function dispose() {
    for (const p of [cookie, volume, resolve, half, dof, grade, final, lampPass]) p.dispose();
    for (const t of [...eachTarget, sceneRT, cookieRT, lampRT]) t.dispose();
    depthTex.dispose(); lut.dispose(); bloom.dispose(); smaa.dispose(); refl.dispose(); velMat.dispose(); ballProxy.dispose();
    shadows.dispose(); renderer.domElement.removeEventListener?.('webglcontextrestored', onRestored);
    scene.remove(key, key.target);
  }

  return {
    render, setSize, setQuality, settings, dispose, warmup, calibrate, keyLight: key,
    get quality() { return { tier: tierName, scale: auto.state.scale, width: w, height: h }; },
    debug: { sceneRT, volRT, velRT, hdrRT, halfRT, dofRT, ldrRT, cookieRT, lampRT, refl, ao, key, shadows, auto },
  };
}
