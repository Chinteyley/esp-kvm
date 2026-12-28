import { pyramidBloomDownsample, pyramidBloomLuma } from "../vendor/pyramid-bloom.wgsl";
/** One bloom level. The first one keeps only what is brighter than a lit surface can be: real lamps and screens. */
struct Params { texel: vec2f, threshold: f32 }
@group(0) @binding(0) var src: texture_2d<f32>;
@group(0) @binding(1) var tight: sampler;
@group(0) @binding(2) var<uniform> params: Params;

@fragment fn fs_main(@location(0) uv: vec2f) -> @location(0) vec4f {
  let c = pyramidBloomDownsample(src, tight, uv, params.texel);
  if (params.threshold <= 0.0) { return vec4f(c, 1.0); }
  let peak = max(c.r, max(c.g, c.b));
  let over = max(peak - params.threshold, 0.0);
  return vec4f(min(c * over / max(peak, 1e-4), vec3f(12.0)), 1.0);
}
