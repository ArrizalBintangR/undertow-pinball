// The complete machine: playfield, mechanisms and cabinet, modelled in metres and aligned to the colliders in config.js.
// No DOM: the light baker builds it in Node with stub materials. Artwork is attached afterwards by art.js applyArt().
import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three-addons';
import {
  FIELD, BALL, SHOOTER, FLIPPERS, WALLS, GATE, SLINGS, BUMPERS, DROPS, ROLLOVERS, SPINNER, RAMP, INSERTS, GI_BULBS,
  CABINET, PALETTE, toLocal,
} from '../config.js';

const { PI, sin, cos, tan, hypot, atan2, min, max, abs } = Math;
const V3 = (x, y, z) => new THREE.Vector3(x, y, z);
const V2 = (x, y) => new THREE.Vector2(x, y);
const F = (x, y, h = 0) => V3(...toLocal(x, y, h));
const lerp = (a, b, t) => a + (b - a) * t;
const smooth = t => { t = min(1, max(0, t)); return t * t * (3 - 2 * t); };

// ---- Shared dimensions --------------------------------------------------------------------------
const SLAB_T = 0.0125;            // plywood thickness
const RAIL_H = 0.024;             // rails and divider: above the ball's centre, below the ramp
const WALL_H = BALL.r;            // contact height of a rolling ball
const GLASS_SLOPE = 2.5 * PI / 180; // the glass opens towards the back, as on real machines, to clear the ramp
const glassH = y => CABINET.glassAbove + (y - FIELD.L / 2) * tan(GLASS_SLOPE); // underside of the glass, above the wood
const UV_M = 0.25;                // metres covered by one texture tile

// ---- Geometry toolkit ---------------------------------------------------------------------------
// Two levels share one model. 'photo' keeps the full tessellation; 'play' tessellates to a chord error `tol` (metres), about a third of
// a pixel at the player's eye, with single segment bevels shaded round by area weighted normals.
const PHOTO = { photo: true, tol: 0, crease: 0 }, PLAY = { photo: false, tol: 7e-5, crease: 50 };
let Q = PLAY;
const segs = (r, full, least = 6) => Q.photo ? full : min(full, max(least, Math.ceil(PI / Math.sqrt(2 * Q.tol / max(r, 1e-5)))));   // segments round a circle of radius r
const pick = (photo, play) => Q.photo ? photo : play;

// Open addressing hash over quantised integer keys: groups[i] is the first vertex with the same key as vertex i.
function groupBy(n, width, keys) {
  let size = 1; while (size < n * 2) size <<= 1;
  const table = new Int32Array(size).fill(-1), first = new Int32Array(n), mask = size - 1;
  for (let i = 0, o = 0; i < n; i++, o += width) {
    let h = 0; for (let k = 0; k < width; k++) h = Math.imul(h ^ keys[o + k], 0x9E3779B1) ^ (h >>> 15);
    for (h = (h ^ (h >>> 13)) & mask; ; h = (h + 1) & mask) {
      const j = table[h]; if (j < 0) { table[h] = i; first[i] = i; break; }
      let same = true; for (let k = 0, a = j * width; k < width; k++) if (keys[a + k] !== keys[o + k]) { same = false; break; }
      if (same) { first[i] = j; break; }
    }
  }
  return first;
}
// Area weighted vertex normals with a crease limit: big flats stay flat and the bevels round off cleanly.
function weightNormals(geom, crease = 40, exact = false) {
  const g = geom.index ? geom.toNonIndexed() : geom, P = g.attributes.position.array, n = g.attributes.position.count, lim = cos((exact ? crease : max(crease, Q.crease)) * PI / 180);
  const F3 = new Float32Array(n), len = new Float32Array(n / 3), keys = new Int32Array(n * 3), out = new Float32Array(n * 3);
  for (let i = 0; i < n; i += 3) {
    const o = i * 3, ax = P[o], ay = P[o + 1], az = P[o + 2], bx = P[o + 3] - ax, by = P[o + 4] - ay, bz = P[o + 5] - az, cx = P[o + 6] - ax, cy = P[o + 7] - ay, cz = P[o + 8] - az;
    const x = by * cz - bz * cy, y = bz * cx - bx * cz, z = bx * cy - by * cx; F3[i] = x; F3[i + 1] = y; F3[i + 2] = z; len[i / 3] = hypot(x, y, z);
  }
  for (let i = 0; i < n * 3; i++) keys[i] = Math.round(P[i] * 1e6);
  const first = groupBy(n, 3, keys), next = new Int32Array(n).fill(-1), last = new Int32Array(n);
  for (let i = 0; i < n; i++) { if (first[i] !== i) next[last[first[i]]] = i; last[first[i]] = i; }
  for (let i = 0; i < n; i++) {
    const f = i - i % 3, lf = len[f / 3] || 1e-30; let x = 0, y = 0, z = 0;
    for (let j = first[i]; j >= 0; j = next[j]) { const q = j - j % 3, l = len[q / 3]; if (l < 1e-16) continue; if ((F3[f] * F3[q] + F3[f + 1] * F3[q + 1] + F3[f + 2] * F3[q + 2]) >= lim * l * lf) { x += F3[q]; y += F3[q + 1]; z += F3[q + 2]; } }
    const d = hypot(x, y, z) || 1; out[i * 3] = x / d; out[i * 3 + 1] = y / d; out[i * 3 + 2] = z / d;
  }
  g.setAttribute('normal', new THREE.BufferAttribute(out, 3));
  return g;
}

// Triplanar uv in metres. `along` names the axis the grain or brushing follows; it always maps to v.
function boxUV(g, along = 'z', size = UV_M) {
  const p = g.attributes.position, n = g.attributes.normal, uv = new Float32Array(p.count * 2);
  const other = { x: ['y', 'z'], y: ['x', 'z'], z: ['x', 'y'] }[along];
  const get = { x: 'getX', y: 'getY', z: 'getZ' };
  for (let i = 0; i < p.count; i++) {
    const nx = abs(n.getX(i)), ny = abs(n.getY(i)), nz = abs(n.getZ(i)), an = { x: nx, y: ny, z: nz };
    let u, v;
    if (an[along] > an[other[0]] && an[along] > an[other[1]]) { u = other[0]; v = other[1]; }
    else { u = an[other[0]] > an[other[1]] ? other[1] : other[0]; v = along; }
    uv[i * 2] = p[get[u]](i) / size; uv[i * 2 + 1] = p[get[v]](i) / size;
  }
  g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  return g;
}

function mapUV(g, fn) {
  const p = g.attributes.position, uv = new Float32Array(p.count * 2);
  for (let i = 0; i < p.count; i++) { const [u, v] = fn(p.getX(i), p.getY(i), p.getZ(i)); uv[i * 2] = u; uv[i * 2 + 1] = v; }
  g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  return g;
}
const fieldUV = g => mapUV(g, (x, y, z) => [x / FIELD.W + 0.5, (FIELD.L / 2 - z) / FIELD.L]);

const norm2 = ([x, y]) => { const l = hypot(x, y) || 1; return [x / l, y / l]; };
// Polygon with filleted corners as a list of points. r may be a number or one radius per corner.
function fillet(pts, r, seg = 8, closed = true, exact = false) {
  const out = [];
  pts.forEach((p, i) => {
    const R = Array.isArray(r) ? r[i] : r;
    if (!R || (!closed && (i === 0 || i === pts.length - 1))) return out.push(p);
    const a = pts[(i + pts.length - 1) % pts.length], b = pts[(i + 1) % pts.length];
    const u = norm2([a[0] - p[0], a[1] - p[1]]), v = norm2([b[0] - p[0], b[1] - p[1]]);
    const c = u[0] * v[0] + u[1] * v[1], half = Math.acos(min(1, max(-1, c))) / 2;
    if (half > PI / 2 - 0.02) return out.push(p);
    const d = min(R / tan(half), 0.49 * hypot(a[0] - p[0], a[1] - p[1]), 0.49 * hypot(b[0] - p[0], b[1] - p[1]));
    const rad = d * tan(half), m = norm2([u[0] + v[0], u[1] + v[1]]), cd = rad / sin(half);
    const cx = p[0] + m[0] * cd, cy = p[1] + m[1] * cd;
    const s = [p[0] + u[0] * d, p[1] + u[1] * d], e = [p[0] + v[0] * d, p[1] + v[1] * d];
    const n = Q.photo || exact ? seg : min(seg, max(rad > 0.0016 ? 2 : 1, Math.ceil(segs(rad, 64) * (PI - 2 * half) / (2 * PI))));
    const a0 = atan2(s[1] - cy, s[0] - cx); let da = atan2(e[1] - cy, e[0] - cx) - a0;
    while (da > PI) da -= 2 * PI; while (da < -PI) da += 2 * PI;
    for (let k = 0; k <= n; k++) { const t = a0 + da * k / n; out.push([cx + cos(t) * rad, cy + sin(t) * rad]); }
  });
  return out;
}
const shapeOf = pts => new THREE.Shape(pts.map(([x, y]) => V2(x, y)));
const circlePts = (x, y, r, full = 48, a0 = 0, a1 = 2 * PI, n = full <= 8 ? full : segs(r, full, 8)) => Array.from({ length: n }, (_, i) => { const t = a0 + (a1 - a0) * i / (a1 - a0 >= 2 * PI - 1e-6 ? n : n - 1); return [x + cos(t) * r, y + sin(t) * r]; });

// Prism with bevelled edges whose outline stays exactly on pts. z runs 0..h.
function prism(shape, h, bevel = 0.0008, { crease = 40, seg = 3, play = 1 } = {}) {
  if (Array.isArray(shape)) shape = shapeOf(shape);
  const g = new THREE.ExtrudeGeometry(shape, {
    depth: h - 2 * bevel, bevelEnabled: bevel > 0, bevelThickness: bevel, bevelSize: bevel, bevelOffset: -bevel, bevelSegments: Q.photo ? seg : min(seg, play), curveSegments: 32, steps: 1,
  });
  g.translate(0, 0, bevel);
  return weightNormals(g, crease);
}
// Prism standing on the playfield: outline in field coordinates, from height h0 to h1.
function slab(shape, h0, h1, bevel, opt) {
  const g = prism(shape, h1 - h0, bevel, opt);
  g.rotateX(-PI / 2); g.translate(0, h0, FIELD.L / 2);
  return g;
}

const rbox = (w, h, d, r = 0.001, seg = 3) => new RoundedBoxGeometry(w, h, d, pick(seg, 1), min(r, w * 0.499, h * 0.499, d * 0.499));

// Surface of revolution about +y. Corners listed as [r, y, fillet?]; default fillet f.
function lathe(profile, f = 0.0004, seg = 64, least = 6) {
  const pts = fillet(profile, profile.map(p => p[2] ?? f), 5, false).map(([x, y]) => V2(max(0, x), y));
  return weightNormals(new THREE.LatheGeometry(pts, segs(pts.reduce((m, p) => max(m, p.x), 0), seg, least)), 42);
}

// Polyline in 3D with rounded bends, evenly resampled.
function bend(pts, r = 0.004, step = 0.0015) {
  const out = [];
  pts.forEach((p, i) => {
    if (i === 0 || i === pts.length - 1 || r <= 0) return out.push(p.clone());
    const u = pts[i - 1].clone().sub(p), v = pts[i + 1].clone().sub(p), lu = u.length(), lv = v.length();
    u.divideScalar(lu); v.divideScalar(lv);
    const half = u.angleTo(v) / 2;
    if (half > PI / 2 - 0.02) return out.push(p.clone());
    const d = min(r / tan(half), lu * 0.48, lv * 0.48), a = p.clone().addScaledVector(u, d), b = p.clone().addScaledVector(v, d);
    const n = pick(10, 4);
    for (let k = 0; k <= n; k++) { const t = k / n; out.push(a.clone().multiplyScalar((1 - t) ** 2).addScaledVector(p, 2 * t * (1 - t)).addScaledVector(b, t * t)); }
  });
  return out;
}
// Round rod along a polyline, parallel transported, with domed ends (or closed into a loop).
function rod(pts, r, { closed = false, radial = 14, dome = true } = {}) {
  radial = segs(r * 0.6, radial, 5); const cap = pick(4, 2);
  const P = pts.filter((p, i) => i === 0 || p.distanceToSquared(pts[i - 1]) > 1e-12);
  if (closed && P[0].distanceTo(P[P.length - 1]) < 1e-6) P.pop();
  const n = P.length, pos = [], nor = [], uv = [], idx = [];
  const T = P.map((p, i) => {
    const a = closed ? P[(i + n - 1) % n] : P[max(0, i - 1)], b = closed ? P[(i + 1) % n] : P[min(n - 1, i + 1)];
    return b.clone().sub(a).normalize();
  });
  let N = V3(0, 1, 0); if (abs(T[0].y) > 0.9) N.set(1, 0, 0);
  N.addScaledVector(T[0], -N.dot(T[0])).normalize();
  const frames = [N.clone()];
  const q = new THREE.Quaternion();
  for (let i = 1; i < n; i++) { q.setFromUnitVectors(T[i - 1], T[i]); N.applyQuaternion(q); N.addScaledVector(T[i], -N.dot(T[i])).normalize(); frames.push(N.clone()); }
  let twist = 0;
  if (closed) { q.setFromUnitVectors(T[n - 1], T[0]); const e = N.clone().applyQuaternion(q); twist = atan2(V3().crossVectors(e, frames[0]).dot(T[0]), e.dot(frames[0])); }
  const rings = []; let s = 0;
  const ring = (c, t, nn, rr, along, dist) => {
    const b = V3().crossVectors(t, nn), start = pos.length / 3;
    for (let k = 0; k <= radial; k++) {
      const a = 2 * PI * k / radial, d = nn.clone().multiplyScalar(cos(a)).addScaledVector(b, sin(a));
      pos.push(c.x + d.x * rr, c.y + d.y * rr, c.z + d.z * rr);
      const m = d.multiplyScalar(sqrt1(along)).addScaledVector(t, along); nor.push(m.x, m.y, m.z);
      uv.push(k / radial * 2 * PI * r / UV_M, dist / UV_M);
    }
    rings.push(start);
  };
  const sqrt1 = a => Math.sqrt(max(0, 1 - a * a));
  if (!closed && dome) for (let k = 0; k < cap; k++) { const a = PI / 2 * (1 - k / cap); ring(P[0].clone().addScaledVector(T[0], -sin(a) * r), T[0], frames[0], cos(a) * r, -sin(a), 0); }
  for (let i = 0; i < n + (closed ? 1 : 0); i++) {
    const j = i % n; if (i) s += P[j].distanceTo(P[(i - 1) % n]);
    const nn = frames[j].clone();
    if (closed) { if (i === n) nn.copy(frames[0]); else nn.applyAxisAngle(T[j], twist * i / n); }
    ring(P[j], T[j], nn, r, 0, s);
  }
  if (!closed && dome) for (let k = 1; k <= cap; k++) { const a = PI / 2 * k / cap; ring(P[n - 1].clone().addScaledVector(T[n - 1], sin(a) * r), T[n - 1], frames[n - 1], cos(a) * r, sin(a), s); }
  for (let i = 0; i + 1 < rings.length; i++) for (let k = 0; k < radial; k++) { const a = rings[i] + k, b = rings[i + 1] + k; idx.push(a, a + 1, b, b, a + 1, b + 1); }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3)); g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(idx); return g;
}

const at = (g, x, y, z) => { g.translate(x, y, z); return g; };
const onField = (g, x, y, h = 0) => at(g, ...toLocal(x, y, h));

// Concatenate and weld. `drop(ax..cz)` may discard triangles nobody can see.
function mergeAll(list, drop) {
  let nv = 0, ni = 0; const tint = list.some(g => g.attributes.color);
  for (const g of list) { nv += g.attributes.position.count; ni += g.index ? g.index.count : g.attributes.position.count; }
  const S = tint ? 11 : 8, V = new Float32Array(nv * S), I = new Uint32Array(ni); let v = 0, k = 0;
  for (const g of list) {
    const p = g.attributes.position.array, n = g.attributes.normal.array, t = g.attributes.uv.array, c = g.attributes.color?.array, count = g.attributes.position.count;
    for (let i = 0; i < count; i++) { const o = (v + i) * S; V[o] = p[i * 3]; V[o + 1] = p[i * 3 + 1]; V[o + 2] = p[i * 3 + 2]; V[o + 3] = n[i * 3]; V[o + 4] = n[i * 3 + 1]; V[o + 5] = n[i * 3 + 2]; V[o + 6] = t[i * 2]; V[o + 7] = t[i * 2 + 1]; if (tint) for (let j = 0; j < 3; j++) V[o + 8 + j] = c ? c[i * 3 + j] : 1; }
    const ix = g.index?.array, m = ix ? g.index.count : count; for (let i = 0; i < m; i++) I[k++] = (ix ? ix[i] : i) + v;
    v += count;
  }
  const K = new Int32Array(nv * S); for (let i = 0; i < nv * S; i++) K[i] = Math.round(V[i] * (i % S < 3 ? 1e7 : i % S < 6 ? 2e3 : 2e4));
  const first = groupBy(nv, S, K), id = new Int32Array(nv).fill(-1), idx = []; let used = 0; const order = [];
  for (let i = 0; i < ni; i += 3) {
    const a = first[I[i]], b = first[I[i + 1]], c = first[I[i + 2]]; if (a === b || b === c || a === c) continue;
    if (drop && !Q.photo && drop(V, a * S, b * S, c * S)) continue;
    for (const q of [a, b, c]) { if (id[q] < 0) { id[q] = used++; order.push(q); } idx.push(id[q]); }
  }
  const g = new THREE.BufferGeometry(), attr = (name, off, w) => { const A = new Float32Array(used * w); for (let i = 0; i < used; i++) for (let j = 0; j < w; j++) A[i * w + j] = V[order[i] * S + off + j]; g.setAttribute(name, new THREE.BufferAttribute(A, w)); };
  attr('position', 0, 3); attr('normal', 3, 3); attr('uv', 6, 2); if (tint) attr('color', 8, 3);
  g.setIndex(new THREE.BufferAttribute(used < 65536 ? new Uint16Array(idx) : new Uint32Array(idx), 1));
  return g;
}

// ---- Fasteners and small parts --------------------------------------------------------------------
function screw(r = 0.0032, h = 0.0016, seg = 28) {
  if (!Q.photo) return boxUV(lathe([[r, 0, 0], [r, h * 0.35, 0], [r * 0.72, h * 0.86, 0], [r * 0.40, h, 0], [r * 0.30, h * 0.5, 0], [0, h * 0.5, 0]], 0, 14, 7), 'y');   // domed head with a Phillips recess shown as four sunk facets
  const g = lathe([[0, h * 0.62, 0], [r * 0.34, h * 0.66, 0], [r * 0.40, h, 0.0001], [r * 0.72, h * 0.86, r * 0.3], [r, h * 0.28, r * 0.2], [r, 0, 0], [0, 0, 0]].reverse(), 0, seg);
  const p = g.attributes.position;
  for (let i = 0; i < p.count; i++) { const x = p.getX(i), z = p.getZ(i), d = hypot(x, z); if (d > r * 0.3 && d < r * 0.5) { const a = abs(sin(2 * atan2(z, x))); p.setY(i, p.getY(i) - h * 0.3 * (1 - a)); } }
  return boxUV(weightNormals(g, 50), 'y');
}
function hexNut(r = 0.0032, h = 0.0024) {
  if (!Q.photo) return boxUV(weightNormals(new THREE.LatheGeometry([V2(r, 0), V2(r, h * 0.82), V2(r * 0.86, h), V2(0, h)], 6), 20, true), 'y');
  const g = prism(fillet(circlePts(0, 0, r, 6), r * 0.08, 2), h, r * 0.12); g.rotateX(-PI / 2); return boxUV(g, 'x');
}
const post = (r, h, collar = 0) => lathe([[0, 0, 0], [r + collar, 0, 0], [r + collar, 0.0022, 0.0006], [r, 0.0032, 0.0006], [r, h - 0.003, 0.0004], [r * 1.12, h - 0.0026, 0.0003], [r * 1.12, h, 0.0005], [0, h, 0]], 0.0004, 36);

// detail 'play' is what the rasteriser draws; toPhoto() swaps the full model into the same meshes and toPlay() swaps it back.
export function createTable(mats, { detail = 'play' } = {}) {
  const pool = new Map(), table = build(mats, detail, pool), other = {};
  const swap = to => {
    if (table.detail === to) return table;
    other[table.detail] = new Map(table.meshes.map(m => [m.name, m.geometry]));
    other[to] ??= new Map(build(mats, to, pool).meshes.map(m => [m.name, m.geometry]));
    for (const m of table.meshes) { const g = other[to].get(m.name); if (g) m.geometry = g; }
    table.detail = to; return table;
  };
  table.toPhoto = () => swap('photo'); table.toPlay = () => swap('play');
  table.setLamps({ gi: 1 });
  return table;
}

function build(mats, detail, pool) {
  Q = detail === 'photo' ? PHOTO : PLAY;
  const root = new THREE.Group(); root.name = 'machine';
  const playfield = new THREE.Group(); playfield.name = 'playfield'; playfield.rotation.x = FIELD.pitch;
  root.add(playfield);
  const casters = [], meshes = [];
  const once = (name, make) => { let m = pool.get(name); if (!m) pool.set(name, m = make()); return m; };   // both levels share every material

  // ---- Materials derived from the shared set ----
  // Material.clone drops shader hooks, so carry them over.
  const derive = (src, props = {}, name, after) => once(name, () => {
    const m = src.clone();
    if (Object.hasOwn(src, 'onBeforeCompile')) m.onBeforeCompile = src.onBeforeCompile;
    if (Object.hasOwn(src, 'customProgramCacheKey')) m.customProgramCacheKey = src.customProgramCacheKey;
    for (const [k, v] of Object.entries(props)) { if (m[k]?.isColor) m[k].set(v); else if (k in m) m[k] = v; }
    m.name = name; after?.(m);
    return m;
  });
  const M = {
    steel: mats.brushedSteel, chrome: mats.chrome, brass: mats.brass, wood: mats.wood, cabinet: mats.cabinet, petrol: mats.cabinet,
    acrylic: mats.acrylic, glass: mats.glass, bulb: mats.bulb,
    rubberRed: derive(mats.rubber, { color: PALETTE.coral }, 'rubberCoral'),
    rubberBone: derive(mats.rubber, { color: '#d9ccb2' }, 'rubberBone'),
    // every black part is one powder coat, and every painted steel part shares the cabinet lacquer: fewer draw calls
    trim: derive(mats.blackMetal, { color: '#15181a', roughness: 0.34, clearcoat: 0.6, clearcoatRoughness: 0.25 }, 'powderCoat'),
    turned: mats.turnedSteel ?? mats.chrome,   // brushed around the part's own y axis, so never merged
    satin: derive(mats.brushedSteel, { map: null, normalMap: null, roughnessMap: null, anisotropyMap: null, anisotropy: 0, roughness: 0.34, color: '#c9c8c4' }, 'satinSteel'),
    bone: derive(mats.plastic, { color: PALETTE.bone }, 'plasticBone'),
    coral: derive(mats.plastic, { color: PALETTE.coral }, 'plasticCoral'),
    // drop targets: vertex colour takes the coral plastic to bone on the roundel
    target: derive(mats.target, { vertexColors: true }, 'targetPainted'),
    filament: once('filament', () => new THREE.MeshPhysicalMaterial({ name: 'filament', color: '#2a1a0c', emissive: '#ffb469', emissiveIntensity: 60, roughness: 1 })),
  };
  M.black = M.recess = M.trim;
  // Surfaces that receive painted artwork. Without a map they keep a sensible flat colour, which is what the baker sees.
  // They start from the lacquered cabinet, whose surface maps are rescaled so scratches and dust keep their real size on uv 0..1 panels.
  const resize = (m, w, h) => {
    for (const k of ['normalMap', 'roughnessMap', 'aoMap', 'clearcoatNormalMap', 'clearcoatRoughnessMap']) {
      if (!m[k]) continue;
      const t = m[k].clone(); t.repeat.set(m[k].repeat.x * w / UV_M, m[k].repeat.y * h / UV_M); t.needsUpdate = true; m[k] = t;
    }
    return m;
  };
  const paint = (color, name, w, h) => derive(mats.cabinet, { color, map: null }, name, m => resize(m, w, h));
  const art = {
    plastics: derive(mats.plastic, { color: '#c9b795' }, 'plasticsArt', m => resize(m, FIELD.W, FIELD.L)),
    apron: paint('#0d4a4e', 'apronArt', 0.514, 0.146),
    side: paint('#0b3b3f', 'sideArt', 1.378, 0.505),
    front: paint('#0b3b3f', 'frontArt', 0.536, 0.262),
    back: paint('#0b3b3f', 'backboardArt', 0.502, 0.088),
    backglass: once('backglassArt', () => new THREE.MeshPhysicalMaterial({ name: 'backglassArt', color: '#101010', roughness: 0.04, emissive: '#5f8a86', emissiveIntensity: 0.6 })),
    display: once('displayArt', () => new THREE.MeshPhysicalMaterial({ name: 'displayArt', color: '#050505', roughness: 0.05, emissive: '#7a2c12', emissiveIntensity: 1 })),
  };

  // ---- Static parts are gathered per material and merged ----
  const bins = { pf: new Map(), cab: new Map() };
  const put = (space, mat, g) => { const b = bins[space]; if (!g.attributes.uv) boxUV(g); if (!b.has(mat)) b.set(mat, []); b.get(mat).push(g); };
  const pf = (mat, ...gs) => gs.forEach(g => put('pf', mat, g));
  const cab = (mat, ...gs) => gs.forEach(g => put('cab', mat, g));
  const mesh = (name, geoms, mat, parent = playfield, { cast = true, receive = true, dynamic = false } = {}) => {
    const m = new THREE.Mesh(Array.isArray(geoms) ? mergeAll(geoms) : geoms, mat);
    m.name = name; m.castShadow = cast; m.receiveShadow = receive;
    if (dynamic) m.userData.dynamic = true;
    if (cast) casters.push(m);
    meshes.push(m);
    parent.add(m); return m;
  };
  const group = (name, x, y, h, parent = playfield) => { const g = new THREE.Group(); g.name = name; g.position.set(...toLocal(x, y, h)); g.userData.dynamic = true; parent.add(g); return g; };

  // ================================================================================================
  // Playfield wood
  // ================================================================================================
  {
    const g = new THREE.PlaneGeometry(FIELD.W, FIELD.L, pick(170, 14), pick(352, 28)); g.rotateX(-PI / 2);
    fieldUV(g); g.setAttribute('uv1', g.attributes.uv.clone());
    mesh('playfieldSurface', g, mats.playfield, playfield, { cast: false });
    pf(M.wood, boxUV(at(rbox(FIELD.W, SLAB_T, FIELD.L, 0.0008), 0, -SLAB_T / 2 - 0.0004, 0)));
  }

  // Side rails, arch rail and shooter lane divider: hardwood with eased edges, inner faces on the colliders.
  const { x: ax, y: ay, r: ar } = FIELD.arch, hw = FIELD.W / 2;
  const GUIDE_T = 0.0012;
  for (const s of [-1, 1]) {
    pf(M.wood, boxUV(slab(fillet([[s * FIELD.xMax, 0], [s * hw, 0], [s * hw, ay], [s * FIELD.xMax, ay]], 0.0004, 2), 0, RAIL_H, 0.0009)));
  }
  {
    const R = ar + GUIDE_T, n = pick(120, 64), sh = [[-hw, ay], [-R, ay]];
    for (let i = 1; i < n; i++) { const a = PI - PI * i / n; sh.push([ax + cos(a) * R, ay + sin(a) * R]); }
    sh.push([R, ay], [hw, ay], [hw, FIELD.L], [-hw, FIELD.L]);
    pf(M.wood, boxUV(slab(sh, 0, RAIL_H, 0.0009, { crease: 30 }), 'x'));
    // steel ball guide: a sprung strip following the arch, standing a little proud of the wood, inner face at r
    const inner = [], outer = [];
    for (let i = 0; i <= n; i++) { const a = PI - PI * i / n; inner.push([ax + cos(a) * ar, ay + sin(a) * ar]); outer.push([ax + cos(a) * (R - 0.0001), ay + sin(a) * (R - 0.0001)]); }
    const strip = slab([...inner, ...outer.reverse()], 0.0004, RAIL_H + 0.003, 0.0003, { crease: 30, seg: 2 });
    pf(M.steel, mapUV(strip, (x, y, z) => [y / UV_M, atan2(FIELD.L / 2 - z - ay, x) * ar / UV_M]));
    // wood screws along the arch rail
    for (const a of [12, 28, 62, 90, 118, 152, 168]) { const t = a * PI / 180, rr = R + (a > 80 && a < 100 ? 0.0036 : 0.006); const x = cos(t) * rr, y = ay + sin(t) * rr; if (abs(x) < hw - 0.004 && y < FIELD.L - 0.003) pf(M.brass, onField(screw(0.0026, 0.0013), x, y, RAIL_H)); }
  }
  {
    const d = WALLS.find(w => w.id === 'divider'), [x, y1] = d.pts[1], h = d.t / 2;
    pf(M.wood, boxUV(slab(fillet([[x - h, 0], [x + h, 0], [x + h, y1], [x - h, y1]], [0, 0, h, h], 10), 0, RAIL_H, 0.0009)));
    pf(M.brass, ...[0.18, 0.34, 0.52, 0.7].map(y => onField(screw(0.0024, 0.0012), x, y, RAIL_H)));
  }
  for (const w of WALLS.filter(w => w.id === 'bank')) {   // filler block behind the drop targets
    const q = [...w.pts, [FIELD.xMin, w.pts.at(-1)[1]]];
    pf(M.wood, boxUV(slab(fillet(area(q) > 0 ? q : q.reverse(), 0.0012, 3), 0, RAIL_H, 0.0009)));
  }

  // Backboard behind the arch, closing the box up to the glass
  {
    const top = glassH(FIELD.L) - 0.004, g = at(rbox(FIELD.W - 0.002, top - 0.001, 0.008, 0.0012), 0, top / 2, -FIELD.L / 2 - 0.0045);
    pf(M.petrol, boxUV(g, 'x'));
    const panel = new THREE.PlaneGeometry(FIELD.W - 0.012, top - RAIL_H - 0.006); panel.translate(0, RAIL_H + 0.002 + (top - RAIL_H - 0.006) / 2, -FIELD.L / 2 - 0.0002);
    mesh('backboardArt', panel, art.back, playfield, { cast: false });
  }

  // ================================================================================================
  // Wire guides
  // ================================================================================================
  const wirePost = (x, y, h) => pf(M.brass, boxUV(onField(lathe([[0, 0, 0], [0.0042, 0, 0], [0.0042, 0.0009, 0.0003], [0.0026, 0.0014, 0.0003], [0.0026, h, 0.0004], [0, h, 0]], 0.0003, 28), x, y), 'y'));
  for (const w of WALLS.filter(w => w.kind === 'wire')) {
    const r = w.t / 2, P = w.pts, a = P[0], b = P[P.length - 1];
    const ends = [[a, P[1]], [b, P[P.length - 2]]].map(([p, q]) => { const u = norm2([p[0] - q[0], p[1] - q[1]]); return [p[0] + u[0] * 0, p[1] + u[1] * 0]; });
    // One bent rod: down into the wood at each end, running at ball height between.
    const line = [F(ends[0][0], ends[0][1], -0.002), ...P.map(p => F(p[0], p[1], WALL_H + 0.0015)), F(ends[1][0], ends[1][1], -0.002)];
    line[1] = F(...ends[0], WALL_H + 0.0015); line[line.length - 2] = F(...ends[1], WALL_H + 0.0015);
    pf(M.chrome, rod(bend(line, 0.005), r, { radial: 20 }));
    const low = P.map(p => F(p[0], p[1], 0.0062)); pf(M.chrome, rod(bend(low, 0.005), r * 0.72, { radial: 14 }));
    for (const e of ends) wirePost(e[0], e[1], 0.003);
    P.slice(1, -1).forEach(p => { pf(M.chrome, rod([F(p[0], p[1], -0.002), F(p[0], p[1], WALL_H)], r * 0.9)); wirePost(p[0], p[1], 0.003); });
  }

  // ================================================================================================
  // Rollovers: spring wire in a routed slot
  // ================================================================================================
  for (const o of ROLLOVERS) {
    const L = 0.019, w = 0.0021;
    pf(M.recess, onField(slabAt(fillet([[-w, -L], [w, -L], [w, L], [-w, L]], w, 8), 0.0003), o.x, o.y));
    pf(M.brass, onField(slabAt(ringShape(fillet([[-w - 0.0013, -L - 0.0013], [w + 0.0013, -L - 0.0013], [w + 0.0013, L + 0.0013], [-w - 0.0013, L + 0.0013]], w + 0.0012, 8), fillet([[-w, -L], [w, -L], [w, L], [-w, L]], w, 8)), 0.0004, 0.0001), o.x, o.y));
    pf(M.chrome, rod(bend([F(o.x, o.y - 0.014, -0.001), F(o.x, o.y - 0.0085, 0.0046), F(o.x, o.y + 0.0085, 0.0046), F(o.x, o.y + 0.014, -0.001)], 0.006), 0.0009, { radial: 12 }));
  }
  function slabAt(shape, h, bevel = 0.0001) { const g = prism(shape, h, bevel, { seg: 1 }); g.rotateX(-PI / 2); return boxUV(g); }
  function ringShape(outer, inner) { const s = shapeOf(outer); s.holes.push(new THREE.Path(inner.map(p => V2(...p)))); return s; }

  // ================================================================================================
  // Inserts
  // ================================================================================================
  const insertMeshes = {};
  for (const n of INSERTS) {
    let pts;
    if (n.shape === 'circle') pts = circlePts(0, 0, n.r, 64);
    else { const r = n.r; pts = fillet([[r * 1.25, 0], [-r * 0.75, r * 0.95], [-r * 0.35, 0], [-r * 0.75, -r * 0.95]], [r * 0.16, r * 0.16, r * 0.1, r * 0.16], 6).map(([x, y]) => [x * cos(n.dir) - y * sin(n.dir), x * sin(n.dir) + y * cos(n.dir)]); }
    const k = n.shape === 'circle' ? 2 : 2.6;
    const g = prism(pts, 0.0012, 0.00025, { seg: 2 }); g.rotateX(-PI / 2);
    mapUV(g, (x, y, z) => [x / (k * n.r) + 0.5, -z / (k * n.r) + 0.5]);
    const mat = once(`insert_${n.key}`, () => { const m = mats.insert(n.color); m.name = `insert_${n.key}`; if (!m.emissive.r && !m.emissive.g && !m.emissive.b) m.emissive.set(n.color); return m; });
    const m = mesh(`insert_${n.key}`, onField(g, n.x, n.y, -0.0009), mat, playfield, { cast: false });
    insertMeshes[n.key] = m;
  }

  // ================================================================================================
  // Slingshots
  // ================================================================================================
  for (const s of SLINGS) {
    const cx = (s.v[0][0] + s.v[1][0] + s.v[2][0]) / 3, cy = (s.v[0][1] + s.v[1][1] + s.v[2][1]) / 3;
    const ccw = area(s.v) > 0 ? s.v : [...s.v].reverse();
    const bandR = 0.0021;
    // rubber hull: every outer face lies exactly s.r from the collider triangle
    const hull = offsetHull(ccw, s.r - bandR, pick(10, 4));
    for (const h of [WALL_H + 0.0045, WALL_H - 0.0015]) pf(h > WALL_H ? M.rubberBone : M.rubberBone, boxUV(rod(bend(hull.map(p => F(p[0], p[1], h)), 0), bandR, { closed: true, radial: 18 }), 'y'));
    for (const v of s.v) {
      const u = norm2([cx - v[0], cy - v[1]]), x = v[0] + u[0] * 0.0012, y = v[1] + u[1] * 0.0012;
      pf(M.coral, boxUV(onField(post(0.0029, 0.029), x, y), 'y'));
      pf(M.steel, onField(hexNut(0.0032, 0.0022), x, y, 0.0322));
      pf(M.steel, boxUV(onField(lathe([[0, 0, 0], [0.0042, 0, 0], [0.0042, 0.0005, 0.0002], [0, 0.0005, 0]], 0.0002, 28), x, y, 0.0318), 'y'));
      pf(M.chrome, boxUV(onField(lathe([[0.0016, 0, 0], [0.0016, 0.0032, 0.0008], [0, 0.0034, 0]], 0.0004, 20), x, y, 0.034), 'y'));
    }
    // translucent plastic, artwork in field coordinates
    const plate = slab(offsetHull(ccw, 0.0068, pick(16, 5)), 0.0292, 0.0318, 0.0005, { crease: 35 });
    pf(art.plastics, fieldUV(plate));
    // kicker arm and coil bracket behind the live face
    const a = s.v[0], b = s.v[2], mx = lerp(a[0], b[0], 0.5), my = lerp(a[1], b[1], 0.5), ang = atan2(b[1] - a[1], b[0] - a[0]);
    const inward = norm2([cx - mx, cy - my]);
    const arm = rbox(0.013, 0.017, 0.0022, 0.0006); arm.rotateY(ang); pf(M.black, boxUV(onField(arm, mx + inward[0] * 0.0032, my + inward[1] * 0.0032, 0.0135), 'y'));
    const br = rbox(0.018, 0.0016, 0.010, 0.0004); br.rotateY(ang); pf(M.steel, boxUV(onField(br, mx + inward[0] * 0.0092, my + inward[1] * 0.0092, 0.0012), 'x'));
    pf(M.brass, onField(screw(0.0022, 0.0011), mx + inward[0] * 0.0105, my + inward[1] * 0.0105, 0.002));
  }
  function area(v) { let s = 0; for (let i = 0; i < v.length; i++) { const a = v[i], b = v[(i + 1) % v.length]; s += a[0] * b[1] - b[0] * a[1]; } return s / 2; }
  // Minkowski sum of a counter-clockwise polygon and a disc
  function offsetHull(v, d, seg) {
    const out = [];
    v.forEach((p, i) => {
      const a = v[(i + v.length - 1) % v.length], b = v[(i + 1) % v.length];
      let t0 = atan2(-(p[0] - a[0]), p[1] - a[1]), t1 = atan2(-(b[0] - p[0]), b[1] - p[1]); while (t1 < t0) t1 += 2 * PI;
      for (let k = 0; k <= seg; k++) { const t = lerp(t0, t1, k / seg); out.push([p[0] + cos(t) * d, p[1] + sin(t) * d]); }
    });
    return out;
  }

  // ================================================================================================
  // Pop bumpers
  // ================================================================================================
  const bumperRings = [], bumperCaps = [], RING_UP = 0.0265, RING_DROP = 0.010;
  for (const b of BUMPERS) {
    const r = b.r, put1 = (mat, g) => pf(mat, onField(g.attributes.uv ? g : boxUV(g, 'y'), b.x, b.y));
    // skirt: flared dish whose rim sits on the collider at ball height
    put1(M.bone, boxUV(lathe([[0, 0, 0], [r * 0.84, 0, 0], [r * 0.86, 0.0022, 0.0008], [r * 0.80, 0.0042, 0.002], [r * 0.84, 0.0088, 0.004], [r, 0.0118, 0.0008], [r, 0.0152, 0.0012], [r * 0.90, 0.0162, 0.0006], [r * 0.80, 0.0150, 0.001], [0, 0.0150, 0]], 0.0008, 96), 'y'));
    // fluted column
    const col = lathe([[r * 0.70, 0.0145, 0], [r * 0.70, 0.0420, 0.0006], [r * 0.76, 0.0424, 0.0004], [r * 0.76, 0.0440, 0.0006], [0, 0.0440, 0]], 0.0006, 120, 60);
    flute(col, 20, 0.0011, y => y < 0.041); put1(M.coral, boxUV(col, 'y'));
    // two guide rods
    for (const s of [-1, 1]) pf(M.chrome, rod([F(b.x + s * r * 0.80, b.y, 0.012), F(b.x + s * r * 0.80, b.y, 0.044)], 0.0011, { radial: 12 }));

    const ring = lathe([[r * 0.76, 0.0012, 0.0004], [r * 1.03, -0.0014, 0.0006], [r * 1.07, -0.0006, 0.0006], [r * 1.05, 0.0018, 0.0006], [r * 0.80, 0.0038, 0.0008], [r * 0.76, 0.0036, 0.0004], [r * 0.76, 0.0012, 0]], 0.0006, 96, 44);
    const rg = group(`bumperRing_${b.id}`, b.x, b.y, RING_UP); mesh(`bumperRingMesh_${b.id}`, boxUV(ring, 'y'), M.chrome, rg, { dynamic: true }); bumperRings.push(rg);

    // cap: a scalloped mushroom, open underneath, 1.8 mm wall
    const R = r * 1.17, t = 0.0018, prof = [];
    const dome = (rr, h0, h1, n) => Array.from({ length: n + 1 }, (_, i) => { const a = PI / 2 * i / n; return [rr * cos(a) ** 0.72, h0 + (h1 - h0) * sin(a), 0]; });
    prof.push(...dome(R - t, 0.0005, 0.0100, pick(14, 3)).reverse(), [R - t, -0.0040, 0.0004], [R - t * 0.2, -0.0040, 0.0006], [R, -0.0022, 0.0006], ...dome(R, 0.0022, 0.0124, pick(22, 11)).slice(1));
    const cap = new THREE.LatheGeometry(fillet(prof, prof.map(p => p[2] ?? 0), 4, false).map(p => V2(max(0, p[0]), p[1])), pick(128, 80));
    { // sixteen lobes, plus two raised rings on the dome
      const p = cap.attributes.position;
      for (let i = 0; i < p.count; i++) { const x = p.getX(i), y = p.getY(i), z = p.getZ(i), d = hypot(x, z); if (d < 1e-6) continue; const k = 1 - 0.022 * smooth((d / R - 0.62) / 0.3) * (0.5 - 0.5 * cos(16 * atan2(z, x))); const bump = 0.0006 * (Math.exp(-(((d / R - 0.40) / 0.02) ** 2)) + Math.exp(-(((d / R - 0.60) / 0.02) ** 2))) * (y > 0.004 ? 1 : 0); p.setXYZ(i, x * k, y + bump, z * k); }
    }
    const capG = mapUV(weightNormals(cap, 50), (x, y, z) => [x / (2 * R) + 0.5, -z / (2 * R) + 0.5]);
    const capMat = derive(mats.bumperCap, {}, `bumperCap_${b.id}`, m => { if (!m.emissive.r && !m.emissive.g && !m.emissive.b) m.emissive.set(PALETTE.coral); });
    bumperCaps.push(mesh(`bumperCap_${b.id}`, onField(capG, b.x, b.y, 0.0480), capMat));
    put1(M.brass, at(boxUV(lathe([[0, 0, 0], [0.0062, 0, 0], [0.0062, 0.0008, 0.0003], [0.0046, 0.0014, 0.0004], [0.0040, 0.0026, 0.0008], [0, 0.0030, 0]], 0.0004, 40), 'y'), 0, 0.0601, 0));
    // lamp under the cap
    bulb(b.x, b.y, 0.0440, 0.8);
  }
  function flute(g, n, depth, when) {
    const p = g.attributes.position;
    for (let i = 0; i < p.count; i++) { const x = p.getX(i), z = p.getZ(i), y = p.getY(i), d = hypot(x, z); if (d < 0.004 || !when(y)) continue; const k = 1 - depth / d * (0.5 - 0.5 * cos(n * atan2(z, x))); p.setX(i, x * k); p.setZ(i, z * k); }
    const g2 = weightNormals(g, 50); g.setAttribute('normal', g2.attributes.normal); g.setAttribute('position', g2.attributes.position); g.setIndex(null);
  }

  // ================================================================================================
  // Bulbs (T5 wedge: brass collar, glass envelope, coiled filament)
  // ================================================================================================
  function bulb(x, y, base, s = 1) {
    const b = (mat, g) => { g.scale(s, s, s); pf(mat, onField(g, x, y, base)); };
    b(M.black, boxUV(lathe([[0, 0, 0], [0.0036, 0, 0], [0.0036, 0.0028, 0.0005], [0, 0.0028, 0]], 0.0004, 32), 'y'));
    b(M.brass, boxUV(lathe([[0.0027, 0.0026, 0], [0.0027, 0.0050, 0.0003], [0, 0.0050, 0]], 0.0003, 32), 'y'));
    const env = lathe([[0.0020, 0.0046, 0], [0.0024, 0.0062, 0.001], [0.0027, 0.0082, 0.002], [0.0027, 0.0112, 0.002], [0.0016, 0.0134, 0.002], [0, 0.0140, 0]], 0.001, 36);
    b(M.bulb, boxUV(env, 'y'));
    const coil = [], cn = pick(90, 20), turns = pick(9, 4); for (let i = 0; i <= cn; i++) { const t = i / cn, a = t * turns * 2 * PI; coil.push(V3(lerp(-0.0011, 0.0011, t), 0.0101 + cos(a) * 0.00032, sin(a) * 0.00032)); }
    b(M.filament, rod(coil, 0.00016, { radial: 6 }));
    for (const k of [-1, 1]) b(M.steel, rod([V3(k * 0.0006, 0.005, 0), V3(k * 0.0011, 0.0101, 0)], 0.00012, { radial: 6 }));
  }
  // Bulbs stand on a black socket stem rising from the wood, or from the lane guide wire they are clipped to.
  const FIL = 0.0101;   // filament height inside the bulb
  const giPositions = GI_BULBS.map(({ x, y, h }) => {
    const onBank = x < -0.24 && y > 0.425 && y < 0.605, base = max(h - FIL, onBank ? RAIL_H : 0.0004);   // the bank block is solid wood, so that bulb sits on top of it
    const foot = onBank ? RAIL_H : h > 0.03 ? WALL_H + 0.0034 : 0.0002;
    if (base - foot > 0.001) pf(M.recess, boxUV(onField(lathe([[0, 0, 0], [0.0042, 0, 0], [0.0042, 0.0012, 0.0004], [0.0032, 0.0018, 0.0004], [0.0032, base - foot + 0.0004, 0.0004], [0, base - foot + 0.0004, 0]], 0.0003, 32), x, y, foot), 'y'));
    bulb(x, y, base, 1);
    return { x, y, base, h: base + FIL };
  });

  // ================================================================================================
  // Drop targets
  // ================================================================================================
  const drops = DROPS.map((d, i) => {
    const w = d.y1 - d.y0, yc = (d.y0 + d.y1) / 2, T = 0.0032;
    pf(M.recess, onField(slabAt(fillet([[-0.0036, -w / 2 - 0.0008], [0.0036, -w / 2 - 0.0008], [0.0036, w / 2 + 0.0008], [-0.0036, w / 2 + 0.0008]], 0.001, 4), 0.0003), d.x - T / 2, yc));
    const g = group(`drop_${d.id}`, d.x, yc, 0);
    // face plate: rounded upper corners, raised rim, roundel
    const f = fillet([[-w / 2, -0.004], [w / 2, -0.004], [w / 2, d.h], [-w / 2, d.h]], [0, 0, 0.0035, 0.0035], 8);
    const body = prism(f, T, 0.0006), rim = prism(ringShape(f.map(([x, y]) => [x * 0.94, 0.0125 + (y - 0.0125) * 0.94]), f.map(([x, y]) => [x * 0.80, 0.0125 + (y - 0.0125) * 0.80])), 0.0006, 0.0002, { seg: 1 });
    rim.translate(0, 0, T - 0.0002);
    const disc = lathe([[0, 0, 0], [0.0066, 0, 0], [0.0066, 0.0007, 0.0003], [0.0052, 0.0008, 0.0002], [0.0048, 0.0004, 0.0002], [0.0026, 0.0004, 0.0002], [0.0022, 0.0008, 0.0002], [0, 0.0009, 0]], 0.0002, 40); disc.rotateX(PI / 2); disc.translate(0, 0.0135, T - 0.0001);
    // prism x -> field -y ... face looks along +x
    const all = [body, rim].map(q => { q.rotateY(PI / 2); q.translate(-T, 0, 0); return boxUV(q, 'y'); });
    disc.rotateY(PI / 2); disc.translate(-T, 0, 0);
    const bone = new THREE.Color(PALETTE.bone), base = M.target.color, k = [bone.r / base.r, bone.g / base.g, bone.b / base.b], tint = new Float32Array(disc.attributes.position.count * 3);
    for (let j = 0; j < tint.length; j++) tint[j] = k[j % 3];
    disc.setAttribute('color', new THREE.BufferAttribute(tint, 3));
    mesh(`dropTarget${i}`, [...all, boxUV(disc, 'y')], M.target, g, { dynamic: true });
    return g;
  });

  // ================================================================================================
  // Spinner and gate
  // ================================================================================================
  let spinnerG, gateG;
  {
    const [ax0, y] = SPINNER.a, bx = SPINNER.b[0], w = bx - ax0, cx = (ax0 + bx) / 2, h = SPINNER.h;
    // bracket: one ear on the rail, one on the orbit wire
    for (const [x, s] of [[ax0 + 0.0008, 1], [bx, -1]]) {
      const ear = rbox(0.0014, h + 0.006 - (s > 0 ? 0 : 0.012), 0.010, 0.0005); pf(M.steel, boxUV(onField(ear, x, y, (s > 0 ? 0 : 0.012) + (h + 0.006 - (s > 0 ? 0 : 0.012)) / 2), 'y'));
      const n = hexNut(0.0026, 0.0014); n.rotateZ(-s * PI / 2); pf(M.brass, boxUV(onField(n, x + s * 0.0005, y, h), 'y'));
    }
    spinnerG = group('spinner', cx, y, h);
    const pw = w - 0.0075, ph = 0.0215, plate = rbox(pw, ph, 0.0011, 0.0005); plate.translate(0, -0.0035, 0);
    const inset = [-1, 1].map(s => { const q = prism(fillet([[-pw / 2 + 0.003, -ph / 2 + 0.0025], [pw / 2 - 0.003, -ph / 2 + 0.0025], [pw / 2 - 0.003, ph / 2 - 0.0025], [-pw / 2 + 0.003, ph / 2 - 0.0025]], 0.002, 6), 0.0006, 0.0002, { seg: 1 }); if (s < 0) q.rotateY(PI); q.translate(0, -0.0035, s * 0.0004); return q; });
    mesh('spinnerPlate', [boxUV(plate, 'x'), ...inset.map(q => boxUV(q, 'x'))], mats.target, spinnerG, { dynamic: true });
    pf(M.chrome, rod([F(ax0 + 0.001, y, h), F(bx - 0.001, y, h)], 0.0009));
  }
  {
    const [x0, y0] = GATE.a, [x1, y1] = GATE.b, L = hypot(x1 - x0, y1 - y0), a = atan2(y1 - y0, x1 - x0), H = 0.0325;
    // fixed hinge bar on two brackets, clear of a passing ball
    pf(M.chrome, rod([F(x0, y0, H), F(x1 + 0.001, y1, H)], 0.0011));
    pf(M.chrome, rod([F(x0, y0 - 0.0015, RAIL_H - 0.002), F(x0, y0 - 0.0015, H + 0.002)], 0.0014)); wire2(x1 + 0.0033, y1);
    function wire2(x, y) { pf(M.steel, boxUV(onField(rbox(0.004, 0.012, 0.008, 0.0006), x, y, RAIL_H + 0.006), 'y')); }
    gateG = new THREE.Group(); gateG.name = 'gateMount'; gateG.position.copy(F((x0 + x1) / 2, (y0 + y1) / 2, H)); gateG.rotation.y = a; playfield.add(gateG);
    const swing = new THREE.Group(); swing.name = 'gate'; swing.userData.dynamic = true; gateG.add(swing); gateG = swing;
    const hw2 = L / 2 - 0.006;
    mesh('gateWire', [rod(bend([V3(-hw2, 0, 0), V3(-hw2, -0.024, 0), V3(hw2, -0.024, 0), V3(hw2, 0, 0)], 0.007), 0.0010),
      rod([V3(-0.006, 0, 0), V3(-0.006, -0.024, 0)], 0.0008), rod([V3(0.006, 0, 0), V3(0.006, -0.024, 0)], 0.0008),
      ...[-hw2, hw2].map(x => { const c = lathe([[0.0011, -0.0015, 0], [0.0024, -0.0015, 0.0004], [0.0024, 0.0015, 0.0004], [0.0011, 0.0015, 0]], 0.0003, 24); c.rotateZ(PI / 2); c.translate(x, 0, 0); return boxUV(c, 'x'); })], M.chrome, swing, { dynamic: true });
  }

  // ================================================================================================
  // Flippers: tapered capsule, rubber outside flush with the collider
  // ================================================================================================
  const FR = 0.0024;  // rubber thickness
  const m0 = pick(12, 7), capsule = (r0, r1, L, s, n = pick(28, 9)) => { const al = Math.acos((r0 - r1) / L), p = []; for (let i = 0; i <= n; i++) { const t = -al + 2 * al * i / n; p.push([L + cos(t) * r1, sin(t) * r1]); } for (let i = 0; i <= n + m0; i++) { const t = al + (2 * PI - 2 * al) * i / (n + m0); p.push([cos(t) * r0, sin(t) * r0]); } const q = p.map(([x, y]) => [x * s, y]); return s < 0 ? q.reverse() : q; };
  const makeFlipper = (key, s) => {
    const f = FLIPPERS[key], { rBase: r0, rTip: r1, length: L, height: H } = FLIPPERS;
    const g = group(`flipper_${key}`, f.x, f.y, 0);
    const up = (q, y0) => { q.rotateX(-PI / 2); q.translate(0, y0, 0); return q; };
    const parts = [up(prism(capsule(r0 - FR, r1 - FR, L, s), H - 0.0035, 0.0009), 0.0026)];             // core
    parts.push(up(prism(capsule(r0 - 0.0006, r1 - 0.0008, L, s), 0.0030, 0.0011, { play: 2 }), H - 0.0042));             // top lip
    parts.push(up(prism(capsule(r0 - 0.0006, r1 - 0.0008, L, s), 0.0022, 0.0007), 0.0022));                 // bottom lip
    parts.push(up(prism(capsule(r0 * 0.42, r1 * 0.42, L * 0.80, s).map(([x, y]) => [x + s * L * 0.13, y]), 0.0010, 0.0004), H - 0.0014)); // raised spine
    mesh(`flipperBody_${key}`, parts.map(q => boxUV(q, 'x')), M.bone, g, { dynamic: true });
    // rubber: rounded cross-section band
    const outer = capsule(r0, r1, L, s), inner = capsule(r0 - FR, r1 - FR, L, s);
    mesh(`flipperRubber_${key}`, boxUV(up(prism(ringShape(outer, inner), H - 0.0090, 0.0010, { seg: 4, play: 2 }), 0.0046), 'x'), M.rubberRed, g, { dynamic: true });
    const boss = lathe([[0, 0, 0], [0.0062, 0, 0], [0.0062, 0.0018, 0.0006], [0.0050, 0.0026, 0.0006], [0, 0.0026, 0]], 0.0004, 40); boss.translate(0, H - 0.0014, 0);
    const nut = hexNut(0.0038, 0.0024); nut.translate(0, H + 0.0010, 0);
    const pin = lathe([[0.0018, 0, 0], [0.0018, 0.0020, 0.0006], [0, 0.0022, 0]], 0.0004, 24); pin.translate(0, H + 0.0030, 0);
    mesh(`flipperBolt_${key}`, [boxUV(boss, 'y'), nut, boxUV(pin, 'y')], M.turned, g, { dynamic: true });
    // fixed bushing in the wood
    pf(M.black, boxUV(onField(lathe([[0, 0, 0], [0.0088, 0, 0], [0.0088, 0.0012, 0.0004], [0.0046, 0.0020, 0.0004], [0, 0.0020, 0]], 0.0004, 40), f.x, f.y), 'y'));
    return g;
  };
  const flipperL = makeFlipper('left', 1), flipperR = makeFlipper('right', -1);

  // ================================================================================================
  // Plunger
  // ================================================================================================
  const PX = (SHOOTER.x0 + SHOOTER.x1) / 2, TIP = SHOOTER.restY - BALL.r, PULL = 0.048;
  const plungerG = new THREE.Group(); plungerG.name = 'plunger'; plungerG.userData.dynamic = true; plungerG.position.set(...toLocal(PX, TIP, BALL.r)); playfield.add(plungerG);
  const SPRING0 = 0.012, SPRING1 = TIP - 0.021;   // field y of the spring's fixed end and of the collar at rest
  const springG = new THREE.Group(); springG.name = 'plungerSpring'; springG.userData.dynamic = true; springG.position.set(...toLocal(PX, SPRING0, BALL.r)); playfield.add(springG);
  {
    // tip, rod, ferrule and knob are turned on one axis, so they are one mesh about its own y, which points at the player
    const rodL = 0.205, k = [[0.0045, 0, 0]], n = pick(24, 12); for (let i = 1; i <= n; i++) { const a = PI * (0.12 + 0.88 * i / n); k.push([sin(a) * 0.0165, 0.0155 - cos(a) * 0.0165, 0]); }
    const parts = [
      lathe([[0, 0, 0], [0.0030, 0, 0.001], [0.0046, 0.0022, 0.0016], [0.0048, 0.0100, 0.001], [0, 0.0100, 0]], 0.001, 40),
      lathe([[0, 0.0095, 0], [0.0040, 0.0095, 0], [0.0040, 0.0125, 0.0004], [0.0032, 0.0130, 0.0003], [0.0032, 0.0180, 0], [0.0062, 0.0182, 0.0004], [0.0062, 0.0208, 0.0005], [0.0032, 0.0210, 0], [0.0032, rodL, 0]], 0.0003, 36),
      at(lathe([[0, 0, 0], [0.0052, 0, 0.0004], [0.0062, 0.004, 0.0006], [0.0062, 0.0065, 0.0006], [0.0050, 0.0085, 0.0008], [0, 0.0085, 0]], 0.0005, 48), 0, rodL - 0.008, 0),
      at(lathe(k, 0, 64), 0, rodL, 0),
    ];
    mesh('plungerRod', parts.map(g => boxUV(g, 'y')), M.turned, plungerG, { dynamic: true }).rotation.x = PI / 2;
    const L = SPRING1 - SPRING0, turns = 15, per = pick(28, 9), c = []; for (let i = 0; i <= turns * per; i++) { const t = i / (turns * per), e = min(t, 1 - t) * turns; c.push(V3(cos(t * turns * 2 * PI) * 0.0050, sin(t * turns * 2 * PI) * 0.0050, -L * (e < 1 ? (t < 0.5 ? 0.012 * e : 1 - 0.012 * e) : lerp(0.012, 0.988, (t * turns - 1) / (turns - 2))))); }
    mesh('plungerCoil', rod(c, 0.00062, { radial: 8 }), M.steel, springG, { dynamic: true });
    pf(M.steel, boxUV(onField(rbox(0.030, 0.026, 0.0024, 0.0006), PX, SPRING0 - 0.0016, 0.0135), 'x'));
  }

  // ================================================================================================
  // Acrylic ramp
  // ================================================================================================
  {
    const curve = new THREE.CatmullRomCurve3(RAMP.path.map(([x, y, h]) => F(x, y, h)), false, 'centripetal');
    const N = pick(220, 96), P = curve.getSpacedPoints(N), t = RAMP.thickness, up = V3(0, 1, 0), len = curve.getLength();
    const T = P.map((_, i) => P[min(N, i + 1)].clone().sub(P[max(0, i - 1)]).normalize());
    const S = T.map(q => V3().crossVectors(q, up).normalize());          // to the right of travel
    const sgn = [], rad = [];
    for (let i = 0; i <= N; i++) { const a = T[max(0, i - 2)], b = T[min(N, i + 2)], d = P[min(N, i + 2)].distanceTo(P[max(0, i - 2)]); const c = a.x * b.z - a.z * b.x; rad.push(d / max(1e-5, abs(Math.asin(max(-1, min(1, c)))))); sgn.push(Math.sign(c)); }
    // Inner half width: flared to fill the mouth between the skirts, then RAMP.width less a millimetre so the hairpin's legs clear;
    const MOUTH = (RAMP.mouth.b[0] - RAMP.mouth.a[0]) / 2 - t * 1.5 - 0.0004;
    // the inside of the hairpin closes to what its radius allows.
    const half = P.map((_, i) => { const s = i / N * len; return lerp(MOUTH, RAMP.width / 2 - 0.0010, smooth(s / 0.10)); });
    const lim = side => { let w = P.map((_, i) => sgn[i] === side ? min(half[i], rad[i] - t - 0.0012) : half[i]); for (let k = 0; k < 30; k++) w = w.map((v, i) => min(v, (w[max(0, i - 1)] + v + w[min(N, i + 1)]) / 3)); return w; };
    const wr = lim(1), wl = lim(-1);
    // Where the hairpin squeezes a wall closer than the ball's radius, cut that wall down below the ball, easing in and out.
    const relief = w => { let h = w.map(d => (d >= BALL.r + 0.0003 ? RAMP.wall : max(0.0006, BALL.r - Math.sqrt(max(0, BALL.r ** 2 - d * d)) - 0.0004))); const step = len / N * 1.1; for (let k = 0; k < N; k++) h = h.map((v, i) => min(v, (h[max(0, i - 1)]) + step, h[min(N, i + 1)] + step)); return h; };
    const hr = relief(wr), hl = relief(wl);
    const c = 0.0005, W = RAMP.wall;
    // closed U section, clockwise seen along the direction of travel, edges eased
    const section = (l, r, floor, low, Wl, Wr) => {
      const q = [[-l - t, low], [-l - t, floor + Wl], [-l, floor + Wl], [-l, floor], [r, floor], [r, floor + Wr], [r + t, floor + Wr], [r + t, low]];
      return fillet(q, [c * 2, c, c, 0.0016, 0.0016, c, c, c * 2].map(v => min(v, (floor - low) * 0.45 + 0.0002)), pick(3, 1), true, true);
    };
    const rings = P.map((p, i) => { const floor = max(p.y, 0.0010); return section(wl[i], wr[i], floor, max(p.y - t, 0.0002), hl[i], hr[i]).map(([a, h]) => V3(p.x + S[i].x * a, h, p.z + S[i].z * a)); });
    const m = rings[0].length, pos = [], tri = (a, b, d) => pos.push(a.x, a.y, a.z, b.x, b.y, b.z, d.x, d.y, d.z);
    for (let i = 0; i < N; i++) for (let k = 0; k < m; k++) { const a = rings[i][k], b = rings[i][(k + 1) % m], d = rings[i + 1][k], e = rings[i + 1][(k + 1) % m]; tri(a, d, b); tri(b, d, e); }
    const cap = (i, flip) => { const l = section(wl[i], wr[i], max(P[i].y, 0.001), max(P[i].y - t, 0.0002), hl[i], hr[i]).map(q => V2(...q)); const cw = THREE.ShapeUtils.isClockWise(l); for (const f of THREE.ShapeUtils.triangulateShape(l, [])) { const [a, b, d] = f.map(j => rings[i][j]); (flip !== cw) ? tri(a, b, d) : tri(a, d, b); } };
    cap(0, true); cap(N, false);
    let g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    if (volume(g) < 0) { const a = g.attributes.position.array; for (let i = 0; i < a.length; i += 9) for (let k = 0; k < 3; k++) { const s = a[i + 3 + k]; a[i + 3 + k] = a[i + 6 + k]; a[i + 6 + k] = s; } }
    g = weightNormals(g, 34);
    const arrow = boxUV(g, 'z');
    mesh('ramp', mergeAll([arrow]), M.acrylic);

    // steel entry flap riveted under the mouth
    const { a: ma, b: mb } = RAMP.mouth;
    const flap = new THREE.BufferGeometry(); { const w2 = (mb[0] - ma[0]) / 2 - 0.001, prof = [[-0.017, 0.0003], [0, 0.0007], [0.013, 0.0032], [0.013, 0.0025], [-0.001, 0.0001], [-0.017, 0.0001]], cx = (ma[0] + mb[0]) / 2, y = ma[1]; const v = [], A = prof.map(([u, h]) => F(cx - w2, y + u, h)), B = prof.map(([u, h]) => F(cx + w2, y + u, h)); const q = (a, b, d) => v.push(a.x, a.y, a.z, b.x, b.y, b.z, d.x, d.y, d.z); for (let i = 0; i < prof.length; i++) { const j = (i + 1) % prof.length; q(A[i], B[i], A[j]); q(B[i], B[j], A[j]); } flap.setAttribute('position', new THREE.Float32BufferAttribute(v, 3)); }
    pf(M.satin, boxUV(weightNormals(flap, 20), 'z'));

    // steel skirts closing the space under the ramp, on the foot collider
    const ft = RAMP.foot, skirt = [ft[1], ft[2], ft[3], ft[4], ft[0]], hs = [0.003, 0.0318, 0.0405, 0.0318, 0.003];
    for (let i = 0; i < 4; i++) {
      const a = skirt[i], b = skirt[i + 1], L = hypot(b[0] - a[0], b[1] - a[1]), th = RAMP.thickness;
      const q = prism(fillet([[0, 0.0001], [L, 0.0001], [L, hs[i + 1]], [0, hs[i]]], 0.0004, 2), th, 0.0006); q.translate(0, 0, -th / 2);
      q.rotateY(atan2(b[1] - a[1], b[0] - a[0])); pf(M.satin, boxUV(onField(q, a[0], a[1]), 'x'));
    }
    for (const v of [ft[2], ft[3], ft[4]]) { pf(M.brass, boxUV(onField(lathe([[0, 0, 0], [0.0022, 0, 0], [0.0022, 0.0318, 0.0006], [0, 0.0322, 0]], 0.0004, 24), v[0] + (ft[3][0] - v[0]) * 0.03, v[1] - 0.0012), 'y')); }
    // wire supports: cradles rising from the lane divider
    const nearest = (x0, y0) => { let bi = 0, bd = 1e9; P.forEach((p, i) => { const d = hypot(p.x - x0, FIELD.L / 2 - p.z - y0); if (d < bd) { bd = d; bi = i; } }); return bi; };
    for (const [tx, ty] of [[0.187, 0.700], [0.187, 0.560], [0.184, 0.440]]) {
      const i = nearest(tx, ty), p = P[i], fy = p.y - t - 0.0012, y = FIELD.L / 2 - p.z, d = 0.208;
      const lw = max(wl[i], wr[i]) + t + 0.0013, up1 = p.y + W * 0.7;
      pf(M.chrome, rod(bend([V3(d, RAIL_H - 0.002, p.z), V3(d, fy, p.z), V3(p.x - lw, fy, p.z), V3(p.x - lw, up1, p.z)], 0.003), 0.0012, { radial: 14 }));
      pf(M.chrome, rod(bend([V3(d, fy, p.z), V3(p.x + lw, fy, p.z), V3(p.x + lw, up1, p.z)], 0.003), 0.0012, { radial: 14 }));
      pf(M.brass, boxUV(onField(lathe([[0, 0, 0], [0.0032, 0, 0], [0.0032, 0.0030, 0.0004], [0.0016, 0.0034, 0.0004], [0, 0.0034, 0]], 0.0003, 28), d, y, RAIL_H), 'y'));
    }
    { // gantry over the lane mouth holding the hairpin
      const i = nearest(0.170, 0.772), p = P[i], fy = p.y - t - 0.0013, z0 = toLocal(0, 0.782)[2];
      pf(M.chrome, rod(bend([V3(0.208, RAIL_H - 0.002, z0), V3(0.208, fy, z0), V3(p.x - 0.004, fy, z0 + 0.016), V3(0.146, fy, z0 + 0.034)], 0.006), 0.0013, { radial: 14 }));
      pf(M.brass, onField(hexNut(0.003, 0.002), 0.208, 0.782, RAIL_H));
    }
    { // brace at the foot of the drop
      const i = nearest(0.150, 0.355), p = P[i], fy = p.y - t - 0.0012;
      pf(M.chrome, rod(bend([V3(0.208, RAIL_H - 0.002, p.z), V3(0.208, fy, p.z), V3(p.x - 0.017, fy, p.z)], 0.003), 0.0012, { radial: 14 }));
    }
  }
  function volume(g) { const a = g.attributes.position.array; let v = 0; for (let i = 0; i < a.length; i += 9) v += a[i] * (a[i + 4] * a[i + 8] - a[i + 5] * a[i + 7]) - a[i + 1] * (a[i + 3] * a[i + 8] - a[i + 5] * a[i + 6]) + a[i + 2] * (a[i + 3] * a[i + 7] - a[i + 4] * a[i + 6]); return v; }

  // ================================================================================================
  // Corner plastics and toys in the dead corners behind the arch
  // ================================================================================================
  for (const s of [-1, 1]) {
    const R = ar + 0.016, a0 = 0.30, a1 = PI / 2 - 0.30, p = []; const n = pick(24, 14); for (let i = 0; i <= n; i++) { const a = lerp(a0, a1, i / n); p.push([s * cos(a) * R, ay + sin(a) * R]); }
    p.push([s * 0.0780, FIELD.L - 0.004], [s * (hw - 0.003), FIELD.L - 0.004], [s * (hw - 0.003), ay + 0.0790]);
    const poly = area(p) > 0 ? p : p.reverse();
    pf(art.plastics, fieldUV(slab(fillet(poly, 0.003, 5), RAIL_H + 0.0016, RAIL_H + 0.0040, 0.0005, { crease: 35 })));
    for (const [x, y] of [[s * 0.108, FIELD.L - 0.010], [s * (hw - 0.010), ay + 0.106]]) { pf(M.brass, onField(screw(0.003, 0.0015), x, y, RAIL_H + 0.0040)); }
  }
  diverHelmet(-0.2115, 1.0190, RAIL_H + 0.0040);
  seaMine(0.2115, 1.0190, RAIL_H + 0.0040);

  function diverHelmet(x, y, h0) {
    if (!Q.photo) Q = { ...PLAY, tol: 1.4e-4 };
    const S = 1.08, put2 = (mat, g) => { g.scale(S, S, S); g.rotateY(0.42); pf(mat, onField(g, x, y, h0)); };
    // corselet: flanged collar with clamping studs
    put2(M.brass, boxUV(lathe([[0, 0, 0], [0.0315, 0, 0], [0.0325, 0.0020, 0.0008], [0.0290, 0.0062, 0.003], [0.0228, 0.0100, 0.003], [0.0215, 0.0128, 0.001], [0.0248, 0.0130, 0.0005], [0.0248, 0.0158, 0.0007], [0.0212, 0.0164, 0.0006], [0.0205, 0.0190, 0.001], [0, 0.0190, 0]], 0.0006, 96), 'y'));
    for (let i = 0; i < 12; i++) { const a = i / 12 * 2 * PI, q = screw(0.0018, 0.0014, 16); put2(M.steel, at(q, cos(a) * 0.0230, 0.0158, sin(a) * 0.0230)); const n = hexNut(0.0017, 0.0014); if (i % 2) put2(M.steel, at(n, cos(a) * 0.0282, 0.0056, sin(a) * 0.0282)); }
    // bonnet
    const pr = [[0.0200, 0.0180, 0]]; const bn = pick(26, 12); for (let i = 0; i <= bn; i++) { const a = -0.62 + (PI / 2 + 0.62) * i / bn; pr.push([cos(a) * 0.0232, 0.0345 + sin(a) * 0.0245, 0]); }
    put2(M.brass, boxUV(lathe(pr, 0, 96), 'y'));
    // seams
    for (const e of [0.0345]) { const c = circlePts(0, 0, 0.0234, 72).map(([a, b]) => V3(a, e, b)); put2(M.brass, boxUV(rod(c, 0.0006, { closed: true, radial: 10 }), 'y')); }
    const port = (yaw, pitch, r, bars) => {
      const parts = []; const q = (mat, g) => parts.push([mat, g]);
      const flange = lathe([[r * 0.80, 0, 0], [r * 1.32, 0, 0], [r * 1.32, 0.0022, 0.0006], [r * 1.12, 0.0030, 0.0005], [r * 1.10, 0.0052, 0.0006], [r * 0.90, 0.0052, 0.0006], [r * 0.86, 0.0026, 0.0005], [r * 0.80, 0.0024, 0]], 0.0005, 56); q(M.brass, boxUV(flange, 'y'));
      q(M.recess, boxUV(at(lathe([[0, 0.0012, 0], [r * 0.88, 0.0012, 0], [r * 0.88, 0.0004, 0], [0, 0.0004, 0]].reverse(), 0, 40), 0, 0, 0), 'y'));
      const lens = lathe([[0, 0.0016, 0], [r * 0.87, 0.0016, 0], [r * 0.87, 0.0026, 0.0003], [r * 0.5, 0.0034, 0.004], [0, 0.0037, 0]], 0.0003, 40); q(M.trim, boxUV(lens, 'y'));
      if (bars) for (const k of [-1, 0, 1]) { const w = r * Math.sqrt(1 - (k * 0.45) ** 2) * 0.98; q(M.brass, rod(bend([V3(k * 0.45 * r, 0.0048, -w), V3(k * 0.45 * r, 0.0064, -w * 0.6), V3(k * 0.45 * r, 0.0064, w * 0.6), V3(k * 0.45 * r, 0.0048, w)], 0.002), 0.00055, { radial: 8 })); }
      for (let i = 0; i < 8; i++) { const a = (i + 0.5) / 8 * 2 * PI; q(M.steel, at(hexNut(0.0009, 0.0008), cos(a) * r * 1.21, 0.0020, sin(a) * r * 1.21)); }
      const m = new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(PI / 2 - pitch, yaw, 0, 'YXZ')); const o = V3(0, 1, 0).applyMatrix4(new THREE.Matrix4().extractRotation(m));
      for (const [mat, g] of parts) { g.applyMatrix4(m); g.translate(o.x * 0.0205, 0.0345 + o.y * 0.0205, o.z * 0.0205); put2(mat, g); }
    };
    port(0, 0.10, 0.0094, false); port(PI / 2, 0.02, 0.0066, true); port(-PI / 2, 0.02, 0.0066, true); port(0, 0.98, 0.0058, true);
    // air hose elbow at the back and curled hose
    put2(M.brass, rod(bend([V3(0.006, 0.050, -0.014), V3(0.010, 0.055, -0.021), V3(0.014, 0.046, -0.029)], 0.006), 0.0030, { radial: 18 }));
    put2(M.recess, boxUV(rod(bend([V3(0.013, 0.048, -0.027), V3(0.018, 0.034, -0.034), V3(0.030, 0.0050, -0.030), V3(0.046, 0.0034, -0.026)], 0.012), 0.0026, { radial: 16 }), 'y'));
  }
  function seaMine(x, y, h0) {
    const r = 0.0215, cy = 0.0330, q = (mat, g) => pf(mat, onField(g, x, y, h0));
    const pr = [], mn = pick(48, 20); for (let i = 0; i <= mn; i++) { const a = -PI / 2 + PI * i / mn, k = 1 + 0.025 * Math.exp(-((a / 0.05) ** 2)) + 0.012 * Math.exp(-(((a - 0.75) / 0.03) ** 2)); pr.push([cos(a) * r * k, cy + sin(a) * r * k, 0]); }
    q(M.petrol, boxUV(lathe(pr, 0, 96), 'y'));
    const horn = d => { const parts = [[M.brass, boxUV(lathe([[0, 0, 0], [0.0046, 0, 0], [0.0046, 0.0014, 0.0004], [0.0030, 0.0022, 0.0005], [0.0028, 0.0070, 0.0008], [0, 0.0070, 0]], 0.0004, 28), 'y')], [M.coral, boxUV(at(lathe([[0.0021, 0, 0], [0.0021, 0.0030, 0.001], [0.0010, 0.0050, 0.001], [0, 0.0053, 0]], 0.0006, 24), 0, 0.0068, 0), 'y')]]; const m = new THREE.Matrix4().makeRotationFromQuaternion(new THREE.Quaternion().setFromUnitVectors(V3(0, 1, 0), d)); for (const [mat, g] of parts) { g.applyMatrix4(m); g.translate(d.x * r * 0.985, cy + d.y * r * 0.985, d.z * r * 0.985); q(mat, g); } };
    horn(V3(0, 1, 0)); for (let i = 0; i < 6; i++) { const a = i / 6 * 2 * PI + 0.3; horn(V3(cos(a) * cos(0.45), sin(0.45), sin(a) * cos(0.45))); if (i % 2) horn(V3(cos(a + 0.5) * cos(-0.35), sin(-0.35), sin(a + 0.5) * cos(-0.35))); }
    for (let i = 0; i < 20; i++) { const a = i / 20 * 2 * PI, s = screw(0.0011, 0.0009, 12); s.rotateZ(-PI / 2); s.translate(r * 1.01, 0, 0); s.rotateY(a); s.translate(0, cy - 0.0028, 0); q(M.steel, s); }
    // sinker cradle
    q(M.black, boxUV(lathe([[0, 0, 0], [0.0200, 0, 0], [0.0200, 0.0030, 0.001], [0.0150, 0.0050, 0.001], [0.0138, 0.0130, 0.001], [0, 0.0130, 0]], 0.0008, 64), 'y'));
    // chain lying on the plastic
    for (let i = 0; i < 11; i++) { const a = 2.35 + i * 0.185, R = 0.0262, w = 0.0011, l = 0.0024, c = fillet([[-w - l, -w * 1.5], [w + l, -w * 1.5], [w + l, w * 1.5], [-w - l, w * 1.5]], w * 1.4, 5).map(([u, v]) => V3(u, 0, v)); const k = rod(c, 0.00062, { closed: true, radial: 8 }); k.rotateX(i % 2 ? PI / 2 - 0.5 : 0.35); k.rotateY(-a + PI / 2); k.translate(cos(a) * R, 0.0019, sin(a) * R); q(M.steel, k); }
  }

  // ================================================================================================
  // Apron over the drain
  // ================================================================================================
  {
    const x1 = 0.2035, x0 = -0.2495, c = FIELD.playCx, H0 = 0.0315, H1 = 0.0338;
    const topPts = [[x0, -0.004], [x1, -0.004], [x1, 0.134], [x1 - 0.030, 0.134], [c + 0.090, 0.091], [c + 0.078, 0.066], [c - 0.078, 0.066], [c - 0.090, 0.091], [x0 + 0.030, 0.134], [x0, 0.134]];
    const plate = slab(fillet(topPts, [0.001, 0.001, 0.003, 0.014, 0.012, 0.012, 0.012, 0.012, 0.014, 0.003], 10), H0, H1, 0.0008, { crease: 35 });
    mesh('apron', mapUV(plate, (x, y, z) => [(x + hw) / (2 * hw), (FIELD.L / 2 - z + 0.006) / 0.146]), art.apron);
    // turned-down lip along the drain side and a steel edge
    const lip = fillet(topPts.slice(2), [0.003, 0.014, 0.012, 0.012, 0.012, 0.012, 0.014, 0.003], 10, false).map(p => F(p[0], p[1] - 0.0010, H0 + 0.0004)); pf(M.steel, rod(lip, 0.0012, { radial: 12 }));
    for (const [x, y] of [[x0 + 0.006, 0.126], [x1 - 0.006, 0.126], [c - 0.074, 0.0565], [c + 0.074, 0.0565]]) pf(M.brass, onField(screw(0.0032, 0.0017), x, y, H1));
    // card holders: brass frames over acrylic-faced cards; the card art shares the apron sheet
    for (const s of [-1, 1]) {
      const cx = s < 0 ? -0.1765 : 0.1325, cy = 0.051, w = 0.118, h = 0.072, A = [[-w / 2, -h / 2], [w / 2, -h / 2], [w / 2, h / 2], [-w / 2, h / 2]];
      const fr = prism(ringShape(fillet(A, 0.004, 6), fillet(A.map(([x, y]) => [x - Math.sign(x) * 0.0035, y - Math.sign(y) * 0.0035]), 0.0015, 4)), 0.0022, 0.0006); fr.rotateX(-PI / 2); pf(M.brass, boxUV(onField(fr, cx, cy, H1 - 0.0002), 'x'));
      for (const [x, y] of [[-w / 2 + 0.0062, 0], [w / 2 - 0.0062, 0]]) pf(M.brass, onField(screw(0.0019, 0.0010), cx + x * 1.0 + Math.sign(x) * 0.0044, cy + y, H1 + 0.0018));
    }
  }

  // Merge everything gathered in the playfield later, after the cabinet has added its own parts.
  // ================================================================================================
  // Cabinet (world space)
  // ================================================================================================
  if (!Q.photo) Q = { ...PLAY, tol: 3e-4 };   // half a metre and more from the eye
  playfield.updateMatrix();
  const toWorld = (x, y, h) => F(x, y, h).applyMatrix4(playfield.matrix);
  const gA = toWorld(0, 0, glassH(0)), gB = toWorld(0, FIELD.L, glassH(FIELD.L)), slope = (gB.y - gA.y) / (gB.z - gA.z), pitchG = Math.atan(-slope);
  const line = z => gA.y + (z - gA.z) * slope;           // underside of the glass in world space
  const innerX = hw + 0.0015, outX = innerX + CABINET.wallT, D = CABINET.depth, CH = CABINET.chamfer;
  const zF = 0.578, zFi = zF - CABINET.wallT, zG = -0.545, zB = -0.800;
  {
    // side panels: profile in (z, y), extruded across x
    const prof = [[zF, -D], [zF, line(zF)], [zG, line(zG)], [zB, line(zG)], [zB, -D]];
    for (const s of [-1, 1]) {
      const g = prism(fillet(prof.map(([z, y]) => [-z, y]), [CH, CH, 0.012, CH, CH], 4), CABINET.wallT, CH * 0.75); // shape x = -z
      g.rotateY(PI / 2); if (s < 0) g.translate(-outX, 0, 0); else g.translate(innerX, 0, 0);
      cab(M.cabinet, boxUV(g, 'z'));
      // decal, a hair proud, mirrored so both sides read correctly
      const inset = [[zF - 0.012, -D + 0.012], [zF - 0.012, line(zF - 0.012) - 0.022], [zG, line(zG) - 0.022], [zB + 0.012, line(zG) - 0.022], [zB + 0.012, -D + 0.012]];
      const d = new THREE.ShapeGeometry(shapeOf(fillet(inset.map(([z, y]) => [s > 0 ? -z : z, y]), 0.006, 6)));
      d.rotateY(s * PI / 2); d.translate(s * (outX + 0.0003), 0, 0);
      const zz0 = -zF, zz1 = -zB, y0 = -D, y1 = line(zG);
      mapUV(d, (x, y, z) => [(s > 0 ? -z - zz0 : z + zz1) / (zz1 - zz0), (y - y0) / (y1 - y0)]);
      cab(art.side, d);
    }
    const front = at(rbox(innerX * 2 + 0.002, line(zF) + D - 0.002, CABINET.wallT, CH * 0.6), 0, (line(zF) - D) / 2 - 0.001, (zF + zFi) / 2); cab(M.cabinet, boxUV(front, 'x'));
    cab(M.cabinet, boxUV(at(rbox(innerX * 2 + 0.002, line(zG) + D, CABINET.wallT, 0.002), 0, (line(zG) - D) / 2, zB + CABINET.wallT / 2), 'x'));
    cab(M.black, boxUV(at(rbox(innerX * 2 + 0.002, 0.012, zF - zB - 0.03, 0.001), 0, -D + 0.012, (zF + zB) / 2), 'z'));
    // deck between the glass and the backbox
    cab(M.cabinet, boxUV(at(rbox(innerX * 2 + 0.002, 0.014, zG - zB, 0.0015), 0, line(zG) - 0.007, (zG + zB) / 2), 'x'));
    // front art panel
    const fw = outX * 2 - 0.018, fh = 0.262, fy = -D + 0.010 + fh / 2;
    const fp = new THREE.PlaneGeometry(fw, fh); fp.translate(0, fy, zF + 0.0004); mesh('frontArt', fp, art.front, root, { cast: false });
  }
  // glass and its channels
  {
    const T = CABINET.glassT, len = hypot(zF - 0.040 - (zG + 0.004), line(zF - 0.040) - line(zG + 0.004)), zc = (zF - 0.040 + zG + 0.004) / 2;
    const g = rbox(innerX * 2 - 0.001, T, len, 0.0008, 2); g.rotateX(pitchG); g.translate(0, line(zc) + T / 2 / cos(pitchG), zc);
    const m = mesh('glass', boxUV(g, 'z'), M.glass, root, { cast: false }); m.renderOrder = 10;
    // steel side rails: folded cap over the panel top
    for (const s of [-1, 1]) {
      const L = len + 0.034, w0 = -0.009, w1 = CABINET.wallT + 0.0025, th = 0.0018, top = T + 0.0035;
      const sect = fillet([[w0, top - th], [w0, top], [w1, top], [w1, top - 0.030], [w1 - th, top - 0.030], [w1 - th, top - th]], [0.0006, 0.0008, 0.0030, 0.0006, 0.0006, 0.0014], 5).map(([x, y]) => [x * s, y]);
      const q = prism(area(sect) > 0 ? sect : sect.reverse(), L, 0.0003, { seg: 1, crease: 35 }); q.translate(0, 0, -L / 2); q.rotateX(pitchG); q.translate(s * innerX, line(zc), zc); cab(M.trim, boxUV(q, 'z'));
      for (const k of [-0.42, 0, 0.42]) { const b = screw(0.0042, 0.0019); b.rotateZ(-s * PI / 2); const z = zc + k * L; b.translate(s * (outX + 0.0025), line(z) - 0.012, z); cab(M.steel, b); }
    }
    // rear glass channel
    cab(M.black, boxUV(at(rbox(innerX * 2, 0.016, 0.012, 0.0015), 0, line(zG) + 0.004, zG + 0.001), 'x'));
  }
  // lockbar: heavy bevelled casting across the front, its rear edge over the glass
  {
    const d = CABINET.lockbar, w = outX * 2 + 0.010, top = 0.0125;
    const sect = fillet([[0, 0.0056], [0, top], [d, top], [d + 0.010, top - 0.0085], [d + 0.010, -0.026], [d + 0.006, -0.026], [d + 0.006, 0.0030], [0.012, 0.0056]], [0.001, 0.0035, 0.006, 0.005, 0.0012, 0.0012, 0.002, 0.001], 6);
    // section x runs towards the player; extrude across the cabinet
    const q = prism(area(sect) > 0 ? sect : sect.reverse(), w, 0.0028, { crease: 35, seg: 4 }); q.translate(0, 0, -w / 2); q.rotateY(-PI / 2); q.rotateX(pitchG * 0.6);
    const z0 = zF - 0.046; q.translate(0, line(z0) + 0.001, z0); cab(M.trim, boxUV(q, 'x'));
  }
  // legs
  {
    const legTop = -D + 0.165, floorY = -(D + CABINET.legH), foot = 0.030, len = legTop - (floorY + foot), arm = 0.050, th = 0.0026;
    for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
      const cx = sx * (outX + 0.0008), cz = sz > 0 ? zF + 0.0008 : zB - 0.0008;
      // chevron section, tapering to the foot. Local axes: a runs inward along x, b inward along z.
      const sect = fillet([[0, 0], [arm, 0], [arm, -th], [0.004, -th], [-th, 0.004 - th * 2], [-th, 0.004], [-th, arm], [0, arm]], [0.0012, 0.0008, 0.0008, 0.004, 0.004, 0, 0.0008, 0.0008], 3);
      const g = prism(area(sect) > 0 ? sect : sect.reverse(), len, 0.0005, { seg: 1, crease: 35 });
      const p = g.attributes.position;
      for (let i = 0; i < p.count; i++) { // z 0 = foot; taper and splay
        const t = p.getZ(i) / len, k = lerp(0.52, 1, smooth(t / 0.72)), sp = (1 - t) * 0.018 * smooth((1 - t) * 1.4);
        const a = p.getX(i) * (p.getX(i) > 0 ? k : 1) - sp, b = p.getY(i) * (p.getY(i) > 0 ? k : 1) - sp;
        p.setXYZ(i, cx - sx * a, legTop - len + t * len, cz - sz * b);
      }
      if (sx * sz > 0) flip(g);
      cab(M.chrome, boxUV(weightNormals(g, 35), 'y'));
      const fx = cx + sx * 0.018 - sx * 0.006, fz = cz + sz * 0.018 - sz * 0.006;
      // leveller: threaded stud, nut and glide
      cab(M.steel, boxUV(at(lathe([[0, 0, 0], [0.0190, 0, 0], [0.0200, 0.0030, 0.001], [0.0150, 0.0075, 0.003], [0.0062, 0.0100, 0.002], [0.0050, 0.0115, 0.0005], [0.0050, 0.0600, 0.0006], [0, 0.0600, 0]], 0.0006, 48), fx, floorY, fz), 'y'));
      cab(M.steel, at(hexNut(0.0098, 0.0060), fx, floorY + foot - 0.0065, fz));
      cab(M.steel, boxUV(at(rbox(0.030, 0.003, 0.030, 0.0008), fx - sx * 0.006, floorY + foot + 0.0015, fz - sz * 0.006), 'x'));
      // bolts on the corner
      for (const y of [legTop - 0.030, legTop - 0.118]) { const b = lathe([[0, 0, 0], [0.0125, 0, 0], [0.0125, 0.0018, 0.0006], [0.0092, 0.0024, 0.0008], [0.0088, 0.0062, 0.0014], [0.0045, 0.0076, 0.001], [0, 0.0078, 0]], 0.0006, 40); b.rotateX(PI / 2); b.rotateY(atan2(sx, sz)); b.translate(cx - sx * 0.0008, y, cz - sz * 0.0008); cab(M.brass, boxUV(b, 'y')); }
    }
  }
  function flip(g) { for (const k of ['position', 'uv']) { const at = g.attributes[k]; if (!at) continue; const s = at.itemSize, a = at.array; for (let i = 0; i < at.count; i += 3) for (let c = 0; c < s; c++) { const t = a[(i + 1) * s + c]; a[(i + 1) * s + c] = a[(i + 2) * s + c]; a[(i + 2) * s + c] = t; } } }

  // flipper buttons, start button, coin door, shooter plate
  {
    const zBtn = zF - 0.052, yBtn = line(zF) - 0.062;
    for (const s of [-1, 1]) {
      const ring = lathe([[0.0098, 0, 0], [0.0158, 0, 0], [0.0158, 0.0024, 0.0009], [0.0128, 0.0040, 0.0009], [0.0102, 0.0040, 0.0006], [0.0098, 0.0010, 0]], 0.0006, 56), btn = lathe([[0, 0, 0], [0.0095, 0, 0], [0.0095, 0.0078, 0.0016], [0.0050, 0.0072, 0.004], [0, 0.0070, 0]], 0.0006, 48);
      for (const [g, m] of [[ring, M.brass], [btn, M.coral]]) { g.rotateZ(-s * PI / 2); g.translate(s * (outX + 0.0002), yBtn, zBtn); cab(m, boxUV(g, 'x')); }
    }
    const toFront = (g, x, y) => { g.rotateX(PI / 2); g.translate(x, y, zF + 0.0004); return boxUV(g, 'x'); };
    cab(M.brass, toFront(lathe([[0.0130, 0, 0], [0.0205, 0, 0], [0.0205, 0.0026, 0.0009], [0.0165, 0.0048, 0.0010], [0.0135, 0.0048, 0.0006], [0.0130, 0.0010, 0]], 0.0006, 56), -0.205, -0.086));
    cab(M.coral, toFront(lathe([[0, 0, 0], [0.0126, 0, 0], [0.0126, 0.0072, 0.0016], [0.0070, 0.0066, 0.004], [0, 0.0064, 0]], 0.0006, 48), -0.205, -0.086));
    // coin door
    const dw = 0.235, dh = 0.196, dy = -0.196, R = (w, h, r) => fillet([[-w / 2, -h / 2], [w / 2, -h / 2], [w / 2, h / 2], [-w / 2, h / 2]], r, 8);
    const P2 = (shape, t, b, x, y, z, mat, along = 'x') => { const g = prism(shape, t, b); g.translate(x, y, zF + z); cab(mat, boxUV(g, along)); };
    P2(ringShape(R(dw + 0.030, dh + 0.030, 0.010), R(dw + 0.002, dh + 0.002, 0.005)), 0.0060, 0.0014, 0, dy, 0, M.steel);
    P2(R(dw, dh, 0.005), 0.0042, 0.0010, 0, dy, 0, M.black, 'y');
    for (const s of [-1, 1]) {
      const x = s * 0.052;
      P2(R(0.060, 0.092, 0.006), 0.0040, 0.0012, x, dy + 0.034, 0.004, M.satin, 'y');         // coin entry plate
      P2(R(0.0035, 0.026, 0.0016), 0.0004, 0.0001, x + 0.012, dy + 0.050, 0.0079, M.recess);
      P2(R(0.0260, 0.0340, 0.004), 0.0070, 0.0016, x - 0.010, dy + 0.044, 0.0078, M.coral, 'y'); // reject button
      P2(R(0.056, 0.044, 0.005), 0.0036, 0.0011, x, dy - 0.056, 0.004, M.satin, 'y');           // return cup
      P2(R(0.042, 0.029, 0.004), 0.0004, 0.0001, x, dy - 0.056, 0.0075, M.recess);
      const flap = prism(R(0.041, 0.026, 0.003), 0.0016, 0.0005); flap.rotateX(-0.16); flap.translate(x, dy - 0.055, zF + 0.0088); cab(M.black, boxUV(flap, 'x'));
    }
    const lock = lathe([[0, 0, 0], [0.0110, 0, 0], [0.0110, 0.0032, 0.001], [0.0086, 0.0046, 0.0008], [0.0080, 0.0040, 0.0004], [0, 0.0040, 0]], 0.0005, 48); lock.rotateX(PI / 2); lock.translate(0, dy - 0.010, zF + 0.0042); cab(M.chrome, boxUV(lock, 'y'));
    P2(R(0.0016, 0.0085, 0.0007), 0.0004, 0.0001, 0, dy - 0.010, 0.0081, M.recess);
    for (const s of [-1, 1]) for (const k of [-1, 1]) { const b = screw(0.0042, 0.002); b.rotateX(PI / 2); b.translate(s * (dw / 2 + 0.0085), dy + k * (dh / 2 + 0.0085), zF + 0.0058); cab(M.brass, b); }
    // shooter housing where the plunger rod leaves the cabinet
    const rodAxis = z => { const a = F(PX, 0, BALL.r).applyMatrix4(playfield.matrix), dir = V3(0, 0, 1).applyMatrix4(new THREE.Matrix4().extractRotation(playfield.matrix)); const t = (z - a.z) / dir.z; return a.y + dir.y * t; };
    const py = rodAxis(zF);
    P2(fillet([[-0.020, -0.036], [0.020, -0.036], [0.020, 0.026], [-0.020, 0.026]], 0.009, 10), 0.0050, 0.0016, PX, py, 0, M.satin, 'y');
    const barrel = lathe([[0.0042, 0, 0], [0.0135, 0, 0], [0.0130, 0.0100, 0.001], [0.0108, 0.0120, 0.001], [0.0104, 0.0280, 0.0012], [0.0088, 0.0310, 0.001], [0.0042, 0.0310, 0]], 0.0006, 56); barrel.rotateX(PI / 2 + FIELD.pitch); barrel.translate(PX, py, zF + 0.0035); cab(M.steel, boxUV(barrel, 'z'));
    for (const y of [-0.029, 0.0195]) { const b = screw(0.0032, 0.0016); b.rotateX(PI / 2); b.translate(PX, py + y, zF + 0.005); cab(M.brass, b); }
  }

  // ================================================================================================
  // Backbox
  // ================================================================================================
  {
    const { w, h, d } = CABINET.backbox, y0 = line(zG) + 0.012, zf = -0.572, zb = zf - d, t = 0.019, cy = y0 + h / 2, cz = (zf + zb) / 2;
    for (const s of [-1, 1]) cab(M.cabinet, boxUV(at(rbox(t, h, d, CH), s * (w / 2 - t / 2), cy, cz), 'y'));
    cab(M.cabinet, boxUV(at(rbox(w - 2 * t + 0.002, t, d - 0.001, CH), 0, y0 + h - t / 2, cz), 'x'), boxUV(at(rbox(w - 2 * t + 0.002, t, d - 0.001, CH), 0, y0 + t / 2, cz), 'x'), boxUV(at(rbox(w - 2 * t + 0.002, h - 0.004, 0.010, 0.001), 0, cy, zb + 0.008), 'x'));
    cab(M.cabinet, boxUV(at(rbox(0.46, 0.016, d - 0.03, 0.002), 0, y0 - 0.006, cz), 'x'));
    // speaker panel
    const iw = w - 2 * t, sp = 0.128, spY = y0 + t + sp / 2, zp = zf - 0.012;
    const holes = [-1, 1].map(s => circlePts(s * 0.238, 0, 0.0475, 64)), dmd = [[-0.142, -0.036], [0.142, -0.036], [0.142, 0.036], [-0.142, 0.036]];
    const panel = shapeOf([[-iw / 2, -sp / 2], [iw / 2, -sp / 2], [iw / 2, sp / 2], [-iw / 2, sp / 2]]); [...holes, fillet(dmd, 0.004, 5)].forEach(q => panel.holes.push(new THREE.Path(q.map(p => V2(...p)))));
    const pg = prism(panel, 0.010, 0.0022, { crease: 35 }); pg.translate(0, spY, zp - 0.010); cab(M.petrol, boxUV(pg, 'x'));
    for (const s of [-1, 1]) {
      const x = s * 0.238, F3 = g => { g.rotateX(PI / 2); g.translate(x, spY, 0); return boxUV(g, 'x'); };
      cab(M.brass, F3(at(lathe([[0.0462, 0, 0], [0.0530, 0, 0], [0.0530, 0.0024, 0.0009], [0.0490, 0.0040, 0.001], [0.0462, 0.0034, 0.0006], [0.0462, 0, 0]], 0.0006, 96), 0, zp, 0)));
      cab(M.black, F3(at(lathe([[0, -0.010, 0], [0.014, -0.010, 0.002], [0.017, -0.020, 0.002], [0.040, -0.008, 0.003], [0.047, -0.007, 0]].reverse(), 0.001, 64), 0, zp, 0)));
      for (const r of [0.0095, 0.0190, 0.0285, 0.0380]) cab(M.steel, boxUV(rod(circlePts(x, spY, r, 72).map(([a, b]) => V3(a, b, zp - 0.0015)), 0.0008, { closed: true, radial: 8 }), 'x'));
      for (let i = 0; i < 8; i++) { const a = i / 8 * 2 * PI + 0.2; cab(M.steel, rod([V3(x + cos(a) * 0.0095, spY + sin(a) * 0.0095, zp - 0.0022), V3(x + cos(a) * 0.0470, spY + sin(a) * 0.0470, zp - 0.0022)], 0.0008, { radial: 8 })); }
      const boss = lathe([[0, 0, 0], [0.0095, 0, 0], [0.0088, 0.0022, 0.001], [0, 0.0028, 0]], 0.0005, 36); boss.rotateX(PI / 2); boss.translate(x, spY, zp - 0.0022); cab(M.brass, boxUV(boss, 'x'));
    }
    const dg = new THREE.PlaneGeometry(0.288, 0.076); dg.translate(0, spY, zp - 0.0070); mesh('display', dg, art.display, root, { cast: false });
    // backglass with channel trim
    const bw = iw - 0.010, by0 = y0 + t + sp + 0.006, by1 = y0 + h - t - 0.004, bh = by1 - by0;
    const bg = new THREE.PlaneGeometry(bw, bh); bg.translate(0, (by0 + by1) / 2, zp - 0.003); mesh('backglass', bg, art.backglass, root, { cast: false });
    const rr = (a, b, r) => fillet([[-a, -b], [a, -b], [a, b], [-a, b]], r, 5), tr = prism(ringShape(rr(bw / 2 + 0.005, bh / 2 + 0.004, 0.003), rr(bw / 2 - 0.007, bh / 2 - 0.007, 0.004)), 0.0060, 0.0016); tr.translate(0, (by0 + by1) / 2, zp - 0.004); cab(M.steel, boxUV(tr, 'x'));
    // corner guards
    for (const s of [-1, 1]) cab(M.brass, boxUV(at(rbox(0.0045, h - 0.05, 0.026, 0.0018), s * (w / 2 + 0.0008), cy, zf - 0.016), 'y'));
  }

  // ================================================================================================
  // Merge
  // ================================================================================================
  // Cabinet parts are brought into playfield space so both halves of the machine share one mesh per material.
  // Casters are the parts whose shadow reads on the wood; hardware lost under caps, rails or plastics stays out of the shadow pass.
  const cast = new Set([M.wood, M.cabinet, M.trim, M.chrome, M.coral, M.satin, art.plastics]), inv = playfield.matrix.clone().invert(), all = new Map();
  for (const [space, bin] of Object.entries(bins)) for (const [mat, list] of bin) { if (!all.has(mat)) all.set(mat, []); for (const g of list) { if (space === 'cab') g.applyMatrix4(inv); all.get(mat).push(g); } }
  // never seen: triangles wholly inside the wood, and undersides resting on it
  const hw0 = FIELD.W / 2 + 0.0005, hl0 = FIELD.L / 2 + 0.0005, on = (V, o) => abs(V[o]) < hw0 && abs(V[o + 2]) < hl0;
  const buried = (V, a, b, c) => {
    if (!on(V, a) || !on(V, b) || !on(V, c)) return false;
    const top = max(V[a + 1], V[b + 1], V[c + 1]), low = min(V[a + 1], V[b + 1], V[c + 1]);
    return (top < -0.0001 && low > -0.02) || (top < 0.0007 && V[a + 4] < -0.9 && V[b + 4] < -0.9 && V[c + 4] < -0.9);
  };
  for (const [mat, list] of all) mesh(`static_${mat.name || Object.keys(M).find(k => M[k] === mat)}`, mergeAll(list, buried), mat, playfield, { cast: cast.has(mat) });

  // ================================================================================================
  // Lights and animation. GI is baked; only the flashes are real lights, dark when idle.
  // ================================================================================================
  const flash = (name, x, y, h, color, distance) => { const l = new THREE.PointLight(color, 0, distance, 2); l.name = name; l.position.set(...toLocal(x, y, h)); l.castShadow = false; playfield.add(l); return l; };
  const bx = BUMPERS.reduce((s, b) => s + b.x, 0) / BUMPERS.length, by = BUMPERS.reduce((s, b) => s + b.y, 0) / BUMPERS.length;
  const lights = [flash('bumperFlash', bx, by, 0.075, '#ff8a5c', 0.55), flash('slingFlashL', -0.140, 0.268, 0.050, '#ffd9a0', 0.35), flash('slingFlashR', FIELD.playCx * 2 + 0.140, 0.268, 0.050, '#ffd9a0', 0.35)];

  const dynamic = { flipperL, flipperR, drops, spinner: spinnerG, plunger: plungerG, plungerSpring: springG, gate: gateG, bumperRings, bumperCaps };
  const dropY = DROPS.map(() => 0); let lastSync = 0;
  function sync(world) {
    const now = globalThis.performance?.now() ?? 0, dt = min(0.05, (now - lastSync) / 1000); lastSync = now;
    flipperL.rotation.y = world.flippers.left.angle; flipperR.rotation.y = -world.flippers.right.angle;
    // targets fall fast and are lifted a little slower
    drops.forEach((g, i) => { const goal = world.drops[i]?.down ? -(DROPS[i].h + 0.0004) : 0, v = goal < dropY[i] ? 0.55 : 0.30; dropY[i] += max(-v * dt, min(v * dt, goal - dropY[i])); g.position.y = dropY[i]; });
    spinnerG.rotation.x = world.spinner.angle;
    const pull = world.plunger.pull; plungerG.position.z = toLocal(PX, TIP - pull * PULL)[2]; springG.scale.z = (SPRING1 - SPRING0 - pull * PULL) / (SPRING1 - SPRING0);
    gateG.rotation.x = world.gate?.angle ?? 0;
  }
  const INSERT_OFF = 0.02, INSERT_ON = 3.2, CAP_OFF = 0.04, CAP_ON = 2.2, FILAMENT = 60;
  function setLamps(lamps) {
    for (const [k, m] of Object.entries(insertMeshes)) m.material.emissiveIntensity = INSERT_OFF + INSERT_ON * (lamps[k] ?? 0);
    const gi = lamps.gi ?? 1; M.filament.emissiveIntensity = FILAMENT * gi; mats.setGI?.(gi); out.giLevel = gi;
    art.backglass.emissiveIntensity = art.backglass.userData.gain ?? 0.6;
    let sum = 0;
    bumperCaps.forEach((c, i) => { const v = lamps[`bump${i}`] ?? 0; sum += v; c.material.emissiveIntensity = CAP_OFF + CAP_ON * v + 0.12 * gi; bumperRings[i].position.y = RING_UP - RING_DROP * smooth((v - 0.55) / 0.45); });
    lights[0].intensity = 0.05 * min(2, sum); lights[1].intensity = 0.03 * (lamps.slingL ?? 0); lights[2].intensity = 0.03 * (lamps.slingR ?? 0);
  }
  root.updateMatrixWorld(true);
  const out = { root, playfield, dynamic, lights, setLamps, sync, casters, meshes, art, giPositions, giLevel: 1, inserts: insertMeshes, detail };
  return out;
}
