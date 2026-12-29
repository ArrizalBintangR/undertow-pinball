// PBR map sets: photoscans listed in assets/tex/manifest.json, else procedural maps synthesised on the CPU.
// Every height is in metres and every tile has a physical size, so normals come out with true slopes.
// Generators draw grain and brushing along x; build() transposes, so on the mesh it follows v, which is table.js' convention.
// Mesh uvs are UV_M metres per unit. Rows run with v (row 0 = v 0). No DOM use at import.
import * as THREE from 'three';
import { FIELD, FLIPPERS, BUMPERS, WALLS } from '../config.js';

export const UV_M = 0.25;   // metres per uv unit on every box projected or swept part (see boxUV in table.js)
const TAU = Math.PI * 2;
const clamp = (x, a = 0, b = 1) => x < a ? a : x > b ? b : x;
const smooth = (a, b, x) => { const t = clamp((x - a) / (b - a)); return t * t * (3 - 2 * t); };
const mix = (a, b, t) => a + (b - a) * t;
const tick = () => new Promise(r => setTimeout(r));
export function rng(seed) { let s = seed >>> 0; return () => { s = s + 0x6D2B79F5 | 0; let t = Math.imul(s ^ s >>> 15, 1 | s); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; }; }

// ---------- scalar fields ----------
// Tileable value noise with fx * fy cells, quintic interpolation, output about -1..1. Adds amp * noise into out.
function addNoise(out, w, h, fx, fy, amp, seed) {
  fx = Math.min(fx, w >> 1); fy = Math.min(fy, h >> 1);
  const R = rng(seed * 7919 + fx * 131 + fy), L = new Float32Array(fx * fy); for (let i = 0; i < L.length; i++) L[i] = R() * 2 - 1;
  const xi = new Int32Array(w), xj = new Int32Array(w), xt = new Float32Array(w);
  for (let x = 0; x < w; x++) { const p = x * fx / w, i = p | 0, t = p - i; xi[x] = i; xj[x] = (i + 1) % fx; xt[x] = t * t * t * (t * (t * 6 - 15) + 10); }
  for (let y = 0; y < h; y++) {
    const p = y * fy / h, j = p | 0, t0 = p - j, t = t0 * t0 * t0 * (t0 * (t0 * 6 - 15) + 10), a = j * fx, b = (j + 1) % fy * fx, o = y * w;
    for (let x = 0; x < w; x++) {
      const i = xi[x], k = xj[x], s = xt[x], u = L[a + i] + (L[a + k] - L[a + i]) * s, v = L[b + i] + (L[b + k] - L[b + i]) * s;
      out[o + x] += amp * (u + (v - u) * t);
    }
  }
  return out;
}
function fbm(w, h, fx, fy, oct, seed, gain = 0.5) {
  const o = new Float32Array(w * h); let a = 1, sum = 0;
  for (let i = 0; i < oct; i++) { addNoise(o, w, h, fx << i, fy << i, a, seed + i); sum += a; a *= gain; }
  for (let i = 0; i < o.length; i++) o[i] /= sum * 0.6;
  return o;
}
function boxBlur(src, w, h, r) {
  const tmp = new Float32Array(w * h), out = new Float32Array(w * h), n = 2 * r + 1;
  for (let y = 0; y < h; y++) { let s = 0; const o = y * w; for (let x = -r; x <= r; x++) s += src[o + (x + w) % w]; for (let x = 0; x < w; x++) { tmp[o + x] = s / n; s += src[o + (x + r + 1) % w] - src[o + (x - r + w) % w]; } }
  for (let x = 0; x < w; x++) { let s = 0; for (let y = -r; y <= r; y++) s += tmp[(y + h) % h * w + x]; for (let y = 0; y < h; y++) { out[y * w + x] = s / n; s += tmp[(y + r + 1) % h * w + x] - tmp[(y - r + h) % h * w + x]; } }
  return out;
}
function splat(f, w, h, x, y, a) {
  const i = Math.floor(x), j = Math.floor(y), s = x - i, t = y - j, x0 = ((i % w) + w) % w, x1 = (x0 + 1) % w, y0 = (((j % h) + h) % h) * w, y1 = (((j + 1) % h + h) % h) * w;
  f[y0 + x0] += a * (1 - s) * (1 - t); f[y0 + x1] += a * s * (1 - t); f[y1 + x0] += a * (1 - s) * t; f[y1 + x1] += a * s * t;
}
// n random hairline scratches; amount tapers at both ends. dir = null for isotropic, else mean angle +- spread.
function scratches(f, w, h, { n, len, amt, curve = 0.004, dir = null, spread = 0.3, seed = 1 }) {
  const R = rng(seed);
  for (let i = 0; i < n; i++) {
    let x = R() * w, y = R() * h, a = dir === null ? R() * TAU : dir + (R() - 0.5) * 2 * spread; const L = len * (0.25 + 1.5 * R() * R()), c = (R() - 0.5) * 2 * curve, d = amt * (0.25 + R());
    for (let s = 0; s < L; s += 0.75) { splat(f, w, h, x, y, 0.75 * d * Math.sqrt(Math.sin(Math.PI * Math.min(1, s / L)))); x += Math.cos(a) * 0.75; y += Math.sin(a) * 0.75; a += c; }
  }
  return f;
}
// Tileable cellular noise: F2 - F1 (cell walls at 0) and a random id per cell.
function cells(w, h, n, m, seed, warp) {
  const R = rng(seed), px = new Float32Array(n * m), py = new Float32Array(n * m), id = new Float32Array(n * m);
  for (let i = 0; i < n * m; i++) { px[i] = R(); py[i] = R(); id[i] = R(); }
  const wall = new Float32Array(w * h), cid = new Float32Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const k = y * w + x, u = x * n / w + (warp ? warp[k] : 0), v = y * m / h + (warp ? warp[(k + 7919) % (w * h)] : 0), ci = Math.floor(u), cj = Math.floor(v);
    let a = 9, b = 9, best = 0;
    for (let j = -1; j < 2; j++) for (let i = -1; i < 2; i++) {
      const q = ((cj + j) % m + m) % m * n + ((ci + i) % n + n) % n, dx = ci + i + px[q] - u, dy = cj + j + py[q] - v, d = dx * dx + dy * dy;
      if (d < a) { b = a; a = d; best = q; } else if (d < b) b = d;
    }
    wall[k] = Math.sqrt(b) - Math.sqrt(a); cid[k] = id[best];
  }
  return { wall, cid };
}
// Greasy fingerprints: ridge pattern 0..1. pxm = pixels per metre.
function fingerprints(f, w, h, pxm, n, seed) {
  const R = rng(seed);
  const one = (cx, cy, ang, k, str) => {
    const rx = 0.0068 * k * pxm, ry = 0.0095 * k * pxm, r = Math.ceil(ry * 1.15), ca = Math.cos(ang), sa = Math.sin(ang), ridge = TAU / (0.00052 * k * pxm), wx = (R() - 0.5) * 0.5, ph = R() * 6, sm = R() * 6;
    for (let j = -r; j <= r; j++) for (let i = -r; i <= r; i++) {
      const u = i * ca + j * sa, v = -i * sa + j * ca, e = (u / rx) ** 2 + (v / ry) ** 2; if (e > 1) continue;
      const p = u / rx, q = v / ry, core = Math.hypot(p + 0.12 * Math.sin(q * 3 + ph), (q + 0.15) * (0.62 + wx * p)) * rx * (1 + 0.05 * Math.sin(4 * Math.atan2(q + 0.15, p) + ph));
      const ridges = 0.5 + 0.5 * Math.sin(core * ridge), patch = 0.65 + 0.35 * Math.sin(p * 3.1 + sm) * Math.sin(q * 2.7 + sm * 2);
      const x = ((Math.round(cx) + i) % w + w) % w, y = ((Math.round(cy) + j) % h + h) % h;
      f[y * w + x] = Math.max(f[y * w + x], str * patch * (1 - e) ** 0.45 * (0.22 + 0.78 * smooth(0.25, 0.75, ridges)));
    }
  };
  for (let i = 0; i < n; i++) {   // hands leave groups, not single prints
    const cx = R() * w, cy = R() * h, a = R() * TAU, m = 1 + (R() * 4 | 0);
    for (let q = 0; q < m; q++) one(cx + Math.cos(a) * q * 0.021 * pxm, cy + Math.sin(a) * q * 0.021 * pxm + (R() - 0.5) * 0.012 * pxm, a + Math.PI / 2 + (R() - 0.5) * 0.4, 0.85 + R() * 0.3, 0.45 + R() * 0.55);
  }
  return f;
}
function dustSpecks(f, w, h, n, seed, amt = 1) {
  const R = rng(seed);
  for (let i = 0; i < n; i++) { const x = R() * w, y = R() * h, r = 0.4 + 1.3 * R() ** 4; for (let j = -2; j <= 2; j++) for (let k = -2; k <= 2; k++) splat(f, w, h, x + k, y + j, amt * Math.exp(-(k * k + j * j) / (r * r))); }
  return scratches(f, w, h, { n: n / 40 | 0, len: 22, amt: amt * 0.6, curve: 0.12, seed: seed + 5 });  // lint fibres
}

// ---------- arrays -> textures ----------
function finish(t, name, { srgb = false, aniso = 8, repeat = 1, wrap = THREE.RepeatWrapping } = {}) {
  t.name = name; t.wrapS = t.wrapT = wrap; t.magFilter = THREE.LinearFilter; t.minFilter = THREE.LinearMipmapLinearFilter; t.generateMipmaps = true;
  t.anisotropy = aniso; t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace; t.repeat.set(repeat, repeat);
  t.userData.library = true; t.needsUpdate = true; return t;
}
const data = (px, w, h, name, o) => finish(new THREE.DataTexture(px, w, h, THREE.RGBAFormat, THREE.UnsignedByteType), name, o);
const b8 = x => x <= 0 ? 0 : x >= 1 ? 255 : x * 255 + 0.5 | 0;
export function normalPixels(height, w, h, dx, dy = dx, wrap = true) {   // heights and texel sizes in metres
  const o = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++) {
    const u = (wrap ? (y + 1) % h : Math.min(y + 1, h - 1)) * w, d = (wrap ? (y - 1 + h) % h : Math.max(y - 1, 0)) * w, c = y * w;
    for (let x = 0; x < w; x++) {
      const r = wrap ? (x + 1) % w : Math.min(x + 1, w - 1), l = wrap ? (x - 1 + w) % w : Math.max(x - 1, 0), nx = (height[c + l] - height[c + r]) / (2 * dx), ny = (height[d + x] - height[u + x]) / (2 * dy), k = 0.5 / Math.sqrt(nx * nx + ny * ny + 1), i = (c + x) * 4;
      o[i] = b8(nx * k + 0.5); o[i + 1] = b8(ny * k + 0.5); o[i + 2] = b8(k + 0.5); o[i + 3] = 255;
    }
  }
  return o;
}
// Raw set {w, h, sizeM, diff(i) -> sRGB 0..1, height, rough, metal, aoK, dispM} -> textures. AO, roughness and metalness share one image.
// Roughness is stored normalised to a mean of 0.7; roughScale restores it, so a clone that sets its own roughness stays sensible.
const transpose = (a, w) => { const o = new Float32Array(a.length); for (let y = 0; y < w; y++) for (let x = 0; x < w; x++) o[y * w + x] = a[x * w + y]; return o; };
function build(name, s, o) {
  const { w, h, sizeM } = s, n = w * h, repeat = UV_M / sizeM, out = { sizeM, w, h }, tr = i => (i % w) * w + (i / w | 0);
  for (const k of ['height', 'rough', 'streak']) if (s[k]) s[k] = transpose(s[k], w);
  if (s.rough) { let m = 0; for (const v of s.rough) m += v; m /= n; out.roughScale = Math.min(1, m / 0.7); for (let i = 0; i < n; i++) s.rough[i] /= out.roughScale; }
  if (s.diff) { const p = new Uint8Array(n * 4); for (let i = 0; i < n; i++) { const c = s.diff(tr(i)); p[i * 4] = b8(c[0]); p[i * 4 + 1] = b8(c[1]); p[i * 4 + 2] = b8(c[2]); p[i * 4 + 3] = 255; } out.diffPx = p; out.map = data(p, w, h, name + '_diff', { ...o, srgb: true, repeat }); }
  let ao = null;
  if (s.height) {
    out.normalMap = data(normalPixels(s.height, w, h, sizeM / w), w, h, name + '_nor', { ...o, repeat });
    if (s.aoK) { const bl = boxBlur(s.height, w, h, Math.max(2, w >> 7)); ao = new Float32Array(n); for (let i = 0; i < n; i++) ao[i] = 1 - clamp((bl[i] - s.height[i]) * s.aoK, 0, 0.75); }
    if (s.disp) { let lo = 1e9, hi = -1e9; for (const v of s.height) { if (v < lo) lo = v; if (v > hi) hi = v; } const p = new Uint8Array(n * 4); for (let i = 0; i < n; i++) { p[i * 4] = p[i * 4 + 1] = p[i * 4 + 2] = b8((s.height[i] - lo) / (hi - lo)); p[i * 4 + 3] = 255; } out.displacementMap = data(p, w, h, name + '_disp', { ...o, repeat }); out.dispM = hi - lo; }
  }
  if (s.rough) { const p = new Uint8Array(n * 4); for (let i = 0; i < n; i++) { p[i * 4] = ao ? b8(ao[i]) : 255; p[i * 4 + 1] = b8(s.rough[i]); p[i * 4 + 2] = 255; p[i * 4 + 3] = 255; } out.roughnessMap = data(p, w, h, name + '_orm', { ...o, repeat }); out.metalnessMap = out.roughnessMap; if (ao) out.aoMap = out.roughnessMap; }
  return out;
}

// ---------- procedural slots ----------
const field = n => new Float32Array(n);
const P = {
  // Plain-sawn hard maple, grain along u.
  wood(S) {
    const w = S, h = S, sizeM = 0.42, n = w * h, warp = fbm(w, h, 2, 3, 3, 11), fine = fbm(w, h, 6, 200, 2, 13), fibre = fbm(w, h, 24, 512, 1, 14), mott = fbm(w, h, 5, 6, 4, 15), curl = fbm(w, h, 28, 4, 2, 16);
    const pores = scratches(field(n), w, h, { n: S * 9, len: S / 110, amt: 0.45, curve: 0, dir: 0, spread: 0.03, seed: 17 });
    const ring = field(n), height = field(n), rough = field(n), R = rng(3), rings = 17, gap = Array.from({ length: rings }, () => R());
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const i = y * w + x, p = y / h * rings + warp[i] * 1.5 + 0.35 * Math.sin(TAU * x / w), q = ((p % rings) + rings) % rings, k = q | 0, t = q - k;
      ring[i] = (0.35 + 0.65 * gap[k]) * smooth(0.25, 0.93, t) * (1 - smooth(0.95, 1, t));
      height[i] = 6e-6 * fibre[i] - 9e-6 * Math.min(1.5, pores[i]) - 5e-6 * ring[i]; rough[i] = clamp(0.56 + 0.05 * fine[i] - 0.06 * ring[i] + 0.1 * Math.min(1, pores[i]) + 0.03 * mott[i], 0.3, 0.8);
    }
    const a = [0.905, 0.782, 0.612], b = [0.765, 0.585, 0.395], c = [0, 0, 0];
    return { w, h, sizeM, height, rough, aoK: 1.5e4, diff: i => { const t = clamp(0.46 * ring[i] + 0.10 * fine[i] + 0.10 * mott[i] + 0.15), k = 1 - 0.22 * Math.min(1, pores[i]) + 0.025 * curl[i] + 0.02 * fibre[i]; for (let j = 0; j < 3; j++) c[j] = mix(a[j], b[j], t) * k; return c; } };
  },
  // Sprayed lacquer over plywood: neutral albedo (tinted by material.color), telegraphed grain, chips, dust.
  cabinet(S) {
    const w = S, h = S, sizeM = 0.6, n = w * h, grain = fbm(w, h, 5, 220, 2, 21), peel = fbm(w, h, 230, 230, 1, 22), mott = fbm(w, h, 4, 4, 5, 23), sc = scratches(field(n), w, h, { n: 130, len: 70, amt: 0.8, seed: 24 }), dust = dustSpecks(field(n), w, h, 1300, 25, 0.8);
    const height = field(n), rough = field(n), c = [0, 0, 0];
    for (let i = 0; i < n; i++) { height[i] = 7e-6 * grain[i] + 5e-6 * peel[i] - 6e-6 * Math.min(1, sc[i]); rough[i] = clamp(0.42 + 0.06 * mott[i] + 0.2 * Math.min(1, sc[i]) + 0.3 * Math.min(1, dust[i])); }
    return { w, h, sizeM, height, rough, aoK: 1e4, diff: i => { const v = 0.93 + 0.035 * mott[i] + 0.02 * grain[i] + 0.05 * Math.min(1, sc[i]); c[0] = v + 0.03 * Math.min(1, dust[i]); c[1] = c[2] = v; return c; } };
  },
  // Linear brushed 304 stainless, strokes along u.
  brushedSteel(S) {
    const w = S, h = S, sizeM = 0.16, n = w * h, a = fbm(w, h, 3, 512, 1, 31), b = fbm(w, h, 7, 300, 1, 32), broad = fbm(w, h, 2, 40, 2, 33), mott = fbm(w, h, 4, 4, 4, 34);
    const sc = scratches(field(n), w, h, { n: S * 1.6, len: S / 5, amt: 0.5, curve: 0, dir: 0, spread: 0.012, seed: 35 }), odd = scratches(field(n), w, h, { n: 26, len: 120, amt: 0.9, seed: 36 }), fp = fingerprints(field(n), w, h, w / sizeM, 3, 37);
    const height = field(n), rough = field(n), c = [0, 0, 0];
    for (let i = 0; i < n; i++) { height[i] = 1.5e-6 * a[i] + 1.3e-6 * b[i] - 3e-6 * Math.min(1.5, sc[i]) - 4e-6 * Math.min(1, odd[i]); rough[i] = clamp(0.30 + 0.05 * broad[i] + 0.035 * a[i] + 0.04 * mott[i] + 0.07 * Math.min(1, sc[i]) + 0.13 * fp[i]); }
    return { w, h, sizeM, height, rough, streak: b, diff: i => { const v = 0.965 + 0.02 * a[i] + 0.02 * b[i] - 0.03 * Math.min(1, sc[i]) - 0.05 * fp[i]; c[0] = v; c[1] = v * 0.998; c[2] = v * 0.99; return c; } };
  },
  // Hand polished brass, tarnish in patches.
  brass(S) {
    const w = S, h = S, sizeM = 0.1, n = w * h, pat = fbm(w, h, 4, 4, 6, 41, 0.58), fine = fbm(w, h, 90, 90, 2, 42), sc = scratches(field(n), w, h, { n: 1500, len: 70, amt: 0.5, seed: 43 }), spots = dustSpecks(field(n), w, h, 350, 44, 0.9), fp = fingerprints(field(n), w, h, w / sizeM, 2, 45);
    const height = field(n), rough = field(n), t = field(n), c = [0, 0, 0];
    for (let i = 0; i < n; i++) { t[i] = clamp(0.55 * smooth(0.0, 0.75, pat[i]) + 0.35 * Math.min(1, spots[i]) + 0.22 * fp[i]); height[i] = 1e-6 * fine[i] - 1.6e-6 * Math.min(1.5, sc[i]) - 3e-6 * Math.min(1, spots[i]); rough[i] = clamp(0.17 + 0.26 * t[i] + 0.10 * Math.min(1, sc[i]) + 0.02 * fine[i]); }
    return { w, h, sizeM, height, rough, diff: i => { const k = t[i]; c[0] = mix(0.955, 0.66, k); c[1] = mix(0.86, 0.50, k); c[2] = mix(0.62, 0.30, k); return c; } };
  },
  // Full-grain leather: pebbled cells, creases, pores.
  leather(S) {
    const w = S, h = S, sizeM = 0.11, n = w * h, warp = fbm(w, h, 12, 12, 3, 51); for (let i = 0; i < n; i++) warp[i] *= 0.55;
    const big = cells(w, h, 84, 84, 52, warp), small = cells(w, h, 210, 210, 53, null), low = fbm(w, h, 4, 4, 4, 54), fine = fbm(w, h, 220, 220, 1, 55), cr = boxBlur(scratches(field(n), w, h, { n: 70, len: 160, amt: 0.6, curve: 0.02, seed: 56 }), w, h, 2);
    const height = field(n), rough = field(n), c = [0, 0, 0];
    for (let i = 0; i < n; i++) { const d = smooth(0, 0.30, big.wall[i]); height[i] = 6.5e-5 * d + 0.7e-5 * smooth(0, 0.4, small.wall[i]) * d + 3e-5 * (big.cid[i] - 0.5) * d + 3e-5 * low[i] - 7e-5 * Math.min(1, cr[i] * 2) + 3e-6 * fine[i]; rough[i] = clamp(0.66 - 0.17 * d + 0.06 * low[i] + 0.04 * fine[i]); }
    return { w, h, sizeM, height, rough, aoK: 1.2e4, disp: true, diff: i => { const v = 0.80 + 0.14 * smooth(0, 0.3, big.wall[i]) + 0.05 * low[i] + 0.05 * (big.cid[i] - 0.5); c[0] = v; c[1] = v * 0.985; c[2] = v * 0.965; return c; } };
  },
  // Fine-texture powder coat.
  blackMetal(S) {
    const w = S, h = S, sizeM = 0.12, n = w * h, a = fbm(w, h, 105, 105, 2, 61), b = fbm(w, h, 34, 34, 2, 62), low = fbm(w, h, 4, 4, 4, 63), sc = scratches(field(n), w, h, { n: 34, len: 90, amt: 0.9, seed: 64 }), dust = dustSpecks(field(n), w, h, 380, 65, 0.8);
    const height = field(n), rough = field(n), c = [0, 0, 0];
    for (let i = 0; i < n; i++) { height[i] = 1.4e-5 * a[i] + 1.2e-5 * b[i] - 5e-6 * Math.min(1, sc[i]); rough[i] = clamp(0.50 + 0.05 * low[i] + 0.05 * a[i] - 0.14 * Math.min(1, sc[i]) + 0.25 * Math.min(1, dust[i])); }
    return { w, h, sizeM, height, rough, aoK: 9000, diff: i => { const v = 0.86 + 0.05 * low[i] + 0.14 * Math.min(1, sc[i]) + 0.18 * Math.min(1, dust[i]); c[0] = c[1] = c[2] = v; return c; } };
  },
};
// Shared imperfection layers for materials without a scan slot.
const X = {
  chrome(S) { // buffing haze, wipe marks, fingerprints
    const w = S, h = S, sizeM = 0.13, n = w * h, low = fbm(w, h, 5, 5, 5, 71), sc = scratches(field(n), w, h, { n: 900, len: 90, amt: 0.35, curve: 0.012, seed: 72 }), fp = fingerprints(field(n), w, h, w / sizeM, 5, 73), du = dustSpecks(field(n), w, h, 260, 74, 0.6), height = field(n), rough = field(n);
    for (let i = 0; i < n; i++) { height[i] = -5e-7 * Math.min(1.5, sc[i]) + 1.5e-6 * low[i]; rough[i] = clamp(0.055 + 0.03 * smooth(-0.1, 0.9, low[i]) + 0.05 * Math.min(1, sc[i]) + 0.2 * fp[i] + 0.25 * Math.min(1, du[i])); }
    return { w, h, sizeM, height, rough };
  },
  plastic(S) { // moulded plastic: orange peel, swirl scratches, dust
    const w = S, h = S, sizeM = 0.12, n = w * h, peel = fbm(w, h, 40, 40, 2, 81), low = fbm(w, h, 4, 4, 4, 82), sc = scratches(field(n), w, h, { n: 420, len: 70, amt: 0.45, curve: 0.02, seed: 83 }), du = dustSpecks(field(n), w, h, 420, 84, 0.7), height = field(n), rough = field(n);
    for (let i = 0; i < n; i++) { height[i] = 5e-6 * peel[i] - 1.6e-6 * Math.min(1.5, sc[i]); rough[i] = clamp(0.5 + 0.09 * low[i] + 0.22 * Math.min(1, sc[i]) + 0.4 * Math.min(1, du[i])); }
    return { w, h, sizeM, height, rough };
  },
  rubber(S) { // silicone ring rubber: bloom, ball scuffs, grime
    const w = S, h = S, sizeM = 0.08, n = w * h, a = fbm(w, h, 130, 130, 1, 91), low = fbm(w, h, 5, 5, 5, 92), sc = boxBlur(scratches(field(n), w, h, { n: 130, len: 60, amt: 2.6, dir: 0, spread: 0.5, seed: 93 }), w, h, 2), dirt = fbm(w, h, 9, 9, 5, 94), height = field(n), rough = field(n), c = [0, 0, 0];
    for (let i = 0; i < n; i++) { height[i] = 3.5e-6 * a[i] + 1.2e-5 * low[i] - 7e-6 * Math.min(1, sc[i]); rough[i] = clamp(0.66 + 0.07 * low[i] + 0.05 * a[i] - 0.2 * Math.min(1, sc[i])); }
    return { w, h, sizeM, height, rough, aoK: 5e3, diff: i => { const k = clamp(1 - 0.34 * Math.min(1, sc[i]) - 0.10 * smooth(-0.3, 0.9, dirt[i])); c[0] = k; c[1] = k * 0.985; c[2] = k * 0.96; return c; } };
  },
  glass(S) { // grease and dust only
    const w = S, h = S, sizeM = 0.36, n = w * h, low = fbm(w, h, 3, 3, 5, 101), wipe = fbm(w, h, 3, 34, 3, 102), fp = fingerprints(field(n), w, h, w / sizeM, 6, 103), du = dustSpecks(field(n), w, h, 1100, 104, 0.8), sc = scratches(field(n), w, h, { n: 90, len: 150, amt: 0.4, curve: 0.006, seed: 105 }), rough = field(n);
    for (let i = 0; i < n; i++) rough[i] = clamp(0.05 + 0.07 * smooth(0.1, 1, low[i]) * (0.6 + 0.4 * wipe[i]) + 0.75 * fp[i] + 0.8 * Math.min(1, du[i]) + 0.35 * Math.min(1, sc[i]));
    return { w, h, sizeM, rough };
  },
  varnish(S) { // clear coat normal: orange peel plus fine ball swirl
    const w = S, h = S, sizeM = 0.1, n = w * h, peel = fbm(w, h, 14, 14, 3, 111), height = field(n), sc = scratches(field(n), w, h, { n: 300, len: 150, amt: 0.3, curve: 0.012, seed: 112 });
    for (let i = 0; i < n; i++) height[i] = 6e-6 * peel[i] - 5e-7 * Math.min(1.5, sc[i]);
    return { w, h, sizeM, height };
  },
  stipple(S) { // underside of a lamp insert: moulded lens stipple
    const w = S, h = S, sizeM = 0.04, n = w * h, height = field(n), N = 15, low = fbm(w, h, 6, 6, 3, 121);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const r = y * N / h, o = (r | 0) & 1 ? 0.5 : 0, u = x * N / w + o, a = u - Math.floor(u) - 0.5, b = r - Math.floor(r) - 0.5; height[y * w + x] = 3.0e-4 * Math.sqrt(Math.max(0, 0.27 - a * a - b * b)) + 4e-6 * low[y * w + x]; }
    return { w, h, sizeM, height, rough: field(n).fill(1), aoK: 4000 };
  },
};

// Anisotropy direction map: rg = brushing direction (along v with per-stroke jitter), b = strength.
function brushDirection(S, sizeM, streak, o) {
  const p = new Uint8Array(S * S * 4), st = boxBlur(streak, S, S, 1);
  for (let i = 0; i < S * S; i++) { const a = st[i] * 0.09; p[i * 4] = b8(Math.sin(a) * 0.5 + 0.5); p[i * 4 + 1] = b8(Math.cos(a) * 0.5 + 0.5); p[i * 4 + 2] = b8(0.93 - 0.12 * Math.abs(st[i])); p[i * 4 + 3] = 255; }
  return data(p, S, S, 'brush_dir', { ...o, repeat: UV_M / sizeM });
}

// Clear coat roughness over the whole playfield: swirls where the ball really travels.
function fieldWear(o) {
  const w = 768, h = 1536, c = document.createElement('canvas'); c.width = w; c.height = h; const g = c.getContext('2d', { willReadFrequently: true }), R = rng(5), X0 = x => (x / FIELD.W + 0.5) * w, Y0 = y => (1 - y / FIELD.L) * h;
  g.fillStyle = '#000'; g.fillRect(0, 0, w, h); g.lineCap = 'round'; g.globalCompositeOperation = 'lighter';
  const trail = (x, y, a, len, k, al, lw) => { g.strokeStyle = `rgba(255,255,255,${al})`; g.lineWidth = lw; g.beginPath(); g.moveTo(X0(x), Y0(y)); for (let d = 0; d < len; d += 0.008) { x += Math.cos(a) * 0.008; y += Math.sin(a) * 0.008; a += k * 0.008; g.lineTo(X0(x), Y0(y)); } g.stroke(); };
  for (let i = 0; i < 900; i++) trail((R() - 0.5) * 0.46, R() * 1.0 + 0.02, R() * TAU, 0.03 + R() * 0.16, (R() - 0.5) * 16, 0.05 + R() * 0.09, 0.6 + R() * 0.8);
  for (const b of BUMPERS) for (let i = 0; i < 90; i++) { const a = R() * TAU, r = b.r + 0.004 + R() * 0.03; trail(b.x + Math.cos(a) * r, b.y + Math.sin(a) * r, a + (R() - 0.5) * 1.6, 0.02 + R() * 0.06, (R() - 0.5) * 12, 0.05 + 0.1 * R(), 0.8); }
  for (const f of [FLIPPERS.left, FLIPPERS.right]) for (let i = 0; i < 130; i++) { const m = f === FLIPPERS.left ? 1 : -1; trail(f.x + m * (0.01 + R() * 0.08), f.y + (R() - 0.6) * 0.06, Math.PI / 2 + m * (R() - 0.3) * 0.9, 0.05 + R() * 0.2, (R() - 0.5) * 5, 0.04 + 0.1 * R(), 0.8); }
  for (const id of ['inL', 'inR']) { const p = WALLS.find(q => q.id === id)?.pts, m = id === 'inL' ? 1 : -1; if (p) for (let i = 0; i < 70; i++) trail(p[0][0] + m * (0.013 + (R() - 0.5) * 0.012), p[0][1] + 0.05 * R(), -Math.PI / 2, 0.06 + R() * 0.05, m * (3 + R() * 5), 0.09, 0.8); }
  for (let i = 0; i < 46; i++) trail(0.231 + (R() - 0.5) * 0.007, 0.1 + R() * 0.3, Math.PI / 2, 0.2 + R() * 0.45, 0, 0.09, 0.9);   // shooter lane groove
  const px = g.getImageData(0, 0, w, h).data, low = fbm(w, h, 5, 10, 5, 131), p = new Uint8Array(w * h * 4), du = dustSpecks(field(w * h), w, h, 900, 132, 0.5);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const i = y * w + x, t = px[((h - 1 - y) * w + x) * 4] / 255; p[i * 4] = 255; p[i * 4 + 1] = b8(0.20 + 0.10 * smooth(-0.3, 0.9, low[i]) + 0.42 * Math.min(1, t) + 0.4 * Math.min(1, du[i])); p[i * 4 + 2] = 255; p[i * 4 + 3] = 255; }
  return data(p, w, h, 'field_wear', { ...o, repeat: 1, wrap: THREE.ClampToEdgeWrapping });
}
// Slow warp of the ply (cupping, seasonal movement): 0..1, scaled by the material's displacementScale.
function fieldWarp(o) {
  const w = 128, h = 256, f = fbm(w, h, 2, 4, 3, 141), g = fbm(w, h, 24, 6, 2, 142), p = new Uint8Array(w * h * 4); let lo = 9, hi = -9;
  for (let i = 0; i < f.length; i++) { f[i] += 0.25 * g[i]; lo = Math.min(lo, f[i]); hi = Math.max(hi, f[i]); }
  for (let i = 0; i < f.length; i++) { p[i * 4] = p[i * 4 + 1] = p[i * 4 + 2] = b8((f[i] - lo) / (hi - lo)); p[i * 4 + 3] = 255; }
  return data(p, w, h, 'field_warp', { ...o, repeat: 1, wrap: THREE.ClampToEdgeWrapping });
}

// Lamp seen through an insert (uv 0..1 across the part, centre 0.5): hot spot, moulded starburst, lens stipple.
function insertGlow(o) {
  const S = 256, p = new Uint8Array(S * S * 4), l = fbm(S, S, 5, 5, 3, 161);
  for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) { const i = y * S + x, u = (x + 0.5) / S - 0.5, v = (y + 0.5) / S - 0.5, d = Math.hypot(u, v), a = Math.atan2(v, u), k = clamp(0.30 + 0.70 * Math.exp(-d * d * 22) + 0.09 * Math.cos(a * 16) * smooth(0.06, 0.2, d) + 0.05 * l[i]); p[i * 4] = p[i * 4 + 1] = p[i * 4 + 2] = b8(k); p[i * 4 + 3] = 255; }
  return data(p, S, S, 'insert_glow', { ...o, repeat: 1, wrap: THREE.ClampToEdgeWrapping });
}

// ---------- images ----------
const TEX = new URL('../../assets/tex/', import.meta.url);
async function manifest() { try { const r = await fetch(new URL('manifest.json', TEX)); return r.ok ? await r.json() : {}; } catch { return {}; } }
function loadImage(file) { return new Promise(res => { const i = new Image(); i.onload = () => res(i); i.onerror = () => { console.info('scan missing, using the procedural map:', file); res(null); }; i.src = new URL(file.replace(/^assets\/tex\//, ''), TEX); }); }
// Quarter turn for scans whose grain runs across the image: {"rotate": true} in the manifest. Normals turn with the picture.
function turn(im, on, normal) {
  if (!im || !on) return im; const w = im.height, h = im.width, c = document.createElement('canvas'); c.width = w; c.height = h; const g = c.getContext('2d', { willReadFrequently: true }); g.translate(0, h); g.rotate(-Math.PI / 2); g.drawImage(im, 0, 0);
  if (normal) { const d = g.getImageData(0, 0, w, h), p = d.data; for (let i = 0; i < p.length; i += 4) { const x = p[i]; p[i] = 255 - p[i + 1]; p[i + 1] = x; } g.putImageData(d, 0, 0); }
  return c;
}
export function pixels(src, w = src.width, h = src.height) {   // rows bottom up, like v
  const c = document.createElement('canvas'); c.width = w; c.height = h; const g = c.getContext('2d', { willReadFrequently: true }); g.translate(0, h); g.scale(1, -1); g.drawImage(src, 0, 0, w, h); return g.getImageData(0, 0, w, h).data;
}
function toCanvas(px, w, h) { const c = document.createElement('canvas'); c.width = w; c.height = h; const g = c.getContext('2d'), d = g.createImageData(w, h); for (let y = 0; y < h; y++) d.data.set(px.subarray((h - 1 - y) * w * 4, (h - y) * w * 4), y * w * 4); g.putImageData(d, 0, 0); return c; }

// ---------- ball atlas ----------
// Six equal-angle cube faces (3 x 2) with a gutter, every texel evaluated on the sphere: no poles, no seams.
const GUTTER = 0.025, G = 1 / (1 - 2 * GUTTER);
// face -> [normal, u axis, v axis], u x v = n
export const FACES = [[[0, 0, 1], [1, 0, 0], [0, 1, 0]], [[1, 0, 0], [0, 0, -1], [0, 1, 0]], [[0, 0, -1], [-1, 0, 0], [0, 1, 0]], [[-1, 0, 0], [0, 0, 1], [0, 1, 0]], [[0, 1, 0], [1, 0, 0], [0, 0, -1]], [[0, -1, 0], [1, 0, 0], [0, 0, 1]]];
export const atlasUV = (f, a, b) => [(f % 3 + 0.5 + 0.5 * a / G) / 3, ((f / 3 | 0) + 0.5 + 0.5 * b / G) / 2];   // a, b in -1..1 across the face, equal angle
export function faceDir(f, a, b, o = [0, 0, 0]) { const [n, u, v] = FACES[f], s = Math.tan(a * Math.PI / 4), t = Math.tan(b * Math.PI / 4), k = 1 / Math.sqrt(1 + s * s + t * t); for (let i = 0; i < 3; i++) o[i] = (n[i] + u[i] * s + v[i] * t) * k; return o; }
export function faceCoords(f, x, y, z) { const [n, u, v] = FACES[f], d = x * n[0] + y * n[1] + z * n[2]; return [Math.atan((x * u[0] + y * u[1] + z * u[2]) / d) * 4 / Math.PI, Math.atan((x * v[0] + y * v[1] + z * v[2]) / d) * 4 / Math.PI]; }
const faceOf = (x, y, z) => { const ax = Math.abs(x), ay = Math.abs(y), az = Math.abs(z); return ay > ax && ay > az ? (y > 0 ? 4 : 5) : az >= ax ? (z > 0 ? 0 : 2) : (x > 0 ? 1 : 3); };
function noise3(seed) {
  const R = rng(seed), T = new Float32Array(4096); for (let i = 0; i < 4096; i++) T[i] = R() * 2 - 1;
  const L = (x, y, z) => T[(Math.imul(x, 73) + Math.imul(y, 947) + Math.imul(z, 2371) ^ (x * 5 + y * 3 + z)) & 4095], q = t => t * t * (3 - 2 * t);
  return (x, y, z) => { const i = Math.floor(x), j = Math.floor(y), k = Math.floor(z), a = q(x - i), b = q(y - j), c = q(z - k), e = (y, z) => { const p = L(i, y, z); return p + (L(i + 1, y, z) - p) * a; }, f = z => { const p = e(j, z); return p + (e(j + 1, z) - p) * b; }, p = f(k); return p + (f(k + 1) - p) * c; };
}
// groove {floor, edge}: half widths in metres along the surface from the equator. scan {rough, disp, nor, sizeM} of {px, w, h}, or null.
function ballMaps(C, r, groove, scan, o) {
  const W = C * 3, H = C * 2, n = W * H, height = field(n), haze = field(n), mark = field(n), d = [0, 0, 0], N1 = noise3(201), N2 = noise3(202), N3 = noise3(203);
  const cell = (f, x, y) => ((f / 3 | 0) * C + y) * W + (f % 3) * C + x, ang = x => (2 * (x + 0.5) / C - 1) * G;
  const q = 4, S = C / q, lo = field((S + 1) * (S + 1));   // grease and water marks, quarter resolution
  for (let f = 0; f < 6; f++) {
    for (let y = 0; y <= S; y++) for (let x = 0; x <= S; x++) { faceDir(f, ang(x * q), ang(y * q), d); const [a, b, c] = d, w = N1(a * 1.7, b * 1.7, c * 1.7); lo[y * (S + 1) + x] = 0.5 * N1(a * 3 + w, b * 3, c * 3 + 9) + 0.3 * N2(a * 8 + w, b * 8 + 4, c * 8) + 0.2 * N3(a * 19, b * 19, c * 19); }
    for (let y = 0; y < C; y++) for (let x = 0; x < C; x++) { const i = x / q | 0, j = y / q | 0, s = x / q - i, t = y / q - j, p = j * (S + 1) + i; haze[cell(f, x, y)] = mix(mix(lo[p], lo[p + 1], s), mix(lo[p + S + 1], lo[p + S + 2], s), t); }
  }
  // stamp into every face whose padded area contains the direction
  const stamp = (F, x, y, z, amt) => { for (let f = 0; f < 6; f++) {
    const N = FACES[f][0]; if (x * N[0] + y * N[1] + z * N[2] < 0.5) continue; const e = faceCoords(f, x, y, z), a = e[0] / G, b = e[1] / G; if (Math.abs(a) >= 1 || Math.abs(b) >= 1) continue;
    const px = (a + 1) * C / 2 - 0.5, py = (b + 1) * C / 2 - 0.5, i = Math.floor(px), j = Math.floor(py), s = px - i, t = py - j; for (let v = 0; v < 2; v++) for (let u = 0; u < 2; u++) { const X = i + u, Y = j + v; if (X >= 0 && Y >= 0 && X < C && Y < C) F[cell(f, X, Y)] += amt * (u ? s : 1 - s) * (v ? t : 1 - t); } } };
  const R = rng(77), dir = () => { const z = R() * 2 - 1, a = R() * TAU, s = Math.sqrt(1 - z * z); return [s * Math.cos(a), z, s * Math.sin(a)]; }, stepA = 0.8 * (Math.PI / 2) * G / C, cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]], norm = a => { const k = 1 / Math.hypot(...a); return a.map(v => v * k); };
  const arc = (len, amt, rad) => { const c = dir(), t = norm(cross(c, dir())), b = cross(c, t), cr = Math.cos(rad), sr = Math.sin(rad), a0 = R() * TAU, m = Math.max(4, len / stepA | 0); for (let i = 0; i < m; i++) { const a = a0 + i * stepA / sr, u = Math.cos(a) * sr, v = Math.sin(a) * sr; stamp(mark, c[0] * cr + t[0] * u + b[0] * v, c[1] * cr + t[1] * u + b[1] * v, c[2] * cr + t[2] * u + b[2] * v, amt * Math.sqrt(Math.sin(Math.PI * (i + 0.5) / m))); } };
  for (let i = 0; i < 1100; i++) arc(0.12 + R() * R() * 0.9, 0.08 + 0.22 * R() ** 3, 0.5 + R() * 1.05);        // rolling swirl
  for (let i = 0; i < 40; i++) arc(0.1 + R() * 0.35, 0.5 + 0.4 * R(), 0.8 + R() * 0.7);                        // deeper hits
  const pits = []; for (let i = 0; i < 26; i++) { const c = dir(); if (Math.abs(c[1]) > 0.12) pits.push([...c, (0.00012 + 0.00032 * R() ** 2) / r]); }
  const smp = ({ px, w, h }, u, v, ch) => { const x = (u % 1 + 1) % 1 * w, y = (v % 1 + 1) % 1 * h, i = x | 0, j = y | 0, s = x - i, t = y - j, i0 = i % w, i1 = (i + 1) % w, a = j % h * w, b = (j + 1) % h * w; return mix(mix(px[(a + i0) * 4 + ch], px[(a + i1) * 4 + ch], s), mix(px[(b + i0) * 4 + ch], px[(b + i1) * 4 + ch], s), t) / 255; };
  const orm = new Uint8Array(n * 4), diff = new Uint8Array(n * 4), sg = scan?.nor ? [field(n), field(n)] : null, lathe = addNoise(field(1024), 512, 2, 128, 1, 1, 9), tile = scan && (scan.sizeM || 0.1);
  let mean = 0; if (scan?.rough) { const p = scan.rough.px; let k = 0; for (let i = 0; i < p.length; i += 404, k++) mean += p[i + 1]; mean /= 255 * k; }
  for (let f = 0; f < 6; f++) for (let y = 0; y < C; y++) for (let x = 0; x < C; x++) {
    const i = cell(f, x, y); faceDir(f, ang(x), ang(y), d); const [dx, dy, dz] = d, lat = Math.asin(dy) * r, s = Math.abs(lat);
    let h = -6e-7 * Math.min(2, mark[i]), rough = 0.040 + 0.030 * smooth(-0.15, 0.55, haze[i]) + 0.09 * Math.min(1, mark[i]), al = 1 - 0.05 * smooth(0, 0.6, haze[i]);
    for (const p of pits) { const c = dx * p[0] + dy * p[1] + dz * p[2]; if (c < 0.998) continue; const e = Math.acos(Math.min(1, c)) / p[3]; if (e < 1.6) { h += e < 1 ? -2.2e-5 * (p[3] * r / 3e-4) * (1 - e * e) : 2e-6 * Math.max(0, 1 - Math.abs(e - 1.3) / 0.3); rough += e < 1 ? 0.10 : 0.03; al -= e < 1 ? 0.12 : 0; } }
    if (scan) {   // triplanar projection of the photoscan, baked into the atlas
      const ax = dx ** 6, ay = dy ** 6, az = dz ** 6, k = 1 / (ax + ay + az), pl = [[ax * k, dz, dy], [ay * k, dx, dz], [az * k, dx, dy]], u = r / tile, g = [0, 0, 0]; let ro = 0, di = 0;
      for (let a = 0; a < 3; a++) {
        const [wt, p, q2] = pl[a]; if (wt < 0.02) continue; const U = p * u + a * 0.37, V = q2 * u;
        if (scan.rough) ro += wt * smp(scan.rough, U, V, 1); if (scan.disp) di += wt * smp(scan.disp, U, V, 0);
        if (scan.nor) { g[a === 0 ? 2 : 0] += wt * (smp(scan.nor, U, V, 0) * 2 - 1); g[a === 1 ? 2 : 1] += wt * (smp(scan.nor, U, V, 1) * 2 - 1); }
      }
      if (scan.rough) rough = clamp(rough + (ro - mean) * 0.16, 0.03, 0.6); if (scan.disp) h += (di - 0.5) * 3e-6;
      if (sg) for (let a = 0; a < 2; a++) { const A = FACES[f][a + 1]; sg[a][i] = 0.16 * (g[0] * A[0] + g[1] * A[1] + g[2] * A[2]); }
    }
    if (s < groove.edge + 6e-5) {   // turned groove: lathe lines, grime on the floor
      const t = 1 - smooth(groove.edge - 2e-5, groove.edge + 5e-5, s), v = lathe[clamp((lat / (2 * groove.edge + 2e-4) + 0.5) * 511, 0, 511) | 0], fl = 1 - smooth(groove.floor - 5e-5, groove.floor + 5e-5, s);
      rough = mix(rough, 0.24 + 0.05 * v + 0.10 * fl, t); h = mix(h, 1.2e-6 * v, t); al = mix(al, 0.80 - 0.42 * fl + 0.10 * haze[i], t);
    }
    height[i] = h; orm[i * 4] = 255; orm[i * 4 + 1] = b8(rough); orm[i * 4 + 2] = 255; orm[i * 4 + 3] = 255; diff[i * 4] = b8(al); diff[i * 4 + 1] = b8(al * 0.994); diff[i * 4 + 2] = b8(al * (0.985 - 0.05 * (1 - al))); diff[i * 4 + 3] = 255;
  }
  const nor = new Uint8Array(n * 4), ds = Math.PI * G / C * r;   // two texels, equal-angle metric
  for (let f = 0; f < 6; f++) for (let y = 0; y < C; y++) for (let x = 0; x < C; x++) {
    const i = cell(f, x, y); let nx = (height[cell(f, Math.max(0, x - 1), y)] - height[cell(f, Math.min(C - 1, x + 1), y)]) / ds, ny = (height[cell(f, x, Math.max(0, y - 1))] - height[cell(f, x, Math.min(C - 1, y + 1))]) / ds;
    if (sg) { nx += sg[0][i]; ny += sg[1][i]; } const k = 0.5 / Math.sqrt(nx * nx + ny * ny + 1); nor[i * 4] = b8(nx * k + 0.5); nor[i * 4 + 1] = b8(ny * k + 0.5); nor[i * 4 + 2] = b8(k + 0.5); nor[i * 4 + 3] = 255;
  }
  const opt = { ...o, wrap: THREE.ClampToEdgeWrapping, repeat: 1 }, rm = data(orm, W, H, 'ball_orm', opt);
  const sample = (x, y, z) => { const f = faceOf(x, y, z), [a, b] = faceCoords(f, x, y, z), i = e => clamp(Math.round((e / G + 1) * C / 2 - 0.5), 0, C - 1); return Math.min(0, height[cell(f, i(a), i(b))]); };
  return { map: data(diff, W, H, 'ball_diff', { ...opt, srgb: true }), normalMap: data(nor, W, H, 'ball_nor', opt), roughnessMap: rm, metalnessMap: rm, sample };
}

// ---------- playfield ink ----------
// Screen print over maple. Art alpha is ink coverage; an opaque canvas is printed everywhere and the thickness follows the colour layering.
function compositeArt(art, wood, o) {
  const W = art.width, H = art.height, c = document.createElement('canvas'); c.width = W; c.height = H; const g = c.getContext('2d'), ppm = W / FIELD.W, k = wood.sizeM * ppm / wood.image.width;
  const tile = a => { g.save(); g.globalAlpha = a; g.fillStyle = g.createPattern(wood.image, 'repeat'); g.scale(k, k); g.fillRect(0, 0, W / k + 1, H / k + 1); g.restore(); };
  tile(1);
  const ink = document.createElement('canvas'); ink.width = W; ink.height = H; const q = ink.getContext('2d'), R = rng(8); q.drawImage(art, 0, 0); q.globalCompositeOperation = 'destination-out'; q.lineCap = 'round';
  for (let i = 0; i < 260; i++) { let x = R() * W, y = R() * H, a = R() * TAU; const L = (0.01 + 0.06 * R()) * ppm, t = (R() - 0.5) * 0.3; q.strokeStyle = `rgba(0,0,0,${0.05 + 0.22 * R() ** 2})`; q.lineWidth = Math.max(0.5, (0.00012 + 0.0002 * R()) * ppm); q.beginPath(); q.moveTo(x, y); for (let s = 0; s < 8; s++) { x += Math.cos(a) * L / 8; y += Math.sin(a) * L / 8; a += t; q.lineTo(x, y); } q.stroke(); }  // hairline wear
  g.drawImage(ink, 0, 0);
  g.globalCompositeOperation = 'soft-light'; tile(0.16);   // grain telegraphs through the ink
  const w = Math.min(1024, W), h = Math.round(w * H / W), a = pixels(ink, w, h), f = field(w * h), rough = new Uint8Array(w * h * 4), fibre = fbm(w, h, 512, 40, 1, 151), low = fbm(w, h, 6, 12, 4, 152);
  for (let i = 0; i < w * h; i++) { const al = a[i * 4 + 3] / 255, lum = (a[i * 4] * 0.3 + a[i * 4 + 1] * 0.59 + a[i * 4 + 2] * 0.11) / 255; f[i] = al * (1.0e-5 + 1.4e-5 * (1 - lum)) + (1 - 0.6 * al) * 4e-6 * fibre[i]; rough[i * 4] = rough[i * 4 + 2] = rough[i * 4 + 3] = 255; rough[i * 4 + 1] = b8(mix(0.52, 0.44, al) + 0.05 * low[i] + 0.03 * fibre[i]); }
  const co = { ...o, repeat: 1, wrap: THREE.ClampToEdgeWrapping };
  return { map: finish(new THREE.CanvasTexture(c), 'field_diff', { ...co, srgb: true }), normalMap: data(normalPixels(boxBlur(f, w, h, 1), w, h, FIELD.W / w, FIELD.L / h, false), w, h, 'field_nor', co), roughnessMap: data(rough, w, h, 'field_orm', co) };
}

// ---------- entry ----------
export async function loadTextures({ maxAnisotropy = 8, onProgress = () => {}, groove, ballRadius } = {}) {
  const o = { aniso: Math.min(16, maxAnisotropy) }, man = await manifest(), sets = {}, slots = Object.keys(P), extra = Object.keys(X), total = slots.length + extra.length + 2, kinds = ['diff', 'nor', 'rough', 'disp', 'ao']; let done = 0;
  const step = async label => { onProgress(++done / total, label); await tick(); };
  for (const s of slots) {
    const m = man[s] || {}, im = Object.fromEntries(await Promise.all(kinds.map(async k => [k, m[k] ? turn(await loadImage(m[k]), m.rotate, k === 'nor') : null]))); let set = {};
    if (kinds.some(k => !im[k])) { const raw = P[s](1024); set = build(s, raw, o); if (raw.streak) set.anisotropyMap = brushDirection(raw.w, raw.sizeM, raw.streak, o); }
    else if (s === 'brushedSteel') set.anisotropyMap = brushDirection(1024, 0.16, transpose(fbm(1024, 1024, 7, 300, 1, 32), 1024), o);
    const size = m.sizeM || 1, tex = (k, srgb = false) => finish(new THREE.Texture(im[k]), `${s}_${k}_scan`, { ...o, srgb, repeat: UV_M / size });
    if (im.diff) { set.map = tex('diff', true); set.sizeM = size; set.scanned = true; set.image = im.diff; } else if (s === 'wood') set.image = toCanvas(set.diffPx, set.w, set.h);
    if (im.nor) set.normalMap = tex('nor'); if (im.rough) set.roughnessMap = tex('rough'); if (im.ao) set.aoMap = tex('ao'); if (im.disp) { set.displacementMap = tex('disp'); set.dispM = m.dispM; }
    set.tint = m.tint; delete set.diffPx; sets[s] = set; await step(s);
  }
  for (const s of extra) { sets[s] = build(s, X[s](s === 'glass' ? 2048 : s === 'stipple' || s === 'varnish' ? 512 : 1024), o); await step(s); }
  sets.field = { wear: fieldWear(o), warp: fieldWarp(o) }; sets.glow = insertGlow(o); await step('playfield wear');
  const b = man.ball || {}, get = async k => { const i = b[k] && await loadImage(b[k]); if (!i) return null; const w = Math.min(1024, i.width), h = Math.round(w * i.height / i.width); return { px: pixels(i, w, h), w, h }; };
  const scan = { rough: await get('rough'), disp: await get('disp'), nor: await get('nor'), sizeM: b.sizeM };
  sets.ball = ballMaps(640, ballRadius, groove, scan.rough || scan.disp || scan.nor ? scan : null, o); await step('ball');
  sets.composite = art => compositeArt(art, sets.wood, o);
  return sets;
}
