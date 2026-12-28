import { pyramidBloomDownsample } from "../vendor/pyramid-bloom.wgsl";
/** One step of the reflection's blur chain. Alpha (height above the floor) is filtered along. */
struct Params { texel: vec2f }
@group(0) @binding(0) var src: texture_2d<f32>;
@group(0) @binding(1) var tight: sampler;
@group(0) @binding(2) var<uniform> params: Params;
@fragment fn fs_main(@location(0) uv: vec2f) -> @location(0) vec4f {
  let c = pyramidBloomDownsample(src, tight, uv, params.texel);
  let t = params.texel;
  let height = 0.25 * (textureSampleLevel(src, tight, uv + t * vec2f(-1.0, -1.0), 0.0).a + textureSampleLevel(src, tight, uv + t * vec2f(1.0, -1.0), 0.0).a
    + textureSampleLevel(src, tight, uv + t * vec2f(-1.0, 1.0), 0.0).a + textureSampleLevel(src, tight, uv + t * vec2f(1.0, 1.0), 0.0).a);
  return vec4f(c, height);
}
