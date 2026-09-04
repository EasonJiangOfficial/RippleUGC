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
 * The paragraph was rewritten by him the same day — see PARAGRAPH below.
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
 *
 * ⚠️ THE NO-REPEAT RULE IS THE OWNER'S, AND IT IS GLOBAL. 2026-09-03: *"I see
 * some repeat thumbnails in the hero make sure there's enough thumbnails, so it
 * doesn't repeat, scrape more if you have to"*. All five rows are on screen at
 * the same time, so "unique within a row" would not have satisfied him — the
 * cases below assert every file appears exactly once across the whole deal, one
 * thumbnail per creator, and a file count above what a 1440-wide screen shows.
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

import {
  HERO_DRAIN_END,
  HERO_DRAIN_START,
  HERO_HANDOFF_FADE,
  HERO_HANDOFF_PANEL,
  HERO_HANDOFF_PAPER,
  HERO_PINNED_VH,
  HERO_SECTION_OVERLAP,
  HERO_STAGE_HEIGHT,
  HERO_STAGE_MIN_PX,
  HERO_STAGE_VH,
  HERO_TIDE_START,
  HERO_TIDE_VH,
  HERO_TRACK_VH,
  HERO_WAVE_MARGIN,
  copyOpacity,
  copySinkY,
  drainStrength,
  handoffOpacity,
  tideProgress,
  waterlineY,
} from "@/components/landing/hero-tide-motion";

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
  it("carries the same files the scraper wrote, in the same order", () => {
    expect(manifest).toHaveLength(RIVER_FILE_COUNT);
    expect([...RIVER_FILES]).toEqual(manifest.map((m) => m.file));
  });

  it("has one thumbnail per creator, so no face is on screen twice", () => {
    const creators = manifest.map((m) => m.creator);
    expect(new Set(creators).size).toBe(creators.length);
  });

  it("holds enough tiles that the rows never have to reuse one", () => {
    // ⚠️ THE FLOOR IS WHAT A 1440x900 SCREEN SHOWS AT ONCE, and it is why the
    // owner saw repeats at 30 files. Five rows fill the height, so each band
    // is ~172px, a 9:16 tile in it is ~97px wide, and 1440 / 97 x 5 rows is
    // about 75 tiles visible simultaneously. Fewer files than that and a
    // repeat is arithmetic, not a layout bug.
    expect(RIVER_FILE_COUNT).toBeGreaterThanOrEqual(80);
    // And it must divide evenly, or the remainder is files nobody ever sees.
    expect(RIVER_FILE_COUNT % RIVER_ROWS.length).toBe(0);
    expect(TILES_PER_ROW * RIVER_ROWS.length).toBe(RIVER_FILE_COUNT);
  });

  it("puts every file on screen exactly once, across all rows at once", () => {
    // The whole point of item 7: not "no repeat within a row" but no repeat
    // ANYWHERE, because all five rows are on screen together.
    const dealt = allRowFiles().flat();
    expect(dealt).toHaveLength(RIVER_FILE_COUNT);
    expect(new Set(dealt).size).toBe(RIVER_FILE_COUNT);
    expect([...dealt].sort()).toEqual([...RIVER_FILES].sort());
  });

  it("gives each row a full strip and no row a file from another row", () => {
    const rows = allRowFiles();
    rows.forEach((row, i) => {
      expect(row).toHaveLength(TILES_PER_ROW);
      expect(new Set(row).size).toBe(TILES_PER_ROW);
      for (const other of rows.slice(i + 1)) {
        expect(row.filter((f) => other.includes(f))).toEqual([]);
      }
    });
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
      // Exactly twice: once per copy of the duplicated strip, never more,
      // which is the render-level restatement of the no-repeat rule.
      expect(
        imgs.filter((src) => src.includes(`/landing/inspiration/${file}`))
          .length,
        `${file} is not on screen exactly twice`,
      ).toBe(2);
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

/**
 * ═══ THE TIDE GOING OUT ══════════════════════════════════════════════════
 *
 * Owner, 2026-09-03, on the cut between the hero and the word stack: *"no
 * transition or flow"*, and he chose "tide out" from the two proposals. The
 * hero pins; the water line drops from the top of the frame; above it the word
 * stack's opening state is uncovered; the last of the water drains down the
 * seam.
 *
 * ⚠️ WHAT THESE CASES DEFEND IS THE HAND-OFF, NOT THE PRETTINESS. The tide
 * ends on a frame that has to be the word stack's first frame to the PIXEL,
 * and the two live in different files with no import between them. Nothing
 * else on the page goes red when they drift — you find out by looking at a
 * band across the boundary on a screenshot, which is how the same class of bug
 * reached the owner at the word-stack → ribbon seam (`flood-contract.ts`:
 * *"also why is there already a corner poking out"*).
 */
describe("the tide's choreography", () => {
  it("holds the hero exactly as it shipped before the tide starts", () => {
    // The first stretch of the pinned track is the hero and nothing else.
    expect(tideProgress(0)).toBe(0);
    expect(tideProgress(HERO_TIDE_START / 2)).toBe(0);
    expect(tideProgress(HERO_TIDE_START)).toBe(0);
    expect(tideProgress(HERO_TIDE_START + 0.001)).toBeGreaterThan(0);
  });

  it("spends the owner's ~100svh on the tide and pins for the rest", () => {
    expect(HERO_TIDE_VH).toBe(100);
    expect(HERO_PINNED_VH).toBe(HERO_TRACK_VH - HERO_STAGE_VH);
    expect(HERO_PINNED_VH).toBeGreaterThan(HERO_TIDE_VH);
  });

  it("runs 0 to 1 and clamps at both ends, so it is reversible", () => {
    expect(tideProgress(1)).toBe(1);
    expect(tideProgress(2)).toBe(1);
    expect(tideProgress(-1)).toBe(0);
    // Monotonic: the tide is a pure function of scroll position, so scrolling
    // back up runs it backwards with nothing latched. A renderer that saw the
    // level go down and then up again would strand itself.
    let last = -1;
    for (let i = 0; i <= 100; i++) {
      const v = tideProgress(i / 100);
      expect(v).toBeGreaterThanOrEqual(last);
      last = v;
    }
  });

  it("keeps the surface fully off-frame at rest, at BOTH ends", () => {
    // ⛔ THE "CORNER POKING OUT" CASE. A surface resting a few px inside the
    // frame is visible for viewports of scrolling before the effect it belongs
    // to begins — and, at the other end, for the whole hand-off.
    const h = 900;
    expect(waterlineY(0, h)).toBeLessThanOrEqual(-HERO_WAVE_MARGIN);
    expect(waterlineY(1, h)).toBeGreaterThanOrEqual(h + HERO_WAVE_MARGIN);
  });

  it("descends monotonically and is finished before the drain", () => {
    const h = 900;
    let last = -Infinity;
    for (let i = 0; i <= 100; i++) {
      const y = waterlineY(i / 100, h);
      expect(y).toBeGreaterThanOrEqual(last);
      last = y;
    }
    // The line has left the frame by the time the drain starts, so the last
    // tenth is the trickle down the seam and nothing else.
    expect(waterlineY(HERO_DRAIN_START, h)).toBeGreaterThanOrEqual(h);
  });

  it("confines the drain to the owner's final ~10% and ends dry", () => {
    expect(drainStrength(0)).toBe(0);
    expect(drainStrength(0.5)).toBe(0);
    expect(drainStrength(0.85)).toBe(0);
    expect(drainStrength(0.92)).toBeGreaterThan(0.2);
    // ⛔ AND IT IS GONE WITH ROOM TO SPARE. A trickle still drawn on the last
    // frame is a bright stripe popping off the word stack's first one — and
    // "the last frame" arrives late, because the tide runs through a spring.
    // Measured before this margin existed: 74% strength 20px before the
    // hand-off, then nothing.
    expect(drainStrength(HERO_DRAIN_END)).toBe(0);
    expect(drainStrength(1)).toBe(0);
    expect(HERO_DRAIN_END).toBeLessThan(1);
  });

  it("sinks the copy with the water and submerges it before the drain", () => {
    const h = 900;
    expect(copySinkY(0, h)).toBe(0);
    expect(copySinkY(1, h)).toBeGreaterThan(0);
    let last = -1;
    for (let i = 0; i <= 100; i++) {
      const y = copySinkY(i / 100, h);
      expect(y).toBeGreaterThanOrEqual(last);
      last = y;
    }
    expect(copyOpacity(0)).toBe(1);
    expect(copyOpacity(HERO_DRAIN_START)).toBe(0);
  });
});

describe("the hand-off to the word stack is invisible", () => {
  const wordStack = readFileSync(
    path.join(process.cwd(), "components/landing/WordStack.tsx"),
    "utf8",
  );
  const heroSource = readFileSync(
    path.join(process.cwd(), "components/landing/HeroRivers.tsx"),
    "utf8",
  );

  it("paints the word stack's own two colours, not a second pair", () => {
    // ⛔ THE CONTRACT. `WordStack` declares these as PAPER and PANEL; the hero
    // repaints its opening frame so the two frames can swap without a visible
    // change. Two hard-coded values in two files drift by a digit and put a
    // band across the boundary — the same failure `flood-contract.ts` records
    // at the section below.
    expect(wordStack).toContain(`const PAPER = "${HERO_HANDOFF_PAPER}"`);
    expect(wordStack).toContain(`const PANEL = "${HERO_HANDOFF_PANEL}"`);
  });

  it("pins the word stack's frame on the pixel the hero's lets go", () => {
    // Two adjacent sticky tracks always show a frame-height slide between
    // them: the first unpins and scrolls away over a whole viewport before the
    // second is near enough its own `top` to pin. The overlap is what removes
    // that, and it has to be the stage's REAL height (floor included) or the
    // two frames miss each other by whatever the floor added.
    // ⛔ THE FULL STAGE HEIGHT, NOT `nav - stage`. The shorter overlap pins the
    // word stack's STAGE on the right pixel but starts its TRACK a nav-height
    // down the viewport, and the strip above it falls through this section's
    // transparent track to the white page body. Measured at 375: the band
    // behind the translucent nav flipped blue -> white one pixel after the
    // hand-off.
    expect(HERO_SECTION_OVERLAP).toBe(`calc(-1 * ${HERO_STAGE_HEIGHT})`);
    expect(HERO_SECTION_OVERLAP).not.toContain("var(--nav-height)");
    expect(HERO_STAGE_HEIGHT).toContain(`${HERO_STAGE_VH}svh`);
    expect(HERO_STAGE_HEIGHT).toContain(`${HERO_STAGE_MIN_PX}px`);
    // And it is actually applied, as a NEGATIVE bottom margin on the track.
    expect(heroSource).toContain("marginBottom: HERO_SECTION_OVERLAP");
  });

  it("keeps the hero's track above the word stack it now overlaps", () => {
    // The overlap pulls the word stack's track up underneath this one. Without
    // a z above it the later sibling paints straight over the tide.
    expect(heroSource).toMatch(/className="relative isolate z-10 w-full"/);
    expect(wordStack).toContain("z-0");
  });

  it("opens the replica at the word stack's own geometry", () => {
    // Side by side above `md` with the seam at the half, stacked below it with
    // the white band on top — and both starting at `--nav-height`, because the
    // word stack's stage is pinned there and the strip above it is blue.
    expect(wordStack).toContain('top: "var(--nav-height)"');
    expect(wordStack).toContain("h-[40svh] w-full shrink-0 md:h-full md:w-1/2");
    expect(heroSource).toContain(
      'className="absolute start-0 h-[40svh] w-full md:bottom-0 md:h-auto md:w-1/2"',
    );
    expect(heroSource).toContain('top: "var(--nav-height)"');
  });

  it("crossfades the husk out instead of sliding it over a live section", () => {
    // By the time the hero unpins the word stack's frame is already pinned and
    // already showing the same picture, so the replica has nothing left to say
    // — it fades over a sliver of the slide (a crossfade between two identical
    // images) and gets out of the way, rather than scrubbing section two
    // behind an opaque copy of itself.
    expect(handoffOpacity(0)).toBe(1);
    expect(handoffOpacity(HERO_HANDOFF_FADE)).toBe(0);
    expect(handoffOpacity(1)).toBe(0);
    expect(HERO_HANDOFF_FADE).toBeLessThan(0.1);
  });
});

describe("the hero survives the tide it now carries", () => {
  it("still exposes the heading to assistive tech, clip and all", async () => {
    // ⚠️ A REAL BUG THIS CAUGHT. The clipped groups are `aria-hidden`, because
    // they are decoration — and the copy rides in one of them. Wrapping the
    // page's one <h1> in an aria-hidden box takes it off every screen reader's
    // heading list for a purely visual effect, so the group holding the copy
    // opts out.
    const { HeroRivers } = await import("@/components/landing/HeroRivers");
    render(<HeroRivers />);
    const h1 = screen.getByRole("heading", { level: 1 });
    expect(h1.closest("[aria-hidden='true']")).toBeNull();
    expect(document.getElementById("hero-heading")).toBe(h1);
  });

  it("labels the track with the heading it still contains", async () => {
    const { HeroRivers } = await import("@/components/landing/HeroRivers");
    const { container } = render(<HeroRivers />);
    const section = container.querySelector("section");
    expect(section?.getAttribute("aria-labelledby")).toBe("hero-heading");
  });
});
