export struct Lens {
  /** Largest radius in px, target height, tile side in px, gap between two taps as a fraction of the radius. */
  size: vec4f,
}

/** Radius in px that the blur at this pixel has to look at: the widest circle in the tiles around it. */
export fn reachAt(reach: texture_2d<f32>, p: vec2f, lens: Lens) -> f32 {
  let last = vec2i(textureDimensions(reach)) - 1;
  let at = vec2i(p / lens.size.z);
  var widest = 0.0;
  for (var i = 0; i < 9; i++) {
    let tile = clamp(at + vec2i(i % 3 - 1, i / 3 - 1), vec2i(0), last);
    widest = max(widest, textureLoad(reach, tile, 0).r);
  }
  return clamp(widest * lens.size.y, 1.0, lens.size.x);
}
