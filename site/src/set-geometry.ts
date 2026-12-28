import { geometry, type Gpu } from "vgpu";
import { STRIDE, type Mesh } from "./set";

export const meshGeometry = (gpu: Gpu, mesh: Mesh) =>
  geometry(gpu, {
    label: mesh.node,
    buffers: [{
      data: mesh.vertices,
      stride: STRIDE,
      attributes: {
        // Locations are spelled out because the shader build shortens attribute names.
        position: { format: "float32x3", location: 0 },
        normal: { format: "snorm8x4", location: 1 },
        uv0: { format: "float32x2", location: 2 },
        uv1: { format: "unorm16x2", location: 3 },
      },
    }],
    indices: mesh.indices,
  });
