// @vitest-environment jsdom
/**
 * Ripple V2 design-language page — section 06, "the planner test".
 *
 * That section is the page's own load-bearing claim: 147 rows of a Swiss
 * timetable, "hairlines, mono numerals, Klein spent only on selection". The
 * header row and the body rows are two separate hand-written literals — a
 * `<th>` list in the JSX and a `ROWS` array mapped to `<td>`s — with nothing
 * connecting them. The failure modes are all silent:
 *
 *  - Add or drop a column on one side only: every cell after the seam paints
 *    under the wrong heading. The table still renders, type-checks, and looks
 *    plausible in a screenshot taken by whoever made the change.
 *  - Views is the one right-aligned column, and the alignment is written
 *    twice (once on the `<th>`, once per `<td>`). Half an edit and the
 *    numbers hang off their own heading.
 *  - `key={r.title}` — two rows sharing a title is a duplicate React key.
 *    React keeps the last one for reconciliation, so a sorted or filtered
 *    version of this table drops a row.
 *  - The caption promises the table "scrolls sideways inside its own frame;
 *    the page never does". That is one `overflow-x` declaration plus a
 *    `min-width` on the table. Lose either and a 720px table blows the
 *    1200px shell out horizontally on a phone, which is the exact defect the
 *    sentence is there to say cannot happen.
 *
 * All asserted against the REAL component's rendered markup.
 */
import React from "react";
import { describe, it, expect } from "vitest";
import { render } from "@testing-library/react";

import { DesignLanguageClient } from "@/app/review/harness/design-language/DesignLanguageClient";

function table() {
  const { container } = render(<DesignLanguageClient initialTheme="light" />);
  const el = container.querySelector<HTMLTableElement>("table.dl-table");
  expect(el).not.toBeNull();
  return { el: el!, container };
}

const headings = (t: HTMLTableElement) =>
  Array.from(t.querySelectorAll<HTMLElement>("thead th"));
const bodyRows = (t: HTMLTableElement) =>
  Array.from(t.querySelectorAll<HTMLTableRowElement>("tbody tr"));

describe("design-language planner table — the head and the body describe the same columns", () => {
  it("renders a head and a body at all — an empty table would pass every check below vacuously", () => {
    const { el } = table();
    expect(headings(el).length).toBeGreaterThanOrEqual(5);
    expect(bodyRows(el).length).toBeGreaterThanOrEqual(8);
  });

  it("gives every body row exactly one cell per heading", () => {
    const { el } = table();
    const cols = headings(el).length;
    const wrong = bodyRows(el)
      .map((r, i) => ({ i, cells: r.querySelectorAll("td").length }))
      .filter((r) => r.cells !== cols);
    expect(wrong).toEqual([]);
  });

  it("labels every column — an unlabelled th is a column nobody can read", () => {
    const { el } = table();
    for (const th of headings(el)) {
      expect((th.textContent ?? "").trim().length).toBeGreaterThan(0);
    }
  });

  it("aligns the Views cells the same way as the Views heading", () => {
    const { el } = table();
    const head = headings(el);
    const col = head.findIndex((th) => (th.textContent ?? "").trim() === "Views");
    // Fail-closed: a renamed column would otherwise skip the whole assertion.
    expect(col).toBeGreaterThan(-1);
    expect(head[col].style.textAlign).toBe("right");

    for (const row of bodyRows(el)) {
      const cell = row.querySelectorAll<HTMLElement>("td")[col];
      expect(cell.style.textAlign).toBe("right");
    }
  });

  it("sets the counted columns in mono, which is the page's whole thesis about numbers", () => {
    // "Inter for everything spoken; Geist Mono for everything counted."
    // Scheduled and Views are counted; the post title is spoken.
    const { el } = table();
    const head = headings(el).map((th) => (th.textContent ?? "").trim());
    for (const label of ["Scheduled", "Views"]) {
      const col = head.indexOf(label);
      expect(col).toBeGreaterThan(-1);
      for (const row of bodyRows(el)) {
        const cell = row.querySelectorAll<HTMLElement>("td")[col];
        expect(cell.className.split(/\s+/)).toContain("dl-num");
      }
    }
  });
});

describe("design-language planner table — the rows are distinct", () => {
  it("titles no two rows the same, so no row shares a React key", () => {
    const { el } = table();
    const titles = bodyRows(el).map((r) => (r.querySelector("td")?.textContent ?? "").trim());
    expect(titles.filter(Boolean)).toHaveLength(titles.length);
    expect(new Set(titles).size).toBe(titles.length);
  });
});

describe("design-language planner table — it scrolls inside its own frame, not the page's", () => {
  /**
   * The stylesheet is injected raw, so jsdom never applies it. Read the rules
   * out of the emitted sheet instead — the declaration either shipped or it
   * did not.
   */
  function sheet(container: HTMLElement): string {
    const own = Array.from(container.querySelectorAll("style"))
      .map((s) => s.textContent ?? "")
      .filter((t) => t.includes(".dl-root {"));
    expect(own).toHaveLength(1);
    return own[0];
  }

  const rule = (css: string, selector: string) => {
    const i = css.indexOf(selector + " {");
    expect(i).toBeGreaterThan(-1);
    return css.slice(i, css.indexOf("}", i));
  };

  it("wraps the table in the scrolling frame the caption describes", () => {
    const { el } = table();
    const wrap = el.closest(".dl-tablewrap");
    expect(wrap).not.toBeNull();
  });

  it("scrolls that frame horizontally", () => {
    const { container } = table();
    expect(rule(sheet(container), ".dl-tablewrap")).toMatch(/overflow-x:\s*auto/);
  });

  it("keeps the table wide enough that six columns never crush together", () => {
    const { container } = table();
    const min = /min-width:\s*(\d+)px/.exec(rule(sheet(container), ".dl-table"));
    expect(min).not.toBeNull();
    expect(Number(min![1])).toBeGreaterThanOrEqual(600);
  });
});
