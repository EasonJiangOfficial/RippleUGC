// @vitest-environment jsdom
/**
 * Ripple V2 design-language page — the planner status pill's paint.
 *
 * `Status` looks its colour up out of a map and writes it into TWO places at
 * once: the label's `color` and the dot's `background`.
 *
 *   const c = STATUS_COLOR[kind];
 *   <span style={{ color: c }}><i style={{ background: c }} />{kind}</span>
 *
 * The lookup has no floor under it. `STATUS_COLOR` is typed
 * `Record<string, string>`, so `keyof typeof STATUS_COLOR` widens to `string`
 * and the `kind` prop accepts ANY string — a status added to `ROWS`, or one
 * renamed on only one side of the pair, type-checks cleanly and hands back
 * `undefined`. React then drops the style entirely rather than throwing: the
 * label inherits the table's ink and the dot renders as a zero-contrast
 * square. The row still says FAILED; it just no longer says it in red, and
 * the one visual difference between "posted" and "failed" is gone.
 *
 * The existing floors all miss this. design-language-inline-tokens checks
 * that a `var(--dl-*)` written into a style RESOLVES — a dropped style has no
 * var in it to resolve, so it is not in that sweep at all. palette-panels and
 * loud-surface measure the palette panels and the display panels; the planner
 * table is neither. design-language-planner-table checks the table's columns
 * and alignment, never a cell's paint.
 *
 * So: every status renders a paint, the dot and the label share it, and it
 * clears the WCAG floor on the surface really under the table, in both
 * themes.
 */
import React from "react";
import { describe, it, expect } from "vitest";
import { render } from "@testing-library/react";

import { DesignLanguageClient } from "@/app/review/harness/design-language/DesignLanguageClient";

/* -- the page's own sheet, resolved per theme ---------------------- */

function tokens(container: HTMLElement, theme: "light" | "dark"): Record<string, string> {
  const own = Array.from(container.querySelectorAll("style"))
    .map((s) => s.textContent ?? "")
    .filter((t) => t.includes(".dl-root {"));
  expect(own).toHaveLength(1);
  const css = own[0].replace(/\/\*[\s\S]*?\*\//g, "");

  const cut = css.indexOf(".dl-root.dark {");
  expect(cut).toBeGreaterThan(-1);
  const read = (block: string) => {
    const out: Record<string, string> = {};
    for (const m of block.matchAll(/(--dl-[A-Za-z0-9_-]+)\s*:\s*([^;]+);/g)) out[m[1]] = m[2].trim();
    return out;
  };
  const base = read(css.slice(css.indexOf(".dl-root {"), cut));
  // `.dl-root.dark` only OVERRIDES, so the dark theme is base + dark.
  return theme === "dark" ? { ...base, ...read(css.slice(cut, css.indexOf("}", cut))) } : base;
}

/* -- contrast ------------------------------------------------------ */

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

/** A paint as written, resolved through the sheet if it is a token. */
function hexOf(paint: string, tok: Record<string, string>, where: string): string {
  const m = paint.trim().match(/^var\((--dl-[A-Za-z0-9_-]+)\)$/);
  const value = m ? tok[m[1]] : paint.trim();
  expect(value, `${where}: ${paint} resolves to a colour`).toBeTruthy();
  expect(value, `${where}: ${paint} resolves to a hex`).toMatch(/^#[0-9a-f]{6}$/i);
  return value;
}

/**
 * The ground the pill is actually drawn on. `.dl-tablewrap` carries
 * `background: var(--dl-raised)`; the row tints (hover, selection) are
 * translucent overlays on top of it, so the wrapper is the opaque ground.
 */
function groundToken(el: Element): string {
  for (let p: Element | null = el; p; p = p.parentElement) {
    const cls = (p.getAttribute("class") ?? "").split(/\s+/);
    if (cls.includes("dl-scope")) return "--dl-loud";
    if (cls.includes("dl-tablewrap") || cls.includes("dl-card")) return "--dl-raised";
    if (cls.includes("dl-root")) return "--dl-bg";
  }
  throw new Error("a status pill outside .dl-root");
}

type Pill = { kind: string; color: string; dot: string; ground: string };

function pills(theme: "light" | "dark") {
  const { container } = render(<DesignLanguageClient initialTheme={theme} />);
  const out: Pill[] = [];
  for (const el of Array.from(container.querySelectorAll(".dl-status"))) {
    const i = el.querySelector("i");
    out.push({
      kind: (el.textContent ?? "").trim(),
      color: (el as HTMLElement).style.color,
      dot: i ? (i as HTMLElement).style.background : "",
      ground: groundToken(el),
    });
  }
  return { pills: out, tok: tokens(container, theme) };
}

describe.each(["light", "dark"] as const)(
  "design-language (%s) — every planner status paints, and paints legibly",
  (theme) => {
    it("renders the status pills at all — a table with none would pass every check below vacuously", () => {
      const { pills: p } = pills(theme);
      expect(p.length).toBeGreaterThanOrEqual(5);
      // The five states the planner actually distinguishes. A pill sweep that
      // only ever saw POSTED would prove nothing about the other four.
      expect(new Set(p.map((x) => x.kind)).size).toBeGreaterThanOrEqual(5);
    });

    it("gives every status a paint — an unmapped kind renders a colourless dot", () => {
      const unpainted = pills(theme)
        .pills.filter((p) => !p.color)
        .map((p) => `${p.kind} — no color on the pill`);
      expect(unpainted).toEqual([]);
    });

    it("draws every dot at all, so the colour cue exists to be read", () => {
      const dotless = pills(theme)
        .pills.filter((p) => !p.dot)
        .map((p) => `${p.kind} — no background on the dot`);
      expect(dotless).toEqual([]);
    });

    it("paints the dot and its label the SAME colour — they are one cue, not two", () => {
      const split = pills(theme)
        .pills.filter((p) => p.dot !== p.color)
        .map((p) => `${p.kind} — dot ${p.dot} vs label ${p.color}`);
      expect(split).toEqual([]);
    });

    it("clears AA (4.5:1) for the label on the surface really under the table", () => {
      const { pills: p, tok } = pills(theme);
      const failures: string[] = [];
      for (const pill of p) {
        const bg = tok[pill.ground];
        expect(bg, `${pill.ground} is declared`).toMatch(/^#[0-9a-f]{6}$/i);
        const ratio = contrast(hexOf(pill.color, tok, pill.kind), bg);
        if (ratio < 4.5) {
          failures.push(`${pill.kind} — ${pill.color} on ${pill.ground} ${bg} = ${ratio.toFixed(2)}:1`);
        }
      }
      expect(failures).toEqual([]);
    });

    it("keeps the five statuses visually DISTINCT — a shared paint is no signal at all", () => {
      const { pills: p, tok } = pills(theme);
      const byKind = new Map<string, string>();
      for (const pill of p) byKind.set(pill.kind, hexOf(pill.color, tok, pill.kind));

      const clashes: string[] = [];
      const entries = Array.from(byKind.entries());
      for (let i = 0; i < entries.length; i++) {
        for (let j = i + 1; j < entries.length; j++) {
          if (entries[i][1] === entries[j][1]) {
            clashes.push(`${entries[i][0]} and ${entries[j][0]} both paint ${entries[i][1]}`);
          }
        }
      }
      expect(clashes).toEqual([]);
    });
  },
);
