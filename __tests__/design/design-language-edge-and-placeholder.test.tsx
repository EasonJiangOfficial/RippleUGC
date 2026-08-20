// @vitest-environment jsdom
/**
 * Ripple V2 design-language page — the two paints every guard in this folder
 * walks straight past.
 *
 * Every contrast floor here sweeps ELEMENTS and reads `color` / `background`:
 * ground-contrast, inline-ink, palette-panels, opacity-composite, status-colour.
 * Two paints on this page are neither, and so are measured by nothing:
 *
 *  1. `::placeholder`. `dl-colour.ts#rules()` drops every selector containing
 *     `::` by design ("pseudo-elements: handled by hand"), and the only one
 *     ever handled by hand is `::selection` (in ground-contrast) and
 *     `.dl-switch::after` (in switch-states). The caption field renders a real
 *     placeholder — "Write a caption…" — painted `var(--dl-faint)` on
 *     `var(--dl-raised)`. That is text, and WCAG 1.4.3 does not exempt it.
 *     Re-point --dl-faint one shade toward the surface, in either theme, and
 *     nothing in this suite moves: the swatch-ratio guard measures --dl-faint
 *     against the PANEL it is printed on, not against the input it paints in.
 *
 *  2. The resting BORDER of a control. `.dl-input`, `.dl-select`,
 *     `.dl-checkbox` (unchecked) and `.dl-btn-secondary` have no fill that
 *     distinguishes them from the page — the 1px `var(--dl-border)` edge IS
 *     the control. `--dl-border` is an ALPHA paint (0.55 on Day, 0.42 on
 *     Night), so what the eye receives is a composite nobody computes.
 *     ground-contrast's "3:1 non-text floor against the surface behind each
 *     control" reads `outline` only — the FOCUS ring — and its own header says
 *     so: the border was fixed inline while the ring beside it was not. The
 *     switch is the one control whose edge is measured (switch-states), and it
 *     is measured because someone wrote a test for that one control.
 *
 *     Both themes clear today by a margin of 0.4 (3.38:1 on Day) — thinning
 *     the alpha to 0.45 is a plausible "the borders are too heavy" tidy-up
 *     that drops the whole control set below WCAG 1.4.11 silently.
 *
 * Measured against the REAL component and the REAL shipped stylesheet, through
 * the same cascade emulator the sibling guards use.
 */
import React from "react";
import { describe, it, expect } from "vitest";
import { render } from "@testing-library/react";

import { DesignLanguageClient } from "@/app/review/harness/design-language/DesignLanguageClient";
import {
  SRC,
  stripComments,
  AA,
  NON_TEXT,
  contrast,
  describeEl,
  groundOf,
  over,
  resolve,
  type RGB,
  type Theme,
} from "./dl-colour";

const THEMES = ["light", "dark"] as const;

function mount(theme: Theme) {
  const { container } = render(<DesignLanguageClient initialTheme={theme} />);
  return container.querySelector<HTMLElement>(".dl-root")!;
}

/** Declarations of one rule of the scoped stylesheet, by exact selector. */
function declarations(selector: string): Record<string, string> {
  const src = stripComments(SRC);
  const i = src.indexOf(`\n${selector} {`);
  if (i < 0) throw new Error(`DesignLanguageClient: no CSS rule for "${selector}"`);
  // Start AFTER the opening brace: a pseudo-element selector carries its own
  // colons, and a declaration scan that begins at the selector reads
  // `dl-input::placeholder` as a property named `dl-input`.
  const open = src.indexOf("{", i);
  const end = src.indexOf("}", open);
  if (open < 0 || end < 0) throw new Error(`DesignLanguageClient: unterminated rule "${selector}"`);
  const out: Record<string, string> = {};
  for (const m of src.slice(open + 1, end).matchAll(/([a-z-]+)\s*:\s*([^;]+);/g)) out[m[1]] = m[2].trim();
  return out;
}

/** What a declared paint composites to over the opaque colour behind it. */
function composite(declared: string, theme: Theme, from: Element, ground: RGB): RGB {
  const p = resolve(declared, theme, from);
  if (!p) throw new Error(`unresolvable paint: ${declared}`);
  return over(p.rgb, p.a, ground);
}

/* ------------------------------------------------------------------ */
/* 1. the placeholder                                                  */
/* ------------------------------------------------------------------ */

describe("design-language — the placeholder is text, and takes the text floor", () => {
  const PLACEHOLDER = declarations(".dl-input::placeholder");

  it("renders an input carrying real placeholder copy — an empty sweep would pass vacuously", () => {
    const root = mount("light");
    const withCopy = Array.from(root.querySelectorAll<HTMLInputElement>("input.dl-input")).filter(
      (el) => (el.getAttribute("placeholder") ?? "").trim().length > 0,
    );
    expect(withCopy.map((el) => el.getAttribute("placeholder"))).toEqual(["Write a caption…"]);
  });

  it("paints it from a token rather than letting the browser pick — the default is UA-dependent", () => {
    expect(PLACEHOLDER.color).toMatch(/^var\(--dl-[a-z-]+\)$/);
  });

  it.each(THEMES)("%s: clears AA on the surface the input really paints under it", (theme) => {
    const root = mount(theme);
    const input = root.querySelector<HTMLInputElement>("input.dl-input[placeholder]")!;

    // The placeholder sits ON the input's own fill, so the element's own paint
    // is part of the ground here — unlike a border, which is measured against
    // what surrounds the control.
    const ground = groundOf(input, theme);
    const ink = composite(PLACEHOLDER.color, theme, input, ground);
    const ratio = contrast(ink, ground);

    expect({ theme, ratio: Number(ratio.toFixed(2)), passes: ratio >= AA }).toEqual({
      theme,
      ratio: Number(ratio.toFixed(2)),
      passes: true,
    });
  });
});

/* ------------------------------------------------------------------ */
/* 2. the resting edge of a control                                    */
/* ------------------------------------------------------------------ */

/**
 * The controls whose ONLY boundary is a border. Deliberately a list rather
 * than a sweep of every `border` in the sheet: `.dl-card`, `.dl-tablewrap` and
 * `.dl-table td` draw hairlines, which are decoration and are SUPPOSED to be
 * near-invisible. WCAG 1.4.11 covers the boundary of a component you operate.
 *
 * `.dl-switch` is left out only because switch-states.test.tsx already
 * measures both of its states against the same floor.
 */
const CONTROLS = [".dl-input", ".dl-select", ".dl-checkbox", ".dl-btn-secondary"] as const;

/**
 * The border paint that wins at rest: the last rule in source order that
 * matches and declares one. `.dl-btn` declares `border: 1px solid transparent`
 * and `.dl-btn-secondary` re-points only `border-color` — resolving that pair
 * the wrong way round is exactly how a secondary button loses its edge while
 * still "declaring a border".
 */
function borderRules(): Array<{ selector: string; paint: string }> {
  const css = stripComments(SRC);
  const start = css.indexOf("const CSS = `");
  const sheet = css.slice(start + "const CSS = `".length, css.indexOf("\n`;", start));
  // Drop @media / @keyframes whole — nothing in them applies at rest.
  const flat = sheet.replace(/@[a-z-]+[^{]*\{(?:[^{}]*\{[^{}]*\}\s*)*\}/gi, "");

  const out: Array<{ selector: string; paint: string }> = [];
  for (const m of flat.matchAll(/(^|\n)([^{}\n][^{}]*)\{([^{}]*)\}/g)) {
    const selector = m[2].trim();
    if (!selector.startsWith(".dl-") || selector.includes("::")) continue;
    if (/:(hover|active|focus|focus-visible|checked|disabled)\b/.test(selector)) continue;
    const decl = m[3];
    const long = /(?:^|;)\s*border-color\s*:\s*([^;]+)/.exec(decl)?.[1]?.trim();
    // `border: 1px solid <paint>` — the paint is the last token.
    const short = /(?:^|;)\s*border\s*:\s*([^;]+)/.exec(decl)?.[1]?.trim();
    const paint = long ?? (short ? short.split(/\s+/).pop()! : undefined);
    if (paint) out.push({ selector, paint });
  }
  return out;
}

const BORDER_RULES = borderRules();

function borderPaintOf(el: Element): string | undefined {
  let found: string | undefined;
  for (const r of BORDER_RULES) {
    try {
      if (el.matches(r.selector)) found = r.paint;
    } catch {
      /* a selector jsdom cannot parse cannot match either */
    }
  }
  return found;
}

describe("design-language — a control's edge is the control", () => {
  it("parsed border rules and rendered every control at all — an empty sweep would pass vacuously", () => {
    expect(BORDER_RULES.length).toBeGreaterThanOrEqual(6);
    const root = mount("light");
    for (const sel of CONTROLS) {
      expect({ sel, found: root.querySelectorAll(sel).length > 0 }).toEqual({ sel, found: true });
      expect({ sel, paint: borderPaintOf(root.querySelector(sel)!) }).not.toEqual({ sel, paint: undefined });
    }
  });

  it("states the premise: the edge is an ALPHA paint, so what the eye gets is a composite", () => {
    // If --dl-border ever becomes opaque this guard still holds, but the
    // compositing above it would be dead code measuring nothing.
    for (const theme of THEMES) {
      const root = mount(theme);
      const p = resolve("var(--dl-border)", theme, root.querySelector(".dl-input")!)!;
      expect({ theme, opaque: p.a >= 1 }).toEqual({ theme, opaque: false });
    }
  });

  it.each(THEMES)("%s: every control edge clears the 3:1 non-text floor against what surrounds it", (theme) => {
    const root = mount(theme);
    const failures: string[] = [];

    for (const sel of CONTROLS) {
      for (const el of Array.from(root.querySelectorAll(sel))) {
        const declared = borderPaintOf(el);
        if (!declared) continue;
        const p = resolve(declared, theme, el);
        if (!p) {
          // `transparent`, or a var chain that resolves to nothing. On a CARD
          // that is a design choice; on a control it is a control with no
          // boundary at all, which is the failure this guard exists for.
          failures.push(`${describeEl(el)} — edge paints nothing (${declared})`);
          continue;
        }

        // The edge is read against the SURROUND, not the control's own fill:
        // `outline-offset` aside, that is the boundary a user has to find.
        const surround = groundOf(el.parentElement, theme);
        const edge = over(p.rgb, p.a, surround);
        const ratio = contrast(edge, surround);
        if (ratio < NON_TEXT) failures.push(`${describeEl(el)} — edge ${ratio.toFixed(2)}:1`);
      }
    }

    expect(failures).toEqual([]);
  });
});
