import { Globals, encodeHdr, confusion } from "./common.wgsl";

/** 0 the picture, 1 the mirrored view for the floor. */
override PASS: u32 = 0u;

struct Screen {
  corners: array<vec4f, 4>,
  /** Corner radius as a fraction of the height, aspect ratio, sharpening mip bias, 1 for the phone. */
  look: vec4f,
}

@group(0) @binding(0) var<uniform> globals: Globals;
@group(0) @binding(1) var<uniform> screen: Screen;
@group(0) @binding(2) var picture: texture_2d<f32>;
@group(0) @binding(3) var fine: sampler;
@group(0) @binding(4) var probeNight: texture_cube<f32>;
@group(0) @binding(5) var probeDay: texture_cube<f32>;

struct Out { @builtin(position) clip: vec4f, @location(0) uv: vec2f, @location(1) world: vec3f }

@vertex fn vs_main(@builtin(vertex_index) i: u32) -> Out {
  var order = array<u32, 6>(0u, 3u, 1u, 1u, 3u, 2u);
  var uvs = array<vec2f, 4>(vec2f(0.0, 0.0), vec2f(1.0, 0.0), vec2f(1.0, 1.0), vec2f(0.0, 1.0));
  let k = order[i];
  var out: Out;
  out.world = screen.corners[k].xyz;
  out.clip = globals.viewProjection * vec4f(out.world, 1.0);
  out.uv = uvs[k];
  return out;
}

@fragment fn fs_main(in: Out) -> @location(0) vec4f {
  let picked = textureSampleBias(picture, fine, in.uv, screen.look.z).rgb;
  // Rounded corners, faded to black here so they are smooth against the black glass.
  let size = vec2f(screen.look.y, 1.0) * 0.5;
  let r = screen.look.x;
  let q = abs(in.uv - 0.5) * 2.0 * size - size + r;
  let edge = length(max(q, vec2f(0.0))) - r;
  let inside = 1.0 - smoothstep(-fwidth(edge), 0.0, edge);

  let x = screen.corners[1].xyz - screen.corners[0].xyz;
  let y = screen.corners[0].xyz - screen.corners[3].xyz;
  let n = normalize(cross(x, y));
  let v = normalize(globals.eye.xyz - in.world);
  let r3 = reflect(-v, n);
  let f = 0.04 + 0.96 * pow(1.0 - saturate(dot(n, v)), 5.0);
  let room = mix(textureSampleLevel(probeNight, fine, r3, 1.5).rgb, textureSampleLevel(probeDay, fine, r3, 1.5).rgb, globals.eye.w);
  // The phone's own corners are round too, so a square picture would stick out past them.
  if (screen.look.w > 0.5 && edge > 0.0) { discard; }
  let color = picked * inside * mix(globals.monitorCentre.w, globals.phoneCentre.w, screen.look.w) + room * f * 0.6 + vec3f(0.002);
  if (PASS == 1u) { return vec4f(color, max(in.world.y, 0.0)); }
  let depth = dot(in.world - globals.eye.xyz, globals.forward.xyz);
  return vec4f(encodeHdr(color), confusion(depth, globals.lens));
}
