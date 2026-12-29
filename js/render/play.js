// The real-time renderer. Per frame, in order:
//   caustic cookie, lamp light map, key shadow map > ball cube faces > planar reflection > HDR scene > AO, haze, velocity >
//   resolve (AO + haze + motion blur) > half res colour + CoC > bloom, bokeh > lens + tone map + grade > SMAA + grain.
import * as THREE from 'three';
import { MipmapBlurPass, SMAAEffect, SMAAPreset } from 'postprocessing';
import { N8AOPostPass } from 'n8ao';
import { BALL, FIELD, GI_BULBS, INSERTS } from '../config.js';
import { ENV_LIGHT, bulbIntensity } from './keylight.js';
import { createKeyLight, patchShadowChunks } from './shadow.js';
import { Fullscreen, target } from './passes.js';
import { createReflections } from './reflect.js';
import { createGradeLUT } from './grade.js';
import { ORDER, TIERS, createAutoQuality } from './autoquality.js';
import * as S from './shaders.js';

const V = v => ({ value: v });
const SHUTTER = 0.5 / 60;                 // seconds the film is exposed: 180 degrees at 60 fps
const GLASS = /glass/i;

export function createPlay({ renderer, scene, camera, table, envMap, lightmap }) {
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

  const bloom = new MipmapBlurPass(); bloom.radius = 0.72;
  const smaa = new SMAAEffect({ preset: SMAAPreset.MEDIUM });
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
  const lampPos = lamps.map(l => new THREE.Vector4(l.x, l.z, l.h, l.r)), lampColor = lamps.map(() => new THREE.Vector3());
  const lampPass = new Fullscreen('play.lamps', S.LAMPS.replaceAll('LAMP_COUNT', String(lamps.length)), {
    uLamp: V(lampPos), uLampColor: V(lampColor), uField: V(new THREE.Vector2(FIELD.W, FIELD.L)), uTime: time, uRipple: V(1),
  });
  function updateLamps() {
    for (let i = 0; i < lamps.length; i++) {
      const l = lamps[i], c = lampColor[i];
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

  // ---- Size and quality -------------------------------------------------------------------------------------------------
  const auto = createAutoQuality('high');
  let css = { w: 2, h: 2, dpr: 1 }, tier = TIERS.high, tierName = 'high', w = 0, h = 0, applied = '';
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

    if (bloom.levels !== tier.bloomLevels) bloom.levels = tier.bloomLevels;
    bloom.initialize(renderer, false, THREE.HalfFloatType);
    bloom.setSize(hw, hh); grade.u.tBloom.value = bloom.texture;
    if (tier.smaa) smaa.applyPreset([SMAAPreset.LOW, SMAAPreset.MEDIUM, SMAAPreset.HIGH, SMAAPreset.ULTRA][tier.smaa]);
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
  let frameNo = 0, lastTime = 0, haveFrame = false;
  

  function render(dt, info = {}) {
    const now = performance.now();
    if (settings.auto && haveFrame && lastTime && auto.push(now - lastTime, now)) applySize();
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

    if (balls.length) { refl.adoptBalls(balls); for (let i = 0; i < balls.length; i++) track(balls[i], ballProxy, true); }
    if (frameNo % 120 === 0) refl.refresh();
    scene.updateMatrixWorld(); if (!camera.parent) camera.updateMatrixWorld();
    refl.update(balls);
    updateFocus(balls, dt, !haveFrame);
    nearFar.value.set(camera.near, camera.far);

    // Light inputs
    cookie.u.uAmount.value = settings.caustics ? 0.34 : 0; cookie.render(renderer, cookieRT);
    refl.uniforms.uBallCaustic.value = settings.caustics ? 1.6 : 0;
    updateLamps(); lampPass.u.uRipple.value = settings.caustics ? 1 : 0; lampPass.render(renderer, lampRT); refl.uniforms.uLampGain.value = 1;
    key.shadow.intensity = settings.shadows ? 1 : 0;
    refl.uniforms.uBallAO.value = settings.ao ? 1 : 0;
    renderer.shadowMap.needsUpdate = true;              // the first scene render below refreshes it once

    // Reflections
    const wasMatrix = scene.matrixWorldAutoUpdate; scene.matrixWorldAutoUpdate = false;
    if (settings.reflections && balls.length) refl.renderCubes(balls, tier.cube);
    refl.setCubesOn(settings.reflections);
    if (settings.reflections && tier.planar > 0) refl.renderPlanar(camera); else refl.uniforms.uPlanarOn.value = 0;

    // Scene
    renderer.setRenderTarget(sceneRT); renderer.clear(); renderer.render(scene, camera);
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
    const k = settings.motionBlur && !info.paused && haveFrame && dt > 0 ? Math.min(1, SHUTTER / dt) : 0;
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
    resolve.render(renderer, hdrRT);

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
    grade.render(renderer, ldrRT);

    const useSmaa = tier.smaa > 0 && smaaReady;
    if (useSmaa) smaa.update(renderer, ldrRT, dt);
    final.u.uSmaa.value = useSmaa ? 1 : 0; final.u.uGrain.value = settings.grain ? 0.024 : 0;
    final.u.uSeed.value = (frameNo * 0.6180339887) % 1;
    final.render(renderer, null);

    storeMovers(); prevViewProj.copy(viewProj); prevEye.copy(eye); prevForward.copy(forward);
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
    renderer.setRenderTarget(sceneRT);
    const world = renderer.compileAsync(scene, camera);
    for (const p of [cookie, volume, resolve, half, dof, grade, lampPass]) { renderer.setRenderTarget(hdrRT); p.compile(renderer); }
    renderer.setRenderTarget(null); final.compile(renderer);
    renderer.setRenderTarget(rt);
    await world;
    render(0, info); haveFrame = false;       // the remaining library passes compile on first use
  }

  function setSize(cw, ch, dpr = 1) { css = { w: Math.max(2, Math.floor(cw)), h: Math.max(2, Math.floor(ch)), dpr }; applied = ''; applySize(); haveFrame = false; }
  function setQuality(q) { if (!ORDER.includes(q)) return; auto.reset(q, performance.now()); applySize(); }

  function dispose() {
    for (const p of [cookie, volume, resolve, half, dof, grade, final, lampPass]) p.dispose();
    for (const t of [...eachTarget, sceneRT, cookieRT, lampRT]) t.dispose();
    depthTex.dispose(); lut.dispose(); bloom.dispose(); smaa.dispose(); refl.dispose(); velMat.dispose(); ballProxy.dispose();
    key.shadow.map?.dispose(); scene.remove(key, key.target);
  }

  return {
    render, setSize, setQuality, settings, dispose, warmup, keyLight: key,
    get quality() { return { tier: tierName, scale: auto.state.scale, width: w, height: h }; },
    debug: { sceneRT, volRT, velRT, hdrRT, halfRT, dofRT, ldrRT, cookieRT, lampRT, refl, ao, key },
  };
}
