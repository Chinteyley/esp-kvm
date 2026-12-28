import { frame, target, type Draw, type Gpu } from "vgpu";
import { frustum, multiply, type Mat4, type Vec3, dot } from "./math";

/** Size of a face and its levels. Level k is blurred for roughness k / (LEVELS - 1). */
const SIZE = 64;
const LEVELS = 6;
const FORMAT = "rgba16float";

const PREFILTER = /* wgsl */ `
@group(0) @binding(0) var room: texture_cube<f32>;
@group(0) @binding(1) var samp: sampler;
struct Out { @builtin(position) clip: vec4f, @location(0) uv: vec2f, @location(1) @interpolate(flat) id: u32 }
@vertex fn vs(@builtin(vertex_index) i: u32, @builtin(instance_index) id: u32) -> Out {
  let uv = vec2f(f32((i << 1u) & 2u), f32(i & 2u)) * 2.0 - 1.0;
  return Out(vec4f(uv.x, -uv.y, 0.0, 1.0), uv, id);
}
fn facing(face: u32, p: vec2f) -> vec3f {
  switch face {
    case 0u: { return vec3f(1.0, -p.y, -p.x); }
    case 1u: { return vec3f(-1.0, -p.y, p.x); }
    case 2u: { return vec3f(p.x, 1.0, p.y); }
    case 3u: { return vec3f(p.x, -1.0, -p.y); }
    case 4u: { return vec3f(p.x, -p.y, 1.0); }
    default: { return vec3f(-p.x, -p.y, -1.0); }
  }
}
@fragment fn fs(in: Out) -> @location(0) vec4f {
  let n = normalize(facing(in.id % 6u, in.uv));
  let rough = f32(in.id / 6u) / ${LEVELS - 1}.0;
  if (rough == 0.0) { return textureSampleLevel(room, samp, n, 0.0); }
  let a2 = pow(rough, 4.0);
  let t = normalize(cross(select(vec3f(1.0, 0.0, 0.0), vec3f(0.0, 1.0, 0.0), abs(n.x) > 0.7), n));
  let b = cross(n, t);
  var sum = vec4f(0.0);
  for (var i = 0u; i < 96u; i++) {
    let x = (f32(i) + 0.5) / 96.0;
    let phi = 2.39996323 * f32(i);
    let c2 = (1.0 - x) / (1.0 + (a2 - 1.0) * x);
    let s = sqrt(1.0 - c2);
    let h = (t * cos(phi) + b * sin(phi)) * s + n * sqrt(c2);
    let l = 2.0 * dot(n, h) * h - n;
    let nl = dot(n, l);
    if (nl <= 0.0) { continue; }
    // Read a level whose texels match the solid angle the sample stands for.
    let d = c2 * (a2 - 1.0) + 1.0;
    let pdf = a2 / (3.14159265 * d * d) * 0.25;
    let level = 0.5 * log2(${6 * SIZE * SIZE}.0 / (96.0 * pdf * 12.5663706)) + 0.5;
    sum += vec4f(textureSampleLevel(room, samp, l, max(level, 0.0)).rgb * nl, nl);
  }
  return vec4f(sum.rgb / sum.w, 1.0);
}`;

const HALF = /* wgsl */ `
@group(0) @binding(0) var src: texture_2d<f32>;
@group(0) @binding(1) var samp: sampler;
@vertex fn vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {
  return vec4f(vec2f(f32((i << 1u) & 2u), f32(i & 2u)) * vec2f(2.0, -2.0) + vec2f(-1.0, 1.0), 0.0, 1.0);
}
@fragment fn fs(@builtin(position) p: vec4f) -> @location(0) vec4f {
  return textureSampleLevel(src, samp, p.xy * 2.0 / vec2f(textureDimensions(src)), 0.0);
}`;

/** right, up, forward of each face, in WebGPU's cube layout. The layout is mirrored, like every cube map. */
const FACES: [Vec3, Vec3, Vec3][] = [
  [[0, 0, -1], [0, 1, 0], [1, 0, 0]],
  [[0, 0, 1], [0, 1, 0], [-1, 0, 0]],
  [[1, 0, 0], [0, 0, -1], [0, 1, 0]],
  [[1, 0, 0], [0, 0, 1], [0, -1, 0]],
  [[1, 0, 0], [0, 1, 0], [0, 0, 1]],
  [[-1, 0, 0], [0, 1, 0], [0, 0, -1]],
];

export function faceMatrix(eye: Vec3, face: number): Mat4 {
  const [r, u, f] = FACES[face]!;
  const view = new Float32Array([
    r[0], u[0], -f[0], 0, r[1], u[1], -f[1], 0, r[2], u[2], -f[2], 0, -dot(r, eye), -dot(u, eye), dot(f, eye), 1,
  ]);
  return multiply(frustum(-1, 1, -1, 1, 0.05, 40), view);
}

export interface Probe {
  view: GPUTextureView;
  destroy(): void;
}

/** An empty probe, bound while the real ones are being drawn. */
export function blankProbe(gpu: Gpu): Probe {
  const t = gpu.gpu.createTexture({ size: [1, 1, 6], format: FORMAT, usage: GPUTextureUsage.TEXTURE_BINDING });
  return { view: t.createView({ dimension: "cube" }), destroy: () => t.destroy() };
}

/** Renders reflection probes: six small views of the room, blurred once for each roughness. */
export function createProber(gpu: Gpu, samp: GPUSampler) {
  const device = gpu.gpu;
  const pipeline = (code: string) => {
    const module = device.createShaderModule({ code });
    return device.createRenderPipeline({ layout: "auto", vertex: { module }, fragment: { module, targets: [{ format: FORMAT }] } });
  };
  const prefilter = pipeline(PREFILTER);
  const half = pipeline(HALF);
  const face = target(gpu, { size: [SIZE, SIZE], format: FORMAT, depth: true, msaa: true, label: "probe face" });
  const cube = (label: string) => device.createTexture({
    label, size: [SIZE, SIZE, 6], format: FORMAT, mipLevelCount: LEVELS,
    usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_DST,
  });
  const group = (p: GPURenderPipeline, view: GPUTextureView) => device.createBindGroup({
    layout: p.getBindGroupLayout(0), entries: [{ binding: 0, resource: view }, { binding: 1, resource: samp }],
  });
  const layer = (t: GPUTexture, level: number, f: number) =>
    t.createView({ dimension: "2d", baseMipLevel: level, mipLevelCount: 1, baseArrayLayer: f, arrayLayerCount: 1 });

  return {
    target: face,
    capture(drawFace: (matrix: Mat4) => Draw[], eye: Vec3): Probe {
      const source = cube("probe source");
      const out = cube("probe");
      for (let f = 0; f < 6; f++) {
        const draws = drawFace(faceMatrix(eye, f));
        frame(gpu, (now) => now.pass({ target: face, clear: [0, 0, 0, 1] }, (pass) => draws.forEach((d) => pass.draw(d))));
        const copy = device.createCommandEncoder();
        copy.copyTextureToTexture({ texture: face.color.gpu }, { texture: source, origin: [0, 0, f] }, [SIZE, SIZE]);
        device.queue.submit([copy.finish()]);
      }
      const encoder = device.createCommandEncoder({ label: "probe" });
      const pass = (p: GPURenderPipeline, to: GPUTextureView, g: GPUBindGroup, id: number) => {
        const e = encoder.beginRenderPass({ colorAttachments: [{ view: to, loadOp: "clear", storeOp: "store" }] });
        e.setPipeline(p);
        e.setBindGroup(0, g);
        e.draw(3, 1, 0, id);
        e.end();
      };
      for (let level = 1; level < LEVELS; level++) {
        for (let f = 0; f < 6; f++) pass(half, layer(source, level, f), group(half, layer(source, level - 1, f)), 0);
      }
      const room = group(prefilter, source.createView({ dimension: "cube" }));
      for (let level = 0; level < LEVELS; level++) {
        for (let f = 0; f < 6; f++) pass(prefilter, layer(out, level, f), room, level * 6 + f);
      }
      device.queue.submit([encoder.finish()]);
      source.destroy();
      return { view: out.createView({ dimension: "cube" }), destroy: () => out.destroy() };
    },
  };
}
