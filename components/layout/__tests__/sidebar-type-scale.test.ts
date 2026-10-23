/**
 * SIDEBAR TYPE SCALE + RHYTHM (owner, 2026-08-08).
 *
 * Three complaints about the same defect — the V2 pass scaled the sidebar's
 * glyphs UP but left the space around them untouched:
 *
 *   "I like the sizing of the OLD nav bar"          section label 11px -> 21px
 *   "the NEW navbar sizing looks crowded"           item text  text-sm -> 18.75px
 *   "I dont like the sizing of the icons"           nav icon   18px -> 26px, rail still 64px
 *
 * The correction restores label < item < heading as DISTINCT levels:
 *   - the section label is a quiet caps LABEL, never a heading;
 *   - nav items sit one step below it, shared with every other control;
 *   - the nav glyph is the same size as every other glyph in the rail.
 *
 * RE-EXPRESSED 2026-08-26 (V2.2 design sweep). The three levels are unchanged;
 * only the NAMES of the steps moved, and the assertions now name the role
 * rather than a raw size, so the next legitimate scale change cannot silently
 * break them:
 *   - section label  `text-micro` (10px) -> `text-label` (12px)
 *   - nav item / Add-creator  `text-body` (16px) -> `text-control` (13px, the
 *     ONE shared control step: buttons, nav items, chips — spec globals.css)
 *   - nav glyph  `h-[18px] w-[18px]` -> `h-4 w-4` (16px), which is what every
 *     other glyph in this file already is.
 * The ORDERING itself — label < item < heading — was previously implied by the
 * hard-coded class names; it is now PROVEN below from globals.css, so this
 * file keeps its property when the steps are renamed again.
 *
 * Read from source (comments stripped) rather than rendered, because these are
 * class literals whose regression is textual — and because a jsdom render
 * cannot tell 18px from 26px without a real stylesheet.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "fs";
import { join } from "path";
import { stripComments } from "../../../__tests__/design/strip-comments";

const SRC = stripComments(
  readFileSync(join(process.cwd(), "components/layout/Sidebar.tsx"), "utf8"),
);

/** The type scale itself, so "label < item < heading" is measured, not assumed. */
const CSS = readFileSync(join(process.cwd(), "app/globals.css"), "utf8");

/** Declared font-size of a named type step, in px. */
function stepPx(cls: string): number {
  const m = CSS.match(
    new RegExp(`\\.${cls}\\s*\\{[^}]*font-size:\\s*([\\d.]+)rem`),
  );
  expect(m, `no font-size declared for .${cls}`).not.toBeNull();
  return parseFloat(m![1]) * 16;
}

/** First string literal inside the `cn(` that follows `anchor`. */
function classesAfter(anchor: string): string {
  const at = SRC.indexOf(anchor);
  expect(at, `anchor not found: ${anchor}`).toBeGreaterThan(-1);
  const cn = SRC.indexOf("cn(", at);
  const q = SRC.indexOf('"', cn);
  return SRC.slice(q + 1, SRC.indexOf('"', q + 1));
}

/** Every string literal inside the `cn(...)` that follows `anchor`. */
function allClassesAfter(anchor: string): string {
  const at = SRC.indexOf(anchor);
  const cn = SRC.indexOf("cn(", at);
  let depth = 0;
  let i = cn + 2;
  for (; i < SRC.length; i++) {
    if (SRC[i] === "(") depth++;
    else if (SRC[i] === ")") {
      depth--;
      if (depth === 0) break;
    }
  }
  return (SRC.slice(cn, i).match(/"[^"]*"/g) ?? []).join(" ");
}

const SECTION_LABEL = classesAfter("{section.label && !collapsed && (");
const NAV_ITEM = allClassesAfter("const linkEl = (");
const ADD_BTN = allClassesAfter('data-testid="sidebar-creator-add"');
const NAV_ICON = classesAfter("<item.icon");
const ADD_ICON = classNameAfter("<Clapperboard");

/** The first plain `className="…"` literal that follows `anchor`. */
function classNameAfter(anchor: string): string {
  const at = SRC.indexOf(anchor);
  expect(at, `anchor not found: ${anchor}`).toBeGreaterThan(-1);
  const cls = SRC.indexOf("className=", at);
  const q = SRC.indexOf('"', cls);
  return SRC.slice(q + 1, SRC.indexOf('"', q + 1));
}

/** A raw px font size anywhere in the nav is off-scale by definition. */
const RAW_PX_TEXT = /text-\[\d+(\.\d+)?px\]/;

describe("sidebar section label is a quiet caps LABEL, not a heading", () => {
  it("uses the quiet label step and caps", () => {
    // WAS `text-micro` (10px). `text-micro` is the mono micro-caps treatment
    // (it is paired with `font-mono` everywhere else in the app); this sans
    // caps label sits on `text-label`. Same role, same ladder position —
    // still BELOW the nav item, which the next case now measures.
    expect(SECTION_LABEL).toContain("text-label");
    expect(SECTION_LABEL).toContain("uppercase");
  });

  it("really is quieter than a nav item, which is quieter than a heading", () => {
    // The property this whole file exists for, measured off the stylesheet
    // instead of inferred from the class names above.
    expect(stepPx("text-label")).toBeLessThan(stepPx("text-control"));
    expect(stepPx("text-control")).toBeLessThan(stepPx("text-heading-3"));
  });

  it("is muted, not full-strength ink", () => {
    expect(SECTION_LABEL).toContain("text-themed-dim");
    expect(SECTION_LABEL).not.toContain("text-themed\"");
  });

  it("is never a heading size or a raw px size", () => {
    expect(SECTION_LABEL).not.toMatch(RAW_PX_TEXT);
    expect(SECTION_LABEL).not.toMatch(
      /text-(heading-\d|display-\d|body|sm|base|lg|xl|2xl)(?![\w-])/,
    );
  });
});

describe("sidebar nav items sit at the shared control step, on the scale", () => {
  it("uses `text-control`, not an off-scale raw px size", () => {
    // WAS `text-body`. A nav item IS a control, and V2.2 gives every control
    // the one `control` step — a raw px size here would be a fourth ladder.
    expect(NAV_ITEM).toContain("text-control");
    expect(NAV_ITEM).not.toMatch(RAW_PX_TEXT);
  });

  it("does not out-size the section heading level", () => {
    expect(NAV_ITEM).not.toMatch(/text-(heading-\d|display-\d)(?![\w-])/);
  });
});

describe("siblings in the nav list agree", () => {
  // "Add creator account" renders directly beneath the nav items and is the
  // same kind of control. It was left behind at 18.75px/py-1.5 once the items
  // came down to body, which is exactly the mismatch the owner objected to.
  it("the Add-creator control shares the nav items' type step", () => {
    // WAS `text-body`, alongside the nav item above; both moved to the shared
    // control step together, so "they agree" is still exactly what is pinned.
    expect(ADD_BTN).toContain("text-control");
    expect(ADD_BTN).not.toMatch(RAW_PX_TEXT);
  });

  it("the Add-creator control shares the nav items' rhythm, expanded", () => {
    // WAS gap-x-3 / px-2.5 / py-2. The sweep tightened the gap and widened the
    // inset; what this case guards is that the two rows carry the SAME three,
    // which they still do.
    for (const cls of ["gap-x-2.5", "px-3", "py-2"]) {
      expect(NAV_ITEM, `nav item lost ${cls}`).toContain(cls);
      expect(ADD_BTN, `add button lost ${cls}`).toContain(cls);
    }
  });

  it("the Add-creator control shares the nav items' rhythm, collapsed", () => {
    // WAS py-2.5 on both. The collapsed rail now centres both rows on the same
    // px-2/py-2 square — again, the property is that they AGREE.
    expect(NAV_ITEM).toContain("justify-center px-2 py-2");
    expect(ADD_BTN).toContain("justify-center px-2 py-2");
  });
});

describe("the collapsed rail's glyphs fit their 64px column", () => {
  it("nav icons are 16px, not the 26px that filled the rail", () => {
    // WAS h-[18px] w-[18px]. The sweep moved every glyph in this file onto the
    // scale utility `h-4 w-4` (16px). The property is unchanged: the glyph is
    // a small square that FITS the 64px rail, never the 26px that filled it.
    expect(NAV_ICON).toContain("h-4 w-4");
    expect(NAV_ICON).not.toContain("h-[26px]");
    expect(NAV_ICON).not.toMatch(/h-\[(1[9-9]|[2-9]\d)px\]/);
  });

  it("every nav glyph in the rail is the same size — one coherent set", () => {
    // The Clapperboard on the Add-creator row is the sibling reference; a lone
    // odd size is what made the rail read heavy. Derived from both glyph class
    // strings rather than a restated number.
    const sizes = new Set<string>();
    for (const cls of [NAV_ICON, ADD_ICON]) {
      const m = cls.match(/\bh-(\d+(?:\.\d+)?) w-\1\b/);
      expect(m, `glyph carries no square size: ${cls}`).not.toBeNull();
      sizes.add(m![1]);
    }
    expect(sizes).toEqual(new Set(["4"]));
    // …and the loader that REPLACES the Clapperboard while saving is the same
    // 16px, so the row does not pop when the swap happens. (It used to take
    // the component's 18px inline default, the last odd size in the rail.)
    expect(SRC).toContain("size={16}");
    expect(SRC).not.toContain("size={18}");
  });

  it("the rail itself did not change width — the glyphs had to shrink", () => {
    // If someone widens the rail instead, this test should be revisited
    // deliberately rather than silently passing.
    expect(SRC).not.toContain("w-20");
  });
});
