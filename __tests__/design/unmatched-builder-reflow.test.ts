import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";

/**
 * The unmatched builder in the match panel must reflow on a phone.
 *
 * WHY THIS IS ITS OWN GUARD, next to mobile-table-reflow.test.ts: that file
 * polices <table>, and this surface is a CSS grid, so it was invisible to it
 * while being the same failure. `grid grid-cols-4` with no narrow-width base
 * put four platform columns into a 375px panel: each card came out ~80px
 * wide, which clipped away the handle, the caption, the view count and the
 * "Views final" tag, and overlapped the four platform headers into one
 * unreadable line. The only thing left on screen was a row of empty boxes.
 *
 * The contract is deliberately about the ARRANGEMENT, not the grouping: the
 * four columns mean the four platforms and that meaning is kept at every
 * width. So the grid must start at one column, and any 4-across must be
 * gated behind a breakpoint.
 *
 * The per-column scroller is checked for the same reason. `overflow-y-auto
 * flex-1` inside a height-constrained grid is right when the columns sit
 * side by side; stacked, it hands each of the four rows a quarter of the
 * panel and re-clips everything the reflow just made readable. So it, too,
 * has to be breakpoint-gated.
 */

const PANEL = path.resolve(
  __dirname,
  "..",
  "..",
  "components/campaigns/ManualMatchPanel.tsx",
);

/** Every class list in the file, as one flat list of class tokens per attr. */
function classLists(src: string): string[] {
  const out: string[] = [];
  const re = /className=(?:"([^"]*)"|\{`([^`]*)`\})/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(src))) out.push(m[1] ?? m[2] ?? "");
  return out;
}

describe("the unmatched builder reflows at phone width", () => {
  const src = fs.readFileSync(PANEL, "utf8");
  const lists = classLists(src);

  it("reads the panel it is supposed to police", () => {
    // Sanity: a rename or a refactor to CSS modules must fail loudly here
    // rather than making every assertion below pass vacuously.
    expect(lists.length).toBeGreaterThan(20);
    expect(src).toContain("PLATFORM_ORDER.map");
  });

  it("no grid goes multi-column before a breakpoint", () => {
    const offenders = lists.filter((cls) =>
      cls
        .split(/\s+/)
        .some((token) => /^grid-cols-([2-9]|1[0-2])$/.test(token)),
    );
    expect(offenders).toEqual([]);
  });

  it("the platform grid starts at one column and only widens later", () => {
    const grid = lists.find(
      (cls) => /\bgrid\b/.test(cls) && /grid-cols-4/.test(cls),
    );
    expect(grid, "the four-platform grid").toBeDefined();
    expect(grid).toMatch(/\bgrid-cols-1\b/);
    expect(grid).toMatch(/\b(sm|md|lg|xl):grid-cols-4\b/);
  });

  it("the per-column scroller is breakpoint-gated, so stacked sections size to their content", () => {
    const unGated = lists.filter(
      (cls) => /(^|\s)overflow-y-auto(\s|$)/.test(cls) && /(^|\s)flex-1(\s|$)/.test(cls),
    );
    expect(unGated).toEqual([]);
  });
});
