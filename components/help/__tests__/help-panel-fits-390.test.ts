/**
 * The Ripple agent trigger, and the 390px defect that can no longer happen.
 *
 * ═══ WHAT THIS GUARD USED TO PIN, AND WHY IT MOVED ═════════════════════════
 * `HelpWidget` used to open a 380px POPOVER pinned 24px off the right edge. On
 * a 390px viewport that measured:
 *
 *   left: -14   right: 366   width: 380      (Chromium, /settings, 390x844)
 *
 * — the rounded left corner, the border and the input's left padding all
 * clipped off-screen, in both themes. This file's original job was to keep the
 * viewport clamp (`w-[min(380px,calc(100vw-3rem))]`) on that element.
 *
 * That popover is GONE: the help bot and the inspiration research bot merged
 * into one Ripple agent, and the trigger now opens the FULL-SCREEN agent. The
 * clamp it pinned no longer exists because the element it clamped no longer
 * exists — so the assertions moved to the structural property that makes the
 * whole defect class impossible instead: the only fixed, right-anchored
 * element left in this file is a 48px circular trigger, and the surface it
 * opens is `fixed inset-0` (AskPanelFullPage), which cannot run off any
 * viewport.
 *
 * ⚠️ Coverage was RE-AIMED, not dropped. The rule below is strictly stronger
 * than the old one: NO bare pixel width may appear in this file at all,
 * clamped or otherwise.
 *
 * Why a SOURCE guard and not a layout assertion: jsdom does no layout, and a
 * fixed-position element that extends past the viewport is CLIPPED rather than
 * scrolled — it never grows `documentElement.scrollWidth`, so the repo's
 * overflow sweep reports "no horizontal overflow", which is true and useless
 * here. The trigger is also the only thing rendered until it is clicked.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it, expect } from "vitest";

// Resolve from cwd — `new URL(..., import.meta.url)` is not a file: URL in the
// environment this repo runs source guards under.
const SRC = readFileSync(join(process.cwd(), "components/help/HelpWidget.tsx"), "utf8");

/** Comments are stripped: the notes above describe the OLD values verbatim. */
const CODE = SRC.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

describe("the Ripple agent trigger fits a 390px viewport", () => {
  it("read the source (guards the guard)", () => {
    expect(SRC.length).toBeGreaterThan(1000);
    expect(CODE).toContain("fixed bottom-6 right-4");
  });

  it("the trigger is a fixed-size circle, not a right-anchored panel", () => {
    // h-12 w-12 is 48px: it fits any viewport with the gutter to spare,
    // which is what retires the old clamp rather than weakening it.
    //
    // The gutter is 16px, not the original 24px. At 24px the trigger's left
    // edge landed 1px from the "3 videos per day" VALUE on campaign detail —
    // decorative chrome parked on live data, and in dark the brightest
    // object on the screen. The layout reserves no column for a persistent
    // FAB (at xl the content box ends 56px from the viewport edge and the
    // trigger needs 72px), so the trigger takes the clearance instead. The
    // property this test exists for is unchanged: a fixed-size circle, never
    // a right-anchored panel with a bare pixel width.
    expect(CODE).toMatch(/fixed bottom-6 right-4 z-40 flex h-12 w-12/);
  });

  it("does NOT pin any bare pixel width on a right-anchored fixed element", () => {
    // The exact original regression: an unclamped fixed width on a
    // right-anchored fixed element. Nothing in this file may reintroduce it.
    expect(CODE).not.toMatch(/\bw-\[\d+px\]/);
  });

  it("the feedback layer it opens is viewport-clamped too", () => {
    // The one panel-shaped surface left in this file. It is centred rather
    // than right-anchored, so the clamp is `100%` rather than a gutter sum.
    expect(CODE).toContain("w-[min(420px,100%)]");
  });
});
