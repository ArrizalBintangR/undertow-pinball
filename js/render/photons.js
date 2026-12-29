// CPU ray tracing core shared by the offline baker (tools/bake) and photo mode: a flat, allocation free traversal of a
// three-mesh-bvh hierarchy, plus photon tracing for caustics (light -> chrome / steel / acrylic -> playfield).
// No DOM and no three.js import, so it runs in Node workers as well as in the page.

export const KIND = { DIFFUSE: 0, METAL: 1, GLASS: 2, RECEIVER: 3, TRANSLUCENT: 4 };
export const MAT_STRIDE = 12;   // kind, roughness, ior, r, g, b, attR, attG, attB, attDist, emissive flag, transmission

export class Rng {
  constructor(seed = 1) { this.s = (seed * 0x9E3779B1 + 0x6D2B79F5) >>> 0; }
  next() {
    this.s = (this.s + 0x6D2B79F5) | 0;
    let t = Math.imul(this.s ^ (this.s >>> 15), 1 | this.s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }
}

// Triangles copied into BVH leaf order: `order[i]` = original triangle, `corner(tri, k)` = vertex index.
export function flattenTriangles({ order, count, corner, position, normal, triMat }) {
  const tri = new Float32Array(count * 9), nrm = new Float32Array(count * 9), mat = new Uint16Array(count);
  for (let i = 0; i < count; i++) {
    const t = order ? order[i] : i;
    for (let k = 0; k < 3; k++) {
      const v = corner(t, k);
      for (let c = 0; c < 3; c++) { tri[i * 9 + k * 3 + c] = position[v * 3 + c]; nrm[i * 9 + k * 3 + c] = normal[v * 3 + c]; }
    }
    mat[i] = triMat(t);
  }
  return { tri, nrm, mat };
}

export class Tracer {
  // nodes: one serialized MeshBVH root (ArrayBuffer or SharedArrayBuffer)
  constructor({ nodes, tri, nrm, mat }) {
    this.f = new Float32Array(nodes); this.u32 = new Uint32Array(nodes); this.u16 = new Uint16Array(nodes);
    this.tri = tri; this.nrm = nrm; this.mat = mat;
    this.stack = new Int32Array(128);
    this.t = 0; this.id = -1; this.u = 0; this.v = 0;
    this.gx = this.gy = this.gz = 0;             // geometric normal of the last hit (winding side)
    this.nx = this.ny = this.nz = 0;             // interpolated normal
  }

  // Nearest hit when any = false, first found when true. Fills t, id, u, v.
  cast(ox, oy, oz, dx, dy, dz, tMin, tMax, any) {
    const { f, u32, u16, tri, stack } = this;
    const ix = 1 / dx, iy = 1 / dy, iz = 1 / dz;
    let sp = 0, best = tMax, id = -1, bu = 0, bv = 0, n = 0;
    for (;;) {
      if (u16[n * 2 + 15] === 0xffff) {
        let i = u32[n + 6]; const end = i + u16[n * 2 + 14];
        for (; i < end; i++) {
          const o = i * 9, ax = tri[o], ay = tri[o + 1], az = tri[o + 2];
          const e1x = tri[o + 3] - ax, e1y = tri[o + 4] - ay, e1z = tri[o + 5] - az;
          const e2x = tri[o + 6] - ax, e2y = tri[o + 7] - ay, e2z = tri[o + 8] - az;
          const px = dy * e2z - dz * e2y, py = dz * e2x - dx * e2z, pz = dx * e2y - dy * e2x;
          const det = e1x * px + e1y * py + e1z * pz;
          if (det > -1e-14 && det < 1e-14) continue;
          const inv = 1 / det, sx = ox - ax, sy = oy - ay, sz = oz - az;
          const u = (sx * px + sy * py + sz * pz) * inv;
          if (u < 0 || u > 1) continue;
          const qx = sy * e1z - sz * e1y, qy = sz * e1x - sx * e1z, qz = sx * e1y - sy * e1x;
          const v = (dx * qx + dy * qy + dz * qz) * inv;
          if (v < 0 || u + v > 1) continue;
          const t = (e2x * qx + e2y * qy + e2z * qz) * inv;
          if (t > tMin && t < best) { best = t; id = i; bu = u; bv = v; if (any) { this.t = t; this.id = i; return true; } }
        }
      } else {
        let a = n + 8, b = n + u32[n + 6] * 8;
        let x0 = (f[a] - ox) * ix, x1 = (f[a + 3] - ox) * ix, y0 = (f[a + 1] - oy) * iy, y1 = (f[a + 4] - oy) * iy, z0 = (f[a + 2] - oz) * iz, z1 = (f[a + 5] - oz) * iz;
        let na = Math.max(Math.min(x0, x1), Math.min(y0, y1), Math.min(z0, z1)), fa = Math.min(Math.max(x0, x1), Math.max(y0, y1), Math.max(z0, z1));
        x0 = (f[b] - ox) * ix; x1 = (f[b + 3] - ox) * ix; y0 = (f[b + 1] - oy) * iy; y1 = (f[b + 4] - oy) * iy; z0 = (f[b + 2] - oz) * iz; z1 = (f[b + 5] - oz) * iz;
        let nb = Math.max(Math.min(x0, x1), Math.min(y0, y1), Math.min(z0, z1)), fb = Math.min(Math.max(x0, x1), Math.max(y0, y1), Math.max(z0, z1));
        const ha = fa >= na && fa > 0 && na < best, hb = fb >= nb && fb > 0 && nb < best;
        if (ha && hb) {
          if (nb < na) { stack[sp++] = a; n = b; } else { stack[sp++] = b; n = a; }
          continue;
        }
        if (ha) { n = a; continue; }
        if (hb) { n = b; continue; }
      }
      if (sp === 0) break;
      n = stack[--sp];
    }
    this.t = best; this.id = id; this.u = bu; this.v = bv;
    return id >= 0;
  }

  // Geometric and shading normals for the last hit, both oriented as authored.
  shade() {
    const o = this.id * 9, T = this.tri, N = this.nrm, u = this.u, v = this.v, w = 1 - u - v;
    const e1x = T[o + 3] - T[o], e1y = T[o + 4] - T[o + 1], e1z = T[o + 5] - T[o + 2];
    const e2x = T[o + 6] - T[o], e2y = T[o + 7] - T[o + 1], e2z = T[o + 8] - T[o + 2];
    let x = e1y * e2z - e1z * e2y, y = e1z * e2x - e1x * e2z, z = e1x * e2y - e1y * e2x, l = 1 / Math.hypot(x, y, z);
    this.gx = x * l; this.gy = y * l; this.gz = z * l;
    x = N[o] * w + N[o + 3] * u + N[o + 6] * v; y = N[o + 1] * w + N[o + 4] * u + N[o + 7] * v; z = N[o + 2] * w + N[o + 5] * u + N[o + 8] * v;
    l = Math.hypot(x, y, z);
    if (l < 1e-6) { this.nx = this.gx; this.ny = this.gy; this.nz = this.gz; return; }
    this.nx = x / l; this.ny = y / l; this.nz = z / l;
    if (this.nx * this.gx + this.ny * this.gy + this.nz * this.gz < 0) { this.gx = -this.gx; this.gy = -this.gy; this.gz = -this.gz; }
  }
}

const EPS = 2e-5;

// Specular event at the tracer's last hit. `p` = {ox..dz, r, g, b (throughput), lastDist}. Returns false if absorbed.
export function specularBounce(tr, M, m, p, rng) {
  const kind = M[m], rough = M[m + 1];
  tr.shade();
  let nx = tr.nx, ny = tr.ny, nz = tr.nz, gx = tr.gx, gy = tr.gy, gz = tr.gz;
  const front = p.dx * gx + p.dy * gy + p.dz * gz < 0;
  if (!front) { nx = -nx; ny = -ny; nz = -nz; gx = -gx; gy = -gy; gz = -gz; }
  const hx = p.ox + p.dx * tr.t, hy = p.oy + p.dy * tr.t, hz = p.oz + p.dz * tr.t;
  if (kind === KIND.GLASS && !front && M[m + 9] > 0) {        // Beer-Lambert inside the solid
    const k = tr.t / M[m + 9];
    p.r *= Math.pow(M[m + 6], k); p.g *= Math.pow(M[m + 7], k); p.b *= Math.pow(M[m + 8], k);
  }
  if (rough > 0.01) {                                          // GGX distributed microfacet normal
    const a = rough * rough, u = rng.next(), ph = 6.283185307 * rng.next();
    const c = Math.sqrt((1 - u) / (1 + (a * a - 1) * u)), s = Math.sqrt(Math.max(0, 1 - c * c));
    const sg = nz >= 0 ? 1 : -1, k = -1 / (sg + nz), q = nx * ny * k;
    const tx = 1 + sg * nx * nx * k, ty = sg * q, tz = -sg * nx, bx = q, by = sg + ny * ny * k, bz = -ny;
    const cx = Math.cos(ph) * s, cy = Math.sin(ph) * s;
    nx = tx * cx + bx * cy + nx * c; ny = ty * cx + by * cy + ny * c; nz = tz * cx + bz * cy + nz * c;
  }
  let cos = -(p.dx * nx + p.dy * ny + p.dz * nz);
  if (cos <= 0) { nx = gx; ny = gy; nz = gz; cos = Math.max(1e-4, -(p.dx * nx + p.dy * ny + p.dz * nz)); }
  let side = 1, wx, wy, wz;
  if (kind === KIND.METAL) {
    const f = Math.pow(1 - cos, 5);
    p.r *= M[m + 3] + (1 - M[m + 3]) * f; p.g *= M[m + 4] + (1 - M[m + 4]) * f; p.b *= M[m + 5] + (1 - M[m + 5]) * f;
    wx = p.dx + 2 * cos * nx; wy = p.dy + 2 * cos * ny; wz = p.dz + 2 * cos * nz;
  } else {
    const eta = front ? 1 / M[m + 2] : M[m + 2], s2 = eta * eta * (1 - cos * cos);
    let F = 1, ct = 0;
    if (s2 < 1) {
      ct = Math.sqrt(1 - s2);
      const rs = (eta * cos - ct) / (eta * cos + ct), rp = (cos - eta * ct) / (cos + eta * ct);
      F = 0.5 * (rs * rs + rp * rp);
    }
    if (rng.next() < F) { wx = p.dx + 2 * cos * nx; wy = p.dy + 2 * cos * ny; wz = p.dz + 2 * cos * nz; }
    else {
      side = -1; const k = eta * cos - ct;
      wx = eta * p.dx + k * nx; wy = eta * p.dy + k * ny; wz = eta * p.dz + k * nz;
      if (front) { p.r *= M[m + 3]; p.g *= M[m + 4]; p.b *= M[m + 5]; }
    }
  }
  if ((wx * gx + wy * gy + wz * gz) * side <= 0) return false;
  const l = 1 / Math.hypot(wx, wy, wz);
  p.dx = wx * l; p.dy = wy * l; p.dz = wz * l;
  p.ox = hx + gx * side * EPS; p.oy = hy + gy * side * EPS; p.oz = hz + gz * side * EPS;
  return true;
}

// Photons that touch at least one metal or glass surface before landing on the receiver are deposited through
// splat(x, y, z, r, g, b) in world space; flux is already divided by the photon count.
// key: {p, n, u, v, radius, radiance:[r,g,b], rect:{o, ex, ez, n, area}}; bulb: {p, radius, flux:[r,g,b]}
const P = { ox: 0, oy: 0, oz: 0, dx: 0, dy: 0, dz: 0, r: 0, g: 0, b: 0 };
function follow(tr, M, rng, splat, first = -1) {
  for (let k = 0; k < 14; k++) {
    if (!tr.cast(P.ox, P.oy, P.oz, P.dx, P.dy, P.dz, 1e-6, 1e9, false)) return;
    if (k === 0 && first >= 0 && tr.mat[tr.id] !== first) return;
    const m = tr.mat[tr.id] * MAT_STRIDE, kind = M[m];
    if (kind === KIND.RECEIVER) {
      if (k > 0) splat(P.ox + P.dx * tr.t, P.oy + P.dy * tr.t, P.oz + P.dz * tr.t, P.r, P.g, P.b);
      return;
    }
    if (kind !== KIND.METAL && kind !== KIND.GLASS) return;
    if (!specularBounce(tr, M, m, P, rng)) return;
  }
}

export function photonsFromKey(tr, M, key, n, total, rng, splat) {
  const { p, n: kn, u, v, radius, radiance, rect } = key;
  const scale = Math.PI * radius * radius * rect.area / total;
  for (let i = 0; i < n; i++) {
    const r = radius * Math.sqrt(rng.next()), a = 6.283185307 * rng.next(), ca = r * Math.cos(a), sa = r * Math.sin(a);
    const s = rng.next() - 0.5, t = rng.next() - 0.5;
    P.ox = p[0] + u[0] * ca + v[0] * sa; P.oy = p[1] + u[1] * ca + v[1] * sa; P.oz = p[2] + u[2] * ca + v[2] * sa;
    const x = rect.o[0] + rect.ex[0] * s + rect.ez[0] * t - P.ox, y = rect.o[1] + rect.ex[1] * s + rect.ez[1] * t - P.oy, z = rect.o[2] + rect.ex[2] * s + rect.ez[2] * t - P.oz;
    const d2 = x * x + y * y + z * z, l = 1 / Math.sqrt(d2);
    P.dx = x * l; P.dy = y * l; P.dz = z * l;
    const w = scale * Math.max(0, P.dx * kn[0] + P.dy * kn[1] + P.dz * kn[2]) * Math.max(0, -(P.dx * rect.n[0] + P.dy * rect.n[1] + P.dz * rect.n[2])) / d2;
    P.r = radiance[0] * w; P.g = radiance[1] * w; P.b = radiance[2] * w;
    follow(tr, M, rng, splat);
  }
}

export function photonsFromBulb(tr, M, bulb, n, total, rng, splat) {
  const { p, radius, flux } = bulb;
  for (let i = 0; i < n; i++) {
    let z = 1 - 2 * rng.next(), a = 6.283185307 * rng.next(), s = Math.sqrt(1 - z * z);
    const nx = s * Math.cos(a), ny = z, nz = s * Math.sin(a);
    z = 1 - 2 * rng.next(); a = 6.283185307 * rng.next(); s = Math.sqrt(1 - z * z);
    let dx = nx * 1.0001 + s * Math.cos(a), dy = ny * 1.0001 + z, dz = nz * 1.0001 + s * Math.sin(a);   // cosine lobe about n
    const l = 1 / Math.hypot(dx, dy, dz);
    P.ox = p[0] + nx * radius; P.oy = p[1] + ny * radius; P.oz = p[2] + nz * radius;
    P.dx = dx * l; P.dy = dy * l; P.dz = dz * l;
    P.r = flux[0] / total; P.g = flux[1] / total; P.b = flux[2] / total;
    follow(tr, M, rng, splat);
  }
}

// Photons from a disc or spherical emitter (seen as a disc) aimed at one ball. `first` is the ball's material index: paths that
// meet anything else first are skipped, because the baked map already holds them.
export function photonsAtBall(tr, M, light, ball, first, n, total, rng, splat) {
  const { p, radius, radiance } = light, c = ball.p, ax = c[0] - p[0], ay = c[1] - p[1], az = c[2] - p[2], D = Math.hypot(ax, ay, az), nx = ax / D, ny = ay / D, nz = az / D;
  const sg = nz >= 0 ? 1 : -1, k = -1 / (sg + nz), q = nx * ny * k, U = [1 + sg * nx * nx * k, sg * q, -sg * nx], V = [q, sg + ny * ny * k, -ny];
  const R = ball.r * 1.02 + radius * ball.r / D, ln = light.n ?? [nx, ny, nz], scale = Math.PI * radius * radius * Math.PI * R * R / total;
  for (let i = 0; i < n; i++) {
    let r = radius * Math.sqrt(rng.next()), a = 6.283185307 * rng.next(), x = r * Math.cos(a), y = r * Math.sin(a);
    const du = light.u ?? U, dv = light.v ?? V;
    P.ox = p[0] + du[0] * x + dv[0] * y; P.oy = p[1] + du[1] * x + dv[1] * y; P.oz = p[2] + du[2] * x + dv[2] * y;
    r = R * Math.sqrt(rng.next()); a = 6.283185307 * rng.next(); x = r * Math.cos(a); y = r * Math.sin(a);
    const dx = c[0] + U[0] * x + V[0] * y - P.ox, dy = c[1] + U[1] * x + V[1] * y - P.oy, dz = c[2] + U[2] * x + V[2] * y - P.oz, d2 = dx * dx + dy * dy + dz * dz, l = 1 / Math.sqrt(d2);
    P.dx = dx * l; P.dy = dy * l; P.dz = dz * l;
    const w = scale * Math.max(0, P.dx * ln[0] + P.dy * ln[1] + P.dz * ln[2]) * Math.max(0, P.dx * nx + P.dy * ny + P.dz * nz) / d2;
    P.r = radiance[0] * w; P.g = radiance[1] * w; P.b = radiance[2] * w;
    if (!light.n) { P.ox += P.dx * radius; P.oy += P.dy * radius; P.oz += P.dz * radius; }
    follow(tr, M, rng, splat, first);
  }
}

// World space description of the rig in keylight.js. `matrix` = playfield group's matrixWorld elements (column major).
export function buildRig({ KEY_LIGHT, bulbs, bulbRadius, bulbIntensity, linear, field, matrix: e }) {
  const xf = (x, y, z, w = 1) => [e[0] * x + e[4] * y + e[8] * z + e[12] * w, e[1] * x + e[5] * y + e[9] * z + e[13] * w, e[2] * x + e[6] * y + e[10] * z + e[14] * w];
  const p = KEY_LIGHT.position, q = KEY_LIGHT.target;
  let n = [q[0] - p[0], q[1] - p[1], q[2] - p[2]]; const l = Math.hypot(...n); n = n.map(v => v / l);
  let u = [n[2], 0, -n[0]]; const ul = Math.hypot(...u); u = u.map(v => v / ul);
  const v = [n[1] * u[2] - n[2] * u[1], n[2] * u[0] - n[0] * u[2], n[0] * u[1] - n[1] * u[0]];
  const L = KEY_LIGHT.intensity / (Math.PI * KEY_LIGHT.radius ** 2);
  const w = field.W + 0.10, h = field.L + 0.10;
  return {
    key: {
      p, n, u, v, radius: KEY_LIGHT.radius, radiance: linear(KEY_LIGHT.color).map(c => c * L),
      rect: { o: xf(0.03, 0, 0), ex: xf(w, 0, 0, 0), ez: xf(0, 0, h, 0), n: xf(0, 1, 0, 0), area: w * h },
    },
    bulbs: bulbs.map(b => {
      const I = bulbIntensity(b.lumens), c = linear(b.color);
      return { p: xf(b.x, b.h, field.L / 2 - b.y), radius: bulbRadius, intensity: c.map(k => k * I), flux: c.map(k => k * I * 4 * Math.PI) };
    }),
  };
}
