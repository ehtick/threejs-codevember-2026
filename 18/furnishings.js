import { Color, Group, Mesh, MeshBasicNodeMaterial, MeshStandardNodeMaterial } from 'three/webgpu';
import { attribute, positionGeometry, positionLocal, smoothstep, vec3 } from 'three/tsl';
import { thinLine } from './materials.js';
import { MeshBuilder, profile, linePath, circlePath, archPath } from './geometry.js';
import { arch, circle, lancet } from './arch.js';
import { derived, NAVE, M, PORTAL, PORTALS } from './cathedral.js';

// The fittings of Notre-Dame d'Amiens, where they stand today:
//   chairs      rush-seated chairs in rows either side of a central walk,
//               from the labyrinth to the crossing (the west of the nave
//               is kept clear round the labyrinth);
//   pulpit      the gilded Baroque pulpit (Dupuis, 1773) on a north pier
//               two bays west of the crossing: three Virtues bear the tub,
//               an oak back panel with a gilt glory, a valance of swags
//               under the sounding board, an angel crowning it, a stair;
//   pier altars two Baroque altars against the western crossing piers,
//               facing the nave — twisted columns, a statue in a niche —
//               each with an iron stand of votive candles;
//   choir gate  wrought iron across the choir's west entrance, gilt crest;
//   choir       benches between the stalls (cathedral.js), four crystal
//               chandeliers with candle bulbs hung on red cords;
//   sanctuary   the high altar on three steps, its candlesticks, and behind
//               it the Gloire (Christophle and Dupuis, 1768): gilded clouds
//               with cherubs rising to a sunburst round the Trinity, two
//               kneeling angels;
//   organ       the great organ (case of 1429) on a gallery across the west
//               end, under the rose: towers and flats of pipes in a
//               Flamboyant case;
//   portals     the three portals' sculpture (jamb and trumeau figures
//               under canopies, archivolts, the tympanum) and their oak
//               doors with scrolled ironwork.
// All geometry, merged per material: oak, gilding and stone (on the stone
// material: paint 1 is gilding, 4 carved stone), brass, iron, rush, wax,
// tin, crystal, the cords, and the flames and bulbs, which glow.
const EAST = 1;

export function createFurnishings({ stone, brass, oak, oakPanels }) {
  const b = Object.fromEntries(['gilt', 'oak', 'oakPanels', 'metal', 'iron', 'rush', 'wax', 'flame', 'tin', 'crystal', 'cord'].map(k => [k, new MeshBuilder()]));
  const candles = [];

  chairs(b, pulpitAt);
  choirBenches(b);
  pulpit(b, pulpitAt);
  for (const s of [-1, 1]) pierAltar(b, s, candles);
  choirGate(b);
  sanctuary(b, candles);
  organ(b);
  portalDoors(b);
  portalSculpture(b);
  for (const [x, z] of [[-2.9, 3.5 * M], [2.9, 3.5 * M], [-2.9, 4.6 * M], [2.9, 4.6 * M]]) chandelier(b, x, 7.2, z);
  for (const c of candles) candle(b, ...c);

  const materials = {
    gilt: stone, oak, oakPanels, metal: brass, iron: createIron(), rush: createRush(), wax: createWax(),
    flame: createFlame(), tin: createTin(), crystal: createCrystal(), cord: createCord()
  };
  const group = new Group(), meshes = {};
  for (const [key, builder] of Object.entries(b)) {
    if (!builder.count) continue;
    const mesh = meshes[key] = new Mesh(builder.geometry(), materials[key]);
    mesh.name = key[0].toUpperCase() + key.slice(1);
    mesh.matrixAutoUpdate = false;
    group.add(mesh);
  }
  return {
    group, meshes,
    // Baked with the building: the gilding and oak.
    baked: [meshes.gilt, meshes.oak, meshes.oakPanels].filter(Boolean),
    // What casts shadows: everything but the flames.
    solid: Object.entries(meshes).filter(([key]) => key !== 'flame').map(([, mesh]) => mesh)
  };
}

// The pulpit's pier: the north arcade (+x), two bays west of the crossing.
const pulpitAt = { x: M, z: derived.boundary(NAVE.bays - 2) };

// Rows of rush-seated chairs facing east, 52 cm apart, rows 90 cm apart,
// from the labyrinth's east edge to the crossing, a 2.6 m walk between.
function chairs(b, avoid) {
  const first = derived.centre(NAVE.pendulumBay) + 7.6, last = derived.z1 - 1.4;
  for (let z = first; z <= last; z += .9) for (const s of [-1, 1]) for (let k = 0; k < 9; k++) {
    const x = s * (1.55 + k * .52);
    // Clear of the pulpit and its stair.
    if (s * Math.sign(avoid.x) > 0 && Math.abs(x) > 3.9 && z > avoid.z - 4.6 && z < avoid.z + 1.8) continue;
    chair(b, x, z);
  }
}

// A rush-seated chair (chaise paillée): legs 3 cm square, a 40 × 38 cm seat
// at 45 cm, back posts to 92 cm with three rails, two side stretchers.
function chair(b, x, z) {
  const w = .2, d = .19, f = EAST, front = z + d * f, back = z - d * f;
  const post = (px, pz, top) => b.oak.box(px - .016, 0, pz - .016, px + .016, top, pz + .016);
  post(x - w, front, .45); post(x + w, front, .45);
  post(x - w, back, .92); post(x + w, back, .92);
  b.rush.box(x - w, .425, Math.min(front, back), x + w, .46, Math.max(front, back));
  for (const y of [.6, .72, .84]) b.oak.box(x - w, y, back - .012, x + w, y + .045, back + .012);
  for (const xx of [x - w, x + w]) b.oak.box(xx - .01, .16, Math.min(front, back), xx + .01, .185, Math.max(front, back));
}

// Plain oak benches with backs, facing east, in the choir between the stalls.
function choirBenches(b) {
  for (let z = 2 * M + 2.6; z <= 4.6 * M; z += 1.05) for (const s of [-1, 1]) {
    const x0 = s * 1.1, x1 = s * 4.9, lo = Math.min(x0, x1), hi = Math.max(x0, x1);
    b.oak.box(lo, .42, z - .2, hi, .46, z + .2);
    b.oak.box(lo, .5, z - .26, hi, .9, z - .23);
    b.oak.box(lo, .88, z - .29, hi, .92, z - .2);
    for (const ex of [lo + .03, hi - .03]) b.oakPanels.box(ex - .025, 0, z - .3, ex + .025, .95, z + .22);
  }
}

// A rough ellipsoid with a few slow bumps: clouds, drapery, sculpture seen
// from a distance.
function blob(builder, [cx, cy, cz], [rx, ry, rz], seed = 0, nu = 14, nv = 9) {
  const bump = (t, p) => 1 + .1 * Math.sin(3 * t + seed * 1.7) * Math.sin(2 * p + seed) + .05 * Math.sin(7 * t + seed * 3.1);
  builder.surface((u, v) => {
    const t = u * Math.PI * 2, p = v * Math.PI, k = bump(t, p);
    return [cx + Math.cos(t) * Math.sin(p) * rx * k, cy - Math.cos(p) * ry * k, cz + Math.sin(t) * Math.sin(p) * rz * k];
  }, nu, nv, q => [q[0] - cx, q[1] - cy, q[2] - cz]);
}

// A standing or kneeling figure `h` tall: robe, shoulders, head, and wings
// for angels.
// Gilded, like the rest of the Baroque work.
function figure(builder, x, y, z, h, { wings = false, kneel = false, facing = [0, 0, 1], seed = 0 } = {}) {
  builder.painted(1, () => statue(builder, x, y, z, h, { wings, kneel, facing, seed }));
}
function statue(builder, x, y, z, h, { wings, kneel, facing, seed }) {
  const robe = kneel ? .55 : .78;
  blob(builder, [x, y + h * robe / 2, z], [h * .19, h * robe / 2, h * .15], seed, 10, 7);
  blob(builder, [x, y + h * (robe + .08), z], [h * .14, h * .1, h * .12], seed + 1, 8, 5);
  blob(builder, [x, y + h * (robe + .2), z], [h * .075, h * .085, h * .075], seed + 2, 8, 6);
  if (wings) for (const s of [-1, 1]) {
    const side = [facing[2] * s, 0, -facing[0] * s];
    blob(builder, [x + side[0] * h * .16 - facing[0] * h * .12, y + h * (robe + .05), z + side[2] * h * .16 - facing[2] * h * .12], [h * .08 + Math.abs(side[0]) * h * .1, h * .3, h * .08 + Math.abs(side[2]) * h * .1], seed + 3 + s, 8, 6);
  }
}

// The pulpit against the pier at `at`, facing into the nave (−x).
function pulpit(b, at) {
  const x = at.x - 2.0, z = at.z, top = 2.55;
  b.gilt.painted(1, () => {
    b.gilt.lathe([[.5, 0], [.5, .18], [.36, .3], [.24, .5], [.2, 1.9], [.38, 2.2], [.62, 2.42], [.66, top]], x, z, 24);
    // The tub, rounded, its rim, and the reading desk.
    b.gilt.lathe([[.66, top], [.86, top + .15], [.95, top + .5], [.9, top + .9], [.98, top + 1.05], [.98, top + 1.12], [.9, top + 1.12]], x, z, 32);
    b.gilt.box(x - .35, top + 1.1, z - .3, x - .05, top + 1.2, z + .3);
    // The sounding board.
    b.gilt.lathe([[1.3, 7.6], [1.45, 7.72], [1.45, 7.98], [1.2, 8.15], [.6, 8.35], [0, 8.4]], x, z, 32);
    b.gilt.lathe([[0, 7.6], [1.3, 7.6]], x, z, 32);
    // Its valance: gilt cloth hanging from the rim in sixteen swags, falling
    // in folds, caught up at a tassel between each.
    const swag = t => .32 - .14 * Math.cos(16 * t) ** 2;
    b.gilt.surface((u, v) => {
      const t = u * Math.PI * 2, r = 1.38 + .018 * Math.sin(64 * t) + .03 * v * Math.sin(16 * t) ** 2;
      return [x + Math.cos(t) * r, 7.6 - v * swag(t), z + Math.sin(t) * r];
    }, 192, 3, q => [q[0] - x, 0, q[2] - z]);
    for (let k = 0; k < 16; k++) {
      const t = k / 16 * Math.PI * 2, tx = x + Math.cos(t) * 1.4, tz = z + Math.sin(t) * 1.4, y = 7.6 - swag(t);
      b.gilt.lathe([[0, y - .2], [.035, y - .17], [.045, y - .08], [.02, y - .03], [.03, y], [0, y + .02]], tx, tz, 8);
    }
  });
  // The back panel up the pier: dark oak in a gilt frame, a gilt glory at
  // its middle (gilt all over, it was a flat mirror of the sun).
  const panelFront = x + .5, y0 = top + 1.1, y1 = 7.6;
  b.oakPanels.box(panelFront, y0, z - .6, x + .9, y1, z + .6);
  b.gilt.painted(1, () => {
    for (const [za, zb, ya, yb] of [[-.6, .6, y0, y0 + .08], [-.6, .6, y1 - .08, y1], [-.6, -.52, y0, y1], [.52, .6, y0, y1]]) b.gilt.box(panelFront - .05, ya, z + za, panelFront, yb, z + zb);
    for (const [za, zb, ya, yb] of [[-.42, .42, y0 + .2, y0 + .24], [-.42, .42, y1 - .24, y1 - .2], [-.42, -.38, y0 + .2, y1 - .2], [.38, .42, y0 + .2, y1 - .2]]) b.gilt.box(panelFront - .025, ya, z + za, panelFront, yb, z + zb);
    const cy = (y0 + y1) / 2 + .2;
    b.gilt.slab(circle(0, 0, .26, 32), [circle(0, 0, .2, 32)], [panelFront - .02, cy, z], [0, 0, 1], [0, 1, 0], [-1, 0, 0], .04);
    for (let k = 0; k < 16; k++) {
      const t = k / 16 * Math.PI * 2, r0 = .28, r1 = k % 2 ? .4 : .5;
      b.gilt.slab([[Math.cos(t - .06) * r0, Math.sin(t - .06) * r0], [Math.cos(t) * r1, Math.sin(t) * r1], [Math.cos(t + .06) * r0, Math.sin(t + .06) * r0]], [], [panelFront - .015, cy, z], [0, 0, 1], [0, 1, 0], [-1, 0, 0], .02);
    }
    blob(b.gilt, [panelFront - .06, cy, z], [.07, .12, .12], 5, 10, 6);
  });
  // The three Virtues bearing it, and the angel on the sounding board.
  for (let k = 0; k < 3; k++) {
    const t = k / 3 * Math.PI * 2 + Math.PI;
    figure(b.gilt, x + Math.cos(t) * .4, 0, z + Math.sin(t) * .4, 2.0, { seed: k });
  }
  figure(b.gilt, x, 8.35, z, 2.1, { wings: true, facing: [-1, 0, 0], seed: 7 });
  // The stair from the west along the pier, with a gilt rail on balusters.
  const steps = 13, z0 = z - 4.4, z1 = z - .95, x0 = x - .1, x1 = x + .78;
  for (let k = 0; k < steps; k++) {
    const y = (k + 1) * top / steps, za = z0 + (z1 - z0) * k / steps;
    b.oak.box(x0, y - .05, za, x1, y, za + (z1 - z0) / steps + .02);
    b.oakPanels.box(x0, 0, za, x0 + .03, y, za + (z1 - z0) / steps);
  }
  b.gilt.painted(1, () => {
    b.gilt.sweep(linePath([x0 + .02, .95, z0], [x0 + .02, top + .95, z1], [0, 1, 0], [1, 0, 0], 1), profile([[-.03, -.03], [.03, -.03], [.03, .03], [-.03, .03], [-.03, -.03]]));
    for (let k = 1; k < steps; k += 2) {
      const y = k * top / steps, za = z0 + (z1 - z0) * (k + .5) / steps;
      b.gilt.lathe([[.025, y], [.04, y + .3], [.02, y + .6], [.03, y + .92]], x0 + .02, za, 6);
    }
  });
}

// A Baroque altar against the western crossing pier on side `s`, facing the
// nave: two steps, the table, a retable with twisted columns either side of
// a niche and its statue, a gilt crest; an iron stand of votive candles.
function pierAltar(b, s, candles) {
  const x = s * M, back = -1.4, front = -2.25;
  b.gilt.box(x - 1.6, 0, front - .9, x + 1.6, .15, back);
  b.gilt.box(x - 1.45, .15, front - .45, x + 1.45, .3, back);
  b.gilt.box(x - 1.2, .3, front, x + 1.2, 1.25, back - .2);
  b.gilt.painted(1, () => b.gilt.box(x - .9, .45, front - .02, x + .9, 1.1, front));
  b.gilt.box(x - 1.35, 1.25, back - .55, x + 1.35, 1.85, back);
  for (const c of [-1, 1]) {
    const pts = [];
    for (let i = 0; i <= 24; i++) pts.push([.13 * (1 + .25 * Math.abs(Math.sin(i * Math.PI / 3))), 1.85 + i / 24 * 3]);
    b.gilt.painted(1, () => b.gilt.lathe(pts, x + c * 1.0, back - .3, 10));
  }
  // The panel stops under the crest, whose back is in its plane.
  const panel = [[-1.35, 1.85], [1.35, 1.85], [1.35, 4.85], [-1.35, 4.85]];
  b.gilt.slab(panel, [lancet(0, .55, 2.1, 4.1, .55, 10)], [x, 0, back - .1], [1, 0, 0], [0, 1, 0], [0, 0, -1], .2);
  figure(b.gilt, x, 2.15, back - .25, 1.75, { facing: [0, 0, -1], seed: s * 3 });
  b.gilt.painted(1, () => {
    b.gilt.box(x - 1.5, 4.85, back - .55, x + 1.5, 5.25, back);
    for (let k = 0; k < 5; k++) blob(b.gilt, [x + (k - 2) * .45, 5.45 + (k % 2) * .2, back - .3], [.28, .22, .18], k + s * 5, 8, 6);
    b.gilt.box(x - .03, 5.6, back - .33, x + .03, 6.6, back - .27);
    b.gilt.box(x - .22, 6.25, back - .325, x + .22, 6.31, back - .275);
  });
  for (const c of [-.6, .6]) candlestick(b, x + c, 1.25, back - .45, .5, candles);
  // The votive stand beside the altar: three tiers of small candles on iron.
  const vx = x - s * 2.35, vz = front - .6;
  b.iron.box(vx - .55, 0, vz - .22, vx + .55, .72, vz + .22);
  for (let tier = 0; tier < 3; tier++) {
    const y = .74 + tier * .16, zz = vz + .14 - tier * .14;
    b.iron.box(vx - .55, y - .02, zz - .06, vx + .55, y, zz + .06);
    for (let k = 0; k < 9; k++) candles.push([vx - .48 + k * .12, y, zz, .07 - (k * 7 % 5) * .01, .02]);
  }
}

// The choir gate between the eastern crossing piers: iron bars on rails,
// a gilt crest rising in the middle.
function choirGate(b) {
  const z = 2 * M - .2, half = M - 1.4, top = 4.6;
  b.iron.box(-half, 0, z - .06, half, .18, z + .06);
  for (const y of [1.2, top - .35, top]) b.iron.box(-half, y - .05, z - .04, half, y, z + .04);
  for (let x = -half + .06; x <= half; x += .13) b.iron.box(x - .012, .18, z - .012, x + .012, top - .05, z + .012);
  b.gilt.painted(1, () => {
    for (let x = -half + .06; x <= half; x += .39) b.gilt.lathe([[0, top], [.035, top + .08], [0, top + .22]], x, z, 6);
    const crest = arch(1.6, 2.4), pts = crest.points(12);
    b.gilt.sweep(pts.map(q => ({ p: [q.x, top + q.y, z], N: [q.nx, q.ny, 0], B: [0, 0, 1] })), profile([[-.04, -.04], [.04, -.04], [.04, .04], [-.04, .04], [-.04, -.04]]));
    b.gilt.slab(circle(0, 0, .55, 24), [circle(0, 0, .38, 24)], [0, top + 1.45, z], [1, 0, 0], [0, 1, 0], [0, 0, -1], .08);
    blob(b.gilt, [0, top + 1.45, z], [.3, .3, .07], 2, 10, 6);
    for (const s of [-1, 1]) for (let k = 0; k < 3; k++) blob(b.gilt, [s * (.9 + k * .7), top + .25 + (2 - k) * .25, z], [.32, .16, .06], k + s * 4, 8, 5);
  });
  for (let x = -half; x <= half + .01; x += 2 * half / 6) b.iron.box(x - .05, 0, z - .05, x + .05, top + .1, z + .05);
}

// Sculpture, in a frame: `o` the foot, `up`, `right` and `fwd` (towards the
// viewer) unit vectors; local (x right, y up, z forward).
const frameAt = (o, up, right, fwd) => (x, y, z) => [0, 1, 2].map(i => o[i] + right[i] * x + up[i] * y + fwd[i] * z);
// An ellipsoid with slow bumps, in a frame (blob(), turned).
function lump(builder, F, [cx, cy, cz], [rx, ry, rz], seed = 0, nu = 10, nv = 6) {
  const bump = (t, p) => 1 + .08 * Math.sin(3 * t + seed * 1.7) * Math.sin(2 * p + seed) + .04 * Math.sin(7 * t + seed * 3.1);
  const centre = F(cx, cy, cz);
  builder.surface((u, v) => {
    const t = u * Math.PI * 2, p = v * Math.PI, k = bump(t, p);
    return F(cx + Math.cos(t) * Math.sin(p) * rx * k, cy - Math.cos(p) * ry * k, cz + Math.sin(t) * Math.sin(p) * rz * k);
  }, nu, nv, q => [q[0] - centre[0], q[1] - centre[1], q[2] - centre[2]]);
}
// A carved figure `h` tall in frame F, its front to F's z: a long robe
// falling in deep folds (seated, over the knees), a mantle over the
// shoulders, the arms coming down to hands holding a book against the
// chest, the head under a veil, the feet showing at the hem, and a gilt
// halo behind the head. `paint`: 4 carved stone, 1 gilt. Small figures
// take fewer segments.
function carvedFigure(builder, F, h, seed, { seated = false, halo = true, paint = 4, wings = false } = {}) {
  const shoulder = h * (seated ? .56 : .8), fine = h > .8, nu = fine ? 36 : 18, nv = fine ? 10 : 5;
  const at = (x, y, z) => F(x, y, z), o = F(0, 0, 0), upv = F(0, 1, 0).map((v, i) => v - o[i]);
  const outward = q => { const d = q.map((v, i) => v - o[i]), k = d[0] * upv[0] + d[1] * upv[1] + d[2] * upv[2]; return d.map((v, i) => v - upv[i] * k); };
  builder.painted(paint, () => {
    builder.surface((u, v) => {
      const t = u * Math.PI * 2, y = v * shoulder, front = (1 + Math.sin(t)) / 2;
      // Hem flared, waist drawn in, chest and shoulders filled out.
      const width = h * (seated ? .2 - .05 * v : .15 - .04 * Math.sin(v * Math.PI * .9) + .012 * v);
      const fold = 1 + (.1 * (1 - .7 * v) * front + .03) * Math.sin(9 * t + seed * 2.3) + .025 * Math.sin(4 * t + seed);
      const knees = seated ? h * .2 * Math.max(0, 1 - Math.abs(v - .35) / .35) * front ** 2 : 0;
      return at(Math.cos(t) * width * fold, y, Math.sin(t) * width * .66 * fold + knees);
    }, nu, nv, outward);
    const parts = [
      [[0, shoulder, -h * .005], [h * .155, h * .05, h * .095]],            // shoulders under the mantle
      [[0, shoulder + h * .1, h * .005], [h * .062, h * .082, h * .07]],    // the head
      [[0, shoulder + h * .105, -h * .02], [h * .075, h * .09, h * .07]],   // the veil
      [[0, shoulder + h * .025, 0], [h * .045, h * .04, h * .045]],         // the neck
      [[0, shoulder - h * .22, h * .1], [h * .085, h * .07, h * .035]]      // hands and book
    ];
    for (const s of [-1, 1]) {
      parts.push([[s * h * .105, shoulder - h * .1, h * .03], [h * .045, h * .13, h * .05]]); // upper arm
      parts.push([[s * h * .06, shoulder - h * .2, h * .08], [h * .07, h * .035, h * .04]]);  // forearm
      if (!seated) parts.push([[s * h * .045, h * .015, h * .085], [h * .03, h * .02, h * .05]]); // feet
    }
    parts.forEach(([c, r], i) => lump(builder, F, c, r, seed + i, fine ? 10 : 6, fine ? 6 : 4));
    // Wings: from behind the shoulders, raised and spreading.
    if (wings) for (const s of [-1, 1]) {
      const root = F(s * h * .08, shoulder - h * .02, -h * .1), o = F(0, 0, 0), dir = p => p.map((v, i) => v - o[i]);
      const up = dir(F(s * .45, .89, -.1)), right = dir(F(.89, -s * .45, 0)), back = dir(F(0, 0, 1));
      lump(builder, frameAt(root, up, right, back), [0, h * .26, -h * .03], [h * .08, h * .3, h * .035], seed + 20 + s, 10, 6);
    }
  });
  if (halo) builder.painted(1, () => {
    const c = F(0, shoulder + h * .11, -h * .085), dir = p => p.map((v, i) => v - c[i]);
    builder.slab(circle(0, 0, h * .105, 24), [circle(0, 0, h * .085, 24)], c, dir(F(1, shoulder + h * .11, -h * .085)), dir(F(0, shoulder + h * .11 + 1, -h * .085)), dir(F(0, shoulder + h * .11, 1 - h * .085)), .02);
  });
}
// A canopy over an upright figure `h` tall whose foot is F's origin, its
// back against the wall `back` behind: a slab, a gable to the front, a
// pinnacle crocketed with leaves, and a turret at each front corner. And a
// leafy corbel under the feet.
function canopy(builder, F, h, back) {
  const top = h * 1.07, w = h * .2, front = h * .2;
  const box = (x0, y0, z0, x1, y1, z1) => { const p = F(x0, y0, z0), q = F(x1, y1, z1); builder.box(Math.min(p[0], q[0]), Math.min(p[1], q[1]), Math.min(p[2], q[2]), Math.max(p[0], q[0]), Math.max(p[1], q[1]), Math.max(p[2], q[2])); };
  const o = F(0, 0, 0), dir = p => [p[0] - o[0], p[1] - o[1], p[2] - o[2]], right = dir(F(1, 0, 0)), up = dir(F(0, 1, 0)), fwd = dir(F(0, 0, 1));
  builder.painted(4, () => {
    box(-w, top, -back, w, top + .09, front);
    builder.slab([[-w, 0], [w, 0], [0, w * 1.25]], [], F(0, top + .09, front - .03), right, up, fwd, .05);
    box(-w * .85, top + .09, -back, w * .85, top + .3, front - .06);
    for (const x of [-w, w]) { const p = F(x * .92, top, front - .04); builder.lathe([[.035, p[1]], [.035, p[1] + .32], [0, p[1] + .55]], p[0], p[2], 6); }
  });
  builder.painted(3, () => {
    const p = F(0, top, (front - back) / 2);
    builder.lathe([[w * .5, p[1] + .3], [w * .42, p[1] + .5], [0, p[1] + 1.05]], p[0], p[2], 8);
    box(-w * .75, -.16, -back, w * .75, 0, front * .8);
  });
}

// The portals' sculpture (cathedral.js builds their masonry): on a plinth
// either side, its face carved with quatrefoils (the reliefs of the months,
// as on the west front at Amiens), two figures against the jamb shafts under
// canopies; a figure on the trumeau; round the arch a third order of small
// figures between new rolls under a leafy hood; and in the painted tympanum
// Christ in majesty in the gilt ring, two saints in the side arches and
// the twelve apostles along the lintel, gilt.
function portalSculpture(b) {
  const { half, spring, rise, lintel, depth, trumeau } = PORTAL, inner = -NAVE.outerWall / 2, plane = inner + depth;
  const g = b.gilt, roll = profile([[.08, -.05], ...Array.from({ length: 9 }, (_, i) => { const t = i / 8 * Math.PI * 1.5; return [Math.cos(t) * .08, Math.sin(t) * .08]; }), [.05, -.08]]);
  const hood = profile([[.12, -.05], [.12, .03], [.09, .08], [.03, .1], [-.04, .1], [-.04, -.05]].map(([x, y]) => [x * 1.4, y * 1.4]));
  let seed = 0;
  for (const { O, U, W } of PORTALS) {
    const at = (a, y, w) => [O[0] + U[0] * a + W[0] * w, y, O[1] + U[1] * a + W[1] * w];
    const U3 = [U[0], 0, U[1]], toRoom = [-W[0], 0, -W[1]], UP = [0, 1, 0];
    const upright = (a, y, w) => frameAt(at(a, y, w), UP, U3, toRoom);
    const box = (a0, y0, w0, a1, y1, w1) => { const p = at(a0, y0, w0), q = at(a1, y1, w1); g.box(Math.min(p[0], q[0]), Math.min(p[1], q[1]), Math.min(p[2], q[2]), Math.max(p[0], q[0]), Math.max(p[1], q[1]), Math.max(p[2], q[2])); };
    const column = (a, w, y0, y1, r) => {
      const p = at(a, 0, w);
      g.painted(4, () => { g.lathe([[r * 1.6, y0], [r * 1.6, y0 + .06], [r * 1.25, y0 + .12], [r, y0 + .18], [r, y1 - .4]], p[0], p[2], 10); });
      g.painted(3, () => g.lathe([[r, y1 - .4], [r * 1.2, y1 - .25], [r * 1.7, y1 - .1], [r * 1.9, y1]], p[0], p[2], 10));
    };
    for (const s of [-1, 1]) {
      // The plinth, its cornice and footing, the quatrefoils on its face.
      const a0 = s * 2.72, a1 = s * 4.6, face = inner - .55;
      g.painted(4, () => {
        box(a0, 0, inner, a1, 1.3, face);
        box(a0, 1.3, inner, a1 + s * .04, 1.42, face - .06);
        box(a0, 0, inner, a1 + s * .04, .14, face - .06);
      });
      for (const ac of [s * 3.2, s * 4.12]) {
        const n = 40, pts = [];
        for (let i = 0; i <= n; i++) { const t = i / n * Math.PI * 2, r = .3 * (.78 + .22 * Math.abs(Math.cos(2 * t))); pts.push([ac + Math.cos(t) * r, .72 + Math.sin(t) * r]); }
        const path = pts.map((p, i) => { const q = pts[(i + 1) % n], m = pts[(i + n - 1) % n], ta = [q[0] - m[0], q[1] - m[1]], l = Math.hypot(...ta) || 1; return { p: at(p[0], p[1], face - .01), N: [U[0] * ta[1] / l, -ta[0] / l, U[1] * ta[1] / l], B: toRoom }; });
        g.painted(4, () => {
          g.sweep(path, profile([[-.025, 0], [-.025, .05], [.025, .05], [.025, 0]]));
          lump(g, upright(ac, .5, face), [0, .22, .02], [.12, .17, .04], seed++, 10, 6);
        });
      }
      // The jamb figures and the shafts of the new orders behind them.
      for (const [k, a] of [s * 3.12, s * 3.98].entries()) {
        const h = 2.05, F = upright(a, 1.42 + .16, inner - .3);
        carvedFigure(g, F, h, seed++);
        canopy(g, F, h, .3);
      }
      column(s * 3.55, inner - .07, 1.42, spring, .07);
      column(s * 4.27, inner - .07, 1.42, spring, .07);
      // A carved head at the foot of the hood.
      g.painted(4, () => lump(g, upright(s * (half + 2.1), spring - .25, inner - .12), [0, 0, 0], [.13, .16, .12], seed++, 10, 6));
    }
    // The archivolts: a band of small figures between the hood of the
    // masonry and a new roll, under a leafy hood.
    const swept = (offset, prof) => {
      const curve = arch(half, rise).offset(offset), path = archPath(curve, at(0, spring, inner), U3, 24);
      for (const f of path) { f.N = f.N.map(v => -v); f.B = toRoom; }
      g.sweep(path, prof);
    };
    g.painted(4, () => swept(1.62, roll));
    g.painted(3, () => swept(1.85, hood));
    const band = arch(half, rise).offset(1.22), K = 9;
    for (const side of [-1, 1]) for (let k = 0; k < K; k++) {
      const t = band.angle * (k + .5) / K, x = (band.c + band.rho * Math.cos(t)) * side, y = band.rho * Math.sin(t);
      const tangent = [-Math.sin(t) * side, Math.cos(t)], h = .56;
      const foot = at(x - tangent[0] * h / 2, spring + y - tangent[1] * h / 2, inner - .1);
      const up = [U[0] * tangent[0], tangent[1], U[1] * tangent[0]], right = [U[0] * tangent[1] * side, -tangent[0] * side, U[1] * tangent[1] * side];
      carvedFigure(g, frameAt(foot, up, right, toRoom), h, seed++, { halo: false });
    }
    // The trumeau: its figure on a pedestal, under a canopy.
    const pedestal = plane - trumeau - .02;
    g.painted(4, () => box(-.32, 0, pedestal, .32, 1.36, pedestal - .5));
    g.painted(3, () => box(-.36, 1.36, pedestal + .02, .36, 1.5, pedestal - .54));
    { const h = 2.2, F = upright(0, 1.5, pedestal - .27); carvedFigure(g, F, h, seed++); canopy(g, F, h, .27); }
    // The tympanum (its face plane − 0.15) and lintel (plane − 0.2): gilt.
    const head = lintel + .45, tympanum = plane - .15;
    carvedFigure(g, upright(0, head + 1.12, tympanum - .2), 1.55, seed++, { seated: true, paint: 1, halo: false });
    for (const s of [-1, 1]) carvedFigure(g, upright(s * 1.75, head + .08, tympanum - .14), 1.4, seed++, { paint: 1, halo: false });
    for (let k = 0; k < 12; k++) carvedFigure(g, upright(-2.3 + k * 4.6 / 11, lintel + .02, plane - .27), .42, seed++, { paint: 1, halo: false });
  }
}

// The doors of the three portals (cathedral.js, PORTAL): in each doorway
// either side of the trumeau a pair of oak leaves of upright boards; on the
// side the church sees ledged across, with wrought-iron straps along the
// ledges from the hinges, ending in a point and studded, branching into
// scrolls that curl over the boards between (the ironwork of the portal of
// Saint Anne in Paris), studs down both edges, and a ring in a bronze
// lion's mask at the meeting stiles.
function portalDoors(b) {
  const { half, lintel, depth, trumeau } = PORTAL, plane = -NAVE.outerWall / 2 + depth;
  const ledges = [.4, 1.95, 3.55, 5.15], bar = profile([[-.016, 0], [-.016, .006], [-.01, .018], [.01, .018], [.016, .006], [.016, 0]]), ring = profile(Array.from({ length: 9 }, (_, i) => { const t = i / 8 * Math.PI * 2; return [Math.cos(t) * .011, Math.sin(t) * .011]; }));
  for (const { O, U, W } of PORTALS) {
    // a along the wall, y up, w out of the building (the room is at w < 0).
    const at = (a, y, w) => [O[0] + U[0] * a + W[0] * w, y, O[1] + U[1] * a + W[1] * w];
    const U3 = [U[0], 0, U[1]], W3 = [W[0], 0, W[1]];
    const box = (builder, a0, y0, w0, a1, y1, w1) => {
      const p = at(a0, y0, w0), q = at(a1, y1, w1);
      builder.box(Math.min(p[0], q[0]), Math.min(p[1], q[1]), Math.min(p[2], q[2]), Math.max(p[0], q[0]), Math.max(p[1], q[1]), Math.max(p[2], q[2]));
    };
    // A flat piece in the door's plane, outline in (a, y), centred at w.
    const plate = (builder, outline, w, thickness) => builder.slab(outline, [], at(0, 0, w), U3, [0, 1, 0], W3, thickness);
    const toRoom = [-W[0], 0, -W[1]], back = plane - .04;
    // An iron scroll on the boards: a stem from (a0, y0) running `dir` (up
    // or down) into a spiral curling towards `spin`, ending in a bud.
    const scroll = (a0, y0, dir, spin, R = .2) => {
      const pts = [[a0, y0]], cy = y0 + dir * R * 1.1, ca = a0 + spin * R, start = spin > 0 ? Math.PI : 0, sense = -dir * spin;
      pts.push([a0, cy]);
      for (let i = 1; i <= 24; i++) { const t = i / 24, r = R * (1 - .72 * t), th = start + sense * t * 2.15 * Math.PI; pts.push([ca + Math.cos(th) * r, cy + Math.sin(th) * r]); }
      const path = pts.map((p, i) => {
        const q = pts[Math.min(i + 1, pts.length - 1)], o = pts[Math.max(i - 1, 0)], ta = [q[0] - o[0], q[1] - o[1]], l = Math.hypot(...ta) || 1;
        return { p: at(p[0], p[1], back), N: [U[0] * ta[1] / l, -ta[0] / l, U[1] * ta[1] / l], B: toRoom };
      });
      b.iron.sweep(path, bar);
      const end = pts[pts.length - 1];
      lump(b.iron, frameAt(at(end[0], end[1], back - .01), [0, 1, 0], U3, toRoom), [0, 0, 0], [.03, .03, .016], 1, 6, 4);
    };
    for (const side of [-1, 1]) {
      // The inner leaves run into the trumeau, and a second layer of boards
      // closes the doorway behind them: else the gaps between the boards,
      // at the meeting stiles and round the trumeau, show the daylight.
      const inner = trumeau - .03, mid = (inner + half) / 2;
      box(b.oakPanels, side * .05, 0, plane + .04, side * half, lintel, plane + .07);
      // Each leaf from its hinge edge (h) to the meeting stile (m).
      for (const [h, m] of [[half, mid + .004], [inner, mid - .004]].map(([h, m]) => [side * h, side * m])) {
        // The boards, close-jointed (open joints, under a pixel, caught the
        // sun in dashes).
        const lo = Math.min(h, m), hi = Math.max(h, m), toward = Math.sign(m - h);
        box(b.oakPanels, lo, 0, plane - .04, hi, lintel, plane + .04);
        for (const [k, y] of ledges.entries()) {
          box(b.oakPanels, lo + .03, y - .1, back - .05, hi - .03, y + .1, back);
          // The strap: from the hinge most of the way across, a point at its end, studs along it.
          const end = h + toward * (hi - lo) * .82;
          box(b.iron, h, y - .035, back - .056, end, y + .035, back - .05);
          plate(b.iron, [[end, y - .065], [end + toward * .13, y], [end, y + .065], [end - toward * .05, y]].map(([a, yy]) => [a, yy]), back - .053, .006);
          for (let a = h + toward * .1; (end - a) * toward > .05; a += toward * .15) box(b.iron, a - .011, y - .011, back - .068, a + .011, y + .011, back - .056);
          box(b.iron, h - toward * .02, y - .07, back - .06, h + toward * .05, y + .07, back - .045);
          // The scrolls: up from every ledge but the top, down from every
          // one but the bottom, twice along the strap.
          for (const f of [.3, .72]) {
            const a0 = h + toward * (hi - lo) * .82 * f;
            if (k + 1 < ledges.length) scroll(a0, y + .1, 1, toward);
            if (k > 0) scroll(a0, y - .1, -1, toward);
          }
        }
        // Studs down both edges.
        for (const a of [h + toward * .04, m - toward * .04]) for (let y = .25; y < lintel - .1; y += .26) if (!ledges.some(l => Math.abs(l - y) < .14)) box(b.iron, a - .012, y - .012, back - .014, a + .012, y + .012, back);
        // The ring in its lion's mask, at hand height on the meeting stile.
        const a = m - toward * .2;
        lump(b.metal, frameAt(at(a, 1.3, back - .04), [0, 1, 0], U3, toRoom), [0, 0, 0], [.09, .1, .045], 7, 12, 7);
        lump(b.metal, frameAt(at(a, 1.27, back - .085), [0, 1, 0], U3, toRoom), [0, 0, 0], [.035, .03, .02], 3, 8, 5);
        b.iron.sweep(circlePath(at(a, 1.12, back - .1), U3, [0, 1, 0], .14, 24), ring);
      }
    }
  }
}

// The high altar and the Gloire at the entrance to the apse.
function sanctuary(b, candles) {
  const zA = derived.choirEnd - 1.4, zG = derived.choirEnd - .2;
  for (let k = 0; k < 3; k++) b.gilt.box(-4 + k * .5, k * .18, zA - 2.6 + k * .5, 4 - k * .5, (k + 1) * .18, derived.choirEnd + 1.2);
  const floor = .54;
  // The altar: a marble tomb, gilt mounts, a gradine with the candlesticks,
  // the tabernacle in the middle.
  b.gilt.box(-1.7, floor, zA - .55, 1.7, floor + 1.0, zA + .5);
  b.gilt.box(-1.8, floor + 1.0, zA - .62, 1.8, floor + 1.08, zA + .55);
  b.gilt.painted(1, () => {
    b.gilt.box(-1.2, floor + .2, zA - .57, 1.2, floor + .8, zA - .55);
    b.gilt.box(-1.5, floor + 1.08, zA + .1, 1.5, floor + 1.3, zA + .5);
    b.gilt.box(-.38, floor + 1.3, zA + .05, .38, floor + 2.05, zA + .5);
    b.gilt.lathe([[.4, floor + 2.05], [.3, floor + 2.25], [.12, floor + 2.4], [0, floor + 2.5]], 0, zA + .27, 12);
  });
  for (const x of [-1.3, -.95, -.6, .6, .95, 1.3]) candlestick(b, x, floor + 1.3, zA + .3, .62, candles);
  // The Gloire: clouds billowing up behind the altar and wreathing a
  // sunburst: 48 rays, straight and flamed in turn and of four lengths, each
  // a blade ridged down its middle, round a disc in a moulded ring bearing
  // the triangle of the Trinity; cherubs' heads among the clouds, and two
  // angels kneeling on them. Gilt all over, the back as well (the tour sees
  // it from the ambulatory).
  b.gilt.painted(1, () => {
    const C = [0, floor + 5.6, zG + .1];
    // A puff of cloud: a cluster of round billows, the big one at the back.
    const puff = (x, y, z, r, seed) => {
      for (let j = 0; j < 5; j++) {
        const a = seed * 2.3 + j * 1.3, d = j ? r * .62 : 0, rr = j ? r * (.5 + .14 * Math.sin(seed * 1.7 + j)) : r;
        blob(b.gilt, [x + Math.cos(a) * d, y + Math.sin(a) * d * .7 + (j ? r * .15 : 0), z - (j ? r * .3 : 0)], [rr * 1.12, rr * .92, rr * .85], seed * 5 + j, 12, 8);
      }
    };
    for (let i = 0; i < 30; i++) {
      const t = Math.PI * (1.05 + .9 * i / 29), wreath = 2.5 + .5 * Math.sin(i * 2.3), r = .3 + .2 * Math.abs(Math.sin(i * 1.7));
      puff(C[0] + Math.cos(t) * wreath, C[1] + Math.sin(t) * wreath * .95, zG - .25 - .2 * Math.sin(i), r, i);
    }
    for (let i = 0; i < 9; i++) {
      const r = .42 + .14 * Math.cos(i * 1.3);
      puff((i - 4) * .55, floor + 1.4 + .35 * Math.abs(Math.sin(i * 2.1)) + (4 - Math.abs(i - 4)) * .12, zG - .2, r, i + 30);
    }
    // The rays: a blade from the ring outwards, its edges thin, its ridge
    // standing 4 cm proud on both faces; the flamed ones waving.
    for (let k = 0; k < 48; k++) {
      const t = (k + .5) / 48 * Math.PI * 2, c = Math.cos(t), sn = Math.sin(t), r0 = 1.08, r1 = [3.8, 2.5, 3.2, 2.3][k % 4] + .15 * Math.sin(k * 2.7);
      const flamed = k % 2 === 1, half = flamed ? .055 : .075, n = flamed ? 18 : 6;
      for (const side of [-1, 1]) b.gilt.surface((u, v) => {
        const across = (2 * u - 1) * half * (1 - v) ** .7, wave = flamed ? .09 * Math.sin(v * Math.PI * 4) * Math.sin(v * Math.PI) : 0, r = r0 + v * (r1 - r0);
        const ridge = (1 - Math.abs(2 * u - 1)) * .04 * (1 - .7 * v);
        return [C[0] + c * r - sn * (across + wave), C[1] + sn * r + c * (across + wave), C[2] - side * ridge];
      }, 4, n, () => [0, 0, -side]);
    }
    // The disc, its ring, the Trinity's triangle in front, a boss behind.
    b.gilt.slab(circle(0, 0, .95, 40), [], C, [1, 0, 0], [0, 1, 0], [0, 0, -1], .14);
    b.gilt.sweep(circlePath(C, [1, 0, 0], [0, 1, 0], 1.0, 48), profile(Array.from({ length: 13 }, (_, i) => { const a = i / 12 * Math.PI * 2; return [Math.cos(a) * .07, Math.sin(a) * .1]; })));
    const tri = [0, 1, 2].map(i => { const a = Math.PI / 2 + i * Math.PI * 2 / 3; return [Math.cos(a) * .62, Math.sin(a) * .62 - .05]; });
    b.gilt.slab(tri, [tri.map(([x, y]) => [x * .72, y * .72 - .014])].map(h => h.reverse()), [C[0], C[1], C[2] - .1], [1, 0, 0], [0, 1, 0], [0, 0, -1], .06);
    blob(b.gilt, [C[0], C[1], C[2] + .1], [.6, .6, .16], 3, 16, 8);
    // Cherubs: a head between two small wings, here and there in the clouds.
    for (let i = 0; i < 8; i++) {
      const t = Math.PI * (1.12 + .76 * i / 7), wreath = 2.15 + .25 * Math.sin(i * 3.1), hx = C[0] + Math.cos(t) * wreath, hy = C[1] + Math.sin(t) * wreath * .95, hz = zG - .75;
      blob(b.gilt, [hx, hy, hz], [.13, .15, .13], 50 + i, 10, 7);
      for (const s of [-1, 1]) lump(b.gilt, frameAt([hx + s * .12, hy - .02, hz + .05], [s * .55, .83, 0], [.83, -s * .55, 0], [0, 0, -1]), [0, .1, 0], [.07, .16, .03], 60 + i * 2 + s, 8, 5);
    }
  });
  for (const s of [-1, 1]) {
    const fwd = [-s * .5, 0, -.85].map(v => v / Math.hypot(.5, .85));
    carvedFigure(b.gilt, frameAt([s * 2.5, floor + 2.0, zG - .7], [0, 1, 0], [-fwd[2], 0, fwd[0]], fwd), 1.7, 9 + s, { seated: true, halo: false, paint: 1, wings: true });
  }
}

// A brass candlestick `h` tall at (x, y, z) with its candle.
function candlestick(b, x, y, z, h, candles) {
  b.metal.lathe([[.08, y], [.08, y + .03], [.035, y + .08], [.02, y + h * .45], [.04, y + h * .5], [.018, y + h * .9], [.045, y + h * .95], [.03, y + h]], x, z, 10);
  candles.push([x, y + h, z, .3, .022]);
}

// A candle of wax with its flame.
function candle(b, x, y, z, height, radius) {
  b.wax.lathe([[radius, y], [radius, y + height], [radius * .6, y + height + .005], [0, y + height + .008]], x, z, 8);
  const f = y + height + .012;
  b.flame.lathe([[0, f], [.006, f + .006], [.009, f + .016], [.007, f + .028], [0, f + .042]], x, z, 6);
}

// A crystal chandelier hanging at height y: a glass stem, two tiers of
// arms ending in candle bulbs, drops of cut glass; on a red cord to the vault.
function chandelier(b, x, y, z) {
  b.crystal.lathe([[0, y - .45], [.05, y - .35], [.09, y - .1], [.06, y + .1], [.1, y + .35], [.05, y + .6], [.07, y + .9], [.03, y + 1.2], [0, y + 1.25]], x, z, 12);
  for (const [n, r, ay, drop] of [[8, .55, y + .05, .22], [6, .32, y + .55, .16]]) {
    for (let k = 0; k < n; k++) {
      const t = (k + .5) / n * Math.PI * 2, c = Math.cos(t), s = Math.sin(t), B = [-s, 0, c];
      const end = [x + c * r, ay + .12, z + s * r], mid = [x + c * r * .5, ay - .08, z + s * r * .5];
      b.metal.sweep([{ p: [x + c * .08, ay, z + s * .08], N: [0, 1, 0], B }, { p: mid, N: [0, 1, 0], B }, { p: end, N: [0, 1, 0], B }], profile([[-.01, -.01], [.01, -.01], [.01, .01], [-.01, .01], [-.01, -.01]]));
      b.metal.lathe([[.035, end[1] - .02], [.04, end[1] + .02], [.02, end[1] + .03]], end[0], end[2], 8);
      b.wax.lathe([[.012, end[1] + .03], [.012, end[1] + .13]], end[0], end[2], 6);
      b.flame.lathe([[0, end[1] + .13], [.012, end[1] + .15], [.009, end[1] + .18], [0, end[1] + .2]], end[0], end[2], 6);
      for (const [dr, dy] of [[-.06, -drop], [0, -drop * .6]]) b.crystal.lathe([[0, end[1] + dy - .06], [.02, end[1] + dy - .03], [0, end[1] + dy]], x + c * (r + dr), z + s * (r + dr), 4);
    }
  }
  // The cord: its axis and radius in the tag, for its material (thinLine).
  b.cord.tag = [x, 0, z, .018];
  b.cord.lathe([[.018, y + 1.25], [.018, derived.crown - 2.5]], x, z, 6);
  b.cord.tag = [0, 0, 0, 0];
}

// The great organ on its gallery across the west end of the nave.
function organ(b) {
  const wall = derived.z0 + NAVE.outerWall / 2, front = wall + 3.2, half = M - .75, floor = 11.2;
  // The gallery: a stone floor on brackets, a pierced balustrade.
  b.gilt.box(-half, floor - .6, wall, half, floor, front);
  for (let x = -half + .6; x < half; x += 2.4) b.gilt.box(x - .25, floor - 1.6, front - .8, x + .25, floor - .6, front);
  const rail = [[-half, 0], [half, 0], [half, 1.05], [-half, 1.05]], holes = [];
  for (let k = 0; k < 18; k++) { const cx = -half + .5 + k * (2 * half - 1) / 17; holes.push(lancet(cx, .18, .15, .65, .2, 6)); }
  b.gilt.slab(rail, holes, [0, floor, front - .1], [1, 0, 0], [0, 1, 0], [0, 0, 1], .2);
  // The case, Flamboyant Gothic like the one of 1429: a dark oak buffet,
  // its face in panels under a blind arcade, gilt; on it three towers
  // bowing forward on corbels and two flats between, of tin pipes, each with
  // its mouth under a gilt lip (as in French cases) and open at the top;
  // gilt tracery under the cornices, a cresting of fleurons, crocketed
  // pinnacles, and angels on the towers.
  const back = wall + .3, face = wall + 2.3, w = 4.8, buffet = floor + 3.4;
  b.oak.box(-w, floor, back, w, buffet, face);
  b.gilt.painted(1, () => {
    b.gilt.box(-w - .1, buffet, back, w + .1, buffet + .25, face + .12);
    b.gilt.box(-w, floor + .22, face, w, floor + .3, face + .03);
    b.gilt.box(-w, buffet - .3, face, w, buffet - .22, face + .03);
    const panels = 12, pw = 2 * w / panels, bar = profile([[-.02, 0], [-.02, .03], [.02, .03], [.02, 0]]);
    for (let k = 0; k <= panels; k++) b.gilt.box(-w + k * pw - .03, floor + .22, face, -w + k * pw + .03, buffet - .22, face + .04);
    for (let k = 0; k < panels; k++) {
      const path = archPath(arch(pw / 2 - .08, .4), [-w + (k + .5) * pw, buffet - .85, face + .01], [1, 0, 0], 10);
      for (const f of path) f.B = [0, 0, 1];
      b.gilt.sweep(path, bar);
    }
  });
  const pinnacle = (x, z, y, h) => {
    const crockets = [];
    for (let i = 0; i <= 8; i++) { const v = i / 8, r = .11 * (1 - v * .85); crockets.push([r, y + .3 * h + v * .6 * h], [r * (i % 2 ? 1.45 : 1), y + .3 * h + (v + .06) * .6 * h]); }
    b.gilt.lathe([[.13, y], [.13, y + .3 * h], ...crockets.slice(0, -1), [0, y + .92 * h]], x, z, 8);
    blob(b.gilt, [x, y + .96 * h, z], [.07, .08, .07], x * 3 + z, 8, 6);
  };
  const fields = [[-w, -3.1, 9.6, 3], [-3.1, -1.25, 6.8, 2], [-1.25, 1.25, 11.2, 3], [1.25, 3.1, 6.8, 2], [3.1, w, 9.6, 3]];
  for (const [fi, [x0, x1, height, kind]] of fields.entries()) {
    const y0 = buffet + .25, y1 = y0 + height, tower = kind === 3, bulge = tower ? .5 : 0;
    // Plan of the field's front: straight for a flat, bowed for a tower.
    const frontAt = t => face - .2 + bulge * Math.sin(Math.PI * t);
    const plan = (out, n = 12) => [[x0 - out, back], [x1 + out, back], ...Array.from({ length: n + 1 }, (_, i) => { const t = 1 - i / n; return [x0 + (x1 - x0) * t + (t - .5) * 2 * out, frontAt(t) + .2 + out]; })];
    b.oak.box(x0, y0, back, x1, y1, face - .35);
    b.oak.box(x0 - .06, y0, face - .4, x0 + .06, y1, frontAt(0) + .25);
    b.oak.box(x1 - .06, y0, face - .4, x1 + .06, y1, frontAt(1) + .25);
    // The pipes: wider the longer they are.
    const n = Math.round((x1 - x0) / .21);
    for (let k = 0; k < n; k++) {
      const t = (k + .5) / n, px = x0 + (x1 - x0) * t, pz = frontAt(t), curve = tower ? 1 - Math.abs(t - .5) * 1.1 : .55 + Math.abs(t - .5) * .7;
      const top = y0 + .7 + (height - 2.4) * curve, r = Math.min(.095, .05 + .006 * (top - y0)), mouth = y0 + .68;
      b.tin.lathe([[r * 1.15, y0 + .05], [r * .3, y0 + .5], [r, y0 + .65], [r, top], [r * .85, top], [r * .85, top - .1]], px, pz, 12);
      b.iron.box(px - r * .55, mouth, pz + r * .8, px + r * .55, mouth + r * .9, pz + r + .002);
      b.gilt.painted(1, () => b.gilt.slab([[-r * .62, 0], [r * .62, 0], [0, r * 1.5]], [], [px, mouth + r * .9, pz + r + .006], [1, 0, 0], [0, 1, 0], [0, 0, 1], .006));
    }
    b.gilt.painted(1, () => {
      // Under the cornice, a band of openwork: pointed arches on a rail.
      const shade = .75, cols = Math.max(3, Math.round((x1 - x0) / .32));
      for (let k = 0; k < cols; k++) {
        const t = (k + .5) / cols, cx = x0 + (x1 - x0) * t, cz = frontAt(t) + .05, hw = (x1 - x0) / cols / 2 - .02;
        const path = archPath(arch(hw, shade * .55), [cx, y1 - shade, cz], [1, 0, 0], 8);
        for (const f of path) f.B = [0, 0, 1];
        b.gilt.sweep(path, profile([[-.025, -.02], [-.025, .02], [.025, .02], [.025, -.02]]));
        b.gilt.lathe([[.025, y1 - shade - .05], [.025, y1 - shade + .02]], cx - hw, cz, 4);
      }
      b.gilt.box(x0, y1 - shade - .08, frontAt(.5) - .05, x1, y1 - shade - .02, frontAt(.5) + .1);
      // The cornice and its corbel, following the field's plan.
      b.gilt.prism(plan(.08), y1, y1 + .32);
      if (tower) b.gilt.prism(plan(.04), y0 - .5, y0);
      // A cresting of fleurons along the front.
      for (let k = 0; k <= 16; k++) { const t = k / 16, fx = x0 + (x1 - x0) * t; b.gilt.lathe([[.035, y1 + .32], [.055, y1 + .4], [.02, y1 + .48], [0, y1 + .56]], fx, frontAt(t) + .28, 6); }
      pinnacle(x0, face - .05, y1 + .32, 1.8);
      pinnacle(x1, face - .05, y1 + .32, 1.8);
      if (!tower) pinnacle((x0 + x1) / 2, face - .05, y1 + .32, 1.4);
    });
    // An angel on each tower.
    if (tower) carvedFigure(b.gilt, frameAt([(x0 + x1) / 2, y1 + .32, frontAt(.5) - .1], [0, 1, 0], [1, 0, 0], [0, 0, 1]), fi === 2 ? 1.5 : 1.15, 70 + fi, { paint: 1, halo: false, wings: true });
  }
}

function createIron() {
  const material = new MeshStandardNodeMaterial({ color: new Color().setRGB(.025, .025, .028), metalness: .85, roughness: .45 });
  material.name = 'Wrought iron';
  return material;
}

function createRush() {
  const material = new MeshStandardNodeMaterial({ color: new Color().setRGB(.42, .31, .15), roughness: .9 });
  material.name = 'Rush seats';
  return material;
}

function createTin() {
  const material = new MeshStandardNodeMaterial({ color: new Color().setRGB(.72, .72, .7), metalness: 1, roughness: .22 });
  material.name = 'Organ pipes';
  return material;
}

function createCrystal() {
  const material = new MeshStandardNodeMaterial({ color: new Color().setRGB(.9, .92, .95), metalness: 0, roughness: .04 });
  material.name = 'Crystal';
  return material;
}

function createCord() {
  const material = new MeshStandardNodeMaterial({ color: new Color().setRGB(.35, .02, .03), roughness: .8 });
  material.name = 'Red cord';
  // Thinner than a pixel from the floor: drawn as a thin line, round the
  // axis each cord keeps in its tag.
  const tag = attribute('tag', 'vec4');
  return thinLine(material, { radius: tag.w, axis: vec3(tag.x, positionLocal.y, tag.z), dull: .8 });
}

function createWax() {
  const material = new MeshStandardNodeMaterial({ color: new Color().setRGB(.78, .72, .58), roughness: .5 });
  material.name = 'Wax';
  return material;
}

// Flames and candle bulbs: a warm glow, bright enough to bloom (about
// 3,000 cd/m²).
function createFlame() {
  const material = new MeshBasicNodeMaterial();
  material.name = 'Flames';
  const warm = kelvinToLinear(1900);
  material.colorNode = vec3(warm.r, warm.g, warm.b).mul(smoothstep(-.05, .3, positionGeometry.y.fract()).mul(.4).add(.6)).mul(3000);
  return material;
}

// Black-body colour (Kang et al. 2002 fit of the Planckian locus to CIE xy),
// converted to linear sRGB and normalised to unit luminance.
export function kelvinToLinear(kelvin, target = new Color()) {
  const T = Math.max(1667, Math.min(25000, kelvin)), t = 1e3 / T, t2 = t * t, t3 = t2 * t;
  const x = T <= 4000 ? -.2661239 * t3 - .234358 * t2 + .8776956 * t + .17991 : -3.0258469 * t3 + 2.1070379 * t2 + .2226347 * t + .24039;
  const x2 = x * x, x3 = x2 * x;
  const y = T <= 2222 ? -1.1063814 * x3 - 1.3481102 * x2 + 2.18555832 * x - .20219683
    : T <= 4000 ? -.9549476 * x3 - 1.37418593 * x2 + 2.09137015 * x - .16748867
    : 3.081758 * x3 - 5.8733867 * x2 + 3.75112997 * x - .37001483;
  const X = x / y, Z = (1 - x - y) / y;
  const r = 3.2404542 * X - 1.5371385 - .4985314 * Z, g = -.969266 * X + 1.8760108 + .041556 * Z, b = .0556434 * X - .2040259 + 1.0572252 * Z;
  const luminance = .2126 * r + .7152 * g + .0722 * b;
  return target.setRGB(Math.max(0, r) / luminance, Math.max(0, g) / luminance, Math.max(0, b) / luminance);
}
