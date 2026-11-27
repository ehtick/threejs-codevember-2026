import { CatmullRomCurve3, MathUtils, Vector3 } from 'three/webgpu';
import { NAVE, derived, M } from './cathedral.js';

// The camera tours the building from the start, until the visitor moves it:
// drag to look (a mouse turns the camera the way it moves, as in a game; a
// finger drags the view, as on a map), W A S D or arrows to walk (Shift
// faster, Q / E to rise and sink), pinch to zoom. The walker stays
// on the plan's floor (nave, transept, choir, ambulatory and chapels) and
// out of the piers. R goes back to the tour, joining it where it passes
// nearest and easing in.
const EYE = 1.65, TOUR_SPEED = 1.05;

// The tour: a loop at a brisk walk, each stop a place and what to look at
// there, both eased between (Catmull-Rom). It keeps clear of the two bobs,
// each sweeping up to 6 m round the point under its anchor, and of their
// wires: it crosses the crossing above the bob's reach, circling it along
// the west side, and comes back past it on the way to the nave. It also
// goes round the choir gate.
const BOB = derived.centre(NAVE.pendulumBay), CROSSING = M;
const TOUR = [
  [[0, EYE, -47], [0, 5, 0]],               // the west end: the nave, the bob over the labyrinth
  [[-3.5, EYE, -36], [0, 1.6, BOB]],        // towards the bob
  [[-7.3, EYE, -32.9], [0, 2, BOB]],        // between two piers into the south aisle
  [[-11, EYE, -28], [0, 2, BOB]],           // the bob through the arcade
  [[-11.2, EYE, -19], [7.3, 2, -14.6]],     // the pulpit across the nave, over the chairs
  [[-11, 2, -7], [-11, 4, 10]],             // on up the aisle
  [[-12.5, 2.2, 3.5], [0, 5.5, CROSSING]],  // into the south transept: the second bob, in the crossing
  [[-7.3, .7, 3], [-1, 3, 9]],             // down to the floor, into the crossing
  [[0, .6, .7], [0, 4.5, 10]],              // across it low, looking up a little at the bob and its wire
  [[7.3, .7, 3], [1, 3, 9]], 
  [[12.5, 2.2, 6], [1, 1.6, 9]],            // up into the north transept, looking back
  [[11.5, 1.3, 19], [12, 3, 60]],           // into the north choir aisle: down it to the windows at its end, mirrored in the floor
  [[11, 2.5, 32], [8, 15, 46]],             // the crane: rising, looking up towards the apse
  // Round the ambulatory on a circle of 12.8 m about the apse's centre (its
  // inner piers on one of 7.3 m, its outer on one of 14.6), always looking
  // in at the apse: up into it through the arcade as it starts to climb,
  // then, still climbing, down into the sanctuary; then coming down again.
  [[12.8, 5, 43.8], [2, 17, 43.8]],
  [[9.1, 8, 52.9], [0, 5, 43.8]],
  [[0, 9.5, 56.6], [0, 8, 43.8]],
  [[-9.1, 8, 52.9], [0, 6.5, 43.8]],
  [[-12.8, 5, 43.8], [0, 2.5, 43.8]],
  [[-11, 2.5, 32], [-10.5, 3, 12]],         // down again into the south choir aisle
  [[-11.5, EYE, 9], [0, 2, CROSSING]],      // into the transept, the bob again
  [[-3, EYE, -.5], [0, 10, derived.z0]],    // past the crossing: west down the nave to the organ
  [[0, 2.4, -9], [0, 1.6, BOB]],            // down the walk between the chairs, the first bob ahead
  [[2, 9, -15], [0, 1, BOB]],               // rising over the chairs
  [[4.5, 14, -26], [0, 1, BOB]],            // above the bob, beside its wire
  [[3.5, 8, -38], [0, 1.5, BOB]],           // down again to the west
  [[1, 3, -45], [0, 4, -18]]
];
const tourPath = new CatmullRomCurve3(TOUR.map(([at]) => new Vector3(...at)), true, 'centripetal');
const tourLook = new CatmullRomCurve3(TOUR.map(([, look]) => new Vector3(...look)), true, 'centripetal');
tourPath.arcLengthDivisions = 4000;
export const TOUR_PERIOD = tourPath.getLength() / TOUR_SPEED;

// Where the tour is at time t: at a steady pace along the path. The view
// is the direction to the look, averaged over the seconds either side
// (Gaussian weights): turning from one thing to the next, the camera starts
// and stops its turn gently instead of swinging round between stops.
const LOOK_WINDOW = 4, LOOK_TAPS = 17, LOOK_SIGMA = 1.6;
const lookWeights = Array.from({ length: LOOK_TAPS }, (_, i) => { const d = (i / (LOOK_TAPS - 1) * 2 - 1) * LOOK_WINDOW; return [d, Math.exp(-.5 * (d / LOOK_SIGMA) ** 2)]; });
const _at = new Vector3(), _look = new Vector3(), _view = new Vector3();
const alongAt = t => tourPath.getUtoTmapping(MathUtils.euclideanModulo(t / TOUR_PERIOD, 1));
export function tourPose(t, target = { position: new Vector3(), look: new Vector3() }) {
  tourPath.getPoint(alongAt(t), target.position);
  _view.set(0, 0, 0);
  for (const [d, w] of lookWeights) {
    const along = alongAt(t + d);
    tourPath.getPoint(along, _at);
    tourLook.getPoint(along, _look);
    _view.addScaledVector(_look.sub(_at).normalize(), w);
  }
  target.look.copy(target.position).addScaledVector(_view.normalize(), 10);
  return target;
}

// The time at which the tour passes nearest `point`.
function nearestTourTime(point, steps = 2000) {
  const p = new Vector3();
  let best = 0, distance = Infinity;
  for (let i = 0; i < steps; i++) {
    const d = tourPath.getPointAt(i / steps, p).distanceToSquared(point);
    if (d < distance) { distance = d; best = i / steps; }
  }
  return best * TOUR_PERIOD;
}

// `tourRate`: tour seconds a second (main.js plays it a little off its pace
// so that it loops with the pendulums).
export function createViewer(camera, canvas, { reducedMotion = false, plan = { walkable: [], piers: [] }, tour = true, tourRate = 1 } = {}) {
  const pose = tourPose(0);
  const position = pose.position.clone();
  const tourFov = camera.fov;
  let yaw = 0, pitch = 0, fov = camera.fov, mode = tour ? 'tour' : 'free', blend = 1, tourTime = 0;
  const keys = new Set(), pointers = new Map();
  let pinch = 0;

  const lookAngles = (from, to) => {
    const d = to.clone().sub(from);
    return { yaw: Math.atan2(-d.x, d.z), pitch: Math.atan2(d.y, Math.hypot(d.x, d.z)) };
  };
  ({ yaw, pitch } = lookAngles(pose.position, pose.look));

  const takeOver = () => { if (mode === 'tour') { mode = 'free'; blend = 0; } };
  canvas.addEventListener('pointerdown', e => { canvas.setPointerCapture(e.pointerId); pointers.set(e.pointerId, { x: e.clientX, y: e.clientY }); canvas.focus({ preventScroll: true }); });
  canvas.addEventListener('pointermove', e => {
    const last = pointers.get(e.pointerId);
    if (!last) return;
    if (pointers.size === 2) {
      const [a, b] = [...pointers.values()], before = Math.hypot(a.x - b.x, a.y - b.y);
      last.x = e.clientX; last.y = e.clientY;
      const after = Math.hypot(a.x - b.x, a.y - b.y);
      if (pinch) { fov = MathUtils.clamp(fov * before / Math.max(1, after), 18, 80); takeOver(); }
      pinch = after;
      return;
    }
    const dx = e.clientX - last.x, dy = e.clientY - last.y;
    last.x = e.clientX; last.y = e.clientY;
    if (Math.abs(dx) + Math.abs(dy) > 0) takeOver();
    const scale = (e.pointerType === 'touch' ? -1 : 1) * fov / 60 * .0042;
    yaw += dx * scale; pitch = MathUtils.clamp(pitch - dy * scale, -1.45, 1.45);
  });
  const release = e => { pointers.delete(e.pointerId); pinch = 0; };
  canvas.addEventListener('pointerup', release); canvas.addEventListener('pointercancel', release);
  window.addEventListener('keydown', e => {
    if (/INPUT|SELECT|TEXTAREA/.test(e.target.tagName) || e.metaKey || e.ctrlKey) return;
    if (/^(KeyW|KeyA|KeyS|KeyD|KeyQ|KeyE|Arrow\w+)$/.test(e.code)) { keys.add(e.code); takeOver(); if (e.code.startsWith('Arrow')) e.preventDefault(); }
    if (e.code === 'ShiftLeft' || e.code === 'ShiftRight') keys.add('Shift');
  });
  window.addEventListener('keyup', e => { keys.delete(e.code); if (e.code.startsWith('Shift')) keys.delete('Shift'); });
  window.addEventListener('blur', () => keys.clear());

  const forward = new Vector3(), right = new Vector3(), look = new Vector3(), velocity = new Vector3(), safe = position.clone();
  const onFloor = (x, z) => plan.walkable.some(({ rect, circle, ring }) => rect ? x >= rect[0] && x <= rect[2] && z >= rect[1] && z <= rect[3]
    : circle ? Math.hypot(x - circle[0], z - circle[1]) <= circle[2]
    : z >= ring[1] && Math.hypot(x - ring[0], z - ring[1]) <= ring[2]);
  function collide(p) {
    p.y = MathUtils.clamp(p.y, .5, derived.crown - 3);
    if (!plan.walkable.length) return;
    if (!onFloor(p.x, p.z)) { p.x = safe.x; p.z = safe.z; }
    for (const [x, z, r] of plan.piers) {
      const dx = p.x - x, dz = p.z - z, d = Math.hypot(dx, dz), min = r + .5;
      if (d < min && p.y < NAVE.arcadeSpring + 1) { p.x = x + dx / (d || 1) * min; p.z = z + dz / (d || 1) * min; }
    }
    if (onFloor(p.x, p.z)) safe.copy(p);
  }

  return {
    get mode() { return mode; },
    // Where the tour is in its loop, in seconds.
    get tourTime() { return MathUtils.euclideanModulo(tourTime, TOUR_PERIOD); },
    reset() { if (mode !== 'tour') { tourTime = nearestTourTime(position); mode = 'tour'; blend = 0; } },
    update(dt, advance = true) {
      if (mode === 'tour') {
        if (advance && !reducedMotion) tourTime += dt * tourRate;
        tourPose(tourTime, pose);
        blend = Math.min(1, blend + dt / 3);
        const k = blend < 1 ? 1 - Math.exp(-dt * 2.5) : 1;
        position.lerp(pose.position, k);
        const target = lookAngles(position, pose.look);
        let dyaw = target.yaw - yaw; dyaw = Math.atan2(Math.sin(dyaw), Math.cos(dyaw));
        yaw += dyaw * k; pitch += (target.pitch - pitch) * k;
        fov += (tourFov - fov) * (1 - Math.exp(-dt));
      } else {
        forward.set(-Math.sin(yaw), 0, Math.cos(yaw)); right.set(-forward.z, 0, forward.x);
        const speed = keys.has('Shift') ? 6 : 2;
        const wish = new Vector3();
        if (keys.has('KeyW') || keys.has('ArrowUp')) wish.add(forward);
        if (keys.has('KeyS') || keys.has('ArrowDown')) wish.sub(forward);
        if (keys.has('KeyD') || keys.has('ArrowRight')) wish.add(right);
        if (keys.has('KeyA') || keys.has('ArrowLeft')) wish.sub(right);
        if (keys.has('KeyE')) wish.y += 1;
        if (keys.has('KeyQ')) wish.y -= 1;
        if (wish.lengthSq() > 0) wish.normalize().multiplyScalar(speed);
        velocity.lerp(wish, 1 - Math.exp(-dt * 6));
        position.addScaledVector(velocity, dt);
      }
      collide(position);
      camera.position.copy(position);
      look.set(-Math.sin(yaw) * Math.cos(pitch), Math.sin(pitch), Math.cos(yaw) * Math.cos(pitch)).add(position);
      camera.lookAt(look);
      if (Math.abs(camera.fov - fov) > 1e-4) { camera.fov = fov; camera.updateProjectionMatrix(); }
    }
  };
}
