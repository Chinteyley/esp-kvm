import { decodeHdr } from "./common.wgsl";
/** Lens blur, bloom, vignette, film curve and grain, onto the canvas. */
override LENS: bool = true;

struct Finish {
  /** Exposure, bloom, vignette, grain. */
  look: vec4f,
  /** Grain seed, saturation. */
  film: vec4f,
}
@group(0) @binding(0) var scene: texture_2d<f32>;
@group(0) @binding(1) var blurred: texture_2d<f32>;
@group(0) @binding(2) var bloom: texture_2d<f32>;
@group(0) @binding(3) var tight: sampler;
@group(0) @binding(4) var<uniform> finish: Finish;

/**
 * AgX, the film curve Blender renders the reference stills with (T. Sobotka). Two matrices and a
 * polynomial fitted to the output of Blender 5.3's own colour config: the error is 1/255 on average.
 * The well-known shorter fits come out lighter and turn blues towards purple.
 */
fn film(c: vec3f) -> vec3f {
  let inset = mat3x3f(
    vec3f(0.0788002, 0.0146299, 0.0125577), vec3f(0.0441350, 0.1040801, 0.0262827), vec3f(0.0130631, 0.0180898, 0.0976562));
  let outset = mat3x3f(
    vec3f(293.73609, -30.351503, -30.508725), vec3f(-104.22052, 209.43576, -46.011762), vec3f(-22.868332, -12.997168, 242.95368));
  let x = saturate((log2(max(inset * c, vec3f(1e-10))) + 12.47393) / 16.5);
  var y = vec3f(-15.6088004);
  y = y * x + 49.3312573;
  y = y * x - 58.8821979;
  y = y * x + 32.4558708;
  y = y * x - 8.1669481;
  y = y * x + 0.9679335;
  y = y * x - 0.0010091;
  y = y * x + 0.0017731;
  return saturate(outset * pow(max(y, vec3f(0.0)), vec3f(2.2)));
}

/** White noise, 0..1: mixes the bits of the pixel's place and the frame's seed. */
fn noise(p: vec2u, seed: u32) -> f32 {
  var h = (p.x * 40503u) ^ (p.y * 1640531527u) ^ seed;
  for (var i = 0; i < 2; i++) { h = (h ^ (h >> 15u)) * 2654435769u; }
  return f32(h >> 8u) / 16777216.0;
}

@fragment fn fs_main(@builtin(position) p: vec4f, @location(0) uv: vec2f) -> @location(0) vec4f {
  var c = decodeHdr(textureSampleLevel(scene, tight, uv, 0.0).rgb);
  if (LENS) {
    let soft = textureSampleLevel(blurred, tight, uv, 0.0);
    c = mix(c, soft.rgb, soft.a);
  }
  c += textureSampleLevel(bloom, tight, uv, 0.0).rgb * finish.look.y;
  let q = uv - 0.5;
  c *= finish.look.x * (1.0 - finish.look.z * smoothstep(0.1, 0.62, dot(q, q) * 1.6));
  c = film(c);
  let grey = dot(c, vec3f(0.2126, 0.7152, 0.0722));
  c = max(mix(vec3f(grey), c, finish.film.y), vec3f(0.0));
  let encoded = select(1.055 * pow(c, vec3f(1.0 / 2.4)) - 0.055, c * 12.92, c <= vec3f(0.0031308));
  // Film grain: strongest in the mid tones. It also hides 8-bit banding in the dark gradients.
  let seed = u32(finish.film.x * 65536.0);
  let g = noise(vec2u(p.xy), seed) + noise(vec2u(p.xy), seed + 65536u) - 1.0;
  let amount = finish.look.w * (0.35 + 0.65 * smoothstep(0.0, 0.35, grey) * (1.0 - 0.7 * grey));
  return vec4f(encoded + g * amount, 1.0);
}
