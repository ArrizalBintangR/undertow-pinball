// Colour grading: a generated 32^3 LUT applied to display encoded colour after AgX. Petrol shadows, warm brass highlights.
import * as THREE from 'three';

const smooth = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

// Display encoded rgb in, display encoded rgb out. Pure, so photo mode can share the look.
export function gradeColor(rgb) {
  const l0 = 0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2];
  // Contrast around middle grey; AgX is flat by design.
  const curve = x => { const s = x < 0.5 ? 0.5 * Math.pow(2 * x, 1.28) : 1 - 0.5 * Math.pow(2 * (1 - x), 1.18); return x + (s - x) * 0.9; };
  let c = rgb.map(curve);
  const l = 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
  const sat = 1.18 - 0.12 * smooth(0.6, 1, l0);
  c = c.map(v => l + (v - l) * sat);
  // Split tone. Offsets sum to roughly zero luminance so exposure is kept.
  const sh = (1 - smooth(0.02, 0.5, l)) * smooth(0, 0.06, l + 0.03), hi = smooth(0.45, 0.85, l) * (1 - 0.65 * smooth(0.9, 1, l));
  const shadow = [-0.020, 0.006, 0.014], high = [0.020, 0.002, -0.030];
  c = c.map((v, i) => v + shadow[i] * sh + high[i] * hi);
  // Black point keeps a trace of petrol instead of clipping to nothing.
  const black = [0.006, 0.013, 0.016];
  return c.map((v, i) => Math.min(1, Math.max(0, black[i] + v * (1 - black[i]))));
}

export function createGradeLUT(n = 32) {
  const data = new Uint8Array(n * n * n * 4);
  let i = 0;
  for (let b = 0; b < n; b++) for (let g = 0; g < n; g++) for (let r = 0; r < n; r++) {
    const o = gradeColor([r / (n - 1), g / (n - 1), b / (n - 1)]);
    for (let k = 0; k < 3; k++) data[i++] = Math.round(o[k] * 255);
    data[i++] = 255;
  }
  const t = new THREE.Data3DTexture(data, n, n, n);
  t.format = THREE.RGBAFormat; t.type = THREE.UnsignedByteType;
  t.minFilter = t.magFilter = THREE.LinearFilter;
  t.wrapS = t.wrapT = t.wrapR = THREE.ClampToEdgeWrapping;
  t.unpackAlignment = 1; t.needsUpdate = true;
  t.name = 'gradeLUT';
  return t;
}
