// The key light and its contact hardening shadows (PCSS).
// three r187 has no variable penumbra filter, so ShaderChunk is patched for BasicShadowMap, which hands shaders the raw
// depth texture. Only the key light may cast shadows: its projection constants are compiled into the filter.
import * as THREE from 'three';
import { KEY_LIGHT } from './keylight.js';

const NEAR = 0.45, FAR = 2.6;
const FOCUS = 0.86;               // shadow frustum as a share of the light cone: covers the cabinet, about 0.7 mm per texel at 2048
const f = x => { const s = String(+x.toFixed(7)); return /[.e]/.test(s) ? s : s + '.0'; };

export const TAN_HALF = Math.tan(KEY_LIGHT.angle * FOCUS);

// Shared by the material patch and the volumetrics.
export const KEY_DEPTH_GLSL = /* glsl */`
#define KEY_NEAR ${f(NEAR)}
#define KEY_FAR ${f(FAR)}
#define KEY_TAN ${f(TAN_HALF)}
#define KEY_RADIUS ${f(KEY_LIGHT.radius)}
float keyLinear( const in float d ) { return KEY_NEAR * KEY_FAR / ( KEY_FAR - d * ( KEY_FAR - KEY_NEAR ) ); }
`;

const PCSS = /* glsl */`
${KEY_DEPTH_GLSL}
// Screen derivatives of the light space position, taken once outside any branch (see lights_fragment_begin below).
vec3 keyDx = vec3( 0.0 ), keyDy = vec3( 0.0 );
float keyIGN( const in vec2 p ) { return fract( 52.9829189 * fract( dot( p, vec2( 0.06711056, 0.00583715 ) ) ) ); }
vec2 keyVogel( const in int i, const in float n, const in float phi ) {
	float r = sqrt( ( float( i ) + 0.5 ) / n ), a = float( i ) * 2.39996323 + phi;
	return vec2( cos( a ), sin( a ) ) * r;
}
// shadowRadius carries the filter sample count, so tiers change it without recompiling.
float getShadow( sampler2D shadowMap, vec2 shadowMapSize, float shadowIntensity, float shadowBias, float shadowRadius, vec4 shadowCoord ) {
	vec3 c = shadowCoord.xyz / shadowCoord.w;
	vec2 edge = min( c.xy, 1.0 - c.xy );
	if ( shadowIntensity <= 0.0 || shadowCoord.w <= 0.0 || min( edge.x, edge.y ) <= 0.0 || c.z >= 1.0 ) return 1.0;

	// Receiver plane: depth slope of this surface across the shadow map, so wide kernels need almost no bias.
	float det = keyDx.x * keyDy.y - keyDx.y * keyDy.x;
	vec2 slope = vec2( 0.0 );
	if ( abs( det ) > 1e-12 ) slope = vec2( keyDy.y * keyDx.z - keyDx.y * keyDy.z, keyDx.x * keyDy.z - keyDy.x * keyDx.z ) / det;
	slope = clamp( slope, vec2( - 2.0 ), vec2( 2.0 ) );

	float zr = keyLinear( c.z );
	float texel = 1.0 / shadowMapSize.x;
	float toUv = KEY_RADIUS / ( 2.0 * KEY_TAN * zr );        // emitter radius seen from the receiver, in shadow map uv
	float phi = keyIGN( gl_FragCoord.xy ) * 6.2831853;
	float n = max( shadowRadius, 4.0 ), nb = max( floor( n * 0.6 ), 4.0 );
	float bias = - shadowBias;

	float search = max( toUv * 0.14, 2.0 * texel );          // occluders up to about 15 cm in front of the receiver
	float sum = 0.0, hits = 0.0;
	for ( int i = 0; i < int( nb ); i ++ ) {
		vec2 o = keyVogel( i, nb, phi ) * search;
		float d = texture2D( shadowMap, c.xy + o ).r;
		if ( d < c.z + dot( slope, o ) - bias - length( o ) * 0.05 ) { sum += keyLinear( d ); hits += 1.0; }
	}
	// The narrow kernel below still runs near an occluder the sparse search may have missed.
	float zb = hits > 0.0 ? sum / hits : zr;
	float radius = clamp( toUv * ( zr - zb ) / zb, 1.1 * texel, search * 1.4 );
	if ( hits == 0.0 && search > 4.0 * texel ) return 1.0;

	float lit = 0.0, soft = 1.0 / ( bias * 1.5 + 1e-6 );
	for ( int i = 0; i < int( n ); i ++ ) {
		vec2 o = keyVogel( i, n, phi + 1.7 ) * radius;
		float d = texture2D( shadowMap, c.xy + o ).r;
		lit += clamp( ( d - ( c.z + dot( slope, o ) - bias ) ) * soft + 1.0, 0.0, 1.0 );
	}
	float s = lit / n;
	s = mix( 1.0, s, smoothstep( 0.0, 0.03, min( edge.x, edge.y ) ) );
	return mix( 1.0, s, shadowIntensity );
}
`;

let patched = false;
export function patchShadowChunks() {
  if (patched) return;
  const C = THREE.ShaderChunk;
  // The last `#else` implementation of getShadow is the BasicShadowMap one.
  const src = C.shadowmap_pars_fragment;
  const head = 'float getShadow( sampler2D shadowMap';
  const from = src.lastIndexOf(head);
  let depth = 0, to = src.indexOf('{', from);
  do { const ch = src[to++]; if (ch === '{') depth++; else if (ch === '}') depth--; } while (depth);
  if (from < 0) throw new Error('three.js shadow chunk changed: PCSS patch does not apply');
  C.shadowmap_pars_fragment = src.slice(0, from) + PCSS + src.slice(to);
  C.lights_fragment_begin = /* glsl */`
#if defined( USE_SHADOWMAP ) && defined( SHADOWMAP_TYPE_BASIC ) && NUM_SPOT_LIGHT_SHADOWS > 0
	{ vec3 kc = vSpotLightCoord[ 0 ].xyz / vSpotLightCoord[ 0 ].w; keyDx = dFdx( kc ); keyDy = dFdy( kc ); }
#endif
` + C.lights_fragment_begin;
  // One NaN or infinite pixel would spread through every mip and blur that follows.
  C.opaque_fragment += `
	gl_FragColor.rgb = any( isnan( gl_FragColor.rgb ) ) ? vec3( 0.0 ) : clamp( gl_FragColor.rgb, 0.0, 400.0 );
`;
  patched = true;
}

export function createKeyLight(cookie) {
  const k = new THREE.SpotLight(new THREE.Color(KEY_LIGHT.color), KEY_LIGHT.intensity, 0, KEY_LIGHT.angle, KEY_LIGHT.penumbra, 2);
  k.name = 'playKeyLight';
  k.position.fromArray(KEY_LIGHT.position);
  k.target.position.fromArray(KEY_LIGHT.target);
  k.target.name = 'playKeyTarget';
  k.castShadow = true;
  k.map = cookie;
  const s = k.shadow;
  s.focus = FOCUS;
  s.camera.near = NEAR; s.camera.far = FAR;
  s.mapSize.set(2048, 2048);
  s.bias = -0.00012;             // in depth units: about 0.4 mm at the playfield
  s.normalBias = 0.00025;        // 0.25 mm
  return k;
}
