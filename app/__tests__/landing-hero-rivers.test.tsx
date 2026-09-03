// @vitest-environment jsdom
/**
 * THE LAUNCH HERO — the copy, and all thirty thumbnails, asserted by RENDERING.
 *
 * Owner, 2026-09-03, looking at the old hero (status pill, morphing accent
 * word, "Monetize your UGC content workflow.", the browser-frame product
 * mock): *"get rid of this entirely it's ass redo the hero section to my
 * description"*. The description, verbatim:
 *
 *   "for the hero section use the 30 thumnails you scraped and have it going
 *    across the screen in rows, each row alternating left and right and at
 *    different pacings, there should be a blue kinda overlay on top of all the
 *    posts and the heading is in the bottom left hand corner and it says 10x
 *    your UGC workflow, and the paragraph text under it is, "tired of being a
 *    slave to UGC? Give it to Ripple. It'll warmup your accounts, post across
 *    all platforms, and even handle the editing. If ur doing all this shi
 *    urself ur cooked *whip sounds*""
 *
 * ⚠️ THE SPELLING IS THE COPY. "shi", "ur", "urself" and the "*whip sounds*"
 * stage direction are the brand voice. This suite pins the paragraph character
 * for character precisely so a later "typo fix" has to argue with a test
 * instead of quietly landing.
 *
 * ⚠️ AND IT PINS THE THUMBNAILS AGAINST THE MANIFEST, NOT AGAINST A COPY OF
 * IT. `public/landing/inspiration/manifest.json` is what the scraper wrote;
 * `RIVER_FILES` is what the component renders. A scrape that adds, drops or
 * renames a file makes those two disagree, and this goes red rather than the
 * hero quietly rendering a 404 tile.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, cleanup } from "@testing-library/react";
import { readFileSync } from "fs";
import path from "path";

import {
  RIVER_FILES,
  RIVER_FILE_COUNT,
  RIVER_ROWS,
  TILES_PER_ROW,
  allRowFiles,
} from "@/components/landing/hero-rivers-data";
import { en } from "@/lib/i18n/en";

/* ── The GL layer never mounts in jsdom: there is no WebGL2 context. ─────── */
vi.mock("next/dynamic", () => ({
  default: () => {
    const Stub = () => null;
    Stub.displayName = "DynamicStub";
    return Stub;
  },
}));

interface ManifestEntry {
  file: string;
  creator: string;
  views: number;
  postUrl: string;
}

const manifest: ManifestEntry[] = JSON.parse(
  readFileSync(
    path.join(process.cwd(), "public/landing/inspiration/manifest.json"),
    "utf8",
  ),
);

beforeEach(() => {
  vi.stubGlobal("matchMedia", (q: string) => ({
    matches: false,
    media: q,
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
    onchange: null,
    dispatchEvent: () => false,
  }));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("the hero renders every scraped thumbnail", () => {
  it("carries the same thirty files the scraper wrote", () => {
    expect(manifest).toHaveLength(RIVER_FILE_COUNT);
    expect([...RIVER_FILES]).toEqual(manifest.map((m) => m.file));
  });

  it("puts all thirty on screen across the rows", () => {
    const union = new Set(allRowFiles().flat());
    expect([...union].sort()).toEqual([...RIVER_FILES].sort());
  });

  it("never shows the same tile twice in one row, seam included", () => {
    for (const row of allRowFiles()) {
      expect(row).toHaveLength(TILES_PER_ROW);
      // All distinct is strictly stronger than "no two ADJACENT repeat", and
      // it also covers the wrap point, where the strip's last tile sits next
      // to its own first tile in the duplicated track.
      expect(new Set(row).size).toBe(TILES_PER_ROW);
    }
  });

  it("alternates direction row by row and gives every row its own pace", () => {
    RIVER_ROWS.forEach((row, i) => {
      expect(row.dir).toBe(i % 2 === 0 ? -1 : 1);
    });
    const paces = RIVER_ROWS.map((r) => r.durationSec);
    expect(new Set(paces).size).toBe(paces.length);
  });

  it("renders a tile for every file, twice, so the marquee can loop", async () => {
    const { HeroRivers } = await import("@/components/landing/HeroRivers");
    render(<HeroRivers />);
    const imgs = Array.from(
      document.querySelectorAll<HTMLImageElement>("img"),
    ).map((el) => decodeURIComponent(el.getAttribute("src") ?? ""));

    // next/image rewrites the src through the optimiser, so match on the
    // filename rather than on the whole URL.
    for (const file of RIVER_FILES) {
      expect(
        imgs.filter((src) => src.includes(`/landing/inspiration/${file}`))
          .length,
        `${file} is missing from the rivers`,
      ).toBeGreaterThan(0);
    }
    expect(imgs).toHaveLength(RIVER_ROWS.length * TILES_PER_ROW * 2);
  });
});

describe("the hero copy is the owner's, verbatim", () => {
  // ⚠️ REWRITTEN 2026-09-03 on the owner's word, not softened. He asked for
  // the capital T (*"capitalize the t"*) and replaced the second sentence:
  // *"Instead of Give it to Ripple it should be 'Let papa help u. Ripple will
  // warmup your acctions... ect'"* — "acctions" is his typo for "accounts",
  // which is what ships. Everything else, "shi" and "ur" and the "*whip
  // sounds*" included, is untouched brand voice.
  const PARAGRAPH =
    "Tired of being a slave to UGC? Let papa help u. Ripple will warmup your accounts, post across all platforms, and even handle the editing. If ur doing all this shi urself ur cooked *whip sounds*";

  it("keeps the heading and the paragraph in the catalogue, unedited", () => {
    expect(en.landing["hero.heading"]).toBe("10x your UGC workflow");
    expect(en.landing["hero.paragraph"]).toBe(PARAGRAPH);
  });

  it("renders the heading as the page's one h1", async () => {
    const { HeroRivers } = await import("@/components/landing/HeroRivers");
    render(<HeroRivers />);
    const h1 = screen.getByRole("heading", { level: 1 });
    expect(h1.textContent).toBe("10x your UGC workflow");
  });

  it("renders the paragraph character for character", async () => {
    const { HeroRivers } = await import("@/components/landing/HeroRivers");
    render(<HeroRivers />);
    const paras = Array.from(document.querySelectorAll("p")).map(
      (p) => p.textContent,
    );
    expect(paras).toContain(PARAGRAPH);
  });

  it("carries no button of its own — the owner removed it", async () => {
    // 2026-09-03, pointing at the "Start your free trial" button this hero
    // shipped with: *"remove this"*. The nav's "Get Started" is the path from
    // the first viewport, so the hero is copy and water and nothing else.
    const { HeroRivers } = await import("@/components/landing/HeroRivers");
    render(<HeroRivers />);
    expect(screen.queryAllByRole("link")).toEqual([]);
  });
});

describe("the old hero is gone, not hidden", () => {
  const source = readFileSync(
    path.join(process.cwd(), "app/LandingClient.tsx"),
    "utf8",
  );

  it("has no trace of the pill, the morphing word or the product mock", () => {
    for (const gone of [
      "HeroIconField",
      "HeroCTA",
      "MorphingWord",
      "hero.pill",
      "hero.subhead",
      "hero.headlineLine",
    ]) {
      // The one legal mention is the tombstone comment naming what was deleted.
      const hits = source
        .split("\n")
        .filter((l) => l.includes(gone) && !l.trimStart().startsWith("*"));
      expect(hits, `${gone} still lives in LandingClient`).toEqual([]);
    }
  });

  it("mounts the new hero instead", () => {
    expect(source).toContain("<HeroRivers />");
  });
});
