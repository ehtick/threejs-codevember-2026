import { tourPose, TOUR_PERIOD } from '../viewer.js';
import { loopTiming as pendulumLoop } from '../pendulum.js';

export const FPS = 30;
export const SIZE = 1024;
export const RENDER_SIZE = 1536;
// The tour's lens is 45° tall on a wide screen; the square video takes 58°
// so it shows about as much across.
export const FOV = 58;

// Cuts of the tour (viewer.js): each shot a stretch of it from `tour`
// seconds, played at `speed` (tour seconds a second) with the pendulums at
// `clock` (their seconds a second), both 1 unless a shot says otherwise, so
// the pendulums are where the tour has them; in the tour's order, all the
// same length.
const cut = (length, shots) => shots.map(([tour, name], i) => ({
  start: i * length, end: (i + 1) * length, tour, name, startFrame: i * length * FPS, endFrame: (i + 1) * length * FPS
}));
export const SEQUENCES = {
  // Six shots of ten seconds.
  long: cut(10, [
    [0, 'Down the nave to the pendulum over the labyrinth'],
    [20, 'Across the nave to the pulpit, over the chairs'],
    [58, 'Low across the crossing, past the second pendulum'],
    [87, 'Straight down the north choir aisle to its windows, mirrored in the floor'],
    [195, 'West down the nave to the organ and the rose'],
    [222, 'Above the pendulum and the labyrinth']
  ]),
  // Ten shots of six seconds.
  short: cut(6, [
    [0, 'Down the nave to the pendulum'],
    [19.5, 'The pendulum through the arcade, the pulpit beyond'],
    [47, 'Into the south transept, up across the crossing'],
    [58, 'Low across the crossing, past the second pendulum'],
    [87, 'Straight down the north choir aisle'],
    [104, 'Up into the apse from the ambulatory'],
    [132, 'Over the Gloire, down the length of the church'],
    [195, 'West down the nave to the organ and the rose'],
    [210, 'Down the walk between the chairs to the pendulum'],
    [224, 'Above the pendulum and the labyrinth']
  ]),
  // The whole tour as one seamless loop (pendulum.js, loopTiming), its
  // clocks stretched by a few millionths to end on a whole frame.
  tour: settings => {
    const loop = pendulumLoop(TOUR_PERIOD, settings), frames = Math.round(loop.duration * FPS);
    return [{ start: 0, end: frames / FPS, tour: 0, speed: TOUR_PERIOD * FPS / frames, clock: loop.duration * FPS / frames,
      earth: loop.earth, name: 'The whole tour, looping', startFrame: 0, endFrame: frames, loop }];
  }
};
export const SHOTS = SEQUENCES.long;

// The shots of a sequence, given the pendulums' settings.
export const shotsOf = (name, settings) => {
  const shots = SEQUENCES[name];
  if (!shots) throw new Error(`Unknown sequence ${name}`);
  return typeof shots === 'function' ? shots(settings) : shots;
};
export const durationOf = shots => shots.at(-1).end;

export function shotAt(time, shots = SHOTS) {
  if (!Number.isFinite(time) || time < 0 || time > durationOf(shots)) throw new RangeError('Invalid sequence time');
  return shots.find(s => time < s.end) ?? shots.at(-1);
}

// Where the tour is at `time` in the video, in its own seconds.
export function tourTimeAt(time, shots = SHOTS) {
  const shot = shotAt(time, shots);
  return (shot.tour + (time - shot.start) * (shot.speed ?? 1)) % TOUR_PERIOD;
}

// The pendulums' time at `time` in the video.
export function pendulumTimeAt(time, shots = SHOTS) {
  const shot = shotAt(time, shots);
  return shot.tour + (time - shot.start) * (shot.clock ?? 1);
}

export function poseAt(time, target, shots = SHOTS) {
  return tourPose(tourTimeAt(time, shots), target);
}
