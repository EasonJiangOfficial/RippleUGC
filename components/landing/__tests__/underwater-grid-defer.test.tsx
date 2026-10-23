// @vitest-environment jsdom
/**
 * ═══ THE GRID BUILDS NOTHING UNTIL IT IS NEARLY DUE ════════════════════════
 *
 * Owner, 2026-09-04, having ruled out a loading screen: *"Okay stream and warm
 * ahead then."*
 *
 * This wrapper opens several viewports below the hero, and its effect used to
 * run on mount — `getContext("webgl2")`, two shader compiles, a link, a VAO, a
 * buffer, a half-float height texture and a rAF loop — competing with the
 * hero's own WebGL and the first paint for a section nobody can see yet.
 * Measured on the dev server at 1440x900 (three runs, page never scrolled):
 * the grid's context was created at 413 / 422 / 430 ms.
 *
 * The gate is `useNearViewport` at the SAME head start the fade uses, so the
 * build finishes before the first frame the grid is due on — never after it.
 * Neither half of that is visible in a screenshot until it is already wrong,
 * so it is asserted here on the call itself.
 */
import { render, act, cleanup } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import UnderwaterGrid from "../UnderwaterGrid";

/** An IntersectionObserver this file fires by hand. */
function installObserver() {
  const made: { rootMargin: string; fire: (isIntersecting: boolean) => void }[] = [];
  class FakeIO {
    constructor(
      private cb: (entries: { isIntersecting: boolean }[]) => void,
      opts?: { rootMargin?: string },
    ) {
      made.push({
        rootMargin: opts?.rootMargin ?? "",
        fire: (isIntersecting: boolean) => cb([{ isIntersecting }]),
      });
    }
    observe() {}
    disconnect() {}
    unobserve() {}
    takeRecords() { return []; }
  }
  const prev = (globalThis as { IntersectionObserver?: unknown }).IntersectionObserver;
  (globalThis as { IntersectionObserver?: unknown }).IntersectionObserver = FakeIO;
  return { made, restore: () => { (globalThis as { IntersectionObserver?: unknown }).IntersectionObserver = prev; } };
}

/** Count the context requests, and refuse them: no WebGL2 is a supported
 *  outcome here (the sections are plain white), so the effect bails cleanly
 *  and what is left to observe is exactly WHEN it asked. */
function countContexts() {
  const calls: string[] = [];
  const spy = vi
    .spyOn(HTMLCanvasElement.prototype, "getContext")
    .mockImplementation(function (this: HTMLCanvasElement, type: string) {
      calls.push(type);
      return null;
    } as typeof HTMLCanvasElement.prototype.getContext);
  return { calls, spy };
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("UnderwaterGrid defers its WebGL2 context", () => {
  it("asks for no context on mount, and exactly one once the grid is near", () => {
    const io = installObserver();
    const { calls } = countContexts();
    try {
      window.innerHeight = 900;
      render(<UnderwaterGrid><section>cards</section></UnderwaterGrid>);
      // Mounted, several viewports above the grid: nothing has been built.
      expect(calls).toEqual([]);
      expect(io.made).toHaveLength(1); // the hook's, and only the hook's

      act(() => io.made[0].fire(false));
      expect(calls).toEqual([]);

      act(() => io.made[0].fire(true));
      expect(calls).toEqual(["webgl2"]);
    } finally {
      io.restore();
    }
  });

  it("watches at least one whole viewport of head start below the fold", () => {
    // The fade begins while the wrapper is still ~59svh below the fold, so a
    // plain threshold-0 gate would arm after the grid is due on screen — the
    // blank white viewport the second pass was written to kill.
    const io = installObserver();
    countContexts();
    try {
      window.innerHeight = 900;
      render(<UnderwaterGrid><section>cards</section></UnderwaterGrid>);
      const parts = io.made[0].rootMargin.split(" ");
      expect(parts).toHaveLength(4);
      // One screen above, for a deep link that scrolls back up into it...
      expect(parts[0]).toBe("900px");
      // ...and at least one whole screen of head start below.
      expect(Number.parseFloat(parts[2])).toBeGreaterThanOrEqual(900);
    } finally {
      io.restore();
    }
  });

  it("falls back to building at once where there is no IntersectionObserver", () => {
    // The hook decides WHEN, never WHETHER: a browser that cannot observe gets
    // the old eager behaviour rather than a section that never paints.
    const prev = (globalThis as { IntersectionObserver?: unknown }).IntersectionObserver;
    (globalThis as { IntersectionObserver?: unknown }).IntersectionObserver = undefined;
    const { calls } = countContexts();
    try {
      render(<UnderwaterGrid><section>cards</section></UnderwaterGrid>);
      expect(calls).toEqual(["webgl2"]);
    } finally {
      (globalThis as { IntersectionObserver?: unknown }).IntersectionObserver = prev;
    }
  });
});
