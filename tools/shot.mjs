// Screenshot any page of the project in headless Chromium (software GL: slow).
// node tools/shot.mjs <path?query> <out.png> [WxH=960x640] [timeoutMs=120000]
// Waits for window.__ready === true, prints console output and page errors. Exit 1 on page error or timeout.
import { createRequire } from 'node:module'; import { serve } from './serve.mjs';
const { chromium } = createRequire('/opt/')('playwright');
const [,, url, out, size = '960x640', to = '120000'] = process.argv;
const [width, height] = size.split('x').map(Number);
const s = await serve(0); const b = await chromium.launch({ args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
let bad = 0; const p = await b.newPage({ viewport: { width, height } });
p.on('console', m => console.log(`[${m.type()}]`, m.text())); p.on('pageerror', e => { bad = 1; console.log('[pageerror]', e.stack); });
p.on('response', r => r.status() >= 400 && console.log('[http]', r.status(), r.url()));
await p.goto(`http://localhost:${s.address().port}/${url}`);
try { await p.waitForFunction(() => window.__ready === true, null, { timeout: +to }); } catch { bad = 1; console.log('TIMEOUT waiting for __ready'); }
await p.screenshot({ path: out, timeout: 120000 }); await b.close(); s.close(); process.exit(bad);
