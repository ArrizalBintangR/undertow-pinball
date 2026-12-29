// Minimal 8 bit PNG writer (grey or RGB) with per row filter choice.
import { deflateSync, crc32 } from 'node:zlib';
import { writeFileSync } from 'node:fs';
const chunk = (type, data) => {
  const b = Buffer.alloc(12 + data.length);
  b.writeUInt32BE(data.length, 0); b.write(type, 4, 'latin1'); data.copy(b, 8);
  b.writeUInt32BE(crc32(b.subarray(4, 8 + data.length)), 8 + data.length);
  return b;
};
export function writePNG(file, w, h, ch, px) {
  const row = w * ch, raw = Buffer.alloc((row + 1) * h), zero = new Uint8Array(row), cand = [0, 1, 2, 3, 4].map(() => new Uint8Array(row));
  for (let y = 0; y < h; y++) {
    const cur = px.subarray(y * row, y * row + row), up = y ? px.subarray((y - 1) * row, y * row) : zero;
    let bestF = 0, bestS = Infinity;
    for (let f = 0; f < 5; f++) {
      let s = 0; const o = cand[f];
      for (let i = 0; i < row; i++) {
        const a = i >= ch ? cur[i - ch] : 0, b = up[i], c = i >= ch ? up[i - ch] : 0;
        let p = 0;
        if (f === 1) p = a; else if (f === 2) p = b; else if (f === 3) p = (a + b) >> 1;
        else if (f === 4) { const q = a + b - c, pa = Math.abs(q - a), pb = Math.abs(q - b), pc = Math.abs(q - c); p = pa <= pb && pa <= pc ? a : pb <= pc ? b : c; }
        const v = (cur[i] - p) & 255; o[i] = v; s += v < 128 ? v : 256 - v;
      }
      if (s < bestS) { bestS = s; bestF = f; }
    }
    raw[y * (row + 1)] = bestF; raw.set(cand[bestF], y * (row + 1) + 1);
  }
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = ch === 1 ? 0 : 2;
  const out = Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0))]);
  writeFileSync(file, out);
  return out.length;
}
