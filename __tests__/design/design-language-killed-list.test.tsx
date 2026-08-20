// @vitest-environment jsdom
/**
 * Ripple V2 design-language page — the page obeys the list it prints.
 *
 * Section 10 prints a column headed "Killed", and section 03 and section 06
 * repeat two of its entries as prose beside the specimens:
 *
 *   - "Offset plate shadows — depth is a frame now"
 *   - "Teal #4AE8C8, pills, glass, blur, ambience"
 *   - "Depth is structural … never a blur, never an offset."   (03)
 *   - "No texture, no gradients, no zebra"                     (06)
 *
 * Those are the strongest claims on the page, and they are the only ones
 * nothing checks. The sibling guards all measure what the page DOES paint —
 * ratios, tokens, radii, timings, geometry. None of them asks the opposite
 * question: does the page still contain the thing it says it removed? A
 * killed treatment that creeps back is invisible to every one of them,
 * because a re-added `box-shadow: 0 2px 8px` re-derives no ratio, breaks no
 * token binding and rounds no corner. It just quietly makes the page a liar,
 * and this page is documentation — a reviewer reads the Killed column and
 * then copies whatever the specimens actually do.
 *
 * The nearest existing guard, design-language-radius-and-space.test.ts,
 * enforces exactly one entry on that list ("pills") and is blind to the rest.
 *
 * Every law below is DERIVED from the copy the page renders — the Killed
 * column is read out of the DOM, not hard-coded — and asserted against the
 * real stylesheet and the real rendered tree. If the copy is rewritten, the
 * preconditions fail loudly rather than the laws passing vacuously.
 */
import React from "react";
import { describe, it, expect } from "vitest";
import { render } from "@testing-library/react";

import { DesignLanguageClient } from "@/app/review/harness/design-language/DesignLanguageClient";
import { SRC, stripComments } from "./dl-colour";

const mount = () => render(<DesignLanguageClient initialTheme="light" />).container;

/**
 * The scoped stylesheet, whole — @media block included. dl-colour's `rules()`
 * deliberately drops at-rules because none of them repaints a colour at rest;
 * a treatment hidden inside the reduced-motion block is still a treatment, so
 * this sweep keeps them.
 */
function sheet(): string {
  const css = stripComments(SRC);
  const start = css.indexOf("const CSS = `");
  if (start < 0) throw new Error("DesignLanguageClient: the CSS literal is gone");
  return css.slice(start + "const CSS = `".length, css.indexOf("\n`;", start));
}

const SHEET = sheet();

/**
 * Every declaration in the sheet, from the INNERMOST brace pairs — which is
 * both the top-level rules and the rules nested inside @media, and never a
 * selector. `transition: box-shadow 120ms` is a declaration of the property
 * `transition`, so naming a property in a transition list cannot be mistaken
 * for using it.
 */
function declarations(): Array<{ prop: string; value: string }> {
  const out: Array<{ prop: string; value: string }> = [];
  for (const rule of SHEET.matchAll(/\{([^{}]*)\}/g)) {
    for (const d of rule[1].split(";")) {
      const at = d.indexOf(":");
      if (at < 0) continue;
      out.push({ prop: d.slice(0, at).trim().toLowerCase(), value: d.slice(at + 1).trim() });
    }
  }
  return out;
}

const DECLS = declarations();

/** Inline styles carry the same power as the sheet, so they get the same sweep. */
function inlineDeclarations(container: HTMLElement): Array<{ prop: string; value: string; where: string }> {
  return Array.from(container.querySelectorAll<HTMLElement>("[style]")).flatMap((el) =>
    (el.getAttribute("style") ?? "")
      .split(";")
      .map((d) => {
        const at = d.indexOf(":");
        return at < 0
          ? null
          : {
              prop: d.slice(0, at).trim().toLowerCase(),
              value: d.slice(at + 1).trim(),
              where: el.className || el.tagName.toLowerCase(),
            };
      })
      .filter((d): d is { prop: string; value: string; where: string } => d !== null),
  );
}

/** Split a CSS list on top-level commas — `0 0 0 1px var(--x)` has none, `a, b` has one. */
function splitList(value: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let cur = "";
  for (const ch of value) {
    if (ch === "(") depth++;
    else if (ch === ")") depth--;
    if (ch === "," && depth === 0) {
      out.push(cur);
      cur = "";
    } else cur += ch;
  }
  if (cur.trim()) out.push(cur);
  return out.map((s) => s.trim()).filter(Boolean);
}

/**
 * A shadow is STRUCTURAL if it is an inset edge (the selected planner row's
 * 2px Klein rail, the hover card's top rail) or a zero-offset zero-blur ring
 * (the input focus ring). Anything with an offset or a blur radius is the
 * plate shadow the page says it killed.
 */
function isStructural(shadow: string): boolean {
  if (/^inset\b/i.test(shadow.trim())) return true;
  const lengths = shadow.match(/-?\d*\.?\d+(?:px|em|rem)?(?=\s|$)/g) ?? [];
  if (lengths.length < 3) return false; // no readable geometry — not provably flat
  return lengths.slice(0, 3).every((n) => parseFloat(n) === 0);
}

/** The pigments the Killed column names, read off the rendered page. */
function killedHexes(container: HTMLElement): string[] {
  const col = Array.from(container.querySelectorAll<HTMLElement>(".dl-killcol")).find(
    (c) => (c.querySelector(".dl-micro")?.textContent ?? "").trim() === "Killed",
  );
  expect(col, "section 10 no longer prints a column headed 'Killed'").toBeTruthy();
  return [...(col!.textContent ?? "").matchAll(/#[0-9A-Fa-f]{6}\b/g)].map((m) => m[0].toUpperCase());
}

describe("design-language — depth is a frame, never an offset plate", () => {
  const shadows = () =>
    DECLS.filter((d) => d.prop === "box-shadow").flatMap((d) => splitList(d.value));

  it("declares box-shadows at all — a sheet with none would pass the law below vacuously", () => {
    // The focus rings, the selected planner rail and the hover-card rail.
    expect(shadows().length).toBeGreaterThanOrEqual(4);
    // And the premise that a transition cannot be mistaken for a paint.
    expect(DECLS.some((d) => d.prop === "transition" && d.value.includes("box-shadow"))).toBe(true);
  });

  it("gives every shadow it declares zero offset and zero blur, or makes it inset", () => {
    expect(shadows().filter((s) => !isStructural(s))).toEqual([]);
  });

  it("writes no plate shadow inline either, where no sheet guard would see it", () => {
    const offenders = inlineDeclarations(mount())
      .filter((d) => d.prop === "box-shadow" || d.prop === "boxshadow")
      .flatMap((d) => splitList(d.value).map((s) => ({ ...d, s })))
      .filter(({ s }) => !isStructural(s))
      .map(({ where, s }) => `${where} — ${s}`);
    expect(offenders).toEqual([]);
  });

  it("casts no shadow on type — text-shadow and drop-shadow() are the same killed treatment", () => {
    expect(DECLS.filter((d) => d.prop === "text-shadow")).toEqual([]);
    expect(DECLS.filter((d) => /drop-shadow\s*\(/i.test(d.value))).toEqual([]);
  });
});

describe("design-language — nothing on the page is glass", () => {
  it("declares no backdrop-filter, the property that makes a surface glass", () => {
    expect(DECLS.filter((d) => d.prop.endsWith("backdrop-filter"))).toEqual([]);
  });

  it("blurs nothing, in any property that can blur", () => {
    // `filter: brightness(0.92)` on the danger button's hover is a filter and
    // is fine; the killed treatment is specifically the blur function.
    const blurred = DECLS.filter((d) => /\bblur\s*\(/i.test(d.value)).map((d) => `${d.prop}: ${d.value}`);
    expect(blurred).toEqual([]);
  });

  it("blurs nothing inline either", () => {
    const blurred = inlineDeclarations(mount())
      .filter((d) => /\bblur\s*\(/i.test(d.value))
      .map((d) => `${d.where} — ${d.prop}: ${d.value}`);
    expect(blurred).toEqual([]);
  });
});

describe("design-language — a killed pigment is named, never painted", () => {
  it("names at least one dead pigment in the Killed column — otherwise the law is vacuous", () => {
    expect(killedHexes(mount()).length).toBeGreaterThanOrEqual(1);
  });

  it("paints none of them — not in the sheet, not inline, not on an SVG", () => {
    const container = mount();
    const dead = killedHexes(container);

    const painted: string[] = [];
    for (const hex of dead) {
      const rx = new RegExp(hex.replace("#", "#"), "i");
      for (const d of DECLS) {
        if (rx.test(d.value)) painted.push(`stylesheet — ${d.prop}: ${d.value}`);
      }
      for (const d of inlineDeclarations(container)) {
        if (rx.test(d.value)) painted.push(`${d.where} — ${d.prop}: ${d.value}`);
      }
      for (const el of Array.from(container.querySelectorAll("[fill], [stroke]"))) {
        for (const attr of ["fill", "stroke"] as const) {
          const v = el.getAttribute(attr);
          if (v && rx.test(v)) painted.push(`<${el.tagName.toLowerCase()} ${attr}="${v}">`);
        }
      }
    }
    expect(painted).toEqual([]);
  });
});

describe("design-language — the planner test: no texture, no gradients, no zebra", () => {
  const tableRules = () =>
    [...SHEET.matchAll(/(^|\})([^{}]+)\{([^{}]*)\}/g)]
      .map((m) => ({ selector: m[2].trim(), body: m[3] }))
      .filter((r) => /\.dl-table\b/.test(r.selector));

  it("still styles the table at all — an unparsed sheet would pass every check below vacuously", () => {
    expect(tableRules().length).toBeGreaterThanOrEqual(4);
    expect(mount().querySelectorAll(".dl-table tbody tr").length).toBeGreaterThanOrEqual(5);
  });

  it("declares no nth-child rule anywhere — striping a row is the only way to build a zebra", () => {
    expect(/:nth-(child|of-type|last-child)\b/i.test(SHEET)).toBe(false);
  });

  it("fills the table from flat tokens — a gradient on a row is the wash the note rules out", () => {
    const washed = tableRules()
      .filter((r) => /gradient\s*\(/i.test(r.body))
      .map((r) => r.selector);
    expect(washed).toEqual([]);
  });

  it("keeps the graticule off the planner — texture is for instrument panels, not 147 rows", () => {
    const wrap = mount().querySelector<HTMLElement>(".dl-tablewrap");
    expect(wrap, "the planner lost its scrolling frame").toBeTruthy();
    expect(wrap!.closest(".dl-grid")).toBeNull();
    expect(wrap!.querySelector(".dl-grid")).toBeNull();
  });
});
