/**
 * BUILD THE HERO RIVER TILES — the 90 inspiration thumbnails, cut once to the
 * size they are actually drawn at, in WebP.
 *
 * Owner, 2026-09-04: *"for the images on the landing page would it be smart to
 * compress them or turn them into webp"*. Yes, and the bigger half of the win
 * is not the codec: the marquee draws every thumbnail into a fixed 224 x 398
 * box (`TILE_TEX_W` / `TILE_TEX_H` in `components/landing/hero-rivers-data.ts`)
 * with `object-cover`, and several of the sources are 1080 x 1920 or larger —
 * so the browser downloads, decodes and then throws away most of every one of
 * those pixels, twice over (once for the `<img>`, once when the GL layer bakes
 * its strip from the same elements).
 *
 * So this cuts each source ONCE, cover-cropped to the tile's own aspect, at
 * the two densities a screen can ask for, and strips the EXIF the scraper left
 * behind. Output:
 *
 *   public/landing/inspiration/tiles/1x/<name>.webp   224 x 398
 *   public/landing/inspiration/tiles/2x/<name>.webp   448 x 796, or the most
 *                                                     the source can give
 *
 * ⚠️ 2x IS CAPPED AT THE SOURCE'S OWN RESOLUTION, deliberately. 41 of the 90
 * thumbnails are smaller than 448 x 796 (16 of them are 240 x 426), and
 * enlarging one of those buys bytes and no detail at all — the pixels are not
 * there to recover. Those tiles get the biggest true crop the source holds
 * instead, so a 2x screen still gets the sharpest version that EXISTS rather
 * than a blurred upscale of it.
 * Every 1x tile is exactly 224 x 398; `__tests__/landing-tiles-guard.test.ts`
 * holds that, because it is what a `1x` srcset entry promises.
 *
 * Nothing consumes these yet — `HeroRivers.tsx` and `Phone3D.tsx`'s fallback
 * reels are wired to them separately. Re-run after adding a thumbnail:
 *
 *   npx tsx scripts/build-landing-tiles.mts
 *
 * It is idempotent, and prints the byte count before and after.
 */

import { mkdir, readdir, stat, writeFile } from "node:fs/promises";
import path from "node:path";

import sharp from "sharp";

/** The rendered tile box, from `components/landing/hero-rivers-data.ts`. */
const TILE_W = 224;
const TILE_H = 398;
const QUALITY = 78;

const SRC_DIR = path.join(process.cwd(), "public/landing/inspiration");
const OUT_DIR = path.join(SRC_DIR, "tiles");

const kb = (n: number) => `${(n / 1024).toFixed(0)} KB`;

async function main() {
  const names = (await readdir(SRC_DIR)).filter((f) => f.toLowerCase().endsWith(".jpg")).sort();
  if (names.length === 0) throw new Error(`no .jpg under ${SRC_DIR}`);

  await mkdir(path.join(OUT_DIR, "1x"), { recursive: true });
  await mkdir(path.join(OUT_DIR, "2x"), { recursive: true });

  let srcBytes = 0;
  let out1x = 0;
  let out2x = 0;
  const upscaleCapped: string[] = [];

  for (const name of names) {
    const src = path.join(SRC_DIR, name);
    srcBytes += (await stat(src)).size;
    const base = name.replace(/\.jpe?g$/i, "");
    const meta = await sharp(src).metadata();
    const srcW = meta.width ?? TILE_W;
    const srcH = meta.height ?? TILE_H;

    // How far past 1x this source can honestly go.
    const scale = Math.min(2, Math.max(1, Math.min(srcW / TILE_W, srcH / TILE_H)));
    if (scale < 2) upscaleCapped.push(`${name} (${srcW}x${srcH}, ${scale.toFixed(2)}x)`);

    const cut = async (w: number, h: number, dest: string) => {
      const buf = await sharp(src)
        // CENTRE, never `attention`. The browser's `object-cover` crops at
        // `object-position: 50% 50%`, so a smart crop here would quietly move
        // every face a few pixels and the swap would stop being invisible.
        .resize(w, h, { fit: "cover", position: "centre" })
        .webp({ quality: QUALITY, effort: 6 })
        .toBuffer();
      await writeFile(dest, buf);
      return buf.length;
    };

    out1x += await cut(TILE_W, TILE_H, path.join(OUT_DIR, "1x", `${base}.webp`));
    out2x += await cut(
      Math.round(TILE_W * scale),
      Math.round(TILE_H * scale),
      path.join(OUT_DIR, "2x", `${base}.webp`),
    );
  }

  console.log(`tiles: ${names.length} sources`);
  console.log(`  before (jpg)      ${kb(srcBytes)}  (${srcBytes} bytes)`);
  console.log(`  after  1x webp    ${kb(out1x)}  (${out1x} bytes)`);
  console.log(`  after  2x webp    ${kb(out2x)}  (${out2x} bytes)`);
  console.log(`  1x saving         ${(100 - (out1x / srcBytes) * 100).toFixed(1)}%`);
  console.log(`  1x + 2x vs jpg    ${(100 - ((out1x + out2x) / srcBytes) * 100).toFixed(1)}%`);
  if (upscaleCapped.length) {
    console.log(`  2x capped at source size for ${upscaleCapped.length}: ${upscaleCapped.join(", ")}`);
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
