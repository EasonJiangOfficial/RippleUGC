/**
 * HALL OF FAME — exact halves, full bleed.
 *
 * Owner, 2026-09-04, with a capture where the ink sat a page-gutter in from
 * the viewport edge: *"for the pixel field section I need half of the viewport
 * to be the pixel field, half to be the container for text, and there should
 * be no padding or margin when it comes to the pixel field, it should cover
 * the entire width and height of that left half of the screen."*
 *
 * Nothing here re-measures the browser — the rects were measured with
 * Playwright at 1440×900, 2000×1160 and 375×812 and are quoted in the commit.
 * This is a SOURCE guard, and it exists because every way of breaking that
 * ruling is a one-line edit that looks harmless in review: wrapping the
 * section in `.landing-container` (the repo's own house rule for every OTHER
 * landing section — see globals.css, "nothing on the landing may declare its
 * own width" — which is precisely why someone will add it here), padding the
 * field column "so it breathes", rounding it into a card, or pointing the
 * caption's inset at `--landing-edge`, which is a WHOLE-viewport axis and put
 * the creator's name 380px into a 1000px column at 2000 wide.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const src = (f: string) => readFileSync(join(process.cwd(), "components/landing", f), "utf8");

/** The source with every comment removed: a rule must be in the MARKUP. */
function code(text: string) {
  return text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
}

describe("hall of fame — the section is the two-column grid itself", () => {
  const hof = code(src("HallOfFame.tsx"));

  it("is a full-bleed grid of two equal columns, one screen tall", () => {
    const section = hof.match(/<section[\s\S]*?>/)?.[0] ?? "";
    expect(section).toContain("md:grid");
    expect(section).toContain("md:grid-cols-2");
    expect(section).toContain("md:min-h-[100svh]");
    expect(section).toContain("w-full");
  });

  it("never puts the page container, a max-width or a gutter on the section", () => {
    // `.landing-container` caps at --landing-max and pads by the gutter; both
    // are the inset the owner rejected.
    expect(hof).not.toContain("landing-container");
    const section = hof.match(/<section[\s\S]*?>/)?.[0] ?? "";
    expect(section).not.toMatch(/\bp[xse]?-\[/);
    expect(section).not.toMatch(/\bm[xse]?-\[/);
    expect(section).not.toMatch(/max-w-/);
  });

  it("leaves the field column bare — no padding, margin, max-width or rounding", () => {
    const col = hof.match(/<div\s+data-hall-of-fame-field-col=""[\s\S]*?>/)?.[0];
    expect(col, "the field column must stay marked for this guard").toBeTruthy();
    expect(col).not.toMatch(/\b[pm][xystebli]?-/);
    expect(col).not.toMatch(/max-w-|rounded|inset-|border/);
    // It fills the column it is given: full width, and the section's height.
    expect(col).toContain("w-full");
    expect(col).toContain("md:min-h-[100svh]");
    // Below md it is still full-bleed, ~70svh tall, with the copy after it.
    expect(col).toContain("h-[70svh]");
  });

  it("floods the column with the canvas, edge to edge and top to bottom", () => {
    expect(hof).toMatch(/<div className="absolute inset-0">\s*<HallOfFameField/);
  });

  it("insets only the copy column, on the page's own inline padding", () => {
    const col = hof.match(/<div\s+data-hall-of-fame-copy=""[\s\S]*?>/)?.[0] ?? "";
    expect(col).toContain("items-center"); // vertically centred on the field
    expect(col).toContain("var(--landing-gutter)");
    // Its END edge lands on the page's content axis, like the footer's.
    expect(col).toContain("md:pe-[var(--landing-edge)]");
  });
});

describe("hall of fame — the caption sits against the field's own start edge", () => {
  const field = code(src("HallOfFameField.tsx"));

  it("reads the gutter, never the whole-viewport axis", () => {
    const caption = field.match(/<div\s+data-hall-of-fame-caption=""[\s\S]*?\/>|<div\s+data-hall-of-fame-caption=""[\s\S]*?>/)?.[0] ?? "";
    expect(caption).toContain("var(--landing-gutter)-3rem");
    // --landing-edge is (100vw - --landing-max) / 2 at width: correct for a
    // full-bleed box, wrong by 300px+ inside a half-viewport column.
    expect(caption).not.toContain("--landing-edge");
  });

  it("never lets the halo's -3rem push the box past the start edge", () => {
    // Measured at 375x812: the raw `calc(var(--landing-gutter)-3rem)` is
    // 20px - 48px = -28px, so the padded halo box began 28px OUTSIDE the
    // field. `start` is logical, so what is a harmless left overflow in LTR
    // is an END overflow in RTL, and an end overflow DOES extend
    // document.scrollWidth — a sideways scroll on the whole page.
    const caption = field.match(/<div\s+data-hall-of-fame-caption=""[\s\S]*?>/)?.[0] ?? "";
    expect(caption).toContain("start-[max(0px,calc(var(--landing-gutter)-3rem))]");
  });

  it("stays logical, so the name flips with the writing direction", () => {
    const caption = field.match(/<div\s+data-hall-of-fame-caption=""[\s\S]*?>/)?.[0] ?? "";
    expect(caption).not.toMatch(/\b(left|right)-\[/);
  });
});

describe("hall of fame — the ink covers the half, not just the canvas", () => {
  const field = code(src("HallOfFameField.tsx"));

  it("scales the card to COVER the column and crops the overflow", () => {
    // Owner, 2026-09-04: *"it should cover the entire width and height of that
    // left half of the screen."* `cardW` is the card's width as a fraction of
    // the canvas when the card fills its height; `Math.max(1, 1 / cardW)`
    // scales until the SHORT axis is full and lets the long one overflow.
    // `Math.min` here is the contain fit that shipped 106px of blank paper
    // down each side of a 720px column, and it is a one-character regression.
    const resize = field.match(/const resize = \(\) => \{[\s\S]*?\n    \};/)?.[0] ?? "";
    expect(resize, "resize() must stay findable for this guard").toContain("cardW");
    expect(resize).toContain("const fit = Math.max(1, 1 / cardW);");
    expect(resize).not.toContain("Math.min(1, 1 / cardW)");
  });

  it("maps the pointer through the same cover fit", () => {
    // A contain mapping under a cover render puts the push a fifth of a card
    // away from the pointer at 1440.
    const move = field.match(/const onMove = [\s\S]*?\n    \};/)?.[0] ?? "";
    expect(move).toContain("Math.max(r.height, r.width / aspect)");
  });
});
