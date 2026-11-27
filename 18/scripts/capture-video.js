import { FPS, SIZE, RENDER_SIZE, FOV, shotsOf, durationOf, shotAt, pendulumTimeAt, poseAt } from './capture-sequence.js';
import { Vector2 } from 'three/webgpu';

const nextFrame = () => new Promise(requestAnimationFrame);
const LABEL = 'rgba(230, 220, 203, .72)'; // style.css --label

// Records a cut of the tour (capture-sequence.js, `sequence`) once the light is
// baked: every frame sets the pendulums and the camera to that moment of the
// tour exactly, renders it supersampled and copies it down to 1024² with the
// page's labels, and encoder backpressure keeps every frame however long a
// render takes. Nothing that would start a new bake changes.
export function createCaptureSession({ renderSize = RENDER_SIZE, overlays = true, sequence = 'long' } = {}) {
  const app = window.cathedral;
  if (!app || !document.querySelector('#status').hidden) throw new Error('Wait for Pendulum to load');
  if (app.bake.state !== 'done') throw new Error('Wait for the light bake to finish');
  if (innerWidth !== SIZE || innerHeight !== SIZE || devicePixelRatio !== 1) throw new Error('Use a 1024 × 1024 viewport at scale 1');
  if (!Number.isInteger(renderSize) || renderSize < SIZE || renderSize > 2048) throw new RangeError('Render size must be 1024–2048');
  const { renderer, camera, settings, viewer } = app, source = renderer.domElement;
  const shots = shotsOf(sequence, settings);
  const previous = { earth: settings.earth, paused: settings.paused, manual: app.manual, time: app.time, update: viewer.update, fov: camera.fov, aspect: camera.aspect,
    ratio: renderer.getPixelRatio(), size: renderer.getSize(new Vector2()), hidden: document.body.classList.contains('ui-hidden'), canvasStyle: source.style.cssText };
  const canvas = document.createElement('canvas'); canvas.width = canvas.height = SIZE;
  const ctx = canvas.getContext('2d', { alpha: false }); ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = 'high';
  const input = new AbortController();
  for (const type of ['keydown', 'keyup', 'pointerdown', 'pointermove', 'pointerup', 'wheel']) window.addEventListener(type, event => {
    event.preventDefault(); event.stopImmediatePropagation();
  }, { capture: true, passive: false, signal: input.signal });
  app.manual = true; settings.paused = true;
  // A looping cut sets the earth's spin it was timed for (capture-sequence.js).
  if (shots[0].earth) settings.earth = shots[0].earth;
  // The camera is placed here, not by the viewer.
  const pose = { position: camera.position.clone(), look: camera.position.clone() };
  viewer.update = () => {};
  renderer.setPixelRatio(renderSize / SIZE); renderer.setSize(SIZE, SIZE, false);
  camera.aspect = 1; camera.fov = FOV; camera.updateProjectionMatrix();
  document.body.classList.add('ui-hidden'); source.style.pointerEvents = 'none';

  function place(time) {
    app.time = pendulumTimeAt(time, shots);
    poseAt(time, pose, shots);
    camera.position.copy(pose.position); camera.lookAt(pose.look);
    app.advance(0);
  }
  function snapshot() {
    // Copy before WebGPU's presentation texture is released by the browser.
    ctx.drawImage(source, 0, 0, SIZE, SIZE);
    if (!overlays) return;
    ctx.save(); ctx.font = '15px ui-monospace, SFMono-Regular, Menlo, monospace'; ctx.letterSpacing = '2.4px';
    ctx.textBaseline = 'middle'; ctx.fillStyle = LABEL;
    ctx.fillText('CODEVEMBER 2026 / 18 / PENDULUM', 28, 32);
    ctx.textAlign = 'right'; ctx.font = '14px ui-monospace, SFMono-Regular, Menlo, monospace'; ctx.letterSpacing = '2.2px';
    ctx.fillText('SETTINGS', SIZE - 28, 32); ctx.restore();
  }
  let nextIndex = 0, restored = false;
  const events = [];
  return { app, canvas, events, renderSize, overlays, shots, sequence,
    async still(time) {
      // A frame for review, at any time.
      place(time); await nextFrame(); app.render(); snapshot();
      return { time, tour: app.time, position: camera.position.toArray() };
    },
    async warmup(frames = 8) {
      place(0);
      for (let i = 0; i < frames; i++) { await nextFrame(); app.render(); }
      if (app.bake.state !== 'done') throw new Error('A bake started during the warm-up');
    },
    async step(frame) {
      if (frame !== nextIndex) throw new Error(`Expected frame ${nextIndex}, got ${frame}`);
      if (innerWidth !== SIZE || innerHeight !== SIZE) throw new Error('Viewport resized during capture');
      const time = frame / FPS, shot = shotAt(time, shots);
      place(time);
      if (frame === shot.startFrame) events.push({ frame, name: shot.name, tourTime: app.time, position: camera.position.toArray() });
      await nextFrame(); app.render(); snapshot();
      nextIndex++;
    },
    async restore() {
      if (restored) return; restored = true; input.abort();
      viewer.update = previous.update; settings.paused = previous.paused; settings.earth = previous.earth; app.time = previous.time;
      renderer.setPixelRatio(previous.ratio); renderer.setSize(previous.size.x, previous.size.y, false);
      camera.fov = previous.fov; camera.aspect = previous.aspect; camera.updateProjectionMatrix();
      source.style.cssText = previous.canvasStyle; document.body.classList.toggle('ui-hidden', previous.hidden);
      await nextFrame(); app.render(); app.manual = previous.manual;
    }
  };
}

export async function captureVideo({ receiver = 'http://127.0.0.1:8038', ...options } = {}) {
  if (['preparing', 'capturing', 'encoding'].includes(window.captureProgress?.status)) throw new Error('Capture already running');
  const state = window.captureProgress = { status: 'preparing', frame: 0, totalFrames: 0, started: performance.now(), cancelled: false, cancel() { this.cancelled = true; } };
  let session, duration, totalFrames;
  try {
    session = createCaptureSession(options);
    duration = durationOf(session.shots); totalFrames = state.totalFrames = Math.round(duration * FPS);
    if (Math.abs(totalFrames / FPS - duration) > 1e-8) throw new RangeError('The sequence does not end on a whole frame');
  } catch (error) { state.status = 'failed'; state.error = error.message; if (session) await session.restore(); throw error; }
  const device = session.app.renderer.backend.device;
  const worker = new Worker(new URL('./capture-frame-worker.js', import.meta.url), { type: 'module' });
  const upload = async frame => {
    const bitmap = await createImageBitmap(session.canvas);
    return new Promise((resolve, reject) => {
      worker.onmessage = ({ data }) => data.error ? reject(new Error(data.error)) : resolve(data.receipt);
      worker.onerror = event => reject(new Error(event.message));
      worker.postMessage({ bitmap, frame, receiver }, [bitmap]);
    });
  };
  const post = async (path, body) => {
    const response = await fetch(receiver + path, { method: 'POST', body, signal: AbortSignal.timeout(120000) });
    const result = await response.json(); if (!response.ok) throw new Error(result.error || `Capture receiver ${response.status}`); return result;
  };
  let started = false, scope = false;
  try {
    device.pushErrorScope('validation'); scope = true; await session.warmup();
    const { settings, post: grade } = session.app;
    await post('/start', JSON.stringify({ fps: FPS, totalFrames, width: SIZE, height: SIZE, renderSize: session.renderSize, duration, fov: FOV,
      sequence: session.sequence, shots: session.shots, overlays: session.overlays, audio: 'none', display: 'SDR video',
      grading: Object.fromEntries(Object.entries(grade.grading).map(([k, v]) => [k, v.value])), exposure: grade.exposure.value,
      pendulums: { radius: settings.radius, height: settings.height, amplitude: settings.amplitude, earth: settings.earth },
      method: `Light baked before recording, ${session.shots.length} tour shots at the tour's pace, supersampled render, ordered lossless PNG frames with encoder backpressure` }));
    started = true; state.status = 'capturing';
    for (let frame = 0; frame < totalFrames; frame++) {
      if (state.cancelled) throw new Error('Capture cancelled');
      await session.step(frame); const receipt = await upload(frame);
      if (receipt.frame !== frame) throw new Error('Out-of-order frame receipt'); state.frame = frame + 1;
    }
    const validation = await device.popErrorScope(); scope = false; if (validation) throw new Error(validation.message);
    if (session.app.bake.state !== 'done') throw new Error('A bake started during the capture');
    state.status = 'encoding';
    state.result = await post('/finish', JSON.stringify({ elapsedSeconds: (performance.now() - state.started) / 1000, events: session.events }));
    state.status = 'complete'; return state.result;
  } catch (error) { state.status = state.cancelled ? 'cancelled' : 'failed'; state.error = error.message; if (started) await post('/abort', '').catch(() => {}); throw error; }
  finally { worker.terminate(); try { if (scope) await device.popErrorScope(); } finally { await session.restore(); } }
}
