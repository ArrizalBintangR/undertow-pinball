// The heavy half of photo mode, imported by photo.js on first use: progressive path tracing of the frozen live scene on the GPU (three-gpu-pathtracer), with next event
// estimation for the key softbox and the GI bulbs, HDRI importance sampling, thin lens camera with aperture blades,
// scattering fog, and caustics on the playfield from CPU photon mapping that keeps refining while the image accumulates.
import * as THREE from 'three';
import { PathTracingRenderer, PathTracingSceneGenerator, PhysicalCamera, FogVolumeMaterial } from 'three-gpu-pathtracer';
import { CENTER, SAH } from 'three-mesh-bvh';
import { BALL, FIELD, GI_BULBS } from '../config.js';
import { KEY_LIGHT, ENV_LIGHT, BULB_RADIUS, bulbIntensity } from './keylight.js';
import { Tracer, Rng, KIND, MAT_STRIDE, flattenTriangles, buildRig, photonsFromKey, photonsFromBulb, photonsAtBall } from './photons.js';
import { ballGeometry } from '../scene/ball.js';
import { Fullscreen, target } from './passes.js';
import { createGradeLUT } from './grade.js';

const MAX_BULBS = 12, TEXTURE_BUDGET = 320 * 2 ** 20, tick = () => new Promise(r => setTimeout(r, 0));

// ---- Shader changes to the library's path tracer ------------------------------------------------------------------------------
const PARS = /* glsl */`
  #define MAX_BULBS ${MAX_BULBS}
  uniform vec3 uKeyP, uKeyN, uKeyU, uKeyV, uKeyL; uniform float uKeyR;
  uniform int uBulbN; uniform vec4 uBulb[ MAX_BULBS ]; uniform vec3 uBulbL[ MAX_BULBS ];
  uniform float uPF; uniform mat4 uPFInv; uniform vec2 uPFSize; uniform sampler2D uCaustic, uArt; uniform float uArtOn;
  uniform float uClampDirect, uClampIndirect, uClampGlint;
  bool gGlint = false;                      // light reached a diffuse surface off something shiny: the source of fireflies
  float gPEnv, gPKey, gPBulb;               // light selection probabilities
  bool gChain = false;                      // path left the playfield and has only met chrome or glass since
  bool gLastPF = false, gLastBelow = false, gIndirect = false;
  vec3 gPrevO, gPrevN; bool gPrevVolume = false;

  vec3 clampRad( vec3 c ) {
    float l = max( c.r, max( c.g, c.b ) ), m = gGlint ? uClampGlint : gIndirect ? uClampIndirect : uClampDirect;
    return any( isnan( c ) ) ? vec3( 0.0 ) : l > m ? c * ( m / l ) : c;
  }
  vec3 sssLoss( float d, Material m ) { return exp( - d / m.attenuationDistance * ( 0.55 - 0.35 * log( max( m.attenuationColor, vec3( 0.02 ) ) ) ) ); }
  float bulbWeight( vec3 o, vec3 n, bool volume, int i ) {
    vec3 d = uBulb[ i ].xyz - o; float d2 = max( dot( d, d ), 1e-6 ), c = volume ? 1.0 : dot( n, d ) / sqrt( d2 );
    return c < - 0.25 ? 0.0 : ( max( c, 0.0 ) + 0.05 ) / d2 * ( uBulbL[ i ].r + uBulbL[ i ].g );
  }
  float bulbSum( vec3 o, vec3 n, bool volume ) { float s = 0.0; for ( int i = 0; i < uBulbN; i ++ ) s += bulbWeight( o, n, volume, i ); return s; }
  float conePdf( vec3 o, int i ) {
    vec3 d = uBulb[ i ].xyz - o; float s2 = min( 0.98, uBulb[ i ].w * uBulb[ i ].w / dot( d, d ) );
    return 1.0 / ( 2.0 * PI * ( 1.0 - sqrt( 1.0 - s2 ) ) );
  }
  bool keyHit( vec3 o, vec3 d, out float dist, out float pdf ) {
    float c = - dot( d, uKeyN ); if ( c <= 0.0 ) return false;
    dist = dot( o - uKeyP, uKeyN ) / c; if ( dist <= 0.0 ) return false;
    vec3 q = o + d * dist - uKeyP; if ( dot( q, q ) > uKeyR * uKeyR ) return false;
    pdf = dist * dist / ( PI * uKeyR * uKeyR * c ); return true;
  }
`;

const DIRECT = /* glsl */`
  vec3 directLightContribution( vec3 worldWo, SurfaceRecord surf, RenderState state, vec3 rayOrigin ) {
    float pick = rand( 5 ), dist = INFINITY, pdf = 0.0; vec3 dir, emission; vec2 ruv = rand3( 6 ).yz;
    if ( pick < gPKey ) {
      float r = uKeyR * sqrt( ruv.x ), a = 2.0 * PI * ruv.y;
      vec3 to = uKeyP + uKeyU * r * cos( a ) + uKeyV * r * sin( a ) - rayOrigin;
      dist = length( to ); dir = to / dist;
      float c = - dot( dir, uKeyN ); if ( c <= 0.0 ) return vec3( 0.0 );
      pdf = gPKey * dist * dist / ( PI * uKeyR * uKeyR * c ); emission = uKeyL;
    } else if ( pick < gPKey + gPBulb ) {
      float sum = bulbSum( rayOrigin, surf.faceNormal, surf.volumeParticle ), k = ( pick - gPKey ) / gPBulb * sum; if ( sum <= 0.0 ) return vec3( 0.0 );
      int id = 0; float w = 0.0;
      for ( int i = 0; i < uBulbN; i ++ ) { w = bulbWeight( rayOrigin, surf.faceNormal, surf.volumeParticle, i ); id = i; k -= w; if ( k <= 0.0 ) break; }
      vec3 d = uBulb[ id ].xyz - rayOrigin; float d2 = dot( d, d ), cm = sqrt( 1.0 - min( 0.98, uBulb[ id ].w * uBulb[ id ].w / d2 ) );
      float c = mix( 1.0, cm, ruv.x ), s = sqrt( max( 0.0, 1.0 - c * c ) ), a = 2.0 * PI * ruv.y;
      dir = getBasisFromNormal( normalize( d ) ) * vec3( s * cos( a ), s * sin( a ), c );
      dist = sqrt( d2 ) - uBulb[ id ].w; pdf = gPBulb * w / sum * conePdf( rayOrigin, id ); emission = uBulbL[ id ];
    } else {
      vec3 d; pdf = gPEnv * sampleEquirectProbability( rand2( 7 ), emission, d );
      dir = invEnvRotation3x3 * d; emission *= environmentIntensity;
    }
    if ( pdf <= 0.0 || ( ! surf.volumeParticle && dot( surf.faceNormal, dir ) < 0.0 ) || ! isDirectionValid( dir, surf.normal, surf.faceNormal ) ) return vec3( 0.0 );
    vec3 color; float matPdf = bsdfResult( worldWo, dir, surf, color );
    if ( matPdf <= 0.0 || any( lessThan( color, vec3( 0.0 ) ) ) ) return vec3( 0.0 );
    Ray ray; ray.origin = rayOrigin; ray.direction = dir; vec3 through;
    if ( attenuateHit( state, ray, dist, through ) ) return vec3( 0.0 );
    return through * emission * state.throughputColor * color * misHeuristic( pdf, matPdf ) / pdf;
  }
`;

const LIGHT_HITS = /* glsl */`
  if ( ! state.firstRay && ! state.transmissiveRay ) {
    float kd, kp;
    if ( keyHit( ray.origin, ray.direction, kd, kp ) && ( hitType == NO_HIT || kd < surfaceHit.dist ) && ( ! gChain || gLastPF ) )
      gl_FragColor.rgb += clampRad( uKeyL * state.throughputColor * ( gLastBelow ? 1.0 : misHeuristic( scatterRec.pdf, kp * gPKey ) ) );
  }
  if ( hitType == NO_HIT ) {
`;

// Thin window glass is invisible to indirect light apart from its two Fresnel losses, which keeps light sampling through it exact.
const THIN = /* glsl */`
  if ( material.thinFilm && material.transmission > 0.5 && ! state.firstRay && ! state.transmissiveRay ) {
    state.throughputColor *= 0.96;
    ray.origin = stepRayOrigin( ray.origin, ray.direction, - surfaceHit.faceNormal, surfaceHit.dist );
    i -= sign( state.transmissiveTraversals ); state.transmissiveTraversals -= sign( state.transmissiveTraversals );
    continue;
  }
  if ( uArtOn > 0.5 && float( materialIndex ) == uPF && hitType != FOG_HIT ) {     // full resolution artwork, outside the shared texture array
    vec2 auv = textureSampleBarycoord( attributesArray, ATTR_UV, surfaceHit.barycoord, surfaceHit.faceIndices.xyz ).xy;
    material.color *= textureLod( uArt, auv, 0.0 ).rgb;
  }
  TRANSLUCENT
  SurfaceRecord surf;
`;

// Translucent parts (`matte` flag): half of the paths scatter at a random depth below the surface and leave in any direction, tinted and
// absorbed on the way out; light sampling runs from that inner point through the part's own skin. The other half shade the glossy surface.
const TRANSLUCENT = /* glsl */`
  if ( material.matte && hitType != FOG_HIT ) {
    if ( surfaceHit.side < 0.0 ) {
      state.throughputColor *= sssLoss( surfaceHit.dist, material );
      ray.origin = stepRayOrigin( ray.origin, ray.direction, - surfaceHit.faceNormal, surfaceHit.dist );
      i -= sign( state.transmissiveTraversals ); state.transmissiveTraversals -= sign( state.transmissiveTraversals );
      continue;
    }
    vec2 sr = rand2( 10 );
    if ( sr.x < 0.5 ) {
      float deep = material.attenuationDistance * min( 1.4, - log( 1.0 - sr.y * 0.999 ) );
      vec3 tint = material.attenuationColor;
      if ( material.map != - 1 ) { vec2 suv = textureSampleBarycoord( attributesArray, ATTR_UV, surfaceHit.barycoord, surfaceHit.faceIndices.xyz ).xy; tint *= texture2D( textures, vec3( ( material.mapTransform * vec3( suv, 1 ) ).xy, material.map ) ).rgb; }
      if ( material.vertexColors ) tint = min( tint * textureSampleBarycoord( attributesArray, ATTR_COLOR, surfaceHit.barycoord, surfaceHit.faceIndices.xyz ).rgb, vec3( 0.95 ) );
      state.throughputColor *= exp( - 0.5 * deep / material.attenuationDistance );
      ray.origin += ray.direction * surfaceHit.dist + normalize( ray.direction - 1.5 * surfaceHit.faceNormal ) * deep; surfaceHit.dist = 0.0;
      material.color = tint; material.fogVolume = true;
    }
  }
`;

const EMISSION = /* glsl */`
  {
    vec3 emitted = surf.emission;
    if ( material.emissiveIntensity < 0.0 ) {           // GI bulb envelope: also reached by light sampling
      emitted = - emitted; float w = 1.0; int id = - 1; vec3 at = ray.origin + ray.direction * surfaceHit.dist;
      for ( int k = 0; k < uBulbN; k ++ ) if ( distance( at, uBulb[ k ].xyz ) < uBulb[ k ].w * 3.5 ) id = k;
      if ( ! wasFirst && ! wasTransmissive && ! wasBelow && id >= 0 ) {
        float sum = bulbSum( prevO, prevN, prevVolume );
        w = sum > 0.0 ? misHeuristic( prevPdf, gPBulb * bulbWeight( prevO, prevN, prevVolume, id ) / sum * conePdf( prevO, id ) ) : 1.0;
      }
      if ( wasChain && ! wasPF ) w = 0.0;               // carried by the photon map
      emitted *= w;
    }
    gl_FragColor.rgb += clampRad( emitted * state.throughputColor );
    if ( gLastPF && hitType != FOG_HIT ) {
      vec3 local = ( uPFInv * vec4( ray.origin + ray.direction * surfaceHit.dist, 1.0 ) ).xyz;
      vec2 cuv = vec2( local.x / uPFSize.x + 0.5, 0.5 - local.z / uPFSize.y );
      gl_FragColor.rgb += clampRad( state.throughputColor * surf.color * ( 1.0 - surf.metalness ) * texture2D( uCaustic, cuv ).rgb / PI );
    }
  }
`;

const SCATTER = /* glsl */`
  bool wasFirst = state.firstRay, wasTransmissive = state.transmissiveRay, wasBelow = gLastBelow, wasChain = gChain, wasPF = gLastPF, prevVolume = gPrevVolume;
  vec3 prevO = gPrevO, prevN = gPrevN; float prevPdf = scatterRec.pdf;
  scatterRec = bsdfSample( - ray.direction, surf );
`;
const TRACK = /* glsl */`
  gLastPF = hitType != FOG_HIT && float( materialIndex ) == uPF; gLastBelow = isBelowSurface;
  if ( surf.volumeParticle ) state.transmissiveRay = false;
  gPrevO = hitPoint; gPrevN = surf.faceNormal; gPrevVolume = surf.volumeParticle;
  bool rough = surf.volumeParticle || ( surf.metalness < 0.5 && surf.transmission < 0.5 );
  gGlint = gIndirect && ! rough;
  if ( gLastPF ) gChain = true; else if ( rough ) gChain = false;
  if ( rough && ! ( scatterRec.specularPdf > scatterRec.pdf * 0.5 ) ) gIndirect = true;
`;

function patchShader(material) {
  let s = material.fragmentShader;
  const rep = (from, to) => { const n = s.split(from).length - 1; if (n !== 1) throw new Error(`path tracer patch matched ${n} times: ${String(from).slice(0, 60)}`); s = s.replace(from, () => to); };
  rep('#define RAY_OFFSET 1e-4\n\t\t\t\t#define INFINITY', '#define RAY_OFFSET 3e-5\n\t\t\t\t#define INFINITY');
  rep('float applyFilteredGlossy(', PARS + '\nfloat applyFilteredGlossy(');
  // light sampling
  const a = s.indexOf('vec3 directLightContribution('), b = s.indexOf('return result;', a), e = s.indexOf('}', b) + 1;
  if (a < 0 || b < 0) throw new Error('path tracer patch: light sampling not found');
  s = s.slice(0, a) + DIRECT + s.slice(e);
  // shadow rays: pass the bulb envelopes, stop at solid glass (its light arrives as caustics)
  const q = s.indexOf('bool attenuateHit('), r = s.indexOf('if ( ! material.castShadow && isShadowRay )', q);
  s = s.slice(0, r) + `if ( material.emissiveIntensity < 0.0 || ( material.thinFilm && material.transmission > 0.5 ) ) {
      if ( material.emissiveIntensity >= 0.0 && surfaceHit.side == 1.0 ) color *= 0.92;
      i -= sign( transmissiveTraversals ); transmissiveTraversals -= sign( transmissiveTraversals ); continue;
    }
    if ( material.matte ) {
      color *= surfaceHit.side < 0.0 ? sssLoss( surfaceHit.dist, material ) : vec3( 0.45 );
      i -= sign( transmissiveTraversals ); transmissiveTraversals -= sign( transmissiveTraversals ); continue;
    }
    if ( material.transmission > 0.5 ) { result = true; break; }
    ` + s.slice(r);
  rep('// final color', `gPKey = uKeyL.r > 0.0 ? 0.36 : 0.0; gPBulb = uBulbN > 0 ? 0.34 : 0.0; gPEnv = 1.0 - gPKey - gPBulb;\n`);
  rep(/if \( hitType == NO_HIT \) \{/.exec(s.slice(s.indexOf('check if we intersect any lights')))[0], LIGHT_HITS);
  const la = s.indexOf('if ( ! state.firstRay && ! state.transmissiveRay ) {', s.indexOf('check if we intersect any lights')), lb = s.indexOf('if ( ! state.firstRay && ! state.transmissiveRay ) {', la + 10);
  if (la < 0 || lb < 0) throw new Error('path tracer patch: light loop not found');
  s = s.slice(0, la) + s.slice(lb);
  rep('envPdf /= lightsDenom;\n\n\t\t\t\t\t\t\t\t// and weight', 'envPdf *= gPEnv;\n\n\t\t\t\t\t\t\t\t// and weight');
  rep('float misWeight = misHeuristic( scatterRec.pdf, envPdf );', 'float misWeight = gLastBelow ? 1.0 : misHeuristic( scatterRec.pdf, envPdf );');
  rep('gl_FragColor.rgb += environmentIntensity * envColor * state.throughputColor * misWeight;', 'gl_FragColor.rgb += clampRad( environmentIntensity * envColor * state.throughputColor * misWeight );');
  rep('gl_FragColor.rgb += directLightContribution( - ray.direction, surf, state, hitPoint );', 'gl_FragColor.rgb += clampRad( directLightContribution( - ray.direction, surf, state, hitPoint ) );');
  rep('SurfaceRecord surf;\n', THIN.replace('TRANSLUCENT', () => TRANSLUCENT));
  rep('if ( material.matte && state.firstRay ) {', 'if ( false ) {');
  rep('surf = fogSurface;', 'fogSurface.frontFace = true; surf = fogSurface;');
  rep('scatterRec = bsdfSample( - ray.direction, surf );', SCATTER);
  rep('// next event estimation', TRACK);
  // Macs and phones allow 16 textures per shader. The background is the same map as the lighting, and the library's own light
  // list is always empty here (KEY_LIGHT and the bulbs are uniforms), so neither gets a slot of its own.
  rep('sampleEquirectColor( backgroundMap, sampleDir )', 'sampleEquirectColor( envMapInfo.map, sampleDir )');
  rep(/lightsDenom =\s*\([^;]*;/.exec(s)[0], 'lightsDenom = 1.0;');
  rep('uniform LightsInfo lights;', '');
  rep('gl_FragColor.rgb += ( surf.emission * state.throughputColor );', EMISSION);
  material.fragmentShader = s;
  const v = () => new THREE.Vector3();
  Object.assign(material.uniforms, {
    uKeyP: { value: v() }, uKeyN: { value: v() }, uKeyU: { value: v() }, uKeyV: { value: v() }, uKeyL: { value: v() }, uKeyR: { value: KEY_LIGHT.radius },
    uBulbN: { value: 0 }, uBulb: { value: Array.from({ length: MAX_BULBS }, () => new THREE.Vector4()) }, uBulbL: { value: Array.from({ length: MAX_BULBS }, v) },
    uPF: { value: -1 }, uPFInv: { value: new THREE.Matrix4() }, uPFSize: { value: new THREE.Vector2(FIELD.W, FIELD.L) }, uCaustic: { value: null }, uArt: { value: null }, uArtOn: { value: 0 },
    uClampDirect: { value: 80 }, uClampIndirect: { value: 10 }, uClampGlint: { value: 2.5 },
  });
}

// ---- Caustic photon map -------------------------------------------------------------------------------------------------------
// The baked map (assets/bake/playfield_caustics) seeds the static table; photons traced here add the balls. Without a bake every
// caustic is traced here, which starts blurry and sharpens as photons arrive.
const COMBINE = /* glsl */`
  varying vec2 vUv; uniform sampler2D tRGB, tM, tPhotons; uniform float uRange;
  void main() { gl_FragColor = vec4( texture2D( tRGB, vUv ).rgb * texture2D( tM, vUv ).r * uRange + texture2D( tPhotons, vUv ).rgb, 1.0 ); }`;
let bakePromise = null;
const loadBake = () => bakePromise ??= (async () => {
  const at = f => new URL('../../assets/bake/' + f, import.meta.url).href, c = (await (await fetch(at('bake.json'))).json()).caustics, L = new THREE.TextureLoader();
  const [rgb, m] = await Promise.all([L.loadAsync(at(c.rgb)), L.loadAsync(at(c.m))]);
  for (const t of [rgb, m]) { t.generateMipmaps = false; t.minFilter = THREE.LinearFilter; }
  return { rgb, m, range: c.range };
})().catch(e => { console.warn('Photo mode: no baked caustics, tracing all of them live.', e.message); bakePromise = null; return null; });

class CausticMap {
  constructor({ tracer, M, rig, inverse, level, balls, ballMat, bake }) {
    Object.assign(this, { tracer, M, rig, level, balls, ballMat, bake, w: 512, h: Math.round(512 * FIELD.L / FIELD.W), rng: new Rng(7), n: 0 });
    const n = this.w * this.h; this.grid = new Float32Array(n * 3); this.data = new Uint16Array(n * 4); this.tmp = new Float32Array(n * 3);
    const t = this.photons = new THREE.DataTexture(this.data, this.w, this.h, THREE.RGBAFormat, THREE.HalfFloatType);
    t.minFilter = t.magFilter = THREE.LinearFilter; t.name = 'photonCaustics';
    this.rt = target('photoCaustics'); this.rt.setSize(1024, Math.round(1024 * FIELD.L / FIELD.W)); this.texture = this.rt.texture;
    const black = this.black = new THREE.DataTexture(new Uint8Array(4), 1, 1); black.needsUpdate = true;
    this.pass = new Fullscreen('photoCaustics', COMBINE, { tRGB: { value: bake?.rgb ?? black }, tM: { value: bake?.m ?? black }, uRange: { value: bake?.range ?? 0 }, tPhotons: { value: t } });
    this.lights = [rig.key, ...(level > 0 ? rig.bulbs.map(b => ({ p: b.p, radius: b.radius, radiance: b.intensity.map(v => v * level / (Math.PI * b.radius ** 2)) })) : [])];
    this.done = bake ? 1.5e6 * balls.length : 2.5e7;
    const e = inverse.elements, { w, h, grid } = this, k0 = w * h / (FIELD.W * FIELD.L);
    this.splat = (x, y, z, r, g, b) => {
      const fx = ((e[0] * x + e[4] * y + e[8] * z + e[12]) / FIELD.W + 0.5) * w - 0.5, fy = (0.5 - (e[2] * x + e[6] * y + e[10] * z + e[14]) / FIELD.L) * h - 0.5;
      const x0 = Math.floor(fx), y0 = Math.floor(fy), ax = fx - x0, ay = fy - y0;
      if (x0 < 0 || y0 < 0 || x0 >= w - 1 || y0 >= h - 1) return;
      for (let j = 0; j < 2; j++) for (let i = 0; i < 2; i++) { const k = (i ? ax : 1 - ax) * (j ? ay : 1 - ay) * k0, o = ((y0 + j) * w + x0 + i) * 3; grid[o] += r * k; grid[o + 1] += g * k; grid[o + 2] += b * k; }
    };
  }
  shoot(ms) {
    const end = performance.now() + ms, { tracer, M, rig, rng, splat } = this;
    while (this.n < this.done) {        // one round keeps the light shares fixed, so the grid only needs dividing by the round count
      if (this.bake) for (const b of this.balls) this.lights.forEach((l, i) => photonsAtBall(tracer, M, l, b, this.ballMat, i ? 60 : 600, i ? 60 : 600, rng, splat));
      else { photonsFromKey(tracer, M, rig.key, 1500, 1500, rng, splat); if (this.level > 0) for (const b of rig.bulbs) photonsFromBulb(tracer, M, { ...b, flux: b.flux.map(v => v * this.level) }, 80, 80, rng, splat); }
      this.rounds = (this.rounds ?? 0) + 1; this.n += this.bake ? 1000 * this.balls.length : 2100;
      if (performance.now() > end) break;
    }
  }
  upload(renderer) {
    const { w, h, tmp, data, grid, n } = this, r = this.bake ? (n > 4e5 * this.balls.length ? 1 : 2) : n > 8e6 ? 1 : n > 2e6 ? 2 : n > 5e5 ? 3 : 5, k = 1 / (this.rounds || 1), len = w * h * 3;
    const a = new Float32Array(len); for (let i = 0; i < len; i++) a[i] = grid[i] * k;
    for (let pass = 0; pass < 2; pass++) for (const [d, max, other, ostride] of [[3, w, h, w], [3 * w, h, w, 1]]) {
      const inv = 1 / (2 * r + 1);
      for (let o = 0; o < other; o++) for (let c = 0; c < 3; c++) {
        const s = o * ostride * 3 + c; let q = 0;
        for (let i = -r; i <= r; i++) q += a[s + Math.min(max - 1, Math.max(0, i)) * d];
        for (let i = 0; i < max; i++) { tmp[s + i * d] = q * inv; q += a[s + Math.min(max - 1, i + r + 1) * d] - a[s + Math.max(0, i - r) * d]; }
      }
      a.set(tmp);
    }
    for (let i = 0, m = w * h; i < m; i++) { for (let c = 0; c < 3; c++) data[i * 4 + c] = THREE.DataUtils.toHalfFloat(Math.max(0, Math.min(1000, a[i * 3 + c]))); data[i * 4 + 3] = 15360; }
    this.photons.needsUpdate = true; this.combine(renderer);
  }
  combine(renderer, on = true) {
    const old = renderer.getRenderTarget(); this.pass.u.uRange.value = on ? this.bake?.range ?? 0 : 0;
    if (!on) { this.data.fill(0); this.photons.needsUpdate = true; }
    this.pass.render(renderer, this.rt); renderer.setRenderTarget(old);
  }
  dispose() { this.photons.dispose(); this.black.dispose(); this.rt.dispose(); this.pass.dispose(); this.bake?.rgb.dispose(); this.bake?.m.dispose(); }
}

// ---- Final image: firefly repair, sample aware denoise, bloom, lens, tone mapping, grade, grain ---------------------------------
const RESOLVE = /* glsl */`
  varying vec2 vUv; uniform sampler2D tSrc; uniform vec2 uPx; uniform float uStrength, uDenoise;
  vec3 at( vec2 o ) { return max( texture2D( tSrc, vUv + o * uPx ).rgb, 0.0 ); }
  float key( vec3 c ) { return log2( 0.02 + dot( c, vec3( 0.2126, 0.7152, 0.0722 ) ) ); }
  void main() {
    vec3 c = at( vec2( 0.0 ) ); vec3 first = vec3( 0.0 ), second = vec3( 0.0 ); float g = 0.0;
    for ( int y = - 1; y <= 1; y ++ ) for ( int x = - 1; x <= 1; x ++ ) { if ( x == 0 && y == 0 ) continue; vec3 q = at( vec2( x, y ) ); second = max( second, min( first, q ) ); first = max( first, q ); g += key( q ); }
    c = min( c, second * 1.5 + 0.02 );                               // isolated spikes only: a real highlight has bright neighbours
    float s = uStrength * uDenoise;
    if ( s > 0.01 ) {
      float kc = ( g + key( c ) ) / 9.0, sum = 1.0; vec3 acc = c;
      for ( int i = 1; i < 28; i ++ ) {
        float r = sqrt( float( i ) / 28.0 ) * ( 1.0 + 4.0 * s ), a = float( i ) * 2.39996; vec3 q = min( at( vec2( cos( a ), sin( a ) ) * r ), first * 1.2 + 0.02 );
        float d = ( key( q ) - kc ) / ( 0.12 + 0.9 * s ), w = exp( - d * d - r * r / ( 2.0 + 14.0 * s * s ) ); acc += q * w; sum += w;
      }
      c = acc / sum;
    }
    gl_FragColor = vec4( c, 1.0 );
  }`;
const DOWN = /* glsl */`
  varying vec2 vUv; uniform sampler2D tSrc; uniform vec2 uPx; uniform float uFirst;
  vec3 t( float x, float y ) { vec3 c = texture2D( tSrc, vUv + vec2( x, y ) * uPx ).rgb; return uFirst > 0.5 ? c / ( 1.0 + max( c.r, max( c.g, c.b ) ) * 0.02 ) : c; }
  void main() {
    vec3 c = t( 0., 0. ) * 0.125 + ( t( - 1., - 1. ) + t( 1., - 1. ) + t( - 1., 1. ) + t( 1., 1. ) ) * 0.125
      + ( t( - 2., - 2. ) + t( 2., - 2. ) + t( - 2., 2. ) + t( 2., 2. ) ) * 0.03125 + ( t( 0., - 2. ) + t( - 2., 0. ) + t( 2., 0. ) + t( 0., 2. ) ) * 0.0625;
    gl_FragColor = vec4( c, 1.0 );
  }`;
const UP = /* glsl */`
  varying vec2 vUv; uniform sampler2D tSrc, tBase; uniform vec2 uPx; uniform float uMix;
  vec3 t( float x, float y ) { return texture2D( tSrc, vUv + vec2( x, y ) * uPx ).rgb; }
  void main() {
    vec3 c = t( 0., 0. ) * 0.25 + ( t( 1., 0. ) + t( - 1., 0. ) + t( 0., 1. ) + t( 0., - 1. ) ) * 0.125 + ( t( 1., 1. ) + t( - 1., 1. ) + t( 1., - 1. ) + t( - 1., - 1. ) ) * 0.0625;
    gl_FragColor = vec4( mix( texture2D( tBase, vUv ).rgb, c, uMix ), 1.0 );
  }`;
const FINAL = /* glsl */`
  precision highp sampler3D;
  varying vec2 vUv; uniform sampler2D tSrc, tBloom; uniform sampler3D tLUT; uniform vec2 uRes;
  uniform float uExposure, uBloom, uVignette, uCA, uGrain, uSeed;
  #define saturate( a ) clamp( a, 0.0, 1.0 )
  uniform float toneMappingExposure;
  float hash( vec3 p ) { p = fract( p * vec3( 0.1031, 0.1030, 0.0973 ) ); p += dot( p, p.yzx + 33.33 ); return fract( ( p.x + p.y ) * p.z ); }
  AGX
  void main() {
    vec2 q = vUv - 0.5; float aspect = uRes.x / uRes.y; vec2 v = q * vec2( aspect, 1.0 ) / length( vec2( aspect, 1.0 ) ) * 2.0; float r2 = dot( v, v ); vec2 ca = q * r2 * uCA;
    vec3 c = vec3( texture2D( tSrc, vUv - ca ).r, texture2D( tSrc, vUv ).g, texture2D( tSrc, vUv + ca ).b );
    vec3 b = vec3( texture2D( tBloom, vUv - ca ).r, texture2D( tBloom, vUv ).g, texture2D( tBloom, vUv + ca ).b );
    c = mix( c, b, uBloom );
    float f = 1.0 / ( 1.0 + r2 * 0.36 * uVignette ); c *= f * f;    // cos^4 falloff
    c = AgXToneMapping( c * uExposure );
    c = mix( 1.055 * pow( max( c, 0.0 ), vec3( 1.0 / 2.4 ) ) - 0.055, c * 12.92, vec3( lessThan( c, vec3( 0.0031308 ) ) ) );
    c = texture( tLUT, c * ( 31.0 / 32.0 ) + 0.5 / 32.0 ).rgb;
    float n = hash( vec3( gl_FragCoord.xy, uSeed ) ) + hash( vec3( gl_FragCoord.yx + 71.7, uSeed ) ) - 1.0, l = dot( c, vec3( 0.2126, 0.7152, 0.0722 ) );
    c += n * uGrain * ( 0.35 + 2.6 * l * ( 1.0 - l ) ) + ( hash( vec3( gl_FragCoord.xy, 9.0 ) ) - 0.5 ) / 255.0;
    gl_FragColor = vec4( c, 1.0 );
  }`;

class Composite {
  constructor() {
    const agx = THREE.ShaderChunk.tonemapping_pars_fragment, u = (o) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, { value: v }]));
    const a = agx.indexOf('const mat3 LINEAR_REC2020_TO_LINEAR_SRGB'), b = agx.indexOf('vec3 NeutralToneMapping');
    this.lut = createGradeLUT();
    this.resolve = new Fullscreen('photoResolve', RESOLVE, u({ tSrc: null, uPx: new THREE.Vector2(), uStrength: 0, uDenoise: 1 }));
    this.down = new Fullscreen('photoDown', DOWN, u({ tSrc: null, uPx: new THREE.Vector2(), uFirst: 0 }));
    this.up = new Fullscreen('photoUp', UP, u({ tSrc: null, tBase: null, uPx: new THREE.Vector2(), uMix: 0.6 }));
    this.final = new Fullscreen('photoFinal', FINAL.replace('AGX', () => agx.slice(a, b)), u({ tSrc: null, tBloom: null, tLUT: this.lut, uRes: new THREE.Vector2(), uExposure: 1, uBloom: 0.06, uVignette: 0.25, uCA: 0.006, uGrain: 0.02, uSeed: 0, toneMappingExposure: 1 }));
    this.hdr = target('photoHDR'); this.mips = Array.from({ length: 6 }, (_, i) => target(`photoBloom${i}`)); this.ups = Array.from({ length: 5 }, (_, i) => target(`photoBloomUp${i}`));
  }
  setSize(w, h) {
    this.hdr.setSize(w, h);
    this.mips.forEach((m, i) => { const s = 2 ** (i + 1), a = Math.max(1, Math.round(w / s)), b = Math.max(1, Math.round(h / s)); m.setSize(a, b); this.ups[i]?.setSize(a, b); });
  }
  render(renderer, src, samples, S) {
    const { resolve, down, up, final, hdr, mips, ups } = this;
    resolve.u.tSrc.value = src; resolve.u.uPx.value.set(1 / src.image.width, 1 / src.image.height); resolve.u.uStrength.value = Math.min(1, 3.2 / Math.sqrt(Math.max(1, samples))); resolve.u.uDenoise.value = S.denoise;
    resolve.render(renderer, hdr);
    let prev = hdr;
    mips.forEach((m, i) => { down.u.tSrc.value = prev.texture; down.u.uPx.value.set(1 / prev.width, 1 / prev.height); down.u.uFirst.value = i === 0 ? 1 : 0; down.render(renderer, m); prev = m; });
    for (let i = ups.length - 1; i >= 0; i--) { up.u.tSrc.value = prev.texture; up.u.tBase.value = mips[i].texture; up.u.uPx.value.set(1 / prev.width, 1 / prev.height); up.render(renderer, ups[i]); prev = ups[i]; }
    const f = final.u; f.tSrc.value = hdr.texture; f.tBloom.value = prev.texture; renderer.getDrawingBufferSize(f.uRes.value);
    f.uExposure.value = S.exposure; f.uBloom.value = S.bloom; f.uVignette.value = S.vignette; f.uCA.value = S.chromaticAberration; f.uGrain.value = S.grain; f.uSeed.value = Math.floor(performance.now() / 42) % 997;
    final.render(renderer, null);
  }
  dispose() { this.lut.dispose(); for (const p of [this.resolve, this.down, this.up, this.final]) p.dispose(); for (const t of [this.hdr, ...this.mips, ...this.ups]) t.dispose(); }
}

// ---- Scene conversion ---------------------------------------------------------------------------------------------------------
const isBulb = m => /^(bulb|filament)/.test(m.name ?? '');

function convertScene({ scene, table, mats, fog, isLiveBulb }) {
  const out = new THREE.Scene(), owned = [], cache = new Map(), bulbKey = mats?.bulb;
  const own = o => { owned.push(o); return o; };
  const convert = (m, playfield, mesh) => {
    const id = m.uuid + (playfield ? 'p' : ''); if (cache.has(id)) return cache.get(id);
    let p; const envelope = m === bulbKey || m.name === 'bulb';
    if (envelope) p = own(new THREE.MeshPhysicalMaterial({ name: 'photoBulb', color: '#000000', roughness: 1, emissive: '#ffffff', emissiveIntensity: 1 }));
    else {
      p = mats?.forPhoto ? mats.forPhoto(m) : m.clone();
      if (p === m) p = m.clone();
      own(p);
      if ('anisotropy' in p && p.anisotropy > 0) {              // no anisotropic lobe in the path tracer: match the average width
        const a = p.anisotropy, al = p.roughness ** 2, at = al + (1 - al) * a * a; p.roughness = Math.min(1, Math.sqrt(Math.sqrt(al * at))); p.anisotropy = 0;
      }
      for (const k of ['lightMap', 'aoMap', 'anisotropyMap', 'displacementMap', 'bumpMap', 'envMap', 'thicknessMap']) if (p[k]) p[k] = null;   // unused by the tracer: do not spend array layers on them
      if (p.emissiveIntensity < 0) p.emissiveIntensity = 0;
      const sss = m.userData?.ext?.sss;
      if (m === mats?.glass || m.name === 'glass') { p.thickness = 0; p.attenuationDistance = Infinity; p.roughness = 0; }        // flat window: handled as an exact thin sheet
      else if (sss || (p.transmission > 0 && p.transmission < 0.9)) {      // translucent: `matte` marks it for the volume branch in the shader
        p.matte = true; p.transmission = 0; p.transmissionMap = null; p.attenuationDistance = Math.max(4e-4, Math.min(sss?.[1] ?? p.attenuationDistance / 2, (sss?.[0] ?? 0.003) * 0.6));
        const c = p.color, k = 0.96 / Math.max(c.r, c.g, c.b, 1e-3); p.attenuationColor.setRGB(...[c.r, c.g, c.b].map(x => Math.max(0.04, x * k)));
      }
    }
    p.userData = { ...p.userData, photoBulb: envelope, photoBall: mesh.name === 'ball' }; if (mesh.castShadow === false && envelope) p.castShadow = false;
    cache.set(id, p); return p;
  };
  const im = new THREE.Matrix4(); let pfMat = null, art = null, tris = 0;
  scene.traverseVisible(o => {
    if (!o.isMesh || o.userData.noPhoto || !o.geometry?.attributes.position) return;
    for (let q = o; q; q = q.parent) if (q.userData.noPhoto) return;
    const list = Array.isArray(o.material) ? o.material : [o.material];
    if (list.some(m => m.name === 'filament' || !m.isMaterial || m.isShaderMaterial || m.visible === false)) return;     // the coil sits inside the frosted emitter
    const surface = o.name === 'playfieldSurface', material = list.map(m => convert(m, surface, o)); if (surface) { pfMat = material[0]; art = pfMat.map ?? null; pfMat.map = null; }
    // the tracer has no displacement: move real vertices instead, and swap the ball for its high resolution model
    let geometry = o.geometry; const relief = list.find(m => (m.displacementMap || m.tmFull?.displacementMap) && m.displacementScale);      // tmFull: maps parked by the light tiers
    if (o.name === 'ball') { try { geometry = ballGeometry('photo', mats.ballHeight); } catch { /* keep the play mesh */ } }
    else if (relief && mats?.bakeDisplacement) { const id = o.geometry.uuid + relief.uuid; if (!cache.has(id)) { const g = mats.bakeDisplacement(o.geometry, relief); if (g !== o.geometry) own(g); cache.set(id, g); } geometry = cache.get(id); }
    const vc = geometry.attributes.color;
    if (vc && vc.itemSize !== 4) {                              // the merged buffer holds rgba
      const id = geometry.uuid + 'rgba'; if (!cache.has(id)) { const g = own(new THREE.BufferGeometry()), a = new Float32Array(vc.count * 4); for (let i = 0; i < vc.count; i++) a.set([vc.getX(i), vc.getY(i), vc.getZ(i), 1], i * 4); for (const [k, v] of Object.entries(geometry.attributes)) g.setAttribute(k, k === 'color' ? new THREE.BufferAttribute(a, 4) : v); g.setIndex(geometry.index); g.groups = geometry.groups; cache.set(id, g); }
      geometry = cache.get(id);
    }
    for (let i = 0, n = o.isInstancedMesh ? o.count : 1; i < n; i++) {
      const m = new THREE.Mesh(geometry, material.length > 1 ? material : material[0]); m.name = o.name; m.matrixAutoUpdate = false; m.matrix.copy(o.matrixWorld);
      if (o.isInstancedMesh) { o.getMatrixAt(i, im); m.matrix.multiply(im); }
      out.add(m); tris += (geometry.index?.count ?? geometry.attributes.position.count) / 3;
    }
  });
  if (fog > 0) {
    const g = own(new THREE.BoxGeometry(1.0, 0.62, 1.5)), m = own(new FogVolumeMaterial({ color: '#dfe9ea', opacity: fog })); m.name = 'photoFog';
    const b = new THREE.Mesh(g, m); b.position.set(0, 0.20, 0); b.name = 'photoFog'; out.add(b);
  }
  out.environment = scene.environment?.isTexture ? scene.environment : null;
  return { scene: out, owned, pfMat, art, tris };
}

const linear = c => new THREE.Color(c).toArray();

// values, look, settings: the live objects owned by photo.js, which calls changed(key) after every edit.
export function createTracer({ renderer, mats, envMap = null, values, look, settings }) {
  let S = null, size = { w: 1, h: 1, dpr: 1 }, dirty = false;
  const RESTART = { fStop: 'camera', focus: 'camera', blades: 'camera', bounces: 'camera', resolution: 'size', fog: 'scene', photonCaustics: 'light' };
  const changed = k => { if (S) { S.stale.add(RESTART[k] ?? 'look'); dirty = true; } };

  function supported() {
    const x = renderer.extensions;
    if (!x.has('EXT_color_buffer_float')) return 'Float render targets are not available on this GPU.';
    if (renderer.capabilities.maxTextures < 16) return 'This GPU exposes too few texture units.';
    if (renderer.getContext().isContextLost()) return 'The graphics context was lost.';
    return null;
  }

  // Environment: the renderer may hold a PMREM (cube uv) in scene.environment, which cannot be importance sampled.
  function findEnv(scene) {
    const usable = t => t?.isTexture && t.image?.data && t.mapping !== THREE.CubeUVReflectionMapping;
    return [envMap, scene.userData.envMap, scene.environment, scene.background].find(usable) ?? null;
  }

  function focusDistance(camera) {
    const f = values.focus, dir = camera.getWorldDirection(new THREE.Vector3()), eye = camera.getWorldPosition(new THREE.Vector3());
    if (typeof f === 'number' && f > 0) return f;
    const depth = p => Math.max(camera.near, p.clone().sub(eye).dot(dir));
    if (f?.isVector3) return depth(f);
    if (S.balls.length) {     // nearest ball that is on screen
      const c = S.balls.map(p => ({ p, d: depth(p), n: p.clone().project(camera) })), v = c.filter(q => Math.abs(q.n.x) < 1 && Math.abs(q.n.y) < 1);
      if (v.length) return v.sort((a, b) => a.d - b.d)[0].d;
    }
    S.tracer.cast(eye.x, eye.y, eye.z, dir.x, dir.y, dir.z, 1e-4, 1e4, false);
    return S.tracer.id >= 0 ? S.tracer.t : 1.4;
  }

  function applyCamera() {
    const c = S.source, p = S.camera;
    THREE.PerspectiveCamera.prototype.copy.call(p, c, false);
    c.matrixWorld.decompose(p.position, p.quaternion, p.scale); p.updateMatrixWorld(true);
    p.fStop = Math.max(0.7, values.fStop); p.apertureBlades = values.blades; p.apertureRotation = 0.3; p.focusDistance = focusDistance(p) - p.near;   // rays start on the near plane
    S.material.bounces = values.bounces; S.material.transmissiveBounces = 12;
    S.full.setCamera(p); S.low.setCamera(p);
  }

  function applyLights() {
    const { rig, material: m } = S, k = rig.key, u = m.uniforms;
    u.uKeyP.value.fromArray(k.p); u.uKeyN.value.fromArray(k.n); u.uKeyU.value.fromArray(k.u); u.uKeyV.value.fromArray(k.v); u.uKeyL.value.fromArray(k.radiance); u.uKeyR.value = k.radius;
    const n = S.gi > 0.001 ? Math.min(MAX_BULBS, rig.bulbs.length) : 0; u.uBulbN.value = n;
    for (let i = 0; i < n; i++) { const b = rig.bulbs[i], a = Math.PI * b.radius ** 2; u.uBulb.value[i].set(...b.p, b.radius); u.uBulbL.value[i].fromArray(b.intensity.map(v => v * S.gi / a)); }
  }

  function applySize() {
    const max = 1.5e6 * values.resolution, W = size.w * size.dpr, H = size.h * size.dpr, k = Math.min(1, Math.sqrt(max / (W * H))) * Math.min(1, values.resolution);
    const w = Math.max(16, Math.round(W * k)), h = Math.max(16, Math.round(H * k)), q = Math.min(0.5, Math.sqrt(90000 / (w * h)));
    S.full.setSize(w, h); S.low.setSize(Math.max(8, Math.round(w * q)), Math.max(8, Math.round(h * q))); S.composite.setSize(w, h); S.px = w * h;
  }

  function restart() { S.full.reset(); S.low.reset(); S.shown = -1; S.last = 0; S.started = performance.now(); }

  function build(source) {
    const { scene, table } = source;
    const conv = convertScene({ scene, table, mats, fog: values.fog });
    conv.scene.updateMatrixWorld(true);
    const gen = new PathTracingSceneGenerator(conv.scene);
    gen.bvhOptions = { strategy: conv.tris < 120000 ? SAH : CENTER, maxDepth: 48 };
    return { conv, gen };
  }

  // Everything derived from geometry and materials. Yields to the page between the heavy steps.
  async function load(source, onProgress, token) {
    const alive = () => { if (S !== token) throw new Error('Photo mode was closed while loading.'); };
    onProgress(0.05, 'Freezing the scene'); await tick(); await tick(); alive();
    source.table.toPhoto?.(); source.scene.updateMatrixWorld(true);       // full resolution model; exit() switches back
    const { conv, gen } = build(source);
    onProgress(0.15, `Building the ray structure for ${Math.round(conv.tris / 1000)}k triangles`); await tick(); alive();
    const res = gen.generate(), g = res.geometry;
    S.conv?.owned.forEach(o => o.dispose()); S.gen?.geometry.dispose();
    S.conv = conv; S.gen = gen;
    const m = S.material;
    onProgress(0.55, 'Uploading geometry'); await tick(); alive();
    m.bvh.updateFrom(res.bvh);
    m.attributesArray.updateFrom(g.attributes.normal, g.attributes.tangent, g.attributes.uv, g.attributes.color);
    m.materialIndexAttribute.updateFrom(g.attributes.materialIndex);

    // rig: bulbs where the table actually mounted them, at the current lamp level
    const pf = source.table.playfield, inv = pf.matrixWorld.clone().invert();
    const fil = new Set(); source.scene.traverse(o => { if (o.material?.name === 'filament') fil.add(o.material); });
    const level = [...fil][0]; S.gi = source.table.giLevel ?? (level ? Math.min(1, level.emissiveIntensity / 60) : 1);
    S.rig = buildRig({ KEY_LIGHT, bulbs: GI_BULBS.map((b, i) => ({ ...b, ...(source.table.giPositions?.[i] ?? {}) })), bulbRadius: BULB_RADIUS, bulbIntensity, linear, field: FIELD, matrix: pf.matrixWorld.elements });
    for (const q of res.materials) if (q.userData.photoBulb) { q.emissive.setRGB(...S.rig.bulbs[0].intensity); q.emissiveIntensity = -S.gi / (Math.PI * BULB_RADIUS ** 2); if (!S.gi) { q.emissiveIntensity = 0; q.color.set('#d8d2c6'); } }

    // textures share one array: pick the largest common size that fits the budget
    const tex = []; for (const q of res.materials) for (const k in q) { const t = q[k]; if (t?.isTexture && !tex.some(o => o.source === t.source && o.colorSpace === t.colorSpace)) tex.push(t); }
    tex.sort((a, b) => (a.uuid < b.uuid ? 1 : a.uuid > b.uuid ? -1 : 0));
    const largest = tex.reduce((v, t) => Math.max(v, t.image?.width ?? 0, t.image?.height ?? 0), 256); let px = Math.min(2048, renderer.capabilities.maxTextureSize, 2 ** Math.ceil(Math.log2(largest)));
    while (px > 256 && px * px * 4 * tex.length > TEXTURE_BUDGET) px /= 2;
    onProgress(0.65, `Gathering ${tex.length} material maps at ${px}px`); await tick(); alive();
    // The library keeps its array render target private, so note it as it is bound: exit() has to free it (up to 320 MB).
    const bind = renderer.setRenderTarget; renderer.setRenderTarget = function (t, ...rest) { if (t?.texture === m.textures) S.array = t; return bind.call(this, t, ...rest); };
    try { m.textures.setTextures(renderer, tex, px, px); } finally { renderer.setRenderTarget = bind; }
    m.materials.updateFrom(res.materials, tex);
    m.uniforms.uPF.value = res.materials.indexOf(conv.pfMat); m.uniforms.uPFInv.value.copy(inv); m.uniforms.uArt.value = conv.art; m.uniforms.uArtOn.value = conv.art ? 1 : 0;

    const env = findEnv(source.scene);
    m.environmentIntensity = env ? ENV_LIGHT.intensity : 0;
    if (env && S.env !== env) { m.envMapInfo.updateFrom(env); S.env = env; }
    const rot = new THREE.Euler(0, ENV_LIGHT.rotationY, 0); m.environmentRotation.makeRotationFromEuler(rot).invert();
    m.backgroundMap = env; m.backgroundAlpha = 1; m.backgroundBlur = 0.32; m.backgroundIntensity = ENV_LIGHT.intensity * 0.55; m.backgroundRotation.copy(m.environmentRotation);

    // CPU copy for photons and focus picking
    onProgress(0.75, 'Tracing caustic photons'); await tick(); alive();
    const idx = g.index.array, count = idx.length / 3, mi = g.attributes.materialIndex.array, order = res.bvh._indirectBuffer;
    const flat = flattenTriangles({ order, count, corner: (t, k) => idx[t * 3 + k], position: g.attributes.position.array, normal: g.attributes.normal.array, triMat: t => mi[idx[t * 3]] });
    const M = new Float32Array(res.materials.length * MAT_STRIDE);
    res.materials.forEach((q, i) => {
      const a = q.attenuationColor, d = q.attenuationDistance, o = i * MAT_STRIDE;
      const kind = q === conv.pfMat ? KIND.RECEIVER : q.isFogVolumeMaterial ? KIND.GLASS : q.transmission > 0.5 && q.roughness < 0.3 ? KIND.GLASS : q.metalness > 0.5 ? KIND.METAL : KIND.DIFFUSE;
      const thin = kind === KIND.GLASS && !(q.thickness > 0) && !Number.isFinite(d);
      M.set([kind, q.isFogVolumeMaterial || thin ? 0 : q.roughness, q.isFogVolumeMaterial || thin ? 1.0001 : q.ior ?? 1.5, ...q.color.toArray(), Math.max(1e-3, a?.r ?? 1), Math.max(1e-3, a?.g ?? 1), Math.max(1e-3, a?.b ?? 1), Number.isFinite(d) ? d : 0, 0, q.transmission ?? 0], o);
    });
    S.tracer = new Tracer({ nodes: res.bvh._roots[0], ...flat });
    S.balls = []; source.scene.traverseVisible(o => { if (o.isMesh && (o.userData.ball || /^ball/i.test(o.name)) && !o.userData.noPhoto) S.balls.push(o.getWorldPosition(new THREE.Vector3())); });
    const ballMat = res.materials.findIndex(q => q.userData.photoBall), bake = await loadBake(); alive();
    S.caustics?.dispose(); S.caustics = new CausticMap({ tracer: S.tracer, M, rig: S.rig, inverse: inv, level: S.gi, balls: S.balls.map(b => ({ p: b.toArray(), r: BALL.r })), ballMat, bake });
    if (values.photonCaustics) { for (let i = 0; i < 12; i++) { S.caustics.shoot(30); await tick(); alive(); } S.caustics.upload(renderer); } else S.caustics.combine(renderer, false);
    m.uniforms.uCaustic.value = S.caustics.texture;
    applyLights(); applyCamera(); applySize(); restart();
  }

  async function enter({ scene, camera, table, onProgress = () => {} }) {
    exit();
    const why = supported(); if (why) throw new Error(why);
    const token = S = { source: camera, src: { scene, camera, table }, camera: new PhysicalCamera(), stale: new Set(), balls: [], error: null, state: { target: renderer.getRenderTarget(), auto: renderer.autoClear, tone: renderer.toneMapping, onError: renderer.debug.onShaderError } };
    try {
      renderer.debug.onShaderError = (gl, program, vs, fs) => { token.error = (gl.getShaderInfoLog(fs) || gl.getProgramInfoLog(program) || 'shader link failure').slice(0, 1500); };
      scene.updateMatrixWorld(true); camera.updateMatrixWorld(true);
      S.full = new PathTracingRenderer(renderer); S.low = new PathTracingRenderer(renderer);
      S.material = S.full.material; patchShader(S.material);
      const spare = S.low.material; S.low.material = S.material; S.spare = spare;
      S.material.filterGlossyFactor = 0.03;
      S.composite = new Composite();
      const blend = renderer.extensions.has('EXT_float_blend'); S.full.alpha = S.low.alpha = !blend;
      S.full.tiles.set(4, 4); S.low.tiles.set(1, 1);       // small slices first: sample() grows them on a fast GPU
      await load(S.src, onProgress, token);
      onProgress(0.9, 'Compiling the path tracer');
      S.material.onBeforeRender(); S.material.needsUpdate = true;
      const t0 = performance.now();
      while (S.full.isCompiling || S.low.isCompiling) { await new Promise(r => setTimeout(r, 30)); if (S !== token) throw new Error('Photo mode was closed while loading.'); if (performance.now() - t0 > 180000) throw new Error('Compiling the path tracer took too long.'); }
      S.low.update();                                             // first tiny frame proves that the program links and runs
      if (S.error) throw new Error(S.error);
      restart(); onProgress(1, 'Path tracing');
    } catch (e) { if (S === token) exit(); throw e; }
  }

  function refresh() {
    const st = S.stale; dirty = false; if (!st.size) return;
    if (st.has('scene')) {
      st.clear(); const token = S; S.busy = true;
      load(S.src, () => {}, token).catch(e => { if (S === token) S.error = e.message; }).finally(() => { if (S === token) S.busy = false; });
      return;
    }
    if (st.has('light')) values.photonCaustics ? S.caustics.upload(renderer) : S.caustics.combine(renderer, false);
    if (st.has('camera')) applyCamera(); if (st.has('size')) applySize();
    if (st.size > 1 || !st.has('look')) restart(); else S.shown = -1;
    st.clear();
  }

  // One slice of work per animation frame. Tile count follows the measured frame time so the page stays responsive.
  function sample() {
    if (!S?.full) return { samples: 0, target: values.target, done: false };
    if (S.error) return { samples: Math.floor(S.full.samples), error: S.error };
    if (dirty) refresh();
    const info = () => ({ samples: Math.floor(S.full.samples + 1e-4), target: values.target, done: S.full.samples >= values.target, seconds: (performance.now() - S.started) / 1000, photons: S.caustics?.n ?? 0, width: S.full._primaryTarget.width, height: S.full._primaryTarget.height });
    if (S.busy || S.full.isCompiling) return { ...info(), preparing: true };
    const now = performance.now(), dt = S.last ? now - S.last : 33; S.last = now;
    const { full, low } = S;
    if (full.samples < values.target) {
      if (low.samples < 6 && full.samples === 0) low.update();
      else {
        const whole = Math.abs(full.samples - Math.round(full.samples)) < 1e-6, t = full.tiles;
        S.slow = (S.slow ?? dt) * 0.8 + dt * 0.2;
        if (whole) { if (S.slow > 70 && t.x < 8) { t.x++; t.y++; S.slow = 40; } else if (S.slow < 22 && t.x > 1) { t.x--; t.y--; } }
        full.update();
      }
      if (values.photonCaustics && S.caustics.n < S.caustics.done) {
        S.caustics.shoot(5); S.uploadAt ??= S.caustics.n * 1.8;
        if (S.caustics.n > S.uploadAt || S.caustics.n >= S.caustics.done) { S.caustics.upload(renderer); S.uploadAt = S.caustics.n * 1.8; }
      }
    }
    const ready = full.samples >= 1 - 1e-6, src = ready ? full : low, stamp = src.samples + (ready ? 1e6 : 0);
    if (stamp !== S.shown && low.samples >= 1) { S.shown = stamp; S.composite.render(renderer, src.target.texture, src.samples, look); renderer.setRenderTarget(null); }
    return info();
  }

  function exit() {
    const s = S; S = null; dirty = false; if (!s) return;
    for (const r of [s.full, s.low]) r?.dispose();
    for (const m of [s.material, s.spare]) if (m) {
      for (const u of Object.values(m.uniforms)) { const v = u.value; if (v && v !== s.env && v !== s.conv?.art && typeof v.dispose === 'function') v.dispose(); }
      m.lights?.tex?.dispose(); m.dispose();
    }
    s.array?.dispose(); s.composite?.dispose(); s.caustics?.dispose(); s.gen?.geometry.dispose(); s.conv?.owned.forEach(o => o.dispose());
    s.src.table.toPlay?.();
    renderer.setRenderTarget(s.state.target); renderer.autoClear = s.state.auto; renderer.toneMapping = s.state.tone; renderer.debug.onShaderError = s.state.onError;
  }

  return {
    enter, sample, exit, changed,
    setSize(w, h, dpr = 1) { size = { w, h, dpr }; if (S?.composite && S.px) { applyCamera(); applySize(); restart(); } },
    // Focus on whatever is under normalized device coordinates (-1..1, y up). Returns the distance or null.
    pick(x, y) {
      if (!S?.tracer) return null;
      const c = S.camera, o = c.getWorldPosition(new THREE.Vector3()), d = new THREE.Vector3(x, y, 0.5).unproject(c).sub(o).normalize();
      if (!S.tracer.cast(o.x, o.y, o.z, d.x, d.y, d.z, 0.02, 1e4, false)) return null;
      settings.focus = o.addScaledVector(d, S.tracer.t); return S.tracer.t;
    },
    capture(type = 'image/png', q) { if (!S) return null; S.composite.render(renderer, S.full.target.texture, S.full.samples, look); return renderer.domElement.toDataURL(type, q); },
  };
}
