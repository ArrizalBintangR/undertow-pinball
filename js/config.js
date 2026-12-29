// Single source of truth for the table. SI units: metres, kilograms, seconds, radians.
// Field space: x to the player's right, y up the table from the drain (0) to the arch (L).
// Pure data, no DOM or three.js, so Node tests and the light baker can import it.

export const FIELD = {
  W: 0.514, L: 1.067,            // 20.25 x 42 in, a standard playfield
  xMin: -0.250, xMax: 0.250,     // inner faces of the side rails
  pitch: 6.5 * Math.PI / 180,
  arch: { x: 0, y: 0.807, r: 0.250 },   // half circle closing the top
  playCx: -0.022,                // centre line of the area left of the shooter lane
  drainY: 0.020,                 // ball centre below this is lost (outside the shooter lane)
};

export const BALL = { r: 0.0135, mass: 0.0806 };   // 1 1/16 in, 80.6 g steel

export const SHOOTER = { x0: 0.212, x1: 0.250, restY: 0.110, maxV: 2.7, minV: 1.1 };

const m = x => 2 * FIELD.playCx - x;   // mirror across the play centre line
const mp = ([x, y]) => [m(x), y];

export const FLIPPERS = {
  length: 0.076, rBase: 0.0105, rTip: 0.0062, height: 0.022,
  rest: -28 * Math.PI / 180, up: 28 * Math.PI / 180, // angle above horizontal, towards the centre
  left: { x: -0.115, y: 0.170 }, right: { x: m(-0.115), y: 0.170 },
};

// kind: 'wall' = wood/plastic rail, 'wire' = steel wire guide, 'post' = rubbered post. t = full thickness.
export const WALLS = [
  { id: 'railL',   kind: 'wall', t: 0, pts: [[-0.250, 0], [-0.250, 0.807]] },
  { id: 'railR',   kind: 'wall', t: 0, pts: [[0.250, 0], [0.250, 0.807]] },
  { id: 'divider', kind: 'wall', t: 0.008, pts: [[0.208, 0], [0.208, 0.790]] },
  { id: 'inL',  kind: 'wire', t: 0.004, pts: [[-0.209, 0.300], [-0.209, 0.2305], [-0.124, 0.1845]] },
  { id: 'inR',  kind: 'wire', t: 0.004, pts: [[-0.209, 0.300], [-0.209, 0.2305], [-0.124, 0.1845]].map(mp) },
  { id: 'orbit', kind: 'wire', t: 0.004, pts: [[-0.196, 0.615], [-0.196, 0.700]] },
  { id: 'bank', kind: 'wall', t: 0, pts: [[-0.250, 0.605], [-0.240, 0.575], [-0.240, 0.425]] },   // behind the drop targets
  { id: 'deflL', kind: 'wire', t: 0.004, pts: [[-0.240, 0.425], [-0.220, 0.365], [-0.220, 0.350], [-0.250, 0.325]] },   // keep balls off the outlanes
  { id: 'deflR', kind: 'wire', t: 0.004, pts: [[-0.240, 0.425], [-0.220, 0.365], [-0.220, 0.350], [-0.250, 0.325]].map(mp) },
  ...[-0.097, -0.047, 0.003, 0.053].map((x, i) => ({ id: `lane${i}`, kind: 'wire', t: 0.005, pts: [[x, 0.845], [x, 0.895]] })),
];

// One-way gate at the top of the shooter lane: passable only when moving up (+y). Sloped so balls roll left off it.
export const GATE = { a: [0.208, 0.790], b: [0.250, 0.830] };

// Triangles; the edge v[0]->v[2] is the live kicker face (faces the centre). r = rubber radius.
export const SLINGS = [
  { id: 'slingL', r: 0.004, v: [[-0.168, 0.330], [-0.168, 0.252], [-0.112, 0.220]], kick: 1.5 },
  { id: 'slingR', r: 0.004, v: [[-0.168, 0.330], [-0.168, 0.252], [-0.112, 0.220]].map(mp), kick: 1.5 },
];

export const BUMPERS = [
  { id: 'bump0', x: -0.085, y: 0.740, r: 0.030, kick: 1.7 },
  { id: 'bump1', x: 0.045,  y: 0.740, r: 0.030, kick: 1.7 },
  { id: 'bump2', x: -0.020, y: 0.635, r: 0.030, kick: 1.7 },
];

// Drop target bank against the left rail, facing right. Segment along y, front face at x.
export const DROPS = [0, 1, 2, 3].map(i => ({ id: `drop${i}`, x: -0.234, y0: 0.440 + i * 0.031, y1: 0.467 + i * 0.031, h: 0.026 }));

export const ROLLOVERS = [
  ...[-0.072, -0.022, 0.028].map((x, i) => ({ id: `top${i}`, x, y: 0.870, r: 0.012 })),
  { id: 'outL', x: -0.2295, y: 0.250, r: 0.013 }, { id: 'inlaneL', x: -0.1885, y: 0.280, r: 0.013 },
  { id: 'outR', x: 0.1845, y: 0.250, r: 0.013 }, { id: 'inlaneR', x: 0.1445, y: 0.280, r: 0.013 },
];

export const SPINNER = { id: 'spinner', a: [-0.250, 0.650], b: [-0.196, 0.650], h: 0.030 };

// Clear acrylic ramp. A ball crossing `mouth` moving up faster than minV rides `path` ([x, y, height of the ramp floor]),
// then drops into the right inlane. `foot` is the solid footprint at playfield level: a collider except for the mouth edge
// foot[0]->foot[1]; a slow ball that enters the mouth rolls back out of it.
export const RAMP = {
  id: 'ramp', width: 0.040, wall: 0.020, thickness: 0.003, minV: 1.15, exitV: 0.45,
  mouth: { a: [0.081, 0.455], b: [0.139, 0.455] },
  foot: [[0.081, 0.455], [0.139, 0.455], [0.152, 0.580], [0.129, 0.612], [0.106, 0.580]],
  path: [[0.110, 0.455, 0], [0.119, 0.510, 0.012], [0.130, 0.580, 0.036], [0.139, 0.660, 0.060], [0.142, 0.720, 0.070],
         [0.152, 0.760, 0.073], [0.170, 0.772, 0.073], [0.185, 0.755, 0.071], [0.187, 0.700, 0.068], [0.187, 0.560, 0.059],
         [0.184, 0.440, 0.050], [0.170, 0.390, 0.046], [0.150, 0.355, 0.040], [0.1445, 0.335, 0.036]],
};

// Playfield inserts: translucent lamps set flush in the wood. key = lamp name driven by game.lamps (0..1).
export const INSERTS = [
  { key: 'top0', x: -0.072, y: 0.822, shape: 'circle', r: 0.009, color: '#ffd9a0' },
  { key: 'top1', x: -0.022, y: 0.822, shape: 'circle', r: 0.009, color: '#ffd9a0' },
  { key: 'top2', x: 0.028,  y: 0.822, shape: 'circle', r: 0.009, color: '#ffd9a0' },
  ...[0, 1, 2, 3].map(i => ({ key: `drop${i}`, x: -0.205, y: 0.4535 + i * 0.031, shape: 'arrow', dir: Math.PI, r: 0.009, color: '#ff5a3c' })),
  { key: 'ramp',   x: 0.104,  y: 0.420, shape: 'arrow', dir: Math.PI / 2, r: 0.013, color: '#7fe3d0' },
  { key: 'orbit',  x: -0.222, y: 0.575, shape: 'arrow', dir: Math.PI / 2, r: 0.011, color: '#7fe3d0' },
  { key: 'mult2',  x: -0.082, y: 0.330, shape: 'circle', r: 0.011, color: '#f1e6d0' },
  { key: 'mult3',  x: -0.052, y: 0.345, shape: 'circle', r: 0.011, color: '#f1e6d0' },
  { key: 'mult4',  x: -0.022, y: 0.350, shape: 'circle', r: 0.011, color: '#f1e6d0' },
  { key: 'mult5',  x: 0.008,  y: 0.345, shape: 'circle', r: 0.011, color: '#f1e6d0' },
  { key: 'mult6',  x: 0.038,  y: 0.330, shape: 'circle', r: 0.011, color: '#f1e6d0' },
  { key: 'multiball', x: -0.022, y: 0.445, shape: 'circle', r: 0.020, color: '#ff5a3c' },
  { key: 'shootAgain', x: -0.022, y: 0.110, shape: 'circle', r: 0.013, color: '#ff5a3c' },
  { key: 'outL', x: -0.2295, y: 0.205, shape: 'circle', r: 0.008, color: '#ffd9a0' },
  { key: 'outR', x: 0.1845,  y: 0.205, shape: 'circle', r: 0.008, color: '#ffd9a0' },
];

// General illumination: small warm bulbs standing on the playfield (height h of the filament).
export const GI_BULBS = [
  [-0.150, 0.262], [0.106, 0.262], [-0.2445, 0.500], [0.128, 0.575], [-0.097, 0.870, 0.034], [0.053, 0.870, 0.034], [-0.237, 0.368], [0.193, 0.368],
].map(([x, y, h = 0.022]) => ({ x, y, h, color: '#ffb469', lumens: 9 }));

// Cabinet: outer body around the playfield.
export const CABINET = {
  wallT: 0.019, sideAbove: 0.055, depth: 0.32, glassT: 0.005, glassAbove: 0.095, lockbar: 0.045, chamfer: 0.003,
  backbox: { w: 0.70, h: 0.62, d: 0.22 }, legH: 0.72,
};

export const PALETTE = { petrol: '#0b3b3f', deep: '#06262b', coral: '#ff5a3c', bone: '#f1e6d0', brass: '#b98a45', kelp: '#7fe3d0' };

// Field point -> position in the playfield group's local space (three.js: x right, y up off the wood, z towards the player).
export const toLocal = (x, y, h = 0) => [x, h, FIELD.L / 2 - y];
