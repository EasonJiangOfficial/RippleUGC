// @vitest-environment jsdom
/**
 * `Reveal` (app/editors/EditorsClient.tsx) is the scroll-in wrapper behind
 * every section on /editors. Its old reduced-motion branch swapped the
 * rendered tree — `motion.div` (server; framer's useReducedMotion() is
 * always `null`/falsy during SSR, no `window`) vs a plain `div` (client;
 * the hook resolves the real media query SYNCHRONOUSLY on the very first
 * client render, see node_modules/framer-motion's use-reduced-motion.mjs).
 * That is a genuine hydration mismatch on the `style` attribute, and React
 * explicitly does NOT patch style mismatches up ("This won't be patched
 * up" — reproduced via Playwright against a real `next dev` server with
 * `reducedMotion: "reduce"`, e2e/visual style, before this fix landed): the
 * section stayed stuck at the server's `opacity: 0` forever.
 *
 * The fix: Reveal always renders `motion.div` (same tree on both paths —
 * `reduce` only picks the transition duration, a value, not the shape) and
 * carries a `.reveal-fx` class that app/globals.css forces to `opacity: 1`
 * under `@media (prefers-reduced-motion: reduce)` — a CSS guarantee that
 * needs no hydration agreement at all. This test pins the React-level half
 * of that contract: same element shape, and never an inline opacity:0 that
 * only a (skipped) animation would later clear.
 */
import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { render, screen } from "@testing-library/react";
import { readFileSync } from "fs";
import path from "path";

import { Reveal } from "@/app/editors/EditorsClient";

function setReducedMotion(matches: boolean) {
  window.matchMedia = vi.fn().mockImplementation((query: string) => ({
    matches,
    media: query,
    onchange: null,
    addListener: vi.fn(),
    removeListener: vi.fn(),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    dispatchEvent: vi.fn(),
  })) as unknown as typeof window.matchMedia;
}

afterEach(() => setReducedMotion(false));

describe("Reveal under prefers-reduced-motion", () => {
  beforeEach(() => setReducedMotion(true));

  it("renders its content wrapped in an element carrying the CSS visibility guard", () => {
    render(
      <Reveal>
        <p>Four steps, no meetings</p>
      </Reveal>,
    );
    const text = screen.getByText("Four steps, no meetings");
    const wrapper = text.parentElement;
    expect(wrapper).not.toBeNull();
    // `.reveal-fx` is what app/globals.css's reduced-motion media query
    // targets to force opacity:1 — losing this class is the whole bug.
    expect(wrapper?.className).toContain("reveal-fx");
  });

  it("keeps rendering motion.div's own initial inline style (opacity:0 is expected here — the CSS guard is what neutralises it, not the absence of the style)", () => {
    render(
      <Reveal>
        <p>The queue keeps time</p>
      </Reveal>,
    );
    const wrapper = screen.getByText("The queue keeps time").parentElement;
    // Framer applies `initial` synchronously as an inline style regardless of
    // `reduce` — that's fine and expected; jsdom doesn't load app/globals.css,
    // so this inline style is exactly what a real reduced-motion browser also
    // parses on first paint. What makes it SAFE is that (a) it's the same
    // style server and client would both produce (no structural branch to
    // mismatch on) and (b) `.reveal-fx` (asserted above) is the hook the CSS
    // media query uses to force opacity:1 regardless of this inline value.
    // See the `.reveal-fx` pin below for the other half of that contract.
    expect(wrapper?.getAttribute("style") ?? "").toMatch(/opacity:\s*0\b/);
  });

  it("still forwards a caller className alongside reveal-fx", () => {
    render(
      <Reveal className="self-center">
        <p>One edit, itemised</p>
      </Reveal>,
    );
    const wrapper = screen.getByText("One edit, itemised").parentElement;
    expect(wrapper?.className).toContain("reveal-fx");
    expect(wrapper?.className).toContain("self-center");
  });
});

describe("Reveal without reduced motion", () => {
  it("renders the same element shape (reveal-fx on the same motion.div)", () => {
    setReducedMotion(false);
    render(
      <Reveal>
        <p>The queue is open.</p>
      </Reveal>,
    );
    const wrapper = screen.getByText("The queue is open.").parentElement;
    expect(wrapper?.className).toContain("reveal-fx");
  });
});

describe("app/globals.css ships the .reveal-fx visibility guard", () => {
  // jsdom never loads app/globals.css, so the component tests above can't
  // observe the CSS override taking effect — pin its existence directly so
  // a future edit can't drop the class name (or the rule) out of sync.
  const css = readFileSync(
    path.resolve(process.cwd(), "app/globals.css"),
    "utf-8",
  );

  it("forces .reveal-fx to full, static visibility under prefers-reduced-motion", () => {
    const mediaIndex = css.indexOf("@media (prefers-reduced-motion: reduce)");
    expect(mediaIndex, "no reduced-motion @media block found in globals.css").toBeGreaterThan(-1);

    const ruleIndex = css.indexOf(".reveal-fx", mediaIndex);
    expect(
      ruleIndex,
      ".reveal-fx rule not found after the reduced-motion @media query",
    ).toBeGreaterThan(mediaIndex);

    // Pull just the .reveal-fx rule body (up to its closing brace).
    const bodyStart = css.indexOf("{", ruleIndex);
    const bodyEnd = css.indexOf("}", bodyStart);
    const rule = css.slice(bodyStart, bodyEnd);

    expect(rule).toMatch(/opacity:\s*1\s*!important/);
    expect(rule).toMatch(/transform:\s*none\s*!important/);
  });
});
