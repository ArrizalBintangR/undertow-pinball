// Quality tiers and the controller that steps down when frames stay slow. Pure logic, no DOM or three.js.

// aa: MSAA samples of the HDR scene target. cube: ball cube faces per frame. mp: megapixel cap of the internal image.
export const TIERS = {
  low:    { dpr: 1,    mp: 0.95, aa: 0, smaa: 0, shadowMap: 1024, pcss: 9,  ao: null, vol: 0,  volScale: 0.5, planar: 0,    cube: 1, cubeSize: 64,  dof: 0,  mb: 6,  bloomLevels: 5, cookie: 256 },
  medium: { dpr: 1.25, mp: 1.8,  aa: 0, smaa: 1, shadowMap: 2048, pcss: 16, ao: { samples: 8, denoise: 4, half: true },   vol: 10, volScale: 0.334, planar: 0, cube: 1, cubeSize: 128, dof: 0, mb: 8, bloomLevels: 6, cookie: 512 },
  high:   { dpr: 1.5,  mp: 3.2,  aa: 2, smaa: 2, shadowMap: 2048, pcss: 24, ao: { samples: 16, denoise: 4, half: true },  vol: 16, volScale: 0.5, planar: 0.5,  cube: 2, cubeSize: 128, dof: 24, mb: 12, bloomLevels: 7, cookie: 512 },
  ultra:  { dpr: 2,    mp: 8.4,  aa: 4, smaa: 3, shadowMap: 4096, pcss: 40, ao: { samples: 16, denoise: 8, half: false }, vol: 28, volScale: 0.5, planar: 0.75, cube: 3, cubeSize: 256, dof: 43, mb: 20, bloomLevels: 7, cookie: 1024 },
};
export const ORDER = ['low', 'medium', 'high', 'ultra'];
const SCALES = [1, 0.85, 0.72];

// A verdict needs 90 frames, or 3 s of very slow ones.
const SLOW = 20, WINDOW = 90, SLOW_SHARE = 0.7, SETTLE = 1500;

// push(ms, now) with the wall time between frames; returns true when tier or scale changed.
export function createAutoQuality(ceiling = 'high') {
  const s = { ceiling, tier: ceiling, scale: 1, enabled: true };
  let slow = 0, n = 0, total = 0, quietUntil = 0, goodSince = 0, retry = 20000, lastUp = -1e9, firstMs = 0, locked = false;
  const clearWindow = now => { slow = n = total = 0; quietUntil = now + SETTLE; goodSince = now + SETTLE; };

  const down = () => {
    const i = SCALES.indexOf(s.scale);
    if (i === 0) { s.scale = SCALES[1]; return true; }
    const t = ORDER.indexOf(s.tier);
    if (t > 0) { s.tier = ORDER[t - 1]; s.scale = 1; return true; }
    if (i < SCALES.length - 1) { s.scale = SCALES[i + 1]; return true; }
    return false;
  };
  const up = () => {
    const i = SCALES.indexOf(s.scale);
    if (i > 0) { s.scale = SCALES[i - 1]; return true; }
    const t = ORDER.indexOf(s.tier);
    if (t < ORDER.indexOf(s.ceiling)) { s.tier = ORDER[t + 1]; s.scale = SCALES[1]; return true; }
    return false;
  };

  return {
    state: s,
    reset(ceil, now) { s.ceiling = s.tier = ceil; s.scale = 1; firstMs = 0; locked = false; retry = 20000; clearWindow(now); },
    push(ms, now) {
      if (!s.enabled || locked) return false;
      ms = Math.min(ms, 250);              // one stall (tab switch, photo mode) must not outweigh the window
      if (now < quietUntil) return false;
      n++; total += ms; if (ms > SLOW + 1) slow++;
      if (n < WINDOW && !(n >= 10 && total > 3000)) return false;
      const share = slow / n, mean = total / n; slow = n = total = 0;
      if (share >= SLOW_SHARE) {
        if (!firstMs) firstMs = mean;
        if (now - lastUp < 8000) retry = Math.min(retry * 3, 600000);    // the last step up was a mistake: wait longer next time
        if (down()) { clearWindow(now); return true; }
        // At the floor and still slow. If cutting the work did not help at all, the limit is elsewhere (30 Hz display,
        // busy CPU): give the picture back. Either way stop hunting.
        locked = true;
        if (mean < firstMs * 0.9) return false;
        s.tier = ORDER[Math.min(1, ORDER.indexOf(s.ceiling))]; s.scale = 1;
        return true;
      }
      if (share > 0.05) goodSince = now;
      else if (now - goodSince > retry && up()) { lastUp = now; clearWindow(now); return true; }
      return false;
    },
  };
}
