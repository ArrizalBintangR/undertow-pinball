// Fragment shaders of the play renderer's screen passes. Scene colour stays linear HDR until GRADE.
import { KEY_DEPTH_GLSL } from './shadow.js';

const NOISE = /* glsl */`
float ign( const in vec2 p ) { return fract( 52.9829189 * fract( dot( p, vec2( 0.06711056, 0.00583715 ) ) ) ); }
`;
const DEPTH = /* glsl */`
uniform highp sampler2D tDepth; uniform vec2 uNearFar;
float viewDist( const in float d ) { return uNearFar.x * uNearFar.y / ( uNearFar.y - d * ( uNearFar.y - uNearFar.x ) ); }
`;

// Animated underwater caustics as the key light's cookie: a sum of travelling waves, light focused by the Jacobian of
// the refracted ray map. Mean stays 1 so the exposure and the baked light still match.
export const COOKIE = /* glsl */`
varying vec2 vUv; uniform float uTime, uAmount;
const vec3 W[ 7 ] = vec3[ 7 ]( vec3( 1.0, 0.35, 0.9 ), vec3( - 0.55, 1.05, 1.1 ), vec3( 0.25, - 1.25, 0.8 ), vec3( - 1.35, - 0.3, 1.3 ),
	vec3( 0.85, 1.5, 1.0 ), vec3( - 1.6, 0.95, 1.2 ), vec3( 1.75, - 1.1, 0.9 ) );
void main() {
	vec2 p = vUv * 62.0; vec3 h = vec3( 0.0 );
	p += 0.6 * vec2( sin( p.y * 0.21 + uTime * 0.3 ), cos( p.x * 0.17 - uTime * 0.23 ) );
	for ( int i = 0; i < 7; i ++ ) {
		vec2 k = W[ i ].xy;
		float s = sin( dot( k, p ) + uTime * W[ i ].z + float( i ) * 2.1 ) / dot( k, k ) * ( 1.25 - 0.1 * float( i ) );
		h += vec3( k.x * k.x, k.y * k.y, k.x * k.y ) * s;
	}
	vec3 S = vec3( 0.41, 0.42, 0.435 );                       // water disperses a little
	vec3 det = ( 1.0 + S * h.x ) * ( 1.0 + S * h.y ) - S * S * h.z * h.z;
	vec3 c = 1.0 / ( abs( det ) + 0.18 ) / 1.41;
	gl_FragColor = vec4( mix( vec3( 1.0 ), min( c, 3.2 ), uAmount ), 1.0 );
}`;

// Single scattering of the key light in thin haze, with its shadow map and cookie. Half or third resolution.
export const VOLUME = /* glsl */`
varying vec2 vUv;
${NOISE}${DEPTH}${KEY_DEPTH_GLSL}
uniform sampler2D tShadow, tCookie; uniform mat4 uInvViewProj, uShadowMatrix;
uniform vec3 uCam, uKeyPos, uKeyDir, uKeyColor; uniform vec2 uKeyCone; uniform float uDensity, uShadowOn, uTime; uniform int uSteps;
void main() {
	float d = texture2D( tDepth, vUv ).r;
	vec4 w = uInvViewProj * vec4( vUv * 2.0 - 1.0, min( d, 0.99999 ) * 2.0 - 1.0, 1.0 );
	vec3 ray = w.xyz / w.w - uCam; float len = length( ray ); ray /= len;
	// Haze hangs over the table only.
	vec3 a = ( vec3( - 0.42, - 0.30, - 0.80 ) - uCam ) / ray, b = ( vec3( 0.42, 0.62, 0.70 ) - uCam ) / ray;
	vec3 lo = min( a, b ), hi = max( a, b );
	float t0 = max( max( lo.x, lo.y ), max( lo.z, 0.0 ) ), t1 = min( min( hi.x, hi.y ), min( hi.z, len ) );
	vec3 sum = vec3( 0.0 );
	if ( t1 > t0 ) {
		float dt = ( t1 - t0 ) / float( uSteps ), t = t0 + dt * ign( gl_FragCoord.xy );
		for ( int i = 0; i < uSteps; i ++, t += dt ) {
			vec3 p = uCam + ray * t, l = uKeyPos - p; float l2 = dot( l, l ); l *= inversesqrt( l2 );
			float cone = smoothstep( uKeyCone.x, uKeyCone.y, dot( - l, uKeyDir ) );
			if ( cone <= 0.0 ) continue;
			vec4 s = uShadowMatrix * vec4( p, 1.0 ); vec3 c = s.xyz / s.w;
			float lit = 1.0; vec3 cookie = vec3( 1.0 );
			if ( all( greaterThan( c.xy, vec2( 0.0 ) ) ) && all( lessThan( c.xy, vec2( 1.0 ) ) ) ) {
				if ( uShadowOn > 0.0 ) lit = step( c.z - 0.0004, texture2D( tShadow, c.xy ).r );
				cookie = texture2D( tCookie, c.xy ).rgb;
				cookie = max( cookie * cookie * 1.25 - 0.35, 0.0 );   // shafts, not fog: keep the beams and drop the flat part
			}
			float mu = dot( - l, - ray ), g = 0.45;               // forward scattering dust
			float phase = 0.0796 * ( 1.0 - g * g ) / pow( 1.0 + g * g - 2.0 * g * mu, 1.5 );
			float rise = smoothstep( 0.35, - 0.45, p.z );          // clears towards the player, so the lower playfield keeps its blacks
			float wisp = 0.75 + 0.25 * sin( p.x * 17.0 + uTime * 0.21 + 2.0 * sin( p.y * 11.0 - uTime * 0.13 ) ) * sin( p.z * 13.0 - uTime * 0.17 );
			sum += cookie * ( lit * cone * phase * wisp * rise * exp( - max( p.y, 0.0 ) * 1.2 ) / l2 );
		}
		sum *= dt * uDensity;
	}
	gl_FragColor = vec4( sum * uKeyColor, viewDist( d ) );
}`;

// AO, haze and motion blur in one full resolution pass.
export const RESOLVE = /* glsl */`
varying vec2 vUv;
${NOISE}${DEPTH}
uniform sampler2D tColor, tAO, tAODepth, tVol, tVel; uniform vec2 uTexel;
uniform float uAO, uAOHalf, uVol, uObjBlur, uCamBlur; uniform int uSamples;
uniform mat4 uReproject;
float upsampleAO( const in float z ) {
	if ( uAOHalf < 0.5 ) return texture2D( tAO, vUv ).r;
	vec2 size = vec2( textureSize( tAO, 0 ) ), p = vUv * size - 0.5; ivec2 b = ivec2( floor( p ) ); vec2 f = fract( p );
	float s = 0.0, n = 0.0; ivec2 lim = ivec2( size ) - 1;
	for ( int i = 0; i < 4; i ++ ) {
		ivec2 o = ivec2( i & 1, i >> 1 ), q = clamp( b + o, ivec2( 0 ), lim );
		vec2 fw = mix( 1.0 - f, f, vec2( o ) );
		float w = ( fw.x * fw.y + 0.02 ) / ( 0.0015 + abs( viewDist( texelFetch( tAODepth, q, 0 ).r ) - z ) );
		s += texelFetch( tAO, q, 0 ).r * w; n += w;
	}
	return s / n;
}
vec3 upsampleVolume( const in float z ) {
	vec2 size = vec2( textureSize( tVol, 0 ) ); vec3 s = vec3( 0.0 ); float n = 0.0;
	for ( int y = - 1; y <= 1; y ++ ) for ( int x = - 1; x <= 1; x ++ ) {
		vec4 v = texture2D( tVol, vUv + vec2( x, y ) * 1.33 / size );
		float w = exp( - 0.35 * float( x * x + y * y ) ) / ( 0.02 + abs( v.a - z ) );
		s += v.rgb * w; n += w;
	}
	return s / n;
}
void main() {
	float d = texture2D( tDepth, vUv ).r, z = viewDist( d );
	vec4 c = texture2D( tColor, vUv ); vec3 col = c.rgb;
	vec4 v = uObjBlur > 0.0 ? texture2D( tVel, vUv ) : vec4( 0.0 );
	float n = float( uSamples ), j = ign( gl_FragCoord.xy );
	if ( v.a > 0.0 ) {
		// The object swept through this pixel. At shutter time s it showed the texel now sitting v * s further along.
		vec3 s = vec3( 0.0 ); float sw = 0.0;
		for ( int i = 0; i < uSamples; i ++ ) {
			vec2 y = vUv + v.xy * ( float( i ) + j ) / n;
			bool body = texture2D( tVel, y ).b > 0.5;
			vec3 t = body || v.b > 0.5 ? texture2D( tColor, y ).rgb : c.rgb;
			float w = 1.0 / ( 1.0 + 0.12 * max( t.r, max( t.g, t.b ) ) );   // keeps a glint from printing as a row of dots
			s += t * w; sw += w;
		}
		col = s / sw;
	} else if ( uCamBlur > 0.0 ) {
		vec4 q = uReproject * vec4( vUv * 2.0 - 1.0, d * 2.0 - 1.0, 1.0 );
		vec2 cv = ( vUv - ( q.xy / q.w * 0.5 + 0.5 ) ) * uCamBlur;
		cv *= min( 1.0, 0.03 / max( length( cv ), 1e-6 ) );
		if ( length( cv / uTexel ) > 0.75 ) {
			vec3 s = vec3( 0.0 );
			for ( int i = 0; i < uSamples; i ++ ) s += texture2D( tColor, vUv + cv * ( ( float( i ) + j ) / n - 0.5 ) ).rgb;
			col = s / n;
		}
	}
	if ( uAO > 0.0 && d < 1.0 ) {
		float ao = pow( upsampleAO( z ), uAO );
		float lum = dot( col, vec3( 0.2126, 0.7152, 0.0722 ) );
		// Occluded light picks up the colour of its surroundings (Jimenez 2016), and lamps are not occluded.
		vec3 alb = clamp( col / max( lum + 0.4, 0.4 ), 0.0, 0.8 );
		vec3 multi = max( vec3( ao ), ( ( ao * ( 2.0404 * alb - 0.3324 ) + ( - 4.7951 * alb + 0.6417 ) ) * ao + ( 2.7552 * alb + 0.6903 ) ) * ao );
		col *= mix( multi, vec3( 1.0 ), smoothstep( 2.5, 6.0, lum ) );
	}
	if ( uVol > 0.0 ) col += upsampleVolume( z );
	gl_FragColor = vec4( min( max( col, 0.0 ), 60.0 ), 1.0 );
}`;

const COC = /* glsl */`
uniform vec2 uFocus; uniform float uAperture;   // sharp range in metres; aperture already scaled to pixels of this image height
// Signed circle of confusion radius in full resolution pixels: negative in front of the sharp range, positive behind it.
float cocPx( const in float z ) { return clamp( uAperture * ( 1.0 / clamp( z, uFocus.x, uFocus.y ) - 1.0 / z ), - 24.0, 24.0 ); }
`;

// Half resolution colour with firefly suppression, circle of confusion in alpha. Feeds bloom and depth of field.
export const HALF = /* glsl */`
varying vec2 vUv; uniform sampler2D tColor; uniform vec2 uTexel;
${DEPTH}${COC}
void main() {
	vec3 s = vec3( 0.0 ); float n = 0.0;
	for ( int i = 0; i < 4; i ++ ) {
		vec3 c = texture2D( tColor, vUv + ( vec2( i & 1, i >> 1 ) - 0.5 ) * uTexel ).rgb;
		float w = 1.0 / ( 1.0 + max( c.r, max( c.g, c.b ) ) * 0.25 ); s += c * w; n += w;
	}
	gl_FragColor = vec4( s / n, cocPx( viewDist( texture2D( tDepth, vUv ).r ) ) );
}`;

// Scatter-as-gather bokeh with a rounded hexagonal aperture.
export const DOF = /* glsl */`
varying vec2 vUv; uniform sampler2D tHalf; uniform vec2 uTexel; uniform int uSamples; uniform float uMaxCoc;
${NOISE}
void main() {
	vec4 c = texture2D( tHalf, vUv ); float n = float( uSamples ), phi = ign( gl_FragCoord.xy ) * 0.35;
	vec3 s = c.rgb; float w = 1.0, near = 0.0;
	for ( int i = 0; i < uSamples; i ++ ) {
		float r = sqrt( ( float( i ) + 0.6 ) / n ), a = float( i ) * 2.39996323;
		float hex = 0.8660254 / cos( mod( a + 0.35, 1.0471976 ) - 0.5235988 );
		float rad = r * mix( hex, 1.0, 0.35 ) * uMaxCoc; a += phi;
		vec4 t = texture2D( tHalf, vUv + vec2( cos( a ), sin( a ) ) * rad * uTexel );
		float coc = t.a > c.a ? min( abs( t.a ), abs( c.a ) ) : abs( t.a );   // blurred background does not bleed over a sharp foreground
		float k = smoothstep( rad - 0.7, rad + 0.7, coc );
		s += t.rgb * k; w += k; near += t.a < 0.0 ? k : 0.0;
	}
	gl_FragColor = vec4( s / w, clamp( near / n * 1.6, 0.0, 1.0 ) );
}`;

// Lens and film in one pass: chromatic aberration, depth of field mix, bloom, vignette, exposure, AgX, colour LUT.
export const GRADE = /* glsl */`
#include <common>
#include <tonemapping_pars_fragment>
varying vec2 vUv; uniform sampler2D tColor, tDof, tBloom; uniform highp sampler3D tLut;
uniform vec2 uSize; uniform float uCA, uDof, uBloom, uVignette, uGrade, uExposure;
${DEPTH}${COC}
vec3 scene( const in vec2 uv, const in float blend ) {
	vec3 c = texture2D( tColor, uv ).rgb;
	return blend > 0.0 ? mix( c, texture2D( tDof, uv ).rgb, blend ) : c;
}
void main() {
	vec2 q = vUv - 0.5; float aspect = uSize.x / uSize.y; vec2 l = q * vec2( aspect, 1.0 ) / length( vec2( aspect, 1.0 ) ) * 2.0; float r2 = dot( l, l );
	float blend = 0.0;
	if ( uDof > 0.0 ) blend = max( smoothstep( 0.6, 1.8, abs( cocPx( viewDist( texture2D( tDepth, vUv ).r ) ) ) ), texture2D( tDof, vUv ).a );
	vec3 c = scene( vUv, blend );
	if ( uCA > 0.0 ) {
		vec2 o = q * r2 * uCA;                                  // grows with the cube of the distance from the axis
		c.r = scene( vUv - o, blend ).r; c.b = scene( vUv + o, blend ).b;
	}
	if ( uBloom > 0.0 ) c = mix( c, texture2D( tBloom, vUv ).rgb, uBloom );
	if ( uVignette > 0.0 ) { float f = 1.0 / ( 1.0 + r2 * 0.36 * uVignette ); c *= f * f; }   // cos^4 falloff of a real lens
	c = AgXToneMapping( c * uExposure );
	c = sRGBTransferOETF( vec4( c, 1.0 ) ).rgb;
	if ( uGrade > 0.0 ) c = mix( c, texture( tLut, c * ( 31.0 / 32.0 ) + 0.5 / 32.0 ).rgb, uGrade );
	gl_FragColor = vec4( c, 1.0 );
}`;

// Antialiasing resolve (SMAA weights from postprocessing, or a compact FXAA), film grain, dither.
export const FINAL = /* glsl */`
varying vec2 vUv; uniform sampler2D tColor, tWeights; uniform vec2 uTexel; uniform float uSmaa, uGrain, uSeed;
float luma( const in vec3 c ) { return dot( c, vec3( 0.299, 0.587, 0.114 ) ); }
float hash( vec2 p ) { vec3 q = fract( vec3( p.xyx ) * 0.1031 ); q += dot( q, q.yzx + 33.33 ); return fract( ( q.x + q.y ) * q.z ); }
vec3 smaa() {
	vec4 a = vec4( texture2D( tWeights, vUv + vec2( uTexel.x, 0.0 ) ).a, texture2D( tWeights, vUv + vec2( 0.0, uTexel.y ) ).g, texture2D( tWeights, vUv ).br );
	if ( dot( a, vec4( 1.0 ) ) < 1e-5 ) return texture2D( tColor, vUv ).rgb;
	bool h = max( a.x, a.z ) > max( a.y, a.w );
	vec4 o = h ? vec4( a.x, 0.0, a.z, 0.0 ) : vec4( 0.0, a.y, 0.0, a.w );
	vec2 w = h ? a.xz : a.yw; w /= w.x + w.y;
	vec4 p = o * vec4( uTexel, - uTexel ) + vUv.xyxy;
	return w.x * texture2D( tColor, p.xy ).rgb + w.y * texture2D( tColor, p.zw ).rgb;
}
vec3 fxaa() {
	vec3 m = texture2D( tColor, vUv ).rgb;
	float nw = luma( texture2D( tColor, vUv + vec2( - 0.5, - 0.5 ) * uTexel ).rgb ), ne = luma( texture2D( tColor, vUv + vec2( 0.5, - 0.5 ) * uTexel ).rgb );
	float sw = luma( texture2D( tColor, vUv + vec2( - 0.5, 0.5 ) * uTexel ).rgb ), se = luma( texture2D( tColor, vUv + vec2( 0.5, 0.5 ) * uTexel ).rgb );
	float lm = luma( m ), lo = min( lm, min( min( nw, ne ), min( sw, se ) ) ), hi = max( lm, max( max( nw, ne ), max( sw, se ) ) );
	if ( hi - lo < max( 0.04, hi * 0.12 ) ) return m;
	vec2 d = vec2( - ( ( nw + ne ) - ( sw + se ) ), ( nw + sw ) - ( ne + se ) );
	d = clamp( d / ( min( abs( d.x ), abs( d.y ) ) + max( ( nw + ne + sw + se ) * 0.03125, 0.0078 ) ), - 8.0, 8.0 ) * uTexel;
	vec3 a = 0.5 * ( texture2D( tColor, vUv - d / 6.0 ).rgb + texture2D( tColor, vUv + d / 6.0 ).rgb );
	vec3 b = a * 0.5 + 0.25 * ( texture2D( tColor, vUv - d * 0.5 ).rgb + texture2D( tColor, vUv + d * 0.5 ).rgb );
	float lb = luma( b ); return lb < lo || lb > hi ? a : b;
}
void main() {
	vec3 c = uSmaa > 0.0 ? smaa() : fxaa();
	vec2 p = gl_FragCoord.xy + vec2( uSeed * 61.0, uSeed * 37.0 );
	float g = hash( p ) + hash( p + 19.19 ) - 1.0;              // triangular, so quiet areas do not sparkle
	if ( uGrain > 0.0 ) {
		float soft = ( hash( floor( p * 0.5 ) + 7.7 ) - 0.5 ) * 0.7 + g * 0.65;   // two grain sizes
		float l = luma( c ); c += soft * uGrain * ( 0.35 + 2.6 * l * ( 1.0 - l ) );
	}
	gl_FragColor = vec4( c + g / 255.0, 1.0 );
}`;

// Swept volume of a moving object. Vertices facing away from the motion stay at the previous position.
export const VEL_VERT = /* glsl */`
uniform mat4 uPrev, uCur; uniform float uK, uSweep; varying vec4 vNow, vWas; varying float vView;
void main() {
	vec3 a = ( uCur * vec4( position, 1.0 ) ).xyz, b = mix( a, ( uPrev * vec4( position, 1.0 ) ).xyz, uK );
	vNow = projectionMatrix * viewMatrix * vec4( a, 1.0 ); vWas = projectionMatrix * viewMatrix * vec4( b, 1.0 );
	bool back = uSweep > 0.5 && dot( mat3( uCur ) * normal, a - b ) < 0.0;
	gl_Position = back ? vWas : vNow; vView = gl_Position.w;
}`;
export const VEL_FRAG = /* glsl */`
uniform vec2 uSize; uniform float uSweep; varying vec4 vNow, vWas; varying float vView;
${DEPTH}
void main() {
	float z = viewDist( texelFetch( tDepth, ivec2( gl_FragCoord.xy ), 0 ).r );
	if ( vView > z + 0.0015 ) discard;
	vec2 v = ( vNow.xy / vNow.w - vWas.xy / vWas.w ) * 0.5;
	gl_FragColor = vec4( v, 1.0 - uSweep, 1.0 );
}`;

// Light thrown on the wood by the playfield lamps, in field space at low resolution. uLamp: x, z (local metres), height, softness.
export const LAMPS = /* glsl */`
varying vec2 vUv; uniform vec4 uLamp[ LAMP_COUNT ]; uniform vec3 uLampColor[ LAMP_COUNT ]; uniform vec2 uField; uniform float uTime; uniform float uRipple;
void main() {
	vec2 p = vec2( ( vUv.x - 0.5 ) * uField.x, ( 0.5 - vUv.y ) * uField.y ); vec3 s = vec3( 0.0 );
	for ( int i = 0; i < LAMP_COUNT; i ++ ) {
		vec3 c = uLampColor[ i ]; if ( c.r + c.g + c.b < 1e-4 ) continue;
		vec2 v = p - uLamp[ i ].xy; float r2 = dot( v, v ), h = uLamp[ i ].z;
		if ( r2 > 0.05 ) continue;
		float a = atan( v.y, v.x ), r = sqrt( r2 );
		// Moulded lens facets throw spokes and one bright ring: the insert's own caustic.
		float facets = 1.0 + uRipple * ( 0.55 * cos( a * 12.0 + float( i ) ) * smoothstep( 0.6, 1.4, r / uLamp[ i ].w ) + 1.1 * exp( - pow( ( r / uLamp[ i ].w - 1.75 ) * 5.0, 2.0 ) ) );
		float e = h * h / ( ( r2 + h * h ) * ( r2 + h * h ) ) * h * h;
		s += c * e * facets * ( 1.0 - smoothstep( 0.12, 0.22, r ) );
	}
	gl_FragColor = vec4( s, 1.0 );
}`;
