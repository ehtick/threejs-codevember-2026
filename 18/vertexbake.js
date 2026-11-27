import { BufferGeometry, Color, DoubleSide, Float32BufferAttribute, Matrix3, StorageBufferAttribute, Uint32BufferAttribute, Vector3 } from 'three/webgpu';
import { Fn, If, Loop, abs, asin, atan, attribute, cos, cross, cubeTexture, dot, float, fract, hash, instanceIndex, int, length, max, min, mix, normalize, select, sin, sqrt, storage, uint, uniform, vec2, vec3, vec4, vertexStage } from 'three/tsl';
import { wgslTagFn } from 'three-mesh-bvh/webgpu';
import { RayTracedRadiosity } from 'three/addons/lighting/RayTracedRadiosity.js';

// The bounce light baked into the vertices (main.js): no unwrap, no
// atlas, no seams or gutters. After "Least Squares Vertex Baking" (Kavan,
// Bargteil and Sloan, 2011): the light is gathered at points spread over
// the triangles by area, and each vertex takes the value that,
// interpolated across its triangles, fits those points best.
//
//   records    the vertices, welded where they share a position and a normal
//              (so coplanar pieces of stone meet without a seam), after long
//              edges are split (subdivide()): a 60 m floor triangle has only
//              three corners to hold its light.
//   points     a fixed number per sample, spread along the triangles'
//              cumulative weight with a new offset each sample: half by area,
//              half by vertex (each record spreads an equal share over its
//              triangles), so the legs of a chair, whose vertices stand for a
//              few square centimetres each, are not starved by the floor.
//              Each point stands for its triangle's area over its expected
//              number of points. Each one gathers RAYS rays (fewer when the
//              final pass asks fewer a point, settings.bakeRays) through three's
//              RayTracedRadiosity (its BVH and sky table, without its
//              own cache), with a shadow ray to the sky and the sun.
//   projection each record sums its triangles' points times its barycentric
//              weight and the area a point stands for, b = ∫ φᵢ E dA, and the
//              same weights alone, w = ∫ φᵢ dA: b / w is the average of the
//              light round it. Points inside other geometry (most of their
//              rays hit back faces: the foot of a panel sunk in a pier) do
//              not count, or they would darken the visible part of a face
//              that the vertices interpolate across both.
//   solve      the fit, regularised as in the paper by the smoothness of the
//              light: (W + λK) x = b, W the weights on the diagonal (the
//              lumped mass matrix of the least-squares fit, of the points that
//              count) and K the cotangent stiffness matrix. K couples
//              vertices strongly only where they are closer than about √λ
//              (`smooth`), so it averages the noise of the narrow facets of
//              the shafts, a few centimetres apart, leaves the floor's
//              metre-apart vertices
//              to the data, and fills the vertices no point reached from
//              their neighbours. Damped Jacobi steps from the average, which
//              damp the fine noise first.
//   bounces    the cache of the bounces is the records themselves: a ray that
//              hits a surface interpolates the last pass's records at the hit
//              (those that have any light yet), times the surface's colour.
//              Passes of the direct light (sun and sky), then each bounce,
//              then a refinement, as RayTracedRadiosity solves its own
//              cache, with a quarter of the points. A pass reaches only about
//              half the records; the rest keep the last pass's light.
//   progress   after every sample the vertices show the light so far (the
//              passes of the cache without their sun), so the light can be
//              watched coming in, bounce by bounce, and settling.
// The final pass leaves the sun out (it is lit live, with its shadow map)
// and keeps the sky through the openings and every bounce.
//   bindings   a compute stage may bind only 8 storage buffers (WebGPU's
//              default), and the BVH takes 4: so the colour of the surfaces
//              rides in the BVH too, in `uv1.y` beside the record in `uv1.x`
//              (RGB in 8 bits each, negative for double-sided materials), the
//              sun is a pair of uniforms (the only light in the scene; the
//              candle flames are left out, their bounce light is nothing
//              beside the sun's), and the cache and the points share a buffer.
const RAYS = 4, CHUNK = 65536, FRAME_MS = 45, BOUNCES = 3, CACHE_SAMPLES = 8, CACHE_SHARE = .25, OMEGA = .8;
// The bake sees the daylight at a sixteenth of its strength (main.js,
// stage()), which keeps the sky and sun well inside the half-float range of
// RayTracedRadiosity's sky; the vertices' light is scaled back for the
// materials.
export const BAKE_SCALE = 1 / 16;
// RayTracedRadiosity's sky table.
const SKY_COLUMNS = 128, SKY_ROWS = 64, SKY_CELLS = SKY_COLUMNS * SKY_ROWS;
const R2 = [3242174889, 2447445414], R3 = [3518319154, 2882110346, 2360945575];

// Dense ids for items with equal integer keys (`keyOf(i, key)` fills `size`
// integers), by open addressing. Returns each item's id and each id's first
// item.
function weld(count, size, keyOf) {
  const capacity = 2 ** Math.ceil(Math.log2(count * 2 + 2)), mask = capacity - 1;
  const table = new Int32Array(capacity).fill(-1), keys = new Int32Array(count * size), ids = new Uint32Array(count), firsts = new Uint32Array(count), key = new Int32Array(size);
  let next = 0;
  for (let i = 0; i < count; i++) {
    keyOf(i, key);
    let h = 0x811c9dc5;
    for (let k = 0; k < size; k++) { h = Math.imul(h ^ key[k], 0x9e3779b1); h ^= h >>> 15; }
    for (let slot = h & mask; ; slot = (slot + 1) & mask) {
      const e = table[slot];
      if (e < 0) { table[slot] = next; keys.set(key, next * size); firsts[next] = i; ids[i] = next++; break; }
      let same = true;
      for (let k = 0; k < size && same; k++) same = keys[e * size + k] === key[k];
      if (same) { ids[i] = e; break; }
    }
  }
  return { ids, firsts: firsts.subarray(0, next), count: next };
}

// Splits the edges longer than `maxEdge` (world units, through `matrix`) of
// the triangles that face the inside (`inside` per vertex), in halves, round
// after round. An edge is split by both triangles that share it, keyed by
// its positions, so pieces whose vertices are not shared stay joined (no
// T-junctions); a triangle with one, two or three split edges becomes two,
// three or four. Every attribute is interpolated.
function subdivide(geometry, matrix, maxEdge, inside) {
  const names = Object.keys(geometry.attributes);
  const data = names.map(name => ({ name, size: geometry.attributes[name].itemSize, array: Array.from(geometry.attributes[name].array) }));
  const position = data[names.indexOf('position')].array, flags = Array.from(inside);
  let index = Array.from(geometry.index.array), split = false;
  const v = new Vector3(), limit = maxEdge * maxEdge;
  for (let round = 0; round < 32; round++) {
    const n = position.length / 3, world = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) v.fromArray(position, i * 3).applyMatrix4(matrix).toArray(world, i * 3);
    const at = weld(n, 3, (i, key) => { for (let k = 0; k < 3; k++) key[k] = Math.round(world[i * 3 + k] * 1e4); }).ids;
    const edge = (a, b) => at[a] < at[b] ? at[a] * 4194304 + at[b] : at[b] * 4194304 + at[a];
    const far = (a, b) => (world[a * 3] - world[b * 3]) ** 2 + (world[a * 3 + 1] - world[b * 3 + 1]) ** 2 + (world[a * 3 + 2] - world[b * 3 + 2]) ** 2;
    const marked = new Set();
    for (let t = 0; t < index.length; t += 3) {
      if (!flags[index[t]]) continue;
      for (let e = 0; e < 3; e++) { const a = index[t + e], b = index[t + (e + 1) % 3]; if (far(a, b) > limit) marked.add(edge(a, b)); }
    }
    if (marked.size === 0) break;
    split = true;
    const middles = new Map(), out = [];
    let count = n;
    const middle = (a, b) => {
      const key = a < b ? a * 4194304 + b : b * 4194304 + a;
      let m = middles.get(key);
      if (m === undefined) {
        m = count++;
        for (const { size, array } of data) for (let k = 0; k < size; k++) array.push((array[a * size + k] + array[b * size + k]) / 2);
        flags.push(flags[a] & flags[b]);
        middles.set(key, m);
      }
      return m;
    };
    const near = (a, b) => (position[a * 3] - position[b * 3]) ** 2 + (position[a * 3 + 1] - position[b * 3 + 1]) ** 2 + (position[a * 3 + 2] - position[b * 3 + 2]) ** 2;
    for (let t = 0; t < index.length; t += 3) {
      const c = [index[t], index[t + 1], index[t + 2]];
      const s = [0, 1, 2].map(e => marked.has(edge(c[e], c[(e + 1) % 3])));
      const splits = s[0] + s[1] + s[2];
      if (splits === 0) out.push(...c);
      else if (splits === 1) {
        const e = s.indexOf(true), a = c[e], b = c[(e + 1) % 3], o = c[(e + 2) % 3], m = middle(a, b);
        out.push(a, m, o, m, b, o);
      } else if (splits === 2) {
        // The edges a-b and b-c split, c-a whole: the corner triangle at b,
        // and the quad left over along its shorter diagonal.
        const u = s.indexOf(false), a = c[(u + 1) % 3], b = c[(u + 2) % 3], o = c[u], ab = middle(a, b), bc = middle(b, o);
        out.push(ab, b, bc);
        if (near(a, bc) < near(ab, o)) out.push(a, ab, bc, a, bc, o); else out.push(a, ab, o, ab, bc, o);
      } else {
        const m01 = middle(c[0], c[1]), m12 = middle(c[1], c[2]), m20 = middle(c[2], c[0]);
        out.push(c[0], m01, m20, m01, c[1], m12, m20, m12, c[2], m01, m12, m20);
      }
    }
    index = out;
  }
  if (!split) return { geometry, inside };
  const result = new BufferGeometry();
  for (const { name, size, array } of data) {
    if (name === 'normal') for (let i = 0; i < array.length; i += 3) { const l = Math.hypot(array[i], array[i + 1], array[i + 2]) || 1; array[i] /= l; array[i + 1] /= l; array[i + 2] /= l; }
    result.setAttribute(name, new Float32BufferAttribute(array, size));
  }
  result.setIndex(new Uint32BufferAttribute(index, 1));
  result.computeBoundingBox(); result.computeBoundingSphere();
  return { geometry: result, inside: Uint8Array.from(flags) };
}

const vec4Storage = (array, type = 'vec4') => storage(new StorageBufferAttribute(array, 4), type, array.length / 4);
const scalarStorage = (array, type) => storage(new StorageBufferAttribute(array, 1), type, array.length);
const zeros = n => storage(new StorageBufferAttribute(new Float32Array(n * 4), 4), 'vec4', n);

// Readies the meshes (their geometry replaced by the subdivided one, their
// `uv1` holding each vertex's record) and returns the bake. `maxEdge` in
// metres; `points` per record per sample; `iterations` of the least-squares
// solve (0: the weighted average); `smooth`, √λ in metres.
export function createVertexBake(renderer, { scene, meshes, stage, settings, maxEdge = 2, points: pointShare = 1, iterations = 16, smooth = .15, onDone = () => {} }) {
  const prepared = performance.now();
  // Subdivision, inside only: the outer faces of the walls and roofs (marked
  // exterior, geometry.js) are never seen lit.
  const parts = meshes.map(mesh => {
    mesh.updateWorldMatrix(true, false);
    const source = mesh.geometry, exterior = source.userData.exterior;
    const inside = Uint8Array.from({ length: source.attributes.position.count }, (_, i) => exterior?.[i] ? 0 : 1);
    const { geometry, inside: flags } = subdivide(source, mesh.matrixWorld, maxEdge, inside);
    if (geometry !== source) { geometry.name = source.name; mesh.geometry = geometry; }
    return { mesh, geometry, inside: flags };
  });
  // The records: every vertex in world space, welded by position (1 mm) and
  // normal.
  const total = parts.reduce((sum, part) => sum + part.geometry.attributes.position.count, 0);
  const world = new Float32Array(total * 3), normals = new Float32Array(total * 3), inside = new Uint8Array(total);
  const v = new Vector3(), normalMatrix = new Matrix3();
  let base = 0;
  for (const part of parts) {
    const { position, normal } = part.geometry.attributes;
    normalMatrix.getNormalMatrix(part.mesh.matrixWorld);
    for (let i = 0; i < position.count; i++) {
      v.fromBufferAttribute(position, i).applyMatrix4(part.mesh.matrixWorld).toArray(world, (base + i) * 3);
      v.fromBufferAttribute(normal, i).applyMatrix3(normalMatrix).normalize().toArray(normals, (base + i) * 3);
    }
    inside.set(part.inside, base);
    part.base = base;
    base += position.count;
  }
  const { ids, firsts, count: R } = weld(total, 6, (i, key) => {
    for (let k = 0; k < 3; k++) { key[k] = Math.round(world[i * 3 + k] * 1e3); key[k + 3] = Math.round(normals[i * 3 + k] * 16); }
  });
  for (const part of parts) {
    const n = part.geometry.attributes.position.count, uv1 = new Float32Array(n * 2);
    for (let i = 0; i < n; i++) uv1[i * 2] = ids[part.base + i];
    part.geometry.setAttribute('uv1', new Float32BufferAttribute(uv1, 2));
  }
  // The triangles that gather (inside, not degenerate, three records), with
  // their cumulative sampling weight in 32-bit fixed point: point j of a
  // sample lies at j · spacing + offset along it.
  const corners = [], areas = [], cotangents = [];
  const a = new Vector3(), b = new Vector3(), c = new Vector3(), e1 = new Vector3(), e2 = new Vector3();
  // The cotangent at a corner, clamped at zero (obtuse corners would couple
  // their neighbours negatively).
  const cotangent = (o, p, q) => { e1.subVectors(p, o); e2.subVectors(q, o); const d = e1.dot(e2), l = e1.cross(e2).length(); return l > 0 ? Math.max(0, d / l) : 0; };
  const p0 = new Vector3(), p1 = new Vector3(), p2 = new Vector3();
  for (const part of parts) {
    const index = part.geometry.index.array;
    for (let t = 0; t < index.length; t += 3) {
      const i0 = part.base + index[t], i1 = part.base + index[t + 1], i2 = part.base + index[t + 2];
      if (!inside[i0]) continue;
      const r0 = ids[i0], r1 = ids[i1], r2 = ids[i2];
      if (r0 === r1 || r1 === r2 || r2 === r0) continue;
      a.fromArray(world, i0 * 3); b.fromArray(world, i1 * 3).sub(a); c.fromArray(world, i2 * 3).sub(a);
      const area = b.cross(c).length() / 2;
      if (area < 1e-8) continue;
      corners.push(r0, r1, r2); areas.push(area);
      p0.fromArray(world, i0 * 3); p1.fromArray(world, i1 * 3); p2.fromArray(world, i2 * 3);
      cotangents.push(cotangent(p0, p1, p2), cotangent(p1, p2, p0), cotangent(p2, p0, p1));
    }
  }
  const T = areas.length, totalArea = areas.reduce((s, x) => s + x, 0);
  const triangles = new Uint32Array(T * 4), mass = new Float32Array(R), fanStart = new Uint32Array(R + 1);
  for (let t = 0; t < T; t++) for (let k = 0; k < 3; k++) { triangles[t * 4 + k] = corners[t * 3 + k]; mass[corners[t * 3 + k]] += areas[t] / 3; fanStart[corners[t * 3 + k] + 1]++; }
  // The sampling weight of each triangle, and the area a point in it stands
  // for (times the total weight over the points of a sample).
  const meanMass = totalArea / R, weights = new Float32Array(T), pointArea = new Float32Array(T);
  let totalWeight = 0;
  for (let t = 0; t < T; t++) {
    let w = areas[t] / meanMass;
    for (let k = 0; k < 3; k++) w += areas[t] / (3 * mass[corners[t * 3 + k]]);
    weights[t] = w; pointArea[t] = areas[t] / w; totalWeight += w;
  }
  let sum = 0;
  for (let t = 0; t < T; t++) {
    sum += weights[t];
    triangles[t * 4 + 3] = t === T - 1 ? 0xffffffff : Math.min(0xffffffff, Math.round(sum / totalWeight * 0xffffffff));
  }
  // Each record's triangles (compressed rows).
  for (let r = 0; r < R; r++) fanStart[r + 1] += fanStart[r];
  const fans = new Uint32Array(T * 3), fill = fanStart.slice(0, R);
  for (let t = 0; t < T; t++) for (let k = 0; k < 3; k++) fans[fill[corners[t * 3 + k]]++] = t;
  // Two items a record: its position and mass, its normal.
  const records = new Float32Array(R * 8);
  for (let r = 0; r < R; r++) {
    for (let k = 0; k < 3; k++) { records[r * 8 + k] = world[firsts[r] * 3 + k]; records[r * 8 + 4 + k] = normals[firsts[r] * 3 + k]; }
    records[r * 8 + 3] = mass[r];
  }
  const buffers = {
    records: vec4Storage(records).toReadOnly(), triangles: vec4Storage(triangles, 'uvec4').toReadOnly(),
    cotangents: vec4Storage(Float32Array.from({ length: T * 4 }, (_, i) => i % 4 === 3 ? 0 : cotangents[(i >> 2) * 3 + i % 4])).toReadOnly(), fanStart: scalarStorage(fanStart, 'uint').toReadOnly(), fans: scalarStorage(fans, 'uint').toReadOnly(),
    pointAreas: scalarStorage(pointArea, 'float').toReadOnly()
  };
  const lightAttribute = new StorageBufferAttribute(new Float32Array(R * 4), 4), light = storage(lightAttribute, 'vec4', R);
  const stats = { records: R, triangles: T, area: totalArea, prepare: (performance.now() - prepared) / 1000, meshTriangles: parts.reduce((s, p) => s + p.geometry.index.count / 3, 0) };

  // Uniforms of the dispatches.
  const u = {
    first: uniform(0, 'uint'), count: uniform(0, 'uint'), spacing: uniform(1, 'uint'), offset: uniform(0, 'uint'), sample: uniform(0, 'uint'), rays: uniform(RAYS, 'uint'),
    useCache: uniform(0), useSun: uniform(0), areaPerPoint: uniform(0), samples: uniform(1), toSun: uniform(new Vector3()), sun: uniform(new Color()), lambda: uniform(smooth * smooth)
  };
  const { records: recordData, triangles: triangleData } = buffers;
  const positionOf = r => recordData.element(r.mul(uint(2)));
  const normalOf = r => recordData.element(r.mul(uint(2)).add(uint(1))).xyz;
  // The first point at or after a position along the cumulative area, and
  // where a triangle starts along it.
  const firstPoint = C => {
    const d = C.sub(u.offset);
    return select(C.lessThanEqual(u.offset), uint(0), d.div(u.spacing).add(select(d.mod(u.spacing).notEqual(uint(0)), uint(1), uint(0))));
  };
  const startOf = t => select(t.equal(uint(0)), uint(0), triangleData.element(max(t, uint(1)).sub(uint(1))).w);
  // Point k of triangle t this sample: an R2 sequence over the triangle,
  // rotated per triangle and sample, folded into it.
  const barycentric = (t, k) => {
    const seed = t.mul(uint(2654435761)).add(u.sample.mul(uint(40503))).toVar();
    const p = fract(vec2(hash(seed), hash(seed.add(uint(1)))).add(vec2(float(k.mul(uint(R2[0]))), float(k.mul(uint(R2[1])))).mul(2 ** -32))).toVar();
    const q = select(p.x.add(p.y).greaterThan(1), vec2(1).sub(p), p);
    return vec3(float(1).sub(q.x).sub(q.y), q.x, q.y);
  };

  let radiosity = null, kernels = null, work = null, state = 'idle', jobs = [], done = 0, perFrame = 1, last = 0, average = FRAME_MS, started = 0;

  function createKernels() {
    const { _trace: trace, _visibility: visibility, _environment: environment, _sky: sky } = radiosity;
    const { sampleTrianglePoint } = radiosity._bvh.fns;
    const { cotangents: cotangentData, fanStart, fans, pointAreas } = buffers;
    const { shared, accum, sunSums, xa, xb } = work;
    // The `uv1` of the corners of a hit triangle: their records, and the
    // surface's colour.
    const surface = wgslTagFn/* wgsl */`
      fn vertexBakeSurface( hit: vec3f ) -> vec4f {
        let first = ( u32( abs( hit.z ) ) - 1u ) * 3u;
        let v = vec3u( first, first + 1u, first + 2u );
        let a = ${sampleTrianglePoint}( vec3f( 1.0, 0.0, 0.0 ), v ).uv1;
        return vec4f( a.x, ${sampleTrianglePoint}( vec3f( 0.0, 1.0, 0.0 ), v ).uv1.x, ${sampleTrianglePoint}( vec3f( 0.0, 0.0, 1.0 ), v ).uv1.x, a.y );
      }
    `;
    // The sky as RayTracedRadiosity sees it (radiance times π; the cube's
    // top level, which is what its PMREM lookup at level 0 reads, but a
    // compute shader has no camera for the PMREM node), the density of its
    // table's sampling, and the power heuristic.
    const skyRadiance = direction => cubeTexture(environment, radiosity._environmentRotation.mul(direction).xyz, float(0)).rgb.mul(radiosity._environmentIntensity.mul(Math.PI));
    const skyDensity = direction => {
      const local = radiosity._environmentRotation.mul(direction).xyz.toVar();
      const column = int(atan(local.z, local.x).div(2 * Math.PI).add(.5).mul(SKY_COLUMNS)).clamp(0, SKY_COLUMNS - 1);
      const row = int(asin(local.y.clamp(-1, 1)).div(Math.PI).add(.5).mul(SKY_ROWS)).clamp(0, SKY_ROWS - 1);
      return sky.element(row.mul(SKY_COLUMNS).add(column)).x.mul(sky.element(row.add(SKY_CELLS)).z);
    };
    const searchSky = (offset, count, target) => {
      const low = int(0).toVar(), high = int(count - 1).toVar();
      Loop(Math.log2(count), () => {
        const middle = low.add(high).shiftRight(1).toVar();
        If(sky.element(middle.add(offset)).y.greaterThan(target), () => { high.assign(middle); }).Else(() => { low.assign(middle.add(1)); });
      });
      return low;
    };
    const misWeight = (density, other) => density.mul(density).div(density.mul(density).add(other.mul(other)).max(1e-20));

    const gather = Fn(() => {
      const j = instanceIndex.add(u.first).toVar();
      If(j.lessThan(u.count), () => {
        // The triangle of the point: the first whose cumulative area passes it.
        const q = j.mul(u.spacing).add(u.offset).toVar();
        const low = uint(0).toVar(), high = uint(T - 1).toVar();
        Loop(Math.ceil(Math.log2(T)) + 1, () => {
          If(low.lessThan(high), () => {
            const middle = low.add(high).shiftRight(1).toVar();
            If(triangleData.element(middle).w.greaterThan(q), () => { high.assign(middle); }).Else(() => { low.assign(middle.add(uint(1))); });
          });
        });
        const t = low;
        const w = barycentric(t, j.sub(firstPoint(startOf(t)))).toVar();
        const r = triangleData.element(t).toVar();
        const p0 = positionOf(r.x).xyz.toVar(), p1 = positionOf(r.y).xyz.toVar(), p2 = positionOf(r.z).xyz.toVar();
        const position = p0.mul(w.x).add(p1.mul(w.y)).add(p2.mul(w.z)).toVar();
        const shading = normalOf(r.x).mul(w.x).add(normalOf(r.y).mul(w.y)).add(normalOf(r.z).mul(w.z)).toVar();
        const normal = select(length(shading).greaterThan(1e-8), normalize(shading), vec3(0, 1, 0)).toVar();
        const faceNormal = normalize(cross(p1.sub(p0), p2.sub(p0))).toVar();
        faceNormal.assign(select(dot(faceNormal, normal).lessThan(0), faceNormal.negate(), faceNormal));
        const origin = position.add(faceNormal.mul(radiosity._biasNode)).toVar();
        // Duff et al.'s orthonormal basis, as RayTracedRadiosity's.
        const signZ = select(normal.z.greaterThanEqual(0), float(1), float(-1));
        const ba = float(-1).div(signZ.add(normal.z)), bb = normal.x.mul(normal.y).mul(ba);
        const tangent = vec3(normal.x.mul(normal.x).mul(ba).mul(signZ).add(1), bb.mul(signZ), normal.x.mul(signZ).negate()).toVar();
        const bitangent = vec3(bb, normal.y.mul(normal.y).mul(ba).add(signZ), normal.y.negate()).toVar();
        const seed = j.add(u.sample.mul(uint(2246822519))).mul(uint(8)).toVar();
        const offset = vec2(hash(seed), hash(seed.add(uint(1)))).toVar();
        const skyOffset = vec3(hash(seed.add(uint(5))), hash(seed.add(uint(6))), hash(seed.add(uint(7)))).toVar();
        const gathered = vec3(0).toVar(), traced = float(0).toVar(), inside = float(0).toVar();
        Loop({ start: uint(0), end: u.rays, type: 'uint', condition: '<', name: 'ray' }, ({ ray }) => {
          const n = u.sample.mul(uint(RAYS)).add(ray).toVar();
          const e = fract(offset.add(vec2(float(n.mul(uint(R2[0]))), float(n.mul(uint(R2[1])))).mul(2 ** -32))).toVar();
          const radius = sqrt(e.x), phi = e.y.mul(2 * Math.PI);
          const direction = tangent.mul(radius.mul(cos(phi))).add(bitangent.mul(radius.mul(sin(phi)))).add(normal.mul(sqrt(e.x.oneMinus().max(0)))).toVar();
          If(dot(direction, faceNormal).greaterThan(0), () => {
            const hit = trace(origin, direction).toVar();
            traced.addAssign(1);
            inside.addAssign(select(hit.z.lessThan(0), float(1), float(0)));
            const hitSurface = If(hit.z.notEqual(0), () => {
              // The last pass's light at the hit, interpolated between the
              // records at its corners that have any (a pass of the cache
              // reaches only about half of them), times the surface's colour
              // (black for what is not baked: the iron, the glass of the
              // lamps).
              If(u.useCache.greaterThan(0), () => {
                const corner = surface(hit).toVar();
                const packed = uint(abs(corner.w)).toVar();
                const colour = vec3(float(packed.shiftRight(uint(16)).bitAnd(uint(255))), float(packed.shiftRight(uint(8)).bitAnd(uint(255))), float(packed.bitAnd(uint(255)))).div(255);
                const facing = select(hit.z.greaterThan(0).or(corner.w.lessThan(0)), float(1), float(0));
                const at = vec3(float(1).sub(hit.x).sub(hit.y), hit.x, hit.y);
                const c0 = shared.element(uint(corner.x)).toVar(), c1 = shared.element(uint(corner.y)).toVar(), c2 = shared.element(uint(corner.z)).toVar();
                const cached = c0.mul(at.x).add(c1.mul(at.y)).add(c2.mul(at.z)).toVar();
                gathered.addAssign(colour.mul(cached.xyz.div(max(cached.w, 1e-6))).mul(facing));
              });
            });
            if (environment !== null) hitSurface.Else(() => {
              gathered.addAssign(skyRadiance(direction).mul(misWeight(dot(normal, direction).div(Math.PI), skyDensity(direction))));
            });
          });
          // A shadow ray to the sky, to a cell picked by its power.
          if (sky !== null) {
            const s = fract(skyOffset.add(vec3(float(n.mul(uint(R3[0]))), float(n.mul(uint(R3[1]))), float(n.mul(uint(R3[2])))).mul(2 ** -32))).toVar();
            const target = s.x.mul(sky.element(SKY_CELLS + SKY_ROWS - 1).y).toVar();
            const rowIndex = searchSky(SKY_CELLS, SKY_ROWS, target).toVar();
            const rowItem = sky.element(rowIndex.add(SKY_CELLS)).toVar();
            target.subAssign(rowItem.y.sub(rowItem.x));
            const columnIndex = searchSky(rowIndex.mul(SKY_COLUMNS), SKY_COLUMNS, target).toVar();
            const density = sky.element(rowIndex.mul(SKY_COLUMNS).add(columnIndex)).x.mul(rowItem.z).toVar();
            const row = float(rowIndex), phi = float(columnIndex).add(s.y).div(SKY_COLUMNS).sub(.5).mul(2 * Math.PI).toVar();
            const z = mix(sin(row.div(SKY_ROWS).sub(.5).mul(Math.PI)), sin(row.add(1).div(SKY_ROWS).sub(.5).mul(Math.PI)), s.z).toVar();
            const rz = sqrt(z.mul(z).oneMinus().max(0));
            const towards = normalize(radiosity._environmentInverseRotation.mul(vec3(rz.mul(cos(phi)), z, rz.mul(sin(phi)))).xyz).toVar();
            const cosReceiver = dot(normal, towards).toVar();
            If(cosReceiver.greaterThan(0).and(density.greaterThan(0)).and(dot(towards, faceNormal).greaterThan(0)), () => {
              gathered.addAssign(skyRadiance(towards).mul(cosReceiver.mul(misWeight(density, cosReceiver.div(Math.PI))).mul(visibility(origin, towards, float(0))).div(density.mul(Math.PI))));
            });
          }
        });
        // The sun, with a shadow ray (only in the passes of the cache): how
        // much of it falls here, apart, so that what is shown while they run
        // can leave it out (it is lit live).
        const sunShare = float(0).toVar(), cosSun = dot(normal, u.toSun).toVar();
        If(u.useSun.greaterThan(0).and(cosSun.greaterThan(0)).and(dot(u.toSun, faceNormal).greaterThan(0)).and(dot(u.sun, vec3(1)).greaterThan(0)), () => {
          sunShare.assign(cosSun.mul(visibility(origin, u.toSun, float(0))));
        });
        // Zero if the point does not count (it is inside geometry), else one
        // plus its share of the sun.
        shared.element(j.add(uint(R))).assign(vec4(gathered.div(float(u.rays)), select(inside.mul(2).greaterThan(traced), float(0), sunShare.add(1))));
      });
    })().computeKernel([64]);

    // b += Σ φᵢ a E and w += Σ φᵢ a, a the area a point stands for, over this
    // sample's points (that count) of the record's triangles; and apart, the
    // same sum of their shares of the sun.
    const project = Fn(() => {
      const i = instanceIndex.toVar();
      If(i.lessThan(uint(R)), () => {
        const total = vec4(0).toVar(), sunTotal = float(0).toVar();
        Loop({ start: fanStart.element(i), end: fanStart.element(i.add(uint(1))), type: 'uint', condition: '<', name: 'f' }, ({ f }) => {
          const t = fans.element(f).toVar(), r = triangleData.element(t).toVar();
          const first = firstPoint(startOf(t)).toVar(), end = min(firstPoint(r.w), u.count).toVar();
          const area = pointAreas.element(t).toVar();
          Loop({ start: first, end, type: 'uint', condition: '<', name: 'p' }, ({ p }) => {
            const w = barycentric(t, p.sub(first)), point = shared.element(p.add(uint(R))).toVar();
            const share = max(point.w.sub(1), 0).toVar();
            const weight = select(r.x.equal(i), w.x, select(r.y.equal(i), w.y, w.z)).mul(area).mul(select(point.w.greaterThan(0), float(1), float(0))).toVar();
            total.addAssign(vec4(point.xyz.add(u.sun.mul(share)).mul(weight), weight));
            sunTotal.addAssign(share.mul(weight));
          });
        });
        accum.element(i).addAssign(total.mul(u.areaPerPoint));
        sunSums.element(i).addAssign(sunTotal.mul(u.areaPerPoint));
      });
    })().computeKernel([64]);

    const clear = Fn(() => {
      If(instanceIndex.lessThan(uint(R)), () => { accum.element(instanceIndex).assign(vec4(0)); sunSums.element(instanceIndex).assign(0); });
    })().computeKernel([64]);

    // The average, b / w (less the sun, for what is shown); a record that no
    // point reached keeps what it had (the last pass's, a bounce short).
    const lumped = (target, withoutSun = false) => Fn(() => {
      const i = instanceIndex;
      If(i.lessThan(uint(R)), () => {
        const sums = accum.element(i).toVar();
        const sum = withoutSun ? max(sums.xyz.sub(u.sun.mul(sunSums.element(i))), vec3(0)) : sums.xyz;
        If(sums.w.greaterThan(0), () => { target.element(i).assign(vec4(sum.div(sums.w), 1)); });
      });
    })().computeKernel([64]);

    // A damped Jacobi step towards (W + λK) x = b (both per sample), kept
    // non-negative. Per triangle, K couples the record to each other corner
    // by half the cotangent of the corner opposite their edge.
    const jacobi = (source, target) => Fn(() => {
      const i = instanceIndex.toVar();
      If(i.lessThan(uint(R)), () => {
        const x = source.element(i).xyz.toVar(), product = vec3(0).toVar(), stiffness = float(0).toVar();
        Loop({ start: fanStart.element(i), end: fanStart.element(i.add(uint(1))), type: 'uint', condition: '<', name: 'f' }, ({ f }) => {
          const t = fans.element(f).toVar(), r = triangleData.element(t).toVar(), cot = cotangentData.element(t).toVar();
          const x0 = source.element(r.x).xyz.toVar(), x1 = source.element(r.y).xyz.toVar(), x2 = source.element(r.z).xyz.toVar();
          // The other corners, and the cotangents opposite their edges.
          const isFirst = r.x.equal(i), isSecond = r.y.equal(i);
          const nextValue = select(isFirst, x1, select(isSecond, x2, x0)), lastValue = select(isFirst, x2, select(isSecond, x0, x1));
          const nextWeight = select(isFirst, cot.z, select(isSecond, cot.x, cot.y)).mul(.5), lastWeight = select(isFirst, cot.y, select(isSecond, cot.z, cot.x)).mul(.5);
          product.addAssign(x.sub(nextValue).mul(nextWeight).add(x.sub(lastValue).mul(lastWeight)).mul(u.lambda));
          stiffness.addAssign(nextWeight.add(lastWeight));
        });
        const sums = accum.element(i).div(u.samples).toVar(), diagonal = sums.w.add(u.lambda.mul(stiffness)).toVar();
        product.addAssign(x.mul(sums.w));
        target.element(i).assign(select(diagonal.greaterThan(0), vec4(max(x.add(sums.xyz.sub(product).mul(OMEGA).div(diagonal)), 0), 1), vec4(x, 1)));
      });
    })().computeKernel([64]);

    return {
      gather, project, clear, toCache: lumped(shared), toLight: lumped(light, true), toStart: lumped(xa),
      steps: [jacobi(xa, xb), jacobi(xb, xa)], lastSteps: [jacobi(xa, light), jacobi(xb, light)]
    };
  }

  // The sun as the stage leaves it, for the uniforms.
  const sunOf = target => {
    let sun = null;
    target.traverseVisible(object => { if (object.isDirectionalLight && !sun) sun = object; });
    if (!sun) { u.sun.value.setRGB(0, 0, 0); return; }
    sun.updateWorldMatrix(true, false); sun.target.updateWorldMatrix(true, false);
    u.toSun.value.setFromMatrixPosition(sun.matrixWorld).sub(v.setFromMatrixPosition(sun.target.matrixWorld)).normalize();
    u.sun.value.copy(sun.color).multiplyScalar(sun.intensity);
  };

  // The BVH stays from one bake to the next (building it takes a second):
  // only the sky's table is drawn again, unless a surface's colour, which
  // rides in the BVH, has changed.
  let colours = '';
  function start() {
    dispose();
    const restore = stage();
    // The colour of each surface into `uv1.y`, for the BVH.
    const colour = new Color(), packing = [];
    for (const part of parts) {
      const { material } = part.mesh, uv1 = part.geometry.attributes.uv1;
      colour.copy(material.color).multiplyScalar(1 - (material.metalness ?? 0));
      const packed = (Math.round(Math.min(1, colour.r) * 255) << 16 | Math.round(Math.min(1, colour.g) * 255) << 8 | Math.round(Math.min(1, colour.b) * 255)) * (material.side === DoubleSide ? -1 : 1);
      for (let i = 0; i < uv1.count; i++) uv1.array[i * 2 + 1] = packed;
      packing.push(packed);
    }
    scene.updateMatrixWorld(true);
    if (radiosity === null || packing.join() !== colours) {
      radiosity?.dispose();
      radiosity = new RayTracedRadiosity({ bounces: 0, rays: RAYS });
      radiosity.update(renderer, scene);
      colours = packing.join();
    } else {
      // As RayTracedRadiosity's update() takes the sky (_collect(),
      // _createSky()), without the rest.
      const background = scene.background;
      radiosity._sky?.value.dispose();
      radiosity._sky = null;
      radiosity._environment = background?.isCubeTexture ? background : null;
      radiosity._environmentIntensity.value = scene.backgroundIntensity;
      radiosity._environmentInverseRotation.value.makeRotationFromEuler(scene.backgroundRotation);
      radiosity._environmentRotation.value.copy(radiosity._environmentInverseRotation.value).transpose();
      radiosity._createSky(renderer);
    }
    sunOf(scene);
    restore();
    const P = Math.max(1, Math.round(R * pointShare)), cacheP = Math.max(1, Math.round(P * CACHE_SHARE));
    work = { shared: zeros(R + P), accum: zeros(R), sunSums: scalarStorage(new Float32Array(R), 'float'), xa: zeros(R), xb: zeros(R) };
    kernels = createKernels();
    // The final pass: settings.bakeRays a point, RAYS a sample (or all of
    // them in one, below RAYS).
    const finalRays = Math.max(1, Math.min(RAYS, settings.bakeRays)), finalSamples = Math.max(1, Math.round(settings.bakeRays / finalRays));
    const passes = [
      { samples: 1, points: cacheP, cache: 0, sun: true, phase: () => 'direct light' },
      ...Array.from({ length: BOUNCES }, (_, k) => ({ samples: 1, points: cacheP, cache: 1, sun: true, phase: () => `bounce ${k + 1} of ${BOUNCES}` })),
      { samples: CACHE_SAMPLES, points: cacheP, cache: 1, sun: true, phase: s => `refining the bounces, ${s + 1} of ${CACHE_SAMPLES}` },
      { samples: finalSamples, rays: finalRays, points: P, cache: 1, sun: false, final: true, phase: s => `gathering, ${s + 1} of ${finalSamples}` }
    ];
    // Every sample shows what it has so far in the vertices (the light of
    // the passes of the cache without the sun, as the final pass's): the
    // light comes in, bounce by bounce, then settles.
    jobs = [];
    let sampleIndex = 0;
    for (const pass of passes) {
      // A job that `shows` ends the frame's work, so its light is drawn.
      const job = (phase, run, shows = false) => { Object.assign(run, { phase, shows }); jobs.push(run); };
      job(pass.phase(0), () => renderer.compute(kernels.clear, R));
      for (let s = 0; s < pass.samples; s++) {
        const index = sampleIndex++, spacing = Math.floor(0xffffffff / pass.points), offset = Math.floor((index * .6180339887 % 1) * spacing);
        const set = () => { u.count.value = pass.points; u.spacing.value = spacing; u.offset.value = offset; u.sample.value = index; u.rays.value = pass.rays ?? RAYS; u.useSun.value = pass.sun ? 1 : 0; };
        for (let first = 0; first < pass.points; first += CHUNK) job(pass.phase(s), () => {
          set();
          u.first.value = first; u.useCache.value = pass.cache;
          renderer.compute(kernels.gather, Math.min(CHUNK, pass.points - first));
        });
        job(pass.phase(s), () => {
          set();
          u.areaPerPoint.value = totalWeight / pass.points;
          renderer.compute(kernels.project, R);
          renderer.compute(kernels.toLight, R);
        }, true);
      }
      job(pass.final ? 'smoothing' : pass.phase(pass.samples - 1), () => {
        u.samples.value = pass.samples;
        if (!pass.final) { renderer.compute(kernels.toCache, R); return; }
        if (iterations === 0) return;
        renderer.compute(kernels.toStart, R);
        for (let k = 0; k < iterations - 1; k++) renderer.compute(kernels.steps[k % 2], R);
        renderer.compute(kernels.lastSteps[(iterations - 1) % 2], R);
      }, true);
    }
    state = 'baking'; done = 0; perFrame = 1; last = 0; average = FRAME_MS; started = performance.now();
  }

  function step(now = performance.now()) {
    if (state !== 'baking') return;
    if (last) average += (now - last - average) * .25;
    last = now;
    perFrame = average > FRAME_MS * 1.3 ? Math.max(1, perFrame - 1) : average < FRAME_MS ? Math.min(32, perFrame + 1) : perFrame;
    for (let i = 0; i < perFrame && done < jobs.length; i++) {
      const job = jobs[done++];
      job();
      if (job.shows) break;
    }
    if (done === jobs.length) {
      dispose();
      state = 'done';
      onDone({ seconds: (performance.now() - started) / 1000, stats });
    }
  }

  // The kernels and their buffers (the BVH stays, see start()).
  function dispose() {
    if (kernels) for (const node of [kernels.gather, kernels.project, kernels.clear, kernels.toCache, kernels.toLight, kernels.toStart, ...kernels.steps, ...kernels.lastSteps]) node.dispose();
    if (work) for (const node of Object.values(work)) node.value.dispose();
    kernels = work = null;
  }

  return {
    // The record of each vertex, in its uv1, and its light.
    node: vertexStage(storage(lightAttribute, 'vec4', R).toReadOnly().element(uint(attribute('uv1', 'vec2').x)).xyz).mul(1 / BAKE_SCALE),
    start, step, stats,
    get state() { return state; },
    get progress() { return state === 'baking' ? done / jobs.length : state === 'done' ? 1 : 0; },
    // What the bake is doing, for the status line.
    get phase() { return state === 'baking' ? jobs[Math.min(done, jobs.length - 1)].phase : null; }
  };
}
