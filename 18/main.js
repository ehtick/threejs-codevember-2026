import { Box3, Color, CubeCamera, CubeRenderTarget, DoubleSide, FrontSide, HalfFloatType, Mesh, MeshBasicNodeMaterial, NoToneMapping, PerspectiveCamera, PMREMGenerator, Scene, Vector3 } from 'three/webgpu';
import { createDisplayOutput, createDisplayRenderer } from './display-output.js';
import { buildCathedral, pendulumAnchor, crossingAnchor, derived, NAVE, M, BOUNDS } from './cathedral.js';
import { createStone, createFloor, createGlass, stainedGlass, createOak, createBrass, glassGlow, probe, withProbe, floorReflection, weathering, stoneAlbedo, grisailleGlass } from './materials.js';
import { reflector } from 'three/tsl';
import { bakeNoiseVolume } from './noise-volume.js';
import { createPendulum, CROSSING_SWING, loopTiming } from './pendulum.js';
import { createPostProcessing } from './post-processing.js';
import { createViewer, TOUR_PERIOD } from './viewer.js';
import { createSettings, createSettingsPanel } from './settings.js';
import { createFurnishings } from './furnishings.js';
import { createVertexBake, BAKE_SCALE } from './vertexbake.js';
import { createSoundscape } from './soundscape.js';
import { createSky, createSunTint, sunDirection } from './sky.js';

const nextFrame = () => new Promise(requestAnimationFrame);
// The grey of the surfaces in the view of the baked light alone (&view=light).
const BAKED_GREY = .2;
// How long the sun has to be still before the bake starts again, in ms.
const BAKE_DELAY = 300;
// How the light is made: the sun lit live, the bounce light baked into the
// vertices (vertexbake.js; &edge= the longest edge in metres, &view=light to
// watch it come in), GTAO darkening the corners (settings.ao).
const params = new URLSearchParams(location.search);

export async function startExperiment() {
  const canvas = document.querySelector('canvas'), status = document.querySelector('#status');
  // The loading text in the corner, and the line under it, always shown,
  // filling with `progress` (0 to 1; left as it is when not given).
  const statusText = status.querySelector('.text'), statusLine = status.querySelector('.line');
  const showStatus = (text, progress = null) => {
    status.hidden = false;
    statusText.textContent = text;
    if (progress !== null) statusLine.style.setProperty('--progress', progress);
  };
  if (!navigator.gpu) throw new Error('This experiment needs a WebGPU-capable browser.');
  // The bake's BVH of the whole building (1.5 M triangles once subdivided,
  // 32 bytes a vertex) is bound as one storage buffer of about 140 MB, past
  // WebGPU's default limit of 128 MB: ask for what the adapter allows, up
  // to 1 GB, and at least 256 MB.
  const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
  const MB = 1024 ** 2, limit = name => Math.min(1024 * MB, adapter?.limits[name] ?? 0);
  const requiredLimits = {};
  for (const name of ['maxStorageBufferBindingSize', 'maxBufferSize']) if (limit(name) > 128 * MB) requiredLimits[name] = limit(name);
  if (limit('maxStorageBufferBindingSize') < 256 * MB || limit('maxBufferSize') < 256 * MB) throw new Error('This experiment needs a GPU that allows 256 MB buffers.');
  const renderer = await createDisplayRenderer({ canvas, antialias: false, powerPreference: 'high-performance', requiredLimits });
  const displayOutput = createDisplayOutput(renderer);
  window.addEventListener('pagehide', () => displayOutput.dispose(), { once: true });
  renderer.toneMapping = NoToneMapping;

  const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const settings = createSettings(reducedMotion);
  // The tour and the pendulums come round together (pendulum.js): the
  // earth's spin a few percent off its setting, the tour a little off its
  // pace, so that left alone the page loops every few minutes.
  const loop = loopTiming(TOUR_PERIOD, settings);
  settings.earth = loop.earth;
  const scene = new Scene();
  scene.background = new Color(0);
  const camera = new PerspectiveCamera(45, innerWidth / innerHeight, .1, 140);

  await nextFrame();
  // The procedural materials read a baked noise volume (noise-volume.js).
  bakeNoiseVolume(renderer);
  const parts = buildCathedral(), anchor = pendulumAnchor();
  const brass = withProbe(createBrass());
  // The floor mirrors the nave: a ReflectorNode renders the scene from the
  // camera mirrored in the floor plane (clipped at it) into a target with
  // mipmaps, read by the floor material (materials.js). It updates once a
  // frame, for the main camera; the reflection probe sees a copy of the
  // floor without it (`plainFloor`), or each of its six faces would render
  // the whole nave once more for its reflection.
  // The mirror's plane sits 2 mm below the floor, so that the undersides of
  // what stands on it (benches, bases, steps) are drawn, unlit, rather than
  // cut at the clipping plane: behind each foot the mirror otherwise sees up
  // through the floor into the stone, and the floor's blur, reading there,
  // drew a band of bright speckles along every bench.
  const reflection = reflector({ resolutionScale: settings.reflectionScale, generateMipmaps: true, bounces: false });
  reflection.target.rotateX(-Math.PI / 2);
  reflection.target.position.y = -.002;
  reflection.target.name = 'Floor mirror';
  scene.add(reflection.target);
  const mirror = reflection.reflector, mirrorUpdate = mirror.updateBefore.bind(mirror);
  mirror.updateBefore = frame => settings.reflections ? mirrorUpdate(frame) : undefined;
  // The sky (sky.js), drawn into a cube map: the bake's daylight, and what
  // the glass glows with.
  const sky = createSky(renderer, settings);
  const materials = { stone: createStone(), floor: createFloor(anchor, reflection), plainFloor: createFloor(anchor), glass: createGlass(glassGlow, sky.texture), planks: createOak('x'), panels: createOak('y'), brass };
  const add = (geometry, material, name) => {
    const mesh = new Mesh(geometry, material);
    mesh.name = name;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    scene.add(mesh);
    return mesh;
  };
  let floor;
  const plainFloor = render => { const shown = floor.material; if (shown === materials.floor) floor.material = materials.plainFloor; render(); floor.material = shown; };
  const baked = [
    ...parts.stone.map((g, i) => add(g, materials.stone, `Stone ${i}`)),
    floor = add(parts.floor, materials.floor, 'Floor'),
    add(parts.planks, materials.planks, 'Oak'), add(parts.panels, materials.panels, 'Oak panels')
  ];
  const glass = add(parts.glass, materials.glass, 'Glass');
  // The glass glows with the sky behind it (its transmission is in
  // materials.js), as bright as the light it lets onto the floor at
  // settings.glass 1; lower keeps the colour of the brightest panes, which
  // burn out to white at the interior's exposure.
  const updateGlass = () => { glassGlow.value = sky.intensity(settings.glass); };
  updateGlass();

  const furnishings = createFurnishings({ stone: materials.stone, brass, oak: materials.planks, oakPanels: materials.panels });
  scene.add(furnishings.group);
  baked.push(...furnishings.baked);
  // The bake subdivides the meshes it lights, before anything else sees
  // their geometry.
  const bake = createVertexBake(renderer, {
    scene, meshes: baked, stage, settings, maxEdge: +(params.get('edge') ?? 2), points: +(params.get('points') ?? 1), iterations: +(params.get('iterations') ?? 16), smooth: +(params.get('smooth') ?? .15),
    onDone({ seconds, stats }) {
      captureProbe();
      performanceInfo.bake = `${seconds.toFixed(1)} s, ${stats.records.toLocaleString()} vertices`;
      status.hidden = true;
    }
  });
  // Two: over the labyrinth in the nave, and in the crossing between the
  // transepts' portals, a quarter of a swing ahead of the first.
  const pendulum = createPendulum(anchor, settings);
  const crossing = createPendulum(crossingAnchor(), settings, CROSSING_SWING);
  const pendulums = [pendulum, crossing];
  const balls = pendulums.map(({ ball }) => ball.position);
  for (const { group } of pendulums) scene.add(group);
  const triangles = scene.children.concat(furnishings.group.children).reduce((sum, o) => sum + (o.isMesh && !o.isInstancedMesh ? o.geometry.index.count / 3 : 0), 0);

  // The reflection probe: a cube map of the baked nave from the middle of
  // the floor, prefiltered by roughness, box-projected onto the building's
  // inside (materials.js). Recaptured whenever a bake finishes. Objects the
  // bake does not light (glass, brass) also take their ambient light from
  // it, and the pendulum's ball mirrors it.
  const probeTarget = new CubeRenderTarget(256, { type: HalfFloatType });
  const probeCamera = new CubeCamera(.1, 140, probeTarget);
  probeCamera.position.set(0, 3, derived.centre(NAVE.pendulumBay));
  // The box is the nave with its aisles, where the reflections matter most.
  const pmrem = new PMREMGenerator(renderer);
  const prefiltered = pmrem.fromCubemap(probeTarget.texture);
  probe.texture = prefiltered.texture;
  probe.centre.value.copy(probeCamera.position);
  probe.min.value.set(-derived.outerFace, 0, derived.z0);
  probe.max.value.set(derived.outerFace, derived.crown, derived.z1 + 2 * M);
  probe.intensity.value = settings.probe;
  scene.environment = prefiltered.texture;
  function captureProbe() {
    const viewing = settings.bakedLight;
    settings.bakedLight = false; showBakedLight();
    for (const { group } of pendulums) group.visible = false;
    plainFloor(() => probeCamera.update(renderer, scene));
    for (const { group } of pendulums) group.visible = true;
    settings.bakedLight = viewing; showBakedLight();
    pmrem.fromCubemap(probeTarget.texture, prefiltered);
  }

  // The bake (vertexbake.js) feeds the diffuse light of the stone, floor,
  // pews and gilding. Baked surfaces take only specular light from the
  // probe; the floor its planar mirror instead.
  const performanceInfo = { fps: '—', triangles: Math.round(triangles).toLocaleString(), bake: '—', glass: '—' };
  // The sun, lit live: a static shadow map of everything that stands still,
  // coloured by the glass it passes (sky.js, createSunTint).
  renderer.shadowMap.enabled = true;
  // Both sides of everything go into the shadow map. By default three draws
  // only the faces turned from the light, so a wall's depth there was its
  // inside face, the very surface a bench or a colonnette touches: in such
  // corners the receiver and the caster were at one depth and the sun leaked
  // through in dashed lines.
  for (const mesh of [...baked, ...furnishings.solid]) { mesh.castShadow = mesh.receiveShadow = true; mesh.material.shadowSide = DoubleSide; }
  furnishings.group.traverse(object => { if (object.isMesh) object.receiveShadow = true; });
  const tint = createSunTint(glass, stainedGlass);
  tint.renderGlass(renderer);
  sky.sun.colorNode = sky.radiance.mul(tint.node);
  sky.sun.castShadow = true;
  Object.assign(sky.sun.shadow, { bias: -.0002, normalBias: .05, autoUpdate: false });
  // Each lighting setup (the view's, the floor mirror's nested one, the
  // reflection probe's) keeps its own copy of the sun's shadow map, but
  // three's flag to re-render them is one: the first to render clears it
  // for the rest. Hold it up for whole frames instead, then let the maps
  // stand (or the ball's six cube faces would each redraw the map).
  let shadowFrames = 0;
  Object.defineProperty(sky.sun.shadow, 'needsUpdate', {
    get: () => shadowFrames > 0,
    set: value => { if (value) shadowFrames = Math.max(shadowFrames, 2); }
  });
  scene.add(sky.group);
  // What the bake sees: everything that stands still, but not the ball or
  // the glass; the sky through the openings and the sun dimmed by what the
  // glass lets through on average (measured with each bake), at BAKE_SCALE.
  // In its own materials (the bake reads their colours), not the view of the
  // baked light. Undone by the returned function.
  let throughGlass = .35, measuredGrisaille = null;
  function stage() {
    const shown = [...pendulums.map(({ group }) => group), glass].filter(object => object.visible), viewing = settings.bakedLight;
    const background = scene.background, backgroundIntensity = scene.backgroundIntensity;
    for (const object of shown) object.visible = false;
    settings.bakedLight = false; showBakedLight();
    sky.setSun(BAKE_SCALE * throughGlass);
    tint.enabled.value = 0;
    scene.background = settings.daylight > 0 ? sky.texture : null;
    scene.backgroundIntensity = sky.intensity(BAKE_SCALE * throughGlass);
    return () => {
      scene.background = background;
      scene.backgroundIntensity = backgroundIntensity;
      sky.setSun(1);
      tint.enabled.value = 1;
      for (const object of shown) object.visible = true;
      settings.bakedLight = viewing; showBakedLight();
    };
  }
  const building = new Box3(new Vector3(...BOUNDS.min), new Vector3(...BOUNDS.max));
  for (const material of [materials.stone, materials.floor, materials.plainFloor, materials.planks, materials.panels]) material.lightMapNode = bake.node;
  for (const material of [materials.stone, materials.planks, materials.panels]) withProbe(material);
  // The baked light alone (&view=light, or the panel): the baked surfaces
  // drawn grey, lit by nothing else, to watch the vertices take their light.
  const bakedView = {
    front: bakedLightMaterial(bake.node, FrontSide), double: bakedLightMaterial(bake.node, DoubleSide),
    materials: new Map(baked.map(mesh => [mesh, mesh.material]))
  };
  settings.bakedLight = params.get('view') === 'light';
  function showBakedLight() {
    for (const [mesh, material] of bakedView.materials) mesh.material = !settings.bakedLight ? material : material.side === DoubleSide ? bakedView.double : bakedView.front;
  }
  showBakedLight();

  const viewer = createViewer(camera, canvas, { reducedMotion, plan: parts, tour: settings.tour, tourRate: loop.tourSpeed });
  let simTime = 0;

  // Always the display's native pixel ratio, only capped so the drawing
  // buffer fits the GPU's largest texture.
  function resize() {
    camera.aspect = innerWidth / innerHeight;
    camera.updateProjectionMatrix();
    const limit = renderer.backend.device.limits.maxTextureDimension2D / Math.max(innerWidth, innerHeight);
    renderer.setPixelRatio(Math.min(devicePixelRatio, limit));
    renderer.setSize(innerWidth, innerHeight);
    samples = []; windowStart = performance.now();
  }
  // Moving the window to a display with another pixel ratio.
  const watchPixelRatio = () => matchMedia(`(resolution: ${devicePixelRatio}dppx)`).addEventListener('change', () => { resize(); watchPixelRatio(); }, { once: true });
  watchPixelRatio();

  // The live sun's shadow camera, fitted round the building as seen from
  // the sun, and the colour the glass gives its light: rendered with each
  // bake (the sun may have moved; the building does not).
  const toSun = new Vector3(), corner = new Vector3(), low = new Vector3(), high = new Vector3();
  function fitSun() {
    const { sun } = sky, shadow = sun.shadow, cam = shadow.camera;
    sunDirection(settings, toSun);
    building.getCenter(sun.target.position);
    sun.position.copy(sun.target.position).addScaledVector(toSun, 200);
    sun.updateMatrixWorld(); sun.target.updateMatrixWorld();
    // As three places it: at the light, looking at the target.
    cam.position.copy(sun.position); cam.lookAt(sun.target.position); cam.updateMatrixWorld();
    low.setScalar(Infinity); high.setScalar(-Infinity);
    for (let i = 0; i < 8; i++) {
      corner.set(i & 1 ? building.max.x : building.min.x, i & 2 ? building.max.y : building.min.y, i & 4 ? building.max.z : building.min.z).applyMatrix4(cam.matrixWorldInverse);
      low.min(corner); high.max(corner);
    }
    Object.assign(cam, { left: low.x, right: high.x, bottom: low.y, top: high.y, near: Math.max(.5, -high.z - 1), far: -low.z + 1 });
    cam.updateProjectionMatrix();
    shadow.mapSize.setScalar(settings.sunShadowSize);
    shadow.needsUpdate = true;
    tint.render(renderer, cam);
  }
  const post = createPostProcessing(renderer, scene, camera, { settings, displayOutput });
  const metrics = { fps: 0, frameMs: 0, frames: 0, history: [] };
  let panel = null, samples = [], windowStart = performance.now(), last = 0, manual = false;

  // Each bake first measures the sky (its light at this elevation) and the
  // glass (what it lets through).
  async function startBake() {
    showStatus('Tracing the light…', 0);
    weathering.value = settings.weathering;
    stoneAlbedo(settings.weathering, materials.stone.color);
    for (const material of [materials.floor, materials.plainFloor]) material.color.setRGB(.38, .37, .35).lerp(new Color(.2, .2, .19), settings.weathering);
    // The glass only changes with the grisaille.
    const measured = Promise.all([sky.update(), measuredGrisaille === settings.grisaille ? throughGlass : tint.measureGlass(renderer)]);
    // sky.update() has aimed the sun at full strength already: its shadow
    // map and the map of the windows go with it now, not once the
    // measurements are back, or the frames drawn meanwhile (the first ones,
    // at load) have the sun through every wall and no glass in its way.
    fitSun();
    const [, glassLight] = await measured;
    throughGlass = glassLight; measuredGrisaille = settings.grisaille;
    performanceInfo.glass = `${Math.round(throughGlass * 100)}% through the glass`;
    updateGlass();
    bake.start();
  }
  function apply() {
    updateGlass();
    weathering.value = settings.weathering;
    // The grisaille changes what the glass lets through.
    if (grisailleGlass.value !== settings.grisaille) { grisailleGlass.value = settings.grisaille; tint.renderGlass(renderer); }
    mirror.resolutionScale = settings.reflectionScale;
    floorReflection.value = settings.reflections ? 1 : 0;
    probe.intensity.value = settings.probe;
    showBakedLight();
    post.apply();
  }
  // Sound (soundscape.js): built on the first click, tap or key press, as
  // browsers require; M or the panel turns it off and on.
  const soundscape = createSoundscape();
  soundscape.setEnabled(settings.sound);
  const listen = () => soundscape.start(undefined, pendulums.length);
  for (const type of ['pointerdown', 'keydown']) window.addEventListener(type, listen, { capture: true });
  panel = createSettingsPanel(settings, {
    sound: on => soundscape.setEnabled(on),
    bake: startBake,
    sunMoved,
    sunView: fitSun,
    changed: apply
  }, performanceInfo, displayOutput);
  resize();
  window.addEventListener('resize', resize);

  function advance(dt) {
    if (!settings.paused) simTime += dt;
    viewer.update(dt, !settings.paused);
    for (const p of pendulums) p.update(simTime);
  }
  // The sun dragged round (or dimmed): lit live at once (its direction,
  // light, sky, shadow map and the map of the windows, at most once a
  // frame), baked once it has been still for BAKE_DELAY.
  let aiming = false, bakeTimer = 0;
  function sunMoved() {
    aiming = true;
    clearTimeout(bakeTimer);
    bakeTimer = setTimeout(startBake, BAKE_DELAY);
  }
  function render() {
    if (aiming) { aiming = false; sky.aim(); updateGlass(); fitSun(); }
    if (bake.state === 'baking') {
      bake.step();
      // (Not on the step that finishes it: onDone has hidden the status.)
      if (bake.state === 'baking') showStatus(`Baking the light · ${bake.phase ? `${bake.phase} · ` : ''}${Math.floor(bake.progress * 100)}%`, bake.progress);
    }
    post.render();
    if (shadowFrames > 0) shadowFrames--;
    metrics.frames++;
  }

  window.addEventListener('keydown', e => {
    if (/INPUT|SELECT|TEXTAREA|BUTTON/.test(e.target.tagName) || e.metaKey || e.ctrlKey) return;
    if (e.code === 'Space') { e.preventDefault(); settings.paused = !settings.paused; }
    if (e.code === 'KeyR') viewer.reset();
    if (e.code === 'KeyH') document.body.classList.toggle('ui-hidden');
    if (e.code === 'KeyM') { settings.sound = !settings.sound; soundscape.setEnabled(settings.sound); }
  });
  document.addEventListener('visibilitychange', () => { last = 0; samples = []; if (document.hidden) soundscape.suspend(); else soundscape.resume(); });
  renderer.onDeviceLost = info => showStatus(`Graphics device lost: ${info.message}. Reload to restart.`);

  advance(0);
  scene.updateMatrixWorld(true);
  startBake();
  await nextFrame();

  // The tour's clock beside its key: where it is in the loop, m:ss.
  const tourClock = document.querySelector('#tour-time');
  let shownSecond = -1;
  function showTourTime() {
    const second = Math.floor(viewer.tourTime);
    if (!tourClock || second === shownSecond) return;
    shownSecond = second;
    tourClock.textContent = `${Math.floor(second / 60)}:${String(second % 60).padStart(2, '0')}`;
  }

  function frame(now) {
    requestAnimationFrame(frame);
    if (document.hidden || manual) { last = 0; return; }
    const raw = last ? (now - last) / 1000 : 1 / 60, dt = Math.min(raw, .1); last = now;
    advance(dt); render(); showTourTime();
    soundscape.update(camera, simTime, pendulum.state.period / 2, balls);
    if (raw > 0) samples.push(raw * 1000);
    if (now - windowStart > 2000 && samples.length > 10) {
      const mean = samples.reduce((a, b) => a + b, 0) / samples.length;
      metrics.frameMs = mean; metrics.fps = 1000 / mean;
      metrics.history.push({ time: simTime, fps: metrics.fps, ratio: renderer.getPixelRatio() }); if (metrics.history.length > 300) metrics.history.shift();
      performanceInfo.fps = `${metrics.fps.toFixed(1)} at ${renderer.getPixelRatio().toFixed(2)}×`;
      samples = []; windowStart = now;
    }
  }
  requestAnimationFrame(frame);

  const api = window.cathedral = {
    renderer, scene, camera, settings, post, pendulum, pendulums, soundscape, furnishings, viewer, materials, parts, bake, probe, captureProbe, mirror, metrics, displayOutput, advance, render, resize, apply, sky, tint,
    get time() { return simTime; }, set time(value) { simTime = value; },
    get manual() { return manual; }, set manual(value) { manual = !!value; last = 0; },
    gui: panel.gui,
    inspect() { return { fps: metrics.fps, frameMs: metrics.frameMs, viewport: [innerWidth, innerHeight], pixelRatio: renderer.getPixelRatio(), triangles, bake: bake.state, progress: bake.progress, adapter: renderer.backend.device.adapterInfo }; }
  };
  return api;
}

// Irradiance on a grey surface, unlit otherwise: its radiance, E · albedo / π.
function bakedLightMaterial(node, side) {
  const material = new MeshBasicNodeMaterial({ side });
  material.name = 'Baked light';
  material.colorNode = node.mul(BAKED_GREY / Math.PI);
  // A basic material still mixes in scene.environment.
  material.setupEnvironment = () => null;
  return material;
}
