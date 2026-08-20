// @vitest-environment jsdom
/**
 * Ripple V2 design-language page — the graticule never runs under working copy.
 *
 * The stylesheet states this as a law, in its own comment beside `.dl-grid`:
 * "sub-display text on a graticule sits on a solid .dl-shield plate so the
 * grid never runs beneath working copy." It then names its enforcement:
 * "The auditor at e2e/visual/design-language-audit.mjs enforces both rules
 * fail-closed."
 *
 * That auditor is a standalone Playwright script. It needs a dev server, it is
 * invoked by hand (`BASE=… node e2e/visual/design-language-audit.mjs`), and it
 * is excluded from the vitest run that gates every merge on this repo. So on
 * the path a change actually travels, the law is unenforced — the sheet says
 * a script guards it and the script is not in the loop.
 *
 * `design-language-shield-plate.test.tsx` measures the CONTRAST of the shields
 * that exist. It cannot see a caption that never got one: delete `dl-shield`
 * from the masthead's "FIG. 01" readout and every existing guard stays green
 * while 11px mono sits directly on a hairline grid — the exact legibility
 * failure the shield was introduced to end, and the reason grain was retired.
 *
 * So bring the placement half of the rule into the unit suite. For every text
 * leaf inside a `.dl-grid` surface: either it is display-sized (the sheet's own
 * font-size, resolved through the cascade), or something between it and the
 * grid paints an opaque plate behind it — a `.dl-shield`, or a filled control
 * that is its own plate. Asserted against the REAL component's markup and the
 * REAL stylesheet.
 */
import React from "react";
import { describe, it, expect } from "vitest";
import { render } from "@testing-library/react";

import { DesignLanguageClient } from "@/app/review/harness/design-language/DesignLanguageClient";
import { SRC, stripComments, paintOf, describeEl, type Theme } from "./dl-colour";

/** Below this computed px, text is "sub-display" — the auditor's own threshold. */
const DISPLAY_MIN = 32;

/**
 * Every selector in the sheet that sets a font-size, in source order.
 *
 * `clamp(56px, 9vw, 104px)` is read at its FLOOR: the display classes are the
 * only exemption from the shield, so the narrowest viewport — where they are
 * smallest — is the one that has to clear the bar.
 */
const FONT_SIZES: Array<{ selector: string; px: number }> = (() => {
  const css = stripComments(SRC);
  const start = css.indexOf("const CSS = `");
  const sheet = css.slice(start + "const CSS = `".length, css.indexOf("\n`;", start));
  const flat = sheet.replace(/@[a-z-]+[^{]*\{(?:[^{}]*\{[^{}]*\}\s*)*\}/gi, "");

  const out: Array<{ selector: string; px: number }> = [];
  for (const m of flat.matchAll(/(^|\n)([^{}\n][^{}]*)\{([^{}]*)\}/g)) {
    const raw = /(?:^|;)\s*font-size\s*:\s*([^;]+)/.exec(m[3])?.[1]?.trim();
    if (!raw) continue;
    const clamped = /^clamp\(\s*([\d.]+)px/.exec(raw);
    const px = clamped ? Number(clamped[1]) : Number(/^([\d.]+)px$/.exec(raw)?.[1]);
    if (!Number.isFinite(px)) continue;
    for (const selector of m[2].split(",").map((s) => s.trim())) out.push({ selector, px });
  }
  return out;
})();

/** The root's own font-size — what text inherits when nothing else applies. */
const ROOT_PX = FONT_SIZES.find((f) => f.selector === ".dl-root")?.px;

/**
 * The size this element ends up at: the nearest ancestor-or-self that states
 * one, inline winning, and the last matching rule winning within the sheet.
 */
function fontSize(el: Element): number {
  for (let n: Element | null = el; n; n = n.parentElement) {
    const inline = /^([\d.]+)px$/.exec((n as HTMLElement).style.fontSize ?? "");
    if (inline) return Number(inline[1]);
    let found: number | undefined;
    for (const f of FONT_SIZES) if (n.matches(f.selector)) found = f.px;
    if (found !== undefined) return found;
  }
  return ROOT_PX!;
}

/** Elements holding their own visible words — not counting their children's. */
function textLeaves(root: Element): Element[] {
  return Array.from(root.querySelectorAll("*")).filter((el) =>
    Array.from(el.childNodes).some((n) => n.nodeType === 3 && (n.textContent ?? "").trim().length > 0),
  );
}

/** Does anything from `el` up to (and including) `grid` paint a solid plate? */
function plated(el: Element, grid: Element, theme: Theme): boolean {
  for (let n: Element | null = el; n && n !== grid; n = n.parentElement) {
    const paint = paintOf(n, theme);
    if (paint && paint.a >= 1) return true;
  }
  return false;
}

const THEMES: Theme[] = ["light", "dark"];

describe("design-language — the graticule never runs beneath working copy", () => {
  it("parsed the sheet's sizes and found grid surfaces at all — an empty sweep would pass vacuously", () => {
    expect(FONT_SIZES.length).toBeGreaterThan(5);
    expect(ROOT_PX).toBeGreaterThan(0);

    const { container } = render(<DesignLanguageClient initialTheme="light" />);
    const grids = container.querySelectorAll(".dl-grid");
    // The masthead figure and the empty-state panel. Fewer means the page moved.
    expect(grids.length).toBeGreaterThanOrEqual(2);
    expect([...grids].reduce((n, g) => n + textLeaves(g).length, 0)).toBeGreaterThanOrEqual(3);
  });

  it("sizes the display classes above the bar, so the exemption below is a real one and not everything", () => {
    const display = FONT_SIZES.filter((f) => /^\.dl-d[12]$/.test(f.selector));
    expect(display).toHaveLength(2);
    for (const d of display) expect(d.px).toBeGreaterThanOrEqual(DISPLAY_MIN);

    // …and the sub-display voices really are below it, or the law is vacuous.
    for (const cls of [".dl-micro", ".dl-body", ".dl-sm"]) {
      const px = FONT_SIZES.filter((f) => f.selector === cls).pop()?.px;
      expect(px).toBeLessThan(DISPLAY_MIN);
    }
  });

  for (const theme of THEMES) {
    it(`${theme}: every sub-display text leaf on a graticule sits on a solid plate`, () => {
      const { container } = render(<DesignLanguageClient initialTheme={theme} />);
      const bare: string[] = [];

      for (const grid of container.querySelectorAll(".dl-grid")) {
        for (const leaf of textLeaves(grid)) {
          const px = fontSize(leaf);
          if (px >= DISPLAY_MIN) continue;
          if (plated(leaf, grid, theme)) continue;
          bare.push(`${describeEl(leaf)} at ${px}px — "${(leaf.textContent ?? "").trim().slice(0, 40)}"`);
        }
      }

      expect(bare).toEqual([]);
    });
  }
});
