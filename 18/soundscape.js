import { Vector3 } from 'three/webgpu';
import { derived } from './cathedral.js';

// The cathedral's sound, Web Audio only:
// - reverb: about seven seconds of decay, darkening as it fades (a stone
//   church this size rings for six to eight), generated as noise under a
//   falling envelope and a falling cut-off; everything sends to it;
// - organ: soft chords from the gallery at the west end, pipes of a few
//   harmonics in two ranks a little apart, with a slow tremulant, heard from
//   where the case stands (a 3D panner), its reverb from everywhere. The
//   chords follow the pendulums' clock, one every three half-swings: the page
//   loops in 39 (pendulum.js), and the thirteen chords go round three times
//   in it, so the music loops with the picture;
// - air: a faint rush where each ball passes, louder the faster it moves,
//   heard only near it: dry, falling off with the square of the distance
//   (sent to the reverb, or heard from afar, every swing washed through the
//   church like surf);
// - room: a quiet low rumble, so the silence between chords is a room's.
// Browsers only start audio after a gesture, so start() is called from the
// first click or key press. The context argument allows offline rendering.
const LEVEL = .9, REVERB = 7, ORGAN = [0, 16.5, derived.z0 + 2.5];
const midi = note => 440 * 2 ** ((note - 69) / 12);
// D Dorian, ending on the dominant that leads back to the start.
const CHORDS = [
  [38, 45, 50, 53, 57], [34, 41, 50, 53, 58], [41, 48, 53, 57, 60], [36, 43, 52, 55, 60], [43, 50, 55, 58, 62],
  [41, 45, 50, 57, 62], [33, 40, 48, 52, 57], [34, 41, 50, 53, 58], [43, 50, 53, 58, 62], [36, 43, 53, 55, 60],
  [36, 43, 52, 55, 60], [33, 40, 50, 52, 57], [33, 40, 49, 52, 57]
];

export function createSoundscape() {
  let context = null, master, send, organ, principal, flute, enabled = true, chord = -1, voices = [];
  const airs = [], ears = { position: new Vector3(), forward: new Vector3(), up: new Vector3() };

  // The impulse response: per channel, decorrelated noise under a decay of
  // REVERB seconds (to −60 dB), low-passed by a one-pole filter whose
  // cut-off falls from 9 kHz to 700 Hz, after a few early reflections; the
  // two channels scaled to the same energy, or the church leans to a side.
  function impulse() {
    const rate = context.sampleRate, length = Math.round(rate * REVERB * 1.1), buffer = context.createBuffer(2, length, rate);
    for (let c = 0; c < 2; c++) {
      const data = buffer.getChannelData(c);
      let y = 0;
      for (let i = 0; i < length; i++) {
        const t = i / rate, cutoff = 700 + 8300 * Math.exp(-t / 1.2), a = 1 - Math.exp(-2 * Math.PI * cutoff / rate);
        y += a * ((Math.random() * 2 - 1) - y);
        data[i] = y * 10 ** (-3 * t / REVERB) * Math.min(1, t / .025);
      }
      for (let k = 0; k < 9; k++) {
        const at = Math.round(rate * (.012 + .07 * Math.random())), sign = Math.random() < .5 ? -1 : 1;
        data[at] += sign * .12 * (1 - k / 10);
      }
    }
    const energy = c => buffer.getChannelData(c).reduce((sum, v) => sum + v * v, 0);
    const balance = Math.sqrt(energy(0) / energy(1)), right = buffer.getChannelData(1);
    for (let i = 0; i < length; i++) right[i] *= balance;
    return buffer;
  }
  // A pipe's wave: its harmonics' amplitudes.
  const wave = amplitudes => context.createPeriodicWave(new Float32Array([0, ...amplitudes.map(() => 0)]), new Float32Array([0, ...amplitudes]));
  // A noise buffer, looping.
  function noise(seconds = 4, brown = false) {
    const length = context.sampleRate * seconds, buffer = context.createBuffer(1, length, context.sampleRate), data = buffer.getChannelData(0);
    let last = 0;
    for (let i = 0; i < length; i++) { const white = Math.random() * 2 - 1; data[i] = brown ? (last = (last + .02 * white) / 1.02) * 3.5 : white; }
    const source = context.createBufferSource(); source.buffer = buffer; source.loop = true; source.start();
    return source;
  }
  const panner = (refDistance, rolloff, model = 'inverse') => {
    const p = context.createPanner(); p.panningModel = 'HRTF'; p.distanceModel = model;
    p.refDistance = refDistance; p.rolloffFactor = rolloff; p.maxDistance = 10000; return p;
  };
  let jump = false;
  const place = (param, value, at) => jump ? param.setValueAtTime(value, at) : param.setTargetAtTime(value, at, .05);

  function build(target, balls) {
    context = target;
    master = context.createGain(); master.gain.value = 0;
    // Nothing below 30 Hz (the rumble's inaudible part only takes headroom),
    // and a gentle limiter.
    const floor = context.createBiquadFilter(); floor.type = 'highpass'; floor.frequency.value = 30; floor.Q.value = .5;
    const limiter = context.createDynamicsCompressor(); limiter.threshold.value = -6; limiter.knee.value = 6; limiter.ratio.value = 8; limiter.attack.value = .005; limiter.release.value = .3;
    master.connect(floor).connect(limiter).connect(context.destination);
    const reverb = context.createConvolver(); reverb.buffer = impulse();
    send = context.createGain(); send.gain.value = 1;
    send.connect(reverb).connect(master);
    // The organ: its pipes sum here, then to its place and to the reverb.
    organ = context.createGain(); organ.gain.value = .32;
    const tremulant = context.createOscillator(), depth = context.createGain();
    tremulant.frequency.value = 4.8; depth.gain.value = .035; tremulant.connect(depth).connect(organ.gain); tremulant.start();
    const gallery = panner(14, 1);
    gallery.positionX.value = ORGAN[0]; gallery.positionY.value = ORGAN[1]; gallery.positionZ.value = ORGAN[2];
    organ.connect(gallery).connect(master);
    const wet = context.createGain(); wet.gain.value = .55; organ.connect(wet).connect(send);
    principal = wave([1, .42, .24, .13, .08, .05, .03, .02]);
    flute = wave([1, .12, .04]);
    // The room.
    const rumble = context.createBiquadFilter(); rumble.type = 'lowpass'; rumble.frequency.value = 110;
    const room = context.createGain(); room.gain.value = .05;
    noise(6, true).connect(rumble).connect(room).connect(master);
    // The air round each ball.
    const air = noise(4);
    for (let i = 0; i < balls; i++) {
      const band = context.createBiquadFilter(); band.type = 'bandpass'; band.frequency.value = 500; band.Q.value = .8;
      const gain = context.createGain(); gain.gain.value = 0;
      const where = panner(3, 2, 'exponential');
      air.connect(band).connect(gain).connect(where).connect(master);
      airs.push({ band, gain, where, last: new Vector3(), lastAt: null });
    }
  }

  // A chord's pipes: an 8' principal and a 4' flute per note, the principal
  // in two ranks 1.4 cents apart (more and they beat, swelling and fading
  // every couple of seconds in the bass), speaking over a quarter of a
  // second, the bass note doubled an octave down (16').
  function sound(notes, at) {
    const pipes = [];
    notes.forEach((note, i) => {
      const stops = [[principal, 1, .26, -.7], [principal, 1, .08, .7], [flute, 2, .1]];
      if (i === 0) stops.push([flute, .5, .2]);
      for (const [shape, octave, level, cents = -2] of stops) {
        const pipe = context.createOscillator(); pipe.setPeriodicWave(shape);
        pipe.frequency.value = midi(note) * octave; pipe.detune.value = cents;
        const gain = context.createGain(); gain.gain.setValueAtTime(0, at);
        gain.gain.linearRampToValueAtTime(level / Math.sqrt(notes.length), at + .25);
        pipe.connect(gain).connect(organ); pipe.start(at);
        pipes.push({ pipe, gain });
      }
    });
    return pipes;
  }
  function release(pipes, at) {
    for (const { pipe, gain } of pipes) { gain.gain.cancelScheduledValues(at); gain.gain.setTargetAtTime(0, at, .18); pipe.stop(at + 1.5); }
  }

  return {
    get context() { return context; },
    // Builds the graph on a running context, or on `target` (e.g. offline),
    // with the air of `balls` pendulums.
    start(target, balls = 2) {
      if (!context) build(target ?? new AudioContext(), balls);
      const offline = typeof OfflineAudioContext !== 'undefined' && context instanceof OfflineAudioContext;
      if (context.state === 'suspended' && !offline) context.resume();
    },
    setEnabled(value) { enabled = value; },
    // Every frame: the camera (the listener), the pendulums' clock and the
    // length of a half-swing (for the chords), the balls' positions, and the
    // time it is now on the context (offline, the frame's time). `cut`: the
    // camera and balls jumped (a video's cut), so the listener and the air
    // move at once, and the jump is not heard as speed.
    update(camera, clock, halfSwing, balls, at = context?.currentTime, cut = false) {
      if (!context) return;
      jump = cut;
      if (cut) for (const air of airs) air.lastAt = null;
      master.gain.setTargetAtTime(enabled ? LEVEL : 0, at, .4);
      const listener = context.listener;
      camera.getWorldPosition(ears.position); camera.getWorldDirection(ears.forward); ears.up.set(0, 1, 0).applyQuaternion(camera.quaternion);
      if (listener.positionX) {
        place(listener.positionX, ears.position.x, at); place(listener.positionY, ears.position.y, at); place(listener.positionZ, ears.position.z, at);
        place(listener.forwardX, ears.forward.x, at); place(listener.forwardY, ears.forward.y, at); place(listener.forwardZ, ears.forward.z, at);
        place(listener.upX, ears.up.x, at); place(listener.upY, ears.up.y, at); place(listener.upZ, ears.up.z, at);
      } else {
        listener.setPosition(ears.position.x, ears.position.y, ears.position.z);
        listener.setOrientation(ears.forward.x, ears.forward.y, ears.forward.z, ears.up.x, ears.up.y, ears.up.z);
      }
      // The chord: one every three half-swings.
      const index = ((Math.floor(clock / (3 * halfSwing)) % CHORDS.length) + CHORDS.length) % CHORDS.length;
      if (index !== chord) { release(voices, at); voices = sound(CHORDS[index], at); chord = index; }
      // The air: its speed from the last frame (2.5 m/s at the bottom of a 5 m swing).
      balls.forEach((ball, i) => {
        const air = airs[i]; if (!air) return;
        const speed = air.lastAt !== null && at > air.lastAt ? ball.distanceTo(air.last) / (at - air.lastAt) : 0;
        air.last.copy(ball); air.lastAt = at;
        const rush = Math.min(speed / 2.5, 1.4);
        air.gain.gain.setTargetAtTime(.5 * rush ** 2.5, at, .08);
        air.band.frequency.setTargetAtTime(250 + 500 * rush, at, .08);
        place(air.where.positionX, ball.x, at); place(air.where.positionY, ball.y, at); place(air.where.positionZ, ball.z, at);
      });
    },
    suspend() { context?.suspend?.(); },
    resume() { if (context?.state === 'suspended') context.resume(); }
  };
}
