// Offline light baker. node tools/bake/bake.mjs --quality final|medium|draft [--out assets/bake] [--preview dir] [--jobs 4]
// Path traced irradiance on the playfield (cosine sampling + next event estimation, MIS on the HDRI) and photon mapped caustics.
import { buildScene } from './scene.mjs';
import { ROOT } from './hooks.mjs';
import { readHDR } from './hdr.mjs';
import { writePNG } from './png.mjs';
import { Worker } from 'node:worker_threads';
import { mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import { KEY_LIGHT, ENV_LIGHT, LUX_PER_UNIT, BULB_RADIUS, bulbIntensity } from '../../js/render/keylight.js';
import { GI_BULBS } from '../../js/config.js';

const arg = (k, d) => { const i = process.argv.indexOf('--' + k); return i < 0 ? d : process.argv[i + 1]; };
const Q = { draft: { w: 256, spp: 16, photons: 6e6 }, medium: { w: 512, spp: 32, photons: 4e7 }, final: { w: 512, spp: 128, photons: 1.6e8 } }[arg('quality', 'final')];
if (!Q) throw new Error('--quality must be draft, medium or final');
const w = +arg('width', Q.w), spp = +arg('spp', Q.spp), bounces = 6, jobs = +arg('jobs', os.availableParallelism());
const outDir = path.resolve(ROOT, arg('out', 'assets/bake')), preview = arg('preview', null);
const t0 = performance.now(), stamp = () => ((performance.now() - t0) / 1000).toFixed(1) + 's';

const scene = await buildScene();
const h = Math.round(w * scene.field.L / scene.field.W), N = w * h;
console.log(stamp(), `${w}x${h}, ${spp} spp, ${Q.photons} photons, ${jobs} workers`);

// ---- Environment: scaled radiance, pdf over solid angle and an alias table --------------------------------------------------
const hdr = readHDR(path.join(ROOT, 'assets/hdr', ENV_LIGHT.hdr)), en = hdr.w * hdr.h, F = (n, T = Float32Array) => new T(new SharedArrayBuffer(n * T.BYTES_PER_ELEMENT));
const envData = F(en * 3), pdf = F(en), prob = F(en), alias = F(en, Uint32Array);
{
  const yaw = Math.round(ENV_LIGHT.rotationY / (2 * Math.PI) * hdr.w); let total = 0; const wgt = new Float64Array(en);
  for (let y = 0; y < hdr.h; y++) for (let x = 0; x < hdr.w; x++) {
    const i = y * hdr.w + x, s = (y * hdr.w + ((x + yaw) % hdr.w + hdr.w) % hdr.w) * 3;
    for (let c = 0; c < 3; c++) envData[i * 3 + c] = hdr.data[s + c] * ENV_LIGHT.intensity;
    const l = 0.2126 * envData[i * 3] + 0.7152 * envData[i * 3 + 1] + 0.0722 * envData[i * 3 + 2] + 1e-4;
    wgt[i] = l * Math.sin((y + 0.5) / hdr.h * Math.PI); total += wgt[i]; pdf[i] = l;
  }
  const omega = 2 * Math.PI * Math.PI / en;                      // solid angle of a texel = omega * sin
  for (let i = 0; i < en; i++) pdf[i] = pdf[i] / (total * omega);
  const small = [], large = [], q = wgt.map(v => v / total * en);
  for (let i = 0; i < en; i++) (q[i] < 1 ? small : large).push(i);
  while (small.length && large.length) { const s = small.pop(), l = large.at(-1); prob[s] = q[s]; alias[s] = l; q[l] -= 1 - q[s]; if (q[l] < 1) { large.pop(); small.push(l); } }
  for (const i of [...small, ...large]) { prob[i] = 1; alias[i] = i; }
}

// ---- Workers ----------------------------------------------------------------------------------------------------------------
const buf = { a: F(N * 3), b: F(N * 3), ao: F(N), va: F(N), vb: F(N), bad: F(N), kd: F(N) }, out = Object.fromEntries(Object.entries(buf).map(([k, v]) => [k, v.buffer]));
out.pk = out.pb = new SharedArrayBuffer(4);
const env = { data: envData.buffer, pdf: pdf.buffer, prob: prob.buffer, alias: alias.buffer, w: hdr.w, h: hdr.h };
const workers = Array.from({ length: jobs }, () => new Worker(new URL('./worker.mjs', import.meta.url), { workerData: { scene, env, w, h, spp, bounces, out } }));
const run = (tasks, onDone) => new Promise((ok, bad) => {
  let next = 0, left = tasks.length;
  for (const k of workers) {
    k.removeAllListeners('message'); k.removeAllListeners('error'); k.on('error', bad);
    k.on('message', m => { onDone?.(m); if (--left === 0) ok(); else if (next < tasks.length) k.postMessage(tasks[next++]); });
    if (next < tasks.length) k.postMessage(tasks[next++]);
  }
});
const kC = new Float32Array(N * 3), bC = new Float32Array(N * 3); let kh = 0, bh = 0;
{
  const parts = jobs * 4, key = Math.round(Q.photons * 0.7 / parts), bulb = Math.round(Q.photons * 0.3 / parts / 8);
  await run(Array.from({ length: parts }, (_, i) => ({ type: 'photons', seed: i, key, keyTotal: key * parts, bulb, bulbTotal: bulb * parts })), m => {
    kh += m.kh; bh += m.bh; for (let i = 0; i < N * 3; i++) { kC[i] += m.local[0][i]; bC[i] += m.local[1][i]; }
  });
  console.log(stamp(), `caustics: ${kh} key and ${bh} bulb photons stored`);
}
{
  const step = 8, tasks = []; for (let y = 0; y < h; y += step) tasks.push({ type: 'rows', y0: y, y1: Math.min(h, y + step) });
  let done = 0; await run(tasks, () => { if (++done % Math.ceil(tasks.length / 10) === 0) console.log(stamp(), `irradiance ${Math.round(done / tasks.length * 100)}%`); });
}
for (const k of workers) k.terminate();

// ---- Denoise: a-trous joint bilateral, guided by variance and AO; covered texels are excluded and refilled -------------------
const valid = new Uint8Array(N); let covered = 0;
for (let i = 0; i < N; i++) { valid[i] = buf.bad[i] < 0.35 && buf.ao[i] > 0.002 ? 1 : 0; covered += 1 - valid[i]; }
const lum = (a, i) => 0.2126 * a[i * 3] + 0.7152 * a[i * 3 + 1] + 0.0722 * a[i * 3 + 2];
function denoise(src, variance, levels, sigma) {
  let c = Float32Array.from(src), v = Float32Array.from(variance);
  const K = [1 / 16, 1 / 4, 3 / 8, 1 / 4, 1 / 16];
  for (let l = 0; l < levels; l++) {
    const s = 1 << l, nc = new Float32Array(N * 3), nv = new Float32Array(N);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const i = y * w + x; if (!valid[i]) continue;
      let vb = 0, vn = 0; for (let j = -1; j <= 1; j++) for (let k = -1; k <= 1; k++) { const X = x + k, Y = y + j; if (X >= 0 && Y >= 0 && X < w && Y < h && valid[Y * w + X]) { vb += v[Y * w + X]; vn++; } }
      const li = lum(c, i), den = sigma * Math.sqrt(vb / vn) + 1e-4; let sw = 0, sv = 0, r = 0, g = 0, b = 0;
      for (let j = 0; j < 5; j++) for (let k = 0; k < 5; k++) {
        const X = x + (k - 2) * s, Y = y + (j - 2) * s; if (X < 0 || Y < 0 || X >= w || Y >= h) continue;
        const q = Y * w + X; if (!valid[q]) continue;
        const wt = K[j] * K[k] * Math.exp(-Math.abs(lum(c, q) - li) / den - Math.abs(buf.ao[q] - buf.ao[i]) / 0.08);
        sw += wt; sv += wt * wt * v[q]; r += wt * c[q * 3]; g += wt * c[q * 3 + 1]; b += wt * c[q * 3 + 2];
      }
      nc[i * 3] = r / sw; nc[i * 3 + 1] = g / sw; nc[i * 3 + 2] = b / sw; nv[i] = sv / (sw * sw);
    }
    c = nc; v = nv;
  }
  return c;
}
// Photon grids: one small tent blur, widening where few photons landed.
function smoothPhotons(g) {
  const blur = (a, s) => { const t = new Float32Array(N * 3), o = new Float32Array(N * 3), K = [1, 4, 6, 4, 1];
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) for (let c = 0; c < 3; c++) { let q = 0; for (let k = 0; k < 5; k++) q += K[k] * a[(y * w + Math.min(w - 1, Math.max(0, x + (k - 2) * s))) * 3 + c]; t[(y * w + x) * 3 + c] = q / 16; }
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) for (let c = 0; c < 3; c++) { let q = 0; for (let k = 0; k < 5; k++) q += K[k] * t[(Math.min(h - 1, Math.max(0, y + (k - 2) * s)) * w + x) * 3 + c]; o[(y * w + x) * 3 + c] = q / 16; }
    return o; };
  const fine = blur(g, 1), wide = blur(blur(fine, 2), 4), o = new Float32Array(N * 3);
  for (let i = 0; i < N; i++) { const q = Math.min(1, Math.max(0, (lum(wide, i) - 0.03) / 0.25)), k = q * q * (3 - 2 * q); for (let c = 0; c < 3; c++) o[i * 3 + c] = fine[i * 3 + c] * k + wide[i * 3 + c] * (1 - k); }
  return o;
}
function dilate(a, ch) {
  const ok = Uint8Array.from(valid); let todo = []; for (let i = 0; i < N; i++) if (!ok[i]) todo.push(i);
  while (todo.length) {
    const rest = [], fill = [];
    for (const i of todo) {
      const x = i % w, y = (i / w) | 0, s = [0, 0, 0]; let n = 0;
      for (let j = -1; j <= 1; j++) for (let k = -1; k <= 1; k++) { const X = x + k, Y = y + j; if (X < 0 || Y < 0 || X >= w || Y >= h || !ok[Y * w + X]) continue; n++; for (let c = 0; c < ch; c++) s[c] += a[(Y * w + X) * ch + c]; }
      if (n) { for (let c = 0; c < ch; c++) a[i * ch + c] = s[c] / n; fill.push(i); } else rest.push(i);
    }
    if (!fill.length) break; for (const i of fill) ok[i] = 1; todo = rest;
  }
  for (let it = 0; it < 40; it++) for (let i = 0; i < N; i++) if (!valid[i]) {      // relax the fill so filtering never drags streaks in
    const x = i % w, y = (i / w) | 0, l = x ? i - 1 : i, r = x < w - 1 ? i + 1 : i, u = y ? i - w : i, d = y < h - 1 ? i + w : i;
    for (let c = 0; c < ch; c++) a[i * ch + c] = 0.25 * (a[l * ch + c] + a[r * ch + c] + a[u * ch + c] + a[d * ch + c]);
  }
  return a;
}
const stat = denoise(buf.a, buf.va, 4, 2.5), bulb = denoise(buf.b, buf.vb, 4, 2), ck = smoothPhotons(kC), cb = smoothPhotons(bC);
const ao3 = new Float32Array(N * 3); for (let i = 0; i < N; i++) ao3[i * 3] = ao3[i * 3 + 1] = ao3[i * 3 + 2] = buf.ao[i];
const aoVar = new Float32Array(N).fill(0.12 / spp), aoD = denoise(ao3, aoVar, 3, 2.5);
const bulbs = new Float32Array(N * 3), total = new Float32Array(N * 3);
for (let i = 0; i < N * 3; i++) { bulbs[i] = bulb[i] + cb[i]; total[i] = stat[i] + ck[i] + bulbs[i]; }
dilate(total, 3); dilate(bulbs, 3); dilate(aoD, 3);
console.log(stamp(), `denoised, ${(covered / N * 100).toFixed(1)}% covered texels refilled`);

// ---- Encode. The multiplier plane is a smooth upper envelope, so bilinear filtering of rgb * m stays clean -------------------
mkdirSync(outDir, { recursive: true });
const flipRow = (y) => h - 1 - y;    // image top = top of the playfield (v = 1), as TextureLoader's flipY expects
function rgbm(name, a) {
  const peak = Array.from({ length: N }, (_, i) => Math.max(a[i * 3], a[i * 3 + 1], a[i * 3 + 2])), sorted = Float32Array.from(peak).sort();
  const range = Math.ceil(Math.min(48, Math.max(1, sorted[Math.floor(N * 0.9998)])) * 4) / 4;
  const box = (s, op) => { const o = new Float32Array(N), t = new Float32Array(N), R = 3;
    for (const [src, dst, dx, dy] of [[s, t, 1, 0], [t, o, 0, 1]]) for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { let q = 0; for (let k = -R; k <= R; k++) { const X = Math.min(w - 1, Math.max(0, x + k * dx)), Y = Math.min(h - 1, Math.max(0, y + k * dy)); q = op ? Math.max(q, src[Y * w + X]) : q + src[Y * w + X] / (2 * R + 1); } dst[y * w + x] = q; }
    return o; };
  const m = box(box(Float32Array.from(peak), true), false), rgb = new Uint8Array(N * 3), mm = new Uint8Array(N); let err = 0;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x, o = flipRow(y) * w + x, q = Math.min(255, Math.max(1, Math.ceil(m[i] / range * 255 - 1e-4))); mm[o] = q;
    for (let c = 0; c < 3; c++) { const v = a[i * 3 + c] / range / (q / 255) * 255; rgb[o * 3 + c] = Math.min(255, Math.round(v)); if (v > 256) err++; }
  }
  const s1 = writePNG(path.join(outDir, `${name}.png`), w, h, 3, rgb), s2 = writePNG(path.join(outDir, `${name}_m.png`), w, h, 1, mm);
  console.log(`${name}: range ${range}, ${(s1 / 1024) | 0} + ${(s2 / 1024) | 0} KiB, ${err} channels clipped`);
  return { range, rgb: `${name}.png`, m: `${name}_m.png` };
}
const caustics = dilate(Float32Array.from(ck, (v, i) => v + cb[i]), 3);
const gi = rgbm('playfield_gi', total), bu = rgbm('playfield_bulbs', bulbs), ca = rgbm('playfield_caustics', caustics);
{ const p = new Uint8Array(N); for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) p[flipRow(y) * w + x] = Math.round(Math.min(1, aoD[(y * w + x) * 3]) * 255); writePNG(path.join(outDir, 'playfield_ao.png'), w, h, 1, p); }
const mean = a => { const s = [0, 0, 0]; let n = 0; for (let i = 0; i < N; i++) if (valid[i]) { n++; for (let c = 0; c < 3; c++) s[c] += a[i * 3 + c]; } return s.map(v => +(v / n).toFixed(3)); };
const kdMean = (() => { let s = 0, n = 0; for (let i = 0; i < N; i++) if (valid[i]) { n++; s += buf.kd[i]; } return scene.rig.key.radiance.map(c => +(c * s / n).toFixed(3)); })();
const meta = {
  w, h, ...gi, bulbs: bu, caustics: ca, ao: 'playfield_ao.png',
  units: 'irradiance E (not divided by PI), linear Rec.709, in three.js lightMap convention: outgoing diffuse = albedo / PI * E. Decode E = rgb * m * range with no colour space conversion.',
  assumes: { KEY_LIGHT, ENV_LIGHT, LUX_PER_UNIT, BULB_RADIUS, bulbIntensity: { lumens: GI_BULBS[0].lumens, value: +bulbIntensity(GI_BULBS[0].lumens).toFixed(6) } },
  layers: {
    playfield_gi: 'environment diffuse with occlusion + all bounces + GI bulbs at lamp 1 + caustics (key and bulbs via acrylic and metal). Excludes the direct key light and dynamic meshes.',
    playfield_bulbs: 'GI bulb share of playfield_gi. For lamp level g: E = gi - (1 - g) * bulbs.',
    playfield_caustics: 'the caustic share of playfield_gi (key + bulbs). Photo mode seeds its photon map with it; the play renderer does not need it.',
    ao: 'cosine weighted hemisphere visibility, smoothstep to 0.12 m; already contained in playfield_gi, meant for the real-time specular environment.',
  },
  meanIrradiance: { gi: mean(total), bulbs: mean(bulbs), caustics: mean(Float32Array.from(ck, (v, i) => v + cb[i])), keyDirectExcluded: kdMean },
  bake: { geometry: scene.real ? 'js/scene/table.js' : 'stand-in', triangles: scene.count, spp, bounces, photons: Q.photons, seconds: Math.round((performance.now() - t0) / 1000), configHash: createHash('sha1').update(readFileSync(path.join(ROOT, 'js/config.js'))).digest('hex').slice(0, 10) },
};
writeFileSync(path.join(outDir, 'bake.json'), JSON.stringify(meta, null, 2) + '\n');
console.log(stamp(), 'mean irradiance', JSON.stringify(meta.meanIrradiance));

if (preview) {
  mkdirSync(preview, { recursive: true });
  const tm = v => { v *= 0.1; v = v * (2.51 * v + 0.03) / (v * (2.43 * v + 0.59) + 0.14); v = Math.min(1, Math.max(0, v)); return Math.round(255 * (v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055)); };
  const sheet = [total, bulbs, Float32Array.from(ck, (v, i) => v + cb[i]), Float32Array.from(total, (v, i) => v + buf.kd[(i / 3) | 0] * scene.rig.key.radiance[i % 3])];
  const px = new Uint8Array(N * 3 * sheet.length), W4 = w * sheet.length;
  sheet.forEach((s, k) => { for (let y = 0; y < h; y++) for (let x = 0; x < w * 3; x++) px[flipRow(y) * W4 * 3 + k * w * 3 + x] = tm(s[y * w * 3 + x]); });
  writePNG(path.join(preview, 'bake_preview.png'), W4, h, 3, px);
}
