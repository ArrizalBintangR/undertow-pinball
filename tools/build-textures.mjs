// Bakes the material library's maps into assets/tex/gen: node tools/build-textures.mjs   (about a minute; needs python3 with Pillow)
// Run it again after changing assets/tex/manifest.json, js/scene/texgen.js or the playfield art. The page ignores a pack whose manifest differs.
import { createRequire } from 'node:module'; import { execFileSync } from 'node:child_process'; import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
import { serve } from './serve.mjs';
const { chromium } = createRequire('/opt/')('playwright'), out = path.resolve(import.meta.dirname, '../assets/tex/gen'), tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tex-'));
// Fine normals and packed AO/roughness need full chroma (JPEG 4:4:4); colour is fine as WebP.
const QUALITY = { nor: 92, orm: 84, wear: 84, dir: 80, disp: 90, warp: 95, glow: 88, diff: 86 }, SMALL = { brush_dir: 512 };
const PY = `
import sys, json
from PIL import Image
for j in json.load(open(sys.argv[1])):
    im = Image.open(j['png']).convert('RGB')
    if j.get('to'): im = im.resize(j['to'], Image.LANCZOS)
    if j['out'].endswith('.webp'): im.save(j['out'], quality=j['q'], method=6)
    else: im.save(j['out'], quality=j['q'], subsampling=0, optimize=True, progressive=True)
`;
const s = await serve(0), b = await chromium.launch({ args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
try {
  const p = await b.newPage(); p.on('console', m => console.log(m.text())); p.on('pageerror', e => { console.error(e); process.exitCode = 1; });
  await p.goto(`http://localhost:${s.address().port}/tools/build-textures.html`); await p.waitForFunction(() => window.pack || window.failed, null, { timeout: 300000 });
  const idx = await p.evaluate(() => window.pack), jobs = [];
  for (const [n, d] of Object.entries(idx.textures)) {
    const png = path.join(tmp, n + '.png'); fs.writeFileSync(png, Buffer.from(await p.evaluate(n => window.png(n), n), 'base64'));
    const kind = n.split('_').at(-1); d.file = n + (kind === 'diff' ? '.webp' : '.jpg'); const job = { png, out: path.join(tmp, d.file), q: QUALITY[kind] ?? 88 };
    if (SMALL[n]) { d.w = d.h = SMALL[n]; job.to = [d.w, d.h]; } jobs.push(job);
  }
  fs.writeFileSync(path.join(tmp, 'jobs.json'), JSON.stringify(jobs)); execFileSync('python3', ['-c', PY, path.join(tmp, 'jobs.json')], { stdio: 'inherit' });
  fs.rmSync(out, { recursive: true, force: true }); fs.mkdirSync(out, { recursive: true }); let sum = 0;
  for (const d of Object.values(idx.textures)) { const f = path.join(tmp, d.file), k = fs.statSync(f).size; sum += k; fs.copyFileSync(f, path.join(out, d.file)); console.log(d.file.padEnd(24), `${d.w}x${d.h}`.padEnd(11), (k / 1024 | 0) + ' KiB', d.lazy ? '(on request)' : ''); }
  fs.writeFileSync(path.join(out, 'index.json'), JSON.stringify(idx)); console.log('total', (sum / 1048576).toFixed(2), 'MiB');
} finally { await b.close(); s.close(); fs.rmSync(tmp, { recursive: true, force: true }); }
