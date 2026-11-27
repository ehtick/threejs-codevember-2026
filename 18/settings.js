import GUI from 'three/addons/libs/lil-gui.module.min.js';

export function createSettings(reducedMotion) {
  return {
    paused: reducedMotion, tour: true, sound: true,
    // Pendulum
    radius: 1, height: .2, amplitude: 5, earth: 2000,
    // Light: the sky and sun through the windows (the bounce light baked
    // into the vertices, bakeRays a point in its final pass)
    daylight: 1, sun: 1, sunElevation: 24, sunAzimuth: 189,
    weathering: 1, grisaille: .7, glass: 1, sunShadowSize: 8192,
    // GTAO, and the view of the baked light alone (&view=light)
    ao: true, aoRadius: 1.5, aoSamples: 16, aoResolution: .5, bakedLight: false,
    bakeRays: 16,
    reflections: true, reflectionScale: 1, probe: 1,
    // The camera's exposure (EV100), and the grade
    ev100: 9.5,
    saturation: 1.5, contrast: 1.5, cool: 0, vignette: 2, bloom: .15
  };
}

const HDR_PEAK_HELP = 'Highlight ceiling relative to SDR white. Your browser adapts this to the display.';

export function createSettingsPanel(settings, actions, performanceInfo, displayOutput = null) {
  const gui = new GUI({ title: 'Settings', width: 250 });
  gui.add(settings, 'paused').name('Paused').listen();
  gui.add(settings, 'sound').name('Sound').listen().onChange(actions.sound);

  const bob = gui.addFolder('Pendulum');
  bob.add(settings, 'radius', .15, 1.2, .01).name('Ball radius (m)');
  bob.add(settings, 'height', .2, 12, .1).name('Lowest gap (m)');
  bob.add(settings, 'amplitude', 0, 26, .1).name('Half swing (m)');
  bob.add(settings, 'earth', 0, 2500, 1).decimals(0).name('Earth spin ×');
  bob.close();

  // Changing what the bake sees starts a new bake (the vertices take the new
  // light as it comes in). The sun is lit live as it is dragged, and bakes
  // once it has been still for a moment.
  const light = gui.addFolder('Light');
  light.add(settings, 'daylight', 0, 2, .01).name('Daylight').onChange(actions.sunMoved);
  light.add(settings, 'sun', 0, 2, .01).name('Sun (0: overcast)').onChange(actions.sunMoved);
  light.add(settings, 'sunElevation', 5, 85, 1).name('Sun elevation (°)').onChange(actions.sunMoved);
  light.add(settings, 'sunAzimuth', 0, 360, 1).name('Sun azimuth (°)').onChange(actions.sunMoved);
  light.add(settings, 'sunShadowSize', [2048, 4096, 8192]).name('Sun shadow map').onChange(actions.sunView);
  light.add(settings, 'ao').name('Ambient occlusion (GTAO)');
  light.add(settings, 'aoRadius', .1, 4, .05).name('AO radius (m)');
  light.add(settings, 'aoSamples', [8, 16, 32]).name('AO samples');
  light.add(settings, 'aoResolution', { Half: .5, Full: 1 }).name('AO resolution');
  light.add(settings, 'bakeRays', [1, 2, 4, 8, 16, 32, 64, 128, 256]).name('Rays per point').onFinishChange(actions.bake);
  light.add(performanceInfo, 'bake').name('Bake').listen().disable();
  light.add(performanceInfo, 'glass').name('Glass').listen().disable();
  light.add(settings, 'bakedLight').name('Show only baked light');
  light.add(settings, 'probe', 0, 2, .01).name('Probe reflections');
  light.add(settings, 'reflections').name('Floor reflections');
  light.add(settings, 'reflectionScale', [.25, .5, 1]).name('Reflection resolution');
  light.close();

  const look = gui.addFolder('Materials');
  look.add(settings, 'weathering', 0, 1, .01).name('Weathering').onFinishChange(actions.bake);
  look.add(settings, 'grisaille', 0, 1, .01).name('Grisaille glass').onFinishChange(actions.bake);
  look.add(settings, 'glass', 0, 1, .01).name('Glass brightness');
  look.close();

  const grading = gui.addFolder('Colour grading');
  grading.add(settings, 'ev100', 4, 16, .05).name('Exposure (EV100)').listen();
  grading.add(settings, 'saturation', 0, 2, .01).name('Saturation');
  grading.add(settings, 'cool', 0, 1, .01).name('Cool cast');
  grading.add(settings, 'contrast', .5, 1.5, .01).name('Contrast');
  grading.add(settings, 'bloom', 0, .6, .01).name('Bloom');
  grading.add(settings, 'vignette', 0, 2, .01).name('Vignette');
  grading.close();

  if (displayOutput) {
    const display = gui.addFolder('Display');
    const output = {
      get mode() { return displayOutput.mode; }, set mode(value) { displayOutput.setMode(value); },
      get peak() { return displayOutput.peak; }, set peak(value) { displayOutput.setPeak(value); },
      get status() { return displayOutput.active ? 'HDR' : 'SDR'; }
    };
    display.add(output, 'mode', { Automatic: 'auto', SDR: 'sdr' }).name('Display');
    const peak = display.add(output, 'peak', 1, 8, .1).name('HDR peak');
    peak.domElement.title = HDR_PEAK_HELP;
    display.add(output, 'status').name('Output').disable();
    displayOutput.onChange(() => {
      for (const controller of display.controllers) controller.updateDisplay();
      peak.enable(displayOutput.active);
    });
    display.close();
  }

  const rendering = gui.addFolder('Rendering');
  rendering.add(performanceInfo, 'fps').name('Frames / second').listen().disable();
  rendering.add(performanceInfo, 'triangles').name('Triangles').disable();
  rendering.close();
  gui.close();
  gui.onChange(actions.changed);
  return { gui };
}
