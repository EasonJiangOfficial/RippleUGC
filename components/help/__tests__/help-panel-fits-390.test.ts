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
 * That popover is GONE (owner, 2026-08-16: the help bot and the inspo bot
 * merged into one Ripple agent, and the trigger now opens the FULL-SCREEN
 * agent). The clamp it pinned no longer exists because the element it clamped
 * no longer exists — so the assertions moved to the structural property that
 * makes the whole defect class impossible instead: the only fixed,
 * right-anchored element left in this file is a 48px circular trigger, and the
 * surface it opens is `fixed inset-0` (AskPanelFullPage), which cannot run off
 * any viewport.
 *
 * ⚠️ Coverage was RE-AIMED, not dropped. The rule below is strictly stronger
 * than the old one: NO bare pixel width may appear on a right-anchored fixed
 * element in this file at all, clamped or otherwise.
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
    expect(CODE).toContain("fixed bottom-6 right-6");
  });

  it("the trigger is a fixed-size circle, not a right-anchored panel", () => {
    // h-12 w-12 is 48px: it fits any viewport with the 24px gutter to spare,
    // which is what retires the old clamp rather than weakening it.
    expect(CODE).toMatch(/fixed bottom-6 right-6 z-40 flex h-12 w-12/);
  });

  it("does NOT pin any bare pixel width on a right-anchored fixed element", () => {
    // The exact original regression: an unclamped fixed width on a
    // right-anchored fixed element. Nothing in this file may reintroduce it.
    expect(CODE).not.toMatch(/\bw-\[\d+px\]/);
  });

  it("every overlay in this file is viewport-relative, never a fixed pixel box", () => {
    // The feedback dialog is the one remaining overlay the widget owns. It is
    // centred rather than right-anchored, and both of its dimensions are
    // clamped against the viewport, so it cannot reproduce the defect either.
    expect(CODE).toContain("w-[min(420px,100%)]");
    expect(CODE).toContain("h-[min(520px,calc(100vh-2rem))]");
  });

  it("the trigger is the Ripple mark, and it opens the agent", () => {
    // Owner: "for the circle question thing for the help bot replace it with
    // the ripple icon and when the person hits it, it goes into the full
    // screen agent mode". A regression to the "?" glyph is a product
    // regression, so it is pinned here rather than left to review.
    expect(CODE).toContain("<RippleMark");
    expect(CODE).not.toContain("MessageCircleQuestion");
    expect(CODE).toContain('aria-label="Open the Ripple agent"');
  });

  it("the feedback form is still reachable from the widget", () => {
    // ⚠️ components/help/FeedbackForm.tsx was mounted in EXACTLY ONE place —
    // the old popover's second tab. Replacing that popover without re-homing
    // it would have made bug reporting unreachable from the entire product
    // with no error, no failing test and no grep hit. This is that test.
    expect(CODE).toContain("FeedbackForm");
    expect(CODE).toContain("setFeedbackOpen(true)");
  });
});
