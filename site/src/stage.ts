import { SHOTS } from "./camera";
import {
  axisAngle, clamp, mix, mix3, quatMul, scale, slerp, smoothstep, sub, transformPoint, compose,
  type Pose, type Vec3,
} from "./math";

/** Seconds a critically damped spring takes to close most of the gap. */
const DOLLY_TIME = 0.42;
const DRIFT_TIME = 0.6;
const DRIFT = 0.018;
const PULSE_SECONDS = 0.55;

/** One critically damped spring. Unconditionally stable for any dt. */
class Spring {
  velocity = 0;
  constructor(public value: number, private readonly time: number) {}

  step(target: number, dt: number) {
    const w = 2 / this.time;
    const k = Math.exp(-w * dt);
    const d = this.value - target;
    const t = (this.velocity + w * d) * dt;
    this.velocity = (this.velocity - w * t) * k;
    this.value = target + (d + t) * k;
    if (Math.abs(this.value - target) < 1e-5 && Math.abs(this.velocity) < 1e-4) {
      this.value = target;
      this.velocity = 0;
    }
    return this.value !== target;
  }

  snap(target: number) {
    this.value = target;
    this.velocity = 0;
  }
}

/** How far the board sits in the port: 0 waiting outside, 1 seated. Plugs in as shot 1 arrives. */
export const seatAt = (p: number) => smoothstep(0.45, 0.92, p);
/** 0 in the port, 1 floating at the macro pose: out between shots 2 and 3, back in before shot 4. */
export const liftAt = (p: number) => smoothstep(2.05, 2.75, p) * (1 - smoothstep(3.2, 3.9, p));
/** The lamp over the close-up, which only burns there. */
export const lampAt = (p: number) => smoothstep(2.3, 2.95, p) * (1 - smoothstep(3.05, 3.7, p));

export interface BoardPoses {
  plugged: Pose;
  out: Pose;
  macro: Pose;
  /** Where the plug adapter lies while the bare board floats. */
  adapter: Pose;
  /** Middle of the board in its own space; it turns about this point, not about its plug. */
  center: Vec3;
}

/** The adapter leaves the port with the board, then settles beside it. */
export function adapterPose(b: BoardPoses, progress: number): Pose {
  const lift = liftAt(progress);
  if (lift === 0) return boardPose(b, progress, 0, 0);
  const back = smoothstep(0, 0.35, lift);
  const travel = smoothstep(0.2, 1, lift);
  return {
    position: mix3(mix3(b.plugged.position, b.out.position, back), b.adapter.position, travel),
    rotation: slerp(b.plugged.rotation, b.adapter.rotation, travel),
  };
}

/** The board's pose at a given progress, turned by the visitor's drag when it floats. */
export function boardPose(b: BoardPoses, progress: number, yaw: number, pitch: number): Pose {
  const lift = liftAt(progress);
  if (lift === 0) {
    const seat = seatAt(progress);
    return {
      position: mix3(b.out.position, b.plugged.position, seat),
      rotation: slerp(b.out.rotation, b.plugged.rotation, seat),
    };
  }
  // Back out of the port the way it went in, then travel.
  const back = smoothstep(0, 0.35, lift);
  const travel = smoothstep(0.2, 1, lift);
  const from = mix3(b.plugged.position, b.out.position, back);
  const turn = quatMul(axisAngle([1, 0, 0], pitch * travel), axisAngle([0, 1, 0], Math.atan2(Math.sin(yaw), Math.cos(yaw)) * travel));
  const rotation = quatMul(turn, slerp(b.plugged.rotation, b.macro.rotation, travel));
  // The macro pose places the board's middle, so turning it keeps it centred in the frame.
  const macroMiddle = transformPoint(compose(b.macro), b.center).slice(0, 3) as Vec3;
  const offset = transformPoint(compose({ position: [0, 0, 0], rotation }), b.center).slice(0, 3) as Vec3;
  return { position: mix3(from, sub(macroMiddle, offset), travel), rotation };
}

/** Everything that moves. Holds no GPU state, so it survives a lost device. */
export class Stage {
  readonly progress = new Spring(0, DOLLY_TIME);
  private target = 0;
  private shown = false;
  private readonly drift = [new Spring(0, DRIFT_TIME), new Spring(0, DRIFT_TIME)] as const;
  private pointer: [number, number] = [0, 0];
  private readonly day: Spring;
  private dayTarget: number;
  private readonly led = new Spring(0, 0.12);
  private yaw = 0;
  private pitch = 0;
  private spin: [number, number] = [0, 0];
  /** Position of the light along the cable, 0..1, or below 0 when there is none. */
  pulse = -1;

  constructor(private readonly poses: BoardPoses, theme: "night" | "day", private readonly reducedMotion: boolean) {
    this.dayTarget = theme === "day" ? 1 : 0;
    this.day = new Spring(this.dayTarget, 0.35);
  }

  /** Before the first frame it cuts: a page reloaded half way down must not fly through the room. */
  setProgress(p: number) {
    this.target = clamp(p, 0, SHOTS.length - 1);
    if (this.shown) return;
    this.progress.snap(this.target);
    this.led.snap(this.ledTarget);
  }

  setTheme(theme: "night" | "day") {
    this.dayTarget = theme === "day" ? 1 : 0;
  }

  /** Pointer position over the canvas, -1..1 on both axes. */
  point(x: number, y: number) {
    if (!this.reducedMotion) this.pointer = [x, y];
  }

  turn(dx: number, dy: number) {
    const k = 0.009;
    this.yaw += dx * k;
    this.pitch = clamp(this.pitch + dy * k, -1.1, 1.1);
    // Carried on after release. Several drag events land per frame, so blend them.
    this.spin = [mix(this.spin[0], dx * k * 60, 0.5), mix(this.spin[1], dy * k * 60, 0.5)];
  }

  startPulse() {
    if (!this.reducedMotion) this.pulse = 0;
  }

  /** Advances by dt seconds. Returns false when everything is at rest. */
  step(dt: number): boolean {
    this.shown = true;
    let moving = false;
    if (this.reducedMotion) {
      // No travel of its own: cut to the nearest shot and switch lights at once.
      this.progress.snap(Math.round(this.target));
      this.day.snap(this.dayTarget);
      this.led.snap(this.ledTarget);
      this.spin = [0, 0];
      return false;
    }
    moving = this.progress.step(this.target, dt) || moving;
    moving = this.day.step(this.dayTarget, dt) || moving;
    moving = this.led.step(this.ledTarget, dt) || moving;
    for (const i of [0, 1] as const) moving = this.drift[i].step(this.pointer[i] * DRIFT, dt) || moving;

    if (this.spin[0] !== 0 || this.spin[1] !== 0) {
      this.yaw += this.spin[0] * dt;
      this.pitch = clamp(this.pitch + this.spin[1] * dt, -1.1, 1.1);
      this.spin = scale([...this.spin, 0], Math.exp(-dt * 3.2)).slice(0, 2) as [number, number];
      if (Math.hypot(...this.spin) < 0.01) this.spin = [0, 0];
      moving = true;
    }
    if (this.pulse >= 0) {
      this.pulse += dt / PULSE_SECONDS;
      if (this.pulse > 1.15) this.pulse = -1;
      moving = true;
    }
    return moving;
  }

  private get ledTarget() {
    const p = this.progress.value;
    return seatAt(p) > 0.985 && liftAt(p) === 0 ? 1 : 0;
  }

  get state() {
    const p = this.progress.value;
    return {
      progress: p,
      drift: [this.drift[0].value, -this.drift[1].value] as [number, number],
      board: boardPose(this.poses, p, this.yaw, this.pitch),
      adapter: adapterPose(this.poses, p),
      day: clamp(this.day.value, 0, 1),
      lamp: lampAt(p),
      led: clamp(this.led.value, 0, 1),
      pulse: this.pulse,
    };
  }
}

export type StageState = Stage["state"];
