// Builds the static scene for the baker: the real table when js/scene/table.js exists, otherwise a stand-in from config.js.
import './hooks.mjs';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { ROOT } from './hooks.mjs';
const THREE = await import('three');      // dynamic: static imports link before the hooks register
const { MeshBVH, SAH } = await import('three-mesh-bvh');
import * as C from '../../js/config.js';
import { KEY_LIGHT, BULB_RADIUS, bulbIntensity } from '../../js/render/keylight.js';
import { KIND, MAT_STRIDE, flattenTriangles, buildRig } from '../../js/render/photons.js';

const { FIELD, WALLS, BUMPERS, SLINGS, RAMP, CABINET, toLocal } = C;

async function realTable() {
  const file = path.join(ROOT, 'js/scene/table.js');
  if (!existsSync(file)) return null;
  const { createTable } = await import(file);
  const matFile = path.join(ROOT, 'js/scene/materials.js');
  const mats = existsSync(matFile) ? (await import(matFile)).stubMaterials() : plainMaterials();
  return { ...createTable(mats, { detail: 'photo' }), mats, real: true };
}

// Only used until js/scene/materials.js provides stubMaterials().
function plainMaterials() {
  const P = (name, color, o = {}) => new THREE.MeshPhysicalMaterial({ name, color, roughness: 0.45, ...o });
  const metal = { metalness: 1 }, m = {
    playfield: P('playfield', '#24535a'), wood: P('wood', '#8a6238'), cabinet: P('cabinet', '#0b3b3f'), brushedSteel: P('brushedSteel', '#c4c4c4', { ...metal, roughness: 0.28 }),
    chrome: P('chrome', '#e8e8e8', { ...metal, roughness: 0.05 }), brass: P('brass', '#c79a52', { ...metal, roughness: 0.22 }), rubber: P('rubber', '#d9ccb2'), plastic: P('plastic', '#e8dcc2'), bumperCap: P('bumperCap', '#ff5a3c'),
    acrylic: P('acrylic', '#f2f8f6', { transmission: 1, roughness: 0.02, ior: 1.49, thickness: 0.003 }), glass: P('glass', '#ffffff', { transmission: 1, roughness: 0 }), target: P('target', '#ff5a3c'), leather: P('leather', '#111111'),
    bulb: P('bulb', '#ffffff', { transmission: 1 }), ball: P('ball', '#f0f0f0', { ...metal, roughness: 0.03 }), blackMetal: P('blackMetal', '#151515'),
  };
  return { ...m, insert: c => P('insert', c, { transmission: 0.4 }) };
}

function standIn() {
  const M = (color, o = {}) => new THREE.MeshPhysicalMaterial({ color, roughness: 0.5, ...o });
  const mats = {
    playfield: M('#24535a'), cabinet: M('#0b3b3f'), wood: M('#8a6238'), chrome: M('#e8e8e8', { metalness: 1, roughness: 0.06 }), rubber: M('#e9e0cc'),
    brushedSteel: M('#c4c4c4', { metalness: 1, roughness: 0.28 }), plastic: M('#ff5a3c'), bumperCap: M('#f1e6d0'), blackMetal: M('#151515'),
    acrylic: M('#eef6f4', { transmission: 1, roughness: 0.02, ior: 1.49, thickness: 0.003 }),
  };
  const root = new THREE.Group(), pf = new THREE.Group(); pf.rotation.x = FIELD.pitch; root.add(pf);
  const add = (name, g, m, x = 0, y = 0, z = 0, ry = 0) => { const o = new THREE.Mesh(g, m); o.name = name; o.position.set(x, y, z); o.rotation.y = ry; pf.add(o); return o; };
  const surf = new THREE.PlaneGeometry(FIELD.W, FIELD.L); surf.rotateX(-Math.PI / 2); add('playfieldSurface', surf, mats.playfield);
  const seg = (a, b, t, h, m, y = 0) => { const p = toLocal(...a), q = toLocal(...b), l = Math.hypot(q[0] - p[0], q[2] - p[2]); add('wall', new THREE.BoxGeometry(l + t * 0.5, h, t), m, (p[0] + q[0]) / 2, y + h / 2, (p[2] + q[2]) / 2, -Math.atan2(q[2] - p[2], q[0] - p[0])); };
  for (const w of WALLS) for (let i = 1; i < w.pts.length; i++) seg(w.pts[i - 1], w.pts[i], Math.max(w.t, 0.002), w.kind === 'wire' ? 0.02 : 0.028, w.kind === 'wire' ? mats.brushedSteel : mats.wood);
  for (let i = 0; i < 48; i++) { const a = i / 48 * Math.PI, b = (i + 1) / 48 * Math.PI, A = FIELD.arch; seg([A.x + A.r * Math.cos(a), A.y + A.r * Math.sin(a)], [A.x + A.r * Math.cos(b), A.y + A.r * Math.sin(b)], 0.002, 0.028, mats.brushedSteel); }
  for (const b of BUMPERS) { const p = toLocal(b.x, b.y); add('bumper', new THREE.CylinderGeometry(0.02, 0.022, 0.03, 48), mats.plastic, p[0], 0.015, p[2]); add('cap', new THREE.CylinderGeometry(0.03, 0.034, 0.008, 48), mats.bumperCap, p[0], 0.04, p[2]); }
  for (const s of SLINGS) for (let i = 0; i < 3; i++) seg(s.v[i], s.v[(i + 1) % 3], 0.008, 0.02, mats.rubber);
  for (const x of [-1, 1]) add('side', new THREE.BoxGeometry(CABINET.wallT, 0.45, FIELD.L), mats.cabinet, x * (FIELD.W / 2 + CABINET.wallT / 2), -0.13, 0);
  const curve = new THREE.CatmullRomCurve3(RAMP.path.map(p => new THREE.Vector3(...toLocal(p[0], p[1], p[2] + 0.003))));
  const w = RAMP.width / 2, t = RAMP.thickness, s = new THREE.Shape([[-w - t, 0], [w + t, 0], [w + t, RAMP.wall], [w, RAMP.wall], [w, t], [-w, t], [-w, RAMP.wall], [-w - t, RAMP.wall]].map(p => new THREE.Vector2(p[1], p[0])));
  const N = 120, pos = [], pts = s.getPoints();
  const ring = i => { const c = curve.getPointAt(i / N), d = curve.getTangentAt(i / N), r = new THREE.Vector3(-d.z, 0, d.x).normalize(); return pts.map(q => [c.x + r.x * q.y, c.y + q.x, c.z + r.z * q.y]); };
  for (let i = 0; i < N; i++) { const A = ring(i), B = ring(i + 1); for (let k = 0; k < A.length; k++) { const n = (k + 1) % A.length; pos.push(...A[k], ...A[n], ...B[k], ...A[n], ...B[n], ...B[k]); } }
  const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.computeVertexNormals(); add('ramp', g, mats.acrylic);
  return { root, playfield: pf, mats, real: false };
}

// The table mounts some bulbs beside their config position; its own list wins.
const bulbList = t => C.GI_BULBS.map((b, i) => ({ ...b, ...(t.giPositions?.[i] ?? {}) }));

export async function buildScene(log = console.log) {
  let table = null;
  try { table = await realTable(); } catch (e) { log('real table failed, using the stand-in:', e.stack); }
  table ??= standIn();
  const { root, playfield, mats } = table;
  root.updateMatrixWorld(true);
  const keyOf = new Map(Object.entries(mats).filter(([, v]) => v?.isMaterial).map(([k, v]) => [v, k]));
  const matIds = new Map(), M = [], pos = [], nrm = [], triMat = [], skipped = [], used = {};
  const addMat = (m, receiver) => {
    const id = `${m.uuid}${receiver}`;
    if (matIds.has(id)) return matIds.get(id);
    const key = keyOf.get(m) ?? m.name ?? '';
    let kind = KIND.DIFFUSE;
    if (receiver) kind = KIND.RECEIVER;
    else if (/^(plastic|bumperCap|target)/.test(key)) kind = KIND.TRANSLUCENT;
    else if (m.transmission > 0.5 && m.roughness < 0.3) kind = KIND.GLASS;
    else if (m.transmission > 0.2) kind = KIND.TRANSLUCENT;
    else if (m.metalness > 0.5) kind = KIND.METAL;
    const a = m.attenuationColor ?? { r: 1, g: 1, b: 1 }, ad = Number.isFinite(m.attenuationDistance) ? m.attenuationDistance : 0;
    const cap = c => Math.min(c, 0.9);
    M.push(kind, m.roughness ?? 0.5, m.ior ?? 1.5, cap(m.color.r), cap(m.color.g), cap(m.color.b), Math.max(a.r, 1e-3), Math.max(a.g, 1e-3), Math.max(a.b, 1e-3), ad, 0, m.transmission ?? 0);
    if (kind === KIND.GLASS || kind === KIND.METAL) M.splice(M.length - 9, 3, m.color.r, m.color.g, m.color.b);
    matIds.set(id, matIds.size); used[key || m.uuid] = Object.keys(KIND)[kind];
    return matIds.size - 1;
  };
  const v = new THREE.Vector3(), nm = new THREE.Matrix3(), im = new THREE.Matrix4();
  const visit = (o, dyn) => {
    if (o.visible === false) return;
    dyn ||= !!o.userData.dynamic;
    if (o.isMesh && !dyn) {
      const list = Array.isArray(o.material) ? o.material : [o.material], key = keyOf.get(list[0]) ?? list[0].name ?? '';
      const top = key === 'glass', bulb = /^(bulb|filament)/.test(key) || o.userData.bulb;
      if (top || bulb || o.userData.noBake) skipped.push(o.name);
      else {
        const g = o.geometry, idx = g.index, P = g.attributes.position; if (!g.attributes.normal) g.computeVertexNormals(); const N = g.attributes.normal;
        const total = idx ? idx.count : P.count, groups = Array.isArray(o.material) && g.groups.length ? g.groups : [{ start: 0, count: total, materialIndex: 0 }];
        const copies = o.isInstancedMesh ? o.count : 1;
        for (let c = 0; c < copies; c++) {
          im.copy(o.matrixWorld); if (o.isInstancedMesh) { const t = new THREE.Matrix4(); o.getMatrixAt(c, t); im.multiply(t); }
          nm.getNormalMatrix(im); const flip = im.determinant() < 0;
          for (const gr of groups) {
            const id = addMat(list[gr.materialIndex] ?? list[0], o.name === 'playfieldSurface');
            for (let i = gr.start; i < Math.min(gr.start + gr.count, total); i += 3) {
              for (let k = 0; k < 3; k++) {
                const j = i + (flip ? 2 - k : k), q = idx ? idx.getX(j) : j;
                v.fromBufferAttribute(P, q).applyMatrix4(im); pos.push(v.x, v.y, v.z);
                v.fromBufferAttribute(N, q).applyMatrix3(nm).normalize(); nrm.push(v.x, v.y, v.z);
              }
              triMat.push(id);
            }
          }
        }
      }
    }
    for (const c of o.children) visit(c, dyn);
  };
  visit(root, false);

  const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  const index = new Uint32Array(pos.length / 3); for (let i = 0; i < index.length; i++) index[i] = i;
  g.setIndex(new THREE.BufferAttribute(index, 1));
  const bvh = new MeshBVH(g, { strategy: SAH, maxLeafTris: 4, maxDepth: 60 });
  const ord = g.index.array, count = triMat.length;
  const flat = flattenTriangles({ order: null, count, corner: (t, k) => ord[t * 3 + k], position: pos, normal: nrm, triMat: t => triMat[(ord[t * 3] / 3) | 0] });
  const share = a => { const s = new SharedArrayBuffer(a.byteLength); new Uint8Array(s).set(new Uint8Array(a.buffer ?? a, a.byteOffset ?? 0, a.byteLength)); return s; };
  const linear = c => new THREE.Color(c).toArray();
  const rig = buildRig({ KEY_LIGHT, bulbs: bulbList(table), bulbRadius: BULB_RADIUS, bulbIntensity, linear, field: FIELD, matrix: playfield.matrixWorld.elements });
  const albedoFile = path.join(import.meta.dirname, 'playfield_albedo.json');
  const albedo = existsSync(albedoFile) ? JSON.parse(readFileSync(albedoFile)) : null;
  const matrix = playfield.matrixWorld.toArray(), inverse = playfield.matrixWorld.clone().invert().toArray();
  log(`${table.real ? 'real table' : 'STAND-IN geometry'}: ${count} static triangles, ${matIds.size} materials`, JSON.stringify(used), `skipped: ${skipped.join(' ')}`);
  return { real: table.real, count, nodes: share(bvh._roots[0]), tri: share(flat.tri), nrm: share(flat.nrm), mat: share(flat.mat), M: Float32Array.from(M), rig, albedo, matrix, inverse, field: { W: FIELD.W, L: FIELD.L } };
}
