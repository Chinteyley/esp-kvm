import { init, type Gpu } from "vgpu";
import { cameraAt, framingFor, projectQuad, SHOTS, viewFor, type View } from "./camera";
import { loadRoomLight, loadSet } from "./load";
import { Pacer } from "./quality";
import { createRenderer, type Quality, type Renderer } from "./renderer";
import type { SetData, Theme } from "./set";
import { Stage } from "./stage";

export { SHOTS };

export interface SceneOptions {
  /** 1280x800, painted by the page. */
  monitor: HTMLCanvasElement;
  /** 585x1266, painted by the page. */
  phone: HTMLCanvasElement;
  theme: Theme;
  reducedMotion: boolean;
  onLost?: (e: unknown) => void;
}

export interface Scene {
  setProgress(p: number): void;
  monitorChanged(): void;
  phoneChanged(): void;
  /** The first switch downloads that theme's light. The picture stays as it is until then, or if that fails. */
  setTheme(t: Theme): void;
  /** Downloads a theme's light ahead of setTheme. Cheap to call again. */
  warmTheme(t: Theme): void;
  turnBoard(dx: number, dy: number): void;
  quads(): { monitor: [number, number][]; phone: [number, number][] };
  pause(): void;
  resume(): void;
  dispose(): void;
  /** Bench only: GPU milliseconds per pass, the current quality step and frames drawn so far. */
  stats(): { gpu: Record<string, number>; tier: number; drawn: number };
}

let adapter: Promise<GPUAdapter | null> | undefined;
const findAdapter = () =>
  (adapter ??= navigator.gpu?.requestAdapter({ powerPreference: "high-performance" }).catch(() => null) ?? Promise.resolve(null));

/** True when there is real WebGPU hardware. A software adapter would be slower than the stills. */
export async function supported(): Promise<boolean> {
  const a = await findAdapter();
  return a !== null && !a.info.isFallbackAdapter;
}

/** The set lies beside the built module. The dev server has the same folder at /scene/. */
const assets = () => (import.meta.env.DEV ? new URL("/scene/", location.href) : new URL(".", import.meta.url));

/** No canvas is drawn with more pixels than this. The finish pass scales up what is left. */
const MOST_PIXELS = 4.2e6;
/** Steps down when frames run long: render scale, then the cheaper passes. */
const TIERS: { scale: number; quality: Quality }[] = [
  { scale: 1, quality: "high" },
  { scale: 0.8, quality: "high" },
  { scale: 0.8, quality: "low" },
  { scale: 0.6, quality: "low" },
  { scale: 0.45, quality: "low" },
];
/** Pass times are for the bench only. */
async function open(): Promise<Gpu> {
  const timed = import.meta.env.DEV && (await findAdapter())?.features.has("timestamp-query");
  return init({ powerPreference: "high-performance", requiredFeatures: timed ? ["timestamp-query"] : [] });
}

export async function createScene(canvas: HTMLCanvasElement, o: SceneOptions): Promise<Scene> {
  // Both are awaited even when one fails, so that neither a device nor an error is left behind.
  const [opened, loaded] = await Promise.allSettled([open(), loadSet(assets(), [o.theme])]);
  if (opened.status === "rejected") throw opened.reason;
  let gpu = opened.value;
  if (loaded.status === "rejected") {
    gpu.dispose();
    throw loaded.reason;
  }
  const { poses, center, cameras, screens } = loaded.value;
  const stage = new Stage(
    { plugged: poses.Board, out: poses.BoardOut, macro: poses.BoardMacro, adapter: poses.AdapterMacro, center },
    o.theme,
    o.reducedMotion,
  );

  /** Missing while a lost device is being replaced. */
  let renderer: Renderer | undefined;
  let disposed = false;
  let paused = false;
  let onScreen = true;
  let raf = 0;
  let last = 0;
  let recovered = false;
  let drawn = 0;
  let wanted = o.theme;
  const lit = new Set([o.theme]);
  let warming = false;

  async function warmTheme(t: Theme) {
    if (lit.has(t) || warming || disposed) return;
    warming = true;
    try {
      const map = await loadRoomLight(assets(), t);
      if (!renderer) return map.close();
      renderer.addRoomLight(t, map);
      lit.add(t);
      setTheme(wanted);
    } catch {
      // Most likely offline. The next switch tries again.
    } finally {
      warming = false;
    }
  }

  function setTheme(t: Theme) {
    wanted = t;
    if (!lit.has(t)) return void warmTheme(t);
    stage.setTheme(t);
    invalidate();
  }

  async function start(set: SetData) {
    const made = await createRenderer(gpu, canvas, set, o);
    if (disposed) return made.dispose();
    renderer = made;
    renderer.upload("monitor");
    renderer.upload("phone");
    void gpu.lost.then(onLost);
    resize();
  }

  /** A driver reset is worth one fresh start. After that the page falls back to its stills. */
  async function onLost(info: GPUDeviceLostInfo) {
    if (disposed) return;
    cancelAnimationFrame(raf);
    raf = 0;
    try {
      if (recovered) throw info;
      recovered = true;
      renderer?.dispose();
      renderer = undefined;
      gpu.dispose();
      // The pictures were freed once they were on the old device. The browser's cache still has the files.
      const set = await loadSet(assets(), [...lit]);
      if (disposed) return;
      const next = await open();
      if (disposed) return next.dispose();
      gpu = next;
      await start(set);
      setTheme(wanted);
    } catch (e) {
      if (disposed) return;
      dispose();
      o.onLost?.(e);
    }
  }

  // Touch screens start on the cheap passes: a phone at 3x density gains nothing from the rest.
  const pacer = new Pacer(matchMedia("(pointer: coarse)").matches ? 2 : 0, TIERS.length - 1);

  let css: [number, number] = [1, 1];
  function resize() {
    // Layout size: the page scales the canvas with transforms, which must not count.
    css = [Math.max(1, canvas.clientWidth), Math.max(1, canvas.clientHeight)];
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const cap = Math.min(1, Math.sqrt(MOST_PIXELS / (css[0] * css[1] * dpr * dpr)));
    const { scale, quality } = TIERS[pacer.tier]!;
    renderer?.resize(Math.round(css[0] * dpr), Math.round(css[1] * dpr), scale * cap, quality);
    invalidate();
  }

  /** A window dragged to a screen of another density keeps its CSS size, so no observer reports it. */
  let density: MediaQueryList | undefined;
  function followDensity() {
    density?.removeEventListener("change", onDensity);
    density = matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`);
    density.addEventListener("change", onDensity);
  }
  function onDensity() {
    followDensity();
    resize();
  }

  function currentView(): View {
    const aspect = css[0] / css[1];
    const framing = framingFor(aspect);
    const { progress, drift } = stage.state;
    return viewFor(cameraAt(cameras, framing, progress), framing, aspect, drift);
  }

  function invalidate() {
    if (raf || !renderer || disposed || paused || !onScreen || document.hidden) return;
    raf = requestAnimationFrame(tick);
  }

  function tick(now: number) {
    raf = 0;
    if (!renderer) return;
    // The first frame after a rest has no meaningful interval.
    const dt = last && now - last < 100 ? (now - last) / 1000 : 1 / 60;
    if (last && now - last < 250 && pacer.frame(now - last)) resize();
    const moving = stage.step(dt);
    renderer.render({ ...stage.state, view: currentView(), seed: o.reducedMotion ? 0 : (now / 40) % 1 });
    drawn++;
    last = moving ? now : 0;
    if (moving) invalidate();
  }

  const onPointer = (e: PointerEvent) => {
    if (e.pointerType !== "mouse") return;
    stage.point((e.clientX / window.innerWidth) * 2 - 1, (e.clientY / window.innerHeight) * 2 - 1);
    invalidate();
  };
  const resizes = new ResizeObserver(resize);
  const visibility = new IntersectionObserver((entries) => {
    onScreen = entries.at(-1)!.isIntersecting;
    invalidate();
  });

  function dispose() {
    if (disposed) return;
    disposed = true;
    cancelAnimationFrame(raf);
    resizes.disconnect();
    visibility.disconnect();
    density?.removeEventListener("change", onDensity);
    window.removeEventListener("pointermove", onPointer);
    document.removeEventListener("visibilitychange", invalidate);
    renderer?.dispose();
    renderer = undefined;
    gpu.dispose();
  }

  try {
    await start(loaded.value);
  } catch (e) {
    dispose();
    throw e;
  }
  followDensity();
  resizes.observe(canvas);
  visibility.observe(canvas);
  window.addEventListener("pointermove", onPointer, { passive: true });
  document.addEventListener("visibilitychange", invalidate);

  return {
    setProgress(p) {
      stage.setProgress(p);
      invalidate();
    },
    monitorChanged() {
      if (disposed) return;
      renderer?.upload("monitor");
      invalidate();
    },
    phoneChanged() {
      if (disposed) return;
      renderer?.upload("phone");
      stage.startPulse();
      invalidate();
    },
    setTheme,
    warmTheme: (t) => void warmTheme(t),
    turnBoard(dx, dy) {
      stage.turn(dx, dy);
      invalidate();
    },
    quads() {
      const { viewProjection } = currentView();
      return {
        monitor: projectQuad(screens.monitor, viewProjection, ...css),
        phone: projectQuad(screens.phone, viewProjection, ...css),
      };
    },
    pause() {
      paused = true;
      cancelAnimationFrame(raf);
      raf = 0;
    },
    resume() {
      paused = false;
      invalidate();
    },
    dispose,
    stats: () => ({ gpu: renderer?.timings ?? {}, tier: pacer.tier, drawn }),
  };
}
