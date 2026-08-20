// @vitest-environment jsdom
/**
 * Ripple V2 design-language page — section 09 prints a timings table.
 *
 * "120ms — state", "600ms — echo", "0ms — prefers-reduced-motion". On a page
 * whose entire thesis is that the printed figure is the measured one (the
 * type scale is floored this way by design-language-typography.test.ts, and
 * every swatch ratio by design-language-tokens.test.ts), those four rows are
 * the only printed spec nothing checks against the sheet that implements it.
 *
 * design-language-reduced-motion.test.ts pins the 0ms row and stops there, so
 * a transition retuned to 180ms — or an echo slowed to 900ms — leaves the card
 * printing a number the page no longer honours, and every existing test is
 * still green. A reviewer reads the card, not the stylesheet.
 *
 * Asserted against the REAL component: the card it renders, and the sheet it
 * injects beside it.
 */
import React from "react";
import { describe, it, expect } from "vitest";
import { render } from "@testing-library/react";

import { DesignLanguageClient } from "@/app/review/harness/design-language/DesignLanguageClient";

const { container } = render(<DesignLanguageClient initialTheme="light" />);

/** The page's own sheet — RippleLoader injects a separate `rl-` one. */
const CSS = (() => {
  const own = Array.from(container.querySelectorAll("style"))
    .map((s) => s.textContent ?? "")
    .filter((t) => t.includes(".dl-root {"));
  expect(own).toHaveLength(1);
  // Comments quote timings in prose; only declarations are the spec.
  return own[0].replace(/\/\*[\s\S]*?\*\//g, "");
})();

/** The printed table: every `<li>` that leads with a mono duration. */
const PRINTED = Array.from(container.querySelectorAll("li"))
  .map((li) => ({
    ms: Number(/^(\d+)ms$/.exec((li.querySelector(".dl-num")?.textContent ?? "").trim())?.[1]),
    label: (li.textContent ?? "").toLowerCase(),
  }))
  .filter((r) => Number.isFinite(r.ms));

/** Every duration the sheet actually declares, with the rule it sits in. */
const DECLARED = Array.from(
  CSS.matchAll(/([^{}]+)\{([^{}]*)\}/g),
).flatMap(([, selector, body]) =>
  Array.from(body.matchAll(/(\d+(?:\.\d+)?)ms/g)).map((m) => ({
    selector: selector.replace(/\s+/g, " ").trim(),
    body,
    ms: Number(m[1]),
  })),
);

describe("design-language — the printed timings are the applied timings", () => {
  it("prints a timings table at all — an empty card would pass every check below vacuously", () => {
    expect(PRINTED.map((r) => r.ms).sort((a, b) => a - b)).toEqual([0, 120, 200, 600]);
  });

  it("declares durations at all — an unparsed sheet would pass vacuously", () => {
    expect(DECLARED.length).toBeGreaterThanOrEqual(10);
  });

  it("declares no duration the card does not print", () => {
    const printed = new Set(PRINTED.map((r) => r.ms));
    const rogue = DECLARED.filter((d) => !printed.has(d.ms)).map(
      (d) => `${d.selector} — ${d.ms}ms`,
    );
    expect(rogue).toEqual([]);
  });

  it("runs the echo at exactly the duration the card prints beside 'echo'", () => {
    const printed = PRINTED.find((r) => r.label.includes("echo"));
    expect(printed).toBeDefined();
    const echo = DECLARED.filter((d) => /animation:\s*dl-echo/.test(d.body));
    // The rule that starts it (hover / the specimen) — one figure, not two.
    expect(echo.length).toBeGreaterThanOrEqual(1);
    for (const rule of echo) expect(rule.ms).toBe(printed!.ms);
  });

  it("runs every state transition at the duration the card prints beside 'state'", () => {
    const printed = PRINTED.find((r) => r.label.includes("state"));
    expect(printed).toBeDefined();
    const transitions = DECLARED.filter((d) => /(^|;|\s)transition:/.test(d.body));
    expect(transitions.length).toBeGreaterThanOrEqual(5);
    const off = transitions
      .filter((d) => d.ms !== printed!.ms)
      .map((d) => `${d.selector} — ${d.ms}ms`);
    expect(off).toEqual([]);
  });
});
