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
 *   - the section label is a quiet micro-caps LABEL, never a heading;
 *   - nav items sit at `body` (14px, the old `text-sm` level);
 *   - the nav glyph is 18px, the same as every other glyph in the rail.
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

/** A raw px font size anywhere in the nav is off-scale by definition. */
const RAW_PX_TEXT = /text-\[\d+(\.\d+)?px\]/;

describe("sidebar section label is a quiet micro-caps LABEL, not a heading", () => {
  it("uses the micro step and caps", () => {
    expect(SECTION_LABEL).toContain("text-micro");
    expect(SECTION_LABEL).toContain("uppercase");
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

describe("sidebar nav items sit at the body step, on the scale", () => {
  it("uses `text-body`, not an off-scale raw px size", () => {
    expect(NAV_ITEM).toContain("text-body");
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
    expect(ADD_BTN).toContain("text-body");
    expect(ADD_BTN).not.toMatch(RAW_PX_TEXT);
  });

  it("the Add-creator control shares the nav items' rhythm, expanded", () => {
    for (const cls of ["gap-x-3", "px-2.5", "py-2"]) {
      expect(NAV_ITEM, `nav item lost ${cls}`).toContain(cls);
      expect(ADD_BTN, `add button lost ${cls}`).toContain(cls);
    }
  });

  it("the Add-creator control shares the nav items' rhythm, collapsed", () => {
    expect(NAV_ITEM).toContain("py-2.5");
    expect(ADD_BTN).toContain("py-2.5");
  });
});

describe("the collapsed rail's glyphs fit their 64px column", () => {
  it("nav icons are 18px, not the 26px that filled the rail", () => {
    expect(NAV_ICON).toContain("h-[18px]");
    expect(NAV_ICON).toContain("w-[18px]");
    expect(NAV_ICON).not.toContain("h-[26px]");
  });

  it("every nav glyph in the rail is the same size — one coherent set", () => {
    // The Clapperboard on the Add-creator row and its RippleLoader (size={18})
    // are the reference; a lone odd size is what made the rail read heavy.
    expect(SRC).toContain('size={18}');
    const glyphSizes = [...SRC.matchAll(/h-\[(\d+)px\] w-\[\1px\]/g)].map(
      (m) => m[1],
    );
    expect(glyphSizes.length).toBeGreaterThanOrEqual(2);
    expect(new Set(glyphSizes)).toEqual(new Set(["18"]));
  });

  it("the rail itself did not change width — the glyphs had to shrink", () => {
    // If someone widens the rail instead, this test should be revisited
    // deliberately rather than silently passing.
    expect(SRC).not.toContain("w-20");
  });
});
