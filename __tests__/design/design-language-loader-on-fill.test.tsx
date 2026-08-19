// @vitest-environment jsdom
/**
 * Ripple V2 design-language page — the in-button loader cannot be invisible.
 *
 * RippleLoader paints from one of two sources (components/shadcn/ripple-loader.tsx):
 *
 *   color="primary" (the DEFAULT) -> var(--color-primary)
 *   color="current"               -> currentColor
 *
 * The page points --color-primary at Klein (#002FA7 in Day) and fills
 * .dl-btn-primary with --dl-accent, which is the SAME #002FA7. So the default
 * inside a primary button is Klein-on-Klein: contrast 1.00:1, a spinner that
 * renders and is simply not there. Dropping `color="current"` is a one-word
 * edit, it type-checks, and it is invisible in a screenshot for the same
 * reason the bug is — you cannot see a spinner that is not painting.
 *
 * __tests__/design/design-language-typography.test.ts checks that
 * --color-primary is legible per theme, but it reads the STYLESHEET; it never
 * asks which loader reads that token, so it passes with the button's loader
 * dissolved into its own fill. This asserts at the rendered DOM, over every
 * loader on the page at once, so a new one added inside a filled control is
 * caught too.
 */
import React from "react";
import { describe, it, expect } from "vitest";
import { render } from "@testing-library/react";

import { DesignLanguageClient } from "@/app/review/harness/design-language/DesignLanguageClient";

/** Every paint a loader subtree declares — Tailwind arbitrary classes and inline styles both. */
function paints(el: Element): string {
  return Array.from(el.querySelectorAll("*"))
    .concat([el])
    .map((n) => (n.getAttribute("class") ?? "") + " " + (n.getAttribute("style") ?? ""))
    .join(" ");
}

const READS_ACCENT_TOKEN = /var\(\s*--color-primary\s*\)/;

function loaders(container: HTMLElement) {
  return Array.from(container.querySelectorAll('[data-testid="ripple-loader"]'));
}

describe("design-language — a loader on the Klein fill inherits the label colour", () => {
  const { container } = render(<DesignLanguageClient initialTheme="light" />);

  const onFill = loaders(container).filter((l) => l.closest(".dl-btn-primary"));
  const offFill = loaders(container).filter((l) => !l.closest(".dl-btn-primary"));

  it("mounts a loader inside a Klein-filled button at all — otherwise this guard is vacuous", () => {
    expect(onFill.length).toBeGreaterThan(0);
  });

  it("never lets that loader paint from --color-primary, which IS the fill under it", () => {
    for (const l of onFill) {
      expect(paints(l)).not.toMatch(READS_ACCENT_TOKEN);
    }
  });

  it("marks it currentColor, so it reads the button's own label colour", () => {
    for (const l of onFill) {
      expect(l.getAttribute("class") ?? "").toContain("text-current");
    }
  });

  it("still paints the loaders that are NOT on a fill in Klein — the motif keeps its pigment", () => {
    // The counterpart floor: if the fix for the above were "make every loader
    // currentColor", the specimen loaders on .dl-card would go ink, not Klein,
    // and section 09's claim that the loader "simply inherits Klein" dies.
    expect(offFill.length).toBeGreaterThan(0);
    for (const l of offFill) {
      expect(paints(l)).toMatch(READS_ACCENT_TOKEN);
    }
  });
});
