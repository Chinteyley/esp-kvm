import {
  bundle, draw, effect, frame, sampler, surface, target, texture, timer, uniforms,
  type Bundle, type Draw, type Effect, type Gpu, type Target, type Texture,
} from "vgpu";
import type { Quad, View } from "./camera";
import { add, basis, compose, identity, multiply, scale, sub, transformPoint, type Mat4, type Vec3 } from "./math";
import { LTC_SIZE } from "./pack-format";
import { blankProbe, createProber } from "./probe";
import { createMipmapper, imageTexture, screenTexture } from "./screens";
import { multisampled } from "./multisampled";
import { STRIDE, type Mesh, type SetData, type Theme } from "./set";
import { meshGeometry } from "./set-geometry";
import bloomDown from "./shaders/bloom-down.wgsl";
import bloomUp from "./shaders/bloom-up.wgsl";
import finishShader from "./shaders/finish.wgsl";
import fillShader from "./shaders/lens-fill.wgsl";
import gatherShader from "./shaders/lens-gather.wgsl";
import reachShader from "./shaders/lens-reach.wgsl";
import halfShader from "./shaders/lens-half.wgsl";
import mirrorCopy from "./shaders/mirror-copy.wgsl";
import screenShader from "./shaders/screen.wgsl";
import setShader from "./shaders/set.wgsl";
import type { StageState } from "./stage";

export type Quality = "high" | "low";

export interface FrameState extends StageState {
  view: View;
  /** Changes the grain. Held still under reduced motion. */
  seed: number;
}

/** Draws the set on one device. The scene makes a new one when the device is lost. */
export interface Renderer {
  resize(width: number, height: number, renderScale: number, quality: Quality): void;
  upload(which: "monitor" | "phone"): void;
  /** Adds the room's light for a theme. Without it that theme is black. */
  addRoomLight(theme: Theme, map: ImageBitmap): void;
  render(state: FrameState): void;
  /** GPU milliseconds per pass, when the device can time them. For the bench. */
  timings: Record<string, number>;
  dispose(): void;
}

/** The look, tuned beside renders of the same set from Blender. */
const LOOK = {
  /** In stops. */
  exposure: { night: 1.1, day: 0.15 },
  /** Radiance of a white pixel, and of the board's LED. */
  monitor: { night: 2, day: 5 },
  phone: { night: 1.3, day: 4.2 },
  led: { night: 10, day: 20 },
  /** The lamp over the board's close-up: where, what it points at, half its size, radiance. */
  lamp: { at: [0.36, 1.1, -1.66], aim: [0.475, 0.875, -1.7], size: [0.08, 0.05], strength: 5.97 } as {
    at: Vec3; aim: Vec3; size: [number, number]; strength: number;
  },
  haze: 0.005,
  bloom: { night: 0.05, day: 0.015 },
  bloomThreshold: 3,
  vignette: 0.12,
  grain: 0.022,
  saturation: 1.0,
  /** Largest blur radius as a fraction of the frame height. */
  blurLimit: 0.028,
};

const TAPS: Record<Quality, number> = { high: 56, low: 22 };
const between = (v: { night: number; day: number }, day: number) => v.night + (v.day - v.night) * day;
const BLOOM_LEVELS = 5;
const MIRROR_LEVELS = 5;
const HDR = "rgba16float";

/** The probes stand in the middle of the aisle, near the cart. */
const PROBE_AT: Vec3 = [0.2, 1.15, -1.1];

const half = (size: readonly [number, number], k = 1): [number, number] =>
  [Math.max(1, Math.ceil(size[0] / 2 ** k)), Math.max(1, Math.ceil(size[1] / 2 ** k))];

/** Centre and half extents of a screen, as an area light that shines away from its glass. */
function lightOf([tl, tr, br, bl]: Quad) {
  const centre = scale(add(add(tl, tr), add(br, bl)), 0.25);
  return { centre, x: scale(sub(tr, tl), 0.5), y: scale(sub(tl, bl), 0.5) };
}

function middle(meshes: Mesh[]): Vec3 {
  let sum: Vec3 = [0, 0, 0];
  let n = 0;
  for (const { vertices } of meshes) {
    const f = new Float32Array(vertices);
    for (let i = 0; i < f.length; i += STRIDE / 4, n++) sum = add(sum, [f[i]!, f[i + 1]!, f[i + 2]!]);
  }
  return scale(sum, 1 / Math.max(n, 1));
}

/** The work lamp is a thin strip that shines straight down; its size comes from the model. */
function workLamp(set: SetData) {
  const material = set.materials.findIndex((m) => m.name === "worklamp");
  const mesh = set.meshes.find((m) => m.material === material);
  if (!mesh) throw new Error("the set has no work lamp");
  const f = new Float32Array(mesh.vertices);
  const x = f.filter((_, i) => i % (STRIDE / 4) === 0);
  const z = f.filter((_, i) => i % (STRIDE / 4) === 2);
  const [x0, x1, z0, z1] = [Math.min(...x), Math.max(...x), Math.min(...z), Math.max(...z)];
  return {
    workCentre: [(x0 + x1) / 2, f[1]!, (z0 + z1) / 2, set.materials[material]!.emissive[2]],
    workX: [(x1 - x0) / 2, 0, 0, 0],
    workY: [0, 0, (z1 - z0) / 2, 0],
  };
}

function dataTexture(gpu: Gpu, size: number, format: GPUTextureFormat, data: Uint8Array<ArrayBuffer>, bytesPerRow: number): Texture {
  const t = texture(gpu, { kind: "2d", size: [size, size], format, usage: ["texture_binding", "copy_dst"] });
  gpu.gpu.queue.writeTexture({ texture: t.gpu }, data, { bytesPerRow }, [size, size]);
  return t;
}

export async function createRenderer(
  gpu: Gpu, canvas: HTMLCanvasElement, set: SetData, sources: { monitor: HTMLCanvasElement; phone: HTMLCanvasElement },
): Promise<Renderer> {
  const out = surface(gpu, canvas, { autoResize: false, alphaMode: "opaque" });
  const mips = createMipmapper(gpu);
  const tight = sampler(gpu, { minFilter: "linear", magFilter: "linear", mipmapFilter: "linear" });
  const tiled = sampler(gpu, {
    addressModeU: "repeat", addressModeV: "repeat",
    minFilter: "linear", magFilter: "linear", mipmapFilter: "linear", maxAnisotropy: 8,
  });
  const fine = sampler(gpu, { minFilter: "linear", magFilter: "linear", mipmapFilter: "linear", maxAnisotropy: 8 });

  // --- textures -------------------------------------------------------------------------------
  const white = dataTexture(gpu, 1, "rgba8unorm", new Uint8Array([255, 255, 255, 255]), 4);
  const screens = {
    monitor: screenTexture(gpu, mips, sources.monitor, "monitor"),
    phone: screenTexture(gpu, mips, sources.phone, "phone"),
  };
  const coloured = new Set(set.materials.flatMap((m) => [m.colorMap, m.emissiveMap]));
  const images = set.images.map((image, i) => imageTexture(gpu, mips, image, coloured.has(i), `image ${i}`));
  const localLight = imageTexture(gpu, mips, set.localLight, false, "light local");
  const imageAt = (i: number) => (i < 0 ? white : images[i]!);
  const ltc = set.ltc.map((data) => dataTexture(gpu, LTC_SIZE, HDR, data, LTC_SIZE * 8));

  // --- shared values --------------------------------------------------------------------------
  const monitor = lightOf(set.screens.monitor);
  const phone = lightOf(set.screens.phone);
  const lamp = basis(LOOK.lamp.at, LOOK.lamp.aim);
  const work = workLamp(set);
  const s = set.lightScale;
  const constant = {
    monitorX: [...monitor.x, 0],
    monitorY: [...monitor.y, 0],
    phoneX: [...phone.x, 0],
    phoneY: [...phone.y, 0],
    // It shines along its own view axis, so its right is the viewer's left.
    lampX: [...scale(lamp.right, -LOOK.lamp.size[0]), 0],
    lampY: [...scale(lamp.up, LOOK.lamp.size[1]), 0],
    ...work,
    scale: [s.night, s.day, s.monitor, s.phone],
    probeMin: [-0.92, 0, -8.4, 0],
    probeMax: [0.92, 2.75, 3.2, 0],
    probeAt: [...PROBE_AT, 1],
  };
  const glowing = (day: number, lit: number) => ({
    monitorCentre: [...monitor.centre, between(LOOK.monitor, day)],
    phoneCentre: [...phone.centre, between(LOOK.phone, day)],
    lampCentre: [...LOOK.lamp.at, LOOK.lamp.strength * lit],
  });
  const globalsFor = (viewProjection: Mat4, eye: Vec3, day: number) => ({
    ...constant,
    ...glowing(day, 0),
    viewProjection,
    eye: [...eye, day],
    led: [0, -10, 0, 0],
    misc: [s.led, 0, -1, 0],
    lens: [1, 0, 0, 0],
    frame: [1, 1, 0, 0],
    forward: [0, 0, -1, 0],
    shadow: [[0, -10, 0, 0], [0, -10, 0, 0], [0, -10, 0, 0]],
  });
  const main = uniforms(gpu, globalsFor(identity(), [0, 0, 0], 0));
  const mirrored = uniforms(gpu, globalsFor(identity(), [0, 0, 0], 0));
  const probing = uniforms(gpu, globalsFor(identity(), [0, 0, 0], 0));

  // --- targets --------------------------------------------------------------------------------
  const picture = target(gpu, { size: [8, 8], format: HDR, label: "picture" });
  /** The mirrored view is drawn into a corner of the same target first, so it costs no memory of its own. */
  const scene = multisampled(gpu, picture);
  /** Half-size copy of the picture, which the lens blur then takes the place of. */
  const halved = target(gpu, { size: [4, 4], format: HDR, label: "half" });
  const rough = target(gpu, { size: [4, 4], format: HDR, label: "rough blur" });
  const reach = target(gpu, { size: [2, 2], format: HDR, label: "reach" });
  const blooms = Array.from({ length: BLOOM_LEVELS }, (_, i) => target(gpu, { size: [2, 2], format: HDR, label: `bloom ${i}` }));
  const steps = Array.from({ length: MIRROR_LEVELS }, (_, i) => target(gpu, { size: [2, 2], format: HDR, label: `mirror ${i + 1}` }));
  let mirrorSize: [number, number] = [1, 1];
  /** The mirror and its blurred copies as levels of one texture, so the floor can pick any blur. One texel without a mirror. */
  const makeChain = () => texture(gpu, {
    kind: "2d", size: mirrorSize, format: HDR, mipLevelCount: mirrorSize[0] > 1 ? MIRROR_LEVELS + 1 : 1, usage: ["texture_binding", "copy_dst"],
  });
  let mirrorChain = makeChain();

  // --- the set --------------------------------------------------------------------------------
  const blank = blankProbe(gpu);
  const probes = [blank];
  const moving = (m: Mesh) => m.node.startsWith("Board");
  const make = (mesh: Mesh, geometry: ReturnType<typeof meshGeometry>, pass: 0 | 1 | 2): Draw => {
    const m = set.materials[mesh.material]!;
    return draw(gpu, {
      label: `${mesh.node} ${m.name}`,
      shader: setShader,
      geometry,
      // Mirrored and cube views turn the winding around.
      cull: pass === 0 ? "back" : "none",
      constants: { LIVE: mesh.live, LIGHTS: mesh.lights, FLOOR: m.name === "floor", PASS: pass },
      set: {
        globals: [main, mirrored, probing][pass],
        model: {
          matrix: identity(),
          color: [...m.color, m.metallic],
          emissive: [...m.emissive, m.roughness],
          emissiveDay: [...m.emissiveDay, 0],
          flags: [mesh.node === "Cable" ? 1 : 0, m.name === "boardled" ? 1 : 0, m.name === "panel" ? 1 : 0, m.name === "black" ? 1 : 0],
        },
        tight, tiled,
        // White stands in for the room's light until addRoomLight.
        lightNight: white,
        lightDay: white,
        lightLocal: localLight,
        colorMap: imageAt(m.colorMap),
        ormMap: imageAt(m.ormMap),
        emissiveMap: imageAt(m.emissiveMap),
        probeNight: blank.view,
        probeDay: blank.view,
        monitor: screens.monitor.texture,
        phone: screens.phone.texture,
        ltcMatrix: ltc[0],
        ltcAmplitude: ltc[1],
        reflection: mirrorChain,
      },
    });
  };
  const items = set.meshes.map((mesh) => {
    const geometry = meshGeometry(gpu, mesh);
    const floor = set.materials[mesh.material]!.name === "floor";
    return {
      mesh,
      main: make(mesh, geometry, 0),
      mirror: floor ? undefined : make(mesh, geometry, 1),
      probe: mesh.live ? undefined : make(mesh, geometry, 2),
    };
  });
  const makeScreen = (which: "monitor" | "phone", pass: 0 | 1) =>
    draw(gpu, {
      label: which, shader: screenShader, vertices: 6, constants: { PASS: pass },
      set: {
        globals: pass ? mirrored : main,
        screen: {
          corners: set.screens[which].map((c) => [...c, 1]),
          look: which === "monitor" ? [0.004, 1.6, -0.6, 0] : [0.058, 9 / 19.5, -0.6, 1],
        },
        picture: screens[which].texture,
        fine,
        probeNight: blank.view,
        probeDay: blank.view,
      },
    });
  const glass = (["monitor", "phone"] as const).map((w) => ({ main: makeScreen(w, 0), mirror: makeScreen(w, 1) }));
  // Props first: they hide a good part of the racks and the room.
  const backdrop = (m: Mesh) => (m.node === "Room" ? 2 : m.node === "Racks" ? 1 : 0);
  const still = items.filter((i) => !moving(i.mesh)).sort((a, b) => backdrop(a.mesh) - backdrop(b.mesh));
  const board = items.filter((i) => moving(i.mesh));
  const ledAt = middle(set.meshes.filter((m) => m.node === "BoardLed"));

  // --- picture passes -------------------------------------------------------------------------
  const fx = (shader: Parameters<typeof effect>[1], values: Record<string, unknown>, options = {}) => effect(gpu, shader, { set: values, ...options });
  const toHalf = fx(halfShader, { scene: picture });
  const gather: Record<Quality, Effect> = {
    high: fx(gatherShader, { half: halved, tight, reach, lens: { size: [1, 1, 1, 0] } }, { constants: { TAPS: TAPS.high } }),
    low: fx(gatherShader, { half: halved, tight, reach, lens: { size: [1, 1, 1, 0] } }, { constants: { TAPS: TAPS.low } }),
  };
  const widest = fx(reachShader, { half: halved, tile: { side: [1, 0, 0, 0] } });
  const fill = fx(fillShader, { src: rough, tight, reach, lens: { size: [1, 1, 1, 0] } });
  const downs = blooms.map((_, i) => fx(bloomDown, {
    src: i ? blooms[i - 1] : halved, tight, params: { texel: [1, 1], threshold: i ? 0 : LOOK.bloomThreshold },
  }));
  const ups = blooms.slice(1).map((src) => fx(bloomUp, { src, tight, params: { texel: [1, 1], gain: 0.9 } }, { blend: "additive" }));
  const mirrorDowns = steps.map((_, i) => fx(mirrorCopy, { src: i ? steps[i - 1] : mirrorChain, tight, params: { texel: [1, 1] } }));
  const finish = fx(finishShader, {
    scene: picture, blurred: halved, bloom: blooms[0], tight,
    finish: { look: [1, LOOK.bloom.night, LOOK.vignette, LOOK.grain], film: [0, LOOK.saturation, 0, 0] },
  });

  const prober = createProber(gpu, tight);
  await Promise.all([
    ...items.flatMap((i) => [i.main.compile(scene), i.mirror?.compile(scene), i.probe?.compile(prober.target)]),
    ...glass.flatMap((g) => [g.main.compile(scene), g.mirror.compile(scene)]),
    toHalf.compile(halved),
    widest.compile(reach),
    gather.high.compile(rough),
    gather.low.compile(rough),
    fill.compile(halved),
    ...downs.map((d) => d.compile(blooms[0]!)),
    ...ups.map((u) => u.compile(blooms[0]!)),
    ...mirrorDowns.map((d) => d.compile(steps[0]!)),
    finish.compile(out),
  ]);

  // --- state ----------------------------------------------------------------------------------
  let quality: Quality = "high";
  let bundles: { main: Bundle; mirror: Bundle } | undefined;
  const clock = gpu.device.features.has("timestamp-query") ? timer(gpu) : undefined;
  const timings: Record<string, number> = {};
  clock?.onResults((spans) => Object.assign(timings, spans));

  const record = () => {
    bundles = {
      main: bundle(gpu, { target: scene }, (b) => {
        for (const i of still) b.draw(i.main);
        for (const g of glass) b.draw(g.main);
      }),
      mirror: bundle(gpu, { target: scene }, (b) => {
        for (const i of still) if (i.mirror) b.draw(i.mirror);
        for (const g of glass) b.draw(g.mirror);
      }),
    };
  };

  const copyToChain = (from: Target[], first: number) => {
    const copy = gpu.gpu.createCommandEncoder({ label: "mirror levels" });
    from.forEach((t, i) =>
      copy.copyTextureToTexture({ texture: t.color.gpu }, { texture: mirrorChain.gpu, mipLevel: first + i }, half(mirrorSize, first + i)));
    gpu.gpu.queue.submit([copy.finish()]);
  };

  const pass = (f: Parameters<Parameters<typeof frame>[1] & object>[0], to: Target, e: Effect, name: string, keep = false) =>
    f.pass({ target: to, ...(keep && { clear: false }), ...(clock && { timer: clock.span(name) }) }, e);

  function addRoomLight(theme: Theme, map: ImageBitmap) {
    const light = { [theme === "day" ? "lightDay" : "lightNight"]: imageTexture(gpu, mips, map, false, `light ${theme}`) };
    const drawn = items.flatMap((i) => [i.main, i.mirror]);
    for (const d of [...drawn, ...items.map((i) => i.probe)]) d?.set(light);
    const probe = prober.capture((viewProjection) => {
      probing.set(globalsFor(viewProjection, PROBE_AT, theme === "day" ? 1 : 0));
      return still.flatMap((i) => i.probe ?? []);
    }, PROBE_AT);
    probes.push(probe);
    for (const d of [...drawn, ...glass.flatMap((g) => [g.main, g.mirror])]) {
      d?.set({ [theme === "day" ? "probeDay" : "probeNight"]: probe.view });
    }
    if (bundles) record();
  }
  for (const [theme, map] of Object.entries(set.roomLight)) addRoomLight(theme as Theme, map);

  return {
    timings,
    addRoomLight,

    resize(width, height, renderScale, wanted) {
      out.resize([width, height]);
      // At least 64, so that the mirror always fits in.
      const size: [number, number] = [Math.max(64, Math.round(width * renderScale)), Math.max(64, Math.round(height * renderScale))];
      if (bundles && quality === wanted && size[0] === scene.size[0] && size[1] === scene.size[1]) return;
      quality = wanted;
      scene.resize(size);
      halved.resize(half(size));
      rough.resize(half(size));
      blooms.forEach((b, i) => b.resize(half(size, i + 2)));
      downs.forEach((d, i) => d.set({ params: { texel: (i ? blooms[i - 1]! : halved).texelSize } }));
      ups.forEach((u, i) => u.set({ params: { texel: blooms[i + 1]!.texelSize } }));
      const limit = LOOK.blurLimit * halved.size[1];
      const side = Math.ceil(limit);
      reach.resize([Math.ceil(halved.size[0] / side), Math.ceil(halved.size[1] / side)]);
      widest.set({ tile: { side: [side, 0, 0, 0] } });
      // The taps lie on a golden spiral, sqrt(pi / taps) radii apart.
      const lens = { size: [limit, halved.size[1], side, 1.1 * Math.sqrt(Math.PI / TAPS[quality])] };
      for (const e of [gather[quality], fill]) e.set({ lens });

      // Level sizes must halve exactly, so the mirror is a multiple of 32.
      mirrorSize = quality === "high" ? half(size).map((v) => Math.ceil(v / 32) * 32) as [number, number] : [1, 1];
      steps.forEach((t, i) => t.resize(half(mirrorSize, i + 1)));
      const old = mirrorChain;
      mirrorChain = makeChain();
      mirrorDowns.forEach((d, i) => d.set({
        ...(i === 0 && { src: mirrorChain }),
        params: { texel: i ? steps[i - 1]!.texelSize : mirrorSize.map((v) => 1 / v) },
      }));
      for (const i of items) {
        i.main.set({ reflection: mirrorChain });
        i.mirror?.set({ reflection: white });
        i.probe?.set({ reflection: white });
      }
      old.destroy();
      record();
    },

    upload: (which) => screens[which].upload(),

    render({ view, board: boardAt, adapter, day, lamp: lampLit, led, pulse, seed }) {
      const boardMatrix = compose(boardAt);
      const adapterMatrix = compose(adapter);
      for (const i of board) {
        const model = { matrix: i.mesh.node === "BoardAdapter" ? adapterMatrix : boardMatrix };
        i.main.set({ model });
        i.mirror?.set({ model });
      }
      const place = (p: Vec3) => transformPoint(boardMatrix, p).slice(0, 3) as Vec3;
      const withMirror = quality === "high";
      const shared = {
        ...glowing(day, lampLit),
        led: [...place(ledAt), led],
        misc: [s.led, LOOK.haze, pulse, between(LOOK.led, day)],
        shadow: [-0.0065, 0, 0.0065].map((z) => [...place(add(set.center, [0, 0, z])), 0.0085]),
        forward: [...view.forward, withMirror ? 1 : 0],
      };
      main.set({
        ...shared,
        viewProjection: view.viewProjection,
        eye: [...view.eye, day],
        lens: [view.focus, view.blur, LOOK.blurLimit, 0],
        frame: [...scene.size, 0, 0],
        probeAt: [...PROBE_AT, 0.5 / view.half[1]],
      });
      if (withMirror) {
        const flip = identity();
        flip[5] = -1;
        mirrored.set({
          ...shared,
          viewProjection: multiply(view.viewProjection, flip),
          eye: [view.eye[0], -view.eye[1], view.eye[2], day],
          frame: [...mirrorSize, 0, 0],
        });
        frame(gpu, (f) => {
          f.pass({ target: scene, viewport: { x: 0, y: 0, width: mirrorSize[0], height: mirrorSize[1] }, clear: [0, 0, 0, 1], ...(clock && { timer: clock.span("mirror") }) }, (p) => {
            p.bundles(bundles!.mirror);
            for (const i of board) if (i.mirror) p.draw(i.mirror);
          });
        });
        copyToChain([picture], 0);
        frame(gpu, (f) => mirrorDowns.forEach((d, i) => pass(f, steps[i]!, d, `mirror ${i}`)));
        copyToChain(steps, 1);
      }

      const exposure = 2 ** between(LOOK.exposure, day);
      finish.set({ finish: { look: [exposure, between(LOOK.bloom, day), LOOK.vignette, LOOK.grain], film: [seed, LOOK.saturation, 0, 0] } });
      frame(gpu, (f) => {
        f.pass({ target: scene, clear: [0, 0, 0, 0], ...(clock && { timer: clock.span("scene") }) }, (p) => {
          p.bundles(bundles!.main);
          for (const i of board) p.draw(i.main);
        });
        pass(f, halved, toHalf, "half");
        pass(f, reach, widest, "reach");
        pass(f, rough, gather[quality], "gather");
        pass(f, halved, fill, "fill");
        downs.forEach((d, i) => pass(f, blooms[i]!, d, `bloom down ${i}`));
        for (let i = ups.length - 1; i >= 0; i--) pass(f, blooms[i]!, ups[i]!, `bloom up ${i}`, true);
        pass(f, out, finish, "finish");
      });
    },

    dispose() {
      out.dispose();
      for (const p of probes) p.destroy();
    },
  };
}
