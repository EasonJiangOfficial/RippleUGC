// @vitest-environment jsdom
/**
 * Ripple V2 design-language page — the checkbox specimen paints from a
 * SIBLING COMBINATOR, and nothing joins that rule to the markup.
 *
 * The control is a hidden native input followed by a painted span:
 *
 *   .dl-check input:checked + .dl-checkbox     { background: var(--dl-accent); }
 *   .dl-check input:checked + .dl-checkbox svg { opacity: 1; }
 *
 * The span is only ever filled, and its tick only ever revealed, while it is
 * the IMMEDIATE next sibling of a checked input. Wrap the input in a div, put
 * anything between the two, or move the class onto a child — all ordinary
 * refactors, all type-clean — and the rule stops matching. The specimen then
 * renders an empty, unfilled box next to the words "Also post to TikTok",
 * which is a design-reference page telling a reviewer the wrong thing about
 * its own checked state.
 *
 * The neighbouring floors do not see this:
 *
 *  - "the markup and the stylesheet agree" (DesignLanguageClient.component
 *    .test.tsx) joins a `className="dl-foo"` to a `.dl-foo` RULE — both
 *    halves here exist and agree, it is the STRUCTURE between them that
 *    breaks;
 *  - design-language-svg-paint.test.tsx deliberately skips the tick
 *    (`if (cls.includes("dl-checkbox")) ...`) because it is invisible until
 *    checked;
 *  - design-language-demo-state.test.tsx asserts the input stays checked
 *    across a theme flip — React state, not the CSS binding.
 *
 * jsdom evaluates selectors properly, so the honest check is to take the
 * selectors out of the page's OWN stylesheet and require each to match the
 * page's own markup.
 */
import React from "react";
import { describe, it, expect } from "vitest";
import { render } from "@testing-library/react";

import { DesignLanguageClient } from "@/app/review/harness/design-language/DesignLanguageClient";

/** The page's own sheet — RippleLoader injects a separate `rl-` one. */
function sheet(container: HTMLElement): string {
  const own = Array.from(container.querySelectorAll("style"))
    .map((s) => s.textContent ?? "")
    .filter((t) => t.includes(".dl-root {"));
  expect(own).toHaveLength(1);
  return own[0].replace(/\/\*[\s\S]*?\*\//g, "");
}

/**
 * Every selector in the sheet that describes the checked control, taken from
 * the sheet rather than retyped here — a renamed class fails as a missing
 * selector instead of quietly testing a rule that no longer exists.
 */
function checkedSelectors(css: string): string[] {
  return Array.from(css.matchAll(/([^{}]*\+\s*\.dl-checkbox[^{}]*)\{/g))
    .map((m) => m[1].trim())
    .filter((s) => s.includes(":checked"));
}

describe("design-language — the checked checkbox is bound to the markup it paints", () => {
  const mount = () => {
    const { container } = render(<DesignLanguageClient initialTheme="light" />);
    return { container, css: sheet(container) };
  };

  it("declares the checked rules at all — a sheet with none would pass vacuously", () => {
    const sels = checkedSelectors(mount().css);
    // The fill, and the tick's reveal.
    expect(sels.length).toBeGreaterThanOrEqual(2);
    expect(sels.some((s) => /\bsvg\b/.test(s))).toBe(true);
  });

  it("renders a checked checkbox specimen — an unchecked page would pass vacuously", () => {
    const { container } = mount();
    const inputs = Array.from(
      container.querySelectorAll<HTMLInputElement>('.dl-check input[type="checkbox"]'),
    );
    expect(inputs.length).toBeGreaterThan(0);
    expect(inputs.some((i) => i.checked)).toBe(true);
  });

  it("matches every checked rule the sheet declares against the real markup", () => {
    // One of the rules is theme-scoped (`.dl-root.dark ...`), so it can only
    // match while the page is in that theme. A rule that matches in NEITHER
    // theme is a rule painting nothing.
    const rendered = (["light", "dark"] as const).map((theme) => {
      const { container } = render(<DesignLanguageClient initialTheme={theme} />);
      return container;
    });
    const unmatched = checkedSelectors(mount().css).filter((sel) =>
      rendered.every((c) => c.querySelector(sel) === null),
    );
    expect(unmatched).toEqual([]);
  });

  it("keeps the painted span the immediate next sibling of the input", () => {
    const { container } = mount();
    for (const input of Array.from(
      container.querySelectorAll<HTMLInputElement>('.dl-check input[type="checkbox"]'),
    )) {
      const next = input.nextElementSibling;
      expect(next?.className).toContain("dl-checkbox");
      // The tick lives inside that span, so `+ .dl-checkbox svg` resolves.
      expect(next?.querySelector("svg")).not.toBeNull();
    }
  });
});
