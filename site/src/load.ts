import { decodeStreams, LTC_BYTES, type PackedHeader } from "./pack-format";
import type { Mesh, SetData, Theme } from "./set";

async function fetched(url: URL): Promise<Response> {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${url} answered ${response.status}`);
  return response;
}

async function image(url: URL): Promise<ImageBitmap> {
  // The texels are data as often as colour, so the browser must not touch them.
  return createImageBitmap(await (await fetched(url)).blob(), { colorSpaceConversion: "none", premultiplyAlpha: "none" });
}

export const loadRoomLight = (base: URL, theme: Theme) => image(new URL(`light-${theme}.webp`, base));

/** Downloads the set, with the room's light for the given themes only: each is 400 KB. */
export async function loadSet(base: URL, themes: Theme[]): Promise<SetData> {
  const maps = Promise.all([image(new URL("light-local.webp", base)), ...themes.map((t) => loadRoomLight(base, t))]);
  // Awaited last. Until then a failure must not count as unhandled.
  maps.catch(() => {});
  const packed = await fetched(new URL("set.bin", base));
  // Some servers label the file as gzip and the browser has unpacked it already.
  const buffer = await packed.arrayBuffer();
  const head = new Uint8Array(buffer, 0, 2);
  const body = head[0] === 0x1f && head[1] === 0x8b
    ? await new Response(new Blob([buffer]).stream().pipeThrough(new DecompressionStream("gzip"))).arrayBuffer()
    : buffer;
  const length = new Uint32Array(body, 0, 1)[0]!;
  const header: PackedHeader = JSON.parse(new TextDecoder().decode(new Uint8Array(body, 4, length)));
  const images = Promise.all(header.images.map((f) => image(new URL(f, base))));
  const bytes = new Uint8Array(body);
  const meshes: Mesh[] = [];
  let at = 4 + length;
  const table = () => bytes.slice(at, (at += LTC_BYTES));
  const ltc: SetData["ltc"] = [table(), table()];
  for (const m of header.meshes) {
    const { mesh, end } = decodeStreams(m, bytes, at);
    meshes.push(mesh);
    at = end;
  }
  const pictures = await images;
  const [localLight, ...room] = await maps;
  return { ...header, meshes, images: pictures, localLight: localLight!, roomLight: Object.fromEntries(themes.map((t, i) => [t, room[i]])), ltc };
}
