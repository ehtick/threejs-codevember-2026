// Level of detail by distance. Visitors walk on the floor with their eyes
// 1.7 m up, so nothing at height y is seen from nearer than |y − 1.7|; at
// eye level we take a metre. A curve is cut into chords whose sag stays
// under `SAG` of that distance — 1 mrad, about a pixel at 1080p and two on a
// Retina screen with the camera's 55° field of view, and MSAA smooths what
// is left. The capitals, tracery and ribs 15–40 m up need a fraction of the
// segments of those at eye level.
//
// Callers pass the count they would use up close as `max`: detail only goes
// down with distance, never up.
// ?lod=<milliradians> in the page's address overrides it, ?lod=0 cutting
// everything as finely as up close, to compare.
const lod = typeof location !== 'undefined' ? new URLSearchParams(location.search).get('lod') : null;
export const EYE = 1.7, SAG = lod !== null && Number.isFinite(Number(lod)) ? Number(lod) / 1000 : .001;

// The largest sag allowed for something whose nearest point is at height y.
export const tolerance = y => SAG * Math.max(1, Math.abs(y - EYE));

// Segments for an arc of `angle` radians on a circle of `radius`, nearest
// point at height y: a chord over angle θ sags radius · θ² / 8.
export function arcSegments(radius, angle, y, max, min = 1) {
  const step = Math.sqrt(8 * tolerance(y) / Math.max(radius, 1e-4));
  return Math.max(min, Math.min(max, Math.ceil(Math.abs(angle) / step)));
}
