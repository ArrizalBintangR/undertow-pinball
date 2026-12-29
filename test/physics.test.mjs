// node --test test/
import test from 'node:test';
import assert from 'node:assert/strict';
import { createPhysics, mulberry32, fixWalls } from '../js/physics.js';
import { FIELD, BALL, FLIPPERS, SHOOTER, RAMP, WALLS, SLINGS } from '../js/config.js';

const R = BALL.r, near = (a, b, eps, msg) => assert.ok(Math.abs(a - b) <= eps, `${msg}: ${a} vs ${b}`);
const run = (w, s, each) => { for (let i = 0; i < s * 1000; i++) { w.step(0.001); if (each && each(i) === false) return; } };
const mirrorX = x => 2 * FIELD.playCx - x;

function checkBall(b, where) {
  for (const k of ['x', 'y', 'h', 'vx', 'vy']) assert.ok(Number.isFinite(b[k]), `${k} finite, ${where}`);
  assert.ok(b.x > FIELD.xMin + R - 0.004 && b.x < FIELD.xMax - R + 0.004, `x=${b.x} ${where}`);
  assert.ok(b.y > FIELD.drainY - 0.007 && b.y < FIELD.L - R + 0.004, `y=${b.y} ${where}`);
  if (b.y > FIELD.arch.y) assert.ok(Math.hypot(b.x - FIELD.arch.x, b.y - FIELD.arch.y) < FIELD.arch.r - R + 0.006, `arch ${where}`);
  assert.ok(Math.hypot(b.vx, b.vy) < 5.5001, `speed ${where}`);
}

test('no escape, NaN or permanent stick in 4000 s of random and idle play', () => {
  let sim = 0, drains = 0, unsticks = 0; const types = new Set(), t0 = performance.now();
  for (let g = 0; g < 100; g++) {
    const w = createPhysics({ seed: g + 1 }), rnd = mulberry32(g + 77), idle = g % 5 === 0;
    let still = 0;
    for (let f = 0; f < 40 * 60; f++) {
      if (!w.balls.length || (g % 4 === 1 && w.balls.length < 3 && rnd() < 0.005)) { w.addBall(); }
      if (rnd() < 0.05) w.launch(0.2 + 0.8 * rnd());
      if (!idle && rnd() < 0.08) { const s = rnd() < 0.5 ? 'left' : 'right'; w.setFlipper(s, !w.flippers[s].on); }
      if (rnd() < 0.002) w.nudge(rnd() * 2 - 1, rnd());
      if (rnd() < 0.002) w.resetDrops();
      w.step(1 / 60); sim += 1 / 60;
      for (const b of w.balls) checkBall(b, `game ${g} t=${w.time.toFixed(2)}`);
      const moving = w.balls.some(b => b.state === 'lane' || Math.hypot(b.vx, b.vy) > 0.02);
      still = moving ? 0 : still + 1 / 60;
      assert.ok(still < 15 || w.flippers.left.on || w.flippers.right.on, `stuck in game ${g}`);
      for (const e of w.drainEvents()) { types.add(e.type); assert.ok(e.v >= 0 && Number.isFinite(e.x + e.y)); if (e.type === 'drain') drains++; }
    }
    assert.equal(w.rescues, 0); unsticks += w.unsticks;
  }
  assert.ok(sim > 3999 && drains > 100);
  for (const t of ['bumper', 'sling', 'drop', 'rollover', 'spinner', 'rampEnter', 'rampFail', 'rampExit', 'wall', 'flipper', 'launch', 'gate', 'drain']) assert.ok(types.has(t), `never saw ${t}`);
  const x = sim / ((performance.now() - t0) / 1000);
  console.log(`# soak: ${sim.toFixed(0)} s, ${drains} drains, ${unsticks} unstick nudges, ${x.toFixed(0)}x real time`);
  assert.ok(x > 100, `only ${x}x real time`);
});

const inside = (x, y) => [...SLINGS.map(s => s.v), RAMP.foot].some(poly => {
  let c = false; for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) { const [a, b] = poly[i], [p, q] = poly[j]; if ((b > y) !== (q > y) && x < (p - a) * (y - b) / (q - b) + a) c = !c; } return c;
});
test('balls dropped on every part of the table with dead flippers always drain', () => {
  for (let i = 0; i < 24; i++) for (let j = 0; j < 30; j++) {
    const x = -0.23 + i * 0.018, y = 0.2 + j * 0.028;
    if (x > 0.19 || (x < -0.21 && y > 0.32 && y < 0.60) || (x > 0.166 && y > 0.32 && y < 0.43)) continue;   // lane; behind targets and deflectors
    if (inside(x, y)) continue;
    const w = createPhysics({ seed: i * 100 + j });
    w.setPower(false); w.addBall({ x, y });
    run(w, 40, () => { w.drainEvents(); return w.balls.length > 0; });
    assert.equal(w.balls.length, 0, `ball from ${x.toFixed(3)},${y.toFixed(3)} still at ${w.balls[0]?.x},${w.balls[0]?.y}`);
  }
});

test('no tunnelling at the speed limit, one, two or three balls with both flippers thrashing', () => {
  for (let k = 0; k < 400; k++) {
    const rnd = mulberry32(k + 1), w = createPhysics({ seed: k });
    for (let n = 0; n <= k % 3; n++) { const a = rnd() * 6.283; w.addBall({ x: -0.02 + 0.03 * n, y: 0.52 + 0.03 * n, vx: 5.5 * Math.cos(a), vy: 5.5 * Math.sin(a) }); }
    run(w, 1.5, i => {
      if (i % 90 === 0) { w.setFlipper('left', i % 180 === 0); w.setFlipper('right', i % 180 !== 0); }
      for (const b of w.balls) {
        checkBall(b, `shot ${k} ms ${i}`);
        if (b.state === 'play') assert.ok(!inside(b.x, b.y), `inside a solid: shot ${k} ms ${i} ${b.x},${b.y}`);
        assert.ok(b.state !== 'lane', `crossed the divider: shot ${k} ms ${i}`);
      }
    });
    assert.equal(w.rescues, 0);
  }
});

test('plunger: weak pull falls back, soft pull finds the lanes, full pull rounds the arch', () => {
  const shoot = (p, seed) => {
    const w = createPhysics({ seed }), b = w.addBall(), out = { top: 0, lane: false, state: '', left: false };
    w.setPlunger(p); w.releasePlunger();
    run(w, 4, () => { out.top = Math.max(out.top, b.y); if (b.y > 0.9 && b.x < -0.1) out.left = true; for (const e of w.drainEvents()) if (e.id.startsWith('top')) out.lane = true; return w.balls.length > 0; });
    out.state = b.state; out.y = b.y; return out;
  };
  for (let s = 1; s <= 10; s++) {
    const weak = shoot(0.12, s);
    assert.equal(weak.state, 'lane'); assert.ok(weak.top < FIELD.arch.y); near(weak.y, SHOOTER.restY, 0.002, 'back on the plunger');
    const full = shoot(1, s);
    assert.ok(full.top > 1.03 && full.left, 'full pull goes over the top lanes');
  }
  let n = 0, band = 0;
  for (let p = 0.2; p <= 1; p += 0.02) { let k = 0; for (let s = 1; s <= 10; s++) k += shoot(p, s).lane; n += k; if (k >= 4) band += 0.02; }
  console.log(`# skill shot: ${band.toFixed(2)} of the stroke lands in a top lane at least 40% of the time`);
  assert.ok(band >= 0.12);
});

test('flipper timing, tip speed and cradling', () => {
  const w = createPhysics({}); let up = 0, down = 0;
  w.setFlipper('left', true);
  run(w, 0.2, () => { up++; return w.flippers.left.angle < FLIPPERS.up - 1e-9; });
  assert.ok(up >= 35 && up <= 45, `${up} ms up`);
  w.setFlipper('left', false);
  run(w, 0.2, () => { down++; return w.flippers.left.angle > FLIPPERS.rest + 1e-9; });
  assert.ok(down > up && down < 100, `${down} ms down`);
  for (const [side, x] of [['left', -0.1], ['right', mirrorX(-0.1)]]) {
    const c = createPhysics({}); c.setFlipper(side, true); run(c, 0.1);
    const b = c.addBall({ x, y: 0.215 }); run(c, 12);
    assert.ok(Math.hypot(b.vx, b.vy) < 0.005 && b.y > 0.17, 'held ball rests in the cradle'); assert.equal(c.unsticks, 0, 'no nudge while cradled');
    c.setFlipper(side, false); run(c, 0.6);
    assert.ok(Math.abs(b.x - x) > 0.012, 'released ball rolls down the flipper');
  }
});

test('rolling: no slip, g sin(pitch) 5/7, orientation follows the wood', () => {
  const w = createPhysics({}), b = w.addBall({ x: -0.02, y: 0.58 }); let y0 = b.y;
  run(w, 0.4);
  near(b.vy, -9.81 * Math.sin(FIELD.pitch) * 5 / 7 * 0.4, 0.02, 'speed after 0.4 s'); near(b.sy, b.vy, 0.005, 'rolling');
  // moving towards the player (+z) turns the ball about +x by distance / r
  const a = 2 * Math.atan2(b.q[0], b.q[3]);
  near(a, (y0 - b.y) / R, 0.01, 'roll angle'); near(Math.hypot(...b.q), 1, 1e-9, 'unit quaternion');
  const c = createPhysics({}).addBall({ x: 0, y: 0.55 }); assert.deepEqual(c.q, [0, 0, 0, 1]);
  const w2 = createPhysics({}), d = w2.addBall({ x: -0.1, y: 0.56, vx: 0.3 }); run(w2, 0.05);
  assert.ok(d.q[2] < 0, 'moving right turns the ball about -z');
});

test('ramp: slow entry fails out of the mouth, fast entry drops into the right inlane', () => {
  const enter = v => {
    const w = createPhysics({}), ev = []; const b = w.addBall({ x: 0.112, y: 0.44, vy: v }); let hMax = 0;
    run(w, 6, () => { hMax = Math.max(hMax, b.h); for (const e of w.drainEvents()) ev.push(e.type === 'rollover' ? e.id : e.type); return w.balls.length > 0 && !ev.includes('inlaneR') && !ev.includes('rampFail'); });
    return { ev, hMax, b };
  };
  const slow = enter(0.9); assert.deepEqual(slow.ev.slice(0, 2), ['rampEnter', 'rampFail']); assert.ok(slow.b.y < 0.455 && slow.b.vy < 0);
  assert.ok(enter(RAMP.minV).ev.includes('rampFail'), 'minV itself is just short');
  for (const v of [1.6, 2.5, 4]) {
    const f = enter(v); assert.ok(f.ev.includes('rampExit') && f.ev.includes('inlaneR'), `${v}: ${f.ev}`);
    near(f.hMax, 0.073 + R, 0.003, 'peak height');
  }
  let lo = 1, hi = 2; for (let i = 0; i < 12; i++) { const m = (lo + hi) / 2; enter(m).ev.includes('rampExit') ? hi = m : lo = m; }
  console.log(`# ramp needs ${hi.toFixed(2)} m/s at the mouth`);
  assert.ok(hi > RAMP.minV && hi < 1.6);
  const w = createPhysics({}); RAMP.path.forEach((p, i) => { let best = 1; for (let t = 0; t <= 1; t += 0.002) { const q = w.rampPoint(t); best = Math.min(best, Math.hypot(q[0] - p[0], q[1] - p[1], q[2] - p[2])); } assert.ok(best < 0.002, `curve passes control point ${i}`); });
});

test('drop targets fall on a firm hit, let the ball through, and rise again without trapping it', () => {
  const w = createPhysics({}), b = w.addBall({ x: -0.19, y: 0.455, vx: -1.5, vy: 0.05 });
  run(w, 0.1); assert.ok(w.drops[0].down); assert.equal(w.drainEvents().filter(e => e.type === 'drop').length, 1);
  w.clearBalls(); const c = w.addBall({ x: -0.2262, y: 0.4535 }); w.resetDrops(); w.step(0.002);
  assert.ok(w.drops[0].down, 'waits for the ball'); run(w, 2); assert.ok(!w.drops[0].down); assert.ok(c.y < 0.44);
  const s = createPhysics({}); s.addBall({ x: -0.215, y: 0.455, vx: -0.2 }); run(s, 0.1); assert.ok(!s.drops[0].down, 'a soft touch does not drop it');
});

test('spinner, rollover, gate and slings', () => {
  const w = createPhysics({}); w.addBall({ x: -0.228, y: 0.62, vy: 2 }); let n = 0, up = false;
  run(w, 4, () => { for (const e of w.drainEvents()) if (e.type === 'spinner') { n++; up ||= w.spinner.omega > 0; } });
  assert.ok(n > 10 && n < 90, `${n} half turns`); assert.ok(up); assert.equal(w.spinner.omega, 0, 'comes to rest');
  const r = createPhysics({}); r.addBall({ x: -0.022, y: 0.89, vy: -0.05 }); n = 0; run(r, 0.6, () => { n += r.drainEvents().filter(e => e.id === 'top1').length; }); assert.equal(n, 1, 'one event per entry');
  const g = createPhysics({}); const b = g.addBall({ x: 0.225, y: 0.86 }); run(g, 3); assert.ok(b.x < FIELD.xMax - 0.05 || b.state === 'dead', 'gate sheds balls to the left');
  assert.ok(b.state !== 'lane');
  const s = createPhysics({}), a = s.addBall({ x: -0.10, y: 0.285, vx: -0.8 }); run(s, 0.15); assert.ok(s.drainEvents().some(e => e.type === 'sling')); assert.ok(a.vx > 0.7);
});

test('ball to ball: momentum kept, no overlap, multiball in the lane', () => {
  const w = createPhysics({}), a = w.addBall({ x: -0.10, y: 0.56, vx: 1 }), b = w.addBall({ x: -0.02, y: 0.56 });
  run(w, 0.12); assert.ok(b.vx > 0.6 && a.vx < 0.35); assert.ok(a.vx + b.vx < 1.01);
  const l = createPhysics({}); for (let i = 0; i < 3; i++) l.addBall(); run(l, 1);
  const ys = l.balls.map(q => q.y).sort(); near(ys[1] - ys[0], 2 * R, 0.001, 'stacked'); near(ys[2] - ys[1], 2 * R, 0.001, 'stacked');
  let played = 0; run(l, 20, () => { if (l.balls.some(q => q.state === 'lane')) l.launch(0.9); played += l.drainEvents().filter(e => e.type === 'gate').length; });
  assert.equal(played, 3, 'all three get into play');
});

test('same seed, same game; another seed differs; frame slicing does not matter', () => {
  const play = (seed, slice) => { const w = createPhysics({ seed }); w.addBall(); w.launch(0.7); for (let i = 0; i < 6000 / slice; i++) { if ((i * slice) % 480 === 0) w.setFlipper('left', (i * slice) % 960 === 0); w.step(slice / 1000); } return JSON.stringify([w.balls, w.drops, w.drainEvents()]); };
  assert.equal(play(5, 10), play(5, 10)); assert.notEqual(play(5, 10), play(6, 10)); assert.equal(play(5, 10), play(5, 16 / 2 / 4 * 5 / 2));
  const w = createPhysics({}); w.step(10); near(w.time, 0.05, 1e-6, 'catch-up is capped');
});

// ---- shot makeability ----
const GUIDES = new Set(['flipperL', 'flipperR', 'railL', 'bank', 'orbit', 'ramp']);   // a glancing touch on these still makes the shot
function shotTable() {
  const table = {};
  for (const side of ['left', 'right']) {
    const X = x => (side === 'left' ? x : mirrorX(x)), sg = side === 'left' ? 1 : -1, hits = {};
    const feeds = {
      cradle: w => { w.setFlipper(side, true); run(w, 0.05); const b = w.addBall({ x: X(-0.10), y: 0.215 }); run(w, 3); w.setFlipper(side, false); return b; },
      inlane: w => w.addBall({ x: X(-0.1885), y: 0.28, vy: -0.4 }),
      fast: w => w.addBall({ x: X(-0.1885), y: 0.28, vy: -1.0 }),
      cross: w => w.addBall({ x: X(0.03), y: 0.33, vx: -0.35 * sg, vy: -0.7 }),
      air: w => w.addBall({ x: X(-0.06), y: 0.4, vy: -0.8 }),
      airWide: w => w.addBall({ x: X(-0.085), y: 0.4, vy: -0.8 }),
    };
    for (const [feed, make] of Object.entries(feeds)) for (let ms = 0; ms < 1200; ms += 2) {
      const w = createPhysics({ seed: 1 }), b = make(w); run(w, ms / 1000); w.drainEvents(); w.setFlipper(side, true);
      let hit = '', v0 = 0;
      run(w, 3, i => {
        if (i < 80) v0 = Math.max(v0, Math.hypot(b.vx, b.vy));
        for (const e of w.drainEvents()) {
          if (e.type === 'rampEnter') continue;
          if (e.type === 'rampExit') hit = 'ramp'; else if (e.type === 'rampFail') hit = 'ramp (short)';
          else if (e.type === 'drop') hit = 'drops'; else if (e.type === 'bumper') hit = e.id;
          else if (e.type === 'spinner') hit = w.spinner.omega > 0 ? 'orbit' : 'other'; else if (e.type === 'sling' || (e.type === 'wall' && !GUIDES.has(e.id))) hit = 'other';
          if (hit) return false;
        }
        return w.balls.length > 0;
      });
      if (!hit || hit === 'other') continue;
      const h = (hits[hit] ||= { feeds: {}, v: 0 }); h.feeds[feed] = (h.feeds[feed] || 0) + 2; h.v = Math.max(h.v, v0);
    }
    table[side] = hits;
  }
  return table;
}
test('each flipper can make the ramp, the drops, the bumpers and the orbit', () => {
  const t = shotTable();
  for (const side of ['left', 'right']) {
    for (const [k, h] of Object.entries(t[side]).sort()) console.log(`# ${side.padEnd(5)} ${k.padEnd(12)} window ms: ${Object.entries(h.feeds).map(([f, n]) => `${f} ${n}`).join(', ')}; up to ${h.v.toFixed(1)} m/s`);
    for (const k of ['ramp', 'drops', 'orbit', 'bump0', 'bump1', 'bump2']) assert.ok(t[side][k], `${side} flipper never makes ${k}`);
  }
});

test('wall fixes are a no-op once config has them', () => {
  const once = fixWalls(WALLS); assert.deepEqual(fixWalls(once), once);
});
