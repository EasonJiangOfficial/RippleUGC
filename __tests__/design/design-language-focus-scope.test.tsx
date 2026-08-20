// @vitest-environment jsdom
/**
 * Ripple V2 design-language page — the display panel's focus ring is lifted
 * ON THE PANEL, and nowhere else.
 *
 * `.dl-scope` re-points `--dl-focus` to the lifted Klein (#7C96FF) because
 * Day's Klein (#002FA7) is 1.71:1 on the near-black panel (--dl-loud
 * #0C1428) — an invisible ring on the one control that panel exists for.
 * `design-language-ground-contrast.test.tsx` proves the ring clears 3:1 on
 * every ground. What it cannot see is the two ways of "fixing" it that also
 * clear 3:1 and are both wrong:
 *
 *  1. LIFTING IT GLOBALLY. Move #7C96FF into the Day token block and the
 *     panel is fixed, the sweep stays green, and every ring on the white
 *     page drops from Klein's 8.59:1 to 3.63:1 — the page's single accent
 *     pigment quietly replaced by a pastel, on the page whose entire job is
 *     to show that pigment. The sweep only enforces a floor, so it applauds.
 *
 *  2. PUTTING THE RE-POINT IN A THEME BLOCK. --dl-loud is the SAME #0C1428
 *     in Day and Night, so the panel needs the lift in both. A re-point
 *     written under `.dl-root.dark .dl-scope` fixes the theme that was
 *     already fine (Night's page --dl-focus is ALREADY #7C96FF) and leaves
 *     Day — the broken one — untouched.
 *
 * Read off the REAL stylesheet and the REAL rendered tree.
 */
import React from "react";
import { describe, it, expect } from "vitest";
import { render } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { DesignLanguageClient } from "@/app/review/harness/design-language/DesignLanguageClient";

const CLIENT = readFileSync(
  join(__dirname, "..", "..", "app", "review", "harness", "design-language", "DesignLanguageClient.tsx"),
  "utf8",
);
const CSS = CLIENT.replace(/\/\*[\s\S]*?\*\//g, "");

const NON_TEXT = 3; // WCAG 1.4.11

type RGB = readonly [number, number, number];

function hex(v: string): RGB {
  const m = /^#([a-f\d]{2})([a-f\d]{2})([a-f\d]{2})$/i.exec(v.trim());
  if (!m) throw new Error(`not an opaque hex: ${v}`);
  return [parseInt(m[1], 16), parseInt(m[2], 16), parseInt(m[3], 16)];
}

function contrast(a: RGB, b: RGB): number {
  const lum = (c: RGB) => {
    const f = (x: number) => {
      const s = x / 255;
      return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
    };
    return 0.2126 * f(c[0]) + 0.7152 * f(c[1]) + 0.0722 * f(c[2]);
  };
  const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
}

/** The declaration block of a rule, matched on its exact selector. */
function block(selector: string): string {
  const re = new RegExp(`(^|})\\s*${selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*\\{([^}]*)\\}`, "m");
  const m = re.exec(CSS);
  if (!m) throw new Error(`DesignLanguageClient: the \`${selector}\` rule is gone`);
  return m[2];
}

const decl = (body: string, prop: string) =>
  new RegExp(`(?:^|;)\\s*${prop}\\s*:\\s*([^;]+)`).exec(body)?.[1]?.trim() ?? null;

describe("design-language — the display panel lifts its own focus ring", () => {
  it("declares --dl-focus on .dl-scope itself, not on a theme variant of it", () => {
    const lifted = decl(block(".dl-scope"), "--dl-focus");
    expect(lifted).not.toBeNull();
    // Both themes paint the panel #0C1428, so a `.dl-root.dark .dl-scope`
    // re-point would fix only the theme that was never broken.
    expect(CSS).not.toMatch(/\.dl-root\.dark\s+\.dl-scope\s*\{[^}]*--dl-focus/);
  });

  it("clears the 3:1 non-text floor on the panel it is written for", () => {
    const lifted = hex(decl(block(".dl-scope"), "--dl-focus")!);
    const panel = hex(decl(block(".dl-root"), "--dl-loud")!);
    expect(hex(decl(block(".dl-root.dark"), "--dl-loud")!)).toEqual(panel);
    expect(contrast(lifted, panel)).toBeGreaterThanOrEqual(NON_TEXT);
  });

  it("leaves the page ring as Klein — the lift is a panel fix, not a repaint", () => {
    // Day's page ring is the accent pigment itself. Lifting --dl-focus in
    // the token block would silence that with every contrast floor still met.
    const day = block(".dl-root");
    expect(decl(day, "--dl-focus")).toBe(decl(day, "--dl-accent"));
    expect(decl(day, "--dl-focus")).toBe("#002FA7");
  });

  it("puts the lift where the panel's controls actually inherit it from", () => {
    // A re-point on a wrapper the buttons do not descend from is inert.
    for (const theme of ["light", "dark"] as const) {
      const { container, unmount } = render(<DesignLanguageClient initialTheme={theme} />);
      const controls = Array.from(
        container.querySelectorAll<HTMLElement>(".dl-scope :is(a, button, input, select)"),
      );
      expect(controls.length).toBeGreaterThan(0);
      for (const el of controls) expect(el.closest(".dl-scope")).not.toBeNull();
      unmount();
    }
  });

  it("stays distinguishable from the Klein control it marks, not just from the panel", () => {
    // The panel CTA is `.dl-btn-primary` — filled with --dl-accent, the same
    // Klein the page ring is. Before the lift, the ring around it was that
    // pigment ON that pigment: 1.00:1. It clears the panel test the moment
    // the panel is dark enough, so "visible against the ground" is not the
    // whole promise — an indicator the same colour as the thing it marks
    // reads as part of the button, not as focus.
    const lifted = hex(decl(block(".dl-scope"), "--dl-focus")!);
    const fill = hex(decl(block(".dl-root"), "--dl-accent")!);
    expect(hex(decl(block(".dl-root.dark"), "--dl-accent")!)).toEqual(fill);
    expect(contrast(lifted, fill)).toBeGreaterThanOrEqual(NON_TEXT);

    // And the CTA really is that button, in both themes — a sweep that found
    // no Klein-filled control on the panel would pass on nothing.
    for (const theme of ["light", "dark"] as const) {
      const { container, unmount } = render(<DesignLanguageClient initialTheme={theme} />);
      expect(container.querySelectorAll(".dl-scope .dl-btn-primary").length).toBeGreaterThan(0);
      unmount();
    }
  });
});
