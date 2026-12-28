/** The widest blur circle in each tile, so the gather can spend its taps where they matter. */
@group(0) @binding(0) var half: texture_2d<f32>;
struct Tile { /** Side in px of the half-size picture. */ side: vec4f }
@group(0) @binding(1) var<uniform> tile: Tile;

@fragment fn fs_main(@builtin(position) p: vec4f) -> @location(0) vec4f {
  let side = i32(tile.side.x);
  let last = vec2i(textureDimensions(half)) - 1;
  let origin = vec2i(p.xy) * side;
  var widest = 0.0;
  // Blur changes slowly, so every other pixel is enough.
  for (var y = 0; y < side; y += 2) {
    for (var x = 0; x < side; x += 2) {
      widest = max(widest, abs(textureLoad(half, min(origin + vec2i(x, y), last), 0).a));
    }
  }
  return vec4f(widest);
}
