// The ball: 27 mm chrome steel sphere as an equal-angle cube sphere (no poles), with a turned groove whose chamfers are real geometry.
import * as THREE from 'three';
import { BALL } from '../config.js';
import { FACES, atlasUV, faceCoords } from './textures.js';
import { GROOVE } from './materials.js';

const R = BALL.r, FILLET = 4e-5;   // tool-broken edges, 0.04 mm
const ramp = s => s <= GROOVE.floor ? GROOVE.depth : s >= GROOVE.edge ? 0 : GROOVE.depth * (GROOVE.edge - s) / (GROOVE.edge - GROOVE.floor);
const cut = s => { s = Math.abs(s); let d = 0; for (let i = -8; i <= 8; i++) d += ramp(Math.abs(s + i / 8 * FILLET)); return d / 17; };   // depth below the sphere at arc length s from the equator
// rows across half the groove, dense on both edges of the chamfer
const ROWS = [0, 0.25, 0.44, 0.47, 0.50, 0.53, 0.56, 0.675, 0.79, 0.82, 0.85, 0.88, 0.91].map(x => x * 1e-3);
const ROWS_PLAY = [0, 0.46, 0.54, 0.81, 0.89].map(x => x * 1e-3);   // both sides of each broken edge, so the chamfers still catch light
const cache = new Map();

// detail 'play' = 9.4k triangles (relief comes from the normal map), 'photo' = 205k. height(x, y, z) in metres (<= 0): dents as real vertices, photo only.
export function ballGeometry(detail = 'play', height) {
  if (detail !== 'photo') height = undefined;
  const hit = cache.get(detail); if (hit && hit.height === height) return hit.g;
  const [n, side] = detail === 'photo' ? [130, 54] : [28, 10], rowsAt = detail === 'photo' ? ROWS : ROWS_PLAY, pos = [], nor = [], tan = [], uv = [], idx = [], N = new THREE.Vector3(), T = new THREE.Vector3(), up = new THREE.Vector3();
  const vertex = (f, x, y, z) => {   // x, y, z on the unit sphere
    const lat = Math.asin(Math.max(-1, Math.min(1, y))), s = lat * R, d = cut(s), e = 2e-6, inside = Math.abs(s) < GROOVE.edge + 2 * FILLET, r = R - d + (inside || !height ? 0 : height(x, y, z));
    N.set(x, y, z);
    if (inside) { const c = Math.hypot(x, z) || 1; up.set(-y * x / c, c, -y * z / c); N.addScaledVector(up, (cut(s + e) - cut(s - e)) / (2 * e)).normalize(); }   // surface r(s): normal = radial - r' * meridian
    T.set(...FACES[f][1]).addScaledVector(N, -N.dot(T)).normalize();
    pos.push(x * r, y * r, z * r); nor.push(N.x, N.y, N.z); tan.push(T.x, T.y, T.z, 1); uv.push(...atlasUV(f, ...faceCoords(f, x, y, z)));
  };
  const grid = (cols, rows, put) => { const b = pos.length / 3; for (let j = 0; j <= rows; j++) for (let i = 0; i <= cols; i++) put(i / cols, j); for (let j = 0; j < rows; j++) for (let i = 0; i < cols; i++) { const a = b + j * (cols + 1) + i, c = a + cols + 1; idx.push(a, a + 1, c + 1, a, c + 1, c); } };
  const q = Math.PI / 4, g0 = rowsAt.at(-1) / R, v = new THREE.Vector3(), put = (f, a, b, c) => { const [A, U, V] = FACES[f]; v.set(0, 0, 0); for (let i = 0; i < 3; i++) v.setComponent(i, A[i] * a + U[i] * b + V[i] * c); v.normalize(); vertex(f, v.x, v.y, v.z); };
  // side faces: rows of constant latitude at the groove that relax towards the curved edge of the cube face
  const half = [...rowsAt.slice(1).map(s => () => s / R), ...Array.from({ length: side }, (_, k) => top => g0 + (top - g0) * (k + 1) / side)], all = [...half.map((h, i) => { const m = half.length - 1 - i; return t => -half[m](t); }), () => 0, ...half];
  for (let f = 0; f < 4; f++) grid(n, all.length - 1, (t, j) => { const a = (2 * t - 1) * q, lat = all[j](Math.atan(Math.cos(a))); put(f, Math.cos(a), Math.sin(a), Math.tan(lat)); });
  for (const f of [4, 5]) grid(n, n, (t, j) => put(f, 1, Math.tan((2 * t - 1) * q), Math.tan((2 * j / n - 1) * q)));
  const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3)); g.setAttribute('tangent', new THREE.Float32BufferAttribute(tan, 4)); g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2)); g.setIndex(idx);
  g.boundingSphere = new THREE.Sphere(new THREE.Vector3(), R); g.name = 'ball_' + detail; cache.set(detail, { g, height }); return g;
}

export function createBall(mats, { detail = 'play' } = {}) {
  const m = new THREE.Mesh(ballGeometry(detail, mats.ballHeight), mats.ball); m.name = 'ball'; m.castShadow = m.receiveShadow = true; m.userData.dynamic = true; return m;
}
// Swap level of detail in place, e.g. setBallDetail(mesh, 'photo', mats) on entering photo mode.
export function setBallDetail(mesh, detail, mats) { mesh.geometry = ballGeometry(detail, mats.ballHeight); return mesh; }
