/**
 * The help panel must not run off a 390px viewport.
 *
 * ═══ MEASURED, NOT ASSUMED ═════════════════════════════════════════════════
 * The panel is `fixed` and pinned 24px off the right edge, and its width was
 * an unconditional 380px. On a 390px viewport that resolved to:
 *
 *   left: -14   right: 366   width: 380      (Chromium, /settings, 390x844)
 *
 * — the rounded left corner, the border and the input's left padding were all
 * clipped off-screen, in BOTH themes.
 *
 * Why the repo's overflow sweep could not catch this, and why this guard is a
 * SOURCE guard rather than a layout assertion: a fixed-position element that
 * extends past the viewport is CLIPPED, not scrolled. It never grows
 * `documentElement.scrollWidth`, so the usual `scrollWidth - clientWidth === 0`
 * check reported "no horizontal overflow" — true, and useless here. The panel
 * is also closed by default, so a page-load sweep never rendered it at all.
 *
 * jsdom does no layout, so this asserts the SOURCE carries a viewport-clamped
 * width. A bare pixel width on this element is the defect.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it, expect } from "vitest";

// Resolve from cwd — `new URL(..., import.meta.url)` is not a file: URL in the
// environment this repo runs source guards under.
const SRC = readFileSync(join(process.cwd(), "components/help/HelpWidget.tsx"), "utf8");

/** Comments are stripped: the in-file note describes the OLD value verbatim. */
const CODE = SRC.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

describe("help panel fits a 390px viewport", () => {
  it("read the source (guards the guard)", () => {
    expect(SRC.length).toBeGreaterThan(1000);
    expect(CODE).toContain("fixed bottom-6 right-6");
  });

  it("clamps the panel width to the viewport", () => {
    // 100vw minus the 24px gutter on each side (right-6 mirrored on the left).
    expect(CODE).toContain("w-[min(380px,calc(100vw-3rem))]");
  });

  it("does NOT pin the panel to a bare pixel width", () => {
    // The exact regression: an unclamped fixed width on a right-anchored
    // fixed element. Nothing in this file may reintroduce it.
    expect(CODE).not.toMatch(/\bw-\[\d+px\]/);
  });

  it("the panel is still right-anchored, so the clamp is what does the work", () => {
    // If the panel ever stops being right-anchored, the -3rem correction is
    // wrong and this guard should be revisited rather than deleted.
    expect(CODE).toMatch(/fixed bottom-6 right-6 z-40 flex w-\[min\(/);
  });
});
