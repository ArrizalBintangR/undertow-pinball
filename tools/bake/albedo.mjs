// Averages the painted playfield (artwork over the scanned wood) to a coarse linear albedo grid (row 0 = drain) for colour bleeding in the bake.
// node tools/bake/albedo.mjs   (needs the headless Chromium that tools/shot.mjs uses; rerun when the artwork or the wood changes)
import { createRequire } from 'node:module';
import { writeFileSync } from 'node:fs';
import { serve } from '../serve.mjs';
const { chromium } = createRequire('/opt/')('playwright');
const s = await serve(0), b = await chromium.launch(), p = await b.newPage(), base = `http://localhost:${s.address().port}`;
await p.route(base + '/blank', r => r.fulfill({ contentType: 'text/html', body: '<!DOCTYPE html>' })); await p.goto(base + '/blank');
const out = await p.evaluate(async base => {
  const im = Object.assign(document.createElement('script'), { type: 'importmap', textContent: `{"imports":{"three":"${base}/vendor/three.module.js","three-addons":"${base}/vendor/addons.js","three-mesh-bvh":"${base}/vendor/three-mesh-bvh.js"}}` }); document.head.append(im);
  const A = await import(base + '/js/scene/art.js'), { FIELD } = await import(base + '/js/config.js'), { createMaterials } = await import(base + '/js/scene/materials.js');
  const w = 64, h = Math.round(w * FIELD.L / FIELD.W), k = 12, art = document.createElement('canvas'); art.width = 1024; art.height = Math.round(1024 * FIELD.L / FIELD.W); A.paintPlayfield(art);
  const mats = await createMaterials({ maxAnisotropy: 1 }); mats.setPlayfieldArt(art);        // artwork over the scanned wood, as the game shows it
  const c = document.createElement('canvas'); c.width = w * k; c.height = h * k; c.getContext('2d').drawImage(mats.playfield.map.image, 0, 0, c.width, c.height);
  const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data, data = [], lin = v => (v /= 255) <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  for (let y = h - 1; y >= 0; y--) for (let x = 0; x < w; x++) for (let q = 0; q < 3; q++) { let s = 0; for (let j = 0; j < k; j++) for (let i = 0; i < k; i++) s += lin(d[((y * k + j) * c.width + x * k + i) * 4 + q]); data.push(+(s / k / k).toFixed(3)); }
  return { w, h, data };
}, base).catch(e => { console.error(e.message); return null; });
await b.close(); s.close();
if (!out) process.exit(1);
writeFileSync(new URL('./playfield_albedo.json', import.meta.url), JSON.stringify(out));
const m = [0, 1, 2].map(c => (out.data.filter((_, i) => i % 3 === c).reduce((a, v) => a + v, 0) / (out.w * out.h)).toFixed(3)); console.log(`${out.w}x${out.h}, mean albedo`, m.join(' '));
process.exit(0);
