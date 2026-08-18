/**
 * Guard: `SelectContent`'s z-index must be strictly GREATER than every
 * nested-surface z-index this app defines — never equal, never lower.
 *
 * ═══ WHAT BROKE (#1297 / #1298) ═════════════════════════════════════════
 * Production's `SelectContent` (components/shadcn/select.tsx) carried
 * `z-50`. Its `SelectPrimitive.Portal` renders to `document.body`, outside
 * any parent's stacking context, and lost outright to the planner slideout
 * panel it opened from (`components/ui/SlideoutPanel.tsx`, base layer
 * `z-[101]`) — trigger rendered, click showed nothing. Note: the original
 * incident report described this as "PlannerSlideout.tsx renders a
 * `fixed inset-0 z-50` overlay" and an equal-z paint-order collision; on
 * current `main`, `PlannerSlideout.tsx` no longer renders that overlay
 * inline (it delegates to `SlideoutPanel`, whose real z is `z-[101]`/
 * `z-[111]` — see below), and the `z-50` text still present in that file
 * is dead code inside a JSX comment (a disabled warmup-recording modal).
 * Same root cause and same fix either way: `z-50` didn't clear the real
 * ceiling, whichever file defines it.
 *
 * ═══ WHY THIS GUARD READS SOURCE, NOT COMPUTED STYLE ═══════════════════
 * jsdom does not apply real CSS cascade/layout, so Tailwind's arbitrary
 * `z-[200]` never resolves to a computed z-index in a unit test — only in
 * a real browser (see the manual/e2e verification for that). This test
 * instead parses source files directly and compares the z-index TOKENS
 * that Tailwind would actually turn into CSS. It is a static tripwire, not
 * a substitute for visually opening the menu.
 *
 * ═══ THE COMMENT TRAP ═══════════════════════════════════════════════════
 * `select.tsx`'s own incident comment narrates the bug in prose and
 * therefore contains the literal strings "z-50", "z-[101]", "z-[111]", and
 * "z-[120]" right next to the real "z-[200]" class. A naive regex over the
 * raw file text can match a comment's number instead of (or in addition
 * to) the live class, and pass even with the bug re-introduced — an
 * earlier draft of this guard read the docblock's own explanation and
 * passed with `z-50` restored in the actual class. This guard strips `//`
 * and `/* *\/` comments BEFORE scanning EVERY file it reads, so it only
 * ever sees code Tailwind would actually apply.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

/** Strips `//` line comments and `/* *\/` block comments (incl. JSX `{/* *\/}`) from source. */
function stripComments(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\n]*/g, "");
}

/** Every `z-<n>` / `z-[<n>]` Tailwind token found in (comment-stripped) source. */
function zIndexTokens(src: string): number[] {
  const matches = [...src.matchAll(/\bz-\[(\d+)\]|\bz-(\d+)\b/g)];
  return matches.map((m) => Number(m[1] ?? m[2]));
}

function maxZIndex(src: string): number {
  const tokens = zIndexTokens(src);
  if (tokens.length === 0) {
    throw new Error("no z-index Tailwind class found in source");
  }
  return Math.max(...tokens);
}

function readStripped(relPath: string): string {
  return stripComments(readFileSync(join(process.cwd(), relPath), "utf8"));
}

describe("SelectContent vs the app's nested-surface z-index layers", () => {
  it("comment-stripping actually removes stray z-index numbers from prose", () => {
    // Sanity check on the stripper itself: a comment mentioning z-50 (and
    // even a bare "200") right next to real code at z-[9999] must not let
    // the comment's numbers leak into the scan.
    const decoy = `
      // legacy z-50 lost to the panel; the fix is 200, not this next line
      const cls = "relative z-[9999] rounded-md";
    `;
    expect(maxZIndex(stripComments(decoy))).toBe(9999);
  });

  it("SelectContent's z-index beats SlideoutPanel's highest defined layer (RED if select.tsx regresses to z-50)", () => {
    const selectZ = maxZIndex(readStripped("components/shadcn/select.tsx"));
    // `SlideoutPanel.tsx` is the actual component `PlannerSlideout.tsx`
    // renders through (SLIDEOUT_LAYER_BASE z-[101], SLIDEOUT_LAYER_ELEVATED
    // z-[111]) — the real "slideout" ceiling, not whatever text happens to
    // appear in PlannerSlideout.tsx itself (which contains dead/commented
    // markup that would give a false reading).
    const slideoutZ = maxZIndex(readStripped("components/ui/SlideoutPanel.tsx"));

    expect(selectZ).toBeGreaterThan(slideoutZ);
  });

  it("SelectContent's z-index beats Modal's highest defined layer too (z-[120], a Modal opened on top of an elevated slideout)", () => {
    const selectZ = maxZIndex(readStripped("components/shadcn/select.tsx"));
    const modalZ = maxZIndex(readStripped("components/ui/Modal.tsx"));

    expect(selectZ).toBeGreaterThan(modalZ);
  });
});
