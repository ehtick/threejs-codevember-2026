import { PerspectiveCamera } from 'three/webgpu';
import { createSoundscape } from '../soundscape.js';
import { FPS, shotsOf, durationOf, shotAt, pendulumTimeAt, poseAt } from './capture-sequence.js';

// Renders the page's soundscape (soundscape.js) offline for a cut of the
// tour (capture-sequence.js), as the video's camera hears it: at every
// frame the listener, the balls and the pendulums' clock are where the
// video has them (the balls placed by the page's own pendulums). The organ
// keeps the video's time across cuts; on the looping tour that is the
// pendulums' clock, and the soundtrack loops too: the render starts in the
// loop's last seconds, so the reverb ringing over the loop point is there at
// the start, and runs `overlap` seconds past the end, which are cross-faded
// into the first ones, so the last sample runs on into the first (the two
// renderings of those seconds are the same music, but not the same phases
// of every pipe and noise). Other cuts fade in and out. Run in the page,
// after it has loaded: `seconds` limits the length (for a test).
export async function renderSoundtrack({ sequence = 'tour', seconds = Infinity, sampleRate = 48000, preroll = 8, overlap = 3 } = {}) {
  const app = window.cathedral, { settings, pendulums } = app;
  const shots = shotsOf(sequence, settings), loop = !!shots[0].loop, total = durationOf(shots);
  const duration = Math.min(total, seconds), frames = Math.round(duration * sampleRate), lead = Math.round(preroll * sampleRate);
  const seamless = loop && duration === total, tail = seamless ? Math.round(overlap * sampleRate) : 0;
  const previous = { earth: settings.earth, time: app.time };
  if (shots[0].earth) settings.earth = shots[0].earth;
  const context = new OfflineAudioContext(2, lead + frames + tail, sampleRate);
  const soundscape = createSoundscape(), camera = new PerspectiveCamera(), pose = { position: camera.position.clone(), look: camera.position.clone() };
  soundscape.start(context, pendulums.length); soundscape.setEnabled(true);
  const halfSwing = () => pendulums[0].state.period / 2;
  let lastShot = null;
  // The frame at video time `time` (wrapped round the loop), heard at `at`.
  const hear = (time, at) => {
    const t = ((time % total) + total) % total, shot = shotAt(t, shots), clock = pendulumTimeAt(t, shots);
    for (const p of pendulums) p.update(clock);
    poseAt(t, pose, shots); camera.position.copy(pose.position); camera.lookAt(pose.look); camera.updateMatrixWorld();
    const cut = shot !== lastShot && lastShot !== null; lastShot = shot;
    soundscape.update(camera, loop ? clock : time, halfSwing(), pendulums.map(p => p.ball.position), at, cut);
  };
  // Updates at every frame, the preroll's included.
  const steps = Math.round((preroll + duration + tail / sampleRate) * FPS);
  hear(-preroll, 0);
  for (let i = 1; i < steps; i++) {
    const at = i / FPS;
    context.suspend(at).then(() => { hear(at - preroll, at); context.resume(); });
  }
  let buffer;
  try { buffer = await context.startRendering(); }
  finally { settings.earth = previous.earth; app.time = previous.time; for (const p of pendulums) p.update(previous.time); }

  const wav = new ArrayBuffer(44 + frames * 8), view = new DataView(wav);
  const text = (at, value) => { for (let i = 0; i < value.length; i++) view.setUint8(at + i, value.charCodeAt(i)); };
  text(0, 'RIFF'); view.setUint32(4, wav.byteLength - 8, true); text(8, 'WAVE'); text(12, 'fmt ');
  view.setUint32(16, 16, true); view.setUint16(20, 3, true); view.setUint16(22, 2, true);
  view.setUint32(24, sampleRate, true); view.setUint32(28, sampleRate * 8, true);
  view.setUint16(32, 8, true); view.setUint16(34, 32, true); text(36, 'data'); view.setUint32(40, frames * 8, true);
  const left = buffer.getChannelData(0), right = buffer.getChannelData(1);
  const ease = x => { const t = Math.max(0, Math.min(1, x)); return t * t * (3 - 2 * t); };
  let peak = 0, energy = 0;
  for (let i = 0; i < frames; i++) {
    let a, b;
    if (seamless && i < tail) {
      // Equal power: the two renderings are about as alike as unrelated sounds.
      const w = i / tail * Math.PI / 2, now = Math.sin(w), next = Math.cos(w);
      a = left[lead + i] * now + left[lead + frames + i] * next; b = right[lead + i] * now + right[lead + frames + i] * next;
    } else {
      const envelope = loop ? 1 : ease(i / (sampleRate * .8)) * ease((frames - 1 - i) / (sampleRate * 2.5));
      a = left[lead + i] * envelope; b = right[lead + i] * envelope;
    }
    if (!Number.isFinite(a) || !Number.isFinite(b)) throw new Error('Non-finite soundtrack sample');
    peak = Math.max(peak, Math.abs(a), Math.abs(b)); energy += (a * a + b * b) * .5;
    view.setFloat32(44 + i * 8, a, true); view.setFloat32(48 + i * 8, b, true);
  }
  return { blob: new Blob([wav], { type: 'audio/wav' }), report: { sequence, duration, sampleRate, channels: 2, preroll, loop, seamless, overlap: tail / sampleRate, peak, rms: Math.sqrt(energy / frames) } };
}
