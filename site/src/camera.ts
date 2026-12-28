import {
  add, basis, clamp, frustum, lookAt, mix, mix3, multiply, scale, smoothstep, transformPoint,
  type Mat4, type Vec3,
} from "./math";

export const SHOTS = ["type", "plug", "boot", "board", "flash"] as const;
export type Shot = (typeof SHOTS)[number];
export type Framing = "wide" | "tall";

export interface Camera {
  position: Vec3;
  target: Vec3;
  /** Vertical field of view of the reference still, in degrees. */
  fovY: number;
  /** Distance to the plane that is sharp, in metres. */
  focus: number;
  /** f-number of a lens in front of a 36 mm sensor. */
  fstop?: number;
  /** Points the dolly passes on its way to the next shot. */
  via?: Vec3[];
}
export type Cameras = Record<Shot, Record<Framing, Camera>>;

/** Aspect ratios of the stills. */
export const REFERENCE: Record<Framing, number> = { wide: 1920 / 1200, tall: 1440 / 1920 };
/** Below this canvas aspect the tall framing is used. The page switches its stills at the same ratio. */
export const TALL_BELOW = 0.9;
export const NEAR = 0.03;
export const FAR = 40;

export const framingFor = (aspect: number): Framing => (aspect < TALL_BELOW ? "tall" : "wide");

/**
 * Half-extents of the view at distance 1. Matches a still laid out with `object-fit: cover`, so the
 * crossfade from still to canvas does not jump. The one exception is the tall framing on a wider
 * screen (tablets): it keeps its full height, because the calm space for text is at the bottom.
 */
export function halfExtents(framing: Framing, fovY: number, aspect: number): [number, number] {
  const h = Math.tan((fovY * Math.PI) / 360);
  if (framing === "wide" && aspect > REFERENCE.wide) {
    const w = h * REFERENCE.wide;
    return [w, w / aspect];
  }
  return [h * aspect, h];
}

/** Catmull-Rom through the shots' own points and any via points, sampled by u in 0..1. */
function along(points: Vec3[], u: number): Vec3 {
  if (points.length === 2) return mix3(points[0]!, points[1]!, u);
  const x = clamp(u, 0, 1) * (points.length - 1);
  const i = Math.min(Math.floor(x), points.length - 2);
  const t = x - i;
  const at = (k: number) => points[clamp(k, 0, points.length - 1)]!;
  const [p0, p1, p2, p3] = [at(i - 1), at(i), at(i + 1), at(i + 2)];
  return [0, 1, 2].map((a) => {
    const m1 = (p2[a]! - p0[a]!) / 2;
    const m2 = (p3[a]! - p1[a]!) / 2;
    const t2 = t * t;
    const t3 = t2 * t;
    return (2 * t3 - 3 * t2 + 1) * p1[a]! + (t3 - 2 * t2 + t) * m1 + (3 * t2 - 2 * t3) * p2[a]! + (t3 - t2) * m2;
  }) as Vec3;
}

/** The camera at progress 0..4. It rests at whole numbers and eases in and out between them. */
export function cameraAt(cameras: Cameras, framing: Framing, progress: number): Camera {
  const p = clamp(progress, 0, SHOTS.length - 1);
  const i = Math.min(Math.floor(p), SHOTS.length - 2);
  const u = smoothstep(0, 1, p - i);
  const a = cameras[SHOTS[i]!][framing];
  const b = cameras[SHOTS[i + 1]!][framing];
  return {
    position: along([a.position, ...(a.via ?? []), b.position], u),
    target: mix3(a.target, b.target, u),
    fovY: mix(a.fovY, b.fovY, u),
    // Focus distances span two orders of magnitude, so pull focus in log space.
    fstop: Math.exp(mix(Math.log(a.fstop ?? 5.6), Math.log(b.fstop ?? 5.6), u)),
    focus: Math.exp(mix(Math.log(a.focus), Math.log(b.focus), u)),
  };
}

export interface View {
  eye: Vec3;
  /** Unit vector the camera looks along. */
  forward: Vec3;
  view: Mat4;
  viewProjection: Mat4;
  half: [number, number];
  focus: number;
  /** Radius of the blur of something infinitely far away, as a fraction of the frame height. */
  blur: number;
}

/** Thin lens: the 36 mm of the sensor lie along the longer side of the reference frame, as in Blender. */
function blurOf({ fovY, focus, fstop = 5.6 }: Camera, framing: Framing): number {
  const h = Math.tan((fovY * Math.PI) / 360);
  const focal = 0.018 / (h * Math.max(REFERENCE[framing], 1));
  return focal / fstop / (4 * focus * h);
}

/** `drift` slides the camera sideways and up while it keeps looking at the target, in fractions of the focus distance. */
export function viewFor(camera: Camera, framing: Framing, aspect: number, drift: [number, number] = [0, 0]): View {
  const { right, up } = basis(camera.position, camera.target);
  const eye = add(camera.position, add(scale(right, drift[0] * camera.focus), scale(up, drift[1] * camera.focus)));
  const view = lookAt(eye, camera.target);
  const half = halfExtents(framing, camera.fovY, aspect);
  const projection = frustum(-half[0], half[0], -half[1], half[1], NEAR, FAR);
  return { eye, forward: scale(basis(eye, camera.target).back, -1), view, viewProjection: multiply(projection, view), half, focus: camera.focus, blur: blurOf(camera, framing) };
}

export type Quad = [Vec3, Vec3, Vec3, Vec3];

/** Corners in CSS px (or any unit `width` and `height` are in). Empty when a corner is behind the camera. */
export function projectQuad(quad: Quad, viewProjection: Mat4, width: number, height: number): [number, number][] {
  const out: [number, number][] = [];
  for (const corner of quad) {
    const [x, y, , w] = transformPoint(viewProjection, corner);
    if (w < NEAR) return [];
    out.push([((x / w) * 0.5 + 0.5) * width, (0.5 - (y / w) * 0.5) * height]);
  }
  return out;
}
