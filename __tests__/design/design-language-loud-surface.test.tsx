// @vitest-environment jsdom
/**
 * Ripple V2 design-language page — the display (loud) surface has its own
 * physics, and two rules hold it together. Neither is checked anywhere else.
 *
 * `.dl-scope` is the near-black display panel (--dl-loud #0C1428): the
 * section-08 empty state and the page footer. It re-points --dl-gridline and
 * the plate under `.dl-shield`, and it sets `color: var(--dl-loud-text)`.
 * What it deliberately does NOT do is re-point the ink family. So:
 *
 *  1. THE KLEIN BUTTON DISAPPEARS ON IT. --dl-accent is #002FA7 in BOTH
 *     themes ("the pigment does not change in the dark"), and against a
 *     near-black ground it is 1.71:1 on the display fill and 1.86:1 on the
 *     night ground — far under the 3:1 WCAG non-text floor a control needs
 *     to read as a shape at all. On the Day page ground it is 9.80:1, so the
 *     problem is invisible on eight of the page's ten sections.
 *
 *     Two separate things rescue it, and they are easy to delete because
 *     each looks decorative on its own:
 *       - Night: `--dl-accent-border: rgba(124, 150, 255, 0.45)` (Day sets
 *         it to `transparent`, because Day does not need it).
 *       - Day, inside the display panel: an INLINE `borderColor` on that
 *         one primary button — the token cannot help, because Day's token is
 *         transparent and the panel is near-black regardless of theme.
 *     Drop either and the single most important CTA on the empty state
 *     becomes a 1.7:1 block on its own background. Nothing in the suite
 *     sees it: design-language-tokens.test.ts pairs the button LABEL with
 *     the fill (a text pair) and never asks whether the fill reads against
 *     what is behind it; design-language-svg-paint.test.ts walks the 3:1
 *     floor only over SVG stroke/fill attributes.
 *
 *  2. DAY INK ON THE DISPLAY FILL IS SUB-AA. --dl-text / --dl-muted /
 *     --dl-faint are Day values inside a `.dl-scope` subtree, because the
 *     panel is near-black in both themes but the ink tokens are not
 *     re-pointed: 1.29:1, 2.64:1 and 3.30:1 on #0C1428. Every piece of copy
 *     in a scope subtree therefore has to be painted from the --dl-loud-*
 *     family by hand, and today all of it is. One `.dl-faint-t` added to the
 *     footer or the empty state breaks that silently — the palette floor in
 *     design-language-tokens.test.ts checks those tokens against --dl-bg and
 *     --dl-raised, which is exactly the surface they are NOT on here.
 *
 * Both are asserted against the REAL component: the tokens are read out of
 * the shipped stylesheet, the structure and the inline paints out of the
 * rendered DOM.
 */
import React from "react";
import { describe, it, expect } from "vitest";
import { render } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { DesignLanguageClient } from "@/app/review/harness/design-language/DesignLanguageClient";

const SRC = readFileSync(
  join(__dirname, "..", "..", "app", "review", "harness", "design-language", "DesignLanguageClient.tsx"),
  "utf8",
);
const stripComments = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, "");

/* ---------------- colour ------------------------------------------ */

type RGB = readonly [number, number, number];

function parseHex(hex: string): RGB | null {
  const m = /^#([a-f\d]{2})([a-f\d]{2})([a-f\d]{2})$/i.exec(hex.trim());
  return m ? [parseInt(m[1], 16), parseInt(m[2], 16), parseInt(m[3], 16)] : null;
}

/** `rgba(r, g, b, a)` / `rgb(r, g, b)` -> channels + alpha. */
function parseRgba(v: string): { rgb: RGB; a: number } | null {
  const m = /^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)\s*(?:[,/]\s*([\d.]+)\s*)?\)$/i.exec(v.trim());
  if (!m) return null;
  return {
    rgb: [Number(m[1]), Number(m[2]), Number(m[3])],
    a: m[4] === undefined ? 1 : Number(m[4]),
  };
}

/** Composite a translucent paint over an opaque backdrop. */
function over(fg: RGB, a: number, bg: RGB): RGB {
  return [0, 1, 2].map((i) => Math.round(a * fg[i] + (1 - a) * bg[i])) as unknown as RGB;
}

/** WCAG 2.x relative luminance. */
function luminance([r, g, b]: RGB): number {
  const f = (c: number) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
}

function contrast(a: RGB, b: RGB): number {
  const la = luminance(a);
  const lb = luminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

/* ---------------- the shipped stylesheet --------------------------- */

/** Custom properties declared by one rule of the scoped stylesheet. */
function tokensOf(selector: string): Record<string, string> {
  const src = stripComments(SRC);
  const i = src.indexOf(`\n${selector} {`);
  if (i < 0) throw new Error(`DesignLanguageClient: no CSS rule for "${selector}"`);
  const end = src.indexOf("\n}", i);
  if (end < 0) throw new Error(`DesignLanguageClient: unterminated rule "${selector}"`);
  const out: Record<string, string> = {};
  for (const m of src.slice(i, end).matchAll(/(--[a-z0-9-]+)\s*:\s*([^;]+);/g)) out[m[1]] = m[2].trim();
  return out;
}

const DAY = tokensOf(".dl-root");
// `.dl-root.dark` only overrides; unlisted tokens still cascade from
// `.dl-root` on the same element. Resolve it the way the browser does.
const NIGHT = { ...DAY, ...tokensOf(".dl-root.dark") };

function hexTok(theme: Record<string, string>, name: string, label: string): RGB {
  const raw = theme[name];
  if (raw === undefined) throw new Error(`${label}: ${name} is gone from the stylesheet`);
  const rgb = parseHex(raw);
  if (!rgb) throw new Error(`${label}: ${name} is no longer a plain hex (${raw})`);
  return rgb;
}

/**
 * Every `.dl-foo { ... color: ... }` rule in the sheet, as class -> the
 * token it paints. Single-class selectors only — that is what the markup
 * wears, and a compound selector cannot make a class paint LESS.
 */
function classColourMap(): Record<string, string> {
  const out: Record<string, string> = {};
  for (const m of stripComments(SRC).matchAll(/\n\.(dl-[a-z0-9-]+)\s*\{([^}]*)\}/g)) {
    const colour = /(?:^|;)\s*color\s*:\s*([^;]+)/.exec(m[2]);
    if (colour) out[m[1]] = colour[1].trim();
  }
  return out;
}

const CLASS_COLOUR = classColourMap();

/** The ink family a `.dl-scope` subtree must never inherit from. */
const DAY_INK = ["--dl-text", "--dl-muted", "--dl-faint"] as const;

const NON_TEXT = 3; // WCAG 1.4.11 — UI components and graphical objects
const AA = 4.5;

/* ------------------------------------------------------------------ */

describe("design-language — Klein needs a border to exist on a near-black ground", () => {
  // Fail-closed. If Klein ever DID clear 3:1 on these grounds the borders
  // would be decoration and every assertion below would be busywork; this
  // states the premise so the guard cannot quietly become vacuous.
  it("states the premise: the Klein fill is sub-3:1 on both near-black grounds", () => {
    const klein = hexTok(DAY, "--dl-accent", "Day");
    expect(contrast(klein, hexTok(DAY, "--dl-loud", "Day"))).toBeLessThan(NON_TEXT);
    expect(contrast(hexTok(NIGHT, "--dl-accent", "Night"), hexTok(NIGHT, "--dl-bg", "Night"))).toBeLessThan(
      NON_TEXT,
    );
    // ...and that it is a GROUND problem, not a pigment problem: the same
    // fill reads fine on the Day page, which is why this is easy to miss.
    expect(contrast(klein, hexTok(DAY, "--dl-bg", "Day"))).toBeGreaterThanOrEqual(NON_TEXT);
  });

  it("Night: --dl-accent-border is a real paint, not transparent", () => {
    expect(NIGHT["--dl-accent-border"]).toBeDefined();
    expect(NIGHT["--dl-accent-border"]).not.toBe("transparent");
    expect(parseRgba(NIGHT["--dl-accent-border"])).not.toBeNull();
  });

  it("Night: that border clears the 3:1 non-text floor against the night ground", () => {
    const border = parseRgba(NIGHT["--dl-accent-border"]);
    if (!border) throw new Error("Night --dl-accent-border is not an rgb/rgba paint");
    // The border box paints over the button's own background (background-clip
    // defaults to border-box), and it is read against the ground OUTSIDE it.
    const painted = over(border.rgb, border.a, hexTok(NIGHT, "--dl-accent", "Night"));
    expect(contrast(painted, hexTok(NIGHT, "--dl-bg", "Night"))).toBeGreaterThanOrEqual(NON_TEXT);
  });

  it("Day: the token cannot rescue the display panel, so the panel's button must paint its own", () => {
    // Day sets --dl-accent-border: transparent (correctly — the Day page
    // ground gives Klein 9.80:1). That is exactly why the ONE Day button on
    // a near-black surface has to override it inline.
    expect(DAY["--dl-accent-border"]).toBe("transparent");

    const { container } = render(<DesignLanguageClient initialTheme="light" />);
    const scopes = Array.from(container.querySelectorAll<HTMLElement>(".dl-scope"));
    expect(scopes.length).toBeGreaterThan(0);

    const buttons = scopes.flatMap((s) => Array.from(s.querySelectorAll<HTMLElement>(".dl-btn-primary")));
    // Vacuous-pass guard: no primary button inside a scope panel would make
    // the loop below assert nothing at all.
    expect(buttons.length).toBeGreaterThan(0);

    for (const b of buttons) {
      const declared = b.style.borderColor;
      const border = parseRgba(declared) ?? (parseHex(declared) ? { rgb: parseHex(declared)!, a: 1 } : null);
      if (!border) {
        throw new Error(
          `a primary button inside .dl-scope declares no readable border ("${declared}") — ` +
            "its Klein fill is 1.71:1 on the display panel and the Day token is transparent",
        );
      }
      const painted = over(border.rgb, border.a, hexTok(DAY, "--dl-accent", "Day"));
      expect(contrast(painted, hexTok(DAY, "--dl-loud", "Day"))).toBeGreaterThanOrEqual(NON_TEXT);
    }
  });
});

describe("design-language — a .dl-scope subtree never paints from the Day ink family", () => {
  // Fail-closed on the parse: an empty map would let the sweep below pass
  // while every class in it painted whatever it liked.
  it("read the stylesheet's class colours at all", () => {
    expect(Object.keys(CLASS_COLOUR).length).toBeGreaterThan(3);
    expect(CLASS_COLOUR["dl-muted-t"]).toContain("--dl-muted");
    expect(CLASS_COLOUR["dl-faint-t"]).toContain("--dl-faint");
  });

  it("states the premise: every Day ink token is sub-AA on the display fill", () => {
    const loud = hexTok(DAY, "--dl-loud", "Day");
    for (const t of DAY_INK) {
      expect(contrast(hexTok(DAY, t, "Day"), loud)).toBeLessThan(AA);
    }
  });

  for (const theme of ["light", "dark"] as const) {
    it(`${theme}: no element inside a display panel reads --dl-text/-muted/-faint`, () => {
      const { container } = render(<DesignLanguageClient initialTheme={theme} />);
      const scopes = Array.from(container.querySelectorAll<HTMLElement>(".dl-scope"));
      expect(scopes.length).toBeGreaterThan(0);

      const inside = scopes.flatMap((s) => Array.from(s.querySelectorAll<HTMLElement>("*")));
      // Vacuous-pass guard: an empty panel proves nothing.
      expect(inside.length).toBeGreaterThan(5);

      const offenders: string[] = [];
      for (const el of inside) {
        const paints = [
          el.style.color,
          ...Array.from(el.classList).map((c) => CLASS_COLOUR[c] ?? ""),
        ].join(" ");
        for (const t of DAY_INK) {
          if (paints.includes(t)) {
            offenders.push(`<${el.tagName.toLowerCase()} class="${el.className}"> reads ${t}`);
          }
        }
      }
      expect(offenders).toEqual([]);
    });
  }
});
