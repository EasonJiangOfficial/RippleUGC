// @vitest-environment jsdom
/**
 * Ripple V2 design-language page — opacity is a paint, and nothing measures it.
 *
 * Section 01 prints a measured WCAG ratio ON each swatch chip, and the page's
 * own copy stakes the whole palette on it: "Every ratio printed below is
 * measured (WCAG 2.x)". The chip draws that figure in a span carrying
 * `opacity: 0.75`, and the hex above it at `opacity: 0.9`.
 *
 * Every contrast floor already on this page reads the DECLARED colours and
 * stops there:
 *
 *  - DesignLanguageClient.component.test.tsx sweeps elements that set both
 *    ink and ground literally — it reads `el.style.color` and
 *    `el.style.background`, and never looks at `el.style.opacity`;
 *  - design-language-palette-panels.test.tsx re-derives the ratio for every
 *    text leaf in the panels, from the same two properties;
 *  - design-language-tokens.test.ts checks the printed FIGURE against the
 *    swatch's own hex pair, which is the pair before the alpha is applied.
 *
 * So a label can print "5.09:1" while rendering at 3.94:1, and every test
 * above passes. That is not hypothetical — it is what this page shipped.
 *
 * This composites the alpha the element really renders at (its own inline
 * opacity times every inline opacity above it) over the ground really under
 * it, and re-measures. Text takes the AA floor; the decorative trace on the
 * display panel takes the 3:1 non-text floor.
 */
import React from "react";
import { describe, it, expect } from "vitest";
import { render } from "@testing-library/react";

import { DesignLanguageClient } from "@/app/review/harness/design-language/DesignLanguageClient";

const AA = 4.5;
const NON_TEXT = 3;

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

/** jsdom serialises an inline `background: #002FA7` back as `rgb(0, 47, 167)`. */
const hex = (v: string | undefined): string | null => {
  const raw = (v ?? "").trim();
  if (/^#[0-9a-f]{6}$/i.test(raw)) return raw.toUpperCase();
  const m = /^rgb\((\d+),\s*(\d+),\s*(\d+)\)$/.exec(raw);
  if (!m) return null;
  return (
    "#" + [m[1], m[2], m[3]].map((n) => Number(n).toString(16).padStart(2, "0")).join("")
  ).toUpperCase();
};

/** Source-over compositing: what the eye receives when `fg` is drawn at `a`. */
const over = (fg: string, bg: string, a: number): string => {
  const ch = (h: string, i: number) => parseInt(h.slice(1 + i * 2, 3 + i * 2), 16);
  return (
    "#" +
    [0, 1, 2]
      .map((i) => Math.round(a * ch(fg, i) + (1 - a) * ch(bg, i)))
      .map((n) => n.toString(16).padStart(2, "0"))
      .join("")
  ).toUpperCase();
};

type Painted = { where: string; fg: string; bg: string; alpha: number };

/** The page's own sheet — RippleLoader injects a separate `rl-` one. */
function sheet(container: HTMLElement): string {
  const own = Array.from(container.querySelectorAll("style"))
    .map((s) => s.textContent ?? "")
    .filter((t) => t.includes(".dl-root {"));
  expect(own).toHaveLength(1);
  return own[0];
}

/**
 * Every element that carries an inline opacity and a resolvable literal ink,
 * with the ground really under it and the alpha really on it.
 *
 * `[disabled]` is skipped on purpose: WCAG exempts disabled controls, and the
 * sheet dims them with `opacity: 0.45` by design.
 */
function painted(theme: "light" | "dark"): Painted[] {
  const { container } = render(<DesignLanguageClient initialTheme={theme} />);
  // The display panel takes its ground from the sheet, not from an attribute.
  const loud = hex(/--dl-loud:\s*([^;]+);/.exec(sheet(container))?.[1]);
  const out: Painted[] = [];

  for (const el of Array.from(container.querySelectorAll<HTMLElement>("[style]"))) {
    if (el.closest("[disabled]")) continue;
    // The alpha the element renders at: its own, times every one above it.
    let alpha = 1;
    for (let n: HTMLElement | null = el; n; n = n.parentElement) {
      const o = n.style.opacity;
      if (o !== "") alpha *= Number(o);
    }
    if (alpha === 1) continue;

    // Ink: the nearest inline colour, or — for the SVG trace — the stroke it
    // hands its own geometry.
    let fg: string | null = null;
    for (let n: Element | null = el; n && !fg; n = n.parentElement) {
      fg = hex((n as HTMLElement).style?.color);
    }
    // The trace draws a hairline baseline first, so take the first stroke
    // that is a literal colour rather than the first stroke on the element.
    fg ??=
      Array.from(el.querySelectorAll("[stroke]"))
        .map((n) => hex(n.getAttribute("stroke") ?? undefined))
        .find(Boolean) ?? null;

    // Ground: the nearest inline background above it, else the display fill
    // if it sits on a `.dl-scope` panel.
    let bg: string | null = null;
    for (let n: HTMLElement | null = el; n && !bg; n = n.parentElement) {
      bg = hex(n.style.background || n.style.backgroundColor) ?? (n.classList.contains("dl-scope") ? loud : null);
    }
    if (!fg || !bg) continue;

    out.push({
      where: `${el.tagName.toLowerCase()}.${el.getAttribute("class") || "-"}:${(el.textContent ?? "").trim().slice(0, 20)}`,
      fg,
      bg,
      alpha,
    });
  }
  return out;
}

describe.each(["light", "dark"] as const)(
  "design-language (%s) — a paint is measured at the opacity it renders at",
  (theme) => {
    it("finds faded paints at all — a page with none would pass every check below vacuously", () => {
      const found = painted(theme);
      // 19 chips print a faded hex, 15 of them a faded ratio, plus the trace.
      expect(found.length).toBeGreaterThanOrEqual(35);
      expect(new Set(found.map((p) => p.alpha)).size).toBeGreaterThan(1);
    });

    it("clears AA for every faded LABEL, including the ratio each swatch swears by", () => {
      const failures = painted(theme)
        .filter((p) => p.where.startsWith("span"))
        .map((p) => ({ ...p, ratio: contrast(over(p.fg, p.bg, p.alpha), p.bg) }))
        .filter((p) => p.ratio < AA)
        .map(
          (p) => `${p.where} — ${p.fg} at ${p.alpha} on ${p.bg} = ${p.ratio.toFixed(2)}:1`,
        );
      expect(failures).toEqual([]);
    });

    it("clears the 3:1 non-text floor for the faded trace on the display panel", () => {
      const traces = painted(theme).filter((p) => p.where.startsWith("svg"));
      // The empty-state readout band is drawn at 0.7 over the display fill.
      expect(traces).toHaveLength(1);
      const failures = traces
        .map((p) => ({ ...p, ratio: contrast(over(p.fg, p.bg, p.alpha), p.bg) }))
        .filter((p) => p.ratio < NON_TEXT)
        .map((p) => `${p.where} — ${p.fg} at ${p.alpha} = ${p.ratio.toFixed(2)}:1`);
      expect(failures).toEqual([]);
    });
  },
);
