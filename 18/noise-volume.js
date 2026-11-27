import { Storage3DTexture, RepeatWrapping, LinearFilter, UnsignedByteType } from 'three/webgpu';
import { Fn, Loop, float, uint, vec3, vec4, uvec3, hash, instanceIndex, textureStore, texture3D, min, abs, mix } from 'three/tsl';

// A tileable 128³ RGBA noise volume, generated once on the GPU, that every
// procedural material samples instead of evaluating noise per pixel: a few
// filtered texture reads at different scales give more octaves for less
// work than mx_noise.
//   r  value-noise fBm, 6 octaves from a period of 4 cells: broad mottling
//   g  value-noise fBm, 4 octaves from a period of 16: grain
//   b  cellular (Worley F1) with 12 cells per period: pits, shells, bubbles
//   a  ridged fBm (1 − |2n − 1|), 5 octaves from 6: veins and cracks
// Every octave's period divides the volume, so it wraps without seams.
export const NOISE_SIZE = 128;
export const noiseVolume = new Storage3DTexture(NOISE_SIZE, NOISE_SIZE, NOISE_SIZE);
noiseVolume.name = 'Noise volume';
noiseVolume.type = UnsignedByteType;
noiseVolume.wrapS = noiseVolume.wrapT = noiseVolume.wrapR = RepeatWrapping;
noiseVolume.minFilter = noiseVolume.magFilter = LinearFilter;
noiseVolume.generateMipmaps = false;

const lattice = (cell, period, seed) => {
  const c = cell.sub(cell.div(period).floor().mul(period)); // floored modulo: wraps −1 too
  return hash(uint(c.x).add(uint(c.y).mul(uint(1031))).add(uint(c.z).mul(uint(1062727))).add(uint(seed * 7919)));
};

// Periodic value noise in [0, 1].
const valueNoise = (p, period, seed) => {
  const i = p.floor(), f = p.fract(), u = f.mul(f).mul(f.mul(-2).add(3));
  const P = float(period);
  const c = (dx, dy, dz) => lattice(i.add(vec3(dx, dy, dz)), P, seed);
  const x00 = mix(c(0, 0, 0), c(1, 0, 0), u.x), x10 = mix(c(0, 1, 0), c(1, 1, 0), u.x);
  const x01 = mix(c(0, 0, 1), c(1, 0, 1), u.x), x11 = mix(c(0, 1, 1), c(1, 1, 1), u.x);
  return mix(mix(x00, x10, u.y), mix(x01, x11, u.y), u.z);
};

const fbm = (uvw, period, octaves, seed, ridged = false) => {
  let sum = float(0), amplitude = .5, total = 0;
  for (let o = 0; o < octaves; o++) {
    const p = period * 2 ** o;
    let n = valueNoise(uvw.mul(p), p, seed + o);
    if (ridged) n = abs(n.mul(2).sub(1)).oneMinus();
    sum = sum.add(n.mul(amplitude)); total += amplitude; amplitude *= .5;
  }
  return sum.div(total);
};

const worley = (uvw, period, seed) => {
  const p = uvw.mul(period), i = p.floor(), f = p.fract();
  const best = float(4).toVar();
  Loop(27, ({ i: k }) => {
    const o = vec3(float(k.mod(3)).sub(1), float(k.div(3).mod(3)).sub(1), float(k.div(9)).sub(1));
    const cell = i.add(o);
    const jitter = vec3(lattice(cell, float(period), seed), lattice(cell, float(period), seed + 1), lattice(cell, float(period), seed + 2));
    const d = o.add(jitter).sub(f);
    best.assign(min(best, d.dot(d)));
  });
  return best.sqrt().clamp(0, 1);
};

export function bakeNoiseVolume(renderer) {
  const n = NOISE_SIZE;
  const kernel = Fn(() => {
    const index = instanceIndex;
    const x = index.mod(n), y = index.div(n).mod(n), z = index.div(n * n);
    const uvw = vec3(float(x), float(y), float(z)).add(.5).div(n);
    const value = vec4(fbm(uvw, 4, 6, 1), fbm(uvw, 16, 4, 11), worley(uvw, 12, 21), fbm(uvw, 6, 5, 31, true));
    textureStore(noiseVolume, uvec3(x, y, z), value);
  })().compute(n * n * n).setName('Bake noise volume');
  renderer.compute(kernel);
}

// Samples the volume at a world position and scale (cells per metre / 4).
export const noise = (position, scale) => texture3D(noiseVolume, position.mul(scale));

