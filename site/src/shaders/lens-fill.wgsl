import { Lens, reachAt } from "./lens.wgsl";
/** Second step of the lens blur: a small disc as wide as the gaps between the gather's taps closes them. */
@group(0) @binding(0) var src: texture_2d<f32>;
@group(0) @binding(1) var tight: sampler;
@group(0) @binding(2) var<uniform> lens: Lens;
@group(0) @binding(3) var reach: texture_2d<f32>;

@fragment fn fs_main(@builtin(position) p: vec4f, @location(0) uv: vec2f) -> @location(0) vec4f {
  let texel = 1.0 / vec2f(textureDimensions(src));
  let own = textureSampleLevel(src, tight, uv, 0.0);
  let r = reachAt(reach, p.xy, lens) * lens.size.w * own.a;
  var sum = own;
  for (var i = 0u; i < 9u; i++) {
    let angle = f32(i) * 2.39996323;
    let at = sqrt((f32(i) + 1.0) / 9.0) * r;
    sum += textureSampleLevel(src, tight, uv + vec2f(cos(angle), sin(angle)) * at * texel, 0.0);
  }
  return sum / 10.0;
}
