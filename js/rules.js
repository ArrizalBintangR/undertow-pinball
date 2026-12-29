// UNDERTOW rules. Pure and deterministic: everything follows from physics events and dt.
//
// Contract: createRules() -> game; game.start(world); game.handle(events, world, dt); game.state; game.lamps; game.messages.
// Extras: createRules({high}); state.ballSave is seconds left (0 = off); state.jackpot, state.combo, state.lock (multiball lit),
// state.warnings (tilt warnings used), state.resting (true during the end-of-ball bonus count).
// Main goals: three top lanes raise the multiplier and light the outlanes; the four drop targets light the ramp for multiball;
// the ramp and the orbit chain into combos; in multiball every ramp is a jackpot.
import { INSERTS } from './config.js';

export const RULES = {
  balls: 3, saveTime: 12, saveGrace: 1.5, multiSave: 12, comboTime: 7, spinnerLit: 10, maxMult: 6,
  bonusTime: 1.8, launchDelay: 0.7,
  tilt: { warn: 1.7, tilt: 2.9, decay: 0.55 },
  pts: {
    bumper: 500, superBumper: 1500, sling: 110, spinner: 100, spinnerLit: 1000, lane: 1000, laneNew: 5000, lanes: 25000, inlane: 1000,
    drop: 3000, bank: 25000, ramp: 15000, orbit: 10000, jackpot: 100000, jackpotStep: 25000, outlane: 5000, special: 50000,
  },
  bonus: { lane: 500, drop: 1000, ramp: 5000, orbit: 2500, bumper: 100 },
};
const LANES = 3, SUPER_BUMPS = 25;
const clamp01 = v => (v < 0 ? 0 : v > 1 ? 1 : v);

export function createRules({ high = 0 } = {}) {
  const P = RULES.pts, B = RULES.bonus;
  const state = {
    phase: 'attract', score: 0, ball: 0, balls: RULES.balls, mult: 1, multiball: false, bonus: 0, ballSave: 0, tilt: false, high,
    jackpot: P.jackpot, combo: 0, lock: false, warnings: 0, resting: false,
  };
  const lamps = { gi: 1, bump0: 0, bump1: 0, bump2: 0, slingL: 0, slingR: 0 };
  for (const i of INSERTS) lamps[i.key] = 0;
  const messages = [];
  const lanes = [false, false, false], flash = {};
  let t = 0, inPlay = false, special = false, spinLit = 0, comboT = 0, bumps = 0, bob = 0, lastSpin = -9;
  let queue = 0, queueT = 0, bankT = -1, rest = 0, graceT = 0, kick = false, saved = false, empty = 0, show = 0, showName = '';

  const say = (text, big = false) => { messages.push({ text, big }); if (messages.length > 6) messages.shift(); };
  const blink = (key, s = 0.35) => { flash[key] = Math.max(flash[key] || 0, s); };
  const playShow = (name, s) => { showName = name; show = s; };
  const add = pts => { if (!state.tilt) { state.score += pts * (state.multiball ? 2 : 1); if (state.score > state.high) state.high = state.score; } };
  const addBonus = v => { if (!state.tilt) state.bonus += v; };

  function newBall(world) {
    inPlay = false; state.tilt = false; state.resting = false; state.warnings = 0; state.multiball = false; state.bonus = 0;
    state.mult = 1; state.combo = 0; state.ballSave = RULES.saveTime; state.jackpot = P.jackpot;
    lanes.fill(false); special = false; spinLit = comboT = bob = 0; bumps = 0; queue = 0; kick = false; saved = false; empty = 0; graceT = RULES.saveTime + RULES.saveGrace;
    world.setPower?.(true);
    world.addBall('lane');
    if (state.ball > 1) say(state.ball === state.balls ? 'Last dive. Make it count' : `Ball ${state.ball}. Dive again`);
  }

  function start(world) {
    if (world.clearBalls) world.clearBalls(); else world.balls.length = 0;
    world.drainEvents();
    world.resetDrops();
    messages.length = 0;
    state.phase = 'play'; state.score = 0; state.ball = 1; state.lock = false; bankT = -1; rest = 0;
    for (const k in flash) flash[k] = 0;
    newBall(world);
    say('Dive, dive, dive', true);
    playShow('sweep', 1.2);
  }

  function relaunch(n) { queue += n; if (queueT <= 0) queueT = RULES.launchDelay; }

  function shot(kind) {
    state.combo = comboT > 0 ? state.combo + 1 : 1;
    comboT = RULES.comboTime;
    add((kind === 'ramp' ? P.ramp : P.orbit) * state.combo);
    addBonus(kind === 'ramp' ? B.ramp : B.orbit);
    blink(kind, 0.8);
    if (state.combo > 1) say(state.combo === 2 ? 'Double haul' : state.combo === 3 ? 'Triple haul' : `${state.combo}x haul`, state.combo > 2);
  }

  function startMultiball() {
    state.multiball = true; state.lock = false; state.jackpot = P.jackpot; state.ballSave = Math.max(state.ballSave, RULES.multiSave);
    graceT = state.ballSave + RULES.saveGrace; relaunch(2);
    say('Hull breach. Multiball', true); playShow('strobe', 2);
  }

  function nudged(v) {
    bob += v;
    if (state.tilt) return;
    if (bob > RULES.tilt.tilt) {
      state.tilt = true; state.bonus = 0; state.ballSave = graceT = 0; saved = false; state.multiball = false; state.combo = 0; comboT = 0; queue = 0;
      messages.length = 0; say('Capsized. Tilt', true);
    } else if (bob > RULES.tilt.warn) { state.warnings++; say('Easy, skipper'); }
  }

  function on(e, world) {
    const id = e.id;
    if (e.type === 'nudge') return nudged(e.v);
    if (e.type === 'gate') {
      if (!inPlay) { inPlay = true; if (!state.tilt) say(e.v < 0.75 ? 'Soft plunge. Pick a lane' : 'Going under'); }
      return;
    }
    if (e.type === 'drain') return drained(world);
    if (state.tilt) return;
    switch (e.type) {
      case 'bumper':
        bumps++; add(bumps > SUPER_BUMPS ? P.superBumper : P.bumper); addBonus(B.bumper); blink(id, 0.22);
        if (bumps === SUPER_BUMPS) say('Super bumpers', true);
        break;
      case 'sling': add(P.sling); blink(id, 0.22); break;
      case 'spinner':
        add(spinLit > 0 ? P.spinnerLit : P.spinner); blink('orbit', 0.08);
        // the plate turns forwards only for a ball going up the orbit; the pause separates one pass from the next
        if (t - lastSpin > 0.8 && world.spinner.omega > 25) shot('orbit');
        lastSpin = t;
        break;
      case 'drop': {
        add(P.drop); addBonus(B.drop); blink(id, 0.5);
        if (world.drops.every(d => d.down) && bankT < 0) {
          add(P.bank); bankT = 0.9;
          if (!state.multiball && !state.lock) { state.lock = true; say('Hatch open. Shoot the ramp', true); playShow('up', 1.2); }
          else say('Salvage bank cleared');
        }
        break;
      }
      case 'rollover':
        if (id.startsWith('top')) topLane(+id[3]);
        else if (id.startsWith('inlane')) { add(P.inlane); spinLit = RULES.spinnerLit; if (comboT > 0) comboT = RULES.comboTime; }
        else {
          blink(id, 0.8);
          if (special) { special = false; add(P.special); saved = true; say('Special. Dive again', true); playShow('sweep', 1); }
          else add(P.outlane);
        }
        break;
      case 'rampExit':
        if (state.multiball) {
          add(state.jackpot * state.mult); say(`Jackpot ${(state.jackpot * state.mult * 2).toLocaleString('en-US')}`, true);
          state.jackpot += P.jackpotStep; playShow('up', 1); blink('ramp', 1); addBonus(B.ramp); comboT = RULES.comboTime;
        } else {
          shot('ramp');
          if (state.lock) startMultiball();
        }
        break;
      case 'rampFail': if (e.v > 0.5) say('Not enough steam'); break;
      case 'flipper': {                                    // flippers rotate the lit lanes
        const [a, b, c] = lanes;
        if (id === 'left') { lanes[0] = b; lanes[1] = c; lanes[2] = a; } else { lanes[0] = c; lanes[1] = a; lanes[2] = b; }
        break;
      }
    }
  }

  function topLane(i) {
    add(lanes[i] ? P.lane : P.laneNew); addBonus(B.lane);
    lanes[i] = true; blink('top' + i, 0.5);
    if (!lanes.every(Boolean)) return;
    lanes.fill(false); add(P.lanes); special = true; playShow('sweep', 0.9);
    for (let k = 0; k < LANES; k++) blink('top' + k, 1);
    if (state.mult < RULES.maxMult) { state.mult++; say(`${state.mult}x bonus`, true); } else say('Max depth', true);
  }

  function drained(world) {
    const left = world.balls.reduce((n, b) => n + (b.state !== 'dead'), 0) + queue;
    if (state.tilt) { if (!left) endBall(); return; }
    if (saved || graceT > 0) {
      if (!saved && !state.multiball) say('Ball saved', true);
      if (!state.multiball) state.ballSave = graceT = 0;   // one save per ball; in multiball it runs until the clock is out
      saved = false; relaunch(1);
      return;
    }
    if (state.multiball && left <= 1) { state.multiball = false; say('Back to one ball'); }
    if (left === 0) endBall();
  }

  function endBall() {
    inPlay = false; state.resting = true; state.ballSave = graceT = 0; state.multiball = false; comboT = 0; state.combo = 0;
    rest = RULES.bonusTime;
    if (!state.tilt && state.bonus > 0) {
      const total = state.bonus * state.mult;
      state.score += total; if (state.score > state.high) state.high = state.score;
      say(`Bonus ${total.toLocaleString('en-US')}`, true);
    }
  }

  function nextBall(world) {
    if (state.ball >= state.balls) {
      state.phase = 'over'; state.resting = false; state.tilt = false; state.bonus = 0;
      world.setPower?.(false);
      say(state.score > 0 && state.score >= state.high ? 'New high score' : 'Lost at sea', true);
      return;
    }
    state.ball++; newBall(world);
  }

  function handle(events, world, dt) {
    t += dt;
    for (const k in flash) if (flash[k] > 0) flash[k] -= dt;
    if (show > 0) show -= dt;
    if (state.phase === 'play') {
      bob = Math.max(0, bob - RULES.tilt.decay * dt);
      if (comboT > 0 && (comboT -= dt) <= 0) state.combo = 0;
      if (spinLit > 0) spinLit -= dt;
      // the save clock stops while the only balls are waiting to be launched
      if (graceT > 0 && world.balls.some(b => b.state === 'play' || b.state === 'ramp')) { graceT -= dt; state.ballSave = Math.max(0, graceT - RULES.saveGrace); }
      for (const e of events) if (!state.resting) on(e, world);
      if (state.tilt && world.power !== false) world.setPower?.(false);
      if (bankT >= 0 && (bankT -= dt) <= 0) { bankT = -1; world.resetDrops(); }
      autoLaunch(world, dt);
      if (state.resting && (rest -= dt) <= 0) nextBall(world);
      // a lost ball must never hang the game
      if (!state.resting && !queue && !world.balls.length) { if ((empty += dt) > 2) { empty = 0; relaunch(1); } } else empty = 0;
    }
    light(world);
  }

  function autoLaunch(world, dt) {
    if (!queue && !kick) return;
    if (queueT > 0) { queueT -= dt; return; }
    const waiting = world.balls.some(b => b.state === 'lane');
    if (kick) {
      if (!waiting) { kick = false; if (queue) queueT = RULES.launchDelay; return; }
      const v = world.launch ? world.launch(0.8 + 0.2 * ((queue * 0.37 + t * 0.13) % 1)) : (world.setPlunger(1), world.releasePlunger());
      queueT = v ? 1 : 0.1;
      return;
    }
    if (!waiting) { world.addBall('lane'); queue--; }      // one ball at a time in the lane
    kick = true; queueT = 0.35;
  }

  // ---- lamps ----
  const wave = (hz, ph = 0) => 0.5 + 0.5 * Math.sin((t * hz + ph) * 2 * Math.PI);
  const pulse = (hz, ph = 0) => { const f = (((t * hz + ph) % 1) + 1) % 1; return f < 0.5 ? 1 : 0.06; };

  function attract() {
    const mode = Math.floor(t / 5) % 3;
    for (const i of INSERTS) {
      let v;
      if (mode === 0) v = Math.pow(wave(0.55, -i.y * 1.6), 3);                                         // a swell rolling up the table
      else if (mode === 1) v = Math.pow(wave(0.45, -Math.hypot(i.x + 0.022, i.y - 0.445) * 2.2), 4);    // sonar rings from the hatch
      else v = Math.pow(wave(0.4, Math.atan2(i.y - 0.445, i.x + 0.022) / (2 * Math.PI)), 5);            // a lighthouse beam
      lamps[i.key] = clamp01(0.04 + v);
    }
    lamps.gi = 0.62 + 0.18 * wave(0.12);
    for (let k = 0; k < 3; k++) lamps['bump' + k] = 0.1 + 0.9 * Math.pow(wave(0.6, -k / 3), 3);
    lamps.slingL = 0.1 + 0.6 * wave(0.4); lamps.slingR = 0.1 + 0.6 * wave(0.4, 0.5);
  }

  function light(world) {
    if (state.phase !== 'play') return attract();
    if (state.tilt) { for (const k in lamps) lamps[k] = 0; lamps.gi = 0.12; return; }
    const multi = state.multiball, L = lamps;
    for (let k = 0; k < LANES; k++) L['top' + k] = lanes[k] ? 1 : inPlay ? 0.05 : pulse(1.6, -k / 3);
    for (let k = 0; k < world.drops.length; k++) L['drop' + k] = bankT >= 0 ? pulse(8) : world.drops[k].down ? 0.03 : state.lock || multi ? 0.35 : 0.4 + 0.6 * wave(1.1, -k * 0.2);
    L.ramp = multi ? pulse(5) : state.lock ? pulse(3) : comboT > 0 ? pulse(2) : 0.25;
    L.orbit = spinLit > 0 ? 0.35 + 0.65 * wave(3) : comboT > 0 ? pulse(2, 0.5) : 0.2;
    for (let k = 2; k <= 6; k++) L['mult' + k] = state.mult >= k ? 1 : state.mult === k - 1 ? 0.12 + 0.12 * wave(0.8) : 0.03;
    L.multiball = multi ? 0.35 + 0.65 * wave(3) : state.lock ? pulse(2) : 0.04;
    L.shootAgain = saved ? 1 : state.ballSave > 0 ? (state.ballSave > 3 || !inPlay ? pulse(2) : pulse(5)) : 0.03;
    L.outL = L.outR = special ? pulse(2) : 0.04;
    for (let k = 0; k < 3; k++) L['bump' + k] = bumps >= SUPER_BUMPS ? 0.4 + 0.4 * wave(2, k / 3) : 0.3;
    L.slingL = L.slingR = 0.25;
    L.gi = multi ? 0.8 + 0.2 * wave(1.5) : state.resting ? 0.45 : 1;
    if (show > 0) for (const i of INSERTS) {
      const v = showName === 'strobe' ? pulse(9, i.x * 4) : showName === 'up' ? Math.pow(wave(1.8, -i.y * 1.5), 3) : Math.pow(wave(1.5, -i.x * 2 - i.y), 3);
      L[i.key] = Math.max(L[i.key] * 0.3, v);
    }
    for (const k in flash) if (flash[k] > 0) L[k] = k.startsWith('bump') || k.startsWith('sling') ? 1 : pulse(9);
  }

  const game = { state, lamps, messages, start, handle };
  attract();
  return game;
}
