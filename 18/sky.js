import { BufferGeometry, Color, CubeCamera, CubeRenderTarget, DirectionalLight, DoubleSide, Float32BufferAttribute, Group, HalfFloatType, LinearFilter, LinearMipmapLinearFilter, Matrix4, Mesh, MeshBasicNodeMaterial, NearestFilter, NoBlending, OrthographicCamera, RenderTarget, Scene, StorageBufferAttribute, UnsignedByteType, Vector3, Vector4 } from 'three/webgpu';
import { Fn, abs, attribute, cos, cubeTexture, dot, float, instanceIndex, int, max, mix, positionWorld, select, sin, step, storage, texture, uniform, uniformArray, uv, vec2, vec3, vec4 } from 'three/tsl';
import { potpack } from 'three/addons/libs/potpack.module.js';
import { SkyMesh } from 'three/addons/objects/SkyMesh.js';
import { kelvinToLinear } from './furnishings.js';

// Daylight, in physical units: radiance in cd/m², illuminance in lux, for a
// clear day at the sun's elevation (both vary with it).
//   sun   a directional light: the sun's light above the atmosphere (128,000
//         lux, a 5,778 K black body) dimmed along its path through the air
//         (sunlight()): Rayleigh scattering, aerosols and ozone, per channel,
//         over Kasten and Young's air mass. With the sun 35° up, 82,000 lux
//         at about 5,000 K; low, much less and redder.
//   sky   three's SkyMesh (Rayleigh and Mie scattering of a clear sky, a
//         little cloud), rendered into a cube map whenever the sun moves,
//         without its sun disc (the sun is the light). Its values are
//         relative, so they are scaled until the sky alone lights level
//         ground as a clear sky does at that elevation (Krochmann and
//         Seidl's fit, 12,500 lux with the sun 35° up): the cube is measured
//         on the GPU, its illuminance integrated over the upper hemisphere.
//         The bake sees it through the window openings (scene.background),
//         the glass glows with it.
// `elevation` and `azimuth` in degrees, the azimuth clockwise from north;
// the nave runs west to east along +z, so north is +x. settings.daylight
// and settings.sun scale the clear day (1: as it is).
const SOLAR = 128000, SOLAR_KELVIN = 5778;
// Effective wavelengths of the red, green and blue primaries (µm), and the
// clear day's air: Ångström's turbidity β (aerosols), α, ozone (cm).
const WAVELENGTHS = [.61, .55, .465], TURBIDITY = .06, ANGSTROM = 1.3, OZONE = .3, OZONE_ABSORPTION = [.12, .085, .01];
// Krochmann and Seidl: diffuse illuminance on level ground from a clear sky.
const skyIlluminance = elevation => (.8 + 15.5 * Math.sqrt(Math.max(0, Math.sin(elevation * Math.PI / 180)))) * 1000;

// The sun's light at normal incidence (lux) and its colour (unit luminance),
// at `elevation` degrees.
export function sunlight(elevation, color = new Color()) {
  const h = Math.max(0, elevation);
  const airMass = 1 / (Math.sin(h * Math.PI / 180) + .50572 * (h + 6.07995) ** -1.6364);
  kelvinToLinear(SOLAR_KELVIN, color);
  const transmitted = WAVELENGTHS.map((l, i) => Math.exp(-(.008735 * l ** -4.08 + TURBIDITY * l ** -ANGSTROM + OZONE * OZONE_ABSORPTION[i]) * airMass));
  color.setRGB(color.r * transmitted[0], color.g * transmitted[1], color.b * transmitted[2]);
  const luminance = .2126 * color.r + .7152 * color.g + .0722 * color.b;
  color.multiplyScalar(1 / luminance);
  return { illuminance: elevation > 0 ? SOLAR * luminance : 0, color };
}

export function sunDirection(settings, target = new Vector3()) {
  const elevation = settings.sunElevation * Math.PI / 180, azimuth = settings.sunAzimuth * Math.PI / 180;
  // North +x, east +z.
  return target.set(Math.cos(elevation) * Math.cos(azimuth), Math.sin(elevation), Math.cos(elevation) * Math.sin(azimuth));
}

// Directions spread evenly over the upper hemisphere, to measure the sky.
const SKY_SAMPLES = 4096;

export function createSky(renderer, settings) {
  const mesh = new SkyMesh();
  mesh.scale.setScalar(1000);
  mesh.showSunDisc.value = 0;
  mesh.cloudSpeed.value = 0;
  const sky = new Scene();
  sky.add(mesh);
  const target = new CubeRenderTarget(128, { type: HalfFloatType });
  target.texture.name = 'Sky';
  const camera = new CubeCamera(1, 2000, target);
  const sun = new DirectionalLight(0xffffff, 0);
  sun.name = 'Sun';
  const group = new Group();
  group.add(sun, sun.target);
  const toSun = new Vector3();
  // The sky's illuminance on level ground, in its own units: L cos θ at each
  // direction (uniform in solid angle), summed on the CPU.
  const measured = new StorageBufferAttribute(new Float32Array(SKY_SAMPLES), 1);
  const measure = Fn(() => {
    const i = float(instanceIndex), y = float(1).sub(i.add(.5).div(SKY_SAMPLES)), r = y.mul(y).oneMinus().max(0).sqrt(), phi = i.mul(Math.PI * (3 - Math.sqrt(5)));
    const radiance = cubeTexture(target.texture, vec3(r.mul(cos(phi)), y, r.mul(sin(phi))), float(0)).rgb;
    storage(measured, 'float', SKY_SAMPLES).element(instanceIndex).assign(dot(radiance, vec3(.2126, .7152, .0722)).mul(y));
  })().computeKernel([64]);
  let skyScale = 1;
  // The sun's colour times its intensity, for a light colour node (main.js).
  const radiance = uniform(new Color());
  const light = scale => {
    const { illuminance, color } = sunlight(settings.sunElevation, sun.color);
    sun.intensity = illuminance * settings.sun * settings.daylight * scale;
    sun.visible = sun.intensity > 0;
    radiance.value.copy(color).multiplyScalar(sun.intensity);
  };
  const aim = (scale = 1) => {
    sunDirection(settings, toSun);
    mesh.sunPosition.value.copy(toSun);
    camera.update(renderer, sky);
    sun.position.copy(toSun).multiplyScalar(100);
    light(scale);
  };
  return {
    texture: target.texture, target, sun, group, mesh, radiance,
    // The sky's radiance for scene.backgroundIntensity, times `scale`.
    intensity: (scale = 1) => skyScale * settings.daylight * scale,
    // Draws the sky for the sun where the settings put it and sets the sun
    // to `scale` of its light (placed 100 m towards it from the origin):
    // quick, for the sun as it is dragged round.
    aim,
    // The same, and measures the sky; resolves when its scale is known.
    async update(scale = 1) {
      aim(scale);
      renderer.compute(measure, SKY_SAMPLES);
      const values = new Float32Array(await renderer.getArrayBufferAsync(measured));
      const relative = values.reduce((sum, v) => sum + v, 0) * 2 * Math.PI / SKY_SAMPLES;
      skyScale = relative > 0 ? skyIlluminance(settings.sunElevation) / relative : 0;
      return skyScale;
    },
    // Only the sun's light, for a change of scale.
    setSun: (scale = 1) => light(scale)
  };
}

// The light through the glass. Lit live, the sun's colour is multiplied at
// every point by what the glass on its way lets through; whether the light
// gets there at all is for the shadow map of the stone to say (one map
// cannot do both: it keeps only the caster nearest the sun, most often a
// pane, and the piers behind it would cast nothing).
//   windows  a map of the glass seen from the sun (the sun's shadow camera)
//            holds which window each point's light comes through, its index
//            in two bytes. It only has to find the window: `size` texels
//            across the building is plenty at 2048 (some 7 cm, the narrowest
//            light a metre wide); a point looks at the four texels round
//            it, so one at the rim of a window still finds it.
//   glass    the stained glass (`pattern`, materials.js) drawn flat once per
//            shape of window (eleven), at GLASS_TEXEL in the window's own
//            metres, into one atlas with mipmaps, nothing outside each
//            window's outline; again when the grisaille changes.
// A point follows its ray towards the sun to its window's plane and reads
// the glass there, blurred as the sun's disc (half a degree across) blurs
// it: by the light's path from the glass times SUN_DISC, a mipmap level.
// The pieces and the lead come out sharp on a sill, a colour blur twenty
// metres away, as in the building.
// The bake hides the glass and dims the daylight through the openings by
// what the glass lets through on average (measureGlass()), over every
// window.
const GLASS_TEXEL = .01, GLASS_PAD = 32, SUN_DISC = .0093, GLASS_SAMPLES = 64;
export function createSunTint(glass, pattern, size = 2048) {
  const target = new RenderTarget(size, size, { type: UnsignedByteType, depthBuffer: true });
  target.texture.name = 'Windows seen from the sun';
  target.texture.minFilter = target.texture.magFilter = NearestFilter;
  const material = new MeshBasicNodeMaterial({ side: DoubleSide });
  const n = attribute('window', 'float').add(1), high = n.div(256).floor();
  material.colorNode = vec3(high.div(255), n.sub(high.mul(256)).div(255), 0);
  const scene = new Scene(), pane = new Mesh(glass.geometry, material);
  glass.updateWorldMatrix(true, false);
  pane.matrixAutoUpdate = false;
  pane.matrix.copy(glass.matrixWorld);
  scene.add(pane);

  // The shapes, each a rectangle of the atlas round its outline.
  const windows = glass.geometry.userData.windows, shapes = new Map();
  for (const { tag } of windows) {
    const key = tag.join();
    if (shapes.has(key)) continue;
    const [half, spring, rise, sill] = tag, rose = sill < 0;
    const x0 = -half, x1 = half, y0 = rose ? spring - half : sill, y1 = rose ? spring + half : spring + rise;
    shapes.set(key, { tag, x0, y0, w: Math.ceil((x1 - x0) / GLASS_TEXEL) + 2 * GLASS_PAD, h: Math.ceil((y1 - y0) / GLASS_TEXEL) + 2 * GLASS_PAD });
  }
  const packed = potpack([...shapes.values()]), W = packed.w, H = packed.h;
  const quads = { position: [], uv: [], tag: [], index: [] };
  for (const shape of shapes.values()) {
    // Atlas uv = offset + local × scale (v down the texture, y up the glass).
    shape.atlas = new Vector4((shape.x + GLASS_PAD - shape.x0 / GLASS_TEXEL) / W, (shape.y + shape.h - GLASS_PAD + shape.y0 / GLASS_TEXEL) / H, 1 / (GLASS_TEXEL * W), -1 / (GLASS_TEXEL * H));
    const a = shape.atlas, base = quads.position.length / 3;
    for (const [cx, cy] of [[0, 0], [1, 0], [1, 1], [0, 1]]) {
      const lx = shape.x0 + (cx * shape.w - GLASS_PAD) * GLASS_TEXEL, ly = shape.y0 + (cy * shape.h - GLASS_PAD) * GLASS_TEXEL;
      const u = a.x + lx * a.z, v = a.y + ly * a.w;
      quads.position.push(u * 2 - 1, 1 - v * 2, 0); quads.uv.push(lx, ly); quads.tag.push(...shape.tag);
    }
    quads.index.push(base, base + 1, base + 2, base, base + 2, base + 3);
  }
  const sheet = new BufferGeometry();
  sheet.setAttribute('position', new Float32BufferAttribute(quads.position, 3));
  sheet.setAttribute('uv', new Float32BufferAttribute(quads.uv, 2));
  sheet.setAttribute('tag', new Float32BufferAttribute(quads.tag, 4));
  sheet.setIndex(quads.index);
  // What each point lets through, nothing outside the outline (premultiplied
  // by it, so the blur of the mipmaps softens the outline too), and the
  // outline in alpha.
  const glassMaterial = new MeshBasicNodeMaterial({ side: DoubleSide, blending: NoBlending });
  const flatGlass = pattern(uv(), attribute('tag', 'vec4')), inside = step(0, flatGlass.edge);
  glassMaterial.colorNode = vec4(flatGlass.clear.min(1).mul(inside), inside);
  const flat = new Scene(), flatCamera = new OrthographicCamera(-1, 1, 1, -1, -1, 1);
  const sheetMesh = new Mesh(sheet, glassMaterial);
  sheetMesh.frustumCulled = false;
  flat.add(sheetMesh);
  const atlas = new RenderTarget(W, H, { type: UnsignedByteType, depthBuffer: false, generateMipmaps: true, minFilter: LinearMipmapLinearFilter, magFilter: LinearFilter });
  atlas.texture.name = 'Stained glass, flat';
  // Points over every shape (a grid in its rectangle, in the atlas), each
  // shape weighed by its area and how many windows have it.
  const counts = new Map();
  for (const { tag } of windows) counts.set(tag.join(), (counts.get(tag.join()) ?? 0) + 1);
  const samplePoints = [], weights = [];
  for (const [key, shape] of shapes) {
    const width = (shape.w - 2 * GLASS_PAD) * GLASS_TEXEL, height = (shape.h - 2 * GLASS_PAD) * GLASS_TEXEL;
    weights.push(counts.get(key) * width * height);
    for (let j = 0; j < GLASS_SAMPLES; j++) for (let i = 0; i < GLASS_SAMPLES; i++) {
      const lx = shape.x0 + (i + .5) / GLASS_SAMPLES * width, ly = shape.y0 + (j + .5) / GLASS_SAMPLES * height;
      samplePoints.push(shape.atlas.x + lx * shape.atlas.z, shape.atlas.y + ly * shape.atlas.w);
    }
  }
  const sampleCount = samplePoints.length / 2;
  const points = new StorageBufferAttribute(new Float32Array(samplePoints), 2), readings = new StorageBufferAttribute(new Float32Array(sampleCount * 2), 2);
  const measure = Fn(() => {
    const texel = texture(atlas.texture, storage(points, 'vec2', sampleCount).toReadOnly().element(instanceIndex)).level(0);
    storage(readings, 'vec2', sampleCount).element(instanceIndex).assign(vec2(dot(texel.rgb, vec3(.2126, .7152, .0722)), texel.a));
  })().computeKernel([64]);

  // Each window's frame: its origin, the direction across it, its normal
  // (up its plane is always up), and its shape's place in the atlas.
  const frames = uniformArray(windows.flatMap(({ origin, u, w, tag }) => [new Vector4(...origin, 0), new Vector4(...u, 0), new Vector4(...w, 0), shapes.get(tag.join()).atlas]), 'vec4');
  const matrix = uniform(new Matrix4()), toSun = uniform(new Vector3(0, 1, 0)), enabled = uniform(1), clearColour = new Color();
  const node = Fn(() => {
    const clip = matrix.mul(vec4(positionWorld, 1)), st = vec2(clip.x.mul(.5).add(.5), clip.y.mul(-.5).add(.5)).toVar();
    const inside = st.x.greaterThan(0).and(st.x.lessThan(1)).and(st.y.greaterThan(0)).and(st.y.lessThan(1));
    const found = float(0).toVar();
    for (const [dx, dy] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) {
      const texel = texture(target.texture, st.add(vec2(dx, dy).mul(.5 / size))).level(0);
      found.assign(max(found, texel.r.mul(255).round().mul(256).add(texel.g.mul(255).round())));
    }
    const id = int(found.sub(1).max(0)).mul(4).toVar();
    const origin = frames.element(id).xyz, across = frames.element(id.add(1)).xyz, normal = frames.element(id.add(2)).xyz, place = frames.element(id.add(3));
    // Where the ray from the point towards the sun crosses the window.
    const facing = dot(toSun, normal);
    const along = dot(origin.sub(positionWorld), normal).div(select(abs(facing).greaterThan(1e-4), facing, float(1e-4)));
    const q = positionWorld.add(toSun.mul(along)).sub(origin).toVar();
    const local = vec2(dot(q, across), q.y);
    // The sun's disc, seen from the point, covers this much of the glass.
    const level = along.abs().mul(SUN_DISC / GLASS_TEXEL).max(1).log2();
    const light = texture(atlas.texture, place.xy.add(local.mul(place.zw))).level(level).rgb;
    return select(found.greaterThan(0).and(inside), light, vec3(1));
  })();
  return {
    // 1 where no glass is in the way, or while `enabled` is 0 (the bake,
    // which hides the glass and dims the sun by WINDOW instead).
    node: mix(vec3(1), node, enabled),
    enabled,
    // The map of the windows, for the sun's camera.
    render(renderer, camera) {
      const previous = renderer.getRenderTarget(), alpha = renderer.getClearAlpha();
      renderer.getClearColor(clearColour);
      renderer.setRenderTarget(target);
      renderer.setClearColor(0x000000, 1);
      renderer.clear();
      renderer.render(scene, camera);
      renderer.setRenderTarget(previous);
      renderer.setClearColor(clearColour, alpha);
      // After the render, the projection is in the renderer's clip space.
      matrix.value.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
      // The camera looks down its −z, from the sun.
      toSun.value.set(0, 0, 1).transformDirection(camera.matrixWorld);
    },
    // The glass, flat (again when the grisaille changes).
    renderGlass(renderer) {
      const previous = renderer.getRenderTarget();
      renderer.setRenderTarget(atlas);
      renderer.render(flat, flatCamera);
      renderer.setRenderTarget(previous);
    },
    // What the glass lets through on average (its luminance), over the
    // windows' area, lead and iron included.
    async measureGlass(renderer) {
      renderer.compute(measure, sampleCount);
      const values = new Float32Array(await renderer.getArrayBufferAsync(readings)), per = GLASS_SAMPLES * GLASS_SAMPLES;
      let light = 0, area = 0;
      weights.forEach((weight, s) => {
        let l = 0, a = 0;
        for (let k = s * per; k < (s + 1) * per; k++) { l += values[k * 2]; a += values[k * 2 + 1]; }
        if (a > 0) { light += weight * l / a; area += weight; }
      });
      return area > 0 ? light / area : 0;
    },
    atlas
  };
}
