// Drives the real page in headless Chromium: start, launch, auto-flip, screenshot. Software GL, so frames are stepped by hand.
// node tools/playtest.mjs <outDir> [WxH] [quality] [seconds of play]
import { createRequire } from 'node:module'; import { serve } from './serve.mjs';
const { chromium } = createRequire('/opt/')('playwright');
const [,, out, size = '960x600', q = 'high', secs = '6'] = process.argv; const [width, height] = size.split('x').map(Number);
const s = await serve(0), b = await chromium.launch({ args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
const p = await b.newPage({ viewport: { width, height } }); let errors = 0;
p.on('console', m => { if (/error|warn/.test(m.type()) && !/GPU stall/.test(m.text())) { errors += m.type() === 'error'; console.log(`[${m.type()}]`, m.text().slice(0, 400)); } });
p.on('pageerror', e => { errors++; console.log('[pageerror]', e.stack); });
await p.goto(`http://localhost:${s.address().port}/index.html?manual=1&seed=7&q=${q}`);
await p.waitForFunction(() => window.__ready === true, null, { timeout: 300000 });
await p.getByRole('button', { name: /^play$/i }).click(); await p.waitForTimeout(1200);
const step = n => p.evaluate(n => { const g = window.__game, w = g.world; for (let i = 0; i < n; i++) {
  for (const side of ['left', 'right']) { const f = side === 'left' ? -1 : 1;
    w.setFlipper(side, w.balls.some(b => b.state === 'play' && b.y < 0.20 && b.y > 0.13 && (b.x + 0.022) * f > 0.005 && (b.x + 0.022) * f < 0.10 && b.vy < 0.3)); }
  g.tick(1 / 60); } g.play.render(1 / 60, { balls: [], flash: 0, paused: false });
  return { ...g.game.state, balls: w.balls.map(b => [b.state, +b.x.toFixed(3), +b.y.toFixed(3)]) }; }, n);
const shot = async name => { await p.evaluate(() => { for (let i = 0; i < 3; i++) window.__render(1 / 60); }); await p.screenshot({ path: `${out}/${name}.png`, timeout: 180000 }); };
console.log(JSON.stringify(await step(30))); await shot('waiting');
await p.keyboard.down('Space'); await p.waitForTimeout(900); await step(1); await p.keyboard.up('Space');
for (let t = 0, k = 0; t < +secs; t += 2, k++) { console.log(JSON.stringify(await step(120))); if (k === 0) await shot('play1'); }
await shot('play2');
await p.evaluate(() => window.__game.setView(2)); await step(1); await shot('low');
console.log('errors', errors); await b.close(); s.close(); process.exit(errors ? 1 : 0);
