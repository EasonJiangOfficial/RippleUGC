// @vitest-environment jsdom
/**
 * Ripple V2 design-language page — section 06, the SELECTED row.
 *
 * The section prints its own answer under the timetable:
 *
 *   "Row 3 is selected: Klein at 8% with a 2px Klein edge — the only color
 *    spent on 147 rows."
 *
 * That sentence is a caption a reviewer reads while looking at the table, so
 * it is a claim about the markup beside it, and nothing today holds it:
 *
 *  - `design-language-planner-table.test.tsx` reads the columns, the
 *    alignment and the React keys. It never asks which row is marked.
 *  - `design-language-ground-contrast.test.tsx` composites `--dl-sel` at 8%
 *    to check the SELECTED row's text stays legible. It takes the selection
 *    as given; it would measure the same ground whichever row wore it, or if
 *    six rows did.
 *
 * `selected: true` is one optional flag on one entry of a ten-entry `ROWS`
 * literal, and `.dl-row-sel` is applied from it with a ternary. Moving it,
 * copying it onto a second row, or dropping it entirely all render a table
 * that looks deliberate in a screenshot and type-checks — while the caption
 * under it now says something false, or says "the only color" over a table
 * that spends Klein on three rows. The reviewer's eye goes where the caption
 * points; a caption that points at the wrong row is worse than no caption.
 *
 * The row number is READ OUT OF the rendered caption, never hard-coded here,
 * so renumbering the sentence and moving the flag together stays legal — the
 * two only have to agree.
 */
import React from "react";
import { describe, it, expect } from "vitest";
import { render } from "@testing-library/react";

import { DesignLanguageClient } from "@/app/review/harness/design-language/DesignLanguageClient";

const SEL = "dl-row-sel";

function planner(theme: "light" | "dark") {
  const { container } = render(<DesignLanguageClient initialTheme={theme} />);
  const table = container.querySelector<HTMLTableElement>("table.dl-table");
  expect(table, "section 06 no longer renders a .dl-table").not.toBeNull();

  const section = table!.closest("section");
  expect(section, "the planner table is no longer inside a section").not.toBeNull();

  // The caption is the prose in the planner's own section that names a row.
  const caption = Array.from(section!.querySelectorAll("p")).find((p) =>
    /Row\s+\d+\s+is\s+selected/i.test(p.textContent ?? ""),
  );

  return {
    container,
    table: table!,
    section: section!,
    caption,
    rows: Array.from(table!.querySelectorAll<HTMLTableRowElement>("tbody tr")),
  };
}

/** The 1-indexed row the rendered caption points the reviewer at. */
function claimedRow(caption: HTMLElement | undefined): number {
  const m = /Row\s+(\d+)\s+is\s+selected/i.exec(caption?.textContent ?? "");
  expect(m, "the caption no longer names which row is selected").not.toBeNull();
  return Number(m![1]);
}

describe.each(["light", "dark"] as const)(
  "design-language (%s) — the planner points at the row it really marked",
  (theme) => {
    it("renders the table and its caption at all — a missing pair would pass every check below vacuously", () => {
      const { rows, caption } = planner(theme);
      expect(rows.length).toBeGreaterThanOrEqual(8);
      expect(caption).toBeTruthy();
      expect(claimedRow(caption)).toBeGreaterThan(0);
    });

    it("marks exactly one row — 'the only color spent on 147 rows' is a claim about the count", () => {
      const { rows } = planner(theme);
      const marked = rows
        .map((r, i) => ({ row: i + 1, title: r.querySelector("td")?.textContent }))
        .filter((_, i) => rows[i].classList.contains(SEL));
      expect(marked).toHaveLength(1);
    });

    it("marks the row the caption names, so the sentence and the table agree", () => {
      const { rows, caption } = planner(theme);
      const claimed = claimedRow(caption);
      expect(claimed).toBeLessThanOrEqual(rows.length);

      const actual = rows.findIndex((r) => r.classList.contains(SEL)) + 1;
      expect({ claimed, actual }).toEqual({ claimed, actual: claimed });
    });

    it("spends the selection paint nowhere else on the page — not on a card, not on a specimen", () => {
      const { container, table } = planner(theme);
      const stray = Array.from(container.querySelectorAll(`.${SEL}`))
        .filter((el) => !table.contains(el))
        .map((el) => el.tagName.toLowerCase() + "." + el.className);
      expect(stray).toEqual([]);
    });

    it("carries the selection as the class the sheet paints, not as an inline colour on a row", () => {
      // The caption promises the mark is Klein-at-8% plus a Klein edge, which
      // is one stylesheet rule. A row that paints itself inline would look
      // identical here and be invisible to every sheet-level guard on this
      // page — including the contrast floor that composites --dl-sel by hand.
      const { rows } = planner(theme);
      const inlined = rows
        .map((r, i) => ({ row: i + 1, style: r.getAttribute("style") }))
        .filter((r) => r.style);
      expect(inlined).toEqual([]);
    });
  },
);
