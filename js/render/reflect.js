// Real-time reflection and the ball's analytic light on the playfield:
//  - planar reflection of everything above the wood, fed into the varnish as its clearcoat/specular radiance, so Fresnel applies
//  - a small cube map per ball, refreshed a few faces per frame, parallax corrected against the playfield plane
//  - analytic ball occlusion, ball reflective caustic and lamp light on the playfield
import * as THREE from 'three';
import { BALL, FIELD } from '../config.js';
import { target } from './passes.js';

export const MAX_BALLS = 4;
const CUBES = 3;

const VERT_PARS = 'varying vec3 vPlayWorld;\nvoid main() {';
const VERT_MAIN = `#include <project_vertex>
	{ vec4 pw = vec4( transformed, 1.0 );
	#ifdef USE_INSTANCING
	pw = instanceMatrix * pw;
	#endif
	vPlayWorld = ( modelMatrix * pw ).xyz; }`;

// Chains onto whatever onBeforeCompile the material already has.
function extend(material, key, uniforms, pars, beforeLightsEnd, afterLights) {
  if (material.userData.playPatch === key) return;
  material.userData.playPatch = key;
  const prev = material.onBeforeCompile, prevKey = material.customProgramCacheKey;
  material.onBeforeCompile = function (shader, renderer) {
    prev.call(this, shader, renderer);
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader = shader.vertexShader.replace('void main() {', VERT_PARS).replace('#include <project_vertex>', VERT_MAIN);
    let f = shader.fragmentShader.replace('void main() {', 'varying vec3 vPlayWorld;\n' + pars + '\nvoid main() {');
    const put = (marks, code) => {
      const m = marks.find(x => f.includes(x));
      if (m) f = f.replace(m, () => code + '\n' + m); else console.warn(`play: could not patch ${material.name || key}`);
    };
    if (beforeLightsEnd) put(['#include <lights_fragment_end>', '#include <aomap_fragment>'], beforeLightsEnd);
    if (afterLights) put(['#include <aomap_fragment>', 'vec3 totalDiffuse ='], afterLights);
    shader.fragmentShader = f;
  };
  material.customProgramCacheKey = function () { return prevKey.call(this) + '|play-' + key; };
  material.needsUpdate = true;
}

export function createReflections({ renderer, scene, table, keyLight }) {
  const field = table.playfield;
  const surface = field.getObjectByName('playfieldSurface') || table.root.getObjectByName('playfieldSurface');
  const uniforms = {
    uPlane: { value: new THREE.Vector4(0, 1, 0, 0) },              // world plane of the wood: dot(n, p) = w
    uFieldInv: { value: new THREE.Matrix4() },
    uBalls: { value: Array.from({ length: MAX_BALLS }, () => new THREE.Vector4(0, -10, 0, 0)) },   // world centre, w = active
    uKeyPos: { value: new THREE.Vector3() },
    uKeyColor: { value: new THREE.Vector3() },                     // color * intensity
    uKeyDir: { value: new THREE.Vector3() },
    uKeyCone: { value: new THREE.Vector2() },
    uBallCaustic: { value: 1 },
    uBallAO: { value: 1 },
    uLift: { value: 1 },                                           // studio lighting that keeps the ball readable
    uLampMap: { value: null }, uLampGain: { value: 0 },
    uPlanar: { value: null }, uPlanarMatrix: { value: new THREE.Matrix4() }, uPlanarOn: { value: 0 }, uPlanarSize: { value: 512 },
  };

  extend(surface.material, 'field', uniforms, /* glsl */`
uniform vec4 uPlane; uniform mat4 uFieldInv; uniform vec4 uBalls[ ${MAX_BALLS} ];
uniform vec3 uKeyPos, uKeyColor, uKeyDir; uniform vec2 uKeyCone;
uniform float uBallCaustic, uBallAO, uLampGain, uPlanarOn, uPlanarSize;
uniform sampler2D uLampMap, uPlanar; uniform mat4 uPlanarMatrix;
vec4 planarTap( const in vec2 uv, const in float roughness ) {
	// The gap between a mirror image and its contact point is unknown here, so blur by roughness alone.
	float lod = clamp( log2( max( roughness * roughness * uPlanarSize * 0.55, 1.0 ) ), 0.0, 6.0 );
	if ( lod < 0.5 ) return textureLod( uPlanar, uv, lod );
	vec2 o = exp2( lod ) * 0.45 / vec2( textureSize( uPlanar, 0 ) ); lod -= 0.7;   // four taps hide the blocks of a magnified mip
	return 0.25 * ( textureLod( uPlanar, uv + o * vec2( 0.4, 1.0 ), lod ) + textureLod( uPlanar, uv + o * vec2( - 1.0, 0.4 ), lod )
		+ textureLod( uPlanar, uv + o * vec2( - 0.4, - 1.0 ), lod ) + textureLod( uPlanar, uv + o * vec2( 1.0, - 0.4 ), lod ) );
}
// Exact irradiance of key light reflected by a mirror sphere onto the wood: find the reflection point, then use the
// wavefront's two principal radii after reflection (r cos i / 2 and r / (2 cos i)).
float ballCaustic( const in vec3 p, const in vec3 c, const in vec3 n ) {
	vec3 toL = normalize( uKeyPos - c );
	vec3 m = normalize( normalize( p - c ) + toL );
	for ( int i = 0; i < 3; i ++ ) m = normalize( normalize( p - ( c + m * ${BALL.r.toFixed(5)} ) ) + toL );
	vec3 s = c + m * ${BALL.r.toFixed(5)};
	vec3 w = p - s; float d = max( length( w ), 1e-5 ); w /= d;
	float ci = dot( m, toL ), down = - dot( w, n );
	if ( ci < 0.02 || down <= 0.0 ) return 0.0;
	float r1 = ${(BALL.r / 2).toFixed(6)} * ci, r2 = ${(BALL.r / 2).toFixed(6)} / ci;
	return down * r1 * r2 / ( ( r1 + d ) * ( r2 + d ) );
}`, /* glsl */`
	#ifdef RE_IndirectSpecular
	if ( uPlanarOn > 0.0 ) {
		vec3 pn = uPlane.xyz;
		#ifdef USE_CLEARCOAT
			vec3 rn = transformNormalByInverseViewMatrix( geometryClearcoatNormal, viewMatrix );
		#else
			vec3 rn = transformNormalByInverseViewMatrix( geometryNormal, viewMatrix );
		#endif
		vec3 bend = rn - pn * dot( rn, pn );
		vec4 pc = uPlanarMatrix * vec4( vPlayWorld + bend * 0.02, 1.0 );
		vec2 puv = pc.xy / pc.w;
		#ifdef USE_CLEARCOAT
			vec4 pr = planarTap( puv, material.clearcoatRoughness );
			clearcoatRadiance = clearcoatRadiance * ( 1.0 - pr.a * uPlanarOn ) + pr.rgb * uPlanarOn;
		#endif
		vec4 pb = min( planarTap( puv, material.roughness ), vec4( 3.0 ) );
		float bw = uPlanarOn * ( 1.0 - smoothstep( 0.45, 0.8, material.roughness ) );
		radiance = radiance * ( 1.0 - pb.a * bw ) + pb.rgb * bw;
	}
	#endif`, /* glsl */`
	{
		vec3 pn = uPlane.xyz;
		float occ = 1.0, caus = 0.0, contact = 1.0;
		for ( int i = 0; i < ${MAX_BALLS}; i ++ ) {
			if ( uBalls[ i ].w <= 0.0 ) continue;
			vec3 v = uBalls[ i ].xyz - vPlayWorld;
			float d2 = dot( v, v );
			if ( d2 > 0.02 ) continue;
			float h = max( dot( v, pn ), 0.0 );
			// Contact shadow under the ball for every light, tight enough to pin it to the wood.
			vec3 lat = v - pn * dot( v, pn );
			float reach = length( lat ) * ${(1 / BALL.r).toFixed(3)};
			contact *= 1.0 - uBallAO * 0.24 * uBalls[ i ].w * ( 1.0 - smoothstep( 1.0, 5.0, reach ) );                    // wide falloff separates it from pale art
			contact *= 1.0 - uBallAO * 0.78 * uBalls[ i ].w * ( 1.0 - smoothstep( 0.55, 2.1, reach ) ) * ( 1.0 - smoothstep( 1.2, 3.0, h * ${(1 / BALL.r).toFixed(3)} ) );
			// Cosine weighted solid angle of a sphere above a plane.
			occ *= 1.0 - uBallAO * uBalls[ i ].w * clamp( h * ${(BALL.r * BALL.r).toExponential(6)} / ( d2 * sqrt( d2 ) ), 0.0, 1.0 );
			caus += uBalls[ i ].w * ballCaustic( vPlayWorld, uBalls[ i ].xyz, pn );
		}
		// A little under the physical albedo: white ink must stay below the steel's highlights.
		reflectedLight.indirectDiffuse *= occ * contact * 0.84; reflectedLight.directDiffuse *= contact * 0.84;
		vec3 wood = diffuseColor.rgb * ( 1.0 - metalnessFactor ) * RECIPROCAL_PI;
		if ( caus > 0.0 && uBallCaustic > 0.0 ) {
			vec3 kl = uKeyPos - vPlayWorld; float k2 = dot( kl, kl );
			float cone = smoothstep( uKeyCone.x, uKeyCone.y, dot( - normalize( kl ), uKeyDir ) );
			reflectedLight.directDiffuse += wood * uKeyColor * ( caus * uBallCaustic * cone * 0.75 / k2 );
		}
		if ( uLampGain > 0.0 ) {
			vec3 lp = ( uFieldInv * vec4( vPlayWorld, 1.0 ) ).xyz;
			vec2 luv = vec2( lp.x / ${FIELD.W.toFixed(4)} + 0.5, 0.5 - lp.z / ${FIELD.L.toFixed(4)} );
			reflectedLight.directDiffuse += wood * texture2D( uLampMap, luv ).rgb * uLampGain * occ;
		}
	}`);

  // The cover glass lies between the player and everything. Keep its glints, but not a grey veil of dust and dim room.
  table.root.traverse(o => {
    if (!o.isMesh || !/glass/i.test(o.material?.name || '') || /backglass/i.test(o.material.name)) return;
    extend(o.material, 'glass', {}, '', null, `
	reflectedLight.directDiffuse *= 0.2; reflectedLight.indirectDiffuse *= 0.2; reflectedLight.indirectSpecular *= 0.35;`);
  });

  // ---- What the mirror views skip: the wood itself, glass and other transmissive or marked meshes --------------------
  const hideMirror = [], hideCube = [];
  let known = -1;
  const isGlass = o => /glass/i.test(o.name) || /glass/i.test(o.material?.name || '');
  function collect() {
    hideMirror.length = hideCube.length = 0;
    let n = 0;
    table.root.traverse(o => {
      n++;
      if (!o.isMesh) return;
      const m = Array.isArray(o.material) ? o.material[0] : o.material;
      const glass = isGlass(o);
      if (glass || m.transmission > 0) { hideMirror.push(o); hideCube.push(o); }
      else if (o === surface || /^insert/i.test(o.name)) hideMirror.push(o);
    });
    known = n;
  }
  // Hide by layer, not by `visible`: the shadow map renders inside whichever view comes first and must still see everything.
  const HIDDEN = 1 << 2, masks = [];
  keyLight.shadow.camera.layers.enable(2);
  const hide = list => { masks.length = 0; for (const o of list) { masks.push(o.layers.mask); o.layers.mask = HIDDEN; } };
  const show = list => { for (let i = 0; i < list.length; i++) list[i].layers.mask = masks[i]; };

  // ---- Planar reflection ----------------------------------------------------------------------------------------------
  const planarRT = target('planar', { depth: true, generateMipmaps: true, minFilter: THREE.LinearMipmapLinearFilter });
  planarRT.texture.minFilter = THREE.LinearMipmapLinearFilter;
  uniforms.uPlanar.value = planarRT.texture;
  const mirror = new THREE.PerspectiveCamera();
  mirror.matrixAutoUpdate = false; mirror.matrixWorldAutoUpdate = false;
  const n = new THREE.Vector3(), o = new THREE.Vector3(), eye = new THREE.Vector3(), look = new THREE.Vector3(), up = new THREE.Vector3();
  const plane = new THREE.Plane(), clip = new THREE.Vector4(), q = new THREE.Vector4(), rot = new THREE.Matrix4();
  const BIAS = new THREE.Matrix4().set(0.5, 0, 0, 0.5, 0, 0.5, 0, 0.5, 0, 0, 0.5, 0.5, 0, 0, 0, 1);
  const clear = new THREE.Color();

  function renderPlanar(camera) {
    eye.setFromMatrixPosition(camera.matrixWorld);
    const above = n.dot(eye) - n.dot(o);
    if (above < 0.01) { uniforms.uPlanarOn.value = 0; return; }
    look.set(0, 0, -1).applyQuaternion(quat.setFromRotationMatrix(camera.matrixWorld)).add(eye);
    up.set(0, 1, 0).applyQuaternion(quat).reflect(n);
    eye.addScaledVector(n, -2 * above);
    look.addScaledVector(n, -2 * (n.dot(look) - n.dot(o)));
    rot.lookAt(eye, look, up);
    mirror.matrixWorld.copy(rot).setPosition(eye);
    mirror.matrixWorldInverse.copy(mirror.matrixWorld).invert();
    mirror.near = camera.near; mirror.far = camera.far;
    mirror.projectionMatrix.copy(camera.projectionMatrix);
    uniforms.uPlanarMatrix.value.multiplyMatrices(BIAS, mirror.projectionMatrix).multiply(mirror.matrixWorldInverse);
    // Oblique near plane (Lengyel) at the wood, so nothing under it leaks into the picture.
    plane.setFromNormalAndCoplanarPoint(n, o).applyMatrix4(mirror.matrixWorldInverse);
    clip.set(plane.normal.x, plane.normal.y, plane.normal.z, plane.constant - 0.0002);
    const P = mirror.projectionMatrix.elements;
    q.set((Math.sign(clip.x) + P[8]) / P[0], (Math.sign(clip.y) + P[9]) / P[5], -1, (1 + P[10]) / P[14]);
    clip.multiplyScalar(2 / clip.dot(q));
    P[2] = clip.x; P[6] = clip.y; P[10] = clip.z + 1; P[14] = clip.w;
    mirror.projectionMatrixInverse.copy(mirror.projectionMatrix).invert();

    const bg = scene.background; scene.background = null;
    renderer.getClearColor(clear); const a = renderer.getClearAlpha();
    renderer.setClearColor(0x000000, 0);
    hide(hideMirror);
    renderer.setRenderTarget(planarRT); renderer.clear();
    renderer.render(scene, mirror);
    show(hideMirror);
    renderer.setClearColor(clear, a);
    scene.background = bg;
    uniforms.uPlanarOn.value = 1;
  }
  const quat = new THREE.Quaternion();

  // ---- Ball cube maps -------------------------------------------------------------------------------------------------
  // Orientation of THREE.CubeCamera (r187, WebGL): render target cubes are then sampled with the plain world direction.
  const FACES = [[[1, 0, 0], [0, 1, 0]], [[-1, 0, 0], [0, 1, 0]], [[0, 1, 0], [0, 0, -1]], [[0, -1, 0], [0, 0, 1]], [[0, 0, 1], [0, 1, 0]], [[0, 0, -1], [0, 1, 0]]]
    .map(([d, u]) => ({ d: new THREE.Vector3(...d), u: new THREE.Vector3(...u) }));
  const cubeCam = new THREE.PerspectiveCamera(-90, 1, 0.0015, 6);   // negative fov as in THREE.CubeCamera
  const cubeRT = i => {
    const t = new THREE.WebGLCubeRenderTarget(128, { type: THREE.HalfFloatType, generateMipmaps: true, minFilter: THREE.LinearMipmapLinearFilter });
    t.texture.name = 'ballCube' + i; t.texture.isPMREMTexture = true;   // sampled by our own code only; keeps three from converting it
    return t;
  };
  const slots = Array.from({ length: CUBES }, (_, i) => ({
    rt: [cubeRT(i), cubeRT(i)], front: 0, face: 0, ready: false, mesh: null,
    pos: new THREE.Vector3(), next: new THREE.Vector3(),
    u: { uCube: { value: null }, uCubePos: { value: new THREE.Vector3() }, uCubeOn: { value: 0 }, uCubeSize: { value: 128 }, uPlane: uniforms.uPlane, uKeyPos: uniforms.uKeyPos, uLift: uniforms.uLift },
  }));

  function adoptBall(mesh, i) {
    const s = slots[Math.min(i, CUBES - 1)];
    if (mesh.userData.playBall) return;
    mesh.userData.playBall = true;
    const src = mesh.material, m = src.clone();
    m.name = (src.name || 'ball') + '#' + i;
    m.onBeforeCompile = src.onBeforeCompile; m.customProgramCacheKey = src.customProgramCacheKey;
    if (src.defines) m.defines = { ...src.defines };
    extend(m, 'ball', s.u, /* glsl */`
uniform samplerCube uCube; uniform vec3 uCubePos; uniform vec4 uPlane; uniform float uCubeOn, uCubeSize, uLift; uniform vec3 uKeyPos;
vec3 ballCube( const in vec3 viewDir, const in vec3 nrm, const in float roughness ) {
	vec3 r = transformDirectionByInverseViewMatrix( reflect( - viewDir, nrm ), viewMatrix );
	// Re-aim the lookup at the point on the wood this ray really hits; the ball almost touches it.
	float dn = dot( r, uPlane.xyz ), h = dot( vPlayWorld, uPlane.xyz ) - uPlane.w;
	float t = dn < - 1e-4 ? min( max( h, 0.0 ) / - dn, 0.7 ) : 0.7;
	vec3 dir = vPlayWorld + r * t - uCubePos;
	float a = roughness * roughness;
	return textureLod( uCube, dir, max( log2( a * uCubeSize * 1.3 + 1e-4 ), 0.0 ) ).rgb;
}
// The room above the glass is dark, so a real chrome ball would vanish against the art. Light it as a product photographer
// would: a large overhead softbox, a tight key reflection that no plastic can shadow, and a strip light round the rim.
vec3 ballStudio( const in vec3 viewDir, const in vec3 nrm ) {
	vec3 r = transformDirectionByInverseViewMatrix( reflect( - viewDir, nrm ), viewMatrix );
	vec3 l = normalize( uKeyPos - vPlayWorld );
	float up = dot( r, uPlane.xyz ), nv = saturate( dot( nrm, viewDir ) );
	float box = smoothstep( 0.30, 0.62, up ) * ( 0.75 + 0.25 * smoothstep( 0.62, 1.0, up ) );
	float key = smoothstep( 0.925, 0.975, dot( r, l ) );
	float rim = pow( 1.0 - nv, 2.5 ) * smoothstep( - 0.75, 0.2, up );
	return uLift * ( vec3( 0.92, 1.0, 1.04 ) * box * 2.6 + vec3( 1.0, 0.95, 0.86 ) * key * 34.0 + vec3( 0.90, 1.0, 1.05 ) * rim * 2.4 );
}`, /* glsl */`
	#ifdef RE_IndirectSpecular
	if ( uCubeOn > 0.0 ) {
		radiance = mix( radiance, ballCube( geometryViewDir, geometryNormal, material.roughness ), uCubeOn );
		#ifdef USE_CLEARCOAT
			clearcoatRadiance = mix( clearcoatRadiance, ballCube( geometryViewDir, geometryClearcoatNormal, material.clearcoatRoughness ), uCubeOn );
		#endif
	}
	{
		vec3 st = ballStudio( geometryViewDir, geometryNormal );
		radiance = radiance * ( 1.0 + 0.35 * uLift ) + st;
	}
	#endif`);
    m.userData.photoSource = src;
    mesh.material = m;
  }

  function renderFace(s) {
    const back = s.rt[1 - s.front], f = FACES[s.face];
    if (s.face === 0) s.next.setFromMatrixPosition(s.mesh.matrixWorld);
    cubeCam.position.copy(s.next); cubeCam.up.copy(f.u);
    look.copy(s.next).add(f.d); cubeCam.lookAt(look); cubeCam.updateMatrixWorld();
    back.texture.generateMipmaps = s.face === 5;
    renderer.setRenderTarget(back, s.face); renderer.clear();
    renderer.render(scene, cubeCam);
    if (++s.face === 6) {
      s.face = 0; s.front = 1 - s.front; s.ready = true;
      s.pos.copy(s.next); s.u.uCube.value = back.texture; s.u.uCubePos.value.copy(s.pos);
    }
  }

  let turn = 0;
  function renderCubes(balls, faces) {
    let active = 0;
    for (let i = 0; i < CUBES; i++) { const m = balls[i]; slots[i].mesh = m && m.visible ? m : null; if (slots[i].mesh) active++; }
    if (!active) return;
    const planarWas = uniforms.uPlanarOn.value; uniforms.uPlanarOn.value = 0;
    hide(hideCube);
    let budget = faces;
    for (const s of slots) if (s.mesh && !s.ready) {               // first sight of a ball: fill the whole cube at once
      const k = s.mesh.layers.mask; s.mesh.layers.mask = HIDDEN; while (!s.ready) renderFace(s); s.mesh.layers.mask = k; budget = 0;
    }
    while (budget > 0) {
      const s = slots[turn % CUBES];
      if (!s.mesh) { turn++; continue; }
      const k = s.mesh.layers.mask; s.mesh.layers.mask = HIDDEN; renderFace(s); s.mesh.layers.mask = k;
      if (s.face === 0) turn++;
      budget--;
    }
    show(hideCube);
    uniforms.uPlanarOn.value = planarWas;
  }

  return {
    uniforms, surface, slots,
    get hidden() { return hideMirror; },
    adoptBalls(balls) { for (let i = 0; i < balls.length; i++) if (balls[i].isMesh) adoptBall(balls[i], i); },
    refresh() { let c = 0; table.root.traverse(() => c++); if (c !== known) collect(); },
    collect,
    update(balls) {
      field.updateWorldMatrix(true, false);
      n.set(0, 1, 0).transformDirection(field.matrixWorld); o.setFromMatrixPosition(field.matrixWorld);
      uniforms.uPlane.value.set(n.x, n.y, n.z, n.dot(o));
      uniforms.uFieldInv.value.copy(field.matrixWorld).invert();
      const kp = uniforms.uKeyPos.value.setFromMatrixPosition(keyLight.matrixWorld);
      uniforms.uKeyDir.value.setFromMatrixPosition(keyLight.target.matrixWorld).sub(kp).normalize();
      uniforms.uKeyCone.value.set(Math.cos(keyLight.angle), Math.cos(keyLight.angle * (1 - keyLight.penumbra)));
      uniforms.uKeyColor.value.set(keyLight.color.r, keyLight.color.g, keyLight.color.b).multiplyScalar(keyLight.intensity);
      for (let i = 0; i < MAX_BALLS; i++) {
        const b = balls[i], v = uniforms.uBalls.value[i];
        if (!b || !b.visible) { v.w = 0; continue; }
        const e = b.matrixWorld.elements; v.set(e[12], e[13], e[14], 1);
      }
    },
    renderPlanar, renderCubes,
    setCubesOn(on) { for (const s of slots) s.u.uCubeOn.value = on && s.ready ? 1 : 0; },
    setSize(w, h, scale, cubeSize) {
      if (scale > 0) {
        planarRT.setSize(Math.max(1, Math.round(w * scale)), Math.max(1, Math.round(h * scale)));
        uniforms.uPlanarSize.value = planarRT.height;
      }
      for (const s of slots) if (s.u.uCubeSize.value !== cubeSize || s.rt[0].width !== cubeSize) {
        s.rt.forEach(r => r.setSize(cubeSize, cubeSize)); s.u.uCubeSize.value = cubeSize; s.ready = false; s.face = 0;
      }
    },
    dispose() { planarRT.dispose(); slots.forEach(s => s.rt.forEach(r => r.dispose())); },
  };
}
