// Texture sets for the material library. The page loads the finished images of assets/tex/gen (procedural maps, processed photoscans and the ball
// atlas, all written by tools/build-textures.mjs) and decodes them off the main thread; js/scene/texgen.js builds the same sets if that pack is
// missing or older than manifest.json. Image row 0 is v = 0, so nothing is flipped. No DOM use at import.
import * as THREE from 'three';
import { FIELD } from '../config.js';

export const UV_M = 0.25;   // metres per uv unit on every box projected or swept part (see boxUV in table.js)
const TAU = Math.PI * 2;
export function rng(seed) { let s = seed >>> 0; return () => { s = s + 0x6D2B79F5 | 0; let t = Math.imul(s ^ s >>> 15, 1 | s); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; }; }

// ---------- ball atlas ----------
// Six equal-angle cube faces (3 x 2) with a gutter, every texel evaluated on the sphere: no poles, no seams.
export const GUTTER = 0.025, G = 1 / (1 - 2 * GUTTER);
// face -> [normal, u axis, v axis], u x v = n
export const FACES = [[[0, 0, 1], [1, 0, 0], [0, 1, 0]], [[1, 0, 0], [0, 0, -1], [0, 1, 0]], [[0, 0, -1], [-1, 0, 0], [0, 1, 0]], [[-1, 0, 0], [0, 0, 1], [0, 1, 0]], [[0, 1, 0], [1, 0, 0], [0, 0, -1]], [[0, -1, 0], [1, 0, 0], [0, 0, 1]]];
export const atlasUV = (f, a, b) => [(f % 3 + 0.5 + 0.5 * a / G) / 3, ((f / 3 | 0) + 0.5 + 0.5 * b / G) / 2];   // a, b in -1..1 across the face, equal angle
export function faceDir(f, a, b, o = [0, 0, 0]) { const [n, u, v] = FACES[f], s = Math.tan(a * Math.PI / 4), t = Math.tan(b * Math.PI / 4), k = 1 / Math.sqrt(1 + s * s + t * t); for (let i = 0; i < 3; i++) o[i] = (n[i] + u[i] * s + v[i] * t) * k; return o; }
export function faceCoords(f, x, y, z) { const [n, u, v] = FACES[f], d = x * n[0] + y * n[1] + z * n[2]; return [Math.atan((x * u[0] + y * u[1] + z * u[2]) / d) * 4 / Math.PI, Math.atan((x * v[0] + y * v[1] + z * v[2]) / d) * 4 / Math.PI]; }
// Dents: unit direction and angular radius. Depth below the sphere in metres, for real vertices.
let dents = null;
export function ballPits(r) { if (dents) return dents; const R = rng(78); dents = []; for (let i = 0; i < 30; i++) { const z = R() * 2 - 1, a = R() * TAU, s = Math.sqrt(1 - z * z), w = 0.00012 + 0.00032 * R() ** 2; if (Math.abs(z) > 0.12) dents.push([s * Math.cos(a), z, s * Math.sin(a), w / r]); } return dents; }
export const pitDepth = r => (x, y, z) => { let h = 0; for (const p of ballPits(r)) { const c = x * p[0] + y * p[1] + z * p[2]; if (c < 0.998) continue; const e = Math.acos(Math.min(1, c)) / p[3]; if (e < 1) h -= 2.2e-5 * (p[3] * r / 3e-4) * (1 - e * e); } return h; };

// ---------- images ----------
const TEX = new URL('../../assets/tex/', import.meta.url);
const json = async f => { try { const r = await fetch(new URL(f, TEX)); return r.ok ? await r.json() : null; } catch { return null; } };
function loadImage(file) { return new Promise(res => { const i = new Image(); i.onload = () => res(i); i.onerror = () => { console.info('scan missing, using the procedural map:', file); res(null); }; i.src = new URL(file.replace(/^assets\/tex\//, ''), TEX); }); }
// Quarter turn for scans whose grain runs across the image: {"rotate": true} in the manifest. Normals turn with the picture.
function turn(im, on, normal) {
  if (!im || !on) return im; const w = im.height, h = im.width, c = document.createElement('canvas'); c.width = w; c.height = h; const g = c.getContext('2d', { willReadFrequently: true }); g.translate(0, h); g.rotate(-Math.PI / 2); g.drawImage(im, 0, 0);
  if (normal) { const d = g.getImageData(0, 0, w, h), p = d.data; for (let i = 0; i < p.length; i += 4) { const x = p[i]; p[i] = 255 - p[i + 1]; p[i + 1] = x; } g.putImageData(d, 0, 0); }
  return c;
}
export function pixels(src, w = src.width, h = src.height) {   // rows bottom up, like v
  const c = document.createElement('canvas'); c.width = w; c.height = h; const g = c.getContext('2d', { willReadFrequently: true }); g.translate(0, h); g.scale(1, -1); g.drawImage(src, 0, 0, w, h); return g.getImageData(0, 0, w, h).data;
}

const scanImage = async (file, rotate, normal) => { const i = turn(await loadImage(file), rotate, normal); if (!i) return null; const w = Math.min(1024, i.width), h = Math.round(w * i.height / i.width); return { px: pixels(i, w, h), w, h }; };
function toCanvas(px, w, h) { const c = document.createElement('canvas'); c.width = w; c.height = h; const g = c.getContext('2d'), d = g.createImageData(w, h); for (let y = 0; y < h; y++) d.data.set(px.subarray((h - 1 - y) * w * 4, (h - y) * w * 4), y * w * 4); g.putImageData(d, 0, 0); return c; }

// Decoded off the main thread. Factor 0.5 halves the image for the small texture size.
async function bitmap(file, w, h, factor) {
  const r = await fetch(new URL('gen/' + file, TEX)); if (!r.ok) throw new Error(`${file}: ${r.status}`);
  const b = await r.blob(), opt = { premultiplyAlpha: 'none', colorSpaceConversion: 'none' };
  if (factor === 1) return createImageBitmap(b, opt);
  try { return await createImageBitmap(b, { ...opt, resizeWidth: w * factor, resizeHeight: h * factor, resizeQuality: 'high' }); } catch { return createImageBitmap(b, opt); }
}
// Remembers every clone that shares its image, so the image can be swapped for another size (dimensions of a GL texture are fixed).
class PackTexture extends THREE.Texture {
  constructor(...a) { super(...a); this.source.users ??= new Set(); this.source.users.add(new WeakRef(this)); }
  copy(src) { super.copy(src); this.source.users?.add(new WeakRef(this)); return this; }
}
async function loadPack(man, { aniso, size, onStep }) {
  const idx = await json('gen/index.json'); if (!idx) return null;
  if (idx.manifest !== JSON.stringify(man)) { console.info('assets/tex/gen is older than manifest.json: run node tools/build-textures.mjs'); return null; }
  const made = new Map(), names = Object.keys(idx.textures).filter(n => !idx.textures[n].lazy); let done = 0;
  const factor = (d, s) => (s < 1024 && Math.max(d.w, d.h) > 512 ? 0.5 : 1);
  const load = async n => {
    const d = idx.textures[n], t = new PackTexture(await bitmap(d.file, d.w, d.h, factor(d, size))); made.set(n, t);
    t.name = n; t.flipY = false; t.wrapS = t.wrapT = d.clamp ? THREE.ClampToEdgeWrapping : THREE.RepeatWrapping; t.minFilter = THREE.LinearMipmapLinearFilter; t.anisotropy = aniso; t.colorSpace = d.srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace; t.repeat.set(d.repeat, d.repeat); t.userData.library = true; t.needsUpdate = true;
  };
  const link = (into, from) => { for (const [k, v] of Object.entries(from)) into[k] = v?.$ ? made.get(v.$) : v; return into; };
  try { await Promise.all(names.map(async n => { await load(n); onStep(++done / names.length, n); })); } catch (e) { console.info('texture pack incomplete, generating:', e.message); return null; }
  const sets = {}; for (const [k, v] of Object.entries(idx.sets)) sets[k] = link({}, v);
  sets.loadLazy = async key => { await Promise.all(Object.keys(idx.textures).filter(n => idx.textures[n].lazy === key && !made.has(n)).map(load)); return link(sets[key], idx.sets[key]); };
  sets.resize = async s => {   // decode first, then swap everything in one go
    const next = await Promise.all([...made].map(async ([n, t]) => { const d = idx.textures[n], f = factor(d, s); return t.image.width === Math.round(d.w * f) ? null : [t, await bitmap(d.file, d.w, d.h, f)]; }));
    for (const e of next) if (e) { const [t, im] = e, all = [...t.source.users].map(r => r.deref()).filter(Boolean); for (const u of all) u.dispose(); t.source.data?.close?.(); t.source.data = im; for (const u of all) u.needsUpdate = true; }
  };
  return sets;
}

// ---------- playfield ink ----------
// The print with hairline wear. Art alpha is ink coverage.
export function layInk(art) {
  const W = art.width, H = art.height, ppm = W / FIELD.W;
  const ink = document.createElement('canvas'); ink.width = W; ink.height = H; const q = ink.getContext('2d'), R = rng(8); q.drawImage(art, 0, 0); q.globalCompositeOperation = 'destination-out'; q.lineCap = 'round';
  for (let i = 0; i < 260; i++) { let x = R() * W, y = R() * H, a = R() * TAU; const L = (0.01 + 0.06 * R()) * ppm, t = (R() - 0.5) * 0.3; q.strokeStyle = `rgba(0,0,0,${0.05 + 0.22 * R() ** 2})`; q.lineWidth = Math.max(0.5, (0.00012 + 0.0002 * R()) * ppm); q.beginPath(); q.moveTo(x, y); for (let s = 0; s < 8; s++) { x += Math.cos(a) * L / 8; y += Math.sin(a) * L / 8; a += t; q.lineTo(x, y); } q.stroke(); }  // hairline wear
  return ink;
}
// Colour of the printed maple board.
function compositeArt(art, wood, aniso) {
  const W = art.width, H = art.height, c = document.createElement('canvas'); c.width = W; c.height = H; const g = c.getContext('2d'), im = wood.map.image, img = im.data ? toCanvas(im.data, im.width, im.height) : im, k = wood.sizeM * W / FIELD.W / img.width;
  const tile = a => { g.save(); g.globalAlpha = a; g.fillStyle = g.createPattern(img, 'repeat'); g.scale(k, k); g.fillRect(0, 0, W / k + 1, H / k + 1); g.restore(); };
  tile(1); g.drawImage(layInk(art), 0, 0); g.globalCompositeOperation = 'soft-light'; tile(0.16);   // grain telegraphs through the ink
  const t = new THREE.CanvasTexture(c); t.name = 'field_diff'; t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = aniso; return t;
}

// ---------- entry ----------
// size: 1024, or 512 for a quarter of the texture memory. source: 'pack' | 'generate' (tools/build-textures.mjs) | undefined = pack, else generate.
export async function loadTextures({ maxAnisotropy = 8, onProgress = () => {}, groove, ballRadius, size = 1024, source } = {}) {
  const aniso = Math.min(size < 1024 ? 4 : 16, maxAnisotropy), man = await json('manifest.json') || {};
  let gen = null, sets = source === 'generate' ? null : await loadPack(man, { aniso, size, onStep: onProgress });
  if (!sets) {
    gen = await import('./texgen.js'); let n = 0;
    sets = await gen.generate({ man, scanImage, groove, ballRadius, aniso, onStep: async s => { onProgress(++n / 15, s); await new Promise(r => setTimeout(r)); } });
    sets.resize = async () => {}; sets.loadLazy = async k => sets[k];
  }
  sets.ball.sample = pitDepth(ballRadius);
  sets.composite = art => ({ map: compositeArt(art, sets.wood, aniso), ...(sets.ink || gen?.inkRelief(art, { aniso })) });
  return sets;
}
