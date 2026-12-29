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

	// Light tiers (radius 3 and 5): a small fixed filter with bilinear weights, no occluder search and no noise.
	if ( shadowRadius < 6.0 ) {
		vec2 p = c.xy * shadowMapSize, st = 1.0 / shadowMapSize; float ref = c.z + shadowBias, s = 0.0;
		if ( shadowRadius < 4.0 ) {
			p -= 0.5; vec2 b = floor( p ), w = p - b; b = ( b + 0.5 ) * st;
			vec4 k = step( vec4( ref ), vec4( texture2D( shadowMap, b ).r, texture2D( shadowMap, b + vec2( st.x, 0.0 ) ).r, texture2D( shadowMap, b + vec2( 0.0, st.y ) ).r, texture2D( shadowMap, b + st ).r ) );
			s = mix( mix( k.x, k.y, w.x ), mix( k.z, k.w, w.x ), w.y );
		} else {
			vec2 b = floor( p ), w = p - b;
			for ( int y = - 1; y <= 1; y ++ ) for ( int x = - 1; x <= 1; x ++ ) {
				vec2 g = vec2( x, y ), o = ( g + 0.5 - w ) * st;
				vec2 q = mix( vec2( 1.0 ), mix( 1.0 - w, w, step( 0.5, g ) ), abs( g ) );      // tent weights, each axis sums to 2
				s += q.x * q.y * 0.25 * step( ref + dot( slope, o ), texture2D( shadowMap, ( b + g + 0.5 ) * st ).r );
			}
		}
		return mix( 1.0, s, shadowIntensity * smoothstep( 0.0, 0.03, min( edge.x, edge.y ) ) );
	}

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
	float fade = shadowIntensity * smoothstep( 0.0, 0.03, min( edge.x, edge.y ) );
	if ( hits == 0.0 && search > 4.0 * texel ) return 1.0;
	if ( hits > nb - 0.5 && radius < search ) return 1.0 - fade;      // umbra

	float lit = 0.0, soft = 1.0 / ( bias * 1.5 + 1e-6 );
	for ( int i = 0; i < int( n ); i ++ ) {
		vec2 o = keyVogel( i, n, phi + 1.7 ) * radius;
		float d = texture2D( shadowMap, c.xy + o ).r;
		lit += clamp( ( d - ( c.z + dot( slope, o ) - bias ) ) * soft + 1.0, 0.0, 1.0 );
	}
	return mix( 1.0, lit / n, fade );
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

// Shadow map in two layers. The table never moves, so its depth is drawn once and copied back each frame; only the mechanisms
// and the balls are drawn on top. The pass runs through three's own shadow renderer, with a camera that sees nothing but the light.
const STATIC = 6, DYNAMIC = 7, LIGHT = 5;
export function createShadowCache({ renderer, scene, keyLight }) {
  const shadow = keyLight.shadow, gl = renderer.getContext(), fbo = t => renderer.properties.get(t).__webglFramebuffer;
  const driver = new THREE.Scene(), eye = new THREE.PerspectiveCamera(), none = new THREE.WebGLRenderTarget(1, 1, { depthBuffer: false });
  driver.matrixWorldAutoUpdate = false; driver.children.push(scene);        // listed, not parented: the game's scene stays as it is
  eye.layers.set(LIGHT); keyLight.layers.enable(LIGHT);
  const still = [], moving = [], known = new Set();
  let live = null, cache = null, dirty = true, sumStill = 0, sumMoving = 0;

  function classify(root) {
    root.traverse(o => {
      if (!o.isMesh || !o.castShadow || known.has(o)) return;
      let dyn = false; for (let p = o; p && !dyn; p = p.parent) dyn = p.userData.dynamic === true;
      known.add(o); (dyn ? moving : still).push(o); o.layers.disable(dyn ? STATIC : DYNAMIC); o.layers.enable(dyn ? DYNAMIC : STATIC); dirty = true;
    });
  }
  const shown = o => { for (; o; o = o.parent) if (!o.visible) return false; return true; };
  function sum(list) {
    let s = 0;
    for (let i = 0; i < list.length; i++) {
      const e = list[i].matrixWorld.elements;
      if (shown(list[i])) s += (i + 1) * (1 + e[12] * 3.1 + e[13] * 5.3 + e[14] * 7.7 + e[0] * 1.3 + e[1] * 1.7 + e[2] * 2.3 + e[5] * 2.9 + e[8] * 3.7 + e[9] * 4.1 + e[10] * 4.7);
    }
    return s;
  }
  function pass(layer) {
    shadow.camera.layers.set(layer); renderer.shadowMap.needsUpdate = true;
    renderer.setRenderTarget(none); renderer.render(driver, eye);
  }
  function restore() {                       // replaces the clear of the live map
    renderer.state.bindFramebuffer(gl.READ_FRAMEBUFFER, fbo(cache));
    gl.blitFramebuffer(0, 0, cache.width, cache.height, 0, 0, live.width, live.height, gl.DEPTH_BUFFER_BIT, gl.NEAREST);
    renderer.state.bindFramebuffer(gl.READ_FRAMEBUFFER, fbo(live));
  }
  return {
    classify,
    invalidate() { dirty = true; },
    // Needs current world matrices. Draws nothing at all while nothing moves.
    update(force = false) {
      const a = sum(still), b = sum(moving);
      const redo = dirty || a !== sumStill || !cache;
      if (!redo && !force && b === sumMoving) return;
      sumStill = a; sumMoving = b; dirty = false;
      if (redo) {
        shadow.map = cache; pass(STATIC); cache = shadow.map;
        if (!live) { shadow.map = null; pass(DYNAMIC); live = shadow.map; }
      }
      shadow.map = live;
      const clear = renderer.clear;
      renderer.clear = (...k) => (renderer.getRenderTarget() === live ? restore() : clear.apply(renderer, k));
      try { pass(DYNAMIC); } finally { renderer.clear = clear; }
    },
    dispose() { live?.dispose(); cache?.dispose(); none.dispose(); shadow.map = null; },
    get counts() { return { still: still.length, moving: moving.length }; },
  };
}
