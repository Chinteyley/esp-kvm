/**
 * Packs site/assets (the Blender export) into what the scene downloads:
 *   docs/scene/set.bin      gzip of a JSON header plus quantised, delta-coded vertex and index streams
 *   docs/scene/*.webp       light maps and material textures, copied as they are
 * glTF floats would be about 8 MB for this set.
 */
import { copyFileSync, mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
import { MeshoptEncoder } from "meshoptimizer";
import { compose, quatMul, transformPoint, type Pose, type Quat, type Vec3 } from "../src/math";
import { encodeStreams, LTC_BYTES, LTC_SIZE, type PackedHeader, type PackedMesh } from "../src/pack-format";
import { LTC_AMPLITUDE_TABLE, LTC_MATRIX_TABLE, LTC_TABLE_SIZE } from "./ltc-tables";

const ASSETS = fileURLToPath(new URL("../assets/", import.meta.url));
const OUT = fileURLToPath(new URL("../../docs/scene/", import.meta.url));

/** Nodes that move with the board. Their vertices stay in the board's space. */
const MOVING = ["Board", "BoardAdapter", "BoardLed"];
/** Nodes lit in real time, because they move or have no room in the light map. */
const LIVE = [...MOVING, "Key", "Phone"];
const SCREENS = { Screen: "monitor", PhoneScreen: "phone" } as const;

interface Accessor { bufferView: number; byteOffset?: number; componentType: number; count: number; type: string; normalized?: boolean }
interface Gltf {
  nodes: { name: string; mesh?: number; children?: number[]; translation?: Vec3; rotation?: Quat }[];
  meshes: { primitives: { attributes: Record<string, number>; indices: number; material: number }[] }[];
  materials: {
    name: string; emissiveFactor?: Vec3;
    pbrMetallicRoughness: { baseColorFactor?: number[]; metallicFactor?: number; roughnessFactor?: number; baseColorTexture?: { index: number }; metallicRoughnessTexture?: { index: number } };
    emissiveTexture?: { index: number };
    extras?: { emissiveDay?: Vec3 };
    extensions?: { KHR_materials_emissive_strength?: { emissiveStrength: number } };
  }[];
  accessors: Accessor[];
  bufferViews: { byteOffset?: number; byteLength: number; byteStride?: number }[];
  textures?: { source?: number; extensions?: { EXT_texture_webp?: { source: number } } }[];
  images?: { uri?: string; bufferView?: number; mimeType?: string; name?: string }[];
}

const glb = await Bun.file(`${ASSETS}set.glb`).arrayBuffer();
const config = await Bun.file(`${ASSETS}set.json`).json();
const view = new DataView(glb);
const jsonLength = view.getUint32(12, true);
const gltf: Gltf = JSON.parse(new TextDecoder().decode(new Uint8Array(glb, 20, jsonLength)));
const bin = 20 + jsonLength + 8;

const WIDTH: Record<string, number> = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4 };
const READ: Record<number, [size: number, max: number, get: (o: number) => number]> = {
  5120: [1, 127, (o) => view.getInt8(o)],
  5121: [1, 255, (o) => view.getUint8(o)],
  5122: [2, 32767, (o) => view.getInt16(o, true)],
  5123: [2, 65535, (o) => view.getUint16(o, true)],
  5125: [4, 1, (o) => view.getUint32(o, true)],
  5126: [4, 1, (o) => view.getFloat32(o, true)],
};

function read(index: number, components?: number): Float64Array {
  const a = gltf.accessors[index]!;
  const bv = gltf.bufferViews[a.bufferView]!;
  const [size, max, get] = READ[a.componentType]!;
  const width = WIDTH[a.type]!;
  const take = components ?? width;
  const stride = bv.byteStride ?? size * width;
  const start = bin + (bv.byteOffset ?? 0) + (a.byteOffset ?? 0);
  const out = new Float64Array(a.count * take);
  for (let i = 0; i < a.count; i++) {
    for (let c = 0; c < take; c++) {
      const v = get(start + i * stride + c * size);
      out[i * take + c] = a.normalized ? Math.max(v / max, -1) : v;
    }
  }
  return out;
}

// World poses. Every node in the set is rigid (no scale).
const parents = new Map<number, number>();
gltf.nodes.forEach((n, i) => n.children?.forEach((c) => parents.set(c, i)));
function world(i: number): Pose {
  const n = gltf.nodes[i]!;
  const local: Pose = { position: n.translation ?? [0, 0, 0], rotation: n.rotation ?? [0, 0, 0, 1] };
  const parent = parents.get(i);
  if (parent === undefined) return local;
  const p = world(parent);
  return {
    position: transformPoint(compose(p), local.position).slice(0, 3) as Vec3,
    rotation: quatMul(p.rotation, local.rotation),
  };
}
const poses: Record<string, Pose> = {};
for (const name of ["Board", "BoardOut", "BoardMacro", "AdapterMacro"]) {
  const i = gltf.nodes.findIndex((n) => n.name === name);
  if (i < 0) throw new Error(`set.glb has no node ${name}`);
  poses[name] = world(i);
}

// Textures: every image becomes a file next to set.bin.
mkdirSync(OUT, { recursive: true });
const images: string[] = [];
for (const [i, image] of (gltf.images ?? []).entries()) {
  const name = `tex-${image.name ?? i}.webp`.replace(/[^\w.-]/g, "-").replace(/\.(webp|png)\.webp$/, ".webp");
  let bytes: Uint8Array;
  if (image.uri) bytes = new Uint8Array(await Bun.file(ASSETS + decodeURIComponent(image.uri)).arrayBuffer());
  else {
    const bv = gltf.bufferViews[image.bufferView!]!;
    bytes = new Uint8Array(glb, bin + (bv.byteOffset ?? 0), bv.byteLength);
  }
  if (new TextDecoder().decode(bytes.subarray(8, 12)) !== "WEBP") throw new Error(`${name} is not WebP`);
  await Bun.write(OUT + name, bytes);
  images.push(name);
}
const imageOf = (texture?: { index: number }) => {
  if (!texture) return -1;
  const t = gltf.textures![texture.index]!;
  return t.extensions?.EXT_texture_webp?.source ?? t.source ?? -1;
};

const materials = gltf.materials.map((m) => {
  const pbr = m.pbrMetallicRoughness;
  const strength = m.extensions?.KHR_materials_emissive_strength?.emissiveStrength ?? 1;
  // Unlit, the ceiling panels have only a shared dark texel in the light map. This is the light around them.
  if (m.name === "panel") m.emissiveFactor = [0.045, 0.072, 0.1];
  const emissive = (m.emissiveFactor ?? [0, 0, 0]).map((v) => v * strength) as Vec3;
  return {
    name: m.name.replace(/\.\d+$/, ""),
    color: (pbr.baseColorFactor ?? [1, 1, 1]).slice(0, 3) as Vec3,
    metallic: pbr.metallicFactor ?? 1,
    roughness: pbr.roughnessFactor ?? 1,
    emissive,
    emissiveDay: m.extras?.emissiveDay ?? emissive,
    colorMap: imageOf(pbr.baseColorTexture),
    ormMap: imageOf(pbr.metallicRoughnessTexture),
    emissiveMap: imageOf(m.emissiveTexture),
  };
});

await MeshoptEncoder.ready;
const meshes: PackedMesh[] = [];
const streams: Uint8Array[] = [];
const screens: PackedHeader["screens"] = { monitor: [], phone: [] } as never;
let triangles = 0;

for (const [n, node] of gltf.nodes.entries()) {
  if (node.mesh === undefined) continue;
  const local = MOVING.includes(node.name);
  // Board children export with an identity local pose, so their vertices already are in board space.
  const matrix = local && node.name === "Board" ? compose({ position: [0, 0, 0], rotation: [0, 0, 0, 1] })
    : compose(local ? { position: node.translation ?? [0, 0, 0], rotation: node.rotation ?? [0, 0, 0, 1] } : world(n));
  for (const primitive of gltf.meshes[node.mesh]!.primitives) {
    const { attributes: at } = primitive;
    const position = read(at.POSITION!);
    const normal = read(at.NORMAL!);
    const count = position.length / 3;
    const uv0 = at.TEXCOORD_0 === undefined ? new Float64Array(count * 2) : read(at.TEXCOORD_0);
    const uv1 = at.TEXCOORD_1 === undefined ? new Float64Array(count * 2) : read(at.TEXCOORD_1);
    for (let i = 0; i < count; i++) {
      const p = transformPoint(matrix, [position[i * 3]!, position[i * 3 + 1]!, position[i * 3 + 2]!]);
      const d = transformPoint(matrix, [normal[i * 3]!, normal[i * 3 + 1]!, normal[i * 3 + 2]!]);
      for (let a = 0; a < 3; a++) {
        position[i * 3 + a] = p[a]!;
        normal[i * 3 + a] = d[a]! - matrix[12 + a]!;
      }
    }
    const screen = SCREENS[node.name as keyof typeof SCREENS];
    if (screen) {
      // Corners in the order TL TR BR BL, found by their texture coordinates.
      screens[screen] = [[0, 0], [1, 0], [1, 1], [0, 1]].map(([u, v]) => {
        let best = 0;
        let distance = Infinity;
        for (let i = 0; i < count; i++) {
          const d = Math.hypot(uv0[i * 2]! - u!, uv0[i * 2 + 1]! - v!);
          if (d < distance) [best, distance] = [i, d];
        }
        return [...position.subarray(best * 3, best * 3 + 3)].map((x) => +x.toFixed(5)) as Vec3;
      }) as PackedHeader["screens"]["monitor"];
      continue;
    }
    const faces = read(primitive.indices);
    const lights = gltf.materials[primitive.material]!.name.startsWith("led_") && fromMiddle(position, uv0, faces);
    // Vertex cache order also puts neighbours next to each other, which is what the deltas feed on.
    const indices = Uint32Array.from(faces);
    const [remap, unique] = MeshoptEncoder.reorderMesh(indices, true, true);
    const order = new Uint32Array(unique);
    remap.forEach((to, from) => { if (to !== 0xffffffff) order[to] = from; });
    triangles += indices.length / 3;
    const packed = encodeStreams({ position, normal, uv0, uv1, indices, order, mapped: !LIVE.includes(node.name) });
    meshes.push({ node: node.name, material: primitive.material, live: LIVE.includes(node.name), lights, ...packed.mesh });
    streams.push(packed.bytes);
  }
}

/** Fills uv0 for flat status lights. False for a light that is not made of quads across the x axis. */
function fromMiddle(position: Float64Array, uv0: Float64Array, indices: Float64Array): boolean {
  const quads = Array.from({ length: indices.length / 6 }, (_, q) => [...new Set(indices.subarray(q * 6, q * 6 + 6))]);
  const flat = (q: number[]) => q.length === 4 && q.every((v) => Math.abs(position[v * 3]! - position[q[0]! * 3]!) < 1e-4);
  if (!quads.every(flat)) return false;
  for (const q of quads) {
    for (const c of [0, 1]) {
      const middle = q.reduce((sum, v) => sum + position[v * 3 + 1 + c]!, 0) / 4;
      for (const v of q) uv0[v * 2 + c] = position[v * 3 + 1 + c]! - middle;
    }
  }
  return true;
}

/** The area light tables at half their size. They are smooth, so the eye cannot tell. */
function ltcTable(base64: string): Uint8Array {
  const from = new Float16Array(Uint8Array.from(atob(base64), (c) => c.charCodeAt(0)).buffer);
  const to = new Float16Array(LTC_SIZE * LTC_SIZE * 4);
  const at = (x: number, y: number, c: number) => from[(y * LTC_TABLE_SIZE + x) * 4 + c]!;
  for (let y = 0; y < LTC_SIZE; y++) {
    for (let x = 0; x < LTC_SIZE; x++) {
      const [fx, fy] = [x, y].map((v) => (v * (LTC_TABLE_SIZE - 1)) / (LTC_SIZE - 1)) as [number, number];
      const [x0, y0] = [Math.min(Math.floor(fx), LTC_TABLE_SIZE - 2), Math.min(Math.floor(fy), LTC_TABLE_SIZE - 2)];
      const [tx, ty] = [fx - x0, fy - y0];
      for (let c = 0; c < 4; c++) {
        to[(y * LTC_SIZE + x) * 4 + c] =
          (at(x0, y0, c) * (1 - tx) + at(x0 + 1, y0, c) * tx) * (1 - ty) + (at(x0, y0 + 1, c) * (1 - tx) + at(x0 + 1, y0 + 1, c) * tx) * ty;
      }
    }
  }
  return new Uint8Array(to.buffer);
}
const tables = [LTC_MATRIX_TABLE, LTC_AMPLITUDE_TABLE].map(ltcTable);
if (tables.some((t) => t.length !== LTC_BYTES)) throw new Error("area light table size");

for (const f of ["light-night.webp", "light-day.webp", "light-local.webp"]) copyFileSync(ASSETS + f, OUT + f);

copyFileSync(fileURLToPath(new URL("../THIRD-PARTY-NOTICES.txt", import.meta.url)), `${OUT}THIRD-PARTY-NOTICES.txt`);

// Phones with their browser bars showing are short, and the page's header covered the top of the monitor.
config.cameras.type.tall.fovY = 47.4;

const header: PackedHeader = {
  materials, meshes, images, poses, screens,
  center: config.boardCentre, cameras: config.cameras, lightScale: config.lightScale,
};
let json = new TextEncoder().encode(JSON.stringify(header));
json = new Uint8Array([...json, ...new Uint8Array((4 - (json.length % 4)) % 4).fill(32)]);
const body = Buffer.concat([new Uint8Array(new Uint32Array([json.length]).buffer), json, ...tables, ...streams]);
const packed = gzipSync(body, { level: 9 });
await Bun.write(`${OUT}set.bin`, packed);
console.log(`set.bin ${(packed.length / 1024).toFixed(0)} KB, ${triangles} triangles, ${meshes.length} meshes, ${images.length} images`);
