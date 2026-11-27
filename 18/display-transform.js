import { Fn, agxToneMapping, float, mix, vec3 } from 'three/tsl';

// HDR gain, as on days 16 and 17: scene luminance up to KNEE keeps the SDR
// output; above it the gain rises smoothly over SPAN stops to the display's
// peak, so the windows and sunlit stone gain range.
export const KNEE = .5, SPAN = 6;
const REC709 = vec3(.2126, .7152, .0722);

// Scene-linear radiance in, linear display values out (renderOutput applies
// the sRGB encoding afterwards): AgX, which rolls a warm, very bright source
// off to white instead of skewing it orange, then saturation and contrast
// about mid-grey in display space, clipped at SDR white; on an HDR display
// that result times one gain per pixel, from the exposed luminance, so every
// colour keeps its SDR chromaticity. Headroom 1 is SDR.
export const filmicHDR = Fn(([radiance, saturation, contrast, headroom]) => {
  const mapped = agxToneMapping(radiance.max(0), float(1)).clamp().toVar();
  const luminance = mapped.dot(REC709);
  const graded = mix(vec3(luminance), mapped, saturation).max(0).div(.18).pow(contrast).mul(.18);
  const stops = radiance.max(0).dot(REC709).div(KNEE).max(1e-6).log2().div(SPAN).clamp().toVar();
  const gain = stops.mul(stops).mul(stops.mul(-2).add(3)).mul(headroom.sub(1)).add(1);
  return graded.min(1).mul(gain);
});
