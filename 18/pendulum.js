import { CylinderGeometry, Group, Mesh, SphereGeometry, Vector3 } from 'three/webgpu';
import { createBrass, createChrome, createSteel, thinLine } from './materials.js';
import { NAVE, derived, M, pendulumAnchor } from './cathedral.js';

// Room for a bob, as half its width across x and half its length along z.
// In the nave: between the faces of the piers' shafts, and short of the end
// walls. In the crossing: out along the transept arms to short of their
// end walls, and across them short of the crossing piers and the choir
// gate, which also keeps it off the transepts' piers.
export const NAVE_CLEAR = { halfWidth: NAVE.pierAxis - NAVE.pier - NAVE.colonnette - .3, halfLength: derived.length / 2 - 3 };
export const CROSSING_CLEAR = { halfWidth: 4 * M - 1.5, halfLength: 5.8 };
// The crossing's pendulum starts along the transepts, a quarter of a swing
// ahead of the nave's (main.js).
export const CROSSING_SWING = { azimuth: 0, clear: CROSSING_CLEAR, delay: 2.8 };

export const GRAVITY = 9.81;
// Paris, where Foucault first showed the Earth turning (Panthéon, 1851).
export const LATITUDE = 48.85 * Math.PI / 180;
export const SIDEREAL_DAY = 86164.1;

// Complete elliptic integral of the first kind K(k), by the arithmetic-
// geometric mean.
export function ellipticK(k) {
  let a = 1, b = Math.sqrt(1 - k * k);
  for (let i = 0; i < 12 && Math.abs(a - b) > 1e-15; i++) [a, b] = [(a + b) / 2, Math.sqrt(a * b)];
  return Math.PI / (2 * a);
}

// Jacobi elliptic sn(u, k) by descending Landen / AGM (Abramowitz & Stegun
// 16.4).
export function jacobiSn(u, k) {
  if (k < 1e-9) return Math.sin(u);
  const a = [1], c = [k];
  let b = Math.sqrt(1 - k * k), n = 0;
  while (Math.abs(c[n]) > 1e-14 && n < 12) {
    a.push((a[n] + b) / 2); c.push((a[n] - b) / 2); b = Math.sqrt(a[n] * b); n++;
  }
  let phi = 2 ** n * a[n] * u;
  for (let i = n; i > 0; i--) phi = (phi + Math.asin(c[i] / a[i] * Math.sin(phi))) / 2;
  return Math.sin(phi);
}

// The bob can swing far (about 35° for an 18 m half-swing on a 31 m wire), so
// the swing is the exact solution of the pendulum equation θ'' = −(g/L)
// sin θ rather than the small-angle cosine: with k = sin(θ₀/2),
//   sin(θ/2) = k sn(K(k) − ω₀t, k),  period T = 4K(k)/ω₀,  ω₀ = √(g/L),
// starting at the far end of the swing. The swing plane can also turn as a
// Foucault pendulum's does, clockwise seen from above at 2π sin φ per
// sidereal day; `earth` speeds that up (2000 by default: a full turn in
// about a minute).
export function pendulumState(t, { length, amplitude, earth = 0, azimuth = Math.PI / 2 }) {
  const theta0 = Math.asin(Math.min(.98, amplitude / length));
  const k = Math.sin(theta0 / 2), omega = Math.sqrt(GRAVITY / length), K = ellipticK(k);
  const theta = 2 * Math.asin(Math.max(-1, Math.min(1, k * jacobiSn(K - omega * t, k))));
  const precession = -2 * Math.PI * Math.sin(LATITUDE) / SIDEREAL_DAY * earth;
  return { theta, theta0, plane: azimuth + precession * t, period: 4 * K / omega };
}

// The tour (`period` seconds round) and both pendulums as one loop: the
// camera comes round to its start, and so must the pendulums, swing and
// plane. A pendulum is where it began after n half-swings with its plane
// turned through m half-turns if n + m is even (each half flips the bob's
// side). So the loop lasts n half-swings, the count nearest the tour's
// length, the earth's spin is nudged until the plane turns through m
// half-turns in it, and the tour plays a little faster or slower to fit.
// Both pendulums hang at the same height, so they share the swing. Each
// swing must be whole at the loop point, or its period there would differ:
// the crossing's is cut short along the choir, but at the loop point it
// swings along the transepts.
export function loopTiming(period, { radius, height, amplitude, earth }) {
  const length = pendulumAnchor()[1] - height - radius, half = pendulumState(0, { length, amplitude }).period / 2;
  const halfTurnRate = 2 * Math.sin(LATITUDE) / SIDEREAL_DAY; // half-turns a second per unit of earth
  let best = null;
  for (let n = Math.max(1, Math.floor(period / half) - 3); n <= Math.ceil(period / half) + 3; n++) {
    const duration = n * half, turns = earth * halfTurnRate * duration;
    for (const m of [Math.floor(turns), Math.ceil(turns)]) {
      if (m < 1 || (n + m) % 2) continue;
      const spin = m / (halfTurnRate * duration);
      const cost = Math.abs(Math.log(period / duration)) + Math.abs(Math.log(spin / earth));
      if (!best || cost < best.cost) best = { halfSwings: n, halfTurns: m, duration, earth: spin, tourSpeed: period / duration, cost };
    }
  }
  return best;
}

// Farthest the bob can swing in a plane at angle `plane` from the x axis
// without reaching the piers (clear half-width) or the end walls.
export function reach(plane, halfWidth, halfLength) {
  const c = Math.abs(Math.cos(plane)), s = Math.abs(Math.sin(plane));
  return Math.min(c > 1e-6 ? halfWidth / c : Infinity, s > 1e-6 ? halfLength / s : Infinity);
}

export function bobPosition(anchor, length, theta, plane, target = new Vector3()) {
  const s = Math.sin(theta) * length;
  return target.set(anchor[0] + Math.cos(plane) * s, anchor[1] - Math.cos(theta) * length, anchor[2] + Math.sin(plane) * s);
}

// The wire: 8 mm, drawn as a thin line (materials.js), shaded from the side
// facing the camera: turned to catch the sun wherever it could, the whole
// length of it shone white from the vault to the ball.
const WIRE_RADIUS = .004;

// The bob: a polished chrome ball on a steel wire, mirroring the nave as it
// swings: the reflection probe, box-projected from wherever the ball is
// (materials.js), so it shows the building sliding past. `azimuth`: the
// direction it first swings in, from x; `clear`: its room; `delay`: how far
// ahead in its swing it runs (two side by side would swing in step).
export function createPendulum(anchor, settings, { azimuth = Math.PI / 2, clear = NAVE_CLEAR, delay = 0 } = {}) {
  const group = new Group();
  const ball = new Mesh(new SphereGeometry(1, 128, 96), createChrome());
  ball.name = 'Pendulum ball';
  const steel = thinLine(createSteel(), { radius: WIRE_RADIUS, dull: .6 });
  const wire = new Mesh(new CylinderGeometry(WIRE_RADIUS, WIRE_RADIUS, 1, 8, 1, true), steel);
  wire.name = 'Pendulum wire';
  const plate = new Mesh(new CylinderGeometry(.16, .16, .05, 32), createBrass());
  plate.position.set(anchor[0], anchor[1] + .02, anchor[2]);
  plate.name = 'Pendulum anchor';
  // The chuck that holds the wire: a plain short cylinder of the ball's
  // chrome, sunk a little into its top. In parts of the ball's radius, along
  // the wire.
  const chuck = new CylinderGeometry(.045, .045, .07, 32);
  chuck.translate(0, .015, 0);
  const collar = new Mesh(chuck, ball.material);
  collar.name = 'Pendulum chuck';
  group.add(ball, wire, plate, collar);

  const position = new Vector3(), top = new Vector3(...anchor), axis = new Vector3(), up = new Vector3(0, 1, 0);
  const state = { theta: 0, theta0: 0, plane: 0, period: 0, position, axis };

  function update(now) {
    const time = now + delay;
    const radius = settings.radius;
    // settings.height is the gap under the ball at the bottom of the swing.
    const length = anchor[1] - settings.height - radius;
    // With the plane turning, the swing is limited to what fits between the
    // piers in its current direction.
    const plane = azimuth - 2 * Math.PI * Math.sin(LATITUDE) / SIDEREAL_DAY * settings.earth * time;
    const amplitude = Math.min(settings.amplitude, reach(plane, clear.halfWidth - radius, clear.halfLength - radius));
    Object.assign(state, pendulumState(time, { length, amplitude, earth: settings.earth, azimuth }));
    bobPosition(anchor, length, state.theta, state.plane, position);
    axis.subVectors(position, top).normalize();
    ball.position.copy(position);
    ball.scale.setScalar(radius);
    const wireEnd = position.clone().addScaledVector(axis, -radius);
    wire.position.addVectors(wireEnd, top).multiplyScalar(.5);
    wire.scale.set(1, wireEnd.distanceTo(top), 1);
    wire.quaternion.setFromUnitVectors(up, axis.clone().negate());
    collar.position.copy(wireEnd);
    collar.quaternion.copy(wire.quaternion);
    collar.scale.setScalar(radius);
  }

  update(0);
  return { group, ball, wire, plate, collar, state, update };
}
