import test from 'node:test';
import assert from 'node:assert/strict';
import { SEQUENCES, FPS, shotsOf, durationOf, shotAt, tourTimeAt, pendulumTimeAt, poseAt } from '../scripts/capture-sequence.js';
import { TOUR_PERIOD, tourPose } from '../viewer.js';
import { pendulumState, reach, bobPosition, loopTiming, LATITUDE, SIDEREAL_DAY, NAVE_CLEAR, CROSSING_SWING } from '../pendulum.js';
import { pendulumAnchor, crossingAnchor } from '../cathedral.js';

// The pendulums' defaults (settings.js).
const SETTINGS = { radius: 1, height: .2, amplitude: 5, earth: 2000 };

for (const name of Object.keys(SEQUENCES)) {
  const SHOTS = shotsOf(name, SETTINGS), duration = durationOf(SHOTS);
  test(`${name}: the shots fill the video end to end, in the tour's order`, () => {
    assert.equal(SHOTS[0].start, 0);
    assert.ok(Math.abs(duration * FPS - Math.round(duration * FPS)) < 1e-6, 'ends on a whole frame');
    for (let i = 1; i < SHOTS.length; i++) {
      assert.equal(SHOTS[i].start, SHOTS[i - 1].end);
      assert.ok(SHOTS[i].tour >= SHOTS[i - 1].tour + (SHOTS[i - 1].end - SHOTS[i - 1].start), 'shots do not overlap in the tour');
    }
    for (const shot of SHOTS) assert.ok(shot.tour + (shot.end - shot.start) * (shot.speed ?? 1) <= TOUR_PERIOD + 1e-6, `${shot.name} stays within one loop`);
  });

  test(`${name}: every frame falls in one shot, at the tour time it shows`, () => {
    for (let frame = 0; frame < Math.round(duration * FPS); frame++) {
      const time = frame / FPS, shot = shotAt(time, SHOTS);
      assert.ok(time >= shot.start && time < shot.end);
      assert.ok(Math.abs(tourTimeAt(time, SHOTS) - (shot.tour + (time - shot.start) * (shot.speed ?? 1)) % TOUR_PERIOD) < 1e-9);
    }
  });
}

// Each pendulum as pendulum.js places it.
function bob(anchor, { azimuth = Math.PI / 2, clear = NAVE_CLEAR, delay = 0 }, now, { radius, height, amplitude, earth }) {
  const time = now + delay, length = anchor[1] - height - radius;
  const plane = azimuth - 2 * Math.PI * Math.sin(LATITUDE) / SIDEREAL_DAY * earth * time;
  const reached = Math.min(amplitude, reach(plane, clear.halfWidth - radius, clear.halfLength - radius));
  const state = pendulumState(time, { length, amplitude: reached, earth, azimuth });
  return bobPosition(anchor, length, state.theta, state.plane);
}

test('the whole tour loops: camera and both pendulums come back to where they began', () => {
  const shots = shotsOf('tour', SETTINGS), end = durationOf(shots), settings = { ...SETTINGS, earth: shots[0].earth };
  assert.ok(Math.abs(shots[0].earth / SETTINGS.earth - 1) < .05, 'the earth spin moves under 5%');
  assert.ok(Math.abs(shots[0].speed - 1) < .03, 'the tour plays within 3% of its pace');
  // The frame after the last is the first again.
  const first = poseAt(0, undefined, shots), next = poseAt(end - 1e-9, undefined, shots);
  assert.ok(first.position.distanceTo(next.position) < 1e-3 && first.look.distanceTo(next.look) < 1e-2, 'camera');
  const step = pendulumTimeAt(1 / FPS, shots) - pendulumTimeAt(0, shots), last = pendulumTimeAt(end - 1e-9, shots);
  for (const [anchor, swing] of [[pendulumAnchor(), {}], [crossingAnchor(), CROSSING_SWING]]) {
    const a = bob(anchor, swing, pendulumTimeAt(0, shots), settings), b = bob(anchor, swing, last, settings);
    assert.ok(a.distanceTo(b) < 1e-3, `pendulum at ${anchor} is ${a.distanceTo(b).toFixed(4)} m off`);
    // And moving the same way: a frame on.
    assert.ok(bob(anchor, swing, step, settings).distanceTo(bob(anchor, swing, last + step, settings)) < 1e-3, 'and its velocity');
  }
});

test('the page loops too: after one loop, tour and pendulums are back where they began', () => {
  // As main.js runs it: the earth spin and the tour's rate from loopTiming,
  // both clocks counting the same seconds.
  const loop = loopTiming(TOUR_PERIOD, SETTINGS), settings = { ...SETTINGS, earth: loop.earth }, end = loop.duration;
  const a = tourPose(0), b = tourPose((end * loop.tourSpeed) % TOUR_PERIOD);
  assert.ok(a.position.distanceTo(b.position) < 1e-3, 'camera');
  for (const [anchor, swing] of [[pendulumAnchor(), {}], [crossingAnchor(), CROSSING_SWING]]) {
    assert.ok(bob(anchor, swing, 0, settings).distanceTo(bob(anchor, swing, end, settings)) < 1e-3, `pendulum at ${anchor}`);
    assert.ok(bob(anchor, swing, .1, settings).distanceTo(bob(anchor, swing, end + .1, settings)) < 1e-3, 'and its velocity');
  }
});
