// Quality tiers and the controller that keeps the frame time in budget. Pure logic, no DOM or three.js.

// detail: material level ('lite' has no clearcoat, anisotropy, sheen or flash lights). mp: megapixel cap of the internal image.
// aa: MSAA samples. pcss: shadow taps, below 6 = fixed small kernel without the blocker search. cubeEvery / cube: ball reflection
// faces per frame. direct: grade straight to a canvas of the internal size and let the browser scale it up.
export const TIERS = {
  potato: { detail: 'lite', dpr: 1,    mp: 0.6,  aa: 0, smaa: 0, shadowMap: 1024, pcss: 3,  ao: null, vol: 0,  volScale: 0.5, planar: 0, cube: 1, cubeEvery: 2, cubeSize: 64, dof: 0, mb: 0, cookie: 128, cookieEvery: 3, glass: false, direct: true },
  low:    { detail: 'lite', dpr: 1,    mp: 0.95, aa: 0, smaa: 0, shadowMap: 1024, pcss: 5,  ao: null, vol: 0,  volScale: 0.5, planar: 0, cube: 1, cubeEvery: 2, cubeSize: 64, dof: 0, mb: 0, cookie: 256, cookieEvery: 2, glass: false },
  medium: { detail: 'lite', dpr: 1,    mp: 1.3,  aa: 0, smaa: 1, shadowMap: 1024, pcss: 10, ao: { samples: 8, denoise: 4, half: true },  vol: 8,  volScale: 0.334, planar: 0, cube: 1, cubeEvery: 2, cubeSize: 128, dof: 0, mb: 6, cookie: 256, cookieEvery: 2, glass: false },
  high:   { detail: 'full', dpr: 1.25, mp: 2.0,  aa: 0, smaa: 2, shadowMap: 2048, pcss: 14, ao: { samples: 8, denoise: 4, half: true }, vol: 12, volScale: 0.334, planar: 0.4, cube: 1, cubeEvery: 1, cubeSize: 128, dof: 16, mb: 8, cookie: 512, cookieEvery: 1, glass: true },
  ultra:  { detail: 'full', dpr: 2,    mp: 5,    aa: 4, smaa: 3, shadowMap: 4096, pcss: 28, ao: { samples: 16, denoise: 8, half: false }, vol: 24, volScale: 0.5, planar: 0.75, cube: 3, cubeEvery: 1, cubeSize: 256, dof: 36, mb: 16, cookie: 1024, cookieEvery: 1, glass: true },
};
export const ORDER = ['potato', 'low', 'medium', 'high', 'ultra'];

// Rough cost of a tier at full scale relative to low, and the part that does not shrink with resolution.
const COST = { potato: 0.7, low: 1, medium: 2.2, high: 5, ultra: 14 }, FIXED = 0.3;
const LADDER = ORDER.flatMap(tier => (tier === 'potato' ? [0.6, 0.75, 0.9] : [0.72, 0.85, 1]).map(scale => ({ tier, scale })));
export const cost = (tier, scale) => COST[tier] * (FIXED + (1 - FIXED) * scale * scale);

// Best step whose estimated cost is at most `budget` (in COST units) and whose tier is not above `ceiling`.
export function pick(budget, ceiling = 'high') {
  const top = ORDER.indexOf(ceiling);
  let best = LADDER[0];
  for (const l of LADDER) {
    if (ORDER.indexOf(l.tier) > top) break;
    // Prefer a higher tier only when it does not cost more than a third of the resolution.
    if (cost(l.tier, l.scale) <= budget && (l.scale >= 0.72 || l.tier === 'potato')) best = l;
  }
  return best;
}

const TARGET = 14, SLOW = 21, VERY_SLOW = 33;

// push(ms, now) with the wall time between frames; returns true when tier or scale changed.
export function createAutoQuality(ceiling = 'high') {
  const s = { ceiling, tier: ceiling, scale: 1, enabled: true };
  let slow = 0, very = 0, n = 0, total = 0, quietUntil = 0, goodSince = 0, retry = 20000, lastUp = -1e9, lockedUntil = -1;
  let trial = null;      // the state before a large step down, kept until we know whether it helped
  const clear = (now, wait) => { slow = very = n = total = 0; quietUntil = now + wait; goodSince = now + wait; };
  const go = l => { const changed = l.tier !== s.tier || l.scale !== s.scale; s.tier = l.tier; s.scale = l.scale; return changed; };

  function down(ratio, mean, now) {
    if (now - lastUp < 8000) retry = Math.min(retry * 3, 600000);       // the last step up was a mistake: wait longer next time
    const have = cost(s.tier, s.scale), want = pick(have * ratio, s.tier);
    const next = cost(want.tier, want.scale) < have - 1e-6 ? want : LADDER[0];
    if (cost(next.tier, next.scale) >= have - 1e-6) return false;       // already at the bottom
    trial ??= { tier: s.tier, scale: s.scale, ms: mean, cost: have };
    go(next); clear(now, 250);
    return true;
  }

  return {
    state: s,
    reset(ceil, now, tier = ceil, scale = 1) { s.ceiling = ceil; s.tier = tier; s.scale = scale; trial = null; lockedUntil = -1; retry = 20000; clear(now, 500); },
    push(ms, now) {
      if (!s.enabled || now < quietUntil) return false;
      ms = Math.min(ms, 250);                                           // one stall (tab switch, photo mode) must not outweigh the window
      n++; total += ms; if (ms > SLOW) slow++; if (ms > VERY_SLOW * 0.98) very++;
      const urgent = total >= 450 && n >= 3 && very >= n * 0.7, full = n >= 60;
      if (!urgent && !full) return false;
      const mean = total / n, share = slow / n; slow = very = n = total = 0;
      if (urgent || share >= 0.7) {
        if (now < lockedUntil) return false;
        // Half the work and still the same frame time: the limit is elsewhere (30 Hz display, busy CPU). Give the picture back.
        if (trial && cost(s.tier, s.scale) < trial.cost * 0.6 && mean > trial.ms * 0.92 && mean < 60) {
          const back = trial; trial = null; lockedUntil = now + 300000; clear(now, 500); return go(back);
        }
        return down(urgent ? Math.min(0.7, TARGET / mean) : 0.75, mean, now);
      }
      trial = null;
      if (share > 0.05) goodSince = now;
      else if (now - goodSince > retry) {
        const up = LADDER.find(l => cost(l.tier, l.scale) > cost(s.tier, s.scale) * 1.05 && ORDER.indexOf(l.tier) <= ORDER.indexOf(s.ceiling));
        if (up) { lastUp = now; clear(now, 500); return go(up); }
      }
      return false;
    },
  };
}
