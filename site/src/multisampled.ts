import { texture, type Gpu, type Target } from "vgpu";

const SAMPLES = 4;
const DEPTH = "depth24plus";

/**
 * Draws into `resolved` with depth and four samples per pixel. vgpu can do that too, but not with
 * attachments that live only while a pass runs. Those take no memory on GPUs that draw in tiles,
 * which here are three quarters of all the memory for a frame.
 */
export function multisampled(gpu: Gpu, resolved: Target): Target {
  const usage = GPUTextureUsage.RENDER_ATTACHMENT | (GPUTextureUsage.TRANSIENT_ATTACHMENT ?? 0);
  const make = (format: GPUTextureFormat, label: string) =>
    gpu.gpu.createTexture({ label, size: [...resolved.size], format, sampleCount: SAMPLES, usage });
  const makeAll = () => ({ color: make(resolved.format, "samples"), depth: make(DEPTH, "sample depth") });
  let samples = makeAll();
  const free = () => Object.values(samples).forEach((t) => t.destroy());
  // vgpu reads the depth format of a target from a texture. This one is never drawn to.
  const depth = texture(gpu, { kind: "2d", size: [1, 1], format: DEPTH, usage: ["render_attachment"] });

  return {
    gpu: resolved.gpu,
    get size() { return resolved.size; },
    get texelSize() { return resolved.texelSize; },
    get color() { return resolved.color; },
    get colors() { return resolved.colors; },
    depth,
    format: resolved.format,
    sampleCount: SAMPLES,
    clearColor: resolved.clearColor,
    resourceIdentity: resolved.resourceIdentity,
    resize(size) {
      if (size[0] === resolved.size[0] && size[1] === resolved.size[1]) return;
      resolved.resize(size);
      free();
      samples = makeAll();
    },
    onDestroy: (cb) => resolved.onDestroy(cb),
    renderPassDescriptor: ({ clear = [0, 0, 0, 1], clearDepth = 1 } = {}) => ({
      colorAttachments: [{
        view: samples.color.createView(),
        resolveTarget: resolved.color.createView(),
        clearValue: clear as GPUColor,
        loadOp: "clear",
        storeOp: "discard",
      }],
      depthStencilAttachment: { view: samples.depth.createView(), depthClearValue: clearDepth, depthLoadOp: "clear", depthStoreOp: "discard" },
    }),
  };
}
