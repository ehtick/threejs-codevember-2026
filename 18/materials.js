import { Color, DoubleSide, Euler, LightingNode, Matrix3, Matrix4, MeshBasicNodeMaterial, MeshStandardNodeMaterial, MeshPhysicalNodeMaterial, Vector3 } from 'three/webgpu';
import {
  Fn, If, Loop, float, vec2, vec3, vec4, mat3, uniform, uv, select, smoothstep, mix, min, max, abs, atan, cos, sin, fwidth, step,
  positionWorld, positionView, normalViewGeometry, normalWorldGeometry, attribute, mx_cell_noise_float,
  normalView, positionViewDirection, positionWorldDirection, cameraWorldMatrix, cameraViewMatrix, roughness, clearcoatRoughness, clearcoatNormalView, pmremTexture, reflectVector, cubeTexture,
  textureSize, screenCoordinate, interleavedGradientNoise, cameraProjectionMatrix,
  modelViewMatrix, positionLocal, screenSize, varying
} from 'three/tsl';
import { derived, LABYRINTH } from './cathedral.js';
import { noise } from './noise-volume.js';

// Every surface is procedural and world-space: there are no image textures.
// Detail comes from a baked, tileable noise volume (noise-volume.js) read at
// several scales. The bake (vertexbake.js) bounces light off
// material.color (it cannot run the node graph), so each material also
// carries the average of its pattern there.

// 1 below lo, 0 above hi (smoothstep with reversed edges is undefined on Metal).
const below = (lo, hi, x) => smoothstep(lo, hi, x).oneMinus();

// Normal from a procedural height field in metres, by screen-space
// derivatives (Mikkelsen's surface gradient, unnormalised so a height in
// metres gives the true slope).
const bump = height => {
  const sx = positionView.dFdx(), sy = positionView.dFdy(), n = normalViewGeometry;
  const r1 = sy.cross(n), r2 = n.cross(sx), det = sx.dot(r1);
  const gradient = det.sign().mul(r1.mul(height.dFdx()).add(r2.mul(height.dFdy())));
  return det.abs().mul(n).sub(gradient).normalize();
};

// Fades a high-frequency detail out where it would alias: when its period
// shrinks below a few pixels.
const resolved = (coordinate, period) => below(period * .25, period * .6, fwidth(coordinate));

// How much of a pixel a line `half` either side of its middle covers: `d`
// the distance from the middle, `across` the coordinate it is measured
// along (a box filter one pixel wide). A line thinner than a pixel fades to
// its share of it, rather than breaking into dashes that crawl as the camera
// moves. The pixel's width comes from `across`, not from `d`, whose slope
// flips in the line's middle, where its derivatives read zero. `cover` is
// the same for a pixel `w` wide.
const cover = (d, half, w) => {
  const h = float(half);
  return min(d.add(w.mul(.5)), h).sub(max(d.sub(w.mul(.5)), h.negate())).div(w).clamp(0, 1);
};
const band = (d, half, across) => cover(d, half, fwidth(across).max(1e-6));

// How much of a pixel `w` wide (in x) a row of lines covers, one at every
// whole x and `half` either side: the row's exact integral over the pixel,
// so it settles to the lines' share (2 half) however many fall in it.
const stripes = (x, half, w) => {
  const integral = s => s.add(half).floor().mul(half * 2).add(s.add(half).fract().min(half * 2));
  return integral(x.add(w.mul(.5))).sub(integral(x.sub(w.mul(.5)))).div(w);
};

// Half the width of the stone's mortar joints, in metres.
const JOINT = .004;

// Running-bond masonry on a plane: courses of height `course` along v,
// blocks of varying length along u, the joints offset per course. The
// distances to the nearest head (upright) and bed joint, which way along u
// and v they grow, how much of the pixel each joint covers, and an id per
// block.
function ashlar(u, v, course, block, seed) {
  const row = v.div(course).floor();
  const length = block.mul(mx_cell_noise_float(vec3(row, seed, 1.5)).mul(.7).add(.65));
  const shifted = u.div(length).add(mx_cell_noise_float(vec3(row, seed, 7.5)));
  const fu = shifted.fract().mul(length), fv = v.div(course).fract().mul(course);
  const toHead = min(fu, length.sub(fu)), toBed = min(fv, course.sub(fv));
  return {
    toHead, toBed, head: band(toHead, JOINT, u), bed: band(toBed, JOINT, v),
    awayHead: select(fu.lessThan(length.mul(.5)), float(1), float(-1)), awayBed: select(fv.lessThan(course.mul(.5)), float(1), float(-1)),
    id: mx_cell_noise_float(vec3(shifted.floor(), row, seed))
  };
}

// Rain-water streaks on an upright face, `u` along it: dark runs, one at
// most in each column 45 cm wide and each span 3.2 m high (narrower, they
// were hairlines that read as scratches on the plain walls), whether there
// is one, where in the column, how wide, and where in the span it starts
// from hashes of the column and span (so that none repeats), fading and
// narrowing as it runs down.
function streaks(u, y, seed) {
  const COLUMN = .45, SPAN = 3.2;
  const column = u.div(COLUMN).floor(), across = u.div(COLUMN).fract();
  const height = y.div(SPAN).add(mx_cell_noise_float(vec3(column, seed, 1)));
  const h = vec3(column, height.floor(), seed), s = height.fract(); // s: 0 at the foot of the span, 1 at its top
  const on = step(.55, mx_cell_noise_float(h));
  const centre = mx_cell_noise_float(h.add(vec3(0, 0, 11))).mul(.3).add(.35);
  const width = mx_cell_noise_float(h.add(vec3(0, 0, 23))).mul(.2).add(.1).mul(s.mul(.5).add(.5));
  const top = mx_cell_noise_float(h.add(vec3(0, 0, 37))).mul(.3).add(.7);
  return on.mul(below(0, width, across.sub(centre).abs())).mul(below(top.sub(.02), top, s)).mul(smoothstep(0, top, s));
}

// The noise volume repeats every 1 / scale metres along its axes. Read
// through a frame turned a little on every axis, the walls cut it on a
// slant, and its stains never line up again.
const turned = mat3(new Matrix3().setFromMatrix4(new Matrix4().makeRotationFromEuler(new Euler(.31, .73, .19))));

// The limestone of Amiens, as it is inside today:
//   ashlar  courses 42 cm high; round piers and shafts in drums, with no
//           upright joints; lime mortar recessed in the joints, the arrises
//           softened and here and there broken back.
//   stone   cream when clean, a warm grey after eight centuries; each block
//           only a little lighter or darker, warmer or greyer than the
//           next: the variation is in the stains, which run across the
//           blocks, in clouds and blotches; fossil-shell pits.
//   wear    grey-green patina in patches, heavier low down; rain-water
//           streaks down the walls; candle soot rising into the vaults and
//           settling on downward faces; dust on ledges; damp at the foot;
//           a dark polish where hands have touched the piers.
//   paint   (geometry attribute) 1: water gilding — gold leaf in 8 cm
//           squares with faint overlaps, burnished unevenly, tarnished and
//           rubbed through to red bole in specks; 2: ultramarine vault webs
//           and tympana, brushed and sooted, sown with gilt eight-pointed
//           stars; 3: carved foliage; 4: sculpture, without joints.
// `weathering` runs from the stone restored (0) to the stone as it is.
export const weathering = uniform(1);
// The stone's mean albedo at a weathering, for the bake.
export const stoneAlbedo = (w, target) => target.setRGB(.72 + (.44 - .72) * w, .69 + (.42 - .69) * w, .63 + (.39 - .63) * w);
export function createStone() {
  // material.color is what the bake bounces: the stone's true average albedo.
  const material = new MeshStandardNodeMaterial({ color: stoneAlbedo(0, new Color()), roughness: .85 });
  material.name = 'Limestone';
  const p = positionWorld, nWorld = normalWorldGeometry, n = nWorld.abs();
  const w = n.pow(vec3(8)), plan = w.y.div(w.x.add(w.y).add(w.z)).toVar();
  // The pixel's size on the surface; detail about `size` across fades out as
  // the pixel grows past a quarter of it (the noise volume has no mipmaps to
  // do it), or it sparkles.
  const footprint = max(p.dFdx().length(), p.dFdy().length()).toVar();
  const sharp = size => below(size * .25, size * .6, footprint);
  // Upright faces are laid out in the nearer of the two upright projections
  // (not a blend of both, which would cross two sets of joints at 45°), their
  // courses at the same heights in both. Curved ones (a radius under about
  // 2 m: the piers, the shafts) are drums, with no upright joints. Floors,
  // ledges and vault webs are laid out in plan.
  const curvature = fwidth(nWorld).length().div(fwidth(p).length().max(1e-6));
  const flat = below(.4, .7, curvature).toVar();
  // A face at 45° (the diagonal sides of the octagonal plinths) has n.x and
  // n.z equal, and which wins was decided by rounding that changes with the
  // camera: the whole face flipped between the two layouts (its joints and
  // tone) as the view turned. A margin settles it the same way every time.
  const facingX = n.x.greaterThan(n.z.add(1e-3)), along = select(facingX, p.z, p.x), alongAxis = select(facingX, vec3(0, 0, 1), vec3(1, 0, 0));
  const W = ashlar(along, p.y, float(.42), float(.9), select(facingX, float(3), float(5))), Y = ashlar(p.x, p.z, float(.5), float(.8), 9);
  // Paint 4: sculpture, each piece cut from one block: no joints across it
  // and no arrises to round.
  const paint = attribute('paint', 'float');
  const carved = step(3.5, paint).toVar();
  const joint = mix(max(W.bed, W.head.mul(flat)), max(Y.bed, Y.head), plan).mul(carved.oneMinus()).toVar();
  const toHead = W.toHead.add(flat.oneMinus().mul(9));
  const edge = mix(mix(min(W.toBed, toHead), min(Y.toBed, Y.toHead), plan), float(1), carved).toVar();
  // Which way, in the world, the distance from the nearest joint grows.
  const away = mix(
    select(W.toBed.lessThan(toHead), vec3(0, W.awayBed, 0), alongAxis.mul(W.awayHead)),
    select(Y.toBed.lessThan(Y.toHead), vec3(0, 0, Y.awayBed), vec3(Y.awayHead, 0, 0)), plan).toVar();
  // A drum's id comes from its course alone, the same in both projections.
  const drum = mx_cell_noise_float(vec3(p.y.div(.42).floor(), 4, 3.5));
  const id = mix(select(flat.greaterThan(.5), W.id, drum), Y.id, plan).toVar();
  const u = mix(along, p.x, plan), v = mix(p.y, p.z, plan);

  // Noise: broad and cloudy (running across the blocks), per block (offset
  // by its id) and fine.
  const q = p.add(vec3(id.mul(31.7), id.mul(17.3), id.mul(23.9)));
  const slant = turned.mul(p).toVar();
  const broad = noise(slant, .04).toVar(), cloud = noise(slant, .25).toVar(), block = noise(q, .3).toVar(), fine = noise(q, 2.4).toVar();

  // Broken arrises: where a coarse noise rises, the edge knocked back up to
  // 3 cm from the joint, as soft in outline as the noise (and the same on
  // both blocks, or the relief would step at the joint).
  const chip = smoothstep(.6, .76, noise(slant, .9).g).mul(below(0, .03, edge)).mul(sharp(.03)).toVar();
  // Fossil shells, in some blocks.
  const pit = below(.05, .1, fine.b).mul(smoothstep(.55, .8, block.r)).mul(sharp(.015)).toVar();

  const aged = weathering;
  const limestone = mix(vec3(.78, .74, .66), vec3(.54, .51, .46), aged);
  // The noise's fBm stays within about ±.12 of its middle: `spread` maps
  // that to 0…1.
  const spread = x => smoothstep(.32, .68, x);
  // Each block a little lighter or darker, warmer or greyer; one in six a
  // darker, greyer stone from another bed.
  const odd = step(.83, id.mul(23.7).fract());
  const tone = id.mul(.12).add(.94).mul(odd.mul(-.14).add(1)), hue = mix(vec3(1), vec3(.95, .99, 1.05), id.mul(57.1).fract().mul(.6).add(odd.mul(.4)));
  // Stains across the blocks, broad and cloudy; within each block, its
  // bedding (thin layers, level as it lay in the quarry) and grain.
  const mottle = mix(float(.8), float(1.12), spread(broad.r)).mul(mix(float(.86), float(1.08), spread(cloud.r)))
    .mul(mix(float(.95), float(1.04), spread(noise(q.mul(vec3(.15, 1, .15)), 1.5).r)))
    .mul(mix(float(1), fine.g.mul(.12).add(.94), sharp(.01)));
  const y = p.y;
  const patina = smoothstep(.45, .65, noise(slant.mul(vec3(1, .35, 1)), .15).g).mul(below(2, 14, y).mul(.6).add(.4)).mul(aged).toVar();
  const soot = smoothstep(6, 30, y).mul(broad.r.mul(.1).add(.04)).add(max(nWorld.y.negate(), 0).mul(smoothstep(6, 26, y)).mul(.06)).mul(aged.mul(.8).add(.5)).toVar();
  // Streaks in both upright projections, weighed as the face turns between
  // them; seen from far off, their mean darkening instead of a shimmer.
  const runs = streaks(p.z, y, 1).mul(w.x).add(streaks(p.x, y, 2).mul(w.z)).div(w.x.add(w.z).max(1e-6));
  const streak = mix(float(.033), runs, sharp(.2)).mul(spread(cloud.g).mul(.8).add(.4)).mul(plan.oneMinus()).mul(aged.mul(.16).add(.04));
  const damp = below(.1, mix(float(.9), float(2.4), aged), y).mul(aged.mul(.15).add(.1)).mul(broad.g.mul(.6).add(.7));
  const touch = smoothstep(.55, .9, y).mul(below(1.6, 2.0, y)).mul(n.y.oneMinus()).mul(smoothstep(.35, .65, broad.g)).toVar();
  const dust = smoothstep(.7, .92, nWorld.y).mul(smoothstep(.5, 1.5, y)).mul(block.g.mul(.5).add(.5)).toVar();

  const grime = soot.add(streak).add(damp).clamp(0, .6);
  let stone = limestone.mul(tone).mul(hue).mul(mottle);
  stone = mix(stone, vec3(.3, .32, .29), patina.mul(.6));
  stone = stone.mul(pit.mul(-.25).add(1)).mul(chip.mul(.08).add(1)).mul(touch.mul(-.22).add(1));
  stone = mix(stone, vec3(.42, .4, .37), dust.mul(.6)).mul(grime.oneMinus());
  // Lime mortar, weathered with the stone and a shade darker than it (it
  // sits in its recess). Left light, it drew bright lines round every block
  // of the darkened stone, like light through cracks.
  const mortar = mix(vec3(.62, .6, .55), vec3(.42, .41, .38), aged).mul(fine.g.mul(.2).add(.9)).mul(grime.mul(1.1).oneMinus().max(.15));
  const bare = mix(stone, mortar, joint);
  const bareRough = mix(block.g.mul(.1).add(.8).sub(touch.mul(.3)).add(dust.mul(.1)), float(.95), joint);

  // Paint.
  const gilt = step(.5, paint).mul(step(paint, 1.5)), blue = step(1.5, paint).mul(step(paint, 2.5));
  // Paint 3: carved foliage (the frieze, the capitals): deep-cut leaves,
  // their lobes from the ridged noise, shadowed in the hollows.
  const foliage = step(2.5, paint).mul(carved.oneMinus()).toVar();
  const leaf = smoothstep(.35, .75, noise(p, 1.3).a.mul(.6).add(fine.a.mul(.4))).toVar();
  const cellSize = .8, sq = p.xz.div(cellSize), cell = sq.floor();
  const centre = cell.add(vec2(mx_cell_noise_float(vec3(cell, 11)), mx_cell_noise_float(vec3(cell, 12))).mul(.6).add(.2)).mul(cellSize);
  const d = p.xz.sub(centre), r = d.length(), starAngle = atan(d.y, d.x);
  const starRadius = mix(float(.022), float(.075), cos(starAngle.mul(4)).abs().pow(5)).mul(mx_cell_noise_float(vec3(cell, 13)).mul(.5).add(.75));
  const aaStar = fwidth(r).max(1e-4);
  const star = below(starRadius.sub(aaStar), starRadius.add(aaStar), r).mul(blue);
  const leafed = max(gilt, star).toVar();
  // Gold leaf squares (8 cm) with faint overlaps along their edges (no more
// than a hint: stronger, they tiled the gilding like a bathroom wall).
  const leafU = u.div(.08), leafV = v.div(.08);
  const seamDistance = min(leafU.sub(leafU.round()).abs(), leafV.sub(leafV.round()).abs()).mul(.08);
  const seam = below(.0008, .002, seamDistance).mul(resolved(leafU.mul(.08), .08));
  const rubbed = smoothstep(.86, .93, fine.a).mul(smoothstep(.4, .8, block.r)).toVar();
  const gold = leafed.mul(rubbed.oneMinus()).toVar();
  const goldColour = vec3(1, .71, .29).mul(broad.g.mul(.12).add(.88)).mul(seam.mul(-.04).add(1)).mul(soot.mul(.55).oneMinus());
  const bole = vec3(.24, .07, .035);
  const ultramarine = vec3(.016, .032, .15).mul(block.r.mul(.35).add(.82)).mul(fine.g.mul(.2).add(.9)).mul(soot.mul(.8).oneMinus().max(.25));
  const base = mix(mix(bare, ultramarine, blue), bole, leafed.mul(rubbed));
  material.colorNode = mix(base, goldColour, gold).mul(foliage.mul(leaf.oneMinus()).mul(-.55).add(1));
  material.metalnessNode = gold;
  material.roughnessNode = mix(mix(bareRough, float(.86), blue), block.g.mul(.15).add(.3).add(seam.mul(.03)).add(soot.mul(.15)), gold);
  // The relief. A bump from screen-space derivatives turns any step in the
  // height into a line of spikes, dashed by the 2×2 pixel quads, so what
  // differs from block to block (its own undulation, grain and shells)
  // falls to nothing at its joints, and the arrises, rounded over 8 mm,
  // tilt the normal exactly instead (the slope of their profile, towards
  // the joint). The mortar's recess is left to its colour.
  // The face: a gentle undulation from the broad noise (its finest octave
  // 20 cm), and over it a grain from the noise at 8 cm a period (features
  // of 5 mm and less), fading out as the pixel outgrows it, and not read at
  // all beyond. Coarser noise crumpled the face in lumps under a raking sun.
  const grainFade = sharp(.003);
  const grain = Fn(() => {
    const relief = float(0).toVar();
    If(grainFade.greaterThan(0), () => { relief.assign(noise(turned.mul(q), 12).level(0).g.sub(.5).mul(.001).mul(grainFade)); });
    return relief;
  })();
  const inside = smoothstep(0, .01, edge).mul(sharp(.02));
  const height = chip.mul(-.004)
    .add(pit.mul(-.0008).add(grain).add(broad.g.sub(.5).mul(.004)).mul(inside))
    .add(star.mul(.0006))
    .add(foliage.mul(leaf.mul(.018).add(fine.b.mul(.004))));
  const ARRIS = .008, t = edge.div(ARRIS).clamp(0, 1);
  const slope = t.mul(t.oneMinus()).mul(6 * .0015 / ARRIS).mul(sharp(.016)).mul(leafed.oneMinus());
  const tilt = cameraViewMatrix.mul(vec4(away.sub(nWorld.mul(nWorld.dot(away))).mul(slope), 0)).xyz;
  material.normalNode = bump(height).sub(tilt).normalize();
  return material;
}

// Scratches in a polished floor at `p` (in plan): short strokes, faintly
// curved and tapering at both ends, in three layers of cells (11, 17 and
// 23 cm) turned against each other and against the slabs, so that they run
// every way. At most one in a cell, kept inside it, so no cell need look at
// its neighbours. Each is box-filtered across a pixel `footprint` wide: far
// off it fades to its share of the pixel instead of breaking up. 1 on a
// scratch, 0 off it.
function scratches(p, footprint) {
  let total = float(0);
  for (const [size, angle, seed] of [[.11, .4, 41], [.17, 1.3, 47], [.23, 2.3, 53]]) {
    const c = Math.cos(angle), s = Math.sin(angle);
    const r = vec2(p.x.mul(c).sub(p.y.mul(s)), p.x.mul(s).add(p.y.mul(c))).div(size);
    const cell = r.floor(), h = k => mx_cell_noise_float(vec3(cell, seed + k));
    const theta = h(0).mul(Math.PI), along = vec2(cos(theta), sin(theta));
    // From the stroke's middle (within a tenth of the cell's), in metres.
    const rel = r.fract().sub(.5).sub(vec2(h(1), h(2)).sub(.5).mul(.2)).mul(size);
    const a = rel.dot(along), length = h(3).mul(.22).add(.12).mul(size);
    const bend = h(4).sub(.5).mul(2 / size); // up to a twentieth of the cell's width off straight
    const d = rel.dot(vec2(along.y.negate(), along.x)).sub(a.mul(a).mul(bend)).abs();
    const half = a.div(length).pow(2).oneMinus().max(0).sqrt().mul(h(5).mul(.0004).add(.0002));
    const w = footprint.max(1e-6), covered = min(d.add(w.mul(.5)), half).sub(max(d.sub(w.mul(.5)), half.negate())).div(w).clamp(0, 1);
    total = max(total, covered.mul(step(.45, h(6))));
  }
  return total;
}

// Marble paving laid on the diagonal, white with grey veins and black with
// white veins, each slab its own cut of the stone; polished where nobody
// walks, dulled, scuffed and scratched where they do. Inlaid in the nave: the
// labyrinth of Amiens under the pendulum, and the brass meridian it swings
// over.
// `reflection` is a planar mirror of the nave (a ReflectorNode, main.js),
// added as the floor's specular radiance: the lighting model weighs it by
// the marble's Fresnel and roughness, and blurred by the roughness
// (blurredReflection). Without it the floor reflects nothing (the copy the
// probe sees).
export function createFloor(centre, reflection = null) {
  const material = new MeshStandardNodeMaterial({ color: new Color().setRGB(.38, .37, .35), roughness: .15 });
  material.name = 'Marble paving';
  const p = positionWorld.xz, c = vec2(centre[0], centre[2]);
  // Slabs laid on the diagonal.
  const diagonal = vec2(p.x.add(p.y), p.y.sub(p.x)).mul(Math.SQRT1_2);
  const tile = .72, q = diagonal.div(tile), slab = q.floor(), f = q.fract().mul(tile);
  const toX = min(f.x, float(tile).sub(f.x)), toY = min(f.y, float(tile).sub(f.y)), edge = min(toX, toY);
  const id = mx_cell_noise_float(vec3(slab, 4)).toVar();
  const dark = slab.x.add(slab.y).mul(.5).fract().mul(2).toVar(); // chequer parity, negative-safe
  const joint = max(band(toX, .0015, diagonal.x), band(toY, .0015, diagonal.y));

  // Veins: the ridged channel, sheared and warped per slab.
  const rot = id.mul(3.1416);
  const vp = vec2(p.x.mul(cos(rot)).sub(p.y.mul(sin(rot))), p.x.mul(sin(rot)).add(p.y.mul(cos(rot))));
  const warp = noise(vec3(vp.mul(.5), id.mul(9)), .25).r;
  const veinField = noise(vec3(vp.x.mul(.35).add(warp.mul(1.6)), vp.y.mul(1.2), id.mul(13)), .3).toVar();
  const fineField = noise(vec3(p.mul(2.2), id.mul(5)), 1).toVar();
  const vein = smoothstep(.84, .95, veinField.a).toVar(), hairline = smoothstep(.9, .97, fineField.a);
  const carrara = mix(vec3(.62, .61, .58), vec3(.36, .37, .35), weathering).mul(veinField.r.mul(.08).add(.96)).mul(vein.mul(-.45).add(1)).mul(hairline.mul(-.2).add(1));
  const nero = mix(vec3(.028, .028, .031), vec3(.06, .065, .065), weathering).mul(veinField.r.mul(.4).add(.8)).add(vec3(.5, .49, .46).mul(max(vein, hairline.mul(.6))).mul(weathering.mul(-.5).add(1)));
  // The central aisle is a runner of black marble.
  const aisle = below(1.28, 1.3, abs(p.x)).toVar();
  const marble = mix(mix(carrara, nero, dark), nero, aisle);
  // Polish: a roughness about .15 where nobody walks, each slab a little
  // different; down the aisle and at the west end, where everyone walks,
  // honed duller in patches (up to about .23) between others as polished as
  // the rest.
  const traffic = below(derived.z0 + 2, derived.z0 + 8, p.y).mul(.4).toVar();
  const walked = max(aisle, traffic.mul(2.5));
  const patches = smoothstep(.35, .65, noise(vec3(p.mul(.6), 7), .5).r);
  const scuffs = smoothstep(.5, .75, noise(vec3(p.mul(vec2(3, .8)), 2), .5).g).mul(traffic);
  const polish = float(.11).add(id.mul(.04)).add(fineField.g.mul(.04)).add(walked.mul(patches).mul(.08)).add(scuffs.mul(.1)).add(below(.004, .02, edge).mul(.05));

  const d = p.sub(c);
  // The labyrinth, as laid in the nave in 1288 (re-laid 1894): an octagon
  // 12.1 m across its flats, eleven circuits of black marble divided by
  // white lines round a central plaque. Where a circuit turns into the next
  // the line between them opens, on each of the four axes for every other
  // line in turn, a short radial wall either side of the turn; the way in
  // is from the west.
  const ax = abs(d.x), ay = abs(d.y);
  const r8 = max(max(ax, ay), ax.add(ay).mul(Math.SQRT1_2)).toVar();
  const centre8 = 1.45, outer = LABYRINTH.radius, lane = (outer - .22 - centre8) / 11;
  const inLabyrinth = below(outer, outer + .01, r8).toVar();
  const k = (r8.sub(centre8)).div(lane).toVar(), nearest = k.round().clamp(0, 11);
  const toLine = k.sub(nearest).abs().mul(lane);
  // The axis a point is nearest, 0..3 (+x, +z, −x, −z), and its distance from it.
  const axis = select(ax.greaterThan(ay), select(d.x.greaterThan(0), float(0), float(2)), select(d.y.greaterThan(0), float(1), float(3))).toVar();
  const lateral = min(ax, ay);
  const turn = below(.3, .32, lateral).toVar();
  const opens = nearest.add(axis).mod(2).equal(1).and(nearest.greaterThan(0)).and(nearest.lessThan(11)).or(nearest.equal(11).and(axis.equal(3)));
  const ring = band(toLine, .028, k.mul(lane)).mul(select(opens, turn.oneMinus(), float(1)));
  const ringOf = k.floor();
  const radial = band(abs(lateral.sub(.31)), .024, lateral).mul(select(ringOf.add(axis).mod(2).equal(0).and(ringOf.greaterThanEqual(0)).and(ringOf.lessThan(11)), float(1), float(0)));
  const plaque = below(centre8 - .02, centre8, r8), cross8 = below(.06, .07, min(ax, ay)).mul(below(1.1, 1.12, r8));
  const whiteLine = max(ring, radial.mul(smoothstep(centre8, centre8 + .02, r8))).mul(inLabyrinth).toVar();
  // The brass meridian down the nave's axis, the line the bob swings over,
  // graduated every metre (longer every 5 m) and set in a black strip; it
  // stops at the labyrinth's border.
  const run = below(derived.length / 2 - 1, derived.length / 2 - .98, abs(d.y)).mul(inLabyrinth.oneMinus()).toVar();
  const strip = below(.15, .155, ax).mul(run);
  const metre = d.y.sub(d.y.round()).abs(), five = d.y.div(5).sub(d.y.div(5).round()).abs().mul(5);
  const ticks = max(band(metre, .007, d.y).mul(below(.06, .062, ax)), band(five, .009, d.y).mul(below(.12, .122, ax))).mul(strip);
  const brass = max(band(ax, .011, d.x).mul(run), ticks).min(1).toVar();
  const blackInlay = vec3(.025, .025, .028).add(vec3(.4).mul(hairline));
  const whiteInlay = mix(vec3(.7, .69, .65), vec3(.42, .42, .4), weathering).mul(veinField.r.mul(.1).add(.95));
  const labyrinth = select(plaque.greaterThan(.5), mix(whiteInlay, blackInlay, cross8), mix(blackInlay, whiteInlay, whiteLine));
  const inlay = max(strip, inLabyrinth).toVar();
  // Neglect: grime in drifts, darker and hazing the polish a little; and
  // scratches, paler than the marble and dull, twice as marked where
  // people walk.
  const dirt = smoothstep(.42, .72, noise(vec3(p.mul(.22), 5), .5).r).mul(weathering).toVar();
  // (Fading out as the pixel grows past 3 mm, and not drawn past 4 mm, where
  // they cover a few hundredths of it at most.)
  const footprint = max(positionWorld.dFdx().length(), positionWorld.dFdy().length()).toVar();
  const scratch = Fn(() => {
    const amount = float(0).toVar();
    If(footprint.lessThan(.004), () => { amount.assign(scratches(p, footprint).mul(below(.003, .004, footprint))); });
    return amount;
  })().mul(traffic.add(.4)).mul(weathering.mul(.6).add(.4)).toVar();
  const paved = mix(marble, marble.mul(.55), joint);
  const base = mix(paved, select(inLabyrinth.greaterThan(.5), labyrinth, blackInlay), inlay).mul(dirt.mul(-.45).add(1)).add(scratch.mul(.12));
  material.colorNode = mix(base, vec3(.9, .66, .33).mul(fineField.g.mul(.15).add(.88)).mul(dirt.mul(-.5).add(1)), brass);
  material.metalnessNode = brass;
  const worn = mix(mix(polish, float(.5), joint), float(.2).add(fineField.g.mul(.1)), brass);
  material.roughnessNode = worn.add(dirt.mul(.08)).add(scratch.mul(.5)).min(1);
  material.normalNode = bump(joint.mul(inlay.oneMinus()).mul(-.001).add(whiteLine.mul(-.0004)).add(brass.mul(.0003)).add(scuffs.mul(fineField.g).mul(.00008)));
  material.setupEnvironment = () => reflection ? new PlanarReflectionNode(reflection) : null;
  return material;
}

export const floorReflection = uniform(1);
class PlanarReflectionNode extends LightingNode {
  static get type() { return 'PlanarReflectionNode'; }
  constructor(reflection) { super(); this.reflection = reflection; }
  setup(builder) {
    builder.context.radiance.addAssign(blurredReflection(this.reflection, roughness).mul(floorReflection));
  }
}

// The mirror blurred by a roughness, with a hash blur (after three's
// hashBlur): reads spread round the pixel on a spiral, turned at random
// from pixel to pixel, their distances crowding towards the middle as the
// lobe of a rough reflection does, each from the mip level whose texels are
// about as far apart as the reads, so that they blend instead of speckling.
// Its size follows GGX's lobe: tilting the microfacets by up to about
// alpha (the roughness squared) either way turns the reflected ray by twice
// that in the plane of incidence, at any angle, but out of it by only
// 2 alpha cos θ, θ the angle from the normal: seen at a glancing angle, the
// blur narrows sideways (lights on a wet road become streaks), along the
// normal as the screen sees it (up and down, for a level camera). On screen
// the turn is scaled by the camera's projection and by how far the
// reflected point lies beyond the floor, against the eye's distance to it,
// taken as .6. (Read from the mip levels alone, a box blur, each texel the
// mean of a square of the mirror, a rougher floor went flat: the bright
// windows spread into blocks and greyed out.)
const REFLECTION_SAMPLES = 16, GOLDEN_ANGLE = Math.PI * (3 - Math.sqrt(5));
const blurredReflection = (reflection, rough) => Fn(() => {
  const size = vec2(textureSize(reflection, 0));
  // Out to twice the lobe's half width at half maximum (1.3 alpha), as a
  // share of the screen's height (its half height spans 1 / P[1][1]).
  const radius = rough.mul(rough).mul(2 * 1.3 * .6 * .5).mul(cameraProjectionMatrix.element(1).y);
  const cosine = normalViewGeometry.dot(positionViewDirection).clamp(.05, 1);
  const normalOnScreen = normalViewGeometry.xy, axis = normalOnScreen.div(normalOnScreen.length().max(1e-4)).toVar();
  // Mip level from the ellipse's radii (in texels), mostly the shorter.
  const level = radius.mul(size.y).mul(cosine.pow(.75)).mul(.4).max(1).log2();
  const aspect = vec2(size.y.div(size.x), 1).mul(radius);
  const spin = interleavedGradientNoise(screenCoordinate.xy).mul(Math.PI * 2);
  const centre = reflection.uvNode, mirror = reflection.level(level);
  const sum = vec3(0).toVar();
  for (let i = 0; i < REFLECTION_SAMPLES; i++) {
    const angle = spin.add(i * GOLDEN_ANGLE), distance = (i + .5) / REFLECTION_SAMPLES;
    const offset = axis.mul(cos(angle)).add(vec2(axis.y.negate(), axis.x).mul(sin(angle).mul(cosine)));
    sum.addAssign(mirror.sample(centre.add(offset.mul(aspect).mul(distance))).rgb);
  }
  return sum.div(REFLECTION_SAMPLES);
})();

export const glassGlow = uniform(1);
// 0: the full medieval palette; 1: pale grisaille, faintly aqua.
export const grisailleGlass = uniform(.7);

// Stained glass lit by the sky behind it, laid out like a 13th-century
// medallion window. Each lancet knows its shape (a per-vertex tag from
// cathedral.js: half-width, springing, rise, sill), so the layout follows
// its outline:
//   border    a ruby band, a fillet of white pearls and a blue band;
//   medallions stacked up the centre, ruby or blue ground in turn, with
//             figure pieces (white, flesh, amber, green, murrey) and grisaille
//             painting, ringed by a white and amber rim;
//   ground    between them the blue diagonal mosaic of Chartres, squares in
//             red fillets.
// Every piece is pot-metal glass with its own density, streaks and seed
// bubbles, held in lead cames, with iron saddle bars across. The rose
// repeats in sixteen sectors.
export function createGlass(glow = glassGlow, sky = null) {
  // Seen from both sides: the panes are drawn facing out of the building.
  const material = new MeshStandardNodeMaterial({ color: new Color().setRGB(.015, .015, .02), roughness: .05, metalness: 0, side: DoubleSide });
  material.name = 'Stained glass';
  const { clear, opaque, texture } = stainedGlass(uv().toVar(), attribute('tag', 'vec4'));
  // Lit by the sky behind it, along the view ray (sky.js), at `glow`.
  const behind = sky ? cubeTexture(sky, positionWorldDirection).rgb : vec3(1);
  material.emissiveNode = clear.mul(behind).mul(glow);
  material.colorNode = mix(vec3(.012, .012, .016), vec3(.035, .034, .036), opaque);
  material.metalnessNode = opaque.mul(.6);
  material.roughnessNode = mix(texture.r.mul(.08).add(.03), float(.45), opaque);
  material.normalNode = bump(texture.g.mul(.0006).add(opaque.mul(.002)));
  return material;
}

// Nearest feature distance of a jittered grid, the distance to the nearest
// cell's edge (the bisector with the second nearest feature: a true
// distance, so its lead can be filtered like a line), and the nearest cell.
const voronoi = Fn(([pt]) => {
  const cell = pt.floor(), fr = pt.fract();
  const d1 = float(9).toVar(), d2 = float(9).toVar(), r1 = vec2(0).toVar(), r2 = vec2(0).toVar(), id = vec2(0).toVar();
  Loop(3, 3, ({ i, j }) => {
    const o = vec2(float(i).sub(1), float(j).sub(1)), k = cell.add(o);
    const jitter = vec2(mx_cell_noise_float(vec3(k, 1)), mx_cell_noise_float(vec3(k, 2))).mul(.8).add(.1);
    const rel = o.add(jitter).sub(fr), dd = rel.dot(rel);
    If(dd.lessThan(d1), () => { d2.assign(d1); r2.assign(r1); d1.assign(dd); r1.assign(rel); id.assign(k); }).ElseIf(dd.lessThan(d2), () => { d2.assign(dd); r2.assign(rel); });
  });
  return vec4(d1.sqrt(), d2.sub(d1).div(r2.sub(r1).length().mul(2).max(1e-6)), id);
});

// The layout at `local` (metres in the window's plane, x across from its
// axis, y up) of a window of shape `tag`: what each point lets through
// (`clear`), the lead and iron (`opaque`), the glass's texture, and how far
// inside the window's outline the point is (`edge`, negative outside). The
// glass draws it at its own surface; the sun (sky.js, createSunTint) at the
// point its ray crosses the window, so the light on the floor is as sharp as
// the glass. The noise is read at level 0 (the volume has no mipmaps), which
// it may be inside a branch.
export function stainedGlass(local, tag) {
  const hw = tag.x, spring = tag.y, rise = tag.z, sill = tag.w;
  const isRose = sill.lessThan(0);
  const x = local.x, y = local.y, ax = abs(x);
  const flat = (position, scale) => noise(position, scale).level(0);
  const ruby = vec3(.42, .025, .03), blue = vec3(.03, .085, .36), white = vec3(.42, .42, .36), amber = vec3(.5, .3, .06), green = vec3(.05, .2, .08), murrey = vec3(.17, .04, .2), flesh = vec3(.45, .3, .22);
  const LEAD = .006;
  // Every lead is filtered over the pixel (`cover`), no sharper than its
  // soft edge up close, so a lead thinner than a pixel fades to its share of
  // it rather than breaking into dots that beat with the pixel grid (moiré);
  // repeating detail goes to its average once a pixel holds several. `px`:
  // the pixel's size on the glass, in metres.
  const px = max(local.dFdx().length(), local.dFdy().length()).toVar();
  const leadAt = (distance, at) => cover(abs(distance.sub(at)), LEAD, fwidth(distance).max(LEAD * .8));

  // Distance inside the lancet's outline (two-centred arch above the springing).
  const rho = hw.mul(hw).add(rise.mul(rise)).div(hw.mul(2)).max(1e-3), cc = hw.sub(rho);
  const dArch = rho.sub(vec2(ax.sub(cc), y.sub(spring)).length());
  const dEdge = min(select(y.greaterThan(spring), dArch, hw.sub(ax)), y.sub(sill)).toVar();
  const band = min(float(.16), hw.mul(.18));
  const along = select(y.greaterThan(spring), atan(y.sub(spring), ax.sub(cc)).mul(rho), y);
  const pearl = vec2(along.div(.055).fract().sub(.5).mul(.055), dEdge.sub(band.mul(.55))).length();
  // The pearls (5.5 cm apart) and their leads at their share of the fillet
  // once a pixel is half that.
  const spread = smoothstep(.012, .028, px), fillet = band.mul(.2);
  const pearlWhite = mix(cover(pearl, .016, px.max(1e-4)), float(Math.PI * .016 * .016 / .055).div(fillet).min(1), spread);
  const pearlLead = mix(cover(abs(pearl.sub(.016)), LEAD, px.max(LEAD * .8)), float(Math.PI * 2 * .016 * 2 * LEAD / .055).div(fillet).min(1), spread);
  const borderColour = mix(mix(ruby, mix(vec3(.05, .04, .04), white, pearlWhite), step(band.mul(.45), dEdge)), blue, step(band.mul(.65), dEdge));
  const borderLead = leadAt(dEdge, band.mul(.45)).add(leadAt(dEdge, band.mul(.65))).add(leadAt(dEdge, band)).add(pearlLead.mul(step(band.mul(.45), dEdge)).mul(step(dEdge, band.mul(.65)))).min(1);

  // Medallions up the centre line.
  const R = min(float(.72), hw.sub(band).sub(.1)).max(.2);
  const first = sill.add(band).add(R).add(.2), period = R.mul(2).add(.32);
  const k = y.sub(first).div(period).round().max(0);
  const mc = first.add(k.mul(period));
  const dm = vec2(x, y.sub(mc)).length().toVar();
  const inMedallion = dm.lessThan(R).and(mc.lessThan(spring.add(rise.mul(.3))));
  const pieces = voronoi(vec2(x, y.sub(mc)).div(.1).add(k.mul(17))).toVar();
  const h = mx_cell_noise_float(vec3(pieces.zw, 3)).toVar();
  const figure = smoothstep(.45, .55, flat(vec3(x.mul(1.4), y.sub(mc).mul(1.4), k.mul(3.7)), .5).r);
  const figureColour = select(h.lessThan(.3), white, select(h.lessThan(.5), flesh, select(h.lessThan(.66), amber, select(h.lessThan(.8), green, select(h.lessThan(.9), murrey, blue)))));
  const medallionGround = select(k.mod(2).lessThan(.5), ruby, blue);
  const inner = R.sub(.08);
  const medallionColour = select(dm.lessThan(inner), mix(medallionGround, figureColour, figure), select(dm.lessThan(R.sub(.04)), white, amber));
  // The pieces' leads, 3.5 mm either side of their edges (the pieces 10 cm
  // across), at their share (twice the lead's width per piece) once a pixel
  // spans a good part of a piece.
  const pieceScale = px.mul(10);
  const pieceLead = mix(cover(pieces.y, .035, pieceScale.max(.025)), float(.14), smoothstep(.15, .4, pieceScale)).mul(step(dm, inner));
  const medallionLead = leadAt(dm, inner).add(leadAt(dm, R.sub(.04))).add(leadAt(dm, R)).add(pieceLead).min(1);

  // Mosaic ground: a diagonal lattice of blue squares in red fillets, leaded
  // along both edges of each, the leads going round the crossings. Each way
  // the lattice is a row of lines (`stripes`, in lattice units of 13 cm): the
  // fillet's middle clear of lead, and that with the leads; together a point
  // is fillet if it is in either middle, square if outside both rows, and
  // lead otherwise. The colour is the fillet's share of the glass between.
  const la = x.add(y).div(.13), lb = x.sub(y).div(.13);
  const FILLET = .012 / .13, CAME = LEAD / .13;
  const wa = fwidth(la).max(CAME * .8), wb = fwidth(lb).max(CAME * .8);
  const ia = stripes(la, FILLET - CAME, wa), ib = stripes(lb, FILLET - CAME, wb);
  const middle = ia.add(ib).sub(ia.mul(ib)).toVar();
  const squares = stripes(la, FILLET + CAME, wa).oneMinus().mul(stripes(lb, FILLET + CAME, wb).oneMinus()).toVar();
  const square = mix(mx_cell_noise_float(vec3(la.floor(), lb.floor(), 9)), float(.5), smoothstep(.25, .5, max(wa, wb)));
  const groundColour = mix(blue.mul(square.mul(.5).add(.75)), ruby, middle.div(middle.add(squares).max(1e-4)));
  const groundLead = middle.add(squares).oneMinus().max(0);

  // The rose: sixteen folded sectors of pieces in ring zones.
  const rose = vec2(x, y.sub(spring)).div(hw.div(4.4)), rr = rose.length(), sector = atan(rose.y, rose.x).mul(16 / (Math.PI * 2));
  const folded = vec2(sector.sub(sector.floor()).sub(.5).abs().mul(rr.mul(.39)), rr);
  const roseCells = voronoi(folded.mul(vec2(5.5, 4.5))).toVar();
  const rh = mx_cell_noise_float(vec3(roseCells.zw, 3));
  const roseZone = rr.div(1.1).floor().mul(.37).fract().add(rh.mul(.35)).fract();
  const roseColour = select(roseZone.lessThan(.4), blue, select(roseZone.lessThan(.62), ruby, select(roseZone.lessThan(.74), amber, select(roseZone.lessThan(.84), green, white))));
  // Its leads as the medallions' (the cells about hw / 22 across).
  const roseScale = px.mul(22).div(hw);
  const roseLead = mix(cover(roseCells.y, .03, roseScale.max(.02)), float(.12), smoothstep(.15, .4, roseScale));

  // The parts are weighed together rather than chosen with select(), which
  // three builds as an if/else: a derivative taken inside a branch (the
  // leads' pixel widths) is undefined where a 2×2 pixel quad straddles the
  // parting, and let light through in dashes round every medallion.
  const weight = condition => select(condition, float(1), float(0));
  const roseWeight = weight(isRose), borderWeight = weight(dEdge.lessThan(band)), medallionWeight = weight(inMedallion);
  const parts = (rose, border, medallion, ground) => mix(mix(mix(ground, medallion, medallionWeight), border, borderWeight), rose, roseWeight);
  const rich = parts(roseColour, borderColour, medallionColour, groundColour);
  const colour = mix(rich, vec3(rich.dot(vec3(.2126, .7152, .0722))).mul(vec3(.78, .96, 1)).mul(2.2).add(.12).min(.8), grisailleGlass);
  const lead = parts(roseLead, borderLead, medallionLead, groundLead);
  const barY = y.div(.72).fract().sub(.5).abs().mul(.72);
  const bars = cover(barY, .016, fwidth(y).max(.008)).mul(roseWeight.oneMinus());
  const opaque = max(lead, bars).toVar();

  // The glass itself: density per piece, streaks, seeds, grisaille paint;
  // the finest of it (seeds of 2 mm, streaks and brushwork down to 5)
  // evened out to its average as a pixel outgrows it.
  const pieceId = select(inMedallion, pieces.zw, vec2(la.floor(), lb.floor()));
  const h2 = mx_cell_noise_float(vec3(pieceId, 7));
  const texture = flat(vec3(local.mul(vec2(.9, 3.2)), h2.mul(7)), .5).toVar();
  const streaks = texture.g.sub(.5).mul(below(.004, .02, px)).mul(.5).add(1);
  const seeds = below(.05, .1, flat(vec3(local.mul(3.5), h2), 1).b).mul(.5).mul(below(.001, .004, px));
  const paint = mix(smoothstep(.7, .85, flat(vec3(local.mul(2.2), h2.mul(3)), 1).a), float(.3), smoothstep(.003, .012, px));
  const grisaille = paint.mul(figure).mul(select(inMedallion, float(.9), float(0)));
  const density = h2.mul(.6).add(.65);
  const transmitted = colour.mul(streaks).mul(density).mul(grisaille.oneMinus()).add(colour.mul(seeds));
  const clear = transmitted.mul(opaque.oneMinus()).toVar();
  const edge = select(isRose, hw.sub(vec2(x, y.sub(spring)).length()), dEdge);
  return { clear, opaque, texture, edge };
}

// Dark stained oak, quarter-sawn, under a varnish coat: straight grain,
// silver ray flecks across it, open pores; the varnish is a clearcoat, worn
// thin and the stain rubbed lighter on seats, rails and the tops of the
// bench ends. Grain runs along x for the pew planks and along y for the
// bench ends and the doors.
export function createOak(along) {
  const material = new MeshPhysicalNodeMaterial({ color: new Color().setRGB(.06, .035, .018), roughness: .6, clearcoat: .8, clearcoatRoughness: .12 });
  material.name = along === 'x' ? 'Oak planks' : 'Oak panels';
  const p = positionWorld, a = along === 'x' ? p.x : p.y, b = along === 'x' ? p.yz : p.xz;
  const across = b.x.mul(.7).add(b.y.mul(.3));
  // The noise volume repeats every unit; scaled straight onto the wood its
  // figure came round every 33 cm across the grain and its pores every
  // centimetre, in rows. Read through the stone's turned frame instead, the
  // repeats fall on a slant and never line up (the scaling stays the
  // wood's: long along the grain, short across it).
  const grain = position => noise(turned.mul(position), .5);
  const figure = grain(vec3(a.mul(.15), b.mul(6))).toVar();
  const rings = across.mul(140).add(figure.r.mul(9)).fract();
  const late = smoothstep(.55, .9, rings).mul(resolved(across.mul(140), 1)).toVar();
  const rays = smoothstep(.62, .78, grain(vec3(a.mul(.9), b.mul(vec2(40, 25)))).a).mul(.8).toVar();
  const pores = grain(vec3(a.mul(1.5), b.mul(vec2(260, 180)))).b;
  const pore = below(.08, .16, pores);
  const worn = smoothstep(.36, .45, p.y).mul(below(.46, .5, p.y)).add(smoothstep(.93, .97, p.y).mul(below(1.0, 1.06, p.y))).min(1).mul(figure.g.mul(.6).add(.4)).toVar();
  const dark = vec3(.03, .02, .013), light = vec3(.07, .047, .03);
  const wood = mix(mix(light, dark, late.mul(.7).add(figure.r.mul(.4)).clamp()), vec3(.11, .085, .06), rays).mul(pore.mul(-.4).add(1));
  material.colorNode = mix(wood, wood.mul(1.7), worn.mul(.6));
  material.roughnessNode = float(.55).sub(worn.mul(.2)).add(pore.mul(.2));
  material.clearcoatNode = float(.85).sub(worn.mul(.5));
  material.clearcoatRoughnessNode = float(.1).add(figure.g.mul(.08)).add(worn.mul(.15));
  material.normalNode = bump(pore.mul(-.00025).add(late.mul(.00012)).add(rays.mul(.0001)));
  return material;
}

// Old brass: warm, polished on the high spots and tarnished brown-green
// where it is not handled.
export function createBrass() {
  const material = new MeshStandardNodeMaterial({ color: new Color().setRGB(.82, .6, .3), metalness: 1, roughness: .28 });
  material.name = 'Brass';
  const n = noise(positionWorld, 1.2), fine = noise(positionWorld, 6);
  const tarnish = smoothstep(.45, .75, n.r).mul(.6);
  material.colorNode = mix(vec3(.88, .64, .32), vec3(.32, .26, .14), tarnish).mul(fine.g.mul(.12).add(.94));
  material.roughnessNode = float(.18).add(tarnish.mul(.3)).add(fine.g.mul(.08));
  return material;
}

// Lines thinner than a pixel from a few metres off (the pendulums' 8 mm
// wires, the chandeliers' cords), which broke into dashes: each is drawn at
// least LINE_PIXELS across and faded by as much, so each pixel gets about
// the share of it the real line would cover (Persson's phone-wire
// antialiasing): in the view, the floor's mirror and whatever else draws it,
// each at its own resolution. `axis` is the point on the line's centre
// level with the vertex, in the mesh's space, and the line runs up its y.
// A pixel that holds the whole line sees all its sides at once, so it is
// shaded so too, or a glint, a hairline down one side, blinks on and off
// along it: with the side that turns the sun (`toSun`, if given) to the eye
// if it is in view, else the side facing the camera, at a polish dulled to
// `dull`. Its shadow keeps the true line.
const LINE_PIXELS = 1.5;
export function thinLine(material, { radius, axis = vec3(0, positionLocal.y, 0), toSun = null, dull = .55 }) {
  const depth = modelViewMatrix.mul(vec4(axis, 1)).z.negate();
  const pixel = depth.mul(2).div(cameraProjectionMatrix.element(1).y.mul(screenSize.y));
  const widen = max(1, pixel.mul(LINE_PIXELS / 2).div(radius));
  material.positionNode = axis.add(positionLocal.sub(axis).mul(widen));
  material.castShadowPositionNode = positionLocal;
  const shrunk = varying(widen).sub(1).clamp(0, 1);
  const up = modelViewMatrix.mul(vec4(0, 1, 0, 0)).xyz.normalize();
  const across = v => v.sub(up.mul(up.dot(v)));
  const facing = across(positionViewDirection).normalize();
  let side = facing;
  if (toSun) {
    const glint = across(cameraViewMatrix.mul(vec4(toSun, 0)).xyz.add(positionViewDirection)).add(facing.mul(1e-3)).normalize();
    side = mix(facing, glint, smoothstep(0, .3, glint.dot(positionViewDirection)));
  }
  material.normalNode = mix(normalViewGeometry, side, shrunk).normalize();
  material.roughnessNode = mix(float(material.roughness), float(dull), shrunk);
  material.opacityNode = varying(widen.reciprocal());
  material.transparent = true;
  return material;
}

export function createSteel() {
  // Dull, weathered steel: bright, it drew the wires as white lines
  // through the whole height of the church.
  const material = new MeshStandardNodeMaterial({ color: new Color().setRGB(.2, .2, .21), metalness: 1, roughness: .45 });
  material.name = 'Steel wire';
  return material;
}

// Polished chrome: a mirror of the reflection probe (main.js), box-projected
// as the other materials' reflections are (below), with chrome's
// reflectance (F0 about 0.55, faintly blue) rising to white at grazing
// angles by Schlick's Fresnel. The box's floor is the floor, so the slabs
// under the ball line up in it; the piers and the furnishings, off the
// box's faces, are a little out of place in a curved mirror.
export function createChrome() {
  const material = new MeshBasicNodeMaterial();
  material.name = 'Chrome';
  const F0 = vec3(.55, .556, .565);
  const cosine = normalView.dot(positionViewDirection).clamp();
  const fresnel = F0.add(vec3(1).sub(F0).mul(cosine.oneMinus().pow(5)));
  // Built when the material is: the probe's texture is set after it is made.
  material.colorNode = Fn(() => pmremTexture(probe.texture, boxProjected(reflectVector), float(0)).rgb.mul(fresnel))();
  // Only the mirror: a basic material would also mix in scene.environment.
  material.setupEnvironment = () => null;
  return material;
}

// Reflections for the baked materials. Their diffuse light comes from the
// bake, so they must not also take the environment's diffuse light, which
// three's EnvironmentNode adds with its specular: this lighting node adds
// only the specular radiance (and a clearcoat's) from a reflection probe —
// a cube map of the nave (main.js), prefiltered by roughness — box-projected
// onto the inside of the building so reflections line up with its walls
// instead of hanging at infinity.
export const probe = { centre: uniform(new Vector3()), min: uniform(new Vector3()), max: uniform(new Vector3()), intensity: uniform(0), texture: null };
const boxProjected = Fn(([direction]) => {
  const p = positionWorld;
  const far = probe.max.sub(p).div(direction).max(probe.min.sub(p).div(direction));
  const t = min(min(far.x, far.y), far.z).max(0);
  return p.add(direction.mul(t)).sub(probe.centre);
});
class ProbeReflectionNode extends LightingNode {
  static get type() { return 'ProbeReflectionNode'; }
  setup(builder) {
    const radiance = (rough, normal) => {
      const direction = mix(positionViewDirection.negate().reflect(normal), normal, rough.pow(4)).normalize().transformDirection(cameraWorldMatrix);
      return pmremTexture(probe.texture, boxProjected(direction), rough).rgb.mul(probe.intensity);
    };
    builder.context.radiance.addAssign(radiance(roughness, normalView));
    const clearcoat = builder.context.lightingModel.clearcoatRadiance;
    if (clearcoat) clearcoat.addAssign(radiance(clearcoatRoughness, clearcoatNormalView));
  }
}
export function withProbe(material) {
  material.setupEnvironment = () => new ProbeReflectionNode();
  return material;
}
