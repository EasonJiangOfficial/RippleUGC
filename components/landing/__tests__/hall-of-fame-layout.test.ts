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
const englishLanding = readFileSync(
  join(process.cwd(), "lib/i18n/en/landing/page.ts"),
  "utf8",
);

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
    expect(section).toContain("md:min-h-[100vh]");
    expect(section).toContain("md:supports-[height:1svh]:min-h-[100svh]");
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
    expect(col).toContain("md:min-h-[100vh]");
    expect(col).toContain("md:supports-[height:1svh]:min-h-[100svh]");
    // Below md it is still full-bleed, ~70svh tall, with the copy after it.
    expect(col).toContain("h-[70vh]");
    expect(col).toContain("supports-[height:1svh]:h-[70svh]");
  });

  it("floods the column with the canvas, edge to edge and top to bottom", () => {
    expect(hof).toMatch(/<div className="absolute inset-0">\s*<HallOfFameField/);
  });

  it("overlays a compact Hall of Fame tag above the portraits", () => {
    const tag =
      hof.match(/<div\s+data-hall-of-fame-tag=""[\s\S]*?>/)?.[0] ?? "";
    expect(tag).toContain("absolute");
    expect(tag).toContain("top-[var(--landing-gutter)]");
    expect(tag).toContain("start-[var(--landing-gutter)]");
    expect(tag).toContain("z-10");
    expect(hof).toContain('t("hallOfFame.fieldTag")');
    expect(englishLanding).toContain(
      '"hallOfFame.fieldTag": "UGC Hall of Fame"',
    );
    expect(englishLanding).not.toContain("Unaffiliated");
  });

  it("does not imply Ripple affiliation in the accessible portrait label", () => {
    expect(englishLanding).toContain(
      '"hallOfFame.fieldLabel": "Portraits of UGC creators, drawn in particles"',
    );
  });

  it("insets only the copy column, on the page's own inline padding", () => {
    const col = hof.match(/<div\s+data-hall-of-fame-copy=""[\s\S]*?>/)?.[0] ?? "";
    expect(col).toContain("items-center"); // vertically centred on the field
    expect(col).toContain("var(--landing-gutter)");
    // Its END edge lands on the page's content axis, like the footer's.
    expect(col).toContain("md:pe-[var(--landing-edge)]");
  });
});

describe("hall of fame — the caption is centred under the portrait", () => {
  const field = code(src("HallOfFameField.tsx"));
  const caption = () =>
    field.match(/<div\s+data-hall-of-fame-caption=""[\s\S]*?\/>|<div\s+data-hall-of-fame-caption=""[\s\S]*?>/)?.[0] ?? "";

  it("sits at the column's horizontal centre, pulled back by half its own width", () => {
    // Owner, 2026-09-04: "center this horizontally". Measured at 1440: the
    // caption's centre x and the canvas's centre x are both 360.
    expect(caption()).toContain("start-1/2");
    expect(caption()).toContain("-translate-x-1/2");
    expect(caption()).toContain("text-center");
  });

  it("never reads the whole-viewport axis or the column gutter for its inline position", () => {
    // --landing-edge is (100vw - --landing-max) / 2: correct for a full-bleed
    // box, wrong by 300px+ inside a half-viewport column. The gutter start was
    // the previous ruling ("the name hugs the field's edge") and is retired.
    expect(caption()).not.toContain("--landing-edge");
    expect(caption()).not.toContain("start-[calc(var(--landing-gutter)");
  });

  it("stays logical, so the pull-back flips with the writing direction", () => {
    expect(caption()).not.toMatch(/\b(left|right)-\[/);
    expect(caption()).toContain("rtl:translate-x-1/2");
  });
});


it("credits handle-only portraits once without an invented name", () => {
  const field = code(src("HallOfFameField.tsx"));
  expect(field).toContain("{caption.name || caption.handle}");
  expect(field).toContain("caption.name && caption.handle");
});
