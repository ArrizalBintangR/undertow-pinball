// Bake worker: path traces irradiance for rows of texels, or shoots caustic photons.
import { parentPort, workerData } from 'node:worker_threads';
import { Tracer, Rng, KIND, MAT_STRIDE, specularBounce, photonsFromKey, photonsFromBulb } from '../../js/render/photons.js';

const { scene: S, env, w, h, spp, bounces, out } = workerData;
const M = S.M, tr = new Tracer({ nodes: S.nodes, tri: new Float32Array(S.tri), nrm: new Float32Array(S.nrm), mat: new Uint16Array(S.mat) });
const sh = new Tracer({ nodes: S.nodes, tri: new Float32Array(S.tri), nrm: new Float32Array(S.nrm), mat: new Uint16Array(S.mat) });
const { key, bulbs } = S.rig, E = S.matrix, I = S.inverse, { W, L } = S.field;
const A = new Float32Array(out.a), B = new Float32Array(out.b), AO = new Float32Array(out.ao), VA = new Float32Array(out.va), VB = new Float32Array(out.vb), BAD = new Float32Array(out.bad), KD = new Float32Array(out.kd);
const envD = new Float32Array(env.data), aliasP = new Float32Array(env.prob), aliasI = new Uint32Array(env.alias), ew = env.w, eh = env.h, envPdf = new Float32Array(env.pdf);
let rng;
const EPS = 3e-5, up = [E[4], E[5], E[6]];
const p = { ox: 0, oy: 0, oz: 0, dx: 0, dy: 0, dz: 0, r: 1, g: 1, b: 1 };
const acc = new Float64Array(6);    // static rgb, bulbs rgb

const envIndex = (x, y, z) => {
  const u = Math.atan2(z, x) / 6.283185307 + 0.5, v = Math.acos(Math.min(1, Math.max(-1, y))) / Math.PI;
  return Math.min(eh - 1, (v * eh) | 0) * ew + Math.min(ew - 1, (u * ew) | 0);
};
function cosDir(nx, ny, nz, u, v) {
  const r = Math.sqrt(u), a = 6.283185307 * v, x = r * Math.cos(a), y = r * Math.sin(a), z = Math.sqrt(1 - u);
  const sg = nz >= 0 ? 1 : -1, k = -1 / (sg + nz), q = nx * ny * k;
  p.dx = (1 + sg * nx * nx * k) * x + q * y + nx * z; p.dy = sg * q * x + (sg + ny * ny * k) * y + ny * z; p.dz = -sg * nx * x - ny * y + nz * z;
}
const bw = new Float64Array(bulbs.length);
// Next event estimation at (x, n): adds T * E for environment, key (optional) and one GI bulb.
function direct(x, y, z, nx, ny, nz, r, g, b, withKey) {
  { // environment, combined with the cosine lobe by the balance heuristic
    let i = (rng.next() * aliasP.length) | 0; if (rng.next() > aliasP[i]) i = aliasI[i];
    const px = i % ew, py = (i / ew) | 0, th = (py + rng.next()) / eh * Math.PI, ph = ((px + rng.next()) / ew - 0.5) * 6.283185307, s = Math.sin(th);
    const dx = s * Math.cos(ph), dy = Math.cos(th), dz = s * Math.sin(ph), c = dx * nx + dy * ny + dz * nz;
    if (c > 1e-4 && !sh.cast(x, y, z, dx, dy, dz, 1e-6, 1e9, true)) {
      const k = c / (envPdf[i] + c / Math.PI) , o = i * 3;
      acc[0] += r * envD[o] * k; acc[1] += g * envD[o + 1] * k; acc[2] += b * envD[o + 2] * k;
    }
  }
  if (withKey) {
    const kd = keyE(x, y, z, nx, ny, nz);
    if (kd > 0) { acc[0] += r * key.radiance[0] * kd; acc[1] += g * key.radiance[1] * kd; acc[2] += b * key.radiance[2] * kd; }
  }
  let sum = 0;
  for (let i = 0; i < bulbs.length; i++) {
    const q = bulbs[i].p, dx = q[0] - x, dy = q[1] - y, dz = q[2] - z, d2 = dx * dx + dy * dy + dz * dz, c = (dx * nx + dy * ny + dz * nz) / Math.sqrt(d2);
    bw[i] = c > -0.2 ? (Math.max(c, 0) + 0.02) / d2 : 0; sum += bw[i];
  }
  if (sum > 0) {
    let k = rng.next() * sum, i = 0; while (i < bulbs.length - 1 && (k -= bw[i]) > 0) i++;
    if (bw[i] > 0) {
      const l = bulbs[i], u = 1 - 2 * rng.next(), a = 6.283185307 * rng.next(), s = Math.sqrt(1 - u * u) * l.radius;   // point on the envelope
      let dx = l.p[0] + s * Math.cos(a) - x, dy = l.p[1] + u * l.radius - y, dz = l.p[2] + s * Math.sin(a) - z;
      const d = Math.hypot(dx, dy, dz); dx /= d; dy /= d; dz /= d;
      const c = dx * nx + dy * ny + dz * nz;
      if (c > 0 && !sh.cast(x, y, z, dx, dy, dz, 1e-6, d - l.radius * 1.5, true)) {
        const f = c / Math.max(d * d, l.radius * l.radius) * sum / bw[i];
        acc[3] += r * l.intensity[0] * f; acc[4] += g * l.intensity[1] * f; acc[5] += b * l.intensity[2] * f;
      }
    }
  }
}
function keyE(x, y, z, nx, ny, nz) {
  const r = key.radius * Math.sqrt(rng.next()), a = 6.283185307 * rng.next(), ca = r * Math.cos(a), sa = r * Math.sin(a);
  let dx = key.p[0] + key.u[0] * ca + key.v[0] * sa - x, dy = key.p[1] + key.u[1] * ca + key.v[1] * sa - y, dz = key.p[2] + key.u[2] * ca + key.v[2] * sa - z;
  const d = Math.hypot(dx, dy, dz); dx /= d; dy /= d; dz /= d;
  const c = dx * nx + dy * ny + dz * nz, cl = -(dx * key.n[0] + dy * key.n[1] + dz * key.n[2]);
  if (c <= 0 || cl <= 0 || sh.cast(x, y, z, dx, dy, dz, 1e-6, d - 1e-3, true)) return 0;
  return c * cl * Math.PI * key.radius * key.radius / (d * d);
}
const alb = S.albedo, albAt = (x, y, z) => {
  const lx = I[0] * x + I[4] * y + I[8] * z + I[12], lz = I[2] * x + I[6] * y + I[10] * z + I[14];
  const c = Math.min(alb.w - 1, Math.max(0, ((lx / W + 0.5) * alb.w) | 0)), r = Math.min(alb.h - 1, Math.max(0, ((0.5 - lz / L) * alb.h) | 0));
  return (r * alb.w + c) * 3;
};

function texel(tx, ty) {
  const i = ty * w + tx, cp = rng.next(), cq = rng.next();
  let sa = 0, sa2 = 0, sb = 0, sb2 = 0, ao = 0, back = 0, near = 0, kd = 0;
  const sum = [0, 0, 0, 0, 0, 0];
  for (let s = 0; s < spp; s++) {
    acc.fill(0);
    const lx = ((tx + rng.next()) / w - 0.5) * W, lz = L / 2 - (ty + rng.next()) / h * L;
    const x = E[0] * lx + E[8] * lz + E[12] + up[0] * 1e-4, y = E[1] * lx + E[9] * lz + E[13] + up[1] * 1e-4, z = E[2] * lx + E[10] * lz + E[14] + up[2] * 1e-4;
    direct(x, y, z, up[0], up[1], up[2], 1, 1, 1, false);
    if (s < 16) kd += keyE(x, y, z, up[0], up[1], up[2]);
    cosDir(up[0], up[1], up[2], (cp + s * 0.7548776662466927) % 1, (cq + s * 0.5698402909980532) % 1);
    p.ox = x; p.oy = y; p.oz = z; p.r = p.g = p.b = Math.PI;
    let pdf = Math.max(0, p.dx * up[0] + p.dy * up[1] + p.dz * up[2]) / Math.PI, spec = false, diffuse = 0;
    for (let k = 0; k < bounces + 10; k++) {
      if (!tr.cast(p.ox, p.oy, p.oz, p.dx, p.dy, p.dz, 1e-6, 1e9, false)) {
        const e = envIndex(p.dx, p.dy, p.dz), wgt = spec ? 1 : pdf / (pdf + envPdf[e]), o = e * 3;
        const lim = spec ? Math.min(1, 40 / (envD[o] + envD[o + 1] + envD[o + 2] + 1e-9)) : 1;
        acc[0] += p.r * envD[o] * wgt * lim; acc[1] += p.g * envD[o + 1] * wgt * lim; acc[2] += p.b * envD[o + 2] * wgt * lim;
        if (k === 0) ao += 1;
        break;
      }
      const m = tr.mat[tr.id] * MAT_STRIDE, kind = M[m];
      if (k === 0) {
        if (tr.t < 0.003 && kind !== KIND.GLASS) near++;       // under an insert lens or a base plate
        if (kind === KIND.GLASS) ao += 1; else { const q = Math.min(1, tr.t / 0.12); ao += q * q * (3 - 2 * q); }
      }
      if (kind === KIND.METAL || kind === KIND.GLASS) {
        if (!specularBounce(tr, M, m, p, rng)) break;
        spec = true;
        const q = Math.max(p.r, p.g, p.b); if (q < 0.2) { if (rng.next() * 0.2 > q) break; const f = 0.2 / q; p.r *= f; p.g *= f; p.b *= f; }
        continue;
      }
      tr.shade();
      let nx = tr.nx, ny = tr.ny, nz = tr.nz, gx = tr.gx, gy = tr.gy, gz = tr.gz;
      if (p.dx * gx + p.dy * gy + p.dz * gz > 0) {
        if (k === 0 && tr.t < 0.04 && kind !== KIND.TRANSLUCENT) back++;
        nx = -nx; ny = -ny; nz = -nz; gx = -gx; gy = -gy; gz = -gz;
      }
      if (++diffuse > bounces) break;
      const hx = p.ox + p.dx * tr.t, hy = p.oy + p.dy * tr.t, hz = p.oz + p.dz * tr.t;
      if (kind === KIND.TRANSLUCENT && rng.next() < 0.4) { nx = -nx; ny = -ny; nz = -nz; gx = -gx; gy = -gy; gz = -gz; }   // diffuse transmission
      let c = M, o = m + 3; if (kind === KIND.RECEIVER && alb) { c = alb.data; o = albAt(hx, hy, hz); }
      p.r *= c[o]; p.g *= c[o + 1]; p.b *= c[o + 2];
      p.ox = hx + gx * EPS; p.oy = hy + gy * EPS; p.oz = hz + gz * EPS;
      direct(p.ox, p.oy, p.oz, nx, ny, nz, p.r / Math.PI, p.g / Math.PI, p.b / Math.PI, true);
      const q = Math.min(1, Math.max(p.r, p.g, p.b) * 0.6); if (rng.next() > q) break;
      p.r /= q; p.g /= q; p.b /= q;
      cosDir(nx, ny, nz, rng.next(), rng.next()); spec = false;
      pdf = Math.max(0, p.dx * nx + p.dy * ny + p.dz * nz) / Math.PI;
      if (p.dx * gx + p.dy * gy + p.dz * gz <= 0) break;
    }
    const la = 0.2126 * acc[0] + 0.7152 * acc[1] + 0.0722 * acc[2], lb = 0.2126 * acc[3] + 0.7152 * acc[4] + 0.0722 * acc[5];
    const ca = la > 60 ? 60 / la : 1, cb = lb > 60 ? 60 / lb : 1;     // firefly clamp per sample
    for (let c = 0; c < 3; c++) { sum[c] += acc[c] * ca; sum[c + 3] += acc[c + 3] * cb; }
    sa += la * ca; sa2 += (la * ca) ** 2; sb += lb * cb; sb2 += (lb * cb) ** 2;
  }
  for (let c = 0; c < 3; c++) { A[i * 3 + c] = sum[c] / spp; B[i * 3 + c] = sum[c + 3] / spp; }
  VA[i] = Math.max(0, sa2 / spp - (sa / spp) ** 2) / spp; VB[i] = Math.max(0, sb2 / spp - (sb / spp) ** 2) / spp;
  AO[i] = ao / spp; BAD[i] = near > spp * 0.85 ? 1 : back / spp; KD[i] = kd / Math.min(16, spp);
}

parentPort.on('message', job => {
  if (job.type === 'rows') {
    for (let y = job.y0; y < job.y1; y++) { rng = new Rng(y * 7919 + 13); for (let x = 0; x < w; x++) texel(x, y); }
    parentPort.postMessage({ type: 'done' });
  } else if (job.type === 'photons') {
    rng = new Rng(job.seed + 100003);
    const PH = [new Float32Array(out.pk), new Float32Array(out.pb)], tex = W * L / (w * h), local = [new Float32Array(w * h * 3), new Float32Array(w * h * 3)];
    let grid, hits = 0;
    const splat = (x, y, z, r, g, b) => {
      const lx = I[0] * x + I[4] * y + I[8] * z + I[12], lz = I[2] * x + I[6] * y + I[10] * z + I[14];
      const fx = (lx / W + 0.5) * w - 0.5, fy = (0.5 - lz / L) * h - 0.5, x0 = Math.floor(fx), y0 = Math.floor(fy), ax = fx - x0, ay = fy - y0;
      hits++;
      for (let j = 0; j < 2; j++) for (let i = 0; i < 2; i++) {
        const X = x0 + i, Y = y0 + j; if (X < 0 || Y < 0 || X >= w || Y >= h) continue;
        const k = (i ? ax : 1 - ax) * (j ? ay : 1 - ay) / tex, o = (Y * w + X) * 3;
        grid[o] += r * k; grid[o + 1] += g * k; grid[o + 2] += b * k;
      }
    };
    grid = local[0]; photonsFromKey(tr, M, key, job.key, job.keyTotal, rng, splat); const kh = hits;
    grid = local[1]; for (const b of bulbs) photonsFromBulb(tr, M, b, job.bulb, job.bulbTotal, rng, splat);
    parentPort.postMessage({ type: 'photons', local, kh, bh: hits - kh });
  }
});
