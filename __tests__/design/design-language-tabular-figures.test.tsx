// @vitest-environment jsdom
/**
 * Ripple V2 design-language page — "tabular-nums, always".
 *
 * Section 02 renders a `mono-data` specimen row and prints its spec in the
 * right-hand column as three words: "tabular-nums, always". Section 06 then
 * spends the whole planner argument on it — "hairlines, mono numerals" over
 * "147 rows, hours of staring". Proportional figures are the single thing
 * that breaks a timetable: the decimal points stop lining up column to
 * column, and a scan for the outlier becomes a read.
 *
 * Nothing on the page holds either half of that promise today:
 *
 *  - design-language-typography.test.ts floors font-size / line-height /
 *    letter-spacing for the seven `TYPE_SCALE` rows. `mono-data` and `micro`
 *    are appended to the specimen as hand-written JSX AFTER that map, so
 *    neither is in the array it sweeps, and `font-variant-numeric` is not a
 *    property it looks at.
 *  - design-language-planner-table.test.tsx reads the columns, the alignment
 *    and the React keys — never the face a cell is typeset in.
 *  - design-language-font-binding.test.tsx checks that the mono FAMILY
 *    resolves to a weight page.tsx loads. `tabular-nums` is a separate
 *    declaration on the same rule, and dropping it changes no family.
 *
 * So `.dl-num` losing `font-variant-numeric`, or a planner cell losing its
 * `dl-num` class, is invisible: jsdom cannot render a glyph, the page still
 * prints "tabular-nums, always" beside a specimen that no longer is, and a
 * screenshot review at 13px will not catch a half-pixel of digit drift.
 *
 * Both halves are read off the REAL component — the promise out of the
 * rendered specimen, the rule out of the sheet it injects.
 */
import React from "react";
import { describe, it, expect } from "vitest";
import { render } from "@testing-library/react";

import { DesignLanguageClient } from "@/app/review/harness/design-language/DesignLanguageClient";

/**
 * A fresh render per read. RTL's auto-cleanup empties the container after
 * every test, so a module-scope `container` goes blank after the first one.
 */
const page = () => render(<DesignLanguageClient initialTheme="light" />).container;

/** The page's own sheet — RippleLoader injects a separate `rl-` one. */
const CSS = (() => {
  const own = Array.from(page().querySelectorAll("style"))
    .map((s) => s.textContent ?? "")
    .filter((t) => t.includes(".dl-root {"));
  expect(own).toHaveLength(1);
  return own[0].replace(/\/\*[\s\S]*?\*\//g, "");
})();

/** Every declaration block, keyed by its selector list. */
const RULES = Array.from(CSS.matchAll(/([^{}]+)\{([^{}]*)\}/g)).map(([, sel, body]) => ({
  selector: sel.replace(/\s+/g, " ").trim(),
  body,
}));

/** The rule that defines the counted-data voice. */
const NUM_RULES = RULES.filter((r) =>
  r.selector.split(",").some((s) => s.trim() === ".dl-num"),
);

/**
 * The page's own printed spec for that voice: the right-hand column of the
 * type-scale row whose sample is typeset in `.dl-num`.
 */
const PRINTED_SPEC = (() => {
  const row = Array.from(page().querySelectorAll("section")).flatMap((s) =>
    Array.from(s.children).flatMap((c) => Array.from(c.children)),
  ).find(
    (r) =>
      r.querySelector(".dl-num") &&
      /tabular/i.test(r.textContent ?? ""),
  );
  return (row?.textContent ?? "").toLowerCase();
})();

const bodyRows = () =>
  Array.from(
    page().querySelectorAll<HTMLTableRowElement>("table.dl-table tbody tr"),
  );

/**
 * Every figure the page states as DATA rather than as a label: the card's
 * headline number and the durations in the timings list. Found by shape, so
 * a new readout is swept in without editing this test.
 */
const readouts = () =>
  Array.from(page().querySelectorAll<HTMLElement>(".dl-card span"))
    .filter((el) => el.children.length === 0)
    .filter((el) => /^\d[\d.,]*\s*(m|k|ms|s)?$/i.test((el.textContent ?? "").trim()));

describe("design-language — 'tabular-nums, always' is a promise, not a caption", () => {
  it("prints the promise and renders the voice at all — a missing pair would pass every check below vacuously", () => {
    expect(PRINTED_SPEC).toContain("tabular-nums");
    expect(PRINTED_SPEC).toContain("always");
    expect(NUM_RULES.length).toBeGreaterThanOrEqual(1);
    expect(bodyRows()).toHaveLength(10);
  });

  it("gives .dl-num the figure setting the specimen swears by", () => {
    const declared = NUM_RULES.map((r) =>
      /font-variant-numeric\s*:\s*([^;]+)/.exec(r.body)?.[1].trim(),
    ).filter(Boolean);
    expect(declared).toContain("tabular-nums");
  });

  it("gives .dl-num the mono family too — tabular figures in the prose face are still the prose face", () => {
    const families = NUM_RULES.map((r) => /font-family\s*:\s*([^;]+)/.exec(r.body)?.[1] ?? "");
    expect(families.some((f) => /--dl-font-mono/.test(f))).toBe(true);
  });

  it("typesets every counted planner cell in that voice — the title is the only prose column", () => {
    // Derived, not hand-listed: a cell is either the row's own name, a
    // counted figure, or the status pill (which is the micro label voice).
    const wrong: string[] = [];
    for (const [i, row] of bodyRows().entries()) {
      const cells = Array.from(row.querySelectorAll("td"));
      for (const [j, td] of cells.entries()) {
        if (j === 0) continue; // the post title — prose, deliberately
        if (td.querySelector(".dl-status")) continue; // the status pill
        if (td.classList.contains("dl-num")) continue;
        wrong.push(`row ${i + 1} cell ${j + 1} ("${td.textContent}") is not .dl-num`);
      }
    }
    expect(wrong).toEqual([]);
  });

  it("typesets the readouts outside the table in the same voice, which is what 'always' means", () => {
    const found = readouts();
    expect(found.length).toBeGreaterThanOrEqual(4);
    const prose = found
      .filter((el) => !el.classList.contains("dl-num"))
      .map((el) => `"${el.textContent}" (class="${el.className}")`);
    expect(prose).toEqual([]);
  });
});
