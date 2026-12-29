// Material library. Metric scale; every entry is a MeshPhysicalMaterial, so the rasteriser and the path tracer read the same parameters.
// TableMaterial adds what three lacks (subsurface scattering, baked irradiance, thin clear solids, radial brushing, edge wear) through
// userData.ext, which is plain data: clone() keeps it, and patches chained onto onBeforeCompile still work.
import * as THREE from 'three';
import { BALL, FIELD, PALETTE } from '../config.js';
import { loadTextures, UV_M } from './textures.js';

// Turned groove round the ball: half width of the floor and of the mouth (chamfer between them), depth. Metres.
export const GROOVE = { floor: 0.00050, edge: 0.00085, depth: 0.00032 };

// `flat` replaces the colour when there are no textures. Metal colours are linear F0 triples.
// ext.sss = [part thickness, mean free path (m), wrap, strength]; ext.clear = [thickness, absorption distance (m), haze]; photo = overrides for the path tracer.
const SPEC = {
  playfield: { color: '#ffffff', flat: '#8c7a62', roughness: 0.5, clearcoat: 1, clearcoatRoughness: 0.34, ior: 1.5 },
  wood: { color: '#8c6a50', flat: '#6d5038', roughness: 0.5, clearcoat: 0.65, clearcoatRoughness: 0.22, ior: 1.5, ext: { edge: ['#d9b98c', 0.45] } },
  cabinet: { color: PALETTE.petrol, roughness: 0.42, clearcoat: 1, clearcoatRoughness: 0.12, ior: 1.5, ext: { edge: ['#8a7a62', 0.6] } },
  brushedSteel: { color: [0.669, 0.637, 0.598], roughness: 0.32, metalness: 1, anisotropy: 0.85, photo: { normalScale: 2.6 } },
  turnedSteel: { color: [0.669, 0.637, 0.598], roughness: 0.24, metalness: 1, anisotropy: 0.9, ext: { radial: true } },
  chrome: { color: [0.64, 0.655, 0.67], roughness: 0.07, metalness: 1 },
  brass: { color: '#ffffff', flat: [0.82, 0.62, 0.29], roughness: 0.25, metalness: 1 },
  rubber: { color: '#e4dcc9', roughness: 0.66, ior: 1.41, sheen: 0.25, sheenRoughness: 0.6, sheenColor: '#ffffff', ext: { sss: [0.004, 0.0025, 0.35, 0.55] } },
  plastic: { color: PALETTE.bone, roughness: 0.36, ior: 1.49, clearcoat: 1, clearcoatRoughness: 0.055, ext: { sss: [0.003, 0.0035, 0.5, 0.9] }, photo: { transmission: 0.3, thickness: 0.003, attenuationDistance: 0.006 } },
  bumperCap: { color: PALETTE.coral, roughness: 0.3, ior: 1.58, clearcoat: 1, clearcoatRoughness: 0.055, ext: { sss: [0.0025, 0.004, 0.55, 1] }, photo: { transmission: 0.42, thickness: 0.0025, attenuationDistance: 0.008 } },
  target: { color: PALETTE.coral, roughness: 0.34, ior: 1.58, clearcoat: 1, clearcoatRoughness: 0.075, ext: { sss: [0.004, 0.003, 0.45, 0.8] }, photo: { transmission: 0.25, thickness: 0.004, attenuationDistance: 0.006 } },
  insert: { color: '#ffffff', roughness: 0.42, ior: 1.49, clearcoat: 1, clearcoatRoughness: 0.09, ext: { sss: [0.0012, 0.004, 0.4, 0.8] }, photo: { transmission: 0.55, thickness: 0.0012, attenuationDistance: 0.004 } },
  acrylic: { color: '#d4efe8', roughness: 0.05, ior: 1.49, side: THREE.DoubleSide, ext: { clear: [0.003, 0.016, 0.05], tint: '#8fd6c6' }, photo: { transmission: 1, thickness: 0.003, attenuationColor: '#a9ddd0', attenuationDistance: 0.045, color: '#ffffff', roughness: 0.03 } },
  glass: { color: '#e4f2ec', roughness: 0.05, ior: 1.52, ext: { clear: [0.005, 0.25, 0.035], tint: '#cfe9de' }, photo: { transmission: 1, thickness: 0.005, attenuationColor: '#cfe9de', attenuationDistance: 0.25, color: '#ffffff', roughness: 0.02, castShadow: false } },
  leather: { color: '#4a2c1c', roughness: 0.55, ior: 1.45, sheen: 0.3, sheenRoughness: 0.45, sheenColor: '#b08a6a', clearcoat: 0.18, clearcoatRoughness: 0.42 },
  bulb: { color: '#fff1d8', roughness: 0.05, ior: 1.52, emissive: '#ffb469', emissiveIntensity: 0.4, ext: { clear: [0.0004, 0.01, 0.03], tint: '#ffe7c4' }, photo: { transmission: 1, thickness: 0.0004, attenuationColor: '#ffe7c4', attenuationDistance: 0.01, color: '#ffffff', emissiveScale: 0.12, castShadow: false } },
  ball: { color: [0.67, 0.665, 0.66], roughness: 1, flatRoughness: 0.05, metalness: 1 },
  blackMetal: { color: '#2b2d30', roughness: 0.5, ior: 1.5, ext: { edge: ['#77787a', 0.35] } },
};

const setColor = (c, v) => (Array.isArray(v) ? c.setRGB(...v) : c.set(v));
const COLORS = ['color', 'emissive', 'sheenColor', 'attenuationColor'];
function apply(m, p) {
  for (const [k, v] of Object.entries(p)) {
    if (k === 'flat' || k === 'flatRoughness' || k === 'ext' || k === 'photo' || k === 'emissiveScale') continue;
    if (COLORS.includes(k)) setColor(m[k], v); else if (k === 'normalScale') m.normalScale.multiplyScalar(v); else m[k] = v;
  }
  return m;
}

// ---------- shader extension ----------
const SSS_PARS = /* glsl */`
uniform vec4 tmSSS;                       // thickness, mean free path, wrap, strength
vec3 tmTint = vec3( 1.0 ), tmOpen = vec3( 0.0 );
vec3 tmAttenuate( const in float d ) { return pow( tmTint, vec3( d / tmSSS.y ) ) * exp( - 0.3 * d / tmSSS.y ); }
void RE_Direct_SSS( const in IncidentLight directLight, const in vec3 geometryPosition, const in vec3 geometryNormal, const in vec3 geometryViewDir, const in vec3 geometryClearcoatNormal, const in PhysicalMaterial material, inout ReflectedLight reflectedLight ) {
	RE_Direct_Physical( directLight, geometryPosition, geometryNormal, geometryViewDir, geometryClearcoatNormal, material, reflectedLight );
	float nl = dot( geometryNormal, directLight.direction );
	vec3 w = tmSSS.z * ( 0.35 + 0.65 * tmTint );                                                // red travels further than blue in a coral part
	vec3 wrapped = max( ( nl + w ) / ( ( 1.0 + w ) * ( 1.0 + w ) ), 0.0 ) - saturate( nl ) / ( ( 1.0 + w ) * ( 1.0 + w ) );
	float lobe = pow( saturate( dot( geometryViewDir, - normalize( directLight.direction + geometryNormal * 0.35 ) ) ), 5.0 );
	vec3 through = tmAttenuate( tmSSS.x / max( abs( nl ), 0.3 ) ) * ( 0.55 * saturate( - nl ) + 0.9 * lobe );
	vec3 light = max( directLight.color, tmOpen * 0.5 * smoothstep( 0.1, - 0.3, nl ) );         // the far side always shadows itself in a shadow map
	reflectedLight.directDiffuse += tmSSS.w * BRDF_Lambert( material.diffuseContribution ) * ( max( wrapped, 0.0 ) * directLight.color + through * light );
}
#undef RE_Direct
#define RE_Direct RE_Direct_SSS
`;
// Lite: one wrap width, no transmitted lobe, back light folded into a tint.
const SSS_PARS_LITE = /* glsl */`
uniform vec4 tmSSS; vec3 tmTint = vec3( 1.0 );
void RE_Direct_SSS( const in IncidentLight directLight, const in vec3 geometryPosition, const in vec3 geometryNormal, const in vec3 geometryViewDir, const in vec3 geometryClearcoatNormal, const in PhysicalMaterial material, inout ReflectedLight reflectedLight ) {
	RE_Direct_Physical( directLight, geometryPosition, geometryNormal, geometryViewDir, geometryClearcoatNormal, material, reflectedLight );
	float nl = dot( geometryNormal, directLight.direction ), w = tmSSS.z, k = 1.0 / ( ( 1.0 + w ) * ( 1.0 + w ) );
	reflectedLight.directDiffuse += tmSSS.w * k * ( max( nl + w, 0.0 ) - saturate( nl ) ) * tmTint * directLight.color * BRDF_Lambert( material.diffuseContribution );
}
#undef RE_Direct
#define RE_Direct RE_Direct_SSS
`;
const SSS_IBL = /* glsl */`
#if defined( USE_ENVMAP ) && defined( ENVMAP_TYPE_PMREM )
	iblIrradiance += tmSSS.w * 0.7 * tmAttenuate( tmSSS.x / max( abs( dot( geometryNormal, geometryViewDir ) ), 0.35 ) ) * getIBLIrradiance( - normalize( geometryNormal + geometryViewDir ) );
#endif`;
const LIGHT_PARS = /* glsl */`
uniform sampler2D tmRGB, tmM; uniform float tmRange;
#ifdef TM_BULBS
uniform sampler2D tmBulbRGB, tmBulbM; uniform float tmBulbRange, tmGI;
#endif
varying vec2 vTmUv;`;
// bake.json: irradiance E, not divided by PI, linear Rec.709. RE_IndirectSpecular turns iblIrradiance into albedo / PI * E.
const LIGHT_MAPS = /* glsl */`
{
	vec3 tmE = texture2D( tmRGB, vTmUv ).rgb * texture2D( tmM, vTmUv ).r * tmRange;
	#ifdef TM_BULBS
	if ( tmGI < 0.999 ) tmE = max( tmE - ( 1.0 - tmGI ) * texture2D( tmBulbRGB, vTmUv ).rgb * texture2D( tmBulbM, vTmUv ).r * tmBulbRange, 0.0 );
	#endif
	iblIrradiance = tmE;
}`;
const CLEAR_OUT = /* glsl */`
#ifndef USE_TRANSMISSION
{
	float nv = abs( dot( normal, normalize( vViewPosition ) ) ), f0 = pow2( ( ior - 1.0 ) / ( ior + 1.0 ) ), fr = f0 + ( 1.0 - f0 ) * pow( 1.0 - nv, 5.0 );
	float path = tmClear.x / sqrt( 1.0 - ( 1.0 - nv * nv ) / ( ior * ior ) ) * ( 1.0 + 5.0 * pow( 1.0 - nv, 3.0 ) );   // grazing rays run along the sheet
	float t = dot( pow( tmClearTint, vec3( path / tmClear.y ) ), vec3( 0.3333 ) ), haze = tmClear.z * roughnessFactor / max( roughness, 1e-3 );
	diffuseColor.a = saturate( 1.0 - ( 1.0 - fr ) * t * ( 1.0 - haze ) );
	outgoingLight = totalSpecular + ( totalDiffuse + tmClearTint * iblIrradiance * RECIPROCAL_PI * 0.6 * pow( 1.0 - nv, 2.0 ) * step( tmClear.y, 0.05 ) ) * ( haze + 0.6 * ( 1.0 - t ) ) + totalEmissiveRadiance * ( 0.35 + 0.65 * nv );
}
#endif
#include <opaque_fragment>`;

function patch(mat, shader) {
  const e = mat.userData.ext || {}, L = mat.tmLight, lite = mat.tmLite, u = shader.uniforms; let f = shader.fragmentShader, v = shader.vertexShader;
  const after = (inc, code) => { f = f.replace(`#include <${inc}>`, () => `#include <${inc}>\n${code}`); }, before = (inc, code) => { f = f.replace(`#include <${inc}>`, () => `${code}\n#include <${inc}>`); };
  // widen the lobe where the normal map varies inside a pixel: keeps scratches and brushing from sparkling
  if (!lite) after('lights_physical_fragment', /* glsl */`
{ vec3 tmD = max( abs( dFdx( normal ) ), abs( dFdy( normal ) ) ); material.roughness = min( sqrt( pow2( material.roughness ) + min( 0.3 * dot( tmD, tmD ), 0.1 ) ), 1.0 );
#ifdef USE_ANISOTROPY
	material.alphaT = mix( pow2( material.roughness ), 1.0, pow2( material.anisotropy ) );
#endif
}`);
  if (e.sss && lite) {
    u.tmSSS = { value: new THREE.Vector4(...e.sss) };
    after('lights_physical_pars_fragment', SSS_PARS_LITE);
    after('emissivemap_fragment', 'totalEmissiveRadiance *= 0.7 + 0.3 * saturate( dot( normal, normalize( vViewPosition ) ) );');
    after('lights_physical_fragment', 'tmTint = diffuseColor.rgb / max( max3( diffuseColor.rgb ), 1e-4 );');
    after('lights_fragment_maps', 'iblIrradiance *= 1.0 + 0.33 * tmSSS.w * tmTint;');
  } else if (e.sss) {
    u.tmSSS = { value: new THREE.Vector4(...e.sss) };
    after('lights_physical_pars_fragment', SSS_PARS);
    after('emissivemap_fragment', /* glsl */`
{ float tmNV = saturate( dot( normal, normalize( vViewPosition ) ) ); vec3 c = clamp( diffuseColor.rgb / max( max3( diffuseColor.rgb ), 1e-4 ), 0.03, 0.98 );
	totalEmissiveRadiance *= pow( c, vec3( 0.5 * ( 1.0 / max( tmNV, 0.3 ) - 1.0 ) ) ) * ( 0.7 + 0.3 * tmNV ); }`);   // lit from inside: longer path at grazing angles, deeper colour
    after('lights_physical_fragment', 'tmTint = clamp( diffuseColor.rgb / max( max3( diffuseColor.rgb ), 1e-4 ), 0.03, 0.98 );');
    // the current chunk, so a shadow filter patched into ShaderChunk is kept
    f = f.replace('#include <lights_fragment_begin>', () => THREE.ShaderChunk.lights_fragment_begin.replace(/get(?:Point|Spot|Directional|Sun)LightInfo\([^;]*directLight \);/g, s => s + ' tmOpen = directLight.color;'));
    after('lights_fragment_maps', SSS_IBL);
  }
  if (L) {
    Object.assign(u, L); v = v.replace('void main() {', 'varying vec2 vTmUv;\nvoid main() {\n\tvTmUv = uv;');
    after('lights_physical_pars_fragment', (L.tmBulbRGB ? '#define TM_BULBS\n' : '') + LIGHT_PARS); after('lights_fragment_maps', LIGHT_MAPS);
  }
  if (e.clear) {
    u.tmClear = { value: new THREE.Vector3(...e.clear) }; u.tmClearTint = { value: new THREE.Color(e.tint) };
    after('lights_physical_pars_fragment', 'uniform vec3 tmClear, tmClearTint;');
    f = f.replace('#include <opaque_fragment>', CLEAR_OUT).replace('#include <premultiplied_alpha_fragment>', '');   // reflections are added in full, only the body is blended
  }
  if (e.edge && !lite) {   // paint rubbed through where the surface turns over a radius of a few millimetres
    u.tmEdge = { value: new THREE.Color(e.edge[0]) }; u.tmEdgeK = { value: e.edge[1] };
    after('lights_physical_pars_fragment', 'uniform vec3 tmEdge; uniform float tmEdgeK;');
    after('normal_fragment_begin', /* glsl */`
#ifdef USE_ROUGHNESSMAP
{ float curve = length( fwidth( normal ) ) / max( length( fwidth( vViewPosition ) ), 1e-7 );
	float worn = tmEdgeK * smoothstep( 180.0, 600.0, curve ) * smoothstep( 0.62, 0.86, texture2D( roughnessMap, vRoughnessMapUv * 2.7 ).g );
	diffuseColor.rgb = mix( diffuseColor.rgb, tmEdge, worn ); roughnessFactor = mix( roughnessFactor, 0.8, worn ); }
#endif`);
  }
  if (e.radial) {   // brushing runs round the part's own y axis
    v = v.replace('void main() {', 'varying vec3 vTmT;\nvoid main() {').replace('#include <begin_vertex>', '#include <begin_vertex>\n\tvTmT = ( modelViewMatrix * vec4( cross( vec3( 0.0, 1.0, 0.0 ), position ), 0.0 ) ).xyz;');
    after('lights_physical_pars_fragment', 'varying vec3 vTmT;');
    after('lights_physical_fragment', /* glsl */`
#ifdef USE_ANISOTROPY
{ vec3 t = vTmT - normal * dot( vTmT, normal ); float l = length( t ); if ( l > 1e-7 ) { material.anisotropyT = t / l; material.anisotropyB = cross( normal, material.anisotropyT ); } }
#endif`);
  }
  shader.fragmentShader = f; shader.vertexShader = v;
}

// What 'lite' changes. A clear coat costs a second environment lookup and a second lobe per light; on a coated dielectric it is also what the eye
// sees, so lite moves the coat's gloss to the base layer (same F0 of 0.04) and drops the relief under it.
function liteProps(m) {
  if (m.userData.ext?.radial) return {};   // small turned caps: the highlight is all there is to them
  const o = { anisotropy: 0, anisotropyMap: null, sheen: 0, aoMap: null, displacementMap: null, clearcoat: 0, clearcoatNormalMap: null, clearcoatRoughnessMap: null };
  if (m.clearcoat >= 0.5 && m.metalness < 0.5) { o.normalMap = null; o.roughnessMap = m.clearcoatRoughnessMap || m.roughnessMap; o.roughness = m.clearcoatRoughnessMap || !m.roughnessMap ? m.clearcoatRoughness : m.clearcoatRoughness / 0.7; }
  else if (m.anisotropy > 0) {   // brushed metal: one round lobe as wide as the stretched one is on average
    const k = m.roughnessMap ? 0.7 : 1, al = (m.roughness * k) ** 2, at = al + (1 - al) * m.anisotropy ** 2; o.roughness = Math.min(1, (al * at) ** 0.25 / k);
  }
  return o;
}
const ALL = new Set();   // every live library material and clone, weakly held
class TableMaterial extends THREE.MeshPhysicalMaterial {
  constructor(p) { super(p); ALL.add(new WeakRef(this)); }
  setLite(on) {
    if (!!this.tmLite === on) return;
    if (on) { const l = liteProps(this), full = {}; for (const k in l) full[k] = this[k]; this.tmFull = full; Object.assign(this, l); } else { Object.assign(this, this.tmFull); this.tmFull = null; }
    this.tmLite = on; this.needsUpdate = true;
  }
  setFull(props) { const on = !!this.tmLite; this.setLite(false); Object.assign(this, props); this.setLite(on); this.needsUpdate = true; }
  onBeforeCompile(shader) { patch(this, shader); }
  customProgramCacheKey() { const e = this.userData.ext || {}; return `tm${this.tmLite ? '-' : ''}${e.sss ? 's' : ''}${e.clear ? 'c' : ''}${e.edge ? 'e' : ''}${e.radial ? 'r' : ''}${this.tmLight ? (this.tmLight.tmBulbRGB ? 'L' : 'l') : ''}`; }
  copy(src) { super.copy(src); this.tmLite = src.tmLite; this.tmFull = src.tmFull ? { ...src.tmFull } : null; return this; }
}
const each = fn => { for (const w of ALL) { const m = w.deref(); if (m) fn(m); else ALL.delete(w); } };

function create(key) {
  const s = SPEC[key], m = apply(new TableMaterial({ name: key }), s);
  if (s.ext) m.userData.ext = JSON.parse(JSON.stringify(s.ext)); if (s.photo) m.userData.photo = { ...s.photo };
  if (s.ext?.clear) { m.transparent = true; m.premultipliedAlpha = true; m.depthWrite = false; }
  return m;
}
const retile = (t, repeat, x = 0) => { const c = t.clone(); c.repeat.set(repeat, repeat); c.offset.set(x, x * 0.7); c.needsUpdate = true; return c; };

// size: 1024 or 512, resolution of the surface maps (mats.setTextureSize changes it later).
export async function createMaterials({ maxAnisotropy = 8, onProgress, size = 1024, source } = {}) {
  const T = await loadTextures({ maxAnisotropy, onProgress, groove: GROOVE, ballRadius: BALL.r, size, source }), mats = {};
  for (const k of Object.keys(SPEC)) if (k !== 'insert') mats[k] = create(k);
  const wear = (m, s, keys = ['map', 'normalMap', 'roughnessMap', 'aoMap', 'anisotropyMap']) => { for (const k of keys) if (s[k]) m[k] = s[k]; if (s.roughScale && m.roughnessMap === s.roughnessMap) m.roughness = s.roughScale; return m; };

  for (const k of ['wood', 'cabinet', 'brushedSteel', 'brass', 'leather', 'blackMetal']) {
    const s = T[k], m = wear(mats[k], s);
    if (s.scanned) setColor(m.color, s.tint || (m.metalness ? '#ffffff' : k === 'cabinet' || k === 'blackMetal' ? SPEC[k].color : '#ffffff')); else if (s.tint) m.color.set(s.tint);
  }
 
  for (const [k, n] of [['wood', 0.8], ['cabinet', 1], ['plastic', 0.5], ['target', 0.5]]) { mats[k].clearcoatNormalMap = T.varnish.normalMap; mats[k].clearcoatNormalScale.setScalar(n); }
// The table has no leather, so its maps are fetched only on request.
  mats.loadLeather = async () => { const t = await T.loadLazy('leather'), m = mats.leather; wear(m, t); if (t.displacementMap) { m.displacementMap = t.displacementMap; m.displacementScale = t.dispM || 2.5e-4; m.displacementBias = -m.displacementScale; } m.needsUpdate = true; };
  wear(mats.chrome, T.chrome); wear(mats.rubber, T.rubber);
  wear(mats.turnedSteel, T.chrome, ['roughnessMap']); mats.turnedSteel.roughness = 0.3;
  for (const k of ['plastic', 'target']) { wear(mats[k], T.plastic); mats[k].roughness = SPEC[k].roughness / 0.7; mats[k].clearcoatRoughnessMap = T.plastic.roughnessMap; mats[k].clearcoatRoughness = SPEC[k].clearcoatRoughness / 0.7; }
  // the cap's uv spans its diameter (about 64 mm) instead of UV_M
  { const c = mats.bumperCap, r = 0.064 / T.plastic.sizeM; c.normalMap = retile(T.plastic.normalMap, r); c.roughnessMap = c.clearcoatRoughnessMap = retile(T.plastic.roughnessMap, r); c.roughness = 0.43; c.clearcoatRoughness = 0.11; c.clearcoatNormalMap = retile(T.varnish.normalMap, 0.64); c.clearcoatNormalScale.setScalar(0.5); }
  for (const k of ['glass', 'acrylic']) { const m = mats[k]; m.roughnessMap = k === 'glass' ? T.glass.roughnessMap : retile(T.glass.roughnessMap, UV_M / 0.24, 0.31); m.roughness = k === 'glass' ? 0.16 : 0.2; }
  { const m = mats.ball, s = T.ball; m.map = s.map; m.normalMap = s.normalMap; m.roughnessMap = s.roughnessMap; mats.ballHeight = s.sample; }

  // ---- playfield ----
  const field = mats.playfield, GI = { value: 1 };
  field.clearcoatRoughnessMap = T.field.wear; field.clearcoatNormalMap = T.varnish.normalMap.clone(); field.clearcoatNormalMap.repeat.set(FIELD.W / T.varnish.sizeM, FIELD.L / T.varnish.sizeM); field.clearcoatNormalMap.needsUpdate = true; field.clearcoatNormalScale.setScalar(0.8);
  field.displacementMap = T.field.warp; field.displacementScale = 6e-5; field.displacementBias = -6e-5;   // only ever below the nominal surface, so it cannot cover an insert
  mats.setPlayfieldArt = canvas => { field.map?.dispose(); field.setFull({ ...T.composite(canvas), roughness: 1 }); };
  field.map = T.wood.map.clone(); field.map.repeat.set(FIELD.W / T.wood.sizeM, FIELD.L / T.wood.sizeM); field.map.needsUpdate = true;   // bare maple until the art arrives
  mats.setLightmap = (rgb, m, range = 1, bulbs) => {
    const prep = t => { t.colorSpace = THREE.NoColorSpace; t.wrapS = t.wrapT = THREE.ClampToEdgeWrapping; t.minFilter = t.magFilter = THREE.LinearFilter; t.generateMipmaps = false; t.needsUpdate = true; return { value: t }; };
    field.tmLight = rgb && m ? { tmRGB: prep(rgb), tmM: prep(m), tmRange: { value: range }, ...(bulbs && { tmBulbRGB: prep(bulbs.rgb), tmBulbM: prep(bulbs.m), tmBulbRange: { value: bulbs.range }, tmGI: GI }) } : null;
    field.needsUpdate = true;
  };
  const bulbOn = mats.bulb.emissiveIntensity;
  mats.setGI = g => { GI.value = Math.min(1, Math.max(0, g)); mats.bulb.emissiveIntensity = bulbOn * GI.value; };

  // ---- inserts: one material per call, because each lamp fades on its own. uv 0..1 across the part. ----
  const lens = retile(T.stipple.normalMap, 1), lensAO = retile(T.stipple.aoMap, 1);
  mats.insert = hex => { const m = create('insert'); m.color.set(hex); m.emissive.set(hex); m.emissiveIntensity = 0; m.emissiveMap = T.glow.map; m.normalMap = lens; m.normalScale.setScalar(0.9); m.aoMap = lensAO; m.map = T.glow.map; m.clearcoatNormalMap = T.varnish.normalMap; m.clearcoatNormalScale.setScalar(0.3); return m; };

  // Real refraction through three's transmission pass (an extra scene render) instead of the blended look.
  mats.setTransmission = on => { each(m => { if (!m.userData.ext?.clear || m.transmission === (on ? 1 : 0) && m.transparent === !on) return; if (on && !m.transmission) { m.userData.body = m.color.getHex(); m.color.set('#ffffff'); } else if (!on && m.userData.body !== undefined) { m.color.set(m.userData.body); delete m.userData.body; } m.transmission = on ? 1 : 0; m.transparent = !on; m.depthWrite = !!on; const p = m.userData.photo; m.thickness = p.thickness; m.attenuationColor.set(p.attenuationColor); m.attenuationDistance = p.attenuationDistance; m.needsUpdate = true; }); };

  // ---- cost ----
  // 'lite' keeps colour, gloss and translucency with roughly half the texture reads and one specular lobe. Call after the table is built.
  mats.detail = 'full';
  mats.setDetail = d => { mats.detail = d === 'lite' ? 'lite' : 'full'; each(m => m.setLite(mats.detail === 'lite')); };
  // Compiles both levels up front: three keeps every program a material has used, so later switches are lookups.
  mats.warmDetail = async compile => { const now = mats.detail; for (const d of [now === 'lite' ? 'full' : 'lite', now]) { mats.setDetail(d); await compile(); } };
  // 512 | 1024. Decodes off the main thread, then swaps the images; every clone follows.
  mats.setTextureSize = n => T.resize(n);

  // ---- photo mode ----
  // Plain physical twin for three-gpu-pathtracer, refreshed on every call so lamp levels and late art are current. The tracer has no
  // anisotropy, displacement or medium scattering: brushing becomes stronger normals, translucency a rough refractive shell with absorption.
  const twins = new WeakMap();
  mats.forPhoto = mat => {
    if (Array.isArray(mat)) return mat.map(mats.forPhoto);
    const p = mat.userData.photo, e = mat.userData.ext; if (!mat.isMeshPhysicalMaterial || !(mat instanceof TableMaterial)) return mat;
    let t = twins.get(mat); if (!t) twins.set(mat, t = new THREE.MeshPhysicalMaterial());
    t.copy(mat); if (mat.tmFull) Object.assign(t, mat.tmFull); t.anisotropy = 0; t.anisotropyMap = null; t.displacementMap = null; t.aoMap = null; t.transparent = false; t.premultipliedAlpha = false; t.depthWrite = true; t.opacity = 1;
    if (p) { const base = t.roughness; apply(t, p); if (!e?.clear && !('roughness' in p)) t.roughness = base; if (p.emissiveScale) t.emissiveIntensity = mat.emissiveIntensity * p.emissiveScale; }
    if (e?.sss && p) { const c = t.color, k = 1 / Math.max(c.r, c.g, c.b, 1e-3); t.attenuationColor.setRGB(...[c.r, c.g, c.b].map(x => Math.min(0.98, Math.max(0.03, x * k)))); }
    if (e?.clear) t.normalMap = null;
    return t;
  };
  // The tracer ignores displacementMap: move the vertices instead. Returns a new geometry, or the original when there is nothing to do.
  mats.bakeDisplacement = (geometry, mat) => {
    const t = mat.displacementMap || mat.tmFull?.displacementMap; if (!t || !geometry.attributes.uv) return geometry;
    const im = t.image, w = im.width, h = im.height; let px = t.userData.cpu ?? (im.data || null); if (!px) { const c = document.createElement('canvas'); c.width = w; c.height = h; const g = c.getContext('2d'); if (t.flipY) { g.translate(0, h); g.scale(1, -1); } g.drawImage(im, 0, 0); px = g.getImageData(0, 0, w, h).data; }
    const g = geometry.clone(), P = g.attributes.position, N = g.attributes.normal, U = g.attributes.uv, q = new THREE.Vector2(), rep = t.wrapS === THREE.RepeatWrapping; t.updateMatrix();
    const at = (i, n) => rep ? ((i % n) + n) % n : Math.min(n - 1, Math.max(0, i));
    for (let i = 0; i < P.count; i++) {
      q.fromBufferAttribute(U, i).applyMatrix3(t.matrix); const x = q.x * w - 0.5, y = q.y * h - 0.5, a = Math.floor(x), b = Math.floor(y), s = x - a, r = y - b, v = (i, j) => px[(at(j, h) * w + at(i, w)) * 4] / 255;
      const d = mat.displacementBias + mat.displacementScale * ((v(a, b) * (1 - s) + v(a + 1, b) * s) * (1 - r) + (v(a, b + 1) * (1 - s) + v(a + 1, b + 1) * s) * r);
      P.setXYZ(i, P.getX(i) + N.getX(i) * d, P.getY(i) + N.getY(i) * d, P.getZ(i) + N.getZ(i) * d);
    }
    return g;
  };
  mats.setTransmission(false);
  return mats;
}

// The same keys without textures, shader hooks or DOM, for the Node light baker. Transmission is on, so it sees clear and translucent parts as such.
export function stubMaterials() {
  const plain = key => { const s = SPEC[key], m = apply(new THREE.MeshPhysicalMaterial({ name: key }), s), p = s.photo; if (s.flat) setColor(m.color, s.flat); if (s.flatRoughness) m.roughness = s.flatRoughness; if (p) { apply(m, p); m.normalScale.setScalar(1); if (s.ext?.sss) m.attenuationColor.copy(m.color); } return m; };
  const mats = {}; for (const k of Object.keys(SPEC)) if (k !== 'insert') mats[k] = plain(k);
  mats.insert = hex => { const m = plain('insert'); m.color.set(hex); m.attenuationColor.set(hex); m.emissive.set(hex); m.emissiveIntensity = 0; return m; };
  const nop = () => {}; return Object.assign(mats, { setPlayfieldArt: nop, setLightmap: nop, setGI: nop, setTransmission: nop, setDetail: nop, warmDetail: async () => {}, setTextureSize: async () => {}, forPhoto: m => m, bakeDisplacement: g => g });
}
