/**
 * Guard: dismissing the planner's row slide-out must animate out, and must
 * leave the planner exactly where the user left it.
 *
 * ═══ WHAT BROKE ════════════════════════════════════════════════════════════
 * Owner, 2026-08-23, verbatim: *"when I click on a video row the slidout comes
 * out but when I click off of it theres no animation that goes back into the
 * side of the screen and also it goes to the top of hte planner for some
 * reason, it should stay put"*.
 *
 * Two independent causes, all three fixes guarded here.
 *
 * 1. NO EXIT ANIMATION — `app/posts/create/page.tsx` rendered the panel as
 *    `{slideoutOpen && <PlannerSlideout open={slideoutOpen} .../>}`. Flipping
 *    `slideoutOpen` to false destroyed the component, and with it the
 *    `AnimatePresence` inside `components/ui/SlideoutPanel.tsx` that owns the
 *    slide-out. An `exit` variant needs a mounted component to play on, so the
 *    panel vanished in one frame. Mount and open are now separate pieces of
 *    state; the mount outlives `open` by `SLIDEOUT_EXIT_MS`.
 *
 * 2. SCROLL RESET, FIRST CAUSE (on OPEN) — the whole page sits under ONE
 *    `<Suspense>` (the default export needs it for `useSearchParams`). The
 *    slide-out subtree pulls `next/dynamic` chunks. When one suspended, React
 *    hid every node in the nearest boundary with `display: none !important`
 *    and rendered the fallback: measured live, the page root went to
 *    `display: none`, `document.documentElement.scrollHeight` fell from 1879
 *    to 900 (the viewport), and the browser clamped `window.scrollY` from 500
 *    to 0. The content came back a frame later; the scroll offset did not.
 *    The slide-out now has its own boundary so the suspension stays inside it.
 *
 * 3. SCROLL RESET, SECOND CAUSE (on CLOSE) — `<PostPlannerTable>` carried BOTH
 *    `key={plannerKey}` and `refreshKey={plannerKey}`, and closing the panel
 *    bumped `plannerKey`. `refreshKey` asks the mounted table to refetch and
 *    merge; `key` threw the table away and rebuilt it from an empty `posts`
 *    array, collapsing the page for a frame with the same clamp-to-zero
 *    result. The `key` is gone; the refetch still happens through `refreshKey`
 *    (see the `prevRefreshKey` effect in `components/posts/PostPlannerTable.tsx`).
 *
 * ═══ WHY A SOURCE GUARD ════════════════════════════════════════════════════
 * All three are one-token edits in a 1,300-line page — re-adding `key=`
 * "to force a refresh", collapsing the mounted/open pair back into one flag,
 * or deleting a Suspense boundary that looks redundant next to the page-level
 * one. None of them fails a type-check and none of them fails a render test:
 * the symptom is a lost scroll offset and a missing 220ms animation, which
 * only a real browser sees. This file is the tripwire.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";

const read = (rel: string) =>
  readFileSync(path.join(process.cwd(), rel), "utf8");

/**
 * Same file with comments stripped.
 *
 * Both fixes are explained at length in a comment right beside the code they
 * fix — comments that necessarily quote the OLD, broken form. Matching against
 * the raw text would find those quotes and report the bug as still present, so
 * every assertion below runs against code only.
 */
const readCode = (rel: string) =>
  read(rel).replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

const PAGE = "app/posts/create/page.tsx";
const PANEL = "components/ui/SlideoutPanel.tsx";

describe("planner slide-out dismiss", () => {
  it("keeps the panel mounted after it is closed, so the exit can play", () => {
    const src = readCode(PAGE);
    // The mount gate must NOT be the same flag as the open gate.
    expect(src).toContain("{slideoutMounted && ");
    expect(src).not.toContain("{slideoutOpen && ");
    // ...and `open` must still be the animation flag passed down.
    expect(src).toContain("open={slideoutOpen}");
  });

  it("unmounts only after the panel's own exit duration has elapsed", () => {
    const page = readCode(PAGE);
    const panel = readCode(PANEL);
    // The delay is not a magic number in the page: it comes from the component
    // that owns the animation, so the two can never drift apart.
    expect(panel).toMatch(/export const SLIDEOUT_EXIT_MS = \d+/);
    expect(page).toContain(
      'import { SLIDEOUT_EXIT_MS } from "@/components/ui/SlideoutPanel"',
    );
    expect(page).toMatch(/setSlideoutMounted\(false\);\s*\},\s*SLIDEOUT_EXIT_MS/);
  });

  it("gives the panel a fixed-duration exit, not the enter spring", () => {
    // A spring has no single moment it is "done", so a caller that has to wait
    // out the exit before unmounting cannot be given a number. The exit is a
    // tween for that reason; the enter keeps its spring.
    const panel = readCode(PANEL);
    expect(panel).toMatch(
      /exit=\{\{[\s\S]*?duration: SLIDEOUT_EXIT_MS \/ 1000[\s\S]*?\}\}/,
    );
  });

  it("catches the slide-out's lazy chunks in its own Suspense boundary", () => {
    const src = readCode(PAGE);
    const mountIndex = src.indexOf("{slideoutMounted && ");
    expect(mountIndex).toBeGreaterThan(-1);
    const slideoutIndex = src.indexOf("<PlannerSlideout", mountIndex);
    expect(slideoutIndex).toBeGreaterThan(-1);
    // A boundary between the mount gate and the panel itself.
    expect(src.slice(mountIndex, slideoutIndex)).toContain("<Suspense");
  });

  it("never remounts the planner table to refresh it", () => {
    const src = readCode(PAGE);
    expect(src).not.toContain("key={plannerKey}");
    // The refetch path that replaced it must still be wired.
    expect(src).toContain("refreshKey={plannerKey}");
    expect(readCode("components/posts/PostPlannerTable.tsx")).toContain(
      "prevRefreshKey.current !== refreshKey",
    );
  });
});
