import { MeshBasicNodeMaterial, NodeMaterial, QuadMesh, RenderPipeline, RenderTarget, UnsignedByteType } from 'three/webgpu';
import { pass, screenUV, renderOutput, uniform, vec3, vec4, mix, sample, normalView, packNormalToRGB, unpackRGBToNormal, builtinAOContext } from 'three/tsl';
import { ao } from 'three/addons/tsl/display/GTAONode.js';
import { denoise } from 'three/addons/tsl/display/DenoiseNode.js';
import { bloom } from 'three/addons/tsl/display/BloomNode.js';
import { filmicHDR } from './display-transform.js';

// One lit pass — the baked light, the reflection probe, the floor's planar
// reflection come in through the materials — multisampled (4× MSAA, the
// samples resolved on the GPU's tiles and never stored), then bloom on the
// windows and sunlit stone, a cool cast, and the grade to the display.
// Nothing is accumulated over frames: each frame is what it renders.
export function createPostProcessing(renderer, scene, camera, { settings, displayOutput }) {
  const pipeline = new RenderPipeline(renderer);
  pipeline.outputColorTransform = false;
  // A camera's exposure at settings.ev100: 1 / (1.2 · 2^EV100) (the
  // saturation-based sensitivity of ISO 12232).
  const toExposure = ev100 => 1 / (1.2 * 2 ** ev100);
  const exposure = uniform(toExposure(settings.ev100)), headroom = uniform(1);
  const grading = { saturation: uniform(settings.saturation), contrast: uniform(settings.contrast), vignette: uniform(settings.vignette), bloom: uniform(settings.bloom), cool: uniform(settings.cool) };

  // &msaa=0 (or 2, 8…) in the address changes the samples, to compare.
  const samples = +(new URLSearchParams(location.search).get('msaa') ?? 4);
  const scenePass = pass(scene, camera, { samples, storeMultisampledColorBuffer: false });
  scenePass.name = 'Lit scene';
  const color = scenePass.getTextureNode('output');
  // GTAO (settings.ao): a pre-pass of depth and normals, the ambient
  // occlusion from them, denoised in screen space (an edge-aware à-trous
  // filter guided by the same depth and normals), fed to the lit pass's
  // indirect light (three's builtinAOContext). Built always, drawn only
  // while on (switching rebuilds the lit pass).
  const prePass = pass(scene, camera);
  prePass.name = 'Normals';
  prePass.transparent = false;
  const normals = new MeshBasicNodeMaterial();
  normals.colorNode = packNormalToRGB(normalView);
  // A basic material still mixes in scene.environment, which would tint the normals.
  normals.setupEnvironment = () => null;
  prePass.overrideMaterial = normals;
  prePass.getTexture('output').type = UnsignedByteType;
  const prePassDepth = prePass.getTextureNode('depth');
  const prePassNormal = sample(uv => unpackRGBToNormal(prePass.getTextureNode().sample(uv)));
  const gtao = ao(prePassDepth, prePassNormal, camera);
  const smoothAO = denoise(gtao.getTextureNode(), { depth: prePassDepth, normal: prePassNormal, camera });
  const occlusion = () => smoothAO.getTextureNode().sample(screenUV).r;
  const aoContext = builtinAOContext(occlusion());
  // Left to itself the AO (and its pre-pass) would run nested inside the lit
  // pass, from the first material that reads it, and come out blotchy; a
  // one-pixel draw that reads it runs it first, on its own.
  const touch = new NodeMaterial();
  touch.outputNode = vec4(occlusion());
  const aoTouch = new QuadMesh(touch), aoTarget = new RenderTarget(1, 1, { depthBuffer: false });
  let aoOn = null;
  function applyAO() {
    gtao.radius.value = settings.aoRadius;
    gtao.samples.value = settings.aoSamples;
    gtao.resolutionScale = settings.aoResolution;
    if (settings.ao === aoOn) return;
    aoOn = settings.ao;
    scenePass.contextNode = aoOn ? aoContext : null;
    scenePass.needsUpdate = true;
  }
  applyAO();

  // A cool cast: daylight on grey stone.
  const exposed = color.rgb.mul(exposure).mul(mix(vec3(1), vec3(.86, .98, 1.1), grading.cool));
  // Clamp what feeds the bloom: the sun's glints on gilding and chrome are
  // thousands of times brighter than the stone and would veil the frame.
  const glow = bloom(exposed.min(24), 1, .6, 1.5);
  glow.strength = grading.bloom;
  const vignette = screenUV.sub(.5).length().smoothstep(.3, .85).mul(grading.vignette.mul(.3)).oneMinus();
  const radiance = exposed.add(glow.rgb).mul(vignette);
  pipeline.outputNode = renderOutput(vec4(filmicHDR(radiance, grading.saturation, grading.contrast, headroom), 1));

  return {
    pipeline, scenePass, exposure, headroom, grading, gtao,
    apply() {
      exposure.value = toExposure(settings.ev100);
      for (const key of Object.keys(grading)) grading[key].value = settings[key];
      applyAO();
    },
    render() {
      headroom.value = displayOutput ? displayOutput.headroom : 1;
      if (aoOn) {
        const previous = renderer.getRenderTarget();
        renderer.setRenderTarget(aoTarget);
        aoTouch.render(renderer);
        renderer.setRenderTarget(previous);
      }
      pipeline.render();
    }
  };
}
