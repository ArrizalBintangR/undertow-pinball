// Radiance .hdr (RGBE, new RLE) reader. Returns linear floats, top row first.
import { readFileSync } from 'node:fs';

export function readHDR(path) {
  const b = readFileSync(path);
  let p = 0;
  const line = () => { let s = ''; while (b[p] !== 10) s += String.fromCharCode(b[p++]); p++; return s; };
  let l;
  while ((l = line()) !== '');
  const m = /-Y (\d+) \+X (\d+)/.exec(line());
  if (!m) throw new Error(`unsupported HDR orientation in ${path}`);
  const h = +m[1], w = +m[2], data = new Float32Array(w * h * 3), scan = new Uint8Array(w * 4);
  for (let y = 0; y < h; y++) {
    if (b[p] === 2 && b[p + 1] === 2 && ((b[p + 2] << 8) | b[p + 3]) === w) {
      p += 4;
      for (let c = 0; c < 4; c++) {
        let x = 0;
        while (x < w) {
          let n = b[p++];
          if (n > 128) { n -= 128; const v = b[p++]; while (n--) scan[c * w + x++] = v; }
          else while (n--) scan[c * w + x++] = b[p++];
        }
      }
    } else {
      for (let x = 0; x < w; x++) for (let c = 0; c < 4; c++) scan[c * w + x] = b[p++];
    }
    for (let x = 0; x < w; x++) {
      const e = scan[3 * w + x], f = e ? 2 ** (e - 136) : 0, i = (y * w + x) * 3;
      data[i] = scan[x] * f; data[i + 1] = scan[w + x] * f; data[i + 2] = scan[2 * w + x] * f;
    }
  }
  return { w, h, data };
}
