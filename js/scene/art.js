// Original artwork for UNDERTOW, drawn as flat silkscreen inks: solid colour, engraved line work and halftone, no gradients.
// Everything on the table is painted in millimetres with y pointing up, so config positions can be used directly.
// Lettering is a single stroke alphabet in the manner of engraved instrument dials, so no fonts are needed.
import * as THREE from 'three';
import { FIELD, INSERTS, BUMPERS, SLINGS, ROLLOVERS, DROPS, RAMP } from '../config.js';

const { PI, sin, cos, min, max, abs, hypot, atan2, exp } = Math, TAU = 2 * PI;
const INK = { deep: '#06262b', petrol: '#0f4a50', sea: '#1f6f70', kelp: '#7fcabb', bone: '#f1e6d0', brass: '#c08f45', coral: '#ee5638', rust: '#a8341f' };
const CX = FIELD.playCx * 1000, W = FIELD.W * 1000, L = FIELD.L * 1000;
const lerp = (a, b, t) => a + (b - a) * t, sm = t => { t = min(1, max(0, t)); return t * t * (3 - 2 * t); };
const rng = s => () => { s = (s + 0x6D2B79F5) | 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };

// ---- Drawing helpers ------------------------------------------------------------------------------
function begin(canvas, w, h, x0, y0) {   // logical window x0..x0+w, y0..y0+h, y up
  const c = canvas.getContext('2d'); c.setTransform(1, 0, 0, 1, 0, 0); c.clearRect(0, 0, canvas.width, canvas.height);
  c.setTransform(canvas.width / w, 0, 0, -canvas.height / h, -x0 * canvas.width / w, (y0 + h) * canvas.height / h);
  c.lineCap = 'round'; c.lineJoin = 'round'; return c;
}
const poly = (pts, close = true) => { const p = new Path2D(); pts.forEach(([x, y], i) => i ? p.lineTo(x, y) : p.moveTo(x, y)); if (close) p.closePath(); return p; };
const disc = (x, y, r) => { const p = new Path2D(); p.arc(x, y, r, 0, TAU); return p; };
const annulus = (x, y, a, b) => { const p = new Path2D(); p.arc(x, y, b, 0, TAU); p.closePath(); p.moveTo(x + a, y); p.arc(x, y, a, 0, TAU, true); return p; };
const fill = (c, p, col, rule = 'nonzero') => { c.fillStyle = col; c.fill(p, rule); };
const stroke = (c, p, col, w) => { c.strokeStyle = col; c.lineWidth = w; c.stroke(p); };
const clip = (c, p, fn) => { c.save(); c.clip(p); fn(); c.restore(); };
const place = (c, x, y, s, a, fn) => { c.save(); c.translate(x, y); c.rotate(a); c.scale(s, s); fn(); c.restore(); };
function spline(pts, closed = true, n = 14) {
  const out = [], m = pts.length, g = i => closed ? pts[(i + m) % m] : pts[min(m - 1, max(0, i))];
  for (let i = 0; i < (closed ? m : m - 1); i++) { const [a, b, d, e] = [g(i - 1), g(i), g(i + 1), g(i + 2)]; for (let k = 0; k < n; k++) { const t = k / n; out.push([0, 1].map(j => 0.5 * (2 * b[j] + (d[j] - a[j]) * t + (2 * a[j] - 5 * b[j] + 4 * d[j] - e[j]) * t * t + (3 * b[j] - a[j] - 3 * d[j] + e[j]) * t * t * t))); } }
  if (!closed) out.push(pts[m - 1]); return out;
}
// A line whose thickness varies along its length: the engraver's stroke.
function swell(pts, wf) {
  const A = [], B = [], n = pts.length;
  pts.forEach(([x, y], i) => { const a = pts[max(0, i - 1)], b = pts[min(n - 1, i + 1)], l = hypot(b[0] - a[0], b[1] - a[1]) || 1, w = max(0, wf(i / (n - 1), x, y)) / 2, nx = -(b[1] - a[1]) / l * w, ny = (b[0] - a[0]) / l * w; A.push([x + nx, y + ny]); B.push([x - nx, y - ny]); });
  return poly([...A, ...B.reverse()]);
}
const ray = (x, y, a, w, r, r0 = 0) => poly([[x + cos(a - w) * r0, y + sin(a - w) * r0], [x + cos(a - w) * r, y + sin(a - w) * r], [x + cos(a + w) * r, y + sin(a + w) * r], [x + cos(a + w) * r0, y + sin(a + w) * r0]]);
function halftone(c, box, col, dens, pitch = 2.3, ang = PI / 5) {
  const [x0, y0, x1, y1] = box, cx = (x0 + x1) / 2, cy = (y0 + y1) / 2, n = Math.ceil(hypot(x1 - x0, y1 - y0) / 2 / pitch), ca = cos(ang), sa = sin(ang), p = new Path2D();
  for (let i = -n; i <= n; i++) for (let j = -n; j <= n; j++) { const x = cx + (i * ca - j * sa) * pitch, y = cy + (i * sa + j * ca) * pitch; if (x < x0 || x > x1 || y < y0 || y > y1) continue; const d = dens(x, y); if (d <= 0.02) continue; const r = pitch * 0.72 * Math.sqrt(min(1, d)); p.moveTo(x + r, y); p.arc(x, y, r, 0, TAU); }
  fill(c, p, col);
}

// ---- Lettering --------------------------------------------------------------------------------------
const O = 'M4.4 0A4.4 5 0 1 0 4.4 10A4.4 5 0 1 0 4.4 0Z';
const GLYPH = {
  A: [8, 'M0 10L4 0L8 10M1.4 6.6H6.6'], B: [6.9, 'M0 4.8H4A2.4 2.4 0 0 0 4 0H0V10H4.3A2.6 2.6 0 0 0 4.3 4.8'], C: [7.6, 'M7.6 1.9A4.4 5 0 1 0 7.6 8.1'], D: [7.4, 'M0 0V10H2.6A4.8 5 0 0 0 2.6 0Z'],
  E: [6, 'M6 0H0V10H6M0 5H5'], F: [6, 'M6 0H0V10M0 5H5'], G: [8, 'M7.6 1.9A4.4 5 0 1 0 8 5.8H5'], H: [7, 'M0 0V10M7 0V10M0 5H7'], I: [0, 'M0 0V10'], J: [5, 'M5 0V7A2.5 3 0 0 1 0 7'], K: [6.8, 'M0 0V10M6.6 0L0 6.2M2.5 3.9L6.8 10'],
  L: [5.6, 'M0 0V10H5.6'], M: [9, 'M0 10V0L4.5 7L9 0V10'], N: [7.5, 'M0 10V0L7.5 10V0'], O: [8.8, O], P: [6.8, 'M0 10V0H4A2.8 2.8 0 0 1 4 5.6H0'], Q: [8.8, O + 'M5.6 7L8.8 10.8'], R: [7, 'M0 10V0H4A2.8 2.8 0 0 1 4 5.6H0M2.4 5.6L7 10'],
  S: [6.8, 'M6.4 1.6C5.6 .4 4.6 0 3.4 0C1.4 0 .2 1.1 .2 2.5C.2 5.8 6.8 4 6.8 7.4C6.8 9 5.4 10 3.4 10C1.9 10 .8 9.4 0 8.2'], T: [7.4, 'M0 0H7.4M3.7 0V10'], U: [7.2, 'M0 0V6.4A3.6 3.6 0 0 0 7.2 6.4V0'], V: [8, 'M0 0L4 10L8 0'], W: [11.2, 'M0 0L2.8 10L5.6 1L8.4 10L11.2 0'],
  X: [7.4, 'M0 0L7.4 10M7.4 0L0 10'], Y: [7.6, 'M0 0L3.8 5.2L7.6 0M3.8 5.2V10'], Z: [7, 'M0 0H7L0 10H7'],
  0: [6.6, 'M3.3 0C1 0 0 2 0 5C0 8 1 10 3.3 10C5.6 10 6.6 8 6.6 5C6.6 2 5.6 0 3.3 0Z'], 1: [2.4, 'M0 2L2.4 0V10'], 2: [6.4, 'M.2 2.4C.6 .8 1.7 0 3.2 0C5 0 6.2 1.1 6.2 2.8C6.2 5.2 0 7.4 0 10H6.4'], 3: [6.4, 'M.4 0H6L3 3.8C5.2 3.8 6.4 5 6.4 6.8C6.4 8.8 5 10 3 10C1.6 10 .6 9.4 0 8.2'],
  4: [7, 'M5 10V0L0 7H7'], 5: [6.4, 'M5.8 0H1L.5 4.4C1.2 3.8 2.1 3.6 3 3.6C5.1 3.6 6.4 4.9 6.4 6.8C6.4 8.8 5 10 3 10C1.6 10 .6 9.5 0 8.6'], 6: [6.4, 'M5.2 0C2 1.6 0 4 0 6.8C0 8.8 1.3 10 3.2 10C5.1 10 6.4 8.8 6.4 6.9C6.4 5.1 5.1 4 3.4 4C1.9 4 .6 4.8 .1 6.2'], 7: [6.2, 'M0 0H6.2L2 10'],
  8: [6.4, 'M3.2 4.6C1.6 4.6 .5 3.7 .5 2.3C.5 .9 1.6 0 3.2 0C4.8 0 5.9 .9 5.9 2.3C5.9 3.7 4.8 4.6 3.2 4.6C1.3 4.6 0 5.7 0 7.3C0 8.9 1.3 10 3.2 10C5.1 10 6.4 8.9 6.4 7.3C6.4 5.7 5.1 4.6 3.2 4.6Z'], 9: [6.4, 'M1.2 10C4.4 8.4 6.4 6 6.4 3.2C6.4 1.2 5.1 0 3.2 0C1.3 0 0 1.2 0 3.1C0 4.9 1.3 6 3 6C4.5 6 5.8 5.2 6.3 3.8'],
  '.': [0, 'M0 9.9V10'], '+': [6, 'M0 5H6M3 2V8'], '-': [4, 'M0 5H4'], ' ': [3.6, ''],
};
function layout(str, track) { let x = 0; const o = []; for (const ch of str.toUpperCase()) { const g = GLYPH[ch] || GLYPH[' ']; o.push([x, g]); x += g[0] + track; } return { items: o, w: x - track }; }
// size = cap height in mm. arc {x, y, r, a (centre angle), inside}: baseline on radius r, letters standing outwards, or inwards if inside.
function textPath(str, x, y, { size = 6, align = 0.5, track = 2.6, arc, rot = 0, warp } = {}) {
  const out = new Path2D(), s = size / 10, { items, w } = layout(str, track);
  for (const [gx, [gw, d]] of items) {
    if (!d) continue;
    const m = new DOMMatrix(), mid = (gx + gw / 2 - w * align) * s;
    if (arc) { const dir = arc.inside ? 1 : -1, a = arc.a + dir * mid / (arc.r + (arc.inside ? -size / 2 : size / 2)); m.translateSelf(arc.x + cos(a) * arc.r, arc.y + sin(a) * arc.r).rotateSelf((a + dir * PI / 2) * 180 / PI).scaleSelf(s, -s).translateSelf(-gw / 2, -10); }
    else { const k = warp ? warp(mid / (w * s)) : { y: 0, k: 1 }; m.translateSelf(x, y).rotateSelf(rot * 180 / PI).translateSelf(mid, k.y * size).scaleSelf(s, -s * k.k).translateSelf(-gw / 2, -10); }
    out.addPath(new Path2D(d), m);
  }
  return out;
}
const text = (c, str, x, y, col, o = {}) => stroke(c, textPath(str, x, y, o), col, (o.lw ?? 0.16) * (o.size ?? 6));

// The marquee title: heavy cut letters, taller towards the ends like a hull seen from below, engraved inline.
function title(c, x, y, size, { bow = 0.3, track = 5.6, face = INK.coral } = {}) {
  const warp = t => ({ y: -bow * 2.2 * t * t, k: 1 + bow * 4 * t * t }), p = textPath('UNDERTOW', x, y, { size, track, warp });
  c.save(); c.lineCap = 'butt'; c.lineJoin = 'miter'; c.miterLimit = 3;
  c.save(); c.translate(size * 0.05, -size * 0.07); stroke(c, p, INK.deep, size * 0.42); c.restore();
  stroke(c, p, INK.deep, size * 0.42); stroke(c, p, INK.bone, size * 0.345); stroke(c, p, INK.rust, size * 0.265);
  c.save(); c.translate(-size * 0.010, size * 0.014); stroke(c, p, face, size * 0.235); c.restore();
  stroke(c, p, INK.bone, size * 0.028); c.restore();
}

// ---- The leviathan: an anglerfish seen head on. Origin between the eyes, eyes at x = +-65 ---------------
const MAW = { x: 0, y: -235, rx: 97, ry: 90 };
function leviathan(c, { lure = [-2, -295], seed = 7 } = {}) {
  const R = rng(seed), mirror = h => [...h, ...h.slice(1, -1).reverse().map(([x, y]) => [-x, y])];
  const mawAt = (a, k = 1, wob = 1) => { const q = 1 + 0.035 * sin(5 * a + 1) * wob; return [MAW.x + cos(a) * MAW.rx * k * q, MAW.y + sin(a) * MAW.ry * k * q]; };
  const head = spline(mirror([[0, 62], [34, 78], [72, 72], [112, 42], [134, -6], [142, -70], [147, -140], [150, -205], [139, -270], [104, -327], [52, -352], [0, -357]]));
  for (const s of [-1, 1]) {   // spined fins behind the head
    const root = [s * 128, -120], n = 8, tips = [];
    for (let i = 0; i <= n; i++) { const a = lerp(0.95, -0.85, i / n), r = 88 - 22 * abs(i / n - 0.35); tips.push([root[0] + s * cos(a) * r, root[1] + sin(a) * r]); }
    const web = [root]; tips.forEach((t, i) => { web.push(t); if (i < n) { const u = tips[i + 1]; web.push([lerp((t[0] + u[0]) / 2, root[0], 0.2), lerp((t[1] + u[1]) / 2, root[1], 0.2)]); } });
    fill(c, poly(web), INK.sea); clip(c, poly(web), () => halftone(c, [root[0] - 100, root[1] - 100, root[0] + 100, root[1] + 100], INK.deep, (x, y) => 0.62 - hypot(x - root[0], y - root[1]) / 125));
    for (const t of tips) fill(c, swell([root, [lerp(root[0], t[0], 0.5), lerp(root[1], t[1], 0.5) + 1.5], t], u => 3.6 * (1 - u) + 0.5), INK.bone);
    stroke(c, poly(web), INK.deep, 1.5);
  }
  const H = poly(head);
  fill(c, H, INK.petrol);
  clip(c, H, () => {
    halftone(c, [-160, -365, 160, 90], INK.sea, (x, y) => 1.05 - hypot(x, y + 235) / 190 + (abs(x) < 100 && y > -60 ? 0.10 : 0), 2.5);   // lit by the lure
    // engraved contours wrapping the skull: they follow the maw, then part around the eyes
    for (let i = 0; i < 34; i++) {
      const k = 1.17 + i * 0.066, pts = [];
      for (let j = 0; j <= 150; j++) { const a = j / 150 * TAU - PI / 2; let [x, y] = mawAt(a, k, exp(-i / 6)); for (const s of [-1, 1]) { const dx = x - s * 65, dy = y, d = hypot(dx, dy), push = 25 * exp(-d / 40); if (d > 0.1) { x += dx / d * push; y += dy / d * push; } } pts.push([x, y]); }
      fill(c, swell(pts, (t, x, y) => (0.25 + 1.15 * sm((hypot(x, y + 235) - 95) / 170)) * (0.72 + 0.28 * sin(i * 1.7 + t * 46))), INK.deep);
    }
    for (let i = 0; i < 90; i++) { const [x, y] = mawAt(R() * TAU, 1.22 + R() * 1.7), r = 0.7 + 2.1 * R() ** 2; if (min(hypot(x - 65, y), hypot(x + 65, y)) < 52) continue; fill(c, disc(x, y, r + 0.7), INK.deep); fill(c, disc(x, y, r), i % 4 ? INK.kelp : INK.bone); }
  });
  stroke(c, H, INK.deep, 2.6);
  for (const s of [-1, 1]) {
    const x = s * 65;
    for (let i = 0; i < 7; i++) { const a = PI / 2 - s * (0.2 + i * 0.27), r1 = 60 + 9 * sin(i * 0.9 + 0.5); fill(c, poly([[x + cos(a - 0.1) * 47, sin(a - 0.1) * 47], [x + cos(a) * r1, sin(a) * r1], [x + cos(a + 0.1) * 47, sin(a + 0.1) * 47]]), INK.bone); }   // brow spines
    fill(c, disc(x, 0, 48), INK.deep); fill(c, annulus(x, 0, 42.5, 45.8), INK.brass); fill(c, disc(x, 0, 41), INK.coral);
    for (let i = 0; i < 48; i++) fill(c, poly([[x + cos(i / 48 * TAU - 0.03) * (i % 2 ? 40.4 : 36), sin(i / 48 * TAU - 0.03) * (i % 2 ? 40.4 : 36)], [x + cos(i / 48 * TAU) * 24, sin(i / 48 * TAU) * 24], [x + cos(i / 48 * TAU + 0.03) * (i % 2 ? 40.4 : 36), sin(i / 48 * TAU + 0.03) * (i % 2 ? 40.4 : 36)]]), INK.rust);
    fill(c, annulus(x, 0, 31, 33), INK.bone); fill(c, disc(x, 0, 30), INK.deep); fill(c, disc(x - 8, 9, 6), INK.bone);
  }
  // lips and throat
  const ringP = (k, w) => poly(Array.from({ length: 120 }, (_, i) => mawAt(i / 120 * TAU, k, w)));
  fill(c, ringP(1.15), INK.deep); fill(c, ringP(1.125), INK.coral);
  for (let i = 0; i < 88; i++) { const a = i / 88 * TAU + 0.03 * sin(i * 5); fill(c, swell([mawAt(a, 1.02), mawAt(a + 0.012, 1.08), mawAt(a, 1.12)], t => 2.0 * t), INK.rust); }
  const T = ringP(1.0), [lx, ly] = lure; fill(c, T, INK.deep);
  clip(c, T, () => {
    for (let i = 0; i < 40; i++) fill(c, ray(lx, ly, i / 40 * TAU + 0.04, i % 2 ? 0.020 : 0.042, 260), i % 2 ? INK.sea : INK.petrol);
    halftone(c, [-110, -335, 110, -140], INK.brass, (x, y) => 0.95 - hypot(x - lx, y - ly) / 64, 2.1, 0.3);
    for (let k = 0; k < 5; k++) { const y = -168 + k * 9, w = 52 - k * 9; stroke(c, poly(spline([[-w, y - 8], [0, y + 9], [w, y - 8]], false), false), INK.petrol, 2.4 - k * 0.35); }
  });
  // teeth: long glassy needles, never over the lure
  const tooth = (a, len, w) => {
    const b = mawAt(a, 1.035), g = [MAW.x - b[0], MAW.y - b[1]], l = hypot(...g), u = [g[0] / l, g[1] / l], v = [-u[1], u[0]], tip = [b[0] + u[0] * len, b[1] + u[1] * len], bend = (R() - 0.5) * len * 0.16;
    const out = swell(spline([b, [lerp(b[0], tip[0], 0.55) + v[0] * bend, lerp(b[1], tip[1], 0.55) + v[1] * bend], tip], false), t => w * (1 - t) ** 0.8 + 0.2);
    stroke(c, out, INK.deep, 2.0); fill(c, out, INK.bone);
    clip(c, out, () => { for (let i = 0; i < 9; i++) { const p = t => [lerp(b[0], tip[0], t), lerp(b[1], tip[1], t)], q = p(i / 9), r = p(i / 9 + 0.05); fill(c, swell([[q[0] + v[0] * w * 0.6, q[1] + v[1] * w * 0.6], [r[0] + v[0] * w * 0.05, r[1] + v[1] * w * 0.05]], t => 0.8 * (1 - t)), INK.brass); } });
  };
  for (let i = 0; i < 15; i++) { const t = i / 14, big = i % 3 === 1; tooth(lerp(PI - 0.22, 0.22, t), (big ? 58 : 30) * (0.8 + 0.4 * R()) * (0.62 + 0.38 * sin(PI * t)), big ? 10.5 : 7.5); }
  for (let i = 0; i < 14; i++) { const a = lerp(-PI + 0.12, -0.12, i / 13), near = abs(cos(a)) < 0.42, big = i % 3 !== 1; tooth(a, (near ? 11 : big ? 60 : 34) * (0.85 + 0.3 * R()), near ? 7 : big ? 11 : 8); }
  // illicium: the fishing line, from the brow down to the lamp
  const line = spline([[0, 58], [15, 20], [-9, -40], [-15, -105], [13, -170], [17, -225], [lx + 3, ly + 25]], false, 20);
  stroke(c, swell(line, t => 7.4 - 3 * t), INK.deep, 1.4); fill(c, swell(line, t => 5.6 - 3 * t), INK.brass);
  for (let i = 6; i < line.length - 3; i += 5) fill(c, disc(...line[i], 0.95), INK.bone);
}

// ---- The diver. Origin at the helmet, 150 mm tall at scale 1, lamp in the raised hand ----------------------
function diver(c) {
  const suit = INK.brass, shade = INK.rust, line = INK.deep, part = (p, col) => { fill(c, p, col); stroke(c, p, line, 1.7); };
  const limb = (pts, w0, w1) => { const p = swell(spline(pts, false), t => lerp(w0, w1, t)); part(p, suit); clip(c, p, () => { const s = spline(pts, false, 4); for (let i = 1; i < s.length - 1; i++) { const [x, y] = s[i], [u, v] = s[i + 1], l = hypot(u - x, v - y) || 1, nx = -(v - y) / l, ny = (u - x) / l; fill(c, swell([[x + nx * 9, y + ny * 9], [x + nx, y + ny - 0.8]], t => 1.7 * (1 - t)), shade); } }); };
  limb([[-10, -78], [-15, -98], [-13, -122]], 19, 14); limb([[10, -78], [18, -96], [15, -120]], 19, 14);
  for (const [x, y, s] of [[-15, -126, -1], [17, -124, 1]]) { part(poly(spline([[x - 7, y + 8], [x + 7, y + 8], [x + 8, y - 1], [x + 8 + s * 6, y - 5], [x + s * 6, y - 9], [x - 8, y - 8]], true, 6)), INK.bone); fill(c, poly([[x - 9 + s * 3, y - 6], [x + 9 + s * 4, y - 6], [x + 9 + s * 4, y - 10], [x - 9 + s * 3, y - 10]]), line); }
  const torso = poly(spline([[-22, -26], [22, -26], [24, -50], [20, -82], [0, -88], [-20, -82], [-24, -50]], true, 8)); part(torso, suit);
  clip(c, torso, () => { for (let i = 0; i < 17; i++) fill(c, swell([[25, -30 - i * 3.6], [6 + 4 * sin(i), -32 - i * 3.6]], t => 2.1 * (1 - t)), shade); });
  limb([[-21, -32], [-36, -50], [-38, -72]], 15, 11); limb([[21, -32], [40, -40], [51, -17]], 15, 11);
  part(disc(-38, -77, 6.4), INK.bone); part(disc(53, -12, 6.4), INK.bone);
  part(poly([[-40.5, -80], [-36, -80], [-34.5, -104], [-31, -108], [-33, -115], [-36, -111], [-39, -111], [-41, -115], [-43.5, -108], [-40, -104]]), INK.kelp);   // wrench
  part(poly([[-22, -70], [22, -70], [21, -78], [-21, -78]]), INK.deep); for (const x of [-14, 0, 14]) fill(c, poly([[x - 4, -71.5], [x + 4, -71.5], [x + 4, -76.5], [x - 4, -76.5]]), INK.bone);
  part(poly(spline([[-11, -42], [11, -42], [9, -60], [0, -65], [-9, -60]], true, 5)), INK.bone); text(c, 'U', 0, -57.5, line, { size: 9, lw: 0.17 });
  part(poly(spline([[-20, -15], [20, -15], [29, -31], [16, -39], [0, -41], [-16, -39], [-29, -31]], true, 8)), INK.bone);   // corselet
  for (const [x, y] of [[-21, -29], [-12, -35], [0, -37], [12, -35], [21, -29]]) fill(c, disc(x, y, 1.7), line);
  part(disc(0, 0, 22.5), INK.bone);   // helmet
  clip(c, disc(0, 0, 22.5), () => { for (let i = 0; i < 15; i++) { const a = -0.95 + i * 0.13; fill(c, swell([[cos(a) * 23, sin(a) * 23], [cos(a) * 14.5, sin(a) * 14.5 - 1]], t => 2.2 * (1 - t)), INK.brass); } });
  part(poly([[-19, -14], [19, -14], [20, -20], [-20, -20]]), INK.brass); for (let i = -3; i <= 3; i++) fill(c, disc(i * 5.4, -17, 1.1), line);
  part(disc(0, 1, 13.4), INK.brass); for (let i = 0; i < 8; i++) { const a = (i + 0.5) / 8 * TAU; fill(c, disc(cos(a) * 11.7, 1 + sin(a) * 11.7, 1.0), line); }
  part(disc(0, 1, 9.6), INK.petrol); fill(c, poly(spline([[-6, 4], [-2, 8], [1, 8], [-5, -1]], true, 6)), INK.kelp);
  for (const x of [-4.6, 0, 4.6]) stroke(c, poly([[x, -7.6 + abs(x) * 0.35], [x, 9.6 - abs(x) * 0.35]], false), INK.bone, 1.1);
  for (const s of [-1, 1]) part(poly(spline([[s * 20, 6], [s * 26, 5], [s * 26, -5], [s * 20, -6]], true, 5)), INK.brass);
  part(poly([[-4, 21.5], [4, 21.5], [4.6, 28], [-4.6, 28]]), INK.brass);
  part(poly([[47, 0], [59, 0], [58, 17], [48, 17]]), INK.coral); part(poly([[49.5, 3], [56.5, 3], [56, 14], [50, 14]]), INK.bone); stroke(c, poly(spline([[48, 17], [53, 24], [58, 17]], false), false), line, 1.6); stroke(c, poly([[53, -6], [53, 0]], false), line, 2);   // lamp
}

// ---- Shared motifs ---------------------------------------------------------------------------------------
// Whirlpool arms: logarithmic spirals from r0 outwards, width proportional to radius.
function vortex(c, x, y, r0, r1, arms, b = 0.62, phase = 0) {
  for (const { a, w, col, from = r0, to = r1 } of arms) {
    const n = 170, pts = []; for (let i = 0; i <= n; i++) { const r = from * (to / from) ** (i / n), q = a + phase + Math.log(r / r0) / b; pts.push([x + cos(q) * r, y + sin(q) * r]); }
    fill(c, swell(pts, (t, px, py) => w * hypot(px - x, py - y) * min(1, t * 9 + 0.15) * min(1, (1 - t) * 7)), col);
  }
}
function scales(c, [x0, y0, x1, y1], r, inks = [INK.petrol, INK.kelp, INK.petrol, INK.bone, INK.petrol]) {
  let row = 0;
  for (let y = y1; y > y0 - r; y -= r * 0.5, row++) for (let x = x0 - r + (row % 2 ? r : 0); x < x1 + r; x += 2 * r) inks.forEach((k, i) => { const p = disc(x, y, r * (1 - i * 0.19)); fill(c, p, k); if (!i) stroke(c, p, INK.deep, r * 0.07); });
}
function waveBand(c, x0, x1, y, amp, len, h, col, phase = 0) {
  const p = []; for (let x = x0; x <= x1 + 0.1; x += 2) { const t = ((x + phase) / len % 1 + 1) % 1; p.push([x, y + amp * (t < 0.62 ? sm(t / 0.62) : 1 - sm((t - 0.62) / 0.38))]); } p.push([x1, y - h], [x0, y - h]); fill(c, poly(p), col);
}
function bubbles(c, x, y, h, n, seed, col = INK.bone) { const R = rng(seed); for (let i = 0; i < n; i++) { const t = i / n, r = 1 + 2.6 * R(), px = x + sin(t * 7 + seed) * 6 + (R() - 0.5) * 9; stroke(c, disc(px, y + t * h, r), col, 0.75); fill(c, disc(px - r * 0.3, y + t * h + r * 0.35, r * 0.2), col); } }
function frond(c, x, y, h, lean, seed, cols = [INK.sea, INK.deep]) {   // kelp
  const R = rng(seed), stem = spline([[x, y], [x + lean * 0.5 + 6, y + h * 0.33], [x + lean * 0.3 - 6, y + h * 0.66], [x + lean, y + h]], false, 16);
  for (let i = 3; i < stem.length - 1; i += 3) { const [sx, sy] = stem[i], s = i % 2 ? 1 : -1, l = (15 + 9 * R()) * (1 - 0.45 * i / stem.length), a = PI / 2 - s * (0.75 + 0.2 * R()), t = [sx + cos(a) * l, sy + sin(a) * l], m = [(sx + t[0]) / 2 + s * 1.5, (sy + t[1]) / 2 - 1.5], p = swell(spline([[sx, sy], m, t], false), q => 6.6 * sin(PI * min(1, q * 0.92 + 0.06))); fill(c, p, cols[0]); stroke(c, p, cols[1], 0.7); stroke(c, poly([[sx, sy], m, t], false), cols[1], 0.5); }
  fill(c, swell(stem, t => 2.8 * (1 - t) + 0.6), cols[1]);
}
function ship(c) {   // salvage tender, side view, waterline at y = 0, about 150 wide
  const D = INK.deep, part = (p, k) => { fill(c, p, k); stroke(c, p, D, 1.2); }, ln = (pts, k, w) => stroke(c, poly(pts, false), k, w);
  for (let i = 0; i < 3; i++) ln(spline([[-3, 47 + i], [-10 - i * 4, 55 + i * 2], [-26 - i * 9, 56 + i * 6], [-46 - i * 12, 62 + i * 5]], false), D, 1.5 - i * 0.35);   // smoke
  const hull = poly([...spline([[-74, 22], [-40, 15], [10, 13], [52, 17], [82, 29]], false), [70, -4], [-66, -4]]); part(hull, INK.petrol);
  clip(c, hull, () => { fill(c, poly([[-90, 3], [90, 3], [90, -6], [-90, -6]]), INK.coral); for (let i = 0; i < 9; i++) ln([[-80, 6 + i * 2.3], [90, 6 + i * 2.3 + (i > 3 ? 1.5 : 0)]], D, 0.45); });
  for (let i = 0; i < 6; i++) fill(c, disc(-44 + i * 15, 9.4, 1.9), INK.bone);
  part(poly([[-52, 16], [-14, 14], [-14, 31], [-50, 31]]), INK.bone); part(poly([[-46, 31], [-22, 31], [-23, 43], [-45, 43]]), INK.bone); for (const x of [-42, -34.5, -27]) fill(c, poly([[x - 2.3, 34.5], [x + 2.3, 34.5], [x + 2.3, 39.5], [x - 2.3, 39.5]]), D);
  for (const x of [-44, -33, -22]) fill(c, disc(x, 23, 2.2), D);
  part(poly([[-9, 14], [3, 14], [1, 45], [-7, 45]]), INK.coral); fill(c, poly([[-7.4, 36], [1.4, 36], [1.2, 41], [-7.2, 41]]), INK.bone);
  ln([[26, 14], [26, 58]], D, 3.4); ln([[26, 14], [26, 58]], INK.brass, 1.7); ln([[27, 20], [78, 52]], D, 3.2); ln([[27, 20], [78, 52]], INK.brass, 1.5);   // derrick
  for (const k of [0.4, 0.7, 1]) ln([[26, 57], [lerp(27, 78, k), lerp(20, 52, k)]], D, 0.6); ln([[78, 52], [78, 4]], D, 0.8);
  ln([[-34, 43], [-34, 56]], D, 1); fill(c, poly([[-34, 56], [-22, 53], [-34, 49.5]]), INK.coral);
}
const keyline = (c, p, a = 2.6, b = 1.2) => { stroke(c, p, INK.deep, a * 2); stroke(c, p, INK.bone, b * 2); };
const arrowPts = ({ x, y, r, dir }) => [[1.25, 0], [-0.75, 0.95], [-0.35, 0], [-0.75, -0.95]].map(([u, v]) => [x + (u * cos(dir) - v * sin(dir)) * r, y + (u * sin(dir) + v * cos(dir)) * r]);
const mm = o => ({ ...o, x: o.x * 1000, y: o.y * 1000, r: (o.r ?? 0) * 1000 });
const lamp = (c, x, y, k = 1) => { for (const [r, col] of [[25, INK.deep], [22, INK.coral], [17, INK.bone], [12, '#fff6e2']]) fill(c, disc(x, y, r * k), col); for (let i = 0; i < 24; i++) { const a = i / 24 * TAU, r = i % 2 ? 33 : 40; stroke(c, poly([[x + cos(a) * 28 * k, y + sin(a) * 28 * k], [x + cos(a) * r * k, y + sin(a) * r * k]], false), INK.bone, 1.4 * k); } };
const hose = (c, pts, k = 1) => { const h = spline(pts, false, 20); stroke(c, poly(h, false), INK.deep, 8 * k); stroke(c, poly(h, false), INK.coral, 5 * k); for (let i = 0; i < h.length; i += 3) fill(c, disc(...h[i], 1.2 * k), INK.rust); };

// ---- Playfield ----------------------------------------------------------------------------------------------
export function paintPlayfield(canvas) {
  const c = begin(canvas, W, L, -W / 2, 0), at = Object.fromEntries(INSERTS.map(i => [i.key, mm(i)])), DIAL = { x: CX, y: 260 };
  // the printed area: everything left of the shooter lane, inside a margin of bare varnished maple
  const sea = new Path2D(); sea.moveTo(-243, 2); sea.lineTo(-243, 807); sea.arc(0, 807, 243, PI, 0.13, true); sea.lineTo(199, 780); sea.lineTo(199, 2); sea.closePath();
  clip(c, sea, () => {
    // whirlpool: wood shows between the inked arms
    const arms = [], n = 7;
    for (let i = 0; i < n; i++) { const a = i / n * TAU; arms.push({ a, w: 0.33, col: INK.petrol }, { a: a - 0.27, w: 0.060, col: INK.kelp, from: 120 }, { a: a + 0.245, w: 0.022, col: INK.deep, from: 130 }, { a: a + 0.33, w: 0.012, col: i % 2 ? INK.brass : INK.coral, from: 150 }); }
    vortex(c, DIAL.x, DIAL.y, 100, 960, arms, 0.62, 0.5);
    for (let i = 0; i < n; i++) for (let k = 0; k < 5; k++) vortex(c, DIAL.x, DIAL.y, 100, 960, [{ a: i / n * TAU + 0.02 + (k - 2) * 0.052, w: 0.007 + 0.003 * (k % 2), col: k > 2 ? INK.deep : INK.sea, from: 118 + 31 * ((i * 3 + k * 2) % 5), to: 560 + 90 * ((i + k) % 4) }], 0.62, 0.5);
    halftone(c, [-243, 0, 199, 420], INK.deep, (x, y) => 0.55 - hypot(x - DIAL.x, y - DIAL.y) / 330 - 0.12 * sin(x * 0.05), 2.6);
  });
  // the surface: sun, swell and the salvage tender riding above the top lanes
  const crown = new Path2D(); crown.arc(0, 807, 243, 0.42, PI - 0.42); crown.closePath();
  clip(c, crown, () => {
    c.save(); c.globalCompositeOperation = 'destination-out'; c.fillRect(-260, 924, 520, 150); c.restore();   // the sky is bare wood
    const s = [CX - 40, 965]; for (let i = 0; i < 44; i++) fill(c, ray(...s, i / 44 * TAU, i % 2 ? 0.018 : 0.034, 330, 58), i % 2 ? INK.brass : INK.coral);
    fill(c, disc(...s, 50), INK.coral); clip(c, disc(...s, 50), () => { for (let i = 0; i < 12; i++) { const y = 962 - i * 4.4; fill(c, poly([[-200, y], [200, y], [200, y - 1.4 - i * 0.16], [-200, y - 1.4 - i * 0.16]]), INK.bone); } }); stroke(c, disc(...s, 50), INK.deep, 1.4); stroke(c, disc(...s, 53.5), INK.coral, 1);
    waveBand(c, -260, 260, 934, 8, 46, 60, INK.kelp, 10); place(c, CX + 24, 934, 1.12, -0.03, () => ship(c));
  });
  clip(c, sea, () => {
    for (const [y, k, ph, a, l] of [[926, INK.sea, 0, 9, 40], [917, INK.bone, 14, 7, 36], [914.4, INK.petrol, 14, 7, 36], [905, INK.kelp, 30, 6, 32], [902.4, INK.deep, 30, 6, 32]]) waveBand(c, -260, 260, y, a, l, y - 880, k, ph);
    halftone(c, [-240, 828, 240, 884], INK.deep, (x, y) => (y - 830) / 38, 2.4);   // the swell dissolves into the lanes
    // leviathan: the two upper bumpers are its eyes, the multiball lamp is its lure
    const fx = CX + 2, fy = BUMPERS[0].y * 1000; place(c, fx, fy, 1, 0, () => leviathan(c, { lure: [at.multiball.x - fx, at.multiball.y - fy] }));
  });

  // depth gauge around the multiplier lamps
  {
    const { x, y } = DIAL;
    for (const [r, k] of [[113, INK.deep], [110.5, INK.brass], [107, INK.deep], [105, INK.bone], [75, INK.deep], [73, INK.petrol]]) fill(c, disc(x, y, r), k);
    for (let i = 0; i < 100; i++) { const a = -PI / 2 + (i + 0.5) / 100 * TAU, five = i % 5 === 0; if (a > PI * 0.2 && a < PI * 0.8) continue; stroke(c, poly([[x + cos(a) * (five ? 98 : 100.4), y + sin(a) * (five ? 98 : 100.4)], [x + cos(a) * 103.4, y + sin(a) * 103.4]], false), INK.deep, five ? 1.3 : 0.6); }
    ['10', '20', '30', '40', '50', '60'].forEach((s, i) => text(c, s, 0, 0, INK.deep, { size: 7, lw: 0.17, arc: { x, y, r: 94.5, a: PI + 0.60 + i * (PI - 1.2) / 5, inside: true } }));
    text(c, 'FATHOMS', 0, 0, INK.rust, { size: 4.4, track: 4, lw: 0.17, arc: { x, y, r: 82.5, a: -PI / 2, inside: true } });
    clip(c, disc(x, y, 73), () => {
      halftone(c, [x - 74, y - 74, x + 74, y + 74], INK.sea, (px, py) => 0.95 - hypot(px - x - 34, py - y - 12) / 82, 2.2);
      for (let i = 0; i < 26; i++) fill(c, ray(x + 31, y + 30, i / 26 * TAU, 0.045, 150), i % 2 ? INK.sea : INK.kelp);
      halftone(c, [x - 74, y - 74, x + 74, y + 74], INK.petrol, (px, py) => hypot(px - x - 31, py - y - 30) / 62 - 0.25, 2.2);
      waveBand(c, x - 80, x + 80, y - 55, 5, 27, 40, INK.deep, 6); frond(c, x - 48, y - 62, 62, -6, 3); frond(c, x + 50, y - 62, 44, 8, 5);
      hose(c, [[x - 4, y + 44], [x - 13, y + 56], [x - 2, y + 78]], 0.55);
      place(c, x - 4, y + 25, 0.60, 0.03, () => diver(c)); bubbles(c, x - 32, y + 22, 30, 6, 4);
    });
    stroke(c, disc(x, y, 74), INK.brass, 1.6);
    for (let i = 2; i <= 6; i++) { const p = at[`mult${i}`]; text(c, `${i}X`, 0, 0, INK.bone, { size: 6.2, lw: 0.2, arc: { x, y, r: 64.5, a: atan2(p.y - y, p.x - x) } }); }
  }

  // lamp surrounds
  for (const i of INSERTS) { const n = mm(i); if (i.key !== 'multiball') keyline(c, i.shape === 'circle' ? disc(n.x, n.y, n.r) : poly(arrowPts(n))); }
  { const n = at.multiball; fill(c, disc(n.x, n.y, 33), INK.deep); stroke(c, disc(n.x, n.y, 32), INK.coral, 1); keyline(c, disc(n.x, n.y, n.r), 2.8, 1.4); text(c, 'MULTIBALL', 0, 0, INK.bone, { size: 4.4, track: 3.2, lw: 0.19, arc: { x: n.x, y: n.y, r: 24.6, a: PI / 2 } }); text(c, 'BREACH', 0, 0, INK.bone, { size: 4.4, track: 3.2, lw: 0.19, arc: { x: n.x, y: n.y, r: 29.2, a: -PI / 2, inside: true } }); }
  // small enamel plates keep labels crisp over the artwork
  const tag = (s, x, y, { size = 5, rot = 0, col = INK.bone, ink = INK.deep, pad = 2.4, track = 3 } = {}) => { const hw = layout(s, track).w * size / 20 + pad + 0.8, h = size / 2 + pad; place(c, x, y, 1, rot, () => { const p = new Path2D(); p.roundRect(-hw, -h, 2 * hw, 2 * h, h * 0.55); fill(c, p, ink); stroke(c, p, col, 0.7); text(c, s, 0, -size / 2, col, { size, track, lw: 0.17 }); }); };
  ['S', 'E', 'A'].forEach((s, i) => tag(s, at[`top${i}`].x, at[`top${i}`].y - 17.5, { size: 7.5, pad: 2.6 }));
  DROPS.forEach((d, i) => tag('LLUH'[i], at[`drop${i}`].x + 17, at[`drop${i}`].y, { size: 7, pad: 2.2, ink: INK.rust }));   // reads HULL from the top down
  tag('ORBIT', at.orbit.x + 1, at.orbit.y + 22, { size: 4, pad: 1.7 }); tag('RAMP', at.ramp.x, at.ramp.y - 19, { size: 5.4 });
  for (const k of ['outL', 'outR']) tag('SPECIAL', at[k].x, at[k].y - 34, { size: 4.6, rot: PI / 2, ink: INK.rust });
  { const n = at.shootAgain; fill(c, disc(n.x, n.y, 27), INK.deep); stroke(c, disc(n.x, n.y, 26), INK.brass, 1.1); keyline(c, disc(n.x, n.y, n.r)); text(c, 'DIVE AGAIN', 0, 0, INK.bone, { size: 4.6, track: 3, lw: 0.18, arc: { x: n.x, y: n.y, r: 18, a: PI / 2 } }); }

  // bare wood under the rollover wires, with keylines
  for (const r of ROLLOVERS.map(mm)) { const p = new Path2D(), q = new Path2D(); q.roundRect(r.x - 8.6, r.y - 25.6, 17.2, 51.2, 8.6); fill(c, q, INK.bone); p.roundRect(r.x - 7, r.y - 24, 14, 48, 7); c.save(); c.globalCompositeOperation = 'destination-out'; c.fill(p); c.restore(); stroke(c, p, INK.deep, 1.3); stroke(c, q, INK.deep, 0.9); }
  for (const s of SLINGS) { const p = poly(s.v.map(([x, y]) => [x * 1000, y * 1000])); stroke(c, p, INK.deep, 11); stroke(c, p, INK.bone, 8); fill(c, p, INK.coral); }
  { // chevrons under the clear ramp
    const x = (RAMP.mouth.a[0] + RAMP.mouth.b[0]) * 500, y = RAMP.mouth.a[1] * 1000, p = poly([[x - 28, y], [x + 28, y], [x + 40, y + 124], [x + 19, y + 156], [x - 3, y + 124]]); fill(c, p, INK.deep);
    clip(c, p, () => { for (let i = 0; i < 9; i++) { const q = x + i * 2.4, yy = y + 6 + i * 16; fill(c, poly([[q - 20, yy], [q, yy + 14], [q + 20, yy], [q + 20, yy + 7], [q, yy + 21], [q - 20, yy + 7]]), i % 2 ? INK.kelp : INK.coral); } });
  }
  stroke(c, sea, INK.deep, 2.4); stroke(c, sea, INK.bone, 0.8);
  { // shooter lane: bare wood with stencilled arrows and a power scale by the plunger
    const x = 231; for (let i = 0; i < 9; i++) { const y = 262 + i * 54; fill(c, poly([[x - 9, y], [x, y + 11], [x + 9, y], [x + 9, y + 6], [x, y + 17], [x - 9, y + 6]]), i % 3 === 2 ? INK.coral : INK.petrol); }
    text(c, 'DESCEND', x + 4, 206, INK.petrol, { size: 8, rot: PI / 2, track: 4, lw: 0.15 }); for (let i = 0; i <= 10; i++) stroke(c, poly([[x - 15, 126 + i * 3], [x - 15 + (i % 5 ? 4 : 8), 126 + i * 3]], false), INK.deep, 0.7);
  }
}

// ---- Plastics: slings and corner covers, painted in playfield coordinates -------------------------------------
export function paintPlastics(canvas) {
  const c = begin(canvas, W, L, -W / 2, 0); c.fillStyle = INK.petrol; c.fillRect(-W / 2, 0, W, L);
  for (const b of [[-257, 860, -50, 1067], [50, 860, 257, 1067]]) { c.save(); c.beginPath(); c.rect(b[0], b[1], 207, 207); c.clip(); scales(c, b, 13); fill(c, disc(0, 807, 273), INK.coral); stroke(c, disc(0, 807, 273), INK.deep, 1.4); stroke(c, disc(0, 807, 270.4), INK.bone, 1.2); c.restore(); }
  for (const s of SLINGS) {
    const v = s.v.map(([x, y]) => [x * 1000, y * 1000]), P = poly(v), sx = s.id === 'slingL' ? 1 : -1, g = [0, 1].map(j => (v[0][j] + v[1][j] + v[2][j]) / 3), o = v[1];
    stroke(c, P, INK.coral, 40); stroke(c, P, INK.deep, 7.4); stroke(c, P, INK.bone, 5.2); fill(c, P, INK.petrol);
    clip(c, P, () => {
      for (let i = 0; i < 26; i++) fill(c, ray(...o, PI / 2 - sx * (i / 25 * 2.3), 0.021, 170), i % 2 ? INK.sea : INK.kelp);
      halftone(c, [g[0] - 60, g[1] - 80, g[0] + 60, g[1] + 90], INK.deep, (x, y) => hypot(x - o[0], y - o[1]) / 95 - 0.25, 1.9);
    });
    place(c, g[0] - sx * 3, g[1] - 8, 0.62, sx * -0.12, () => {   // anchor and line
      const fl = q => poly([[q * 37, -8], [q * 30, 10], [q * 20, -5]]), parts = [annulus(0, 40, 4, 8), poly([[-3, 32], [3, 32], [4, -24], [-4, -24]]), poly([[-17, 22], [17, 22], [17, 27], [-17, 27]]), swell(spline([[-30, -2], [-24, -20], [0, -31], [24, -20], [30, -2]], false), t => 5 + 5 * sin(PI * t)), fl(-1), fl(1)];
      for (const p of parts) stroke(c, p, INK.deep, 6); for (const p of parts) fill(c, p, INK.bone);
      const rope = poly(spline([[2, 44], [18, 36], [6, 16], [-12, 6], [8, -8], [14, -22]], false), false); stroke(c, rope, INK.deep, 4.6); stroke(c, rope, INK.coral, 2.8);
    });
  }
}

// ---- Bumper caps: a compass rose ---------------------------------------------------------------------------------
export function paintCap(canvas) {
  const c = begin(canvas, 200, 200, -100, -100); c.fillStyle = INK.coral; c.fillRect(-100, -100, 200, 200);
  fill(c, disc(0, 0, 79), INK.bone); fill(c, disc(0, 0, 76), INK.petrol);
  for (let i = 0; i < 72; i++) { const a = i / 72 * TAU, r = i % 6 ? 71 : 66; stroke(c, poly([[cos(a) * r, sin(a) * r], [cos(a) * 74, sin(a) * 74]], false), INK.bone, i % 6 ? 0.9 : 2); }
  for (let i = 0; i < 64; i++) fill(c, ray(0, 0, i / 64 * TAU, 0.02, 60), INK.sea);
  for (const [off, r, w] of [[PI / 4, 50, 11], [0, 70, 13]]) for (let i = 0; i < 4; i++) { const a = off + i / 4 * TAU; for (const s of [-1, 1]) { const p = poly([[0, 0], [cos(a) * r, sin(a) * r], [cos(a + s * 0.62) * w * 1.35, sin(a + s * 0.62) * w * 1.35]]); fill(c, p, s < 0 ? INK.bone : INK.coral); stroke(c, p, INK.deep, 0.9); } }
  for (let i = 0; i < 32; i++) { const a = i / 32 * TAU; fill(c, poly([[cos(a - 0.05) * 100, sin(a - 0.05) * 100], [cos(a) * 82, sin(a) * 82], [cos(a + 0.05) * 100, sin(a + 0.05) * 100]]), INK.rust); }
}

// ---- Deep water backdrop shared by the big panels ------------------------------------------------------------------
function abyss(c, x0, y0, x1, y1, lx, ly, reach, seed) {
  c.fillStyle = INK.deep; c.fillRect(x0, y0, x1 - x0, y1 - y0);
  for (let i = 0; i < 46; i++) fill(c, ray(lx, ly, i / 46 * TAU + 0.05, i % 3 ? 0.02 : 0.044, 1500), i % 3 ? INK.sea : INK.petrol);
  halftone(c, [x0, y0, x1, y1], INK.deep, (x, y) => hypot(x - lx, y - ly) / reach - 0.22, 3.0);
  halftone(c, [lx - reach * 0.6, ly - reach * 0.6, lx + reach * 0.6, ly + reach * 0.6], INK.kelp, (x, y) => 0.62 - hypot(x - lx, y - ly) / (reach * 0.62), 2.6, 0.2);
  const R = rng(seed); for (let i = 0; i < 130; i++) fill(c, disc(lerp(x0, x1, R()), lerp(y0, y1, R()), 0.5 + R()), INK.kelp);
}
function wreck(c) {   // broken steamer on the sea floor, about 230 wide
  const D = INK.deep, p = poly([[-120, 0], [-112, 34], [-60, 42], [-20, 36], [-8, 18], [2, 40], [60, 50], [118, 74], [104, 20], [96, 0]]);
  for (const [x, h, l] of [[-74, 96, -12], [38, 118, 16]]) { stroke(c, poly([[x, 38], [x + l, h]], false), D, 4); stroke(c, poly([[x + l * 0.6 - 14, h * 0.72], [x + l * 0.6 + 14, h * 0.76]], false), D, 2.4); for (const k of [-30, 30]) stroke(c, poly([[x + l, h], [x + k, 42]], false), D, 0.8); }
  fill(c, poly([[-44, 36], [-26, 34], [-32, 68], [-48, 66]]), D); fill(c, p, INK.petrol); stroke(c, p, D, 2.4);
  clip(c, p, () => { for (let i = 0; i < 12; i++) fill(c, swell(Array.from({ length: 24 }, (_, k) => [-130 + k * 11.3, 4 + i * 6 + k * 0.28]), t => 1.4 * sin(PI * t)), INK.sea); for (let i = 0; i < 9; i++) fill(c, disc(-96 + i * 24, 20 + i * 2.6, 3.2), i % 3 ? D : INK.brass); });
}

// ---- Backglass -------------------------------------------------------------------------------------------------------
export function paintBackglass(canvas) {
  const H = 444, WW = 652, c = begin(canvas, WW, H, -WW / 2, 0), lx = 92, ly = 88;
  abyss(c, -326, 0, 326, H, lx, ly, 440, 9);
  place(c, -214, 22, 0.98, 0.05, () => wreck(c));
  place(c, 94, 308, 0.74, 0, () => leviathan(c, { lure: [-2, -297], seed: 11 })); lamp(c, lx, ly, 0.9);
  waveBand(c, -330, 330, 24, 9, 90, 60, INK.petrol, 20); waveBand(c, -330, 330, 12, 8, 70, 60, INK.deep, 50);
  for (const [x, h, l, s] of [[-306, 190, 14, 2], [-272, 120, 10, 4], [300, 210, -16, 6], [262, 120, -8, 8], [-30, 60, 6, 10]]) frond(c, x, 6, h, l, s);
  hose(c, [[-137, 212], [-168, 252], [-120, 296], [-168, 346], [-150, 460]]); place(c, -138, 178, 1.12, -0.05, () => diver(c)); bubbles(c, -188, 200, 110, 13, 5); bubbles(c, 236, 40, 150, 12, 8);
  title(c, 0, 377, 44, { bow: 0.20 });
  const b = new Path2D(); b.roundRect(-321, 5, 642, 434, 9); stroke(c, b, INK.deep, 9); stroke(c, b, INK.brass, 3); stroke(c, b, INK.deep, 1);
}

// ---- Cabinet ---------------------------------------------------------------------------------------------------------------
export function paintSideArt(canvas) {   // 1378 mm long, front of the machine at u = 0
  const WW = 1378, H = WW * canvas.height / canvas.width, c = begin(canvas, WW, H, 0, 0), lx = 985;
  abyss(c, 0, 0, WW, H, lx, 60, 760, 21);
  const arms = []; for (let i = 0; i < 6; i++) { const a = i / 6 * TAU; arms.push({ a, w: 0.17, col: INK.petrol }, { a: a - 0.17, w: 0.05, col: INK.kelp }, { a: a + 0.15, w: 0.028, col: INK.coral, from: 260 }); }
  vortex(c, lx, 140, 190, 1500, arms, 0.62, 0.3);
  place(c, lx, 368, 1, 0, () => leviathan(c, { lure: [0, -296], seed: 5 })); lamp(c, lx, 72);
  hose(c, [[697, 300], [660, 345], [720, 395], [680, 520]], 1.1); place(c, 700, 262, 1.25, 0.12, () => diver(c)); bubbles(c, 648, 285, 100, 12, 3);
  waveBand(c, 0, WW, 24, 12, 110, 60, INK.deep, 0); for (const [x, h] of [[560, 150], [600, 95], [1230, 230], [1290, 150], [1340, 260]]) frond(c, x, 6, h, 12, x);
  place(c, 300, 112, 1, 0.07, () => title(c, 0, 0, 66, { bow: 0.16, track: 4.6 }));
}
export function paintFront(canvas) {     // 536 x 262 mm around the coin door
  const c = begin(canvas, 536, 262, -268, 0), arms = []; abyss(c, -268, 0, 268, 262, 0, 120, 330, 4);
  for (let i = 0; i < 8; i++) { const a = i / 8 * TAU; arms.push({ a, w: 0.22, col: INK.petrol }, { a: a - 0.21, w: 0.05, col: INK.kelp }, { a: a + 0.18, w: 0.022, col: INK.coral }); }
  vortex(c, 0, 120, 110, 460, arms, 0.62, 0.2);
  for (const s of [-1, 1]) for (const [x, h] of [[250, 150], [222, 96], [196, 60]]) frond(c, s * x, 4, h, -s * 8, x + s);
}
export function paintBackboard(canvas) { // 502 mm wide strip at the back of the playfield
  const H = 502 * canvas.height / canvas.width, c = begin(canvas, 502, H, -251, 0); c.fillStyle = INK.petrol; c.fillRect(-251, 0, 502, H);
  for (let i = 0; i < 40; i++) fill(c, ray(0, 14, PI * i / 39, 0.02, 400), i % 2 ? INK.sea : INK.kelp);
  halftone(c, [-251, 0, 251, H], INK.petrol, (x, y) => abs(x) / 230 - 0.1, 2.4); title(c, 0, 34, 28, { bow: 0.14 });
  waveBand(c, -251, 251, 18, 6, 38, 40, INK.bone, 0); waveBand(c, -251, 251, 15.4, 6, 38, 40, INK.sea, 0); waveBand(c, -251, 251, 8, 5, 30, 40, INK.deep, 12);
}

// ---- Apron: 514 x 146 mm, y = -6 at the player's edge. The two cards sit under the brass frames in table.js ---------------
export function paintApron(canvas) {
  const c = begin(canvas, W, 146, -W / 2, -6), cx = CX; c.fillStyle = INK.petrol; c.fillRect(-W / 2, -6, W, 146);
  for (let i = 0; i < 44; i++) fill(c, ray(cx, 24, i / 44 * TAU, 0.022, 400), INK.sea);
  halftone(c, [-W / 2, -6, W / 2, 140], INK.petrol, (x, y) => hypot((x - cx) / 1.6, y - 24) / 72 - 0.1, 2.2);
  const edge = poly([[-257, 134], [-219, 134], [cx - 93, 82], [cx - 80, 55], [cx + 80, 55], [cx + 93, 82], [173, 134], [257, 134]], false); for (const [k, w] of [[INK.deep, 13], [INK.coral, 11], [INK.bone, 1.2]]) stroke(c, edge, k, w);
  title(c, cx, 29, 13, { bow: 0.12 });
  text(c, 'DEEP SEA SALVAGE', cx, 17, INK.bone, { size: 4, track: 4.6, lw: 0.17 });
  const card = (x, head, rows) => {
    const w = 111, h = 65, X = x - w / 2, Y = 51 - h / 2, box = i => { const p = new Path2D(); p.rect(X + i, Y + i, w - 2 * i, h - 2 * i); return p; };
    fill(c, box(-3), INK.bone); stroke(c, box(2), INK.petrol, 0.7); stroke(c, box(3.4), INK.petrol, 0.3);
    text(c, head, x, Y + h - 11.6, INK.rust, { size: 6, track: 3.6, lw: 0.17 }); stroke(c, poly([[X + 14, Y + h - 14.4], [X + w - 14, Y + h - 14.4]], false), INK.brass, 0.7);
    rows.forEach((r, i) => { const y = Y + h - 20.6 - i * 5.7, o = { size: 3.1, lw: 0.17, track: 2.4 }; if (Array.isArray(r)) { text(c, r[0], X + 9, y, INK.deep, { ...o, align: 0 }); text(c, r[1], X + w - 9, y, INK.deep, { ...o, align: 1 }); } else text(c, r, x, y, INK.deep, { ...o, size: 2.8 }); });
  };
  card(-176.5, 'Dive orders', ['Light S.E.A. to raise the multiplier', 'Drop all four hull plates', 'to light the ramp for multiball', 'Every multiball ramp is a jackpot', 'Chain ramp and orbit for combos', 'Shove too hard and she tilts']);
  card(132.5, 'Salvage rates', [['Jackpot', '100 000'], ['Special', '50 000'], ['S.E.A. complete', '25 000'], ['Hull breached', '25 000'], ['Ramp', '15 000'], ['Orbit', '10 000']]);
}

// ---- Score display: a dot matrix, 128 x 34 -----------------------------------------------------------------------------------
export function paintDisplay(canvas, str = 'UNDERTOW') {
  const nx = 128, ny = 34, t = document.createElement('canvas'); t.width = nx; t.height = ny; const g = t.getContext('2d', { willReadFrequently: true }); g.setTransform(1, 0, 0, -1, nx / 2, ny);
  const size = min(18, 1040 / layout(str, 3).w); stroke(g, textPath(str, 0, (ny - size) / 2, { size, track: 3 }), '#fff', 2.1); const d = g.getImageData(0, 0, nx, ny).data;
  const c = canvas.getContext('2d'); c.setTransform(1, 0, 0, 1, 0, 0); c.fillStyle = '#000'; c.fillRect(0, 0, canvas.width, canvas.height); const sx = canvas.width / nx, sy = canvas.height / ny, r = min(sx, sy) * 0.42;
  for (let y = 0; y < ny; y++) for (let x = 0; x < nx; x++) { const v = max(d[(y * nx + x) * 4 + 3] / 255, 0.045); c.fillStyle = `rgb(${Math.round(255 * v)},${Math.round(118 * v)},${Math.round(36 * v)})`; c.beginPath(); c.arc((x + 0.5) * sx, (y + 0.5) * sy, r, 0, TAU); c.fill(); }
}

// Paint every panel except the playfield and hang it on the materials createTable() exposes as table.art.
export function applyArt(table, { anisotropy = 8, scale = 1 } = {}) {
  const tex = (fn, w, h) => { const k = document.createElement('canvas'); k.width = Math.round(w * scale); k.height = Math.round(h * scale); fn(k); const t = new THREE.CanvasTexture(k); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = anisotropy; return t; };
  const map = (m, t) => { m.map = t; m.color.set('#ffffff'); m.needsUpdate = true; }, glow = (m, t, e) => { m.emissiveMap = t; m.emissive.set('#ffffff'); m.emissiveIntensity = m.userData.gain = e; m.needsUpdate = true; };
  const A = table.art;
  map(A.plastics, tex(paintPlastics, 1536, 3188)); map(A.apron, tex(paintApron, 2048, 582)); map(A.side, tex(paintSideArt, 2048, 751)); map(A.front, tex(paintFront, 1536, 751)); map(A.back, tex(paintBackboard, 2048, 359));
  glow(A.backglass, tex(paintBackglass, 2048, 1395), 1.0); glow(A.display, tex(paintDisplay, 1024, 272), 1.6);
  const cap = tex(paintCap, 512, 512); for (const b of table.dynamic.bumperCaps) { map(b.material, cap); b.material.emissiveMap = cap; b.material.emissive.set('#ffffff'); }
}
