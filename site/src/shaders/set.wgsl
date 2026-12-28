import { Globals, encodeHdr, confusion, haze } from "./common.wgsl";
import { LTC_IDENTITY, ltcInverseMatrix, ltcRectLight, ltcTableUv } from "../vendor/ltc-area-lights.wgsl";

/** Lit in real time instead of by the light maps. */
override LIVE: bool = false;
/** The polished floor, which reads the planar reflection. */
override FLOOR: bool = false;
/** 0 the picture, 1 the mirrored view for the floor, 2 a probe face. */
override PASS: u32 = 0u;
/** Flat status lights: uv0 is the way from the middle of the light to the corner, along y and z. */
override LIGHTS: bool = false;

struct Model {
  matrix: mat4x4f,
  /** rgb, metallic. */
  color: vec4f,
  /** rgb, roughness. */
  emissive: vec4f,
  emissiveDay: vec4f,
  /** 1 for: the patch cable, the board's LED, the ceiling panels, the pitch black inside of ports. */
  flags: vec4f,
}

@group(0) @binding(0) var<uniform> globals: Globals;
@group(0) @binding(1) var<uniform> model: Model;
@group(0) @binding(2) var tight: sampler;
@group(0) @binding(3) var tiled: sampler;
@group(0) @binding(4) var lightNight: texture_2d<f32>;
@group(0) @binding(5) var lightDay: texture_2d<f32>;
@group(0) @binding(6) var lightLocal: texture_2d<f32>;
@group(0) @binding(7) var colorMap: texture_2d<f32>;
@group(0) @binding(8) var ormMap: texture_2d<f32>;
@group(0) @binding(9) var emissiveMap: texture_2d<f32>;
@group(0) @binding(10) var probeNight: texture_cube<f32>;
@group(0) @binding(11) var probeDay: texture_cube<f32>;
@group(0) @binding(12) var monitor: texture_2d<f32>;
@group(0) @binding(13) var phone: texture_2d<f32>;
@group(0) @binding(14) var ltcMatrix: texture_2d<f32>;
@group(0) @binding(15) var ltcAmplitude: texture_2d<f32>;
@group(0) @binding(16) var reflection: texture_2d<f32>;

const PROBE_LEVELS: f32 = 5.0;
const CYAN = vec3f(0.08, 0.62, 0.86);
const LED = vec3f(0.10, 1.0, 0.38);
const WORK = vec3f(0.80, 0.92, 1.0);
const LAMP = vec3f(1.0, 0.95, 0.88);

struct Out {
  @builtin(position) clip: vec4f,
  @location(0) world: vec3f,
  @location(1) normal: vec3f,
  @location(2) uv0: vec2f,
  @location(3) uv1: vec2f,
  /** What is left of the glow of a light that was made bigger. */
  @location(4) @interpolate(flat) glow: f32,
}

/** Smallest half width of a status light in px. A smaller one blinks as it moves across the samples. */
const LIGHT: f32 = 0.8;

/** Where a point lands, in px. */
fn pixel(p: vec3f) -> vec2f {
  let c = globals.viewProjection * vec4f(p, 1.0);
  return c.xy / c.w * globals.frame.xy * 0.5;
}

/** Grows a status light that is too small to draw, and dims it by as much. */
fn growLight(position: vec3f, corner: vec2f, out: ptr<function, Out>) {
  let middle = position - vec3f(0.0, corner);
  let centre = pixel(middle);
  let size = abs(pixel(middle + vec3f(0.0, abs(corner.x), 0.0)) - centre) + abs(pixel(middle + vec3f(0.0, 0.0, abs(corner.y))) - centre);
  let grow = max(vec2f(1.0), LIGHT / max(size, vec2f(1e-3)));
  // The bigger light must not sink into the panel it sits on, which may run steeply towards the eye.
  let lift = (max(grow.x, grow.y) - 1.0) * max(abs(corner.x), abs(corner.y));
  let near = globals.viewProjection * vec4f(position + normalize(globals.eye.xyz - position) * lift, 1.0);
  let at = (centre + (pixel(position) - centre) * grow) / (globals.frame.xy * 0.5);
  (*out).clip = vec4f(at, near.z / near.w, 1.0) * (*out).clip.w;
  (*out).glow = 1.0 / (grow.x * grow.y);
}

@vertex fn vs_main(
  @location(0) position: vec3f, @location(1) normal: vec4f, @location(2) uv0: vec2f, @location(3) uv1: vec2f,
) -> Out {
  let world = model.matrix * vec4f(position, 1.0);
  var out: Out;
  out.clip = globals.viewProjection * world;
  out.world = world.xyz;
  out.normal = (model.matrix * vec4f(normal.xyz, 0.0)).xyz;
  out.uv0 = uv0;
  out.uv1 = uv1;
  out.glow = 1.0;
  if (LIGHTS && PASS != 2u && out.clip.w > 0.05) { growLight(world.xyz, uv0, &out); }
  return out;
}

/** The room is a corridor, so aim the probe at the point where the reflected ray meets its walls. */
fn parallax(p: vec3f, r: vec3f) -> vec3f {
  let a = (globals.probeMin.xyz - p) / r;
  let b = (globals.probeMax.xyz - p) / r;
  let far = max(a, b);
  let t = max(min(far.x, min(far.y, far.z)), 0.0);
  return p + r * t - globals.probeAt.xyz;
}

fn probe(direction: vec3f, level: f32) -> vec3f {
  let day = globals.eye.w;
  var c = vec3f(0.0);
  if (day < 1.0) { c += textureSampleLevel(probeNight, tight, direction, level).rgb * (1.0 - day); }
  if (day > 0.0) { c += textureSampleLevel(probeDay, tight, direction, level).rgb * day; }
  return c;
}

fn luma(c: vec3f) -> f32 { return dot(c, vec3f(0.2126, 0.7152, 0.0722)); }

/** How much of a lamp the board leaves open. `size` is the lamp's own, as a share of its distance. */
fn shade(p: vec3f, lamp: vec3f, size: f32) -> f32 {
  let way = lamp - p;
  let reach = length(way);
  var open = 1.0;
  for (var i = 0; i < 3; i++) {
    let s = globals.shadow[i];
    let d = s.xyz - p;
    let t = dot(d, way) / reach;
    let off = sqrt(max(dot(d, d) - t * t, 0.0));
    let soft = max(t, 0.0) * size;
    open *= mix(1.0, smoothstep(-soft, soft, off - s.w), step(0.0, t));
  }
  return open;
}

/**
 * Diffuse and specular share of a glowing rectangle. Baked surfaces pass in the diffuse share they got
 * from the light map. It already knows about shadows, so what is missing from it also dims the highlight.
 */
fn areaLight(n: vec3f, v: vec3f, p: vec3f, minv: mat3x3f, centre: vec3f, x: vec3f, y: vec3f, known: f32) -> vec2f {
  var diffuse = known;
  var seen = 1.0;
  if (LIVE) {
    diffuse = ltcRectLight(n, v, p, LTC_IDENTITY, centre, x, y, false);
  } else {
    // Close enough to the exact share for a ratio, and far cheaper.
    let d = centre - p;
    let d2 = dot(d, d);
    let side = cross(x, y);
    let facing = saturate(-dot(side, d) / d2) * saturate(dot(n, d) * inverseSqrt(d2) + 0.1);
    seen = saturate(known / max(facing * 4.0 * inverseSqrt(d2) * 0.318, 1e-5));
    if (known < 1e-6 || dot(side, d) > 0.0) { seen = 0.0; }
  }
  if (seen == 0.0) { return vec2f(diffuse, 0.0); }
  return vec2f(diffuse, seen * ltcRectLight(n, v, p, minv, centre, x, y, false));
}

@fragment fn fs_main(in: Out, @builtin(front_facing) front: bool) -> @location(0) vec4f {
  // Sampled up front: derivatives must not sit behind a branch.
  let base = model.color.rgb * textureSample(colorMap, tiled, in.uv0).rgb;
  let orm = textureSample(ormMap, tiled, in.uv0).rgb;
  let night = textureSample(lightNight, tight, in.uv1).rgb;
  let lit = textureSample(lightDay, tight, in.uv1).rgb;
  let local = textureSample(lightLocal, tight, in.uv1).rgb;
  let glow = textureSample(emissiveMap, tiled, in.uv0).rgb;

  var n = normalize(in.normal);
  let curvature = max(dot(dpdx(n), dpdx(n)), dot(dpdy(n), dpdy(n)));
  if (PASS == 0u && !front) { n = -n; }

  let day = globals.eye.w;
  let monitorColor = textureSampleLevel(monitor, tight, vec2f(0.5), 12.0).rgb * globals.monitorCentre.w;
  let phoneColor = textureSampleLevel(phone, tight, vec2f(0.5), 12.0).rgb * globals.phoneCentre.w;
  let metallic = model.color.w * orm.b;
  let albedo = base * (1.0 - metallic);

  // Baked light: how much each source reaches this point, times what the source shows right now.
  var irradiance = vec3f(0.0);
  var fromMonitor = 0.0;
  var fromPhone = 0.0;
  if (!LIVE) {
    fromMonitor = local.r * local.r * globals.scale.z;
    fromPhone = local.g * local.g * globals.scale.w;
    irradiance = night * night * globals.scale.x * (1.0 - day) + lit * lit * globals.scale.y * day;
  }

  let baked = irradiance;

  var emissive = mix(model.emissive.rgb, model.emissiveDay.rgb, day) * glow * in.glow;
  if (model.flags.y > 0.5) { emissive *= globals.led.w; }
  // The panel by the door catches the light of the corridor, the next ones less and less.
  if (model.flags.z > 0.5) { emissive *= mix(2.6 * exp(-0.4 * (in.world.z + 8.1)), 1.0, day); }
  if (model.flags.x > 0.5) {
    let d = (in.uv0.x - globals.misc.z) / 0.035;
    emissive += CYAN * 9.0 * exp(-d * d) * step(0.0, globals.misc.z);
  }

  if (PASS == 2u) {
    // Probes hold what does not change: room light and small lamps. Screens are area lights instead.
    return vec4f(base * irradiance + emissive, 1.0);
  }

  let toEye = globals.eye.xyz - in.world;
  let distance = length(toEye);
  let v = toEye / distance;
  let nv = clamp(dot(n, v), 0.02, 1.0);
  // Widen the lobe where the normal turns within a pixel, or chamfers and threads sparkle.
  let rough = saturate(model.emissive.w * orm.g);
  let alpha = rough * rough;
  let roughness = sqrt(sqrt(saturate(alpha * alpha + min(curvature * 0.5, 0.18))));
  let f0 = mix(vec3f(0.04), base, metallic);

  let table = ltcTableUv(roughness, nv);
  let minv = ltcInverseMatrix(textureSampleLevel(ltcMatrix, tight, table, 0.0));
  let amplitude = textureSampleLevel(ltcAmplitude, tight, table, 0.0);
  let fresnel = f0 * amplitude.x + (1.0 - f0) * amplitude.y;

  let byMonitor = areaLight(n, v, in.world, minv, globals.monitorCentre.xyz, globals.monitorX.xyz, globals.monitorY.xyz, fromMonitor);
  let byPhone = areaLight(n, v, in.world, minv, globals.phoneCentre.xyz, globals.phoneX.xyz, globals.phoneY.xyz, fromPhone);
  // The room lamps are in the same map: only what is brighter than they can make a wall is the work lamp.
  let workShare = max(luma(baked) - mix(0.15, 1.5, day), 0.0) / globals.workCentre.w;
  let byWork = areaLight(n, v, in.world, minv, globals.workCentre.xyz, globals.workX.xyz, globals.workY.xyz, workShare);
  fromMonitor = byMonitor.x;
  fromPhone = byPhone.x;
  var specular = monitorColor * byMonitor.y + phoneColor * byPhone.y + WORK * globals.workCentre.w * byWork.y;

  // Reflected room.
  let around = probe(n, PROBE_LEVELS);
  // At a flat angle a real reflection stays narrow in height. On a wall that keeps the ceiling lights out.
  let narrow = 1.0 - 0.8 * day * (1.0 - nv) * (1.0 - abs(n.y));
  var room = probe(parallax(in.world, reflect(-v, n)), roughness * narrow * PROBE_LEVELS);
  if (LIVE) {
    // The probe hangs over the aisle. In the rack, the shelf and the computer throw back the work lamp.
    let up = globals.workCentre.xyz - in.world;
    let d2 = dot(up, up);
    let bounce = WORK * globals.workCentre.w * 8e-6 / (d2 * d2 + 0.01);
    room += bounce;
    irradiance = around + bounce;
  } else {
    // A corner that is darker than the probe's view of the room also reflects less of it.
    room *= clamp(luma(irradiance) / max(luma(around), 1e-4), 0.0, 1.6);
  }

  if (LIVE) {
    let l = globals.led.xyz - in.world;
    let d2 = dot(l, l) + 2e-6;
    irradiance += LED * globals.led.w * globals.misc.w * 1.5e-7 * saturate(dot(n, l) * inverseSqrt(d2) * 0.6 + 0.4) / d2;
  } else {
    irradiance += LED * globals.led.w * local.b * local.b * globals.misc.x * globals.misc.w;
    // The board moves, so it is not in the light maps: three spheres stand in for its soft shadow.
    var open = 1.0;
    for (var i = 0; i < 3; i++) {
      let s = globals.shadow[i];
      let d = s.xyz - in.world;
      let d2 = dot(d, d);
      open *= 1.0 - saturate(dot(n, d) * inverseSqrt(d2)) * min(s.w * s.w / d2, 0.8);
    }
    // By day most light comes from the ceiling panel over the board.
    if (day > 0.0) { open *= mix(1.0, shade(in.world, vec3f(0.0, 2.76, -2.1), 0.2), 0.55 * day); }
    irradiance *= open;
    room *= open;
    fromMonitor *= mix(1.0, open, 0.6);
  }
  irradiance += monitorColor * fromMonitor + phoneColor * fromPhone;

  if (LIVE) { irradiance += WORK * globals.workCentre.w * byWork.x; }

  // The close-up has a lamp of its own, which no light map knows. The board shades it.
  if (globals.lampCentre.w > 0.0) {
    let lc = globals.lampCentre.xyz;
    let open = select(shade(in.world, lc, 0.26), 1.0, LIVE);
    let light = LAMP * globals.lampCentre.w * open;
    irradiance += light * ltcRectLight(n, v, in.world, LTC_IDENTITY, lc, globals.lampX.xyz, globals.lampY.xyz, false);
    specular += light * ltcRectLight(n, v, in.world, minv, lc, globals.lampX.xyz, globals.lampY.xyz, false);
  }

  var color = albedo * irradiance + emissive;
  if (FLOOR && PASS == 0u && globals.forward.w > 0.5) {
    // The mirrored view replaces both the probe and the area lights. Its alpha holds the height of what
    // is reflected. A rough floor smears a reflection by how far that thing is from the floor, and at a
    // flat angle much more along the view than across it, which makes the long streaks under a window.
    let size = vec2f(textureDimensions(reflection));
    let uv = in.clip.xy / globals.frame.xy;
    let height = textureSampleLevel(reflection, tight, uv, 2.0).a;
    let beyond = height / nv;
    let along = 2.0 * rough * rough * beyond / (beyond + distance) * globals.probeAt.w;
    let level = log2(max(max(along * nv * 1.5, along * 0.33) * size.y, 1.0));
    var mirrored = vec3f(0.0);
    var weights = 0.0;
    for (var i = -5; i <= 5; i++) {
      let x = f32(i) * 0.36;
      let w = 1.0 / pow(1.0 + x * x, 1.5);
      mirrored += textureSampleLevel(reflection, tight, uv + vec2f(0.0, x * along), min(level, 5.0)).rgb * w;
      weights += w;
    }
    mirrored /= weights;
    color += mirrored * fresnel;
  } else {
    color += (specular + room) * fresnel * (1.0 - model.flags.w);
  }

  // Thin haze that the monitor lights up.
  let ray = -v;
  let mn = normalize(cross(globals.monitorX.xyz, globals.monitorY.xyz));
  let density = globals.misc.y;
  color *= exp(-distance * density);
  color += monitorColor * density * 0.16 * haze(globals.eye.xyz, ray, distance, globals.monitorCentre.xyz, mn, 0.24);
  color += mix(vec3f(0.018, 0.03, 0.042), vec3f(0.2, 0.23, 0.25), day) * (1.0 - exp(-distance * density));

  if (PASS == 1u) { return vec4f(color, max(in.world.y, 0.0)); }
  let depth = dot(in.world - globals.eye.xyz, globals.forward.xyz);
  return vec4f(encodeHdr(color), confusion(depth, globals.lens));
}
