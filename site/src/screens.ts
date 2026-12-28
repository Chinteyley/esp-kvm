import { sampler, texture, type Gpu, type Texture } from "vgpu";

/** A page canvas on the GPU with a full mip chain: sharp up close, no shimmer far away, and its
 * last level is the average colour, which is the light the screen gives off. */
export interface ScreenTexture {
  readonly texture: Texture;
  upload(): void;
  dispose(): void;
}

const BLIT = /* wgsl */ `
@group(0) @binding(0) var src: texture_2d<f32>;
@group(0) @binding(1) var samp: sampler;
struct Out { @builtin(position) clip: vec4f, @location(0) uv: vec2f }
@vertex fn vs(@builtin(vertex_index) i: u32) -> Out {
  let uv = vec2f(f32((i << 1u) & 2u), f32(i & 2u));
  return Out(vec4f(uv * vec2f(2.0, -2.0) + vec2f(-1.0, 1.0), 0.0, 1.0), uv);
}
@fragment fn fs(in: Out) -> @location(0) vec4f { return textureSample(src, samp, in.uv); }`;

const FORMAT = "rgba8unorm-srgb";

/** Fills levels 1.. of a texture from level 0. Raw WebGPU: vgpu targets have no mip levels. */
export function createMipmapper(gpu: Gpu) {
  const device = gpu.gpu;
  const module = device.createShaderModule({ code: BLIT, label: "mipmap" });
  const pipelines = new Map<GPUTextureFormat, GPURenderPipeline>();
  const samp = sampler(gpu, { minFilter: "linear", magFilter: "linear" });
  return {
    /** Prepares the passes once; calling the result encodes them again after each new upload. */
    prepare(tex: Texture, format: GPUTextureFormat, levels: number) {
      let pipeline = pipelines.get(format);
      if (!pipeline) {
        pipeline = device.createRenderPipeline({
          layout: "auto",
          vertex: { module },
          fragment: { module, targets: [{ format }] },
        });
        pipelines.set(format, pipeline);
      }
      const view = (level: number) => tex.gpu.createView({ baseMipLevel: level, mipLevelCount: 1 });
      const passes = Array.from({ length: levels - 1 }, (_, i) => ({
        target: view(i + 1),
        group: device.createBindGroup({
          layout: pipeline.getBindGroupLayout(0),
          entries: [{ binding: 0, resource: view(i) }, { binding: 1, resource: samp }],
        }),
      }));
      return () => {
        const encoder = device.createCommandEncoder({ label: "mipmap" });
        for (const { target, group } of passes) {
          const pass = encoder.beginRenderPass({
            colorAttachments: [{ view: target, loadOp: "clear", storeOp: "store" }],
          });
          pass.setPipeline(pipeline);
          pass.setBindGroup(0, group);
          pass.draw(3);
          pass.end();
        }
        device.queue.submit([encoder.finish()]);
      };
    },
  };
}

export type Mipmapper = ReturnType<typeof createMipmapper>;

const levelsFor = (w: number, h: number) => 1 + Math.floor(Math.log2(Math.max(w, h)));

export function screenTexture(gpu: Gpu, mips: Mipmapper, canvas: HTMLCanvasElement, label: string): ScreenTexture {
  const size = [canvas.width, canvas.height] as const;
  const levels = levelsFor(...size);
  const tex = texture(gpu, {
    kind: "2d", size, format: FORMAT, mipLevelCount: levels, label,
    usage: ["texture_binding", "copy_dst", "render_attachment"],
  });
  const fill = mips.prepare(tex, FORMAT, levels);
  return {
    texture: tex,
    upload() {
      gpu.gpu.queue.copyExternalImageToTexture({ source: canvas }, { texture: tex.gpu }, size);
      fill();
    },
    dispose: () => tex.destroy(),
  };
}

/** Moves a picture to the GPU. The picture is closed: decoded, the set would take 80 MB more. */
export function imageTexture(gpu: Gpu, mips: Mipmapper, image: ImageBitmap, srgb: boolean, label: string): Texture {
  const size = [image.width, image.height] as const;
  const levels = levelsFor(...size);
  const format = srgb ? FORMAT : "rgba8unorm";
  const tex = texture(gpu, {
    kind: "2d", size, format, mipLevelCount: levels, label,
    usage: ["texture_binding", "copy_dst", "render_attachment"],
  });
  gpu.gpu.queue.copyExternalImageToTexture({ source: image }, { texture: tex.gpu }, size);
  image.close();
  mips.prepare(tex, format, levels)();
  return tex;
}
