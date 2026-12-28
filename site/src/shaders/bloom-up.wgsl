import { pyramidBloomUpsample } from "../vendor/pyramid-bloom.wgsl";
/** Adds the wider level below. Drawn with additive blending. */
struct Params { texel: vec2f, gain: f32 }
@group(0) @binding(0) var src: texture_2d<f32>;
@group(0) @binding(1) var tight: sampler;
@group(0) @binding(2) var<uniform> params: Params;

@fragment fn fs_main(@location(0) uv: vec2f) -> @location(0) vec4f {
  return vec4f(pyramidBloomUpsample(src, tight, uv, params.texel, 1.0) * params.gain, 1.0);
}
