// @vitest-environment jsdom
/**
 * Ripple V2 design-language page — the shield plate has to match the panel
 * it is cut out of.
 *
 * `.dl-shield` is the solid plate that keeps sub-display text off the
 * graticule. There are TWO grounds on this page, so there are two plates:
 *
 *     .dl-shield              { background: var(--dl-bg);   }
 *     .dl-scope .dl-shield    { background: var(--dl-loud); }
 *
 * The second line is the whole reason the empty state reads. `.dl-scope` is
 * the near-black display panel (--dl-loud #0C1428) and its copy is painted
 * --dl-loud-muted; drop that override and the plate under that copy paints
 * the PAGE ground instead — a #F4F5F7 rectangle punched into a near-black
 * panel, with #A3AABF text on it at 1.98:1.
 *
 * Nothing in the suite sees that. The plating test in
 * __tests__/components/DesignLanguageClient.component.test.tsx asks only
 * whether a text leaf HAS a plate between it and the grid, never what colour
 * the plate is. The palette floor in
 * __tests__/design/design-language-tokens.test.ts pairs --dl-loud-muted with
 * --dl-loud, which is the panel — it has no idea a plate sits in between.
 * The one check that would catch it, e2e/visual/design-language-audit.mjs,
 * drives a real browser against a running dev server and never runs in the
 * suite. So the rule is joined here: every plate paints its own panel's
 * ground, and the text on it clears AA against the plate that is REALLY
 * under it — in both themes.
 */
import React from "react";
import { describe, it, expect, beforeAll } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { DesignLanguageClient } from "@/app/review/harness/design-language/DesignLanguageClient";

const SRC = readFileSync(
  join(__dirname, "..", "..", "app", "review", "harness", "design-language", "DesignLanguageClient.tsx"),
  "utf8",
);
const stripComments = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, "");

/** Declarations of one rule in the scoped stylesheet, by exact selector. */
function rule(selector: string): Record<string, string> {
  const src = stripComments(SRC);
  const i = src.indexOf(`\n${selector} {`);
  if (i < 0) throw new Error(`DesignLanguageClient: no CSS rule for "${selector}"`);
  const end = src.indexOf("}", i);
  if (end < 0) throw new Error(`DesignLanguageClient: unterminated rule "${selector}"`);
  const out: Record<string, string> = {};
  for (const m of src.slice(i, end).matchAll(/([a-z-]+)\s*:\s*([^;]+);/g)) out[m[1]] = m[2].trim();
  return out;
}

/** `var(--dl-x)` -> `--dl-x`. Anything else is not a token reference. */
function tokenRef(value: string, where: string): string {
  const m = /^var\((--dl-[a-z0-9-]+)\)$/.exec(value.trim());
  if (!m) throw new Error(`${where}: expected a single var(--dl-*), got "${value}"`);
  return m[1];
}

const DAY = rule(".dl-root");
const NIGHT = { ...DAY, ...rule(".dl-root.dark") };
const THEMES = [
  { name: "light", tokens: DAY },
  { name: "dark", tokens: NIGHT },
] as const;

function hexOf(tokens: Record<string, string>, token: string, theme: string): string {
  const v = tokens[token];
  if (!v || !/^#[0-9a-f]{6}$/i.test(v)) {
    throw new Error(`${theme}: ${token} is not a plain hex ("${v}") — this guard cannot measure it`);
  }
  return v.toUpperCase();
}

const lum = (hex: string) => {
  const c = [1, 3, 5]
    .map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
    .map((v) => (v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4)));
  return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
};
const contrast = (a: string, b: string) => {
  const [x, y] = [lum(a), lum(b)];
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
};

/**
 * Every shield the page actually renders, with the panel it sits on. Parsed
 * from the SERVER html so the `style` attribute survives verbatim — jsdom's
 * CSSStyleDeclaration drops a `var()` written into `color`.
 */
type Shield = { where: string; inScope: boolean; ink: string };
const shields: Record<string, Shield[]> = {};

beforeAll(() => {
  for (const { name } of THEMES) {
    const host = document.createElement("div");
    host.innerHTML = renderToStaticMarkup(<DesignLanguageClient initialTheme={name} />);
    shields[name] = Array.from(host.querySelectorAll<HTMLElement>(".dl-shield")).map((el) => {
      const style = el.getAttribute("style") ?? "";
      const m = /(?:^|;)\s*color\s*:\s*var\((--dl-[a-z0-9-]+)\)/.exec(style);
      const where = `<${el.tagName.toLowerCase()} class="${el.className}">${(el.textContent ?? "").trim().slice(0, 32)}`;
      if (!m) throw new Error(`${where}: a shield plates text but paints no var(--dl-*) ink`);
      return { where, inScope: Boolean(el.closest(".dl-scope")), ink: m[1] };
    });
  }
});

describe("design-language — a shield plates in its own panel's ground", () => {
  it("declares both plates — one missing rule is the whole defect", () => {
    expect(tokenRef(rule(".dl-shield").background, ".dl-shield")).toBe("--dl-bg");
    expect(tokenRef(rule(".dl-scope .dl-shield").background, ".dl-scope .dl-shield")).toBe(
      tokenRef(rule(".dl-scope").background, ".dl-scope"),
    );
  });

  it("renders shields on BOTH grounds — one-sided coverage would pass vacuously", () => {
    for (const { name } of THEMES) {
      expect(shields[name].filter((s) => s.inScope).length).toBeGreaterThanOrEqual(1);
      expect(shields[name].filter((s) => !s.inScope).length).toBeGreaterThanOrEqual(2);
    }
  });

  for (const { name, tokens } of THEMES) {
    it(`${name}: every shield's ink clears AA on the plate really under it`, () => {
      const failures: string[] = [];
      for (const s of shields[name]) {
        // The plate, resolved the way the cascade resolves it: the scoped
        // rule is more specific, so it wins inside .dl-scope.
        const plate = hexOf(
          tokens,
          tokenRef(rule(s.inScope ? ".dl-scope .dl-shield" : ".dl-shield").background, "plate"),
          name,
        );
        const panel = hexOf(tokens, s.inScope ? "--dl-loud" : "--dl-bg", name);
        // A plate that is not its panel's own colour is a visible rectangle,
        // whatever its contrast happens to be.
        if (plate !== panel) failures.push(`${s.where} — plate ${plate} on panel ${panel}`);
        const ratio = contrast(hexOf(tokens, s.ink, name), plate);
        if (ratio < 4.5) {
          failures.push(`${s.where} — ${s.ink} on plate ${plate} = ${ratio.toFixed(2)}:1`);
        }
      }
      expect(failures).toEqual([]);
    });
  }
});
