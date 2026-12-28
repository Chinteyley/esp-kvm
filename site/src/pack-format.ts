import type { Cameras, Quad } from "./camera";
import type { Pose, Vec3 } from "./math";
import { STRIDE, type LightScale, type Material, type Mesh } from "./set";

/** Layout of set.bin, shared by the packer and the loader so the two cannot drift apart. */

/** Two area light tables of rgba16float texels come first in the body. */
export const LTC_SIZE = 32;
export const LTC_BYTES = LTC_SIZE * LTC_SIZE * 8;

export interface PackedMesh {
  node: string;
  material: number;
  /** Lit in real time instead of by the light maps. */
  live: boolean;
  /** Flat status lights, see Mesh. */
  lights: boolean;
  vertices: number;
  indices: number;
  /** min and size of the position and uv0 boxes the 16-bit values span. */
  box: number[];
}

export interface PackedHeader {
  materials: Material[];
  meshes: PackedMesh[];
  images: string[];
  poses: Record<string, Pose>;
  screens: { monitor: Quad; phone: Quad };
  center: Vec3;
  cameras: Cameras;
  lightScale: LightScale;
}

/** 16-bit channels: position xyz, uv0 xy, uv1 xy. Then normal xyz as bytes. Then 32-bit indices. */
const WORDS = 7;
const NORMALS = 3;

const zigzag = (v: number) => (v << 1) ^ (v >> 31);
const unzigzag = (v: number) => (v >>> 1) ^ -(v & 1);

interface Raw {
  position: Float64Array;
  normal: Float64Array;
  uv0: Float64Array;
  uv1: Float64Array;
  indices: Uint32Array;
  /** Source vertex of each output vertex. */
  order: Uint32Array;
  /** Whether uv1 is used. */
  mapped: boolean;
}

export function encodeStreams(raw: Raw) {
  const n = raw.order.length;
  const box: number[] = [];
  const channels: { data: Float64Array; width: number; at: number; min: number; size: number }[] = [];
  const add = (data: Float64Array, width: number, fixed: boolean, zero = false) => {
    for (let c = 0; c < width; c++) {
      let lo = Infinity;
      let hi = -Infinity;
      for (let i = c; i < data.length; i += width) {
        lo = Math.min(lo, data[i]!);
        hi = Math.max(hi, data[i]!);
      }
      if (fixed) [lo, hi] = [0, 1];
      channels.push({ data, width, at: c, min: lo, size: zero ? Infinity : hi - lo || 1 });
      if (!fixed) box.push(+lo.toPrecision(9), +(hi - lo).toPrecision(9));
    }
  };
  add(raw.position, 3, false);
  add(raw.uv0, 2, false);
  add(raw.uv1, 2, true, !raw.mapped);

  // One plane per byte: low and high bytes of the deltas compress far better apart.
  const bytes = new Uint8Array(n * (WORDS * 2 + NORMALS) + raw.indices.length * 4);
  let at = 0;
  for (const { data, width, at: c, min, size } of channels) {
    let previous = 0;
    for (let i = 0; i < n; i++) {
      const v = Math.round(Math.min(Math.max((data[raw.order[i]! * width + c]! - min) / size, 0), 1) * 65535);
      const d = zigzag(((v - previous) << 16) >> 16) & 0xffff;
      bytes[at + i] = d & 255;
      bytes[at + n + i] = d >> 8;
      previous = v;
    }
    at += n * 2;
  }
  for (let c = 0; c < NORMALS; c++) {
    let previous = 0;
    for (let i = 0; i < n; i++) {
      const v = Math.round(raw.normal[raw.order[i]! * 3 + c]! * 127);
      bytes[at + i] = zigzag(((v - previous) << 24) >> 24) & 255;
      previous = v;
    }
    at += n;
  }
  // Indices are coded against the highest vertex seen so far: mostly 0, 1 or a small step back.
  const k = raw.indices.length;
  let next = 0;
  raw.indices.forEach((v, i) => {
    const d = next - v;
    if (d < 0) throw new Error("indices are not in fetch order");
    if (v === next) next++;
    for (let b = 0; b < 4; b++) bytes[at + b * k + i] = (d >>> (b * 8)) & 255;
  });
  return { mesh: { vertices: n, indices: k, box }, bytes };
}

export function decodeStreams(mesh: PackedMesh, bytes: Uint8Array, start: number): { mesh: Mesh; end: number } {
  const { vertices: n, indices: k, box } = mesh;
  const vertices = new ArrayBuffer(n * STRIDE);
  const f32 = new Float32Array(vertices);
  const i8 = new Int8Array(vertices);
  const u16 = new Uint16Array(vertices);
  let at = start;
  for (let c = 0; c < WORDS; c++) {
    let v = 0;
    const scaled = c < 5;
    const min = scaled ? box[c * 2]! : 0;
    const step = scaled ? box[c * 2 + 1]! / 65535 : 1;
    // Float words 0..2 hold the position, 4..5 uv0. uv1 sits at half-words 12 and 13.
    const slot = c < 3 ? c : c + 1;
    for (let i = 0; i < n; i++) {
      v = (v + unzigzag(bytes[at + i]! | (bytes[at + n + i]! << 8))) & 0xffff;
      if (scaled) f32[(i * STRIDE) / 4 + slot] = min + v * step;
      else u16[(i * STRIDE) / 2 + 12 + c - 5] = v;
    }
    at += n * 2;
  }
  for (let c = 0; c < NORMALS; c++) {
    let v = 0;
    for (let i = 0; i < n; i++) {
      v = ((v + unzigzag(bytes[at + i]!)) << 24) >> 24;
      i8[i * STRIDE + 12 + c] = v;
    }
    at += n;
  }
  const indices = new Uint32Array(k);
  let next = 0;
  for (let i = 0; i < k; i++) {
    const d = bytes[at + i]! | (bytes[at + k + i]! << 8) | (bytes[at + 2 * k + i]! << 16) | (bytes[at + 3 * k + i]! << 24);
    const v = next - d;
    if (d === 0) next++;
    indices[i] = v;
  }
  return { mesh: { node: mesh.node, material: mesh.material, live: mesh.live, lights: mesh.lights, vertices, indices }, end: at + k * 4 };
}
