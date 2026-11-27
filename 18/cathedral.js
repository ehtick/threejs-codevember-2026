import { Float32BufferAttribute } from 'three/webgpu';
import { arch, lancet, circle } from './arch.js';
import { MeshBuilder, profile, archPath, linePath, circlePath } from './geometry.js';
import { arcSegments, tolerance } from './detail.js';

// Notre-Dame d'Amiens (1220–1288), the largest of the French High Gothic
// cathedrals, in metres. The nave runs along z, west (−z) to east (+z), the
// floor at y = 0, the crossing's west edge at z = 0.
//
// The plan is laid out on a module of 7.3 m, the distance between pier axes
// along the building: the aisle bays are squares of one module, the main
// vessels two modules wide (14.6 m between pier axes, 12.15 m clear). As in
// the building:
//   nave        seven bays with single aisles;
//   crossing    a square of two modules under a star vault;
//   transept    arms of three bays with aisles on both sides (29.2 m wide,
//               about 62 m from end to end), a rose in each end wall;
//   choir       four bays with double aisles;
//   apse        seven sides, the ambulatory round it single, opening into
//               seven radiating chapels, the axial (Lady) chapel deeper.
// Every main vessel rises to 42.3 m under quadripartite vaults; the aisles
// and ambulatory to 19.7 m, the chapels a little lower.
// The elevation: the arcade fills the lower half, up to a frieze of carved
// foliage at the triforium sill (21 m); the triforium (blind in the nave,
// glazed in the choir and transept) has two units of three trefoiled arches
// per bay; the clerestory four lancets in two pairs, each pair under an
// oculus, a large oculus over all. The piers are piliers cantonnés: a drum
// 1.38 m across with four colonnettes of 0.47 m, the one towards the main
// vessel rising to the vault. The aisle walls have a blind trefoiled arcade
// (the dado) under their windows.
// Sources: Structurae (dimensions), the Columbia University Amiens project
// (piers, elevation), Smarthistory (frieze), Labyrinth Locator (labyrinth).
export const M = 7.3;
export const NAVE = {
  bays: 7, bay: M, pierAxis: M, choirBays: 4, armBays: 3, apseSides: 7,
  wall: 1.3, outerWall: 1.5, pier: .69, colonnette: .235,
  arcadeSpring: 14, arcadeRise: 5.4, frieze: 21,
  triforiumSill: 21.2, triforiumSpring: 23.6, triforiumRise: 1.8,
  clerestorySill: 26, clerestorySpring: 34, clerestoryRise: 5.6,
  vaultSpring: 30, vaultRise: 12.3,
  aisleSpring: 14, aisleRise: 5.7,
  chapelSpring: 12.5, chapelRise: 5.5,
  pendulumBay: 3
};

export const derived = (() => {
  const n = NAVE, length = n.bays * M;
  return {
    length, z0: -length, z1: 0,               // the nave, west wall to crossing
    choirEnd: 6 * M,                          // the apse chord
    apse: [0, 6 * M],                         // centre of the hemicycle
    naveFace: M - n.wall / 2,                 // main-vessel side of the arcade wall
    aisleFace: M + n.wall / 2,
    outerFace: 2 * M - n.outerWall / 2,       // inside of the nave aisle wall
    crown: n.vaultSpring + n.vaultRise,
    aisleCrown: n.aisleSpring + n.aisleRise,
    boundary: i => -length + i * M,
    centre: i => -length + (i + .5) * M
  };
})();

// Bounds of the building, for the sun's view and the floor.
// The portal at the foot of each end wall: a lancet opening `half` either
// side of its axis, springing at `spring` and rising `rise`; the lintel's
// underside; how far into the wall from its inner face the trumeau, lintel,
// tympanum and doors stand (their plane), and the trumeau's radius. The
// doors are in furnishings.js.
export const PORTAL = { half: 2.6, spring: 6.5, rise: 3.6, lintel: 5.6, depth: .35, trumeau: .28 };
// The end walls with portals as frames on the plan (W pointing outside):
// the west front, then the south and north transepts.
export const PORTALS = [{ O: [0, derived.z0], U: [1, 0], W: [0, -1] }, ...[-1, 1].map(s => ({ O: [s * 4 * M, M], U: [0, s], W: [s, 0] }))];

export const BOUNDS = { min: [-4 * M - 2, -1, derived.z0 - 2], max: [4 * M + 2, derived.crown + 3, derived.choirEnd + 2 * M + 14] };

// The pendulum hangs from the boss of the middle bay of the nave and swings
// along it, over the labyrinth.
export function pendulumAnchor() {
  return [0, derived.crown - .55, derived.centre(NAVE.pendulumBay)];
}
// A second hangs from the boss of the crossing's star vault, swinging at
// first along the transepts, between their portals.
export function crossingAnchor() {
  return [0, derived.crown - .55, M];
}

// The plan as cells of one module, column i (x from i·M), row j (z from
// j·M): H a main vessel, L an aisle, '.' outside. East of row 5 is the apse.
export function cell(i, j) {
  const main = i === -1 || i === 0;
  if (i < -4 || i > 3 || j < -7 || j > 5) return '.';
  if (j <= -2) return main ? 'H' : i === -2 || i === 1 ? 'L' : '.';
  if (j === -1) return main ? 'H' : 'L';
  if (j <= 1) return 'H';
  if (j === 2) return main ? 'H' : 'L';
  return main ? 'H' : i >= -3 && i <= 2 ? 'L' : '.';
}

// Mouldings, as [x, y] polylines for profile(): x runs along the sweep's N
// (into the opening or away from the surface), y across.
// Profiles have a plainer version for far away (detail.js): where the
// tolerance passes the size of their smallest feature, it is left out.
const mirrored = half => profile(half.concat(half.slice(0, -1).reverse().map(([x, y]) => [x, -y])));
// A pear-shaped rib with fillets either side, 0.34 m wide and 0.42 deep;
// past 25 m or so the fillets (5 cm) go.
const ribProfiles = [
  mirrored([[-.12, -.17], [.05, -.17], [.17, -.1], [.26, -.12], [.33, -.07], [.39, -.04], [.42, 0]]),
  mirrored([[-.12, -.17], [.05, -.17], [.22, -.11], [.36, -.06], [.42, 0]])
];
const ribProfile = y => ribProfiles[2 * tolerance(y) < .05 ? 0 : 1];
const tierceronProfile = profile([[-.08, -.1], [.1, -.1], [.2, -.07], [.26, 0], [.2, .07], [.1, .1], [-.08, .1]]);
// Arch mouldings: x runs away from the opening across the wall face, y out
// of the face towards the viewer; the stone is x > 0, y < 0. A roll is cut on
// the arris, three quarters proud; a hood (label) stands off the face.
// The roll's quarter-less circle in as many segments as its height allows.
const rolls = new Map();
const rollProfile = y => {
  const r = .1, n = arcSegments(r, Math.PI * 1.5, y, 10, 3);
  if (!rolls.has(n)) {
    const pts = [[r, -.05]];
    for (let i = 0; i <= n; i++) { const t = i / n * Math.PI * 1.5; pts.push([Math.cos(t) * r, Math.sin(t) * r]); }
    pts.push([.05, -r]);
    rolls.set(n, profile(pts));
  }
  return rolls.get(n);
};
const hoodProfile = profile([[.12, -.05], [.12, .03], [.09, .08], [.03, .1], [-.04, .1], [-.04, -.05]]);
const stringCourse = profile([[-.05, -.16], [.07, -.16], [.16, -.1], [.18, -.04], [.12, .02], [.12, .07], [.04, .14], [-.05, .14]]);
// The foliage frieze: a deep band, carved (the stone material reads paint 3
// as leaves), between a roll below and a cornice above.
const friezeProfile = profile([[-.05, -.42], [.08, -.42], [.14, -.36], [.12, -.3], [.24, -.26], [.3, -.14], [.3, .08], [.24, .2], [.3, .26], [.3, .32], [.18, .36], [-.05, .36]]);
// A tracery bar: its face to the room (−y: every wall's W points away from
// the room it faces) chamfered 4 cm, plain where the chamfers are too small
// to see; its sides; no back, which looks out of the building (or at the
// wall it is set against) and is never seen. It still casts its shadow.
const barProfile = (w, y) => profile(2 * tolerance(y) < .04
  ? [[-w, .17], [-w, -.13], [-w * .55, -.17], [w * .55, -.17], [w, -.13], [w, .17]]
  : [[-w, .17], [-w, -.17], [w, -.17], [w, .17]]);

// How far an attic base stands out from its shaft: half the radius of a
// colonnette, never more than 12 cm (a pier's drum is not a colonnette
// grown large).
const baseReach = r => Math.min(r * .5, .12);
// The attic base, 32 cm high: a lower torus, a fillet, the hollow scotia,
// a fillet and a smaller upper torus, then the shaft. Each point is how far
// out it stands, in parts of the reach, and its height.
const ATTIC = [[.9, 0], [1, .035], [.9, .09], [.68, .11], [.48, .135], [.47, .165], [.6, .19], [.6, .21], [.56, .235], [.36, .26], [.12, .28], [0, .32]];

// A colonnette or pier drum with an attic base and a crocket capital (its
// bell carved with leaves: paint 3).
// `seg` is the count up close; the base, shaft and capital each take what
// their height needs (a capital 30 m up a third of it). A shaft against a
// wall turns only through the angles a0 to a1 that stand clear of it.
function shaft(b, cx, cz, r, y0, y1, { base = true, capital = true, seg = 20, a0 = 0, a1 = Math.PI * 2 } = {}) {
  const part = (a1 - a0) / (Math.PI * 2);
  const round = (radius, y) => Math.max(3, Math.ceil(arcSegments(radius, Math.PI * 2, y, seg, 6) * part));
  b.lathe([[r, y0 + (base ? .32 : 0)], [r, y1 - (capital ? .55 : 0)]], cx, cz, round(r, y0), a0, a1);
  const reach = baseReach(r);
  if (base) b.lathe(ATTIC.map(([f, y]) => [r + reach * f, y0 + y]), cx, cz, round(r + reach, y0), a0, a1);
  if (capital) {
    const y = y1 - .55, n = round(r * 1.62, y);
    b.painted(3, () => b.lathe([[r, y], [r * 1.08, y + .04], [r, y + .07], [r * 1.05, y + .2], [r * 1.25, y + .36], [r * 1.5, y + .44]], cx, cz, n, a0, a1));
    b.lathe([[r * 1.5, y + .44], [r * 1.62, y + .45], [r * 1.62, y + .55], [r * 1.2, y + .55]], cx, cz, n, a0, a1);
  }
}

function octagon(cx, cz, r) {
  const pts = [];
  for (let i = 0; i < 8; i++) { const t = (i + .5) / 8 * Math.PI * 2; pts.push([cx + Math.cos(t) * r, cz + Math.sin(t) * r]); }
  return pts;
}

// The convex hull of points in plan, counter-clockwise (Andrew's monotone
// chain).
function hull(points) {
  const pts = points.slice().sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const turn = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const half = list => {
    const out = [];
    for (const p of list) { while (out.length >= 2 && turn(out[out.length - 2], out[out.length - 1], p) <= 1e-9) out.pop(); out.push(p); }
    out.pop();
    return out;
  };
  return [...half(pts), ...half(pts.slice().reverse())];
}

// The footing of a compound pier, whose shafts' bases (each [x, z, radius])
// stand at y1: a plinth from y0 to y1 round them all (an octagon 2 cm clear
// of each base, and the hull of those), on a socle 10 cm broader from the
// floor to y0.
function footing(b, bases, y0, y1) {
  const round = clear => hull(bases.flatMap(([x, z, r]) => octagon(x, z, (r + clear) / Math.cos(Math.PI / 8))));
  b.prism(round(.12), 0, y0);
  b.prism(round(.02), y0, y1);
}

const scale = (a, s) => [a[0] * s, a[1] * s, a[2] * s];
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unit = v => { const l = Math.hypot(...v) || 1; return v.map(x => x / l); };
const lerp2 = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];

// A vertical frame on the floor plan: origin O (x, z), U along the wall, W
// across it (towards the aisle or the outside); at(a, y, w) is the point a
// along, y up and w across.
function frame(O, U, W) {
  return { O, U, W, U3: [U[0], 0, U[1]], W3: [W[0], 0, W[1]], at: (a, y, w = 0) => [O[0] + U[0] * a + W[0] * w, y, O[1] + U[1] * a + W[1] * w] };
}

// A pilier cantonné: the drum and four colonnettes, `towards` pointing into
// the main vessel (null for an aisle pier), `along` the arcade. The
// colonnette towards the vessel rises to the vault, with a shaft either side
// from the arcade capitals for the diagonal ribs.
function pierCantonne(b, x, z, towards, along, { core = NAVE.pier, small = NAVE.colonnette, top = NAVE.arcadeSpring, vault = NAVE.vaultSpring } = {}) {
  const d = core + small * .35, dirs = [along, [-along[0], -along[1]]];
  if (towards) dirs.push(towards, [-towards[0], -towards[1]]);
  footing(b, [[x, z, core + baseReach(core)], ...dirs.map(dir => [x + dir[0] * d, z + dir[1] * d, small + baseReach(small)])], .45, .6);
  shaft(b, x, z, core, .6, top, { seg: 28 });
  for (const dir of dirs) {
    const cx = x + dir[0] * d, cz = z + dir[1] * d, rises = dir === towards;
    shaft(b, cx, cz, small, .6, rises ? vault : top, { seg: 12 });
    if (!rises) continue;
    for (const y of [NAVE.frieze - .45, NAVE.clerestorySill - .25]) b.lathe([[small, y], [small + .06, y + .03], [small + .06, y + .14], [small, y + .17]], cx, cz, arcSegments(small + .06, Math.PI * 2, y, 12, 6));
    for (const o of [-.4, .4]) shaft(b, cx - dir[0] * .08 + along[0] * o, cz - dir[1] * .08 + along[1] * o, .13, top, vault, { base: false, seg: 10 });
  }
}

// A crossing pier: a bundle round a big drum, four main shafts rising to the
// vault.
function crossingPier(b, x, z) {
  const r = 1.0;
  const shafts = Array.from({ length: 8 }, (_, k) => {
    const t = k / 8 * Math.PI * 2, major = k % 2 === 0, rr = major ? .26 : .15, d = r + (major ? .06 : -.02);
    return { x: x + Math.cos(t) * d, z: z + Math.sin(t) * d, r: rr, major };
  });
  footing(b, [[x, z, r + baseReach(r)], ...shafts.map(s => [s.x, s.z, s.r + baseReach(s.r)])], .45, .6);
  shaft(b, x, z, r, .6, NAVE.arcadeSpring, { seg: 32 });
  for (const s of shafts) shaft(b, s.x, s.z, s.r, .6, s.major ? NAVE.vaultSpring : NAVE.arcadeSpring, { seg: s.major ? 16 : 12 });
}

// A respond against a wall: a half drum with three shafts, `dir` into the
// room, up to `top`.
// The drum stands `face` metres along `dir` from (x, z), on the face of the
// wall, and only the `arc` either side of `dir` that clears the masonry is
// built; the plinth carries the shafts' bases.
function respond(b, x, z, dir, top, { face = .1, arc = Math.PI } = {}) {
  const perp = [-dir[1], dir[0]], cx = x + dir[0] * face, cz = z + dir[1] * face, t = Math.atan2(dir[1], dir[0]);
  b.prism([[-.8, -.05], [.8, -.05], [.7, .75], [-.7, .75]].map(([p, d]) => [cx + perp[0] * p + dir[0] * d, cz + perp[1] * p + dir[1] * d]), 0, .45);
  shaft(b, cx, cz, .42, .45, top, { seg: 20, a0: t - arc, a1: t + arc });
  for (const o of [-.42, 0, .42]) {
    const dd = o ? .3 : .45;
    shaft(b, cx + dir[0] * dd + perp[0] * o, cz + dir[1] * dd + perp[1] * o, o ? .12 : .17, .45, top, { seg: 12 });
  }
}

// A rib vault over a convex polygon of springing points (on the wall faces,
// in plan), fanned to a boss: one web per side, from the side's boundary
// arch up to the boss, its courses copies of that arch scaled to meet the
// ribs to the side's two corners and a ridge rising gently to the boss.
// Rectangles give quadripartite vaults; the apse, the ambulatory and the
// chapels use the same fan. `sides[k]` (corner k to k + 1): { rise, rib:
// 'transverse' | 'wall' | null, open } — an open side has no web (the apse's
// chord). Corner ribs are drawn unless `noRib` lists the corner. Returns the
// webs' surface functions, for ribs laid on them (the crossing's star).
// Webs have no silhouette (the ribs cover their edges and seams, 17 cm
// either side), so they may sag four times the tolerance, up to 8 cm;
// `fine` keeps them close to the surface, for the star's ribs that lie on it.
function vault(b, { corners, boss, ys, crown, sides, noRib = [], fine = false }) {
  const n = corners.length, rise = crown - ys;
  const d = corners.map(c => Math.hypot(c[0] - boss[0], c[1] - boss[1]));
  const diag = d.map(dk => arch(dk, rise));
  const air = [boss[0], ys - 4, boss[1]];
  const towards = p => [air[0] - p[0], air[1] - p[1], air[2] - p[2]];
  const ridge = (start, v) => start + (rise - start) * v * (2 - v);
  const webs = [];
  for (let k = 0; k < n; k++) {
    const side = sides[k];
    if (!side || side.open) continue;
    const A = corners[k], B = corners[(k + 1) % n], half = Math.hypot(B[0] - A[0], B[1] - A[1]) / 2;
    const boundary = arch(half, side.rise), ka = k, kb = (k + 1) % n;
    const S = (u, v) => {
      const Q = lerp2(lerp2(A, B, u), boss, v);
      const ra = diag[ka].y(d[ka] * (1 - v)), rb = diag[kb].y(d[kb] * (1 - v));
      const s = (ridge(side.rise, v) - (ra + rb) / 2) / side.rise;
      return [Q[0], ys + ra + (rb - ra) * u + s * boundary.y(-half + 2 * half * u), Q[1]];
    };
    // Across: the boundary arch, an even count so its apex is a vertex. Up:
    // the diagonal arches, sampled evenly in plan (steepest at the springing).
    const sag = fine ? tolerance(ys) : Math.min(.08, 4 * tolerance(ys)), cut = (r, angle, max, min) => Math.max(min, Math.min(max, Math.ceil(angle / Math.sqrt(8 * sag / r))));
    const nu = 2 * cut(boundary.rho, boundary.angle, 9, 3), nv = cut(Math.max(diag[ka].rho, diag[kb].rho), 1.5 * Math.max(diag[ka].angle, diag[kb].angle), 14, 4);
    b.surface(S, nu, nv, towards);
    webs.push(S);
    if (side.rib) {
      const mid = lerp2(A, B, .5), H = [(B[0] - A[0]) / (2 * half), 0, (B[1] - A[1]) / (2 * half)];
      b.sweep(archPath(boundary, [mid[0], ys, mid[1]], H, arcSegments(boundary.rho, boundary.angle, ys, 14, 3)), ribProfile(ys));
    }
  }
  // Corner ribs: half arches from each springing up to the boss.
  for (let k = 0; k < n; k++) {
    if (noRib.includes(k)) continue;
    const C = corners[k], H = [(C[0] - boss[0]) / d[k], 0, (C[1] - boss[1]) / d[k]];
    const path = archPath(diag[k], [boss[0], ys, boss[1]], H, arcSegments(diag[k].rho, diag[k].angle, ys, 14, 3));
    b.sweep(path.slice(Math.floor(path.length / 2)), ribProfile(ys));
  }
  b.painted(1, () => b.lathe([[0, crown - .55], [.22, crown - .52], [.36, crown - .42], [.42, crown - .3], [.4, crown - .2], [.46, crown - .12], [.46, crown + .05]], boss[0], boss[1], arcSegments(.46, Math.PI * 2, crown - .55, 24, 8)));
  return webs;
}

// A rib lying on a vault web S(u, v), along a path in (u, v).
function surfaceRib(b, S, path, n = 16) {
  const e = 1e-3, points = [];
  for (let i = 0; i <= n; i++) {
    const [u, v] = path(i / n), p = S(u, v);
    const du = sub(S(Math.min(1, u + e), v), S(Math.max(0, u - e), v)), dv = sub(S(u, Math.min(1, v + e)), S(u, Math.max(0, v - e)));
    let N = unit(cross(du, dv));
    if (N[1] > 0) N = scale(N, -1); // into the opening, below the web
    points.push({ p, N });
  }
  b.sweep(points.map((f, i) => {
    const T = unit(sub(points[Math.min(n, i + 1)].p, points[Math.max(0, i - 1)].p));
    return { p: f.p, N: f.N, B: unit(cross(T, f.N)) };
  }), tierceronProfile);
}

// Glass for a lancet in a frame (a along U, y up), tagged with its shape for
// the stained-glass layout (materials.js); a rose tagged with its radius
// and centre. Each window is listed with its frame (`glass.windows`), for
// the sun to find where its light crossed the glass (sky.js).
function glazing(glass, F, ac, w, halfWidth, sill, spring, rise, max = 22) {
  pane(glass, F.at(ac, 0, w), F, [halfWidth, spring, rise, sill], () => opening(0, halfWidth, sill, spring, rise, max));
}
function glazeRose(glass, F, w, r, cy) {
  pane(glass, F.at(0, 0, w), F, [r, cy, 0, -1], () => circle(0, cy, r, roseSegments(r, cy)));
}
function pane(glass, origin, F, tag, outline) {
  (glass.windows ??= []).push({ origin, u: F.U3, w: F.W3, tag, first: glass.count });
  glass.tag = tag;
  glass.polygon(outline(), [], origin, F.U3, [0, 1, 0], F.W3);
}
// The glass, each vertex with the index of its window (`window`) and the
// windows in its userData.
function glassGeometry(glass) {
  const geometry = glass.geometry(), windows = glass.windows ?? [], index = new Float32Array(glass.count);
  windows.forEach((window, i) => index.fill(i, window.first, windows[i + 1]?.first ?? index.length));
  geometry.setAttribute('window', new Float32BufferAttribute(index, 1));
  geometry.userData.windows = windows.map(({ origin, u, w, tag }) => ({ origin, u, w, tag }));
  return geometry;
}
// A lancet's outline with as many segments per half of its head, and a
// rose with as many round, as their height needs: the same for the hole in
// the wall and the glass in it.
const opening = (cx, halfWidth, sill, spring, rise, max) => { const a = arch(halfWidth, rise); return lancet(cx, halfWidth, sill, spring, rise, arcSegments(a.rho, a.angle, spring, max, 3)); };
const roseSegments = (r, cy) => arcSegments(r, Math.PI * 2, cy - r, 96, 24);

// A moulding round arch `a` springing at ys, centred at `ac` along the
// frame, on the face at `w`, standing out towards `toViewer`.
// `prof` may be a function of the height (rollProfile).
function mould(b, a, F, ac, ys, w, toViewer, prof, offset = 0, n = 14) {
  const curve = a.offset(offset), path = archPath(curve, F.at(ac, ys, w), F.U3, arcSegments(curve.rho, curve.angle, ys, n, 3));
  for (const f of path) { f.N = scale(f.N, -1); f.B = toViewer; }
  b.sweep(path, typeof prof === 'function' ? prof(ys) : prof);
}
// Tracery bars in the plane of a wall.
// `n` is the count up close (per half for an arch, round for a ring).
const bar = (b, F, path, width) => b.sweep(path.map(f => ({ ...f, B: F.W3 })), barProfile(width, Math.min(...path.map(f => f.p[1]))));
const archBar = (b, F, a, ac, ys, w, width, n = 12) => bar(b, F, archPath(a, F.at(ac, ys, w), F.U3, arcSegments(a.rho, a.angle, ys, n, 2)), width);
const lineBar = (b, F, a, y0, y1, w, width) => b.sweep(linePath(F.at(a, y0, w), F.at(a, y1, w), F.U3, F.W3), barProfile(width, y0));
// Rings and trefoils keep more than their distance needs (16 and 24): zoomed
// in on a rose, fewer read as polygons.
const ringBar = (b, F, ac, cy, w, r, width, n = 32) => bar(b, F, circlePath(F.at(ac, cy, w), F.U3, [0, 1, 0], r, arcSegments(r, Math.PI * 2, cy - r, n, Math.min(n, 16))), width);
// Three lobes, each curving on about 0.28 of the radius, round a length of
// about 6.6 r: chords of 6.6 r / m sag 19.4 r / m². A multiple of three
// segments keeps the lobes alike.
function trefoilBar(b, F, ac, cy, w, r, width) {
  const m = 3 * Math.ceil(Math.min(48, Math.max(24, Math.sqrt(19.4 * r / tolerance(cy - r)))) / 3), pts = [];
  for (let i = 0; i <= m; i++) {
    const t = i / m * Math.PI * 2, rr = r * (.72 + .28 * Math.cos(3 * (t - Math.PI / 2)));
    pts.push(F.at(ac + Math.cos(t) * rr, cy + Math.sin(t) * rr, w));
  }
  bar(b, F, pts.map((p, i) => ({ p, N: unit(cross(F.W3, sub(pts[(i + 1) % m], pts[(i + m - 1) % m]))) })), width);
}

// Rose tracery: rings, spokes and rosettes.
function rose(b, F, cy, w, r) {
  ringBar(b, F, 0, cy, w, r * .98, .1, 72);
  ringBar(b, F, 0, cy, w, r * .58, .07, 48);
  ringBar(b, F, 0, cy, w, r * .22, .08, 40);
  for (let k = 0; k < 16; k++) {
    const t = k / 16 * Math.PI * 2, c = Math.cos(t), s = Math.sin(t), inner = k % 2 ? r * .58 : r * .22;
    b.sweep(linePath(F.at(c * inner, cy + s * inner, w), F.at(c * r * .97, cy + s * r * .97, w), [-s * F.U3[0], c, -s * F.U3[2]], F.W3), barProfile(.06, cy - r));
    const m = (k + .5) / 16 * Math.PI * 2;
    ringBar(b, F, Math.cos(m) * r * .78, cy + Math.sin(m) * r * .78, w, r * .12, .05, 24);
  }
}

// The three-storey elevation between two piers (a bay of a main vessel), in
// the frame of the wall's centre line, W towards the aisle: arcade, foliage
// frieze, triforium, clerestory; mouldings, tracery, glass, and the passage
// behind the triforium. Full bays (7.3 m) get the Amiens design; the narrow
// bays of the apse one triforium unit and a two-light window.
function elevation(b, glass, F, L, { glazedTriforium = false } = {}) {
  const n = NAVE, hb = L / 2, wide = L > 5;
  const top = n.vaultSpring + 11.6;
  const arcade = arch(hb - (wide ? n.pier + .17 : .62), wide ? n.arcadeRise : 3.8);
  // Up to the frieze, the arcade wall; above it the upper wall, whose back
  // stands over the aisle roofs, outside (exterior: not baked).
  const outline = [[-hb, 0], [-arcade.a, 0]], an = arcSegments(arcade.rho, arcade.angle, n.arcadeSpring, 20, 3);
  arcade.points(an).forEach((p, k) => { if (k !== an) outline.push([p.x, n.arcadeSpring + p.y]); });
  outline.push([arcade.a, 0], [hb, 0], [hb, n.frieze], [-hb, n.frieze]);
  b.slab(outline, [], F.at(0, 0), F.U3, [0, 1, 0], F.W3, n.wall);
  const units = wide ? [-1.75, 1.75] : [0], unitHalf = wide ? 1.5 : 1.0;
  const holes = units.map(c => opening(c, unitHalf, n.triforiumSill, n.triforiumSpring, n.triforiumRise, 12));
  const window = wide ? { half: 2.75, spring: n.clerestorySpring, rise: n.clerestoryRise } : { half: 1.05, spring: 35.2, rise: 3.2 };
  holes.push(opening(0, window.half, n.clerestorySill, window.spring, window.rise, 22));
  b.slab([[-hb, n.frieze], [hb, n.frieze], [hb, top], [-hb, top]], holes, F.at(0, 0), F.U3, [0, 1, 0], F.W3, n.wall, ['front', 'outline']);
  const main = -n.wall / 2, aisle = n.wall / 2, toMain = scale(F.W3, -1);
  // Arcade mouldings on both faces; the foliage frieze and a string course
  // along the main face.
  for (const [w, view] of [[main, toMain], [aisle, F.W3]]) {
    mould(b, arcade, F, 0, n.arcadeSpring, w, view, rollProfile, .02);
    mould(b, arcade, F, 0, n.arcadeSpring, w, view, hoodProfile, .42);
  }
  b.painted(3, () => b.sweep(linePath(F.at(-hb, n.frieze - .1, main), F.at(hb, n.frieze - .1, main), toMain, [0, 1, 0]), friezeProfile));
  b.sweep(linePath(F.at(-hb, n.clerestorySill - .05, main), F.at(hb, n.clerestorySill - .05, main), toMain, [0, 1, 0]), stringCourse);

  // Triforium: each unit three trefoiled arches on colonnettes under its
  // arch, a pierced trefoil in the head; a colonnette rises from the middle
  // of the bay to the clerestory mullion.
  const tw = main + .12;
  for (const c of units) {
    mould(b, arch(unitHalf, n.triforiumRise), F, c, n.triforiumSpring, main, toMain, rollProfile, .02, 12);
    const lights = wide ? [-1, 0, 1] : [-.5, .5];
    for (const l of lights) archBar(b, F, arch(.45, .7), c + l, n.triforiumSpring - .55, tw, .05, 8);
    for (let k = 0; k < lights.length - 1; k++) {
      const p = F.at(c + (lights[k] + lights[k + 1]) / 2, 0, tw);
      shaft(b, p[0], p[2], .07, n.triforiumSill, n.triforiumSpring - .55, { seg: 10 });
    }
    trefoilBar(b, F, c, n.triforiumSpring + .55, tw, wide ? .5 : .35, .05);
  }
  if (wide) { const p = F.at(0, 0, tw); shaft(b, p[0], p[2], .09, n.triforiumSill, n.clerestorySill, { seg: 12, capital: false }); }
  // Behind the triforium: the passage floor, the back wall (glazed in the
  // choir and transept) and the masonry over the passage.
  b.slab([[-hb, -.55], [hb, -.55], [hb, .55], [-hb, .55]], [], F.at(0, n.triforiumSill - .25, aisle + .55), F.U3, F.W3, [0, 1, 0], .5);
  const backHoles = glazedTriforium ? units.map(c => opening(c, unitHalf - .15, n.triforiumSill + .2, n.triforiumSpring, n.triforiumRise - .2, 12)) : [];
  b.slab([[-hb, n.triforiumSill - .5], [hb, n.triforiumSill - .5], [hb, n.clerestorySill], [-hb, n.clerestorySill]], backHoles, F.at(0, 0, aisle + 1.35), F.U3, [0, 1, 0], F.W3, .5);
  if (glazedTriforium) for (const c of units) glazing(glass, F, c, aisle + 1.2, unitHalf - .15, n.triforiumSill + .2, n.triforiumSpring, n.triforiumRise - .2, 12);
  const over = n.triforiumSpring + n.triforiumRise + .1;
  b.slab([[-hb, over], [hb, over], [hb, n.clerestorySill], [-hb, n.clerestorySill]], [], F.at(0, 0, aisle + .55), F.U3, [0, 1, 0], F.W3, 1.1);

  // Clerestory: the window, its tracery and glass in the middle of the wall.
  mould(b, arch(window.half, window.rise), F, 0, window.spring, main, toMain, rollProfile, .02);
  if (wide) {
    lineBar(b, F, 0, n.clerestorySill, window.spring + 1.2, 0, .1);
    for (const s of [-1, 1]) {
      const c = s * 1.375;
      archBar(b, F, arch(1.3, 2.6), c, window.spring, 0, .075);
      lineBar(b, F, c, n.clerestorySill, window.spring, 0, .06);
      for (const l of [-.66, .66]) archBar(b, F, arch(.6, 1.4), c + l, window.spring, 0, .05, 10);
      ringBar(b, F, c, window.spring + 1.75, 0, .42, .05, 24);
    }
    ringBar(b, F, 0, window.spring + 3.65, 0, 1.15, .07, 40);
    for (let k = 0; k < 6; k++) { const t = k / 6 * Math.PI * 2; ringBar(b, F, Math.cos(t) * .62, window.spring + 3.65 + Math.sin(t) * .62, 0, .36, .04, 20); }
  } else {
    lineBar(b, F, 0, n.clerestorySill, window.spring, 0, .07);
    for (const l of [-.53, .53]) archBar(b, F, arch(.5, 1.3), l, window.spring, 0, .05, 10);
    ringBar(b, F, 0, window.spring + 1.85, 0, .4, .05, 24);
  }
  glazing(glass, F, 0, .02, window.half, n.clerestorySill, window.spring, window.rise);
}

// An outer wall of an aisle or a chapel between two supports, W pointing
// outside: a window over a string course, and in the aisles the blind
// trefoiled arcade of the dado under it, a stone bench at its foot.
function outerWall(b, glass, F, L, { height, sill, spring, rise, half, dado = true, lights = 2 }) {
  const n = NAVE, hb = L / 2, inner = -n.outerWall / 2, toRoom = scale(F.W3, -1);
  b.slab([[-hb, 0], [hb, 0], [hb, height], [-hb, height]], [opening(0, half, sill, spring, rise, 18)], F.at(0, 0), F.U3, [0, 1, 0], F.W3, n.outerWall, ['front', 'outline']);
  mould(b, arch(half, rise), F, 0, spring, inner, toRoom, rollProfile, 0, 18);
  if (lights === 2) {
    lineBar(b, F, 0, sill, spring, .1, .07);
    for (const s of [-1, 1]) archBar(b, F, arch(half / 2 - .03, rise * .5), s * half / 2, spring, .1, .06, 10);
    ringBar(b, F, 0, spring + rise * .62, .1, Math.min(.55, half * .3), .06, 24);
  }
  glazing(glass, F, 0, .12, half, sill, spring, rise, 18);
  b.sweep(linePath(F.at(-hb, sill - .3, inner), F.at(hb, sill - .3, inner), toRoom, [0, 1, 0]), stringCourse);
  if (!dado || L < 4) return;
  b.slab([[-hb, 0], [hb, 0], [hb, .45], [-hb, .45]], [], F.at(0, 0, inner - .22), F.U3, [0, 1, 0], F.W3, .45);
  const count = Math.max(3, Math.round(L / 1.2)), step = (L - .6) / count, aw = inner - .06;
  for (let k = 0; k <= count; k++) {
    const p = F.at(-hb + .3 + step * k, 0, aw - .04);
    shaft(b, p[0], p[2], .06, .45, 2.6, { seg: 8 });
    if (k === count) break;
    const c = -hb + .3 + step * (k + .5);
    archBar(b, F, arch(step / 2 - .06, step * .5), c, 2.6, aw, .05, 10);
    trefoilBar(b, F, c, 2.6 + step * .2, aw, step * .22, .035);
  }
}

// An end wall of a main vessel, W pointing outside: a rose over a glazed
// band or tall lancets, a portal at the foot. Its face to the room is laid
// in rows and columns two metres across (gridPolygon; the bake splits them
// no further), not the long slivers ear clipping cut it into, which the
// bake shaded in diagonal streaks.
function facade(b, glass, F, L, { roseY, roseR, lancets }) {
  const n = NAVE, hb = L / 2, top = derived.crown + 1.5, inner = -n.outerWall / 2, toRoom = scale(F.W3, -1);
  const { half, spring, rise, lintel, depth, trumeau } = PORTAL;
  const holes = [circle(0, roseY, roseR, roseSegments(roseR, roseY)), ...lancets.xs.map(x => opening(x, lancets.half, lancets.sill, lancets.spring, lancets.rise, 12)), lancet(0, half, 0, spring, rise, 18)];
  b.slab([[-hb, 0], [hb, 0], [hb, top], [-hb, top]], holes, F.at(0, 0), F.U3, [0, 1, 0], F.W3, n.outerWall, ['front', 'outline'], { grid: 2 });
  rose(b, F, roseY, .1, roseR);
  glazeRose(glass, F, .12, roseR, roseY);
  ringBar(b, F, 0, roseY, inner + .05, roseR + .1, .14, 96);
  for (const x of lancets.xs) {
    mould(b, arch(lancets.half, lancets.rise), F, x, lancets.spring, inner, toRoom, rollProfile, .02, 12);
    glazing(glass, F, x, .12, lancets.half, lancets.sill, lancets.spring, lancets.rise, 12);
  }
  b.sweep(linePath(F.at(-hb, lancets.sill - .3, inner), F.at(hb, lancets.sill - .3, inner), toRoom, [0, 1, 0]), stringCourse);
  // The portal: two orders of rolls round the arch under a hood, each
  // carried down the jambs by a shaft with its base and capital (at the
  // arris three quarters of it stand clear, on the face the half towards
  // the room). In the opening, a lintel on a trumeau between two doorways,
  // and over it a tympanum painted ultramarine and sown with gilt stars: a
  // gilt ring (the mandorla) between two small arches, framing the figures
  // of furnishings.js (portalSculpture).
  const portal = arch(half, rise), plane = inner + depth;
  for (const o of [0, .3]) mould(b, portal, F, 0, spring, inner, toRoom, rollProfile, o);
  mould(b, portal, F, 0, spring, inner, toRoom, hoodProfile, .65);
  const angle = v => Math.atan2(v[2], v[0]), into = angle(F.W3), room = angle(toRoom);
  for (const s of [-1, 1]) {
    const away = angle(scale(F.U3, s)), turn = Math.atan2(Math.sin(away - into), Math.cos(away - into)), a0 = turn > 0 ? away : into;
    const arris = F.at(s * half, 0, inner), face = F.at(s * (half + .3), 0, inner);
    shaft(b, arris[0], arris[2], .1, 0, spring, { seg: 12, a0, a1: a0 + Math.PI * 1.5 });
    shaft(b, face[0], face[2], .1, 0, spring, { seg: 12, a0: room - Math.PI / 2, a1: room + Math.PI / 2 });
  }
  const middle = F.at(0, 0, plane);
  shaft(b, middle[0], middle[2], trumeau, 0, lintel, { seg: 16 });
  const head = lintel + .45, tympanum = plane - .15;
  b.slab([[-half, lintel], [half, lintel], [half, head], [-half, head]], [], F.at(0, 0, plane), F.U3, [0, 1, 0], F.W3, .4);
  b.sweep(linePath(F.at(-half, lintel, plane - .2), F.at(half, lintel, plane - .2), [0, 1, 0], toRoom), rollProfile(lintel));
  b.painted(2, () => b.slab(lancet(0, half, head, spring, rise, 18), [], F.at(0, 0, plane), F.U3, [0, 1, 0], F.W3, .3));
  b.painted(1, () => ringBar(b, F, 0, head + 2.05, tympanum, 1.05, .06, 40));
  for (const s of [-1, 1]) {
    for (const e of [-.5, .5]) lineBar(b, F, s * 1.75 + e, head, head + .95, tympanum, .045);
    archBar(b, F, arch(.5, .8), s * 1.75, head + .95, tympanum, .045, 10);
  }
}

export const LABYRINTH = { radius: 6.05 }; // 12.1 m across the flats of the octagon

// Choir stalls along both sides of the choir: two tiers of oak seats, tall
// backs under a cornice, carved ends.
function stalls(planks, panels) {
  const z0 = 2 * M + 1.2, z1 = 6 * M - 1.5;
  for (const s of [-1, 1]) {
    for (const [tier, x, y] of [[0, s * (M - 2.1), 0], [1, s * (M - 1.35), .35]]) {
      const xa = Math.min(x, x + s * .7), xb = Math.max(x, x + s * .7);
      planks.box(xa, y, z0, xb, y + .45, z1);
      planks.box(xa, y + .45, z0, xb, y + .5, z1);
      if (tier === 1) {
        const back = s * (M - .75);
        planks.box(Math.min(back, back + s * .08), y, z0, Math.max(back, back + s * .08), 4.2, z1);
        planks.box(Math.min(back, back - s * .6), 4.2, z0, Math.max(back, back - s * .6), 4.4, z1);
      }
    }
    for (let k = 0; k <= 14; k++) {
      const z = z0 + (z1 - z0) * k / 14, outline = [[0, 0], [.75, 0], [.75, 1.0], [.6, 1.25], [.3, 1.3], [.1, 1.1], [0, 1.1]];
      panels.slab(outline.map(([a, y]) => [s * (M - 2.1) + s * a * 1.4, y]), [], [0, 0, z], [1, 0, 0], [0, 1, 0], [0, 0, 1], .06);
    }
  }
}

export function buildCathedral({ Builder = MeshBuilder } = {}) {
  const n = NAVE, d = derived;
  // Stone in chunks, one module of z by thirds of x, for culling.
  const chunks = new Map();
  const at = (x, z) => {
    const key = `${Math.floor(z / M)}:${x < -2.5 * M ? 'w' : x > 2.5 * M ? 'e' : 'c'}`;
    if (!chunks.has(key)) chunks.set(key, new Builder());
    return chunks.get(key);
  };
  const floor = new MeshBuilder(), glass = new MeshBuilder(), planks = new MeshBuilder(), panels = new MeshBuilder();
  const piers = [], walkable = [];

  // The floor, in pieces that meet edge to edge: nave and aisles, transept,
  // choir, the hemicycle and ambulatory (the chapels add their own below).
  const pave = pts => floor.polygon(pts, [], [0, 0, 0], [1, 0, 0], [0, 0, 1], [0, 1, 0]);
  const rect = (x0, z0, x1, z1) => pave([[x0, z0], [x1, z0], [x1, z1], [x0, z1]]);
  rect(-2 * M, d.z0, 2 * M, -M);
  rect(-4 * M, -M, 4 * M, 3 * M);
  rect(-3 * M, 3 * M, 3 * M, d.choirEnd);

  // Supports at the nodes of the grid, by the cells round them: a pilier
  // cantonné between a main vessel and its aisle, a crossing pier where
  // three main vessels meet, a lighter pier between two aisles, a respond
  // against a wall. Nodes on the axis of a vessel stand in its open floor.
  for (let i = -4; i <= 4; i++) for (let j = -7; j <= 6; j++) {
    if (i === 0 || j === 1 || (j === 6 && Math.abs(i) <= 2)) continue;
    const x = i * M, z = j * M;
    const around = [[i - 1, j - 1], [i, j - 1], [i - 1, j], [i, j]].map(([a, c]) => ({ t: cell(a, c), x: a * M + M / 2 - x, z: c * M + M / 2 - z }));
    const H = around.filter(c => c.t === 'H'), L = around.filter(c => c.t === 'L'), out = around.filter(c => c.t === '.');
    const b = at(x, z);
    if (H.length === 3) { crossingPier(b, x, z); piers.push([x, z, 1.7]); }
    else if (H.length === 2 && L.length === 2) {
      const v = unit([H[0].x + H[1].x, H[0].z + H[1].z]);
      pierCantonne(b, x, z, v, [-v[1], v[0]]);
      piers.push([x, z, 1.3]);
    } else if (L.length === 4) {
      pierCantonne(b, x, z, null, [1, 0], { core: .55, small: .19, top: n.aisleSpring });
      piers.push([x, z, 1.0]);
    } else if (out.length && out.length < 4) {
      const inside = around.filter(c => c.t !== '.'), v = unit([inside.reduce((s, c) => s + c.x, 0), inside.reduce((s, c) => s + c.z, 0)]);
      // On a straight wall the drum stands on its face, half a thickness
      // from the node, and half of it shows; in a corner of the room on the
      // corner of the two faces, a quarter showing. Where the walls turn a
      // corner into the room it fills the notch between their ends.
      const half = n.outerWall / 2, corner = inside.length === 1, straight = inside.length === 2;
      respond(b, x, z, v, H.length ? n.vaultSpring : n.aisleSpring,
        straight ? { face: half, arc: Math.PI / 2 + .1 } : corner ? { face: half * Math.SQRT2, arc: Math.PI / 4 + .1 } : {});
      piers.push([x, z, .9]);
    }
  }

  // Walls on the cell edges: the elevation between a main vessel and its
  // aisle (W towards the aisle), an outer wall between an aisle and the
  // outside (W outwards). End walls of main vessels are the façades below.
  const edge = (P, Q, a, c) => {
    const ta = cell(...a), tc = cell(...c);
    if (ta === tc) return;
    const U = [(Q[0] - P[0]) / M, (Q[1] - P[1]) / M], mid = lerp2(P, Q, .5), nrm = [-U[1], U[0]];
    const centreC = [c[0] * M + M / 2 - mid[0], c[1] * M + M / 2 - mid[1]];
    const toC = nrm[0] * centreC[0] + nrm[1] * centreC[1] > 0 ? nrm : [-nrm[0], -nrm[1]], toA = [-toC[0], -toC[1]];
    const b = at(mid[0], mid[1]);
    if (ta + tc === 'HL' || ta + tc === 'LH') elevation(b, glass, frame(mid, U, ta === 'L' ? toA : toC), M, { glazedTriforium: mid[1] > 0 });
    else if (ta + tc === 'L.' || ta + tc === '.L') outerWall(b, glass, frame(mid, U, ta === '.' ? toA : toC), M, { height: d.aisleCrown + 1.5, sill: 6.8, spring: 13.6, rise: 3.6, half: 2.1 });
  };
  for (let i = -4; i <= 4; i++) for (let j = -7; j <= 5; j++) edge([i * M, j * M], [i * M, (j + 1) * M], [i - 1, j], [i, j]);
  for (let i = -4; i <= 3; i++) for (let j = -7; j <= 6; j++) {
    if (j === 6 && i >= -2 && i <= 1) continue; // into the apse and the ambulatory
    edge([i * M, j * M], [(i + 1) * M, j * M], [i, j - 1], [i, j]);
  }
  const [west, ...transepts] = PORTALS;
  facade(at(...west.O), glass, frame(west.O, west.U, west.W), 2 * M, { roseY: 31.5, roseR: 5.4, lancets: { xs: [-4.4, -2.2, 0, 2.2, 4.4], half: .7, sill: 21.6, spring: 24.4, rise: 1.3 } });
  for (const end of transepts) facade(at(...end.O), glass, frame(end.O, end.U, end.W), 2 * M, { roseY: 31, roseR: 5.7, lancets: { xs: [-4.8, -2.4, 0, 2.4, 4.8], half: .8, sill: 13.4, spring: 22, rise: 1.9 } });

  // Main-vessel vaults. Sides against a wall spring from its face and carry
  // a wall rib; between bays a transverse rib, drawn by one bay of the two.
  const ribT = draw => ({ inset: 0, rise: n.vaultRise - .3, rib: draw ? 'transverse' : null });
  const ribW = { inset: n.wall / 2, rise: 10.6, rib: 'wall' }, ribF = { inset: n.outerWall / 2, rise: 10.6, rib: 'wall' };
  const highVault = (x0, z0, x1, z1, [S, E, N, W], fine = false) => vault(at((x0 + x1) / 2, (z0 + z1) / 2), {
    corners: [[x0 + W.inset, z0 + S.inset], [x1 - E.inset, z0 + S.inset], [x1 - E.inset, z1 - N.inset], [x0 + W.inset, z1 - N.inset]],
    boss: [(x0 + x1) / 2, (z0 + z1) / 2], ys: n.vaultSpring, crown: d.crown, sides: [S, E, N, W], fine
  });
  for (let j = -7; j <= 5; j++) {
    if (j === 0 || j === 1) continue;
    const south = j === -7 ? ribF : ribT(j !== 2), north = ribT(j === 5);
    highVault(-M, j * M, M, (j + 1) * M, [south, ribW, north, ribW]);
  }
  for (const s of [-1, 1]) for (let k = 1; k <= 3; k++) {
    const x0 = Math.min(s * k * M, s * (k + 1) * M), x1 = x0 + M;
    const inward = ribT(k > 1), outward = k === 3 ? ribF : ribT(false);
    highVault(x0, 0, x1, 2 * M, s > 0 ? [ribW, outward, ribW, inward] : [ribW, inward, ribW, outward]);
  }
  // The crossing: quadripartite with tiercerons and liernes, a star, and
  // small bosses where they meet.
  const webs = highVault(-M, 0, M, 2 * M, [ribT(true), ribT(true), ribT(true), ribT(true)], true);
  const cb = at(0, M);
  for (const S of webs) {
    surfaceRib(cb, S, t => [t * .5, t * .62]);
    surfaceRib(cb, S, t => [1 - t * .5, t * .62]);
    surfaceRib(cb, S, t => [.5 - t * .5, .62 + t * .2]);
    surfaceRib(cb, S, t => [.5 + t * .5, .62 + t * .2]);
    const p = S(.5, .62);
    cb.painted(1, () => cb.lathe([[0, p[1] - .3], [.16, p[1] - .26], [.22, p[1] - .14], [.24, p[1] + .05]], p[0], p[2], arcSegments(.24, Math.PI * 2, p[1] - .3, 16, 6)));
  }

  // Aisle vaults: square bays. Transverse ribs drawn by the bay to the
  // south and to the west of each.
  const inset = (i, j, di, dj) => {
    const t = cell(i, j), o = cell(i + di, j + dj);
    return t === o ? 0 : o === 'H' ? n.wall / 2 : n.outerWall / 2;
  };
  for (let i = -4; i <= 3; i++) for (let j = -7; j <= 5; j++) {
    if (cell(i, j) !== 'L') continue;
    const x0 = i * M, z0 = j * M, x1 = x0 + M, z1 = z0 + M, intoApse = j === 5 && (i === -2 || i === 1);
    const w = inset(i, j, -1, 0), e = inset(i, j, 1, 0), s = inset(i, j, 0, -1), nn = intoApse ? 0 : inset(i, j, 0, 1);
    const same = [cell(i, j - 1) === 'L', cell(i + 1, j) === 'L', cell(i, j + 1) === 'L' || intoApse, cell(i - 1, j) === 'L'];
    const draw = [true, !same[1], !same[2] && !intoApse, true];
    const sides = same.map((sm, k) => ({ rise: sm ? n.aisleRise - .3 : n.aisleRise - .9, rib: draw[k] ? (sm ? 'transverse' : 'wall') : null }));
    vault(at(x0 + M / 2, z0 + M / 2), { corners: [[x0 + w, z0 + s], [x1 - e, z0 + s], [x1 - e, z1 - nn], [x0 + w, z1 - nn]], sides, boss: [x0 + M / 2, z0 + M / 2], ys: n.aisleSpring, crown: d.aisleCrown });
  }

  // The apse: seven sides on a semicircle of one module round (0, 6M); the
  // ambulatory round it; the radiating chapels beyond.
  const [ax, az] = d.apse, sides = n.apseSides;
  const ring = (r, k) => { const t = Math.PI * k / sides; return [ax + Math.cos(t) * r, az + Math.sin(t) * r]; };
  for (let k = 1; k < sides; k++) {
    const [x, z] = ring(M, k), v = unit([ax - x, az - z]);
    pierCantonne(at(x, z), x, z, v, [-v[1], v[0]], { core: .55, small: .2 });
    piers.push([x, z, 1.1]);
  }
  for (let k = 0; k < sides; k++) {
    const P = ring(M, k), Q = ring(M, k + 1), mid = lerp2(P, Q, .5), L = Math.hypot(Q[0] - P[0], Q[1] - P[1]);
    elevation(at(mid[0], mid[1]), glass, frame(mid, [(Q[0] - P[0]) / L, (Q[1] - P[1]) / L], unit([mid[0] - ax, mid[1] - az])), L, { glazedTriforium: true });
  }
  vault(at(ax, az + M / 2), {
    corners: Array.from({ length: sides + 1 }, (_, k) => ring(M - n.wall / 2, k)), boss: [ax, az], ys: n.vaultSpring, crown: d.crown - .3,
    sides: [...Array.from({ length: sides }, () => ({ rise: 7.6, rib: 'wall' })), { open: true }], noRib: [0, sides]
  });
  for (let k = 0; k <= sides; k++) {
    const [x, z] = ring(2 * M, k), v = unit([ax - x, az - z]);
    if (k === 0 || k === sides) pierCantonne(at(x, z), x, z, null, [0, 1], { core: .55, small: .19, top: n.aisleSpring });
    else respond(at(x, z), x, z, v, n.aisleSpring);
    piers.push([x, z, 1.0]);
  }
  const ambInner = M + n.wall / 2, ambOuter = 2 * M - n.outerWall / 2;
  pave([[2 * M, az], ...Array.from({ length: sides - 1 }, (_, k) => ring(2 * M, k + 1)), [-2 * M, az]]);
  for (let k = 0; k < sides; k++) {
    const a = ring(ambInner, k), b2 = ring(ambInner, k + 1), c = ring(ambOuter, k + 1), e = ring(ambOuter, k), boss = ring(1.5 * M, k + .5);
    vault(at(boss[0], boss[1]), {
      corners: [a, b2, c, e], boss, ys: n.aisleSpring, crown: d.aisleCrown,
      sides: [{ rise: 4.6, rib: 'wall' }, { rise: n.aisleRise - .3, rib: k === sides - 1 ? 'transverse' : null }, { rise: 4.4, rib: 'wall' }, { rise: n.aisleRise - .3, rib: 'transverse' }]
    });
    // The chapel: an apsidiole of five sides of an octagon (the axial chapel
    // a straight bay deeper), opening off the ambulatory.
    const P = ring(2 * M, k), Q = ring(2 * M, k + 1), mid = lerp2(P, Q, .5), half = Math.hypot(Q[0] - P[0], Q[1] - P[1]) / 2;
    const o = unit([mid[0] - ax, mid[1] - az]), along = [(Q[0] - P[0]) / (2 * half), (Q[1] - P[1]) / (2 * half)];
    const deep = k === 3 ? 6.5 : 0, R = half * 1.05, push = deep + .4, centre = [mid[0] + o[0] * push, mid[1] + o[1] * push];
    const outline = [P];
    if (deep) outline.push([P[0] + o[0] * push, P[1] + o[1] * push]);
    for (let m = 0; m <= 4; m++) {
      const t = -Math.PI / 2 + Math.PI * m / 4, ct = Math.cos(t), st = Math.sin(t);
      outline.push([centre[0] + (o[0] * ct + along[0] * st) * R, centre[1] + (o[1] * ct + along[1] * st) * R]);
    }
    if (deep) outline.push([Q[0] + o[0] * push, Q[1] + o[1] * push]);
    outline.push(Q);
    for (let m = 0; m + 1 < outline.length; m++) {
      const A = outline[m], B = outline[m + 1], L = Math.hypot(B[0] - A[0], B[1] - A[1]);
      if (L < .5) continue;
      const U = [(B[0] - A[0]) / L, (B[1] - A[1]) / L], mm = lerp2(A, B, .5), away = [mm[0] - centre[0], mm[1] - centre[1]];
      const nrm = [U[1], -U[0]], out = nrm[0] * away[0] + nrm[1] * away[1] > 0 ? nrm : [-nrm[0], -nrm[1]];
      outerWall(at(mm[0], mm[1]), glass, frame(mm, U, out), L, { height: n.chapelSpring + n.chapelRise + 1.5, sill: 4.2, spring: 11.2, rise: 2.4, half: Math.max(.5, Math.min(1.1, L / 2 - .45)), dado: false, lights: L > 3.2 ? 2 : 1 });
    }
    const inner = outline.slice(1, -1).map(p => lerp2(p, centre, n.outerWall / 2 / Math.hypot(p[0] - centre[0], p[1] - centre[1])));
    vault(at(centre[0], centre[1]), {
      corners: [P, ...inner, Q], boss: centre, ys: n.chapelSpring, crown: n.chapelSpring + n.chapelRise,
      sides: [...[P, ...inner].map(() => ({ rise: 3.4, rib: 'wall' })), { rise: n.chapelRise - .4, rib: 'transverse' }]
    });
    pave(outline);
    walkable.push({ circle: [centre[0], centre[1], R - .9] });
  }

  // The choir stalls (the rest of the furniture is in furnishings.js).
  stalls(planks, panels);

  walkable.push(
    { rect: [-2 * M + 1.2, d.z0 + 1.2, 2 * M - 1.2, 0] },
    { rect: [-4 * M + 1.2, -M + 1.2, 4 * M - 1.2, 3 * M - 1.2] },
    { rect: [-3 * M + 1.2, 2 * M, 3 * M - 1.2, d.choirEnd] },
    { ring: [ax, az, 2 * M - 1.2] }
  );
  return {
    stone: [...chunks.values()].map(b => b.geometry()),
    floor: floor.geometry(), glass: glassGeometry(glass), planks: planks.geometry(), panels: panels.geometry(),
    piers, walkable
  };
}
