// Deterministic 2.5D pinball simulation in SI units. Pure: no DOM, no three.js, no wall clock, no Math.random.
//
// A ball carries planar velocity (vx, vy), the surface velocity of its rolling spin (sx, sy; equal to v when it rolls without
// slipping) and spin about the vertical axis (wz). Sliding friction with the wood couples v and s, so gravity comes out as
// g*sin(pitch)*5/7 for a rolling ball, and a ball leaving a bounce or a flipper slides before it rolls, as on a real table.
//
// Additions to the contract (all optional for callers):
//   createPhysics({seed, config})   config overrides the js/config.js tables by name (tests, geometry experiments)
//   world.launch(pull)              setPlunger + releasePlunger in one call, returns launch speed (0 = no ball on the plunger)
//   world.clearBalls(), world.setPower(on)   power off = dead flippers, bumpers and slings (tilt, game over)
//   world.time, world.rampPoint(t)  -> [x, y, floor height] on the exact curve the ball follows
//   events of type 'nudge' {v}      so the rules can tilt
//   'flipper' = coil actuation (id 'left'/'right'); a ball striking a flipper or another ball is 'wall' with id
//   'flipperL'/'flipperR'/'ball'.
import * as CONFIG from './config.js';

const G = 9.81, H = 0.001, CATCHUP = 0.05;
export const TUNING = {
  vMax: 5.5,
  floorMu: 0.16,          // steel on clear-coated wood
  rollDecel: 0.045,       // rolling resistance, m/s^2
  spinDecay: 1.6,         // vertical spin decay, 1/s
  rest: { wall: 0.48, wire: 0.50, post: 0.72, rubber: 0.68, arch: 0.42, drop: 0.36, bumper: 0.60, flipper: 0.56, gate: 0.25, ramp: 0.34, ball: 0.92 },
  mu: { wall: 0.16, wire: 0.12, post: 0.45, rubber: 0.45, arch: 0.12, drop: 0.20, bumper: 0.30, flipper: 0.50, gate: 0.10, ramp: 0.12 },
  restFalloff: 0.13,      // e = e0 / (1 + k v)
  restMinV: 0.07,         // slower impacts do not bounce
  flipUp: 1250, flipDown: 430,   // rad/s^2: about 40 ms up, 67 ms down
  bumperMinV: 0.06, slingMinV: 0.28, dropMinV: 0.35,
  launchJitter: 0.006,
  nudgeV: 0.28,           // m/s for nudge(1, 0)
  stuckTime: 4, stuckRadius: 0.012,
};

// Playability corrections to config.WALLS, by id. Applied only while config still has the old value (or lacks the wall), so
// this becomes a no-op once config.js carries them; the visible table differs by at most 5 mm until then.
//   bank: backs the drop bank. Without it a ball rolling down the rail (centre x = -0.2365) rests for ever on a raised target's end.
//   deflL/deflR: balls rolling down a rail went straight out; the outlane mouth is now guarded, as on a real table.
//   orbit: the lane was 43 mm clear, 16 mm more than the ball, and out of the left flipper's reach. Also moves SPINNER.b.
//   inL/inR: the flipper's base stood 4.9 mm proud of the guide's end, a dimple that traps every slow or cradled ball.
const mirror = ([x, y]) => [2 * CONFIG.FIELD.playCx - x, y];
const GUIDE = [[-0.209, 0.300], [-0.209, 0.2305], [-0.124, 0.1845]];
const DEFL = [[-0.240, 0.425], [-0.220, 0.365], [-0.220, 0.350], [-0.250, 0.325]];
export const WALL_FIXES = [
  { id: 'bank', kind: 'wall', t: 0, pts: [[-0.250, 0.605], [-0.240, 0.575], [-0.240, 0.425]] },
  { id: 'deflL', kind: 'wire', t: 0.004, pts: DEFL },
  { id: 'deflR', kind: 'wire', t: 0.004, pts: DEFL.map(mirror) },
  { id: 'inL', kind: 'wire', t: 0.004, pts: GUIDE, oldEndY: 0.179 },
  { id: 'inR', kind: 'wire', t: 0.004, pts: GUIDE.map(mirror), oldEndY: 0.179 },
  { id: 'orbit', kind: 'wire', t: 0.004, pts: [[-0.196, 0.615], [-0.196, 0.700]], oldX: -0.205 },
];
export function fixWalls(walls) {
  const out = walls.map(w => WALL_FIXES.find(f => f.id === w.id && (w.pts[w.pts.length - 1][1] === f.oldEndY || w.pts[0][0] === f.oldX)) || w);
  for (const f of WALL_FIXES) if (!walls.some(w => w.id === f.id)) out.push(f);
  return out;
}

export function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Centripetal Catmull-Rom through pts, identical to THREE.CatmullRomCurve3's default, resampled evenly by arc length.
function buildRamp(pts, n = 512) {
  const last = pts.length - 1, fine = [], C = 64;
  const sub = (a, b) => [2 * a[0] - b[0], 2 * a[1] - b[1], 2 * a[2] - b[2]];
  const dist = (a, b) => Math.max(1e-4, Math.pow((a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2 + (a[2] - b[2]) ** 2, 0.25));
  for (let i = 0; i < last; i++) {
    const p1 = pts[i], p2 = pts[i + 1], p0 = i ? pts[i - 1] : sub(p1, p2), p3 = i < last - 1 ? pts[i + 2] : sub(p2, p1);
    const d0 = dist(p0, p1), d1 = dist(p1, p2), d2 = dist(p2, p3);
    for (let k = i ? 1 : 0; k <= C; k++) {
      const u = k / C, out = [0, 0, 0];
      for (let c = 0; c < 3; c++) {
        const t1 = ((p1[c] - p0[c]) / d0 - (p2[c] - p0[c]) / (d0 + d1) + (p2[c] - p1[c]) / d1) * d1;
        const t2 = ((p2[c] - p1[c]) / d1 - (p3[c] - p1[c]) / (d1 + d2) + (p3[c] - p2[c]) / d2) * d1;
        const c2 = -3 * p1[c] + 3 * p2[c] - 2 * t1 - t2, c3 = 2 * p1[c] - 2 * p2[c] + t1 + t2;
        out[c] = p1[c] + t1 * u + c2 * u * u + c3 * u * u * u;
      }
      fine.push(out);
    }
  }
  const acc = [0];
  for (let i = 1; i < fine.length; i++)
    acc.push(acc[i - 1] + Math.hypot(fine[i][0] - fine[i - 1][0], fine[i][1] - fine[i - 1][1], fine[i][2] - fine[i - 1][2]));
  const len = acc[acc.length - 1], X = new Float64Array(n + 1), Y = new Float64Array(n + 1), Z = new Float64Array(n + 1);
  for (let i = 0, j = 0; i <= n; i++) {
    const s = len * i / n;
    while (j < acc.length - 2 && acc[j + 1] < s) j++;
    const f = Math.min(1, (s - acc[j]) / (acc[j + 1] - acc[j])), a = fine[j], b = fine[j + 1];
    X[i] = a[0] + (b[0] - a[0]) * f; Y[i] = a[1] + (b[1] - a[1]) * f; Z[i] = a[2] + (b[2] - a[2]) * f;
  }
  return { len, n, X, Y, Z };
}

export function createPhysics({ seed = 1, config } = {}) {
  const C = config ? { ...CONFIG, ...config } : CONFIG;
  const { FIELD, BALL, SHOOTER, FLIPPERS, GATE, SLINGS, BUMPERS, DROPS, ROLLOVERS, SPINNER, RAMP } = C;
  const T = TUNING, R = BALL.r, rnd = mulberry32(seed);
  const gy = -G * Math.sin(FIELD.pitch), gz = G * Math.cos(FIELD.pitch);
  const AX = FIELD.arch.x, AY = FIELD.arch.y, AR = FIELD.arch.r - R;
  const slipMax = T.floorMu * gz * H, spinK = Math.exp(-T.spinDecay * H);
  const divider = (C.WALLS.find(w => w.id === 'divider') || { pts: [[SHOOTER.x0, 0]] }).pts[0][0];

  // ---- static segments, struct of arrays ----
  const segs = [];
  const addSeg = (a, b, r, mat, id, kick = 0) => segs.push({ a, b, r, mat, id, kick });
  const walls = fixWalls(C.WALLS);
  for (const w of walls) for (let i = 1; i < w.pts.length; i++) addSeg(w.pts[i - 1], w.pts[i], w.t / 2, w.kind, w.id);
  for (const s of SLINGS) {
    addSeg(s.v[0], s.v[2], s.r, 'rubber', s.id, s.kick);
    addSeg(s.v[0], s.v[1], s.r, 'rubber', s.id); addSeg(s.v[1], s.v[2], s.r, 'rubber', s.id);
  }
  const F = RAMP.foot;
  for (let i = 1; i < F.length; i++) addSeg(F[i], F[(i + 1) % F.length], RAMP.thickness / 2, 'ramp', 'ramp');
  const NS = segs.length, S = new Float64Array(NS * 12);   // ax ay dx dy invLen2 r e mu minx maxx miny maxy
  segs.forEach((s, i) => {
    const dx = s.b[0] - s.a[0], dy = s.b[1] - s.a[1], m = s.r + R;
    S.set([s.a[0], s.a[1], dx, dy, 1 / (dx * dx + dy * dy), s.r, T.rest[s.mat], T.mu[s.mat],
      Math.min(s.a[0], s.b[0]) - m, Math.max(s.a[0], s.b[0]) + m, Math.min(s.a[1], s.b[1]) - m, Math.max(s.a[1], s.b[1]) + m], i * 12);
  });

  const gdx = GATE.b[0] - GATE.a[0], gdy = GATE.b[1] - GATE.a[1], gl = Math.hypot(gdx, gdy);
  const gnx = -gdy / gl, gny = gdx / gl;                  // points up the table, off the lane
  const ramp = buildRamp(RAMP.path);
  const mx0 = Math.min(RAMP.mouth.a[0], RAMP.mouth.b[0]), mx1 = Math.max(RAMP.mouth.a[0], RAMP.mouth.b[0]), my = RAMP.mouth.a[1];
  const FL = FLIPPERS.length, FA = FLIPPERS.rBase, fsin = (FLIPPERS.rBase - FLIPPERS.rTip) / FL, fcos = Math.sqrt(1 - fsin * fsin);
  const FB = FLIPPERS.rTip, fReach = FL + FB + R;

  // ---- state ----
  let events = [], acc = 0, nextId = 1, power = true, hasDead = false, pulled = false;
  const mkFlip = (p, dir, id) => ({ angle: FLIPPERS.rest, omega: 0, on: false, x: p.x, y: p.y, dir, id, hitId: dir > 0 ? 'flipperL' : 'flipperR', w: 0, c: 1, s: 0 });
  const flipL = mkFlip(FLIPPERS.left, 1, 'left'), flipR = mkFlip(FLIPPERS.right, -1, 'right');
  const drops = DROPS.map(() => ({ down: false, raise: false }));
  const spinner = { angle: 0, omega: 0 }, plunger = { pull: 0 }, gate = { angle: 0 };
  const balls = [];
  const emit = (type, id, b, v) => { events.push({ type, id, x: b ? b.x : 0, y: b ? b.y : 0, v }); };

  const spinX1 = Math.max(SPINNER.b[0], walls.find(w => w.id === 'orbit').pts[0][0]);

  // ---- one contact ----
  // n points from the surface to the ball; the surface moves at (ux, uy). Returns the impact speed.
  function hit(b, nx, ny, pen, e0, mu, ux, uy) {
    b.x += nx * pen; b.y += ny * pen;
    const rx = b.vx - ux, ry = b.vy - uy, vn = rx * nx + ry * ny;
    if (vn >= 0) return 0;
    const v = -vn, e = v < T.restMinV ? 0 : e0 / (1 + T.restFalloff * v), jn = (1 + e) * v;
    const slip = ry * nx - rx * ny - R * b.wz, lim = mu * jn;
    let jt = -slip * (2 / 7);
    jt = jt > lim ? lim : jt < -lim ? -lim : jt;
    b.vx += nx * jn - ny * jt; b.vy += ny * jn + nx * jt;
    b.wz -= 2.5 * jt / R;
    return v;
  }
  function knock(b, id, v) {
    if (v > 0.22 && b.quiet <= 0) { emit('wall', id, b, v); b.quiet = 0.03; }
  }

  function flipHit(b, f) {
    const dx = b.x - f.x, dy = b.y - f.y;
    if (dx * dx + dy * dy > fReach * fReach) return;
    const ax = f.dir * f.c, ay = f.s;                     // axis towards the tip
    const px = dx * ax + dy * ay, qy = dy * ax - dx * ay, sg = qy < 0 ? -1 : 1, py = qy * sg;
    const k = fcos * px - fsin * py;
    let d, lx, ly;
    if (k < 0) { const l = Math.sqrt(px * px + py * py) || 1e-9; d = l - FA; lx = px / l; ly = py / l; }
    else if (k > fcos * FL) { const ex = px - FL, l = Math.sqrt(ex * ex + py * py) || 1e-9; d = l - FB; lx = ex / l; ly = py / l; }
    else { d = fcos * py + fsin * px - FA; lx = fsin; ly = fcos; }
    if (d >= R) return;
    ly *= sg;
    const nx = lx * ax - ly * ay, ny = lx * ay + ly * ax, w = f.w;
    const v = hit(b, nx, ny, R - d, T.rest.flipper, T.mu.flipper, -w * (b.y - ny * R - f.y), w * (b.x - nx * R - f.x));
    knock(b, f.hitId, v);
  }

  function collide(b) {
    const low = b.h < 0.034;
    for (let i = 0, o = 0; i < NS; i++, o += 12) {
      const x = b.x, y = b.y;
      if (x < S[o + 8] || x > S[o + 9] || y < S[o + 10] || y > S[o + 11]) continue;
      const dx = S[o + 2], dy = S[o + 3], px = x - S[o], py = y - S[o + 1];
      let t = (px * dx + py * dy) * S[o + 4]; t = t < 0 ? 0 : t > 1 ? 1 : t;
      const qx = px - dx * t, qy = py - dy * t, m = S[o + 5] + R, d2 = qx * qx + qy * qy;
      if (d2 >= m * m) continue;
      const d = Math.sqrt(d2) || 1e-9, nx = qx / d, ny = qy / d, sg = segs[i];
      const v = hit(b, nx, ny, m - d, S[o + 6], S[o + 7], 0, 0);
      if (sg.kick && power && v > T.slingMinV && t > 0.04 && t < 0.96) {
        // the leaf switch closes in the middle of the band, so the arm throws hardest there
        const out = sg.kick * (0.72 + 1.12 * t * (1 - t)) * (0.94 + 0.12 * rnd()), vn = b.vx * nx + b.vy * ny;
        if (out > vn) { b.vx += nx * (out - vn); b.vy += ny * (out - vn); }
        emit('sling', sg.id, b, v); b.quiet = 0.03;
      } else knock(b, sg.id, v);
    }
    if (b.y > AY) {
      const dx = b.x - AX, dy = b.y - AY, d2 = dx * dx + dy * dy;
      if (d2 > AR * AR) { const d = Math.sqrt(d2); knock(b, 'arch', hit(b, -dx / d, -dy / d, d - AR, T.rest.arch, T.mu.arch, 0, 0)); }
    }
    for (let i = 0; i < BUMPERS.length; i++) {
      const c = BUMPERS[i], dx = b.x - c.x, dy = b.y - c.y, m = c.r + R, d2 = dx * dx + dy * dy;
      if (d2 >= m * m) continue;
      const d = Math.sqrt(d2) || 1e-9, nx = dx / d, ny = dy / d;
      const v = hit(b, nx, ny, m - d, T.rest.bumper, T.mu.bumper, 0, 0);
      if (power && v > T.bumperMinV) {
        const out = c.kick * (0.92 + 0.16 * rnd()) + 0.15 * v, vn = b.vx * nx + b.vy * ny;
        if (out > vn) { b.vx += nx * (out - vn); b.vy += ny * (out - vn); }
        emit('bumper', c.id, b, v); b.quiet = 0.03;
      } else knock(b, c.id, v);
    }
    if (low && b.x < DROPS[0].x + 0.03) for (let i = 0; i < DROPS.length; i++) {
      const c = DROPS[i];
      if (drops[i].down) continue;
      const qy = b.y < c.y0 ? b.y - c.y0 : b.y > c.y1 ? b.y - c.y1 : 0, qx = b.x - (c.x - 0.002), m = 0.002 + R, d2 = qx * qx + qy * qy;
      if (d2 >= m * m) continue;
      const d = Math.sqrt(d2) || 1e-9, nx = qx / d, vf = -b.vx, v = hit(b, nx, qy / d, m - d, T.rest.drop, T.mu.drop, 0, 0);
      if (vf > T.dropMinV && nx > 0.5) { drops[i].down = true; drops[i].raise = false; emit('drop', c.id, b, v); b.quiet = 0.03; }
      else knock(b, c.id, v);
    }
    flipHit(b, flipL); flipHit(b, flipR);
    // one-way gate
    const px = b.x - GATE.a[0], py = b.y - GATE.a[1], gd = px * gnx + py * gny;
    if (px > -0.03 && gd < R && gd > -0.05) {
      const t = (px * gdx + py * gdy) / (gl * gl);
      if (gd < 0 && t > 0 && t < 1) b.gate = true;
      if (b.gate) {
        const open = Math.min(1.2, (R + gd) / R * 0.6);
        if (gd > -R && open > gate.angle) gate.angle = open;
      } else if (t <= 0) {
        const d2 = px * px + py * py;
        if (d2 < R * R) { const d = Math.sqrt(d2) || 1e-9; hit(b, px / d, py / d, R - d, T.rest.gate, T.mu.gate, 0, 0); }
      } else knock(b, 'gate', hit(b, gnx, gny, R - gd, T.rest.gate, T.mu.gate, 0, 0));
    } else if (b.gate && gd >= R) {
      b.gate = false;
      if (b.state === 'lane') { b.state = 'play'; b.still = 0; emit('gate', 'gate', b, Math.hypot(b.vx, b.vy)); }
    }
  }

  function enterRamp(b) {
    b.state = 'ramp'; b.s = 0; b.ox = b.x - ramp.X[0]; b.still = 0;
    b.u = b.vy; b.wz = 0;
    emit('rampEnter', RAMP.id, b, Math.hypot(b.vx, b.vy));
  }
  function stepRamp(b) {
    const n = ramp.n, f = b.s / ramp.len * n, i = Math.min(n - 1, f | 0), inv = n / ramp.len;
    const tx = (ramp.X[i + 1] - ramp.X[i]) * inv, ty = (ramp.Y[i + 1] - ramp.Y[i]) * inv, tz = (ramp.Z[i + 1] - ramp.Z[i]) * inv;
    b.u += (gy * ty - gz * tz) * (5 / 7) * H;
    const drag = (T.rollDecel + 0.10 * b.u * b.u) * H;    // walls and bends scrub fast balls
    b.u = b.u > drag ? b.u - drag : b.u < -drag ? b.u + drag : 0;
    b.s += b.u * H;
    if (b.s <= 0) {
      b.state = 'play'; b.h = R; b.x = ramp.X[0] + b.ox; b.y = my - 1e-4; b.vx = 0; b.vy = Math.min(b.u, -0.02);
      b.sx = b.vx; b.sy = b.vy; b.vh = 0; b.rampT = 0;
      emit('rampFail', RAMP.id, b, -b.u);
      return;
    }
    if (b.s >= ramp.len) {                                 // the stop at the end of the wireform takes most of the speed
      const h = Math.hypot(tx, ty) || 1, v = Math.min(b.u, RAMP.exitV);
      b.state = 'play'; b.x = ramp.X[n]; b.y = ramp.Y[n]; b.h = ramp.Z[n] + R; b.vh = 0; b.rampT = 1;
      b.vx = b.sx = tx / h * v; b.vy = b.sy = ty / h * v; b.still = 0;
      emit('rampExit', RAMP.id, b, b.u);
      return;
    }
    const g = b.s / ramp.len * n, j = Math.min(n - 1, g | 0), q = g - j, off = b.ox * Math.max(0, 1 - b.s / 0.08);
    b.x = ramp.X[j] + (ramp.X[j + 1] - ramp.X[j]) * q + off;
    b.y = ramp.Y[j] + (ramp.Y[j + 1] - ramp.Y[j]) * q;
    b.h = ramp.Z[j] + (ramp.Z[j + 1] - ramp.Z[j]) * q + R;
    b.rampT = b.s / ramp.len;
    b.vx = b.sx = tx * b.u; b.vy = b.sy = ty * b.u;
  }

  function limit(b) {
    const v2 = b.vx * b.vx + b.vy * b.vy;
    if (v2 > T.vMax * T.vMax) { const k = T.vMax / Math.sqrt(v2); b.vx *= k; b.vy *= k; }
  }
  function stepPlay(b) {
    b.vy += gy * H;
    if (b.h > R || b.vh > 0) {
      b.vh -= gz * H; b.h += b.vh * H;
      if (b.h <= R) { const v = -b.vh; b.h = R; b.vh = v > 0.25 ? v * 0.3 : 0; if (v > 0.25) knock(b, 'playfield', v); }
    } else {
      const lx = b.vx - b.sx, ly = b.vy - b.sy, l = Math.sqrt(lx * lx + ly * ly) * (2 / 7);
      const k = (l > slipMax ? slipMax / l : 1) * (2 / 7), jx = lx * k, jy = ly * k;
      b.vx -= jx; b.vy -= jy; b.sx += 2.5 * jx; b.sy += 2.5 * jy;
      const v = Math.sqrt(b.vx * b.vx + b.vy * b.vy), q = v > T.rollDecel * H ? 1 - T.rollDecel * H / v : 0;
      b.vx *= q; b.vy *= q;
    }
    b.wz *= spinK;
    limit(b);
    const y0 = b.y;
    b.x += b.vx * H; b.y += b.vy * H;
    if (b.quiet > 0) b.quiet -= H;

    if (y0 < my && b.y >= my && b.x > mx0 && b.x < mx1 && b.h < 0.02 && b.vy > 0) { enterRamp(b); return; }
    collide(b);
    limit(b);

    if (b.x > divider && b.y < GATE.a[1] && b.state === 'play') b.state = 'lane';
    if (b.state === 'lane') {
      if (b.y < SHOOTER.restY && b.x > divider) { b.y = SHOOTER.restY; if (b.vy < 0) b.vy = b.vy < -0.1 ? -0.22 * b.vy : 0; }
      return;
    }
    // spinner
    if ((y0 < SPINNER.a[1]) !== (b.y < SPINNER.a[1]) && b.x > SPINNER.a[0] && b.x < spinX1) {
      const w = b.vy / 0.015;                              // the plate's edge leaves at ball speed
      if (Math.abs(w) > Math.abs(spinner.omega) || w * spinner.omega < 0) spinner.omega = w;
      b.vy *= 0.97;
    }
    // rollovers
    if (b.h < 2 * R) for (let i = 0; i < ROLLOVERS.length; i++) {
      const c = ROLLOVERS[i], dx = b.x - c.x, dy = b.y - c.y, d2 = dx * dx + dy * dy, bit = 1 << i;
      if (d2 < c.r * c.r) { if (!(b.over & bit)) { b.over |= bit; emit('rollover', c.id, b, Math.hypot(b.vx, b.vy)); } }
      else if (b.over & bit && d2 > (c.r + 0.004) ** 2) b.over &= ~bit;
    }
    if (b.y < FIELD.drainY) { b.state = 'dead'; hasDead = true; emit('drain', 'drain', b, Math.hypot(b.vx, b.vy)); return; }
    if (!(b.x > FIELD.xMin - 0.01 && b.x < FIELD.xMax + 0.01 && b.y < FIELD.L)) rescue(b);
  }

  // Unreachable in every soak test; turns any numeric accident into a playable ball rather than a lost one.
  function rescue(b) {
    b.x = FIELD.playCx + 0.02; b.y = 0.80; b.h = R; b.vx = b.vy = b.vh = b.sx = b.sy = b.wz = 0; b.state = 'play';
    world.rescues++;
  }

  function unstick(b) {
    const dx = b.x - b.ax, dy = b.y - b.ay;
    if (dx * dx + dy * dy > T.stuckRadius * T.stuckRadius) { b.ax = b.x; b.ay = b.y; b.still = 0; b.tries = 0; return; }
    const f = b.x < FIELD.playCx ? flipL : flipR;
    if (f.on && b.y < 0.30) { b.still = 0; return; }       // the player is cradling
    b.still += H;
    if (b.still < T.stuckTime) return;
    b.still = T.stuckTime - 1; b.tries++;
    world.unsticks++;
    if (b.state === 'ramp') { b.u += (b.s > ramp.len / 2 ? 1 : -1) * 0.15; return; }
    const a = rnd() * 2 * Math.PI, v = Math.min(1, 0.2 + 0.1 * b.tries);
    b.vx += Math.cos(a) * v; b.vy += Math.abs(Math.sin(a)) * v;
  }

  function ballPairs() {
    for (let i = 0; i < balls.length; i++) for (let j = i + 1; j < balls.length; j++) {
      const a = balls[i], b = balls[j];
      if (a.state === 'dead' || b.state === 'dead') continue;
      if (a.state === 'ramp' && b.state === 'ramp') {
        const d = b.s - a.s, sg = d < 0 ? -1 : 1, pen = 2 * R - d * sg;
        if (pen > 0) {
          const rel = (b.u - a.u) * sg;
          if (rel < 0) { const k = -rel * 0.95 * sg; b.u += k; a.u -= k; }
          b.s += sg * pen / 2; a.s -= sg * pen / 2;
        }
        continue;
      }
      if (a.state === 'ramp' || b.state === 'ramp') continue;
      const dx = b.x - a.x, dy = b.y - a.y, d2 = dx * dx + dy * dy;
      if (d2 >= 4 * R * R || Math.abs(a.h - b.h) > 1.5 * R) continue;
      const d = Math.sqrt(d2), nx = d > 1e-6 ? dx / d : 1, ny = d > 1e-6 ? dy / d : 0, pen = Math.min(0.002, (2 * R - d) / 2);
      a.x -= nx * pen; a.y -= ny * pen; b.x += nx * pen; b.y += ny * pen;
      const vn = (b.vx - a.vx) * nx + (b.vy - a.vy) * ny;
      if (vn < 0) {
        const jn = -vn * (1 + (vn > -T.restMinV ? 0 : T.rest.ball)) / 2;
        a.vx -= nx * jn; a.vy -= ny * jn; b.vx += nx * jn; b.vy += ny * jn;
        limit(a); limit(b);
        knock(a, 'ball', -vn);
      }
    }
  }

  function stepFlipper(f) {
    const a0 = f.angle;
    f.omega += (f.on ? T.flipUp : -T.flipDown) * H;
    f.angle += f.omega * H;
    if (f.angle >= FLIPPERS.up) { f.angle = FLIPPERS.up; if (f.omega > 0) f.omega = 0; }
    else if (f.angle <= FLIPPERS.rest) { f.angle = FLIPPERS.rest; if (f.omega < 0) f.omega = 0; }
    f.w = (f.angle - a0) / H * f.dir;                      // field-space angular velocity, exact over this substep
    if (f.angle !== a0 || f.c === 1) { f.c = Math.cos(f.angle); f.s = Math.sin(f.angle); }
  }

  function stepSpinner() {
    if (spinner.omega === 0 && spinner.angle === 0) return;
    const half = Math.floor(spinner.angle / Math.PI + 0.5);
    spinner.omega *= 1 - 1.5 * H;
    const drag = 7 * H;
    if (Math.abs(spinner.omega) > 5) spinner.omega -= Math.sign(spinner.omega) * drag;
    else {                                                 // too slow to go over the top: swing back and settle
      const off = spinner.angle - half * Math.PI;
      spinner.omega += (-300 * Math.sin(2 * off) / 2 - 8 * spinner.omega) * H;
      if (Math.abs(off) < 0.005 && Math.abs(spinner.omega) < 0.05) { spinner.angle = 0; spinner.omega = 0; return; }
    }
    spinner.angle += spinner.omega * H;
    if (Math.floor(spinner.angle / Math.PI + 0.5) !== half)
      events.push({ type: 'spinner', id: SPINNER.id, x: (SPINNER.a[0] + SPINNER.b[0]) / 2, y: SPINNER.a[1], v: Math.abs(spinner.omega) * 0.015 });
  }

  function roll(b) {                                       // q <- dq * q with w = up x v / r
    const k = 0.5 * H / R, wx = -b.sy * k, wy = b.wz * 0.5 * H, wz = -b.sx * k, q = b.q, x = q[0], y = q[1], z = q[2], w = q[3];
    const nx = x + wx * w + wy * z - wz * y, ny = y + wy * w + wz * x - wx * z, nz = z + wz * w + wx * y - wy * x, nw = w - wx * x - wy * y - wz * z;
    const l = 1 / Math.sqrt(nx * nx + ny * ny + nz * nz + nw * nw);
    q[0] = nx * l; q[1] = ny * l; q[2] = nz * l; q[3] = nw * l;
  }

  function substep() {
    stepFlipper(flipL); stepFlipper(flipR); stepSpinner();
    gate.angle = gate.angle > 0.001 ? gate.angle * (1 - 9 * H) : 0;
    for (let i = 0; i < drops.length; i++) if (drops[i].raise) {
      const c = DROPS[i]; let clear = true;
      for (let j = 0; j < balls.length; j++) { const b = balls[j]; if (b.x < c.x + R + 0.001 && b.y > c.y0 - R && b.y < c.y1 + R) clear = false; }
      if (clear) { drops[i].down = false; drops[i].raise = false; }
    }
    for (let i = 0; i < balls.length; i++) {
      const b = balls[i];
      if (b.state === 'dead') continue;
      if (b.state === 'ramp') stepRamp(b); else stepPlay(b);
      if (b.x !== b.x || b.y !== b.y || b.vx !== b.vx || b.vy !== b.vy || b.h !== b.h) rescue(b);
      roll(b);
      if (b.state === 'play' || b.state === 'ramp') unstick(b);
    }
    if (balls.length > 1) ballPairs();
    world.time += H;
  }

  const world = {
    balls, flippers: { left: flipL, right: flipR }, drops, spinner, plunger, gate,
    time: 0, rescues: 0, unsticks: 0, power: true,
    addBall(where = 'lane') {
      const b = {
        id: nextId++, x: (SHOOTER.x0 + SHOOTER.x1) / 2, y: SHOOTER.restY, h: R, vx: 0, vy: 0, q: [0, 0, 0, 1], state: 'lane', rampT: 0,
        vh: 0, sx: 0, sy: 0, wz: 0, s: 0, u: 0, ox: 0, gate: false, over: 0, quiet: 0, still: 0, tries: 0, ax: 0, ay: 0,
      };
      if (where === 'lane') {
        for (let again = true; again;) { again = false; for (const o of balls) if (o.x > divider && Math.abs(o.y - b.y) < 2 * R) { b.y = o.y + 2 * R + 1e-4; again = true; } }
      } else if (typeof where === 'object') { Object.assign(b, { state: 'play' }, where); b.sx = where.sx ?? b.vx; b.sy = where.sy ?? b.vy; }
      else { b.state = 'play'; b.x = FIELD.playCx + 0.02 * (rnd() - 0.5); b.y = 0.93; }
      balls.push(b);
      return b;
    },
    clearBalls() { balls.length = 0; hasDead = false; },
    setPower(on) { power = world.power = !!on; if (!on) { flipL.on = flipR.on = false; } },
    setFlipper(side, on) {
      const f = side === 'left' ? flipL : flipR;
      on = !!on && power;
      if (on && !f.on) events.push({ type: 'flipper', id: f.id, x: f.x, y: f.y, v: 1 });
      f.on = on;
    },
    setPlunger(pull) { plunger.pull = pull > 0 ? Math.min(1, pull) : 0; pulled = plunger.pull > 0; },
    // Not a linear spring: launch speeds that just crest the arch and drop into the top lanes span only 0.1 m/s, so the
    // middle of the stroke is stretched over them. Below it the ball falls back or feeds the right inlane, above it loops the orbit.
    releasePlunger() {
      const p = plunger.pull, was = pulled;
      plunger.pull = 0; pulled = false;
      if (!was || p <= 0) return 0;
      let b = null;
      for (const o of balls) if (o.state === 'lane' && o.y < SHOOTER.restY + 0.006 && (!b || o.y < b.y)) b = o;
      if (!b) return 0;
      const v = (p < 0.25 ? 1.15 * p / 0.25 : p < 0.65 ? 1.15 + 0.5 * (p - 0.25) : 1.35 + (SHOOTER.maxV - 1.35) * (p - 0.65) / 0.35) * (1 + T.launchJitter * (2 * rnd() - 1));
      b.vx = 0; b.vy = v; b.sx = 0; b.sy = v;
      emit('launch', 'plunger', b, v);
      return v;
    },
    launch(pull = 1) { world.setPlunger(pull); return world.releasePlunger(); },
    // dx, dy in -1..1 (one firm shove = 1).
    nudge(dx, dy) {
      const l = Math.hypot(dx, dy); if (!(l > 0)) return;
      const k = T.nudgeV / Math.max(1, l);
      for (const b of balls) if (b.state === 'play') { b.vx += dx * k; b.vy += dy * k; }
      events.push({ type: 'nudge', id: 'nudge', x: 0, y: 0, v: Math.min(1, l) });
    },
    resetDrops() { for (const d of drops) if (d.down) d.raise = true; },
    rampPoint(t) {
      const g = Math.min(1, Math.max(0, t)) * ramp.n, i = Math.min(ramp.n - 1, g | 0), f = g - i;
      return [ramp.X[i] + (ramp.X[i + 1] - ramp.X[i]) * f, ramp.Y[i] + (ramp.Y[i + 1] - ramp.Y[i]) * f, ramp.Z[i] + (ramp.Z[i + 1] - ramp.Z[i]) * f];
    },
    step(dt) {
      if (!(dt > 0)) return;
      if (hasDead) { let n = 0; for (const b of balls) if (b.state !== 'dead') balls[n++] = b; balls.length = n; hasDead = false; }
      acc = Math.min(acc + dt, CATCHUP);
      while (acc >= H - 1e-9) { substep(); acc -= H; }
    },
    drainEvents() { if (!events.length) return []; const e = events; events = []; return e; },
  };
  return world;
}
