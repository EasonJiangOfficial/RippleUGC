/**
 * THE HERO IS OFF `next/image`, AND THIS IS WHAT KEEPS IT OFF.
 *
 * Owner, 2026-09-04: *"how would you optimizie all this for speed"* and *"for
 * the images on the landing page would it be smart to compress them or turn
 * them into webp"*.
 *
 * 180 tiles through `<Image>` cost, measured on the dev server at 1440x900:
 * 605.8 KB of SSR HTML (163 KB of it srcSet text alone), 90 `/_next/image`
 * optimizer round-trips, 90 `<link rel=preload as=image>` in the head, and
 * 4,166 ms of the first 10 s CPU profile inside `getImgProps` /
 * `findClosestQuality`. After: 335.7 KB, zero optimizer requests, 18 preload
 * links, 2 ms.
 *
 * Every assertion here is one of those four, restated as something a future
 * edit cannot undo by accident. The file is read as TEXT because that is the
 * only way to see an import that is not there.
 */

import fs from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { RIVER_FILES } from "@/components/landing/hero-rivers-data";

const SRC = fs.readFileSync(
  path.join(process.cwd(), "components/landing/HeroRivers.tsx"),
  "utf8",
);
const TILES = path.join(process.cwd(), "public/landing/inspiration/tiles");

/**
 * The file with every comment stripped. The docblock and the inline notes
 * quote the very strings these assertions forbid — that is the point of them —
 * so a naive `not.toContain` fails on the prose that explains the rule.
 */
const CODE = SRC.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

describe("the hero rivers do not go through the image optimizer", () => {
  it("does not import next/image", () => {
    expect(SRC).not.toMatch(/from\s+["']next\/image["']/);
    expect(CODE).not.toMatch(/<Image\b/);
  });

  it("draws each tile from the 1x webp with a 2x srcSet", () => {
    expect(SRC).toContain("${TILE_DIR}/1x/${tileName(file)}");
    expect(SRC).toContain(
      "`${TILE_DIR}/1x/${tileName(file)} 1x, ${TILE_DIR}/2x/${tileName(file)} 2x`",
    );
  });

  it("keeps every tile eager — the GL bake needs all of them decoded", () => {
    // `loading="lazy"` never loads a tile that starts off-screen
    // HORIZONTALLY, and `WaterRiverCanvas.bake()` returns false until every
    // one of them has a naturalWidth. Measured: 134 of 160 complete after
    // 12 s, water layer permanently dark.
    expect(CODE).toContain('loading="eager"');
    expect(CODE).not.toContain('loading="lazy"');
  });

  it("marks rows 2-5 low, which is the only way to stop React preloading them", () => {
    // React 19 hoists a <link rel=preload as=image> for EVERY non-lazy <img>
    // unless the tag says fetchpriority="low" (react-dom `pushImg`). Row 1
    // keeps `high`: it is the band that is genuinely LCP.
    expect(SRC).toContain('fetchPriority={r === 0 ? "high" : "low"}');
  });

  it("adds no preload link of its own", () => {
    expect(CODE).not.toMatch(/rel=["']preload["']/);
  });

  it("has a 1x and a 2x tile on disk for every river file", () => {
    const missing = RIVER_FILES.flatMap((f) => {
      const webp = f.replace(/\.jpg$/, ".webp");
      return (["1x", "2x"] as const)
        .filter((d) => !fs.existsSync(path.join(TILES, d, webp)))
        .map((d) => `${d}/${webp}`);
    });
    // Re-run: npx tsx scripts/build-landing-tiles.mts
    expect(missing).toEqual([]);
  });
});
