// @vitest-environment jsdom
/**
 * Ripple V2 design-language page — every `dl-` class the markup wears is a
 * class the scoped stylesheet actually declares.
 *
 * The whole language is one hand-written template literal plus ~900 lines of
 * JSX that names its rules by string. Nothing binds the two. A class name
 * that does not resolve is the quietest failure this page has:
 *
 *  - `.dl-card` renamed in the sheet, missed in one of the four call sites →
 *    an unbordered, unpadded box that still contains the right words.
 *  - TYPE_SCALE carries its class as DATA (`cls: "dl-h1"`), so a typo there
 *    never appears in a className= literal at all. `dl-hl` renders the
 *    "heading-1" specimen at body size — under a label that says 32px, on
 *    the page whose job is to show the type scale.
 *  - `.dl-micro` dropped from one span → that caption silently leaves the
 *    mono/caps voice while every other test still passes.
 *
 * And every existing guard passes straight through all three. The contrast,
 * token, ratio and geometry suites measure the elements that DID render, from
 * their resolved paints; an element that lost its class renders fine and
 * measures fine. The typography suite re-derives the printed spec from the
 * rules the sheet declares — not from whether any element wears them.
 *
 * Walked off the REAL rendered DOM (not the source text) in BOTH themes,
 * because the data-driven classes only exist once React has rendered them.
 */
import React from "react";
import { describe, it, expect } from "vitest";
import { render } from "@testing-library/react";

import { DesignLanguageClient } from "@/app/review/harness/design-language/DesignLanguageClient";

/** The sheet as SHIPPED — read off the <style> the component injects. */
function sheetAndClasses(theme: "light" | "dark") {
  const { container } = render(<DesignLanguageClient initialTheme={theme} />);
  const css = container.querySelector("style")?.textContent ?? "";
  const classes = new Set<string>();
  for (const el of Array.from(container.querySelectorAll<HTMLElement>("[class]"))) {
    for (const c of Array.from(el.classList)) if (c.startsWith("dl-")) classes.add(c);
  }
  return { css, classes };
}

/** Class names the stylesheet declares a rule for, comments stripped. */
function declared(css: string): Set<string> {
  const body = css.replace(/\/\*[\s\S]*?\*\//g, "");
  return new Set([...body.matchAll(/\.(dl-[a-z0-9-]+)/g)].map((m) => m[1]));
}

describe.each(["light", "dark"] as const)(
  "design-language (%s) — the markup and the stylesheet name the same classes",
  (theme) => {
    const { css, classes } = sheetAndClasses(theme);
    const DECLARED = declared(css);

    it("found a sheet and a wearing markup at all — an empty sweep would pass vacuously", () => {
      // `.dl-root` alone is ~60 rules; the page wears dozens of them.
      expect(DECLARED.size).toBeGreaterThanOrEqual(40);
      expect(classes.size).toBeGreaterThanOrEqual(30);
    });

    it("declares a rule for every dl- class the page renders", () => {
      const orphans = [...classes].filter((c) => !DECLARED.has(c)).sort();
      expect(orphans).toEqual([]);
    });

    it("keeps the data-driven type-scale classes bound, not just the literal ones", () => {
      // TYPE_SCALE's `cls` never appears in a className= literal, so this is
      // the half of the page a source-text scan cannot see.
      for (const cls of ["dl-d1", "dl-d2", "dl-h1", "dl-h2", "dl-h3", "dl-body", "dl-sm"]) {
        expect({ cls, worn: classes.has(cls), declared: DECLARED.has(cls) }).toEqual({
          cls,
          worn: true,
          declared: true,
        });
      }
    });
  },
);
