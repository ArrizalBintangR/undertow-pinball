import test from 'node:test';
import assert from 'node:assert/strict';
import { createRules, RULES } from '../js/rules.js';
import { createPhysics, mulberry32 } from '../js/physics.js';
import { INSERTS } from '../js/config.js';

const DT = 1 / 60, P = RULES.pts;
const ev = (type, id = type, v = 1) => ({ type, id, x: 0, y: 0, v });
// Physics stand-in: balls are only counted.
function fake() {
  const w = {
    balls: [], drops: [0, 1, 2, 3].map(() => ({ down: false })), spinner: { angle: 0, omega: 0 }, power: true, resets: 0, launches: 0,
    addBall() { w.balls.push({ id: w.balls.length, state: 'lane', x: 0.23, y: 0.11, vx: 0, vy: 0 }); }, clearBalls() { w.balls.length = 0; },
    setPower(on) { w.power = on; }, setPlunger() {}, resetDrops() { w.resets++; w.drops.forEach(d => { d.down = false; }); }, drainEvents: () => [],
    launch() { const b = w.balls.find(q => q.state === 'lane'); if (!b) return 0; b.state = 'play'; w.launches++; return 2; }, releasePlunger() { return w.launch(); },
  };
  return w;
}
function game() {
  const w = fake(), g = createRules(); g.start(w);
  const send = (...e) => g.handle(e, w, DT), wait = s => { for (let i = 0; i < s * 60; i++) g.handle([], w, DT); };
  const plunge = () => { w.launch(); send(ev('gate')); };
  const drain = () => { const i = w.balls.findIndex(b => b.state !== 'lane'); w.balls[i].state = 'dead'; send(ev('drain')); w.balls.splice(i, 1); };
  return { w, g, s: g.state, send, wait, plunge, drain };
}
const texts = g => g.messages.map(m => m.text).join('|');

test('start puts one ball in the lane; lamps cover every insert and stay in 0..1 in every phase', () => {
  const { w, g, s, wait, plunge } = game();
  assert.equal(s.phase, 'play'); assert.equal(s.ball, 1); assert.equal(w.balls.length, 1); assert.equal(s.ballSave, RULES.saveTime);
  const keys = [...INSERTS.map(i => i.key), 'gi', 'bump0', 'bump1', 'bump2', 'slingL', 'slingR'];
  const check = q => { for (const k of keys) assert.ok(q.lamps[k] >= 0 && q.lamps[k] <= 1, `${k}=${q.lamps[k]}`); };
  const idle = createRules(); let lit = 0;
  for (let i = 0; i < 1200; i++) { idle.handle([], w, DT); check(idle); lit = Math.max(lit, idle.lamps.multiball); }
  assert.ok(lit > 0.8, 'attract show runs'); assert.equal(idle.state.phase, 'attract');
  plunge(); for (let i = 0; i < 300; i++) { wait(DT); check(g); }
});

test('ball save: clock waits for the launch, saves once, then the ball is lost', () => {
  const { w, s, g, wait, plunge, drain } = game();
  wait(5); assert.equal(s.ballSave, RULES.saveTime, 'clock is stopped in the lane');
  plunge(); wait(3); assert.ok(Math.abs(s.ballSave - RULES.saveTime + 3) < 0.1);
  drain(); assert.match(texts(g), /Ball saved/); wait(3); assert.equal(s.ball, 1); assert.equal(w.balls.length, 1); assert.equal(w.balls[0].state, 'play', 'relaunched by itself');
  drain(); assert.ok(s.resting); wait(3); assert.equal(s.ball, 2); assert.equal(w.balls[0].state, 'lane');
  plunge(); wait(RULES.saveTime + RULES.saveGrace + 1); assert.equal(s.ballSave, 0); drain(); wait(3); assert.equal(s.ball, 3);
});

test('three balls, bonus times multiplier, game over, high score', () => {
  const { w, s, g, wait, send, plunge, drain } = game();
  for (let b = 1; b <= 3; b++) {
    assert.equal(s.ball, b); plunge(); send(ev('rollover', 'top0')); send(ev('rollover', 'top1')); send(ev('rollover', 'top2'));
    assert.equal(s.mult, 2); wait(15);
    const before = s.score, bonus = s.bonus; assert.equal(bonus, 3 * RULES.bonus.lane);
    drain(); assert.equal(s.score, before + bonus * 2); wait(3);
  }
  assert.equal(s.phase, 'over'); assert.equal(s.high, s.score); assert.ok(s.score > 0); assert.equal(w.power, false);
  const high = s.high; g.start(w); assert.equal(s.phase, 'play'); assert.equal(s.score, 0); assert.equal(s.high, high); assert.equal(w.power, true); assert.equal(w.balls.length, 1);
});

test('flippers rotate lit lanes; multiplier stops at 6', () => {
  const { s, g, send, plunge } = game(); plunge();
  send(ev('rollover', 'top0')); send(ev('flipper', 'right')); for (let i = 0; i < 90; i++) send();
  assert.equal(g.lamps.top1, 1); assert.ok(g.lamps.top0 < 0.2);
  send(ev('flipper', 'left')); send(ev('flipper', 'left')); for (let i = 0; i < 60; i++) send(); assert.equal(g.lamps.top2, 1);
  for (let n = 0; n < 8; n++) for (let i = 0; i < 3; i++) send(ev('rollover', 'top' + i));
  assert.equal(s.mult, 6);
});

const bank = o => { for (let i = 0; i < 4; i++) { o.w.drops[i].down = true; o.send(ev('drop', 'drop' + i)); } };
test('drop bank lights the ramp, ramp starts three-ball multiball, ramps pay jackpots', () => {
  const o = game(), { w, s, g, send, wait, plunge, drain } = o; plunge();
  send(ev('rampExit', 'ramp')); assert.equal(s.multiball, false);
  const r0 = w.resets; bank(o); assert.equal(s.lock, true); wait(1.2); assert.equal(w.resets, r0 + 1); assert.ok(!w.drops[0].down);
  send(ev('rampExit', 'ramp')); assert.equal(s.multiball, true); assert.equal(s.lock, false);
  wait(6); assert.equal(w.balls.filter(b => b.state === 'play').length, 3);
  const a = s.score; send(ev('rampExit', 'ramp')); assert.equal(s.score - a, 2 * P.jackpot); assert.match(texts(g), /Jackpot 200,000/);
  assert.equal(s.jackpot, P.jackpot + P.jackpotStep);
  drain(); wait(4); assert.equal(w.balls.length, 3, 'multiball save returns the ball');
  wait(RULES.multiSave + 2); drain(); assert.equal(s.multiball, true); drain(); assert.equal(s.multiball, false); assert.equal(s.ball, 1); assert.equal(w.balls.length, 1);
  drain(); wait(3); assert.equal(s.ball, 2);
});

test('combos: successive ramp and orbit shots multiply; a ball falling through the spinner is not a shot', () => {
  const { w, s, send, wait, plunge } = game(); plunge();
  w.spinner.omega = -60; send(ev('spinner')); assert.equal(s.combo, 0); wait(1);
  send(ev('rampExit', 'ramp')); assert.equal(s.combo, 1);
  w.spinner.omega = 90; let a = s.score; send(ev('spinner')); assert.equal(s.combo, 2); assert.equal(s.score - a, P.spinner + 2 * P.orbit);
  send(ev('spinner')); assert.equal(s.combo, 2, 'one pass is one shot');
  wait(RULES.comboTime + 0.5); assert.equal(s.combo, 0);
});

test('special: lit outlane gives the ball back', () => {
  const { s, w, send, wait, plunge, drain } = game(); plunge(); wait(14);
  for (let i = 0; i < 3; i++) send(ev('rollover', 'top' + i));
  const a = s.score; send(ev('rollover', 'outL')); assert.equal(s.score - a, P.special); drain(); wait(3); assert.equal(s.ball, 1); assert.equal(w.balls.length, 1);
  send(ev('rollover', 'outL')); drain(); wait(3); assert.equal(s.ball, 2);
});

test('tilt: warning, then dead flippers, no bonus, no save, next ball restores power', () => {
  const { s, w, g, send, wait, plunge, drain } = game(); plunge(); send(ev('bumper', 'bump0'));
  send(ev('nudge')); send(ev('nudge')); assert.equal(s.warnings, 1); assert.equal(s.tilt, false); wait(4); send(ev('nudge')); assert.equal(s.tilt, false, 'the bob settles');
  send(ev('nudge')); send(ev('nudge')); send(ev('nudge')); assert.equal(s.tilt, true); assert.equal(w.power, false); assert.match(texts(g), /Tilt/); assert.equal(s.bonus, 0);
  const a = s.score; send(ev('bumper', 'bump0')); assert.equal(s.score, a); assert.ok(g.lamps.gi < 0.3);
  drain(); wait(3); assert.equal(s.ball, 2); assert.equal(s.tilt, false); assert.equal(w.power, true); assert.equal(s.score, a);
});

// ---- whole games on the real physics ----
export function autoGame(seed, { smart = true } = {}) {
  const w = createPhysics({ seed }), g = createRules(), rnd = mulberry32(seed * 31 + 7), hold = [0, 0], react = [0, 0];
  const out = { balls: [], multi: 0, maxBalls: 0, time: 0 }; let ballT = 0, last = 1, idle = 0, multi = false;
  g.start(w);
  while (g.state.phase === 'play' && out.time < 3600) {
    w.step(DT); g.handle(w.drainEvents(), w, DT); g.messages.length = 0; out.time += DT;
    out.maxBalls = Math.max(out.maxBalls, w.balls.length);
    if (g.state.multiball && !multi) out.multi++; multi = g.state.multiball;
    if (w.balls.some(b => b.state !== 'lane')) ballT += DT;
    if (g.state.ball !== last) { out.balls.push(ballT); ballT = 0; last = g.state.ball; }
    idle = w.balls.some(b => b.state === 'lane' && b.y < 0.115 && Math.abs(b.vy) < 0.05) ? idle + 1 : 0;
    if (idle > 30) { w.launch(0.25 + 0.75 * rnd()); idle = 0; }
    ['left', 'right'].forEach((side, i) => {
      const f = w.flippers[side], d = i ? -1 : 1;
      if (!smart) { if (rnd() < 0.05) w.setFlipper(side, !f.on); return; }
      const want = w.balls.some(b => { const a = (b.x - f.x) * d, dy = b.y - f.y; return b.state === 'play' && a > 0.02 && a < 0.088 && dy + 0.532 * a < 0.04 && dy > -0.06 && b.vy < 0.3; });
      if (want && !hold[i] && !react[i]) react[i] = 1 + (rnd() * 3 | 0);
      if (react[i] && --react[i] === 0) { w.setFlipper(side, true); hold[i] = 9; } else if (hold[i] && --hold[i] === 0) w.setFlipper(side, false);
    });
  }
  out.balls.push(ballT); out.score = g.state.score; out.phase = g.state.phase; out.rescues = w.rescues; out.unsticks = w.unsticks;
  return out;
}

test('100 auto-played and 40 random games finish; ball time is sane; deterministic by seed', () => {
  const t0 = performance.now(), smart = [], dumb = [];
  for (let s = 1; s <= 100; s++) smart.push(autoGame(s));
  for (let s = 1; s <= 40; s++) dumb.push(autoGame(s, { smart: false }));
  const sim = [...smart, ...dumb].reduce((a, g) => a + g.time, 0), speed = sim / ((performance.now() - t0) / 1000);
  for (const g of [...smart, ...dumb]) { assert.equal(g.phase, 'over'); assert.equal(g.rescues, 0); assert.equal(g.balls.length, 3); }
  const stat = gs => { const t = gs.flatMap(g => g.balls).sort((a, b) => a - b), sc = gs.map(g => g.score).sort((a, b) => a - b), q = f => t[Math.floor(f * (t.length - 1))];
    return { mean: t.reduce((a, b) => a + b) / t.length, med: q(0.5), p10: q(0.1), p90: q(0.9), max: q(1), score: sc[sc.length >> 1], best: sc[sc.length - 1] }; };
  const a = stat(smart), b = stat(dumb), f = o => Object.entries(o).map(([k, v]) => `${k} ${v.toFixed(k === 'score' || k === 'best' ? 0 : 1)}`).join(', ');
  const multi = smart.reduce((n, g) => n + g.multi, 0);
  console.log(`# auto play, s per ball: ${f(a)}; ${multi} multiballs, ${smart.reduce((n, g) => n + g.unsticks, 0)} unstick nudges`);
  console.log(`# random flips, s per ball: ${f(b)}`);
  console.log(`# ${sim.toFixed(0)} s simulated with rules at ${speed.toFixed(0)}x real time`);
  assert.ok(a.mean > 20 && a.mean < 90, `mean ball ${a.mean}`); assert.ok(a.mean > 1.5 * b.mean, 'flipping at the ball beats random flipping');
  assert.ok(multi > 0 && smart.some(g => g.maxBalls >= 3)); assert.ok(speed > 100);
  assert.deepEqual(autoGame(9), autoGame(9)); assert.notDeepEqual(autoGame(9), autoGame(10));
});
