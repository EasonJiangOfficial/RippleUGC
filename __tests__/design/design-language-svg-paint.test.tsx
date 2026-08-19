// @vitest-environment jsdom
/**
 * Ripple V2 design-language page — the paint that lives on SVG ATTRIBUTES.
 *
 * The signal motif is the page's own thesis ("the ripple, cross-sectioned"),
 * and it is the one thing on the page painted somewhere no existing floor
 * looks. Two floors already exist and both miss it:
 *
 *  - __tests__/design/design-language-inline-tokens.test.tsx sweeps
 *    `[style]` attributes for `var(--dl-*)`. `SignalWave` writes its colour
 *    on `stroke=` / `fill=` PRESENTATION ATTRIBUTES, not in a style object,
 *    so none of its three shapes are in that sweep.
 *  - DesignLanguageClient.component.test.tsx's "hard-coded colour pairs clear
 *    AA" needs an element that sets BOTH `style.color` and
 *    `style.background`. A `<polyline stroke="#7C96FF">` sets neither.
 *
 * Both failure modes are silent and both are shipped by an ordinary edit:
 *
 *  - A renamed or dropped token in `stroke="var(--dl-hairline)"` is invalid
 *    at computed-value time. `stroke` is an INHERITED property whose initial
 *    value is `black`, so the axis line does not disappear with a console
 *    error — it repaints black. On `.dl-scope` (#0C1428) that is a black
 *    line on near-black: the motif loses its baseline and nobody can tell
 *    from a screenshot whether it was ever there.
 *  - The empty-state panel hard-codes `trace="#7C96FF"` rather than reading a
 *    token, because `.dl-scope` is dark in BOTH themes. Nudge that hex (or
 *    the `--dl-loud` it sits on) and the trace dims below the 3:1 WCAG
 *    non-text floor while still type-checking and still rendering.
 *
 * Everything below walks the REAL component's rendered DOM, in both themes.
 */
import React from "react";
import { describe, it, expect } from "vitest";
import { render } from "@testing-library/react";

import { DesignLanguageClient } from "@/app/review/harness/design-language/DesignLanguageClient";

/* -- the page's own sheet, split into its two theme blocks ---------- */

function sheetOf(container: HTMLElement): string {
  const own = Array.from(container.querySelectorAll("style"))
    .map((s) => s.textContent ?? "")
    .filter((t) => t.includes(".dl-root {"));
  expect(own).toHaveLength(1);
  return own[0].replace(/\/\*[\s\S]*?\*\//g, "");
}

/**
 * Tokens as the given theme resolves them: the base block, with the dark
 * block layered over it. `.dl-root.dark` only OVERRIDES, so a token declared
 * solely in the dark half is undefined on the light page — which is why the
 * base block alone is the floor for "is it declared".
 */
function tokens(css: string, theme: "light" | "dark") {
  const cut = css.indexOf(".dl-root.dark {");
  expect(cut).toBeGreaterThan(-1);
  const base = css.slice(css.indexOf(".dl-root {"), cut);
  const dark = css.slice(cut, css.indexOf("}", cut));

  const read = (block: string) => {
    const out: Record<string, string> = {};
    for (const m of block.matchAll(/(--dl-[A-Za-z0-9_-]+)\s*:\s*([^;]+);/g)) out[m[1]] = m[2].trim();
    return out;
  };
  const baseDecls = read(base);
  return {
    declared: new Set(Object.keys(baseDecls)),
    value: { ...baseDecls, ...(theme === "dark" ? read(dark) : {}) } as Record<string, string>,
  };
}

/* -- every paint written on an SVG attribute ----------------------- */

type Paint = { where: string; attr: "stroke" | "fill"; value: string; el: Element };

function paints(theme: "light" | "dark") {
  const { container } = render(<DesignLanguageClient initialTheme={theme} />);
  const out: Paint[] = [];
  for (const el of Array.from(container.querySelectorAll("svg, svg *"))) {
    for (const attr of ["stroke", "fill"] as const) {
      const value = el.getAttribute(attr);
      // `fill="none"` is "draw nothing", not a colour.
      if (!value || value === "none" || value === "currentColor") continue;
      out.push({ where: `${el.tagName}[${attr}]`, attr, value, el });
    }
  }
  return { paints: out, css: sheetOf(container) };
}

/* -- contrast ------------------------------------------------------- */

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
const isHex = (v: string) => /^#[0-9a-f]{6}$/i.test(v.trim());

/**
 * The ground the shape is actually drawn on. The panels that carry a motif
 * set their ground from a class, not an inline style, so the class is what
 * has to be read. First painted ancestor wins, exactly as the cascade does.
 */
function groundToken(el: Element): string | null {
  for (let p: Element | null = el; p; p = p.parentElement) {
    const cls = (p.getAttribute("class") ?? "").split(/\s+/);
    // The tick is drawn inside the box, and the box only has a fill when the
    // control is checked (`.dl-check input:checked + .dl-checkbox`). Unchecked,
    // the tick is `opacity: 0` — invisible by design, not a contrast failure.
    if (cls.includes("dl-checkbox")) {
      const input = p.parentElement?.querySelector("input[type=checkbox]") as HTMLInputElement | null;
      return input?.checked ? "--dl-accent" : null;
    }
    if (cls.includes("dl-scope")) return "--dl-loud";
    if (cls.includes("dl-card")) return "--dl-raised";
    if (cls.includes("dl-root")) return "--dl-bg";
  }
  return null;
}

describe.each(["light", "dark"] as const)("design-language (%s) — SVG paint", (theme) => {
  it("finds SVG paints at all — an empty sweep would pass every check below vacuously", () => {
    const { paints: p } = paints(theme);
    expect(p.filter((x) => x.value.startsWith("var(")).length).toBeGreaterThanOrEqual(6);
    expect(p.filter((x) => isHex(x.value)).length).toBeGreaterThanOrEqual(2);
  });

  it("resolves every var(--dl-*) written on a stroke or fill attribute", () => {
    const { paints: p, css } = paints(theme);
    const { declared } = tokens(css, theme);

    const unresolved: string[] = [];
    for (const { where, value } of p) {
      for (const m of value.matchAll(/var\((--dl-[A-Za-z0-9_-]+)/g)) {
        if (declared.has(m[1])) continue;
        // A reference carrying its own fallback still paints.
        if (new RegExp(`var\\(${m[1]},`).test(value)) continue;
        unresolved.push(`${m[1]} on ${where}`);
      }
    }
    expect(unresolved.sort()).toEqual([]);
  });

  it("clears the 3:1 WCAG non-text floor for every hard-coded stroke", () => {
    // A trace nobody can see against its own panel is the motif failing at
    // the one job the page gives it.
    const { paints: p, css } = paints(theme);
    const { value } = tokens(css, theme);

    const failures: string[] = [];
    for (const paint of p.filter((x) => isHex(x.value))) {
      const token = groundToken(paint.el);
      // An unchecked checkbox's tick is not painted at all.
      if (token === null && paint.el.closest(".dl-checkbox")) continue;
      // Fail-closed: an unattributable ground is a hole in this test, not a pass.
      expect(token, `no resolvable ground for ${paint.where}`).not.toBeNull();
      const bg = value[token!];
      expect(isHex(bg), `${token} is not a plain hex: ${bg}`).toBe(true);

      const ratio = contrast(paint.value.trim(), bg);
      if (ratio < 3) {
        failures.push(`${paint.where} ${paint.value} on ${token} ${bg} = ${ratio.toFixed(2)}:1`);
      }
    }
    expect(failures.sort()).toEqual([]);
  });
});
