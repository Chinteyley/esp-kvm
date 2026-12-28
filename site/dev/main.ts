import { createScene, SHOTS, supported, type Scene } from "../src/scene";
import { canvasOf, paintMonitor, paintPhone } from "./screens";

/** Bench page: ?p=0..4&theme=night|day&screen=login|bios|blank. `window.bench` drives it. */
const q = new URLSearchParams(location.search);
const blank = q.get("screen") === "blank";
const monitor = canvasOf(1280, 800);
const phone = canvasOf(585, 1266);
const screen = (q.get("screen") ?? "login") as "login" | "bios" | "blank";
paintMonitor(monitor, screen);
paintPhone(phone, blank ? "blank" : "keys");

declare global {
  interface Window {
    bench?: { scene: Scene; SHOTS: typeof SHOTS; type(key: string, text: string): void; firstFrame: number; devices: GPUDevice[]; monitor: HTMLCanvasElement; phone: HTMLCanvasElement; lost: unknown[] };
  }
}

// Lets a check pull the device away, as a driver reset would.
const devices: GPUDevice[] = [];
const request = GPUAdapter.prototype.requestDevice;
GPUAdapter.prototype.requestDevice = async function (d) {
  const device = await request.call(this, d);
  devices.push(device);
  return device;
};

const lost: unknown[] = [];
const started = performance.now();
if (!(await supported())) document.title = "no webgpu";
else {
  const scene = await createScene(document.querySelector<HTMLCanvasElement>("#view")!, {
    monitor, phone,
    theme: q.get("theme") === "day" ? "day" : "night",
    reducedMotion: q.has("still"),
    onLost: (e) => lost.push(e),
  });
  scene.setProgress(Number(q.get("p") ?? 0));
  await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  window.bench = {
    scene,
    monitor,
    phone,
    devices,
    lost,
    SHOTS,
    firstFrame: performance.now() - started,
    type(key, text) {
      paintPhone(phone, "keys", key);
      scene.phoneChanged();
      paintMonitor(monitor, screen, text);
      scene.monitorChanged();
    },
  };
  document.title = "ready";
}
