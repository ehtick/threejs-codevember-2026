import { BufferGeometry, Float32BufferAttribute, Uint32BufferAttribute, ShapeUtils, Vector2 } from 'three/webgpu';

const SHARP = Math.cos(32 * Math.PI / 180);

// 2D polyline → vertices with unit normals. The normal of a segment is its
// right-hand side (dy, −dx): walking up the outside of a lathe profile, or
// counter-clockwise round an outline, it points away from the solid. Corners
// sharper than 32° are split so they keep a crease.
export function profile(points, closed = false) {
  const n = points.length, out = [];
  const segNormal = i => {
    const [x0, y0] = points[i], [x1, y1] = points[(i + 1) % n];
    const dx = x1 - x0, dy = y1 - y0, l = Math.hypot(dx, dy) || 1;
    return [dy / l, -dx / l];
  };
  for (let i = 0; i < n; i++) {
    const [x, y] = points[i];
    const hasPrev = closed || i > 0, hasNext = closed || i < n - 1;
    const a = hasPrev ? segNormal((i - 1 + n) % n) : null, b = hasNext ? segNormal(i) : null;
    if (a && b && a[0] * b[0] + a[1] * b[1] < SHARP) {
      out.push({ x, y, nx: a[0], ny: a[1], split: true }, { x, y, nx: b[0], ny: b[1] });
    } else {
      const m = a && b ? [a[0] + b[0], a[1] + b[1]] : (a || b), l = Math.hypot(m[0], m[1]) || 1;
      out.push({ x, y, nx: m[0] / l, ny: m[1] / l });
    }
  }
  return out;
}

// Collects triangles with explicit normals. Faces are wound to agree with
// their vertex normals, so callers never track winding.
//
// Faces nobody inside sees are marked exterior (outside(), the `exterior`
// parts of a slab, and any face turned down onto the floor), one flag a
// vertex in `geometry.userData.exterior`: the vertex bake (vertexbake.js)
// neither splits nor gathers on them. A face on the floor would gather
// through it (the floor is one-sided, with nothing under it) the sky below
// the horizon, and show it as a bright line in the floor's mirror.
export class MeshBuilder {
  // `paint` tags the vertices that follow: 0 bare stone, 1 gilding, 2 blue
  // painted vault web with gilt stars (materials.js).
  // `tag` is a free vec4 per vertex, e.g. a window's shape for its glass.
  constructor() {
    this.position = []; this.normal = []; this.uv = []; this.index = []; this.paints = []; this.paint = 0; this.tags = []; this.tag = [0, 0, 0, 0];
    this.outer = []; this.exterior = false;
  }
  painted(paint, fn) { const previous = this.paint; this.paint = paint; fn(); this.paint = previous; }
  // The vertices fn adds are exterior (when `when` is; inside an exterior
  // call they are anyway).
  outside(fn, when = true) { const previous = this.exterior; this.exterior = previous || when; fn(); this.exterior = previous; }
  get count() { return this.position.length / 3; }
  vertex(x, y, z, nx, ny, nz, u = 0, v = 0) {
    const onFloor = ny < -.99 && y <= 1e-3;
    this.position.push(x, y, z); this.normal.push(nx, ny, nz); this.uv.push(u, v); this.paints.push(this.paint); this.tags.push(...this.tag); this.outer.push(this.exterior || onFloor ? 1 : 0);
    return this.count - 1;
  }
  face(a, b, c) {
    const p = this.position, n = this.normal;
    const ax = p[a * 3], ay = p[a * 3 + 1], az = p[a * 3 + 2];
    const ux = p[b * 3] - ax, uy = p[b * 3 + 1] - ay, uz = p[b * 3 + 2] - az;
    const vx = p[c * 3] - ax, vy = p[c * 3 + 1] - ay, vz = p[c * 3 + 2] - az;
    const fx = uy * vz - uz * vy, fy = uz * vx - ux * vz, fz = ux * vy - uy * vx;
    if (fx * fx + fy * fy + fz * fz < 1e-14) return;
    const sx = n[a * 3] + n[b * 3] + n[c * 3], sy = n[a * 3 + 1] + n[b * 3 + 1] + n[c * 3 + 1], sz = n[a * 3 + 2] + n[b * 3 + 2] + n[c * 3 + 2];
    if (fx * sx + fy * sy + fz * sz < 0) this.index.push(a, c, b); else this.index.push(a, b, c);
  }
  quad(a, b, c, d) { this.face(a, b, c); this.face(a, c, d); }
  // Rows of vertices (each row the same length) stitched into quads.
  stitch(rows, closedRows = false) {
    for (let r = 0; r + 1 < rows.length; r++) {
      const A = rows[r], B = rows[r + 1], m = A.length;
      for (let j = 0; j < (closedRows ? m : m - 1); j++) {
        const k = (j + 1) % m;
        this.quad(A[j], A[k], B[k], B[j]);
      }
    }
  }
  // Parametric surface fn(u, v) → [x, y, z] on an nu × nv grid; normals by
  // central differences, flipped to face `towards(p)`. A degenerate edge
  // (a collapsed side) takes its normal from just inside the patch.
  surface(fn, nu, nv, towards, uvScale = 1) {
    const rows = [], e = 1e-3;
    for (let j = 0; j <= nv; j++) {
      const row = [];
      for (let i = 0; i <= nu; i++) {
        const u = i / nu, v = j / nv, p = fn(u, v);
        const uu = Math.min(1 - e, Math.max(e, u)), vv = Math.min(1 - e, Math.max(e, v));
        const pu0 = fn(uu - e, vv), pu1 = fn(uu + e, vv), pv0 = fn(uu, vv - e), pv1 = fn(uu, vv + e);
        const du = [pu1[0] - pu0[0], pu1[1] - pu0[1], pu1[2] - pu0[2]], dv = [pv1[0] - pv0[0], pv1[1] - pv0[1], pv1[2] - pv0[2]];
        let nx = du[1] * dv[2] - du[2] * dv[1], ny = du[2] * dv[0] - du[0] * dv[2], nz = du[0] * dv[1] - du[1] * dv[0];
        const l = Math.hypot(nx, ny, nz) || 1; nx /= l; ny /= l; nz /= l;
        const to = towards(p);
        if (nx * to[0] + ny * to[1] + nz * to[2] < 0) { nx = -nx; ny = -ny; nz = -nz; }
        row.push(this.vertex(p[0], p[1], p[2], nx, ny, nz, u * uvScale, v * uvScale));
      }
      rows.push(row);
    }
    this.stitch(rows);
  }
  // Sweeps a 2D profile (from profile()) along a path of frames
  // {p, N, B}: profile x runs along N, y along B.
  sweep(path, prof) {
    const rows = [];
    let along = 0;
    for (let k = 0; k < path.length; k++) {
      const { p, N, B } = path[k];
      if (k) along += Math.hypot(p[0] - path[k - 1].p[0], p[1] - path[k - 1].p[1], p[2] - path[k - 1].p[2]);
      rows.push(prof.map(q => this.vertex(p[0] + N[0] * q.x + B[0] * q.y, p[1] + N[1] * q.x + B[1] * q.y, p[2] + N[2] * q.x + B[2] * q.y,
        N[0] * q.nx + B[0] * q.ny, N[1] * q.nx + B[1] * q.ny, N[2] * q.nx + B[2] * q.ny, along, q.x)));
    }
    for (let k = 0; k + 1 < rows.length; k++) {
      const A = rows[k], C = rows[k + 1];
      for (let j = 0; j + 1 < prof.length; j++) {
        if (prof[j].split) continue; // j and j + 1 are the same point
        this.quad(A[j], A[j + 1], C[j + 1], C[j]);
      }
    }
  }
  // Lathe about a vertical axis at (cx, cz): profile points are [r, y],
  // listed bottom to top on the outside. A full turn repeats its first row
  // at 2π, the seam of its uv.
  lathe(points, cx, cz, segments = 32, a0 = 0, a1 = Math.PI * 2) {
    const prof = profile(points), rows = [];
    for (let k = 0; k <= segments; k++) {
      const t = a0 + (a1 - a0) * k / segments, c = Math.cos(t), sn = Math.sin(t);
      rows.push(prof.map(q => this.vertex(cx + c * q.x, q.y, cz + sn * q.x, c * q.nx, q.ny, sn * q.nx, k / segments, q.y)));
    }
    for (let k = 0; k < segments; k++) {
      const A = rows[k], B = rows[k + 1];
      for (let j = 0; j + 1 < prof.length; j++) {
        if (prof[j].split) continue;
        this.quad(A[j], A[j + 1], B[j + 1], B[j]);
      }
    }
  }
  // A flat polygon with holes, mapped into 3D by origin O and axes U, V; its
  // normal is W (U × V for counter-clockwise outlines).
  polygon(outer, holes, O, U, V, W, offset = 0) {
    const map = ([x, y]) => [O[0] + U[0] * x + V[0] * y + W[0] * offset, O[1] + U[1] * x + V[1] * y + W[1] * offset, O[2] + U[2] * x + V[2] * y + W[2] * offset];
    const faces = ShapeUtils.triangulateShape(outer.map(p => new Vector2(p[0], p[1])), holes.map(h => h.map(p => new Vector2(p[0], p[1]))));
    const all = [...outer, ...holes.flat()], base = this.count;
    for (const q of all) { const p = map(q); this.vertex(p[0], p[1], p[2], W[0], W[1], W[2], q[0], q[1]); }
    for (const [a, b, c] of faces) this.face(base + a, base + b, base + c);
  }
  // The same polygon triangulated in rows and columns about `cell` across.
  // Ear clipping fans a wall with openings into long slivers, and the light
  // baked at their corners (vertexbake.js) is drawn across them in diagonal
  // streaks. The rows run at every corner's height and every `cell`; the
  // outline and holes must be convex (each row crosses them at most twice).
  // Returns the holes with points added wherever the rows meet them, for
  // their reveals, so the face and the reveals share every vertex and no
  // crack opens between them.
  gridPolygon(outer, holes, O, U, V, W, offset, cell) {
    const map = ([x, y]) => [O[0] + U[0] * x + V[0] * y + W[0] * offset, O[1] + U[1] * x + V[1] * y + W[1] * offset, O[2] + U[2] * x + V[2] * y + W[2] * offset];
    const near = (a, b) => Math.abs(a - b) < 1e-6;
    const unique = values => values.sort((a, b) => a - b).filter((v, i, all) => i === 0 || !near(v, all[i - 1]));
    const steps = (lo, hi) => { const out = []; for (let v = Math.ceil(lo / cell) * cell; v < hi; v += cell) out.push(v); return out; };
    const corners = [...outer, ...holes.flat()];
    const levels = unique([...corners.map(p => p[1]), ...steps(Math.min(...corners.map(p => p[1])), Math.max(...corners.map(p => p[1])))]);
    // Every contour cut where it crosses a level.
    const rings = [outer, ...holes].map(pts => pts.flatMap((a, i) => {
      const b = pts[(i + 1) % pts.length], out = [a];
      const crossing = levels.filter(y => (y - a[1]) * (y - b[1]) < 0 && !near(y, a[1]) && !near(y, b[1]));
      if (b[1] < a[1]) crossing.reverse();
      for (const y of crossing) out.push([a[0] + (y - a[1]) / (b[1] - a[1]) * (b[0] - a[0]), y]);
      return out;
    }));
    // A contour's left and right sides across the row from y0 to y1, as
    // [x at y0, x at y1]: once cut, one edge spans the row on each side.
    const sides = (ring, y0, y1) => {
      const ym = (y0 + y1) / 2, found = [];
      for (let i = 0; i < ring.length; i++) {
        const a = ring[i], b = ring[(i + 1) % ring.length];
        if ((a[1] - ym) * (b[1] - ym) >= 0) continue;
        const x = y => a[0] + (y - a[1]) / (b[1] - a[1]) * (b[0] - a[0]);
        found.push([x(y0), x(y1)]);
      }
      return found.length === 2 ? found.sort((p, q) => p[0] + p[1] - q[0] - q[1]) : null;
    };
    const middle = s => s[0][0] + s[0][1];
    // Each row's solid spans: the outline's left side to the first hole,
    // hole to hole, the last hole to the outline's right side.
    const rows = [];
    for (let i = 0; i + 1 < levels.length; i++) {
      const edge = sides(rings[0], levels[i], levels[i + 1]);
      const cuts = edge ? rings.slice(1).map(r => sides(r, levels[i], levels[i + 1])).filter(Boolean).sort((p, q) => middle(p) - middle(q)) : [];
      const bounds = edge ? [edge[0], ...cuts.flat(), edge[1]] : [], spans = [];
      for (let k = 0; k < bounds.length; k += 2) spans.push([bounds[k], bounds[k + 1]]);
      rows.push(spans);
    }
    // The points along each level: the span ends of the rows either side and
    // the columns, so that the rows above and below share them.
    const xs = levels.map(() => []), lo = Math.min(...outer.map(p => p[0])), hi = Math.max(...outer.map(p => p[0]));
    rows.forEach((spans, i) => { for (const [l, r] of spans) xs[i].push(l[0], r[0]), xs[i + 1].push(l[1], r[1]); });
    const breaks = xs.map(list => unique([...list, ...steps(lo, hi)]));
    const vertices = new Map(), vertex = (i, x) => {
      const key = `${i}:${Math.round(x * 1e5)}`;
      if (!vertices.has(key)) { const p = map([x, levels[i]]); vertices.set(key, this.vertex(p[0], p[1], p[2], W[0], W[1], W[2], x, levels[i])); }
      return vertices.get(key);
    };
    const along = (i, a, b) => breaks[i].filter(x => x > a - 1e-6 && x < b + 1e-6).map(x => [x, vertex(i, x)]);
    rows.forEach((spans, i) => {
      for (const [l, r] of spans) {
        // Stitch the span's bottom points to its top points, each step
        // taking the shorter diagonal.
        const B = along(i, l[0], r[0]), T = along(i + 1, l[1], r[1]);
        if (!B.length || !T.length) continue;
        let p = 0, q = 0;
        while (p + 1 < B.length || q + 1 < T.length) {
          const bottom = q + 1 >= T.length || (p + 1 < B.length && Math.abs(B[p + 1][0] - T[q][0]) < Math.abs(T[q + 1][0] - B[p][0]));
          if (bottom) { this.face(B[p][1], B[p + 1][1], T[q][1]); p++; } else { this.face(B[p][1], T[q + 1][1], T[q][1]); q++; }
        }
      }
    });
    // The holes, with the level's points added along any edge lying on it.
    return rings.slice(1).map(ring => ring.flatMap((a, k) => {
      const b = ring[(k + 1) % ring.length];
      if (!near(a[1], b[1])) return [a];
      const i = levels.findIndex(y => near(y, a[1]));
      const inside = breaks[i].filter(x => x > Math.min(a[0], b[0]) + 1e-6 && x < Math.max(a[0], b[0]) - 1e-6);
      if (b[0] < a[0]) inside.reverse();
      return [a, ...inside.map(x => [x, a[1]])];
    }));
  }
  // A slab of the given thickness whose faces are the polygon with holes,
  // centred on the plane (O, U, V) and extruded along W: both faces and the
  // reveals of the outline and every opening.
  // `exterior` lists the parts only the outside sees: 'front' (the +W
  // face), 'back' and 'outline' (the reveal round the outer edge).
  // `grid`: the back face laid in rows and columns that size
  // (gridPolygon), for a wall the room sees and the bake lights.
  slab(outer, holes, O, U, V, W, thickness, exterior = [], { grid = 0 } = {}) {
    const h = thickness / 2, part = name => exterior.includes(name);
    this.outside(() => this.polygon(outer, holes, O, U, V, W, h), part('front'));
    // The back face: normal −W, at −h along W (polygon() offsets along the
    // normal it is given).
    let rims = holes;
    this.outside(() => {
      if (grid) rims = this.gridPolygon(outer, holes, O, U, V, [-W[0], -W[1], -W[2]], h, grid);
      else this.polygon(outer, holes, O, U, V, [-W[0], -W[1], -W[2]], h);
    }, part('back'));
    const ccw = pts => signed(pts) > 0 ? pts : pts.slice().reverse();
    const cw = pts => signed(pts) < 0 ? pts : pts.slice().reverse();
    [ccw(outer), ...rims.map(cw)].forEach((contour, c) => this.outside(() => this.reveal(profile(contour, true), O, U, V, W, h), part(c ? 'hole' : 'outline')));
  }
  // The band round a closed contour in the plane (O, U, V), from −h to h
  // along W, its first point repeated at the end (the seam of its uv).
  reveal(prof, O, U, V, W, h) {
    const ring = [...prof, prof[0]];
    const band = offset => ring.map(q => {
      const x = O[0] + U[0] * q.x + V[0] * q.y + W[0] * offset, y = O[1] + U[1] * q.x + V[1] * q.y + W[1] * offset, z = O[2] + U[2] * q.x + V[2] * q.y + W[2] * offset;
      return this.vertex(x, y, z, U[0] * q.nx + V[0] * q.ny, U[1] * q.nx + V[1] * q.ny, U[2] * q.nx + V[2] * q.ny, q.x + q.y, offset);
    });
    const A = band(h), B = band(-h);
    for (let j = 0; j + 1 < ring.length; j++) {
      if (ring[j].split) continue;
      this.quad(A[j], A[j + 1], B[j + 1], B[j]);
    }
  }
  // Axis-aligned box from min to max corners: the four faces along its
  // longest axis as one band, then the two end caps.
  box(x0, y0, z0, x1, y1, z1) {
    const lo = [x0, y0, z0], hi = [x1, y1, z1], size = [x1 - x0, y1 - y0, z1 - z0];
    const a = size.indexOf(Math.max(...size)), b = (a + 1) % 3, c = (a + 2) % 3;
    const at = (va, vb, vc) => { const p = []; p[a] = va; p[b] = vb; p[c] = vc; return p; };
    const axis = (i, sign) => { const n = [0, 0, 0]; n[i] = sign; return n; };
    // Round the cross-section (b, c): each side with its outward normal.
    const corners = [[lo[b], lo[c]], [hi[b], lo[c]], [hi[b], hi[c]], [lo[b], hi[c]]];
    const normals = [axis(c, -1), axis(b, 1), axis(c, 1), axis(b, -1)];
    for (let k = 0; k < 4; k++) {
      const [pb, pc] = corners[k], [qb, qc] = corners[(k + 1) % 4], n = normals[k];
      const v = [[pb, pc, lo[a]], [qb, qc, lo[a]], [qb, qc, hi[a]], [pb, pc, hi[a]]].map(([vb, vc, va]) => this.vertex(...at(va, vb, vc), ...n));
      this.quad(v[0], v[1], v[2], v[3]);
    }
    for (const [va, sign] of [[lo[a], -1], [hi[a], 1]]) {
      const v = corners.map(([vb, vc]) => this.vertex(...at(va, vb, vc), ...axis(a, sign)));
      this.quad(v[0], v[1], v[2], v[3]);
    }
  }
  // Vertical prism from a 2D footprint polygon in the xz plane.
  prism(footprint, y0, y1) {
    const pts = signed(footprint) > 0 ? footprint : footprint.slice().reverse();
    const h = (y1 - y0) / 2;
    this.reveal(profile(pts, true), [0, y0 + h, 0], [1, 0, 0], [0, 0, 1], [0, 1, 0], h);
    for (const [y, ny] of [[y0, -1], [y1, 1]]) {
      const base = this.count;
      for (const p of pts) this.vertex(p[0], y, p[1], 0, ny, 0);
      for (const [a, b, c] of ShapeUtils.triangulateShape(pts.map(p => new Vector2(p[0], p[1])), [])) this.face(base + a, base + b, base + c);
    }
  }
  geometry() {
    const g = new BufferGeometry();
    g.setAttribute('position', new Float32BufferAttribute(this.position, 3));
    g.setAttribute('normal', new Float32BufferAttribute(this.normal, 3));
    g.setAttribute('uv', new Float32BufferAttribute(this.uv, 2));
    g.setAttribute('paint', new Float32BufferAttribute(this.paints, 1));
    g.setAttribute('tag', new Float32BufferAttribute(this.tags, 4));
    g.setIndex(new Uint32BufferAttribute(this.index, 1));
    g.computeBoundingBox(); g.computeBoundingSphere();
    g.userData.exterior = Uint8Array.from(this.outer);
    return g;
  }
}

function signed(pts) {
  let s = 0;
  for (let i = 0; i < pts.length; i++) { const [x0, y0] = pts[i], [x1, y1] = pts[(i + 1) % pts.length]; s += x0 * y1 - x1 * y0; }
  return s / 2;
}

// Frames along a planar arch drawn in the plane through O spanned by the
// horizontal unit vector H and up: N points into the opening, B across the
// plane.
export function archPath(a, O, H, n = 24) {
  const B = [H[2], 0, -H[0]]; // H × up, horizontal and normal to the plane
  return a.points(n).map(q => ({
    p: [O[0] + H[0] * q.x, O[1] + q.y, O[2] + H[2] * q.x],
    N: [H[0] * q.nx, q.ny, H[2] * q.nx], B
  }));
}

// Frames along a straight segment, N and B supplied.
export function linePath(p0, p1, N, B, n = 1) {
  const out = [];
  for (let i = 0; i <= n; i++) {
    const t = i / n;
    out.push({ p: [p0[0] + (p1[0] - p0[0]) * t, p0[1] + (p1[1] - p0[1]) * t, p0[2] + (p1[2] - p0[2]) * t], N, B });
  }
  return out;
}

// Frames round a circle of radius r in the plane (O, U, V): N points to the
// centre, B along W = U × V.
export function circlePath(O, U, V, r, n = 64) {
  const W = [U[1] * V[2] - U[2] * V[1], U[2] * V[0] - U[0] * V[2], U[0] * V[1] - U[1] * V[0]], out = [];
  for (let i = 0; i <= n; i++) {
    const t = i / n * Math.PI * 2, c = Math.cos(t), s = Math.sin(t);
    const d = [U[0] * c + V[0] * s, U[1] * c + V[1] * s, U[2] * c + V[2] * s];
    out.push({ p: [O[0] + d[0] * r, O[1] + d[1] * r, O[2] + d[2] * r], N: [-d[0], -d[1], -d[2]], B: W });
  }
  return out;
}
