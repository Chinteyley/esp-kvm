import type { Cameras, Quad } from "./camera";
import type { Pose, Vec3 } from "./math";

export type Theme = "night" | "day";

/** Interleaved vertex: position f32x3, normal snorm8x4, uv0 f32x2, uv1 unorm16x2. */
export const STRIDE = 28;

export interface Material {
  name: string;
  /** Linear base colour. */
  color: Vec3;
  metallic: number;
  roughness: number;
  emissive: Vec3;
  /** Under the day theme. The ceiling panels are off at night. */
  emissiveDay: Vec3;
  /** Indices into `SetData.images`, or -1. */
  colorMap: number;
  ormMap: number;
  emissiveMap: number;
}

export interface Mesh {
  node: string;
  material: number;
  live: boolean;
  /** Flat status lights. uv0 holds how far each corner is from the middle of its light, in metres along y and z. */
  lights: boolean;
  /** World space, or the board's own space for the nodes that move with it. */
  vertices: ArrayBuffer;
  indices: Uint32Array<ArrayBuffer>;
}

export interface LightScale {
  night: number;
  day: number;
  monitor: number;
  phone: number;
  led: number;
}

export interface SetData {
  materials: Material[];
  meshes: Mesh[];
  images: ImageBitmap[];
  /** The room's light under each theme that was asked for. */
  roomLight: Partial<Record<Theme, ImageBitmap>>;
  /** What the screens and the board's LED light. */
  localLight: ImageBitmap;
  /** World poses: Board (plugged in), BoardOut, BoardMacro, AdapterMacro. */
  poses: Record<"Board" | "BoardOut" | "BoardMacro" | "AdapterMacro", Pose>;
  /** Middle of the board in its own space. It turns about this point, not about its plug. */
  center: Vec3;
  screens: { monitor: Quad; phone: Quad };
  cameras: Cameras;
  lightScale: LightScale;
  /** Area light tables: matrix and amplitude, rgba16float. */
  ltc: [Uint8Array<ArrayBuffer>, Uint8Array<ArrayBuffer>];
}
