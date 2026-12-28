import { decodeHdr } from "./common.wgsl";
/** Half-size copy for the blur and the bloom. The nearest of the four depths wins, so a sharp edge in
 * front keeps its own confusion instead of a mix with the wall behind it. */
@group(0) @binding(0) var scene: texture_2d<f32>;

@fragment fn fs_main(@builtin(position) p: vec4f) -> @location(0) vec4f {
  let last = vec2i(textureDimensions(scene)) - 1;
  let at = vec2i(p.xy) * 2;
  var rgb = vec3f(0.0);
  var coc = 1e3;
  for (var i = 0; i < 4; i++) {
    let t = textureLoad(scene, min(at + vec2i(i & 1, i >> 1), last), 0);
    rgb += decodeHdr(t.rgb);
    coc = min(coc, t.a);
  }
  return vec4f(rgb * 0.25, coc);
}
