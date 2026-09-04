/**
 * THE HERO RIVER TILES ARE A BUILD PRODUCT, AND A MISSING ONE IS A BLANK TILE.
 *
 * Owner, 2026-09-04: *"for the images on the landing page would it be smart to
 * compress them or turn them into webp"*.
 *
 * `scripts/build-landing-tiles.mts` cuts every `public/landing/inspiration/
 * *.jpg` down to the 224 x 398 box the marquee actually draws it in. Adding a
 * thumbnail without re-running it leaves the srcset pointing at a file that is
 * not there, and the marquee scrolls a hole through the hero — which no test
 * that reads TypeScript would ever see, because the failure is on disk.
 *
 * So: one tile per source, and the 1x tile is exactly the size a `1x` srcset
 * entry promises. The 2x set is deliberately NOT pinned to 448 x 796 — 41 of
 * the 90 sources are smaller than that, and the script caps them at their own
 * resolution rather than shipping a blurred upscale (see its docblock). It is
 * asserted here as "at least 1x, never past 2x" instead.
 */

import fs from "node:fs";
import path from "node:path";

import sharp from "sharp";
import { describe, expect, it } from "vitest";

import { TILE_TEX_H, TILE_TEX_W } from "@/components/landing/hero-rivers-data";

const SRC_DIR = path.join(process.cwd(), "public/landing/inspiration");
const TILES = path.join(SRC_DIR, "tiles");

const sources = fs
  .readdirSync(SRC_DIR)
  .filter((f) => f.toLowerCase().endsWith(".jpg"))
  .sort();

describe("landing hero river tiles", () => {
  it("has sources to cut", () => {
    expect(sources.length).toBeGreaterThan(0);
  });

  it("has a 1x and a 2x tile for every source jpg", () => {
    const missing = sources.flatMap((f) => {
      const base = f.replace(/\.jpe?g$/i, "");
      return (["1x", "2x"] as const)
        .filter((d) => !fs.existsSync(path.join(TILES, d, `${base}.webp`)))
        .map((d) => `${d}/${base}.webp`);
    });
    // Re-run: npx tsx scripts/build-landing-tiles.mts
    expect(missing).toEqual([]);
  });

  it("cuts every 1x tile to exactly the rendered tile box, in webp", async () => {
    const wrong: string[] = [];
    for (const f of sources) {
      const base = f.replace(/\.jpe?g$/i, "");
      const m = await sharp(path.join(TILES, "1x", `${base}.webp`)).metadata();
      if (m.format !== "webp" || m.width !== TILE_TEX_W || m.height !== TILE_TEX_H) {
        wrong.push(`1x/${base}.webp is ${m.format} ${m.width}x${m.height}`);
      }
    }
    expect(wrong).toEqual([]);
  });

  it("gives every 2x tile more pixels than its 1x, and never more than double", async () => {
    const wrong: string[] = [];
    for (const f of sources) {
      const base = f.replace(/\.jpe?g$/i, "");
      const m = await sharp(path.join(TILES, "2x", `${base}.webp`)).metadata();
      const w = m.width ?? 0;
      if (m.format !== "webp" || w < TILE_TEX_W || w > TILE_TEX_W * 2) {
        wrong.push(`2x/${base}.webp is ${m.format} ${w}x${m.height}`);
      }
    }
    expect(wrong).toEqual([]);
  });

  it("is smaller than the jpgs it replaces — the whole point", () => {
    const bytes = (dir: string, ext: string) =>
      fs
        .readdirSync(dir)
        .filter((f) => f.endsWith(ext))
        .reduce((s, f) => s + fs.statSync(path.join(dir, f)).size, 0);
    const jpg = bytes(SRC_DIR, ".jpg");
    const oneX = bytes(path.join(TILES, "1x"), ".webp");
    // Measured 2026-09-04: 5,635,582 -> 964,676 bytes, an 82.9% cut.
    expect(oneX).toBeLessThan(jpg / 2);
  });
});
