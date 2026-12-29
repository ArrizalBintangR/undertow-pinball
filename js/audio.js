// Every sound is synthesised here; no files.
//
// createAudio() -> {resume(), play(event), setMuted(b), update(state), context}
//   resume(): call from a user gesture. Nothing is created before it.
//   play({type, x?, v?}): physics event types (bumper sling drop rollover spinner rampEnter rampFail rampExit wall flipper launch
//     gate drain) (flipper = the coil on a press) plus flip {on: false} for the
//     release, nudge, jackpot, multiball, start, over, tilt, bonus.
//   update({...game.state, balls: world.balls, paused}): once per frame; drives rolling noise, ambience and the state stingers.

const GAP = { bumper: 45, sling: 45, drop: 40, rollover: 60, spinner: 28, rampEnter: 250, rampFail: 200, rampExit: 200, wall: 38, flipper: 12, launch: 200,
  gate: 90, drain: 250, flip: 12, nudge: 120, jackpot: 700, multiball: 700, start: 700, over: 700, tilt: 900, bonus: 200 };
const MAX_VOICES = 34;
const clamp = (v, a = 0, b = 1) => Math.max(a, Math.min(b, v));
const rnd = (a, b) => a + Math.random() * (b - a);

export function createAudio() {
  let ctx = null, master, dry, room, noise, brown, roll, amb, voices = 0, muted = false, paused = false, prev = {}, lastRoll = 0, groanAt = 0;
  const lastAt = {};

  function build() {
    const AC = globalThis.AudioContext || globalThis.webkitAudioContext;
    if (!AC) return false;
    ctx = new AC({ latencyHint: 'interactive' });
    master = ctx.createGain(); master.gain.value = 0;
    const lim = ctx.createDynamicsCompressor();
    lim.threshold.value = -9; lim.knee.value = 4; lim.ratio.value = 20; lim.attack.value = 0.002; lim.release.value = 0.12;
    const trim = ctx.createGain(); trim.gain.value = 0.8;
    master.connect(lim).connect(trim).connect(ctx.destination);

    const n = ctx.sampleRate * 2;
    noise = ctx.createBuffer(1, n, ctx.sampleRate); brown = ctx.createBuffer(1, n, ctx.sampleRate);
    const a = noise.getChannelData(0), b = brown.getChannelData(0);
    let s = 0; for (let i = 0; i < n; i++) { a[i] = Math.random() * 2 - 1; s = (s + 0.02 * a[i]) / 1.02; b[i] = s * 3.2; }
    const f = Math.floor(n * 0.1), g = b.slice();            // crossfade the ends so the brown loop has no seam
    for (let i = 0; i < f; i++) { const k = i / f; b[i] = g[i] * Math.sqrt(k) + g[n - f + i] * Math.sqrt(1 - k); }
    brown.loopEnd = (n - f) / ctx.sampleRate;

    // A short wooden box around the mechanics.
    dry = ctx.createGain(); dry.connect(master);
    const ir = ctx.createBuffer(2, ctx.sampleRate * 0.55, ctx.sampleRate);
    for (let c = 0; c < 2; c++) { const d = ir.getChannelData(c); let lp = 0; for (let i = 0; i < d.length; i++) { const t = i / ctx.sampleRate; lp += ((Math.random() * 2 - 1) - lp) * (0.5 * Math.exp(-t * 7) + 0.06); d[i] = lp * Math.exp(-t * 11); } }
    const conv = ctx.createConvolver(); conv.buffer = ir;
    room = ctx.createGain(); room.gain.value = 0.35; dry.connect(room).connect(conv).connect(master);

    buildRoll(); buildAmbience();
    level(1.2);
    document.addEventListener('visibilitychange', () => { if (document.hidden) ctx.suspend(); else ctx.resume().catch(() => {}); });
    return true;
  }
  function level(t = 0.08) { if (ctx) master.gain.setTargetAtTime(muted ? 0 : 0.9, ctx.currentTime, t / 3); }
  function loop(buf, rate = 1) {
    const s = ctx.createBufferSource(); s.buffer = buf; s.loop = true; if (buf.loopEnd) s.loopEnd = buf.loopEnd; s.playbackRate.value = rate; s.start(0, Math.random()); return s;
  }
  function filter(type, f, q = 0.7) { const n = ctx.createBiquadFilter(); n.type = type; n.frequency.value = f; n.Q.value = q; return n; }
  function gain(v) { const g = ctx.createGain(); g.gain.value = v; return g; }

  // ---- Continuous: steel on lacquered wood, and on the plastic ramp ------------------------
  function buildRoll() {
    const src = loop(noise, 0.7), low = filter('bandpass', 160, 0.9), mid = filter('bandpass', 900, 1.4), hum = filter('bandpass', 420, 5);
    roll = { low, mid, hum, gLow: gain(0), gMid: gain(0), gHum: gain(0), pan: ctx.createStereoPanner() };
    src.connect(low).connect(roll.gLow).connect(roll.pan); src.connect(mid).connect(roll.gMid).connect(roll.pan); src.connect(hum).connect(roll.gHum).connect(roll.pan);
    roll.pan.connect(dry);
  }
  // ---- Continuous: pressure, current, and now and then the hull --------------------------
  function buildAmbience() {
    amb = gain(0); amb.connect(master);
    amb.gain.setTargetAtTime(1, ctx.currentTime, 2.5);
    const lfo = (f, depth, param) => { const o = ctx.createOscillator(), g = gain(depth); o.frequency.value = f; o.connect(g).connect(param); o.start(); };
    const water = filter('lowpass', 260, 0.4), wg = gain(0.11); loop(brown, 0.8).connect(water).connect(wg).connect(amb);
    lfo(0.047, 120, water.frequency); lfo(0.031, 0.04, wg.gain);
    const lp = filter('lowpass', 320, 0.5), dg = gain(0.05); lp.connect(dg).connect(amb); lfo(0.023, 130, lp.frequency); lfo(0.017, 0.02, dg.gain);
    for (const [f, d] of [[55, -4], [55, 5], [82.41, 3], [130.81, -3]]) {   // open A with a minor third far above
      const o = ctx.createOscillator(), g = gain(f > 100 ? 0.12 : 0.3); o.type = f > 100 ? 'sine' : 'triangle'; o.frequency.value = f; o.detune.value = d; o.connect(g).connect(lp); o.start();
      lfo(rnd(0.02, 0.06), f > 100 ? 0.11 : 0.14, g.gain);
    }
    groanAt = ctx.currentTime + 9;
  }
  function groan(t) {
    if (Math.random() < 0.5) {                               // hull taking load
      const f = rnd(70, 120), len = rnd(2.2, 3.8);
      const o = ctx.createOscillator(), bp = filter('bandpass', f * 3, 3), g = gain(0); o.type = 'sawtooth';
      o.frequency.setValueAtTime(f, t); o.frequency.linearRampToValueAtTime(f * rnd(0.75, 1.3), t + len);
      g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(0.022, t + len * 0.4); g.gain.linearRampToValueAtTime(0, t + len);
      o.connect(bp).connect(g).connect(amb); o.start(t); o.stop(t + len + 0.05); o.onended = () => g.disconnect();
    } else for (let i = 0, k = t; i < 6; i++) {               // bubbles
      k += rnd(0.05, 0.22); const f = rnd(380, 900); tone({ t: k, f, f1: f * 1.7, a: 0.004, d: 0.07, g: 0.02, out: amb });
    }
  }

  // ---- Voices ------------------------------------------------------------------------------
  // Every envelope starts and ends at zero, so nothing clicks.
  function envelope(t, a, d, g) {
    const n = gain(0); n.gain.setValueAtTime(0, t); n.gain.linearRampToValueAtTime(g, t + a); n.gain.setTargetAtTime(0, t + a, d / 4); return n;
  }
  function finish(src, tail, t, len) { voices++; src.start(t, src.buffer ? Math.random() * 1.5 : undefined); src.stop(t + len); src.onended = () => { voices--; tail.disconnect(); }; }
  function tone({ t, f, f1, glide = 0.05, type = 'sine', a = 0.001, d = 0.1, g = 0.2, out = dry }) {
    const o = ctx.createOscillator(), e = envelope(t, a, d, g); o.type = type;
    o.frequency.setValueAtTime(f, t); if (f1) o.frequency.exponentialRampToValueAtTime(f1, t + glide);
    o.connect(e).connect(out); finishOsc(o, e, t, a + d * 1.9);
  }
  function finishOsc(o, tail, t, len) { voices++; o.start(t); o.stop(t + len); o.onended = () => { voices--; tail.disconnect(); }; }
  function hiss({ t, f, f1, glide = 0.06, q = 1, type = 'bandpass', a = 0.0008, d = 0.05, g = 0.3, out = dry }) {
    const s = ctx.createBufferSource(); s.buffer = noise; s.loop = true;
    const flt = filter(type, f, q), e = envelope(t, a, d, g); if (f1) { flt.frequency.setValueAtTime(f, t); flt.frequency.exponentialRampToValueAtTime(f1, t + glide); }
    s.connect(flt).connect(e).connect(out); finish(s, e, t, a + d * 1.9);
  }
  function ring(t, freqs, d, g, out) { freqs.forEach((f, i) => tone({ t, f: f * rnd(0.995, 1.005), d: d / (1 + i * 0.45), g: g / (1 + i * 0.7), out })); }
  // Bars of the ship's bell, tuned to the drone.
  function bell(t, f, g = 0.14, d = 0.9) { ring(t, [f, f * 2.0, f * 2.76, f * 5.4], d, g, dry); hiss({ t, f: 5200, d: 0.012, g: g * 0.5 }); }
  function coil(t, g, f, out) {                              // plunger slug hitting its stop
    tone({ t, f: f * 1.9, f1: f, glide: 0.02, d: 0.07, g: g * 0.9, out });
    hiss({ t, f: 2300, q: 0.8, d: 0.018, g: g * 0.7, out }); hiss({ t, f: 620, q: 2, d: 0.05, g: g * 0.6, out });
  }

  const N = { A3: 220, C4: 261.63, D4: 293.66, E4: 329.63, G4: 392, A4: 440, C5: 523.25, D5: 587.33, E5: 659.25, G5: 783.99, A5: 880, C6: 1046.5, E6: 1318.5 };
  const tune = (t, seq, g, d) => seq.forEach(([at, n]) => bell(t + at, N[n], g, d));

  const SOUND = {
    flip(t, e, o) { if (e.on === false) { hiss({ t, f: 900, q: 1.2, d: 0.03, g: 0.1, out: o }); tone({ t, f: 130, f1: 90, d: 0.04, g: 0.1, out: o }); } else coil(t, 0.34, 92, o); },
    flipper(t, e, o) { SOUND.flip(t, e, o); },               // physics emits this once per press
    bumper(t, e, o, k) { coil(t, 0.36 + 0.14 * k, 74, o); ring(t, [N.A4, 1190, 2310], 0.22, 0.09, o); },
    sling(t, e, o, k) { coil(t, 0.3 + 0.12 * k, 118, o); hiss({ t: t + 0.004, f: 3400, q: 2, d: 0.03, g: 0.16, out: o }); },
    drop(t, e, o, k) { hiss({ t, f: 1750, q: 3, d: 0.03, g: 0.3 + 0.2 * k, out: o }); tone({ t, f: 330, f1: 210, d: 0.06, g: 0.2, out: o }); tone({ t: t + 0.055, f: 150, f1: 100, d: 0.06, g: 0.2, out: o }); bell(t + 0.02, N.E5, 0.05, 0.4); },
    rollover(t, e, o) { hiss({ t, f: 4200, q: 3, d: 0.012, g: 0.14, out: o }); bell(t, N.A5, 0.06, 0.5); },
    spinner(t, e, o, k) { hiss({ t, f: 3000 + 900 * k, q: 6, d: 0.016, g: 0.22, out: o }); tone({ t, f: 1480 * rnd(0.98, 1.02), d: 0.03, g: 0.05, out: o }); },
    rampEnter(t, e, o) { hiss({ t, f: 700, f1: 2100, glide: 0.35, q: 2.5, a: 0.03, d: 0.4, g: 0.12, out: o }); tune(t, [[0, 'E4'], [0.07, 'A4'], [0.14, 'C5']], 0.05, 0.5); },
    rampFail(t, e, o) { tone({ t, f: 240, f1: 110, glide: 0.25, type: 'triangle', a: 0.01, d: 0.25, g: 0.12, out: o }); },
    rampExit(t, e, o) { tone({ t, f: 260, f1: 160, d: 0.07, g: 0.2, out: o }); hiss({ t, f: 1300, q: 2, d: 0.04, g: 0.16, out: o }); tune(t, [[0, 'C5'], [0.08, 'E5'], [0.16, 'A5']], 0.08, 0.7); },
    wall(t, e, o, k) { if (k < 0.04) return; tone({ t, f: 180 + 90 * k, f1: 120, d: 0.05, g: 0.32 * k, out: o }); hiss({ t, f: 900 + 1900 * k, q: 1.1, d: 0.022, g: 0.3 * k, out: o }); if (k > 0.35) ring(t, [2870, 4630], 0.07, 0.035 * k, o); },
    launch(t, e, o, k) { coil(t, 0.32, 84, o); for (let i = 0; i < 5; i++) tone({ t: t + i * 0.026, f: 520 + i * 60 * rnd(0.9, 1.1), type: 'triangle', d: 0.06, g: 0.07 * (0.5 + k) / (1 + i * 0.35), out: o }); hiss({ t, f: 500, f1: 1500, glide: 0.3, q: 1.2, a: 0.02, d: 0.35, g: 0.1, out: o }); },
    gate(t, e, o) { ring(t, [2100, 3350], 0.08, 0.05, o); hiss({ t, f: 3000, q: 3, d: 0.015, g: 0.12, out: o }); },
    drain(t, e, o) { tone({ t, f: 150, f1: 48, glide: 0.5, a: 0.006, d: 0.7, g: 0.32, out: o }); hiss({ t: t + 0.05, f: 900, f1: 160, glide: 0.7, q: 0.8, a: 0.08, d: 0.8, g: 0.16, out: o }); tune(t + 0.12, [[0, 'E4'], [0.2, 'C4'], [0.42, 'A3']], 0.06, 0.9); },
    nudge(t) { tone({ t, f: 85, f1: 55, d: 0.13, g: 0.4 }); hiss({ t, f: 240, q: 0.8, d: 0.09, g: 0.25 }); },
    jackpot(t) { tune(t, [[0, 'A4'], [0.08, 'C5'], [0.16, 'E5'], [0.24, 'A5'], [0.36, 'E5'], [0.44, 'A5'], [0.56, 'E6']], 0.13, 1.1); hiss({ t, f: 900, f1: 6000, glide: 0.6, q: 1.2, a: 0.1, d: 0.6, g: 0.07 }); },
    multiball(t) { [0, 0.2, 0.4].forEach((k, i) => tone({ t: t + k, f: 110, f1: 165 + i * 28, glide: 0.18, type: 'triangle', a: 0.02, d: 0.35, g: 0.2 })); tune(t + 0.1, [[0, 'A3'], [0.2, 'E4'], [0.4, 'A4'], [0.6, 'C5'], [0.7, 'E5'], [0.8, 'A5']], 0.12, 1.2); },
    start(t) { tone({ t, f: 55, a: 0.02, d: 0.9, g: 0.3 }); tune(t, [[0, 'A3'], [0.14, 'E4'], [0.28, 'C5']], 0.1, 1.1); },
    over(t) { tune(t + 0.3, [[0, 'E5'], [0.26, 'C5'], [0.52, 'A4'], [0.9, 'E4'], [1.3, 'A3']], 0.1, 1.6); },
    tilt(t) { [0, 0.24, 0.48].forEach(k => tone({ t: t + k, f: 98, f1: 78, glide: 0.18, type: 'triangle', a: 0.008, d: 0.2, g: 0.28 })); },
    bonus(t) { tune(t, [[0, 'C5'], [0.12, 'D5'], [0.24, 'E5'], [0.36, 'G5'], [0.48, 'A5']], 0.06, 0.6); },
  };
  const STINGER = new Set(['jackpot', 'multiball', 'start', 'over', 'tilt']);

  function play(e) {
    const type = typeof e === 'string' ? e : e?.type, fn = SOUND[type];
    if (!ctx || ctx.state !== 'running' || muted || !fn) return;
    const now = performance.now(), key = type.startsWith('flip') ? type + (e.x < 0) + e.on : type;
    if (now - (lastAt[key] ?? -1e9) < GAP[type] || (voices > MAX_VOICES && !STINGER.has(type))) return;
    lastAt[key] = now;
    const k = clamp((e.v ?? 1) / 2.6), t = ctx.currentTime + 0.002;
    const pan = ctx.createStereoPanner(); pan.pan.value = clamp((e.x || 0) * 2.4, -0.7, 0.7); pan.connect(dry);
    fn(t, e, pan, Math.pow(k, 1.2));
    setTimeout(() => pan.disconnect(), 2500);
  }

  function update(s = {}) {
    if (!ctx) { prev = pick(s); return; }
    if (s.phase === 'play' && prev.phase !== 'play') play('start');
    if (s.phase === 'over' && prev.phase === 'play') play('over');
    if (s.multiball && !prev.multiball) play('multiball');
    if (s.tilt && !prev.tilt) play('tilt');
    if (s.multiball && prev.multiball && s.jackpot > prev.jackpot) play('jackpot');   // rules raise the value after each one
    if (s.resting && !prev.resting && s.bonus > 0) play('bonus');
    prev = pick(s);
    const t = ctx.currentTime;
    if (!!s.paused !== paused) { paused = !!s.paused; amb.gain.setTargetAtTime(paused ? 0.45 : 1, t, 0.4); }
    if (t > groanAt) { groanAt = t + rnd(9, 24); groan(t + 0.05); }
    if (t - lastRoll < 0.03) return;
    lastRoll = t;
    let wood = 0, ramp = 0, x = 0;
    if (!paused && Array.isArray(s.balls)) for (const b of s.balls) {
      if (b.state === 'dead') continue;
      const v = Math.hypot(b.vx, b.vy) || 0;
      if (b.state === 'ramp') ramp = Math.max(ramp, v || 0.6);
      else if ((b.h ?? 0.0135) < 0.016) { if (v > wood) x = b.x; wood = Math.max(wood, v); }   // silent while airborne
    }
    const k = clamp(wood / 2.4), r = clamp(ramp / 1.6), set = (p, v, c = 0.045) => p.setTargetAtTime(v, t, c);
    set(roll.gLow.gain, 0.42 * Math.pow(k, 1.1)); set(roll.gMid.gain, 0.16 * Math.pow(k, 1.6)); set(roll.gHum.gain, 0.5 * Math.pow(r, 1.1));
    set(roll.low.frequency, 110 + 260 * k); set(roll.mid.frequency, 600 + 1500 * k); set(roll.hum.frequency, 320 + 420 * r); set(roll.pan.pan, clamp(x * 2, -0.6, 0.6));
  }
  const pick = s => ({ phase: s.phase, multiball: !!s.multiball, tilt: !!s.tilt, jackpot: s.jackpot || 0, resting: !!s.resting });

  return {
    resume() { try { if (!ctx && !build()) return; if (ctx.state !== 'running') ctx.resume().catch(() => {}); } catch (e) { console.warn('No sound', e); ctx = null; } },
    play, update,
    setMuted(b) { muted = !!b; level(); },
    get context() { return ctx; },
  };
}
