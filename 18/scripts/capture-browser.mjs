// Records the video in a Chrome started with --remote-debugging-port (9226 by
// default) and showing http://localhost:8018/, with the receiver
// (capture-server.py) listening. Each call opens its own short connection
// with a timeout: one long-lived connection stalled silently on long jobs.
// So the page is brought to 1024 × 1024 by sizing the window (a viewport
// emulation would end with the connection that set it).
//   node scripts/capture-browser.mjs [port] [receiver] [sequence: long | short]
import { setTimeout as delay } from 'node:timers/promises';

const port = Number(process.argv[2] || 9226), receiver = process.argv[3] || 'http://127.0.0.1:8038', sequence = process.argv[4] || 'long';

// The page, waiting up to a minute for a browser that is still starting.
async function findPage() {
  for (let attempt = 0; ; attempt++) {
    try {
      const pages = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
      const page = pages.find(p => p.type === 'page' && p.url.startsWith('http://localhost:8018/'));
      if (page) return page;
      if (attempt >= 30) throw new Error('Open http://localhost:8018/ in the recording browser first');
    } catch (error) {
      if (attempt >= 30) throw error;
    }
    await delay(2000);
  }
}
async function call(method, params = {}, timeout = 30000, browser = false) {
  const url = browser ? (await (await fetch(`http://127.0.0.1:${port}/json/version`)).json()).webSocketDebuggerUrl : (await findPage()).webSocketDebuggerUrl;
  const socket = new WebSocket(url);
  try {
    await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = () => reject(new Error('Could not connect to the page')); });
    return await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`${method} timed out`)), timeout);
      socket.onmessage = ({ data }) => {
        const message = JSON.parse(data);
        if (message.id !== 1) return;
        clearTimeout(timer);
        message.error ? reject(new Error(message.error.message)) : resolve(message.result);
      };
      socket.send(JSON.stringify({ id: 1, method, params }));
    });
  } finally { socket.close(); }
}
async function evaluate(expression, timeout) {
  for (let attempt = 0; ; attempt++) {
    try {
      const result = await call('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }, timeout);
      if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
      return result.result.value;
    } catch (error) {
      if (attempt >= 3 || !/timed out|connect/.test(error.message)) throw error;
      await delay(2000);
    }
  }
}

// The window's size less the page's is its frame; add that to 1024².
for (let attempt = 0; ; attempt++) {
  const size = await evaluate('({ w: innerWidth, h: innerHeight, ow: outerWidth, oh: outerHeight, dpr: devicePixelRatio })');
  if (size.w === 1024 && size.h === 1024 && size.dpr === 1) break;
  if (attempt === 3 || size.dpr !== 1) throw new Error(`Could not size the page to 1024 × 1024 at scale 1: ${JSON.stringify(size)}`);
  const { windowId } = await call('Browser.getWindowForTarget', { targetId: (await findPage()).id }, 30000, true);
  await call('Browser.setWindowBounds', { windowId, bounds: { width: 1024 + size.ow - size.w, height: 1024 + size.oh - size.h } }, 30000, true);
  await delay(1000);
}
// The light bake first: the capture refuses to start without it.
for (;;) {
  const ready = await evaluate(`({ loaded: !!window.cathedral && document.querySelector('#status').hidden, bake: window.cathedral?.bake.state, progress: window.cathedral?.bake.progress })`);
  console.log(JSON.stringify(ready));
  if (ready.loaded && ready.bake === 'done') break;
  await delay(5000);
}
await evaluate(`(async () => { window.capturePromise = (await import('./scripts/capture-video.js')).captureVideo({ receiver: ${JSON.stringify(receiver)}, sequence: ${JSON.stringify(sequence)} }); capturePromise.catch(console.error); return true; })()`);
for (;;) {
  await delay(5000);
  const progress = await evaluate('({ status: captureProgress.status, frame: captureProgress.frame, total: captureProgress.totalFrames, error: captureProgress.error, result: captureProgress.result })');
  console.log(JSON.stringify(progress));
  if (progress.status === 'complete') break;
  if (['failed', 'cancelled'].includes(progress.status)) throw new Error(progress.error);
}
