// Two-centred (pointed) arches. An arch of half-span a and rise h is drawn
// from two circles of radius rho = (a² + h²) / 2a whose centres sit on the
// springing line at ±c, c = a − rho (c < 0 for a pointed arch, 0 for a
// semicircle). Concentric arches share the centres, as the mouldings of a
// real arch do, so an arch offset by o has radius rho + o.
export function arch(a, h) {
  const rho = (a * a + h * h) / (2 * a), c = a - rho;
  return concentric(c, rho);
}

function concentric(c, rho) {
  const a = c + rho, h = Math.sqrt(Math.max(0, rho * rho - c * c));
  return {
    a, h, c, rho,
    // The angle each half turns through, springing to apex.
    angle: Math.acos(Math.max(-1, Math.min(1, -c / rho))),
    // Height above the springing line at horizontal offset x, |x| ≤ a.
    y(x) {
      const d = Math.abs(x) - c;
      return Math.sqrt(Math.max(0, rho * rho - d * d));
    },
    offset(o) { return concentric(c, rho + o); },
    // Points from the left springing over the apex to the right springing,
    // n per half, with unit normals pointing into the opening (towards the
    // centre of each arc). The apex appears twice, once per arc, so a sweep
    // keeps its crease.
    points(n = 24) {
      const apex = Math.acos(Math.max(-1, Math.min(1, -c / rho))), half = [];
      for (let i = 0; i <= n; i++) {
        const t = apex * i / n, x = c + rho * Math.cos(t), y = rho * Math.sin(t);
        half.push({ x, y, nx: -Math.cos(t), ny: -Math.sin(t) }); // right springing → apex
      }
      const left = half.map(p => ({ x: -p.x, y: p.y, nx: -p.nx, ny: p.ny }));
      return [...left, ...half.reverse()];
    }
  };
}

// Outline of a pointed opening as a 2D polygon (counter-clockwise): jambs
// from y0 to the springing ys, then the arch. Used for wall holes and glass.
export function lancet(cx, halfWidth, y0, ys, rise, n = 20) {
  const a = arch(halfWidth, rise), pts = [[cx + halfWidth, y0]];
  const curve = a.points(n);
  for (let i = curve.length - 1; i >= 0; i--) {
    const p = curve[i];
    if (i === n) continue; // the apex appears twice
    pts.push([cx + p.x, ys + p.y]);
  }
  pts.push([cx - halfWidth, y0]);
  return pts;
}

export function circle(cx, cy, r, n = 64) {
  const pts = [];
  for (let i = 0; i < n; i++) {
    const t = i / n * Math.PI * 2;
    pts.push([cx + Math.cos(t) * r, cy + Math.sin(t) * r]);
  }
  return pts;
}
