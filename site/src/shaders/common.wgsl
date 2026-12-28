/** Everything that is the same for every draw of one pass. */
export struct Globals {
  viewProjection: mat4x4f,
  /** xyz eye, w day mix 0..1. */
  eye: vec4f,
  /** Screen rectangles: centre, half width and half height vectors. w of the centre is brightness. */
  monitorCentre: vec4f,
  monitorX: vec4f,
  monitorY: vec4f,
  phoneCentre: vec4f,
  phoneX: vec4f,
  phoneY: vec4f,
  /** World position of the board's LED, w how lit it is. */
  led: vec4f,
  /** Light map scales: night, day, monitor, phone. */
  scale: vec4f,
  /** The lamp above the board's close-up: centre and strength, half width, half height. */
  lampCentre: vec4f,
  lampX: vec4f,
  lampY: vec4f,
  /** The work lamp over the computer. It is in the light maps, so it only lights what moves and makes highlights. */
  workCentre: vec4f,
  workX: vec4f,
  workY: vec4f,
  /** LED light map scale, haze density, pulse position along the cable, LED strength. */
  misc: vec4f,
  /** Focus distance, circle of confusion per unit of defocus and its limit, both fractions of the
   * frame height. */
  lens: vec4f,
  /** View axis (unit, pointing away from the camera) and 1 when the floor has a planar reflection. */
  forward: vec4f,
  /** The board as three spheres for its soft shadow: xyz, radius. */
  shadow: array<vec4f, 3>,
  /** Width and height of what is being drawn, in px. */
  frame: vec4f,
  probeMin: vec4f,
  probeMax: vec4f,
  /** w: frame heights per unit of slope, 1 / (2 tan(half fov)). */
  probeAt: vec4f,
}

/**
 * Bounded HDR for the MSAA resolve: averaging samples of c / (1 + max / 8) keeps bright edges smooth.
 * A lower bound than 8 would swallow the light of lamps smaller than a pixel.
 */
export fn encodeHdr(c: vec3f) -> vec3f {
  return c / (1.0 + max(c.r, max(c.g, c.b)) * 0.125);
}

export fn decodeHdr(c: vec3f) -> vec3f {
  return c / max(1.0 - max(c.r, max(c.g, c.b)) * 0.125, 1e-3);
}

/** Signed circle of confusion radius as a fraction of the frame height. Negative is nearer than focus. */
export fn confusion(depth: f32, lens: vec4f) -> f32 {
  return clamp(lens.y * (1.0 - lens.x / max(depth, 1e-3)), -lens.z, lens.z);
}

/**
 * Light a glowing rectangle scatters into thin even haze along a view ray. Exact for a point source:
 * the integral of 1 / d^2 along the ray, weighted by how much the source faces the closest point.
 */
export fn haze(eye: vec3f, direction: vec3f, distance: f32, centre: vec3f, normal: vec3f, size: f32) -> f32 {
  let toLight = centre - eye;
  let along = dot(toLight, direction);
  let closest = eye + direction * clamp(along, 0.0, distance);
  let offset = closest - centre;
  // Closer than its own size the source is no point any more.
  let d = sqrt(max(dot(toLight, toLight) - along * along, 0.0) + size * size);
  let facing = saturate(dot(normalize(offset + normal * size * 0.5), normal));
  return facing * (atan((distance - along) / d) + atan(along / d)) / d;
}
