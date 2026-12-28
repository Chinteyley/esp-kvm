import { Lens, reachAt } from "./lens.wgsl";
/**
 * Depth of field in one gather over a golden-angle spiral, after D. Gustafsson, "Bokeh depth of field in
 * a single pass" (2018). A tap counts when its own blur circle reaches this pixel. Taps behind the pixel
 * may not blur wider than the pixel itself does, which keeps sharp things free of halos.
 * Alpha says how much of the result replaces the sharp picture.
 */
override TAPS: u32 = 48u;

@group(0) @binding(0) var half: texture_2d<f32>;
@group(0) @binding(1) var tight: sampler;
@group(0) @binding(2) var<uniform> lens: Lens;
@group(0) @binding(3) var reach: texture_2d<f32>;

@fragment fn fs_main(@builtin(position) p: vec4f, @location(0) uv: vec2f) -> @location(0) vec4f {
  let texel = 1.0 / vec2f(textureDimensions(half));
  let own = textureSampleLevel(half, tight, uv, 0.0);
  let centre = own.a * lens.size.y;
  let widest = reachAt(reach, p.xy, lens);
  var sum = own.rgb;
  var total = 1.0;
  var near = 0.0;
  for (var i = 0u; i < TAPS; i++) {
    let radius = widest * sqrt((f32(i) + 0.5) / f32(TAPS));
    let angle = f32(i) * 2.39996323;
    let tap = textureSampleLevel(half, tight, uv + vec2f(cos(angle), sin(angle)) * radius * texel, 0.0);
    let signedRadius = tap.a * lens.size.y;
    var reach = abs(signedRadius);
    if (signedRadius > centre) { reach = min(reach, abs(centre) * 2.0); }
    let hit = smoothstep(radius - 0.75, radius + 0.75, reach);
    sum += mix(sum / total, tap.rgb, hit);
    total += 1.0;
    if (signedRadius < centre - 1.0) { near += hit; }
  }
  let covered = saturate(near / f32(TAPS) * 6.0);
  return vec4f(sum / total, max(smoothstep(0.35, 1.3, abs(centre)), covered));
}
