// @vitest-environment jsdom
/**
 * Ripple V2 design-language page — the tokens the MARKUP reads.
 *
 * The page paints from `--dl-*` custom properties in two places, and only one
 * of them is floored today:
 *
 *  - The stylesheet's own `var()` references are checked by
 *    __tests__/components/DesignLanguageClient.component.test.tsx ("resolves
 *    every token the stylesheet reads back at itself"). That test scans the
 *    SHEET.
 *  - Roughly fifty more `var(--dl-*)` references are written straight into
 *    inline `style={{ ... }}` objects in the JSX — the footer's
 *    `var(--dl-loud-muted)`, the masthead toggle's `var(--dl-accent)`, every
 *    `Status` colour, the section-06 tags, the kill-grid headings. Nothing
 *    scans those.
 *
 * A custom property that does not resolve is not an error anywhere. CSS drops
 * the declaration and the element inherits: `color: var(--dl-typo)` renders
 * the footer in whatever the parent was — on `.dl-scope` that is loud text on
 * loud fill, i.e. invisible. TypeScript sees a string. The visual auditor
 * only runs against a live dev server. So a renamed or dropped token ships,
 * and the reviewer looking at the page cannot tell a token that vanished from
 * a design decision.
 *
 * This walks the REAL rendered DOM in BOTH themes and requires every token
 * the markup names to be declared by the sheet the page ships with it.
 */
import React from "react";
import { describe, it, expect } from "vitest";
import { render } from "@testing-library/react";

import { DesignLanguageClient } from "@/app/review/harness/design-language/DesignLanguageClient";

function paint(theme: "light" | "dark") {
  const { container } = render(<DesignLanguageClient initialTheme={theme} />);
  const own = Array.from(container.querySelectorAll("style"))
    .map((s) => s.textContent ?? "")
    .filter((t) => t.includes(".dl-root {"));
  expect(own).toHaveLength(1);
  const css = own[0].replace(/\/\*[\s\S]*?\*\//g, "");

  // `.dl-root.dark` only OVERRIDES. A token declared solely in the dark half
  // is undefined on the light page, so the base block is the real floor.
  const base = css.slice(css.indexOf(".dl-root {"), css.indexOf(".dl-root.dark {"));
  const declared = new Set(
    Array.from(base.matchAll(/(--dl-[A-Za-z0-9_-]+)\s*:/g)).map((m) => m[1]),
  );

  // Every token named from an inline style attribute, with the element that
  // named it, so a failure says WHERE.
  const used: Array<{ token: string; at: string }> = [];
  for (const el of Array.from(container.querySelectorAll<HTMLElement>("[style]"))) {
    for (const m of (el.getAttribute("style") ?? "").matchAll(/var\((--dl-[A-Za-z0-9_-]+)/g)) {
      used.push({
        token: m[1],
        at: `${el.tagName.toLowerCase()}.${el.className || "(no class)"}`,
      });
    }
  }
  return { declared, used, css };
}

describe.each(["light", "dark"] as const)(
  "design-language (%s) — every token the markup names is declared",
  (theme) => {
    it("finds inline tokens at all — an empty sweep would pass vacuously", () => {
      const { used, declared } = paint(theme);
      expect(used.length).toBeGreaterThan(20);
      expect(declared.size).toBeGreaterThan(15);
    });

    it("resolves every var(--dl-*) written into an inline style", () => {
      const { used, declared, css } = paint(theme);
      const unresolved = used.filter(({ token }) => {
        if (declared.has(token)) return false;
        // A reference carrying its own fallback still paints.
        if (new RegExp(`var\\(${token},`).test(css)) return false;
        return true;
      });
      expect(unresolved.map((u) => `${u.token} on ${u.at}`).sort()).toEqual([]);
    });

  },
);

describe("design-language — the loud surfaces read their own tokens, not the page's", () => {
  /**
   * `.dl-scope` (the display panel and the footer) swaps the ground to
   * `--dl-loud` and the type to `--dl-loud-text`/`--dl-loud-muted`. Painting
   * a child of a loud surface with the ordinary `--dl-text` or `--dl-muted`
   * is the one token mistake that still resolves — it just renders ink on
   * near-black, which no "is it declared" check can see.
   */
  it.each(["light", "dark"] as const)("%s: no descendant of .dl-scope paints with a non-loud ink token", (theme) => {
    const { container } = render(<DesignLanguageClient initialTheme={theme} />);
    const scopes = Array.from(container.querySelectorAll(".dl-scope"));
    expect(scopes.length).toBeGreaterThan(0);

    const offenders: string[] = [];
    for (const scope of scopes) {
      for (const el of Array.from(scope.querySelectorAll<HTMLElement>("[style]"))) {
        const style = el.getAttribute("style") ?? "";
        const colour = /(?:^|;)\s*color:\s*var\((--dl-[A-Za-z0-9_-]+)/.exec(style);
        if (!colour) continue;
        if (!/^--dl-loud-/.test(colour[1]) && colour[1] !== "--dl-accent-label") {
          offenders.push(`${colour[1]} on ${el.tagName.toLowerCase()}.${el.className}`);
        }
      }
    }
    expect(offenders.sort()).toEqual([]);
  });
});
