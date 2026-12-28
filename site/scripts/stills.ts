/**
 * Renders every still and stills.json from the live scene. Needs macOS, `bun run dev`,
 * agent-browser, ImageMagick and cwebp.
 *   bun scripts/stills.ts [shot,shot]
 */
import { $ } from "bun";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { SHOTS, TALL_BELOW } from "../src/camera";

const OUT = fileURLToPath(new URL("../../docs/scene/", import.meta.url));
const TMP = mkdtempSync(join(tmpdir(), "stills-"));
/** The tall one is as wide as a tablet. `object-fit: cover` then only cuts the sides, just as the live view does. */
const SIZES = { wide: [1920, 1200], tall: [1440, 1920] } as const;
const SRGB = "/System/Library/ColorSync/Profiles/sRGB Profile.icc";
const THEMES = ["night", "day"] as const;
const only = process.argv[2]?.split(",");
mkdirSync(OUT, { recursive: true });

const browser = (...args: string[]) => $`agent-browser --session scene ${args}`.quiet().text();
const evaluate = async (js: string) => JSON.parse(JSON.parse(await browser("eval", `(async()=>JSON.stringify(await (async()=>{${js}})()))()`)));

type Corners = [number, number][];
type Entry = { monitor: Corners; phone: Corners };
const shots: Record<string, Record<string, Entry>> = {};

for (const [framing, [width, height]] of Object.entries(SIZES)) {
  await browser("set", "viewport", String(width), String(height), "1");
  for (const theme of THEMES) {
    await browser("open", `http://127.0.0.1:8170/dev/index.html?still&screen=blank&theme=${theme}`);
    await evaluate("while(!window.bench) await new Promise(r=>setTimeout(r,50)); return 1");
    for (const [i, shot] of SHOTS.entries()) {
      const quads: Entry = await evaluate(
        `const s=window.bench.scene; s.setProgress(${i});` +
          "for(let k=0;k<4;k++) await new Promise(r=>requestAnimationFrame(r)); return s.quads()",
      );
      const part = (c: Corners) => c.map(([x, y]) => [+(x / width).toFixed(5), +(y / height).toFixed(5)]) as Corners;
      (shots[shot] ??= {})[framing] = { monitor: part(quads.monitor), phone: part(quads.phone) };
      if (only && !only.includes(shot)) continue;
      const png = `${TMP}/${shot}-${framing}-${theme}.png`;
      await browser("screenshot", png);
      // Screenshots carry the display's colour profile; WebP from cwebp has none and is read as sRGB.
      await $`magick mogrify -profile ${SRGB} -strip ${png}`;
      await $`cwebp -quiet -q 80 -m 6 -sharp_yuv ${png} -o ${OUT}still-${shot}-${framing}-${theme}.webp`;
    }
  }
}
// Corners are fractions of the still, TL TR BR BL. Empty means the screen is behind the camera.
await Bun.write(`${OUT}stills.json`, JSON.stringify({ sizes: SIZES, tallBelow: TALL_BELOW, shots }));
rmSync(TMP, { recursive: true });
console.log("stills written");
