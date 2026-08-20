// @vitest-environment jsdom
/**
 * Ripple V2 design-language page — section 06's specimen data tells the truth.
 *
 * `design-language-planner-table.test.tsx` proves the table's STRUCTURE: one
 * cell per heading, the Views column right-aligned on both sides of the seam,
 * no two rows sharing a React key, the frame that scrolls. Nothing reads what
 * the cells actually say.
 *
 * That matters here more than it would on a product screen, because this page
 * is the sheet the product's real planner gets copied from. `ROWS` is a
 * hand-written literal of ten rows, and its three data columns are unrelated
 * strings — a status, a timestamp and a view count that nothing links:
 *
 *  - A row can print "12,480" beside SCHEDULED. Nothing in the product can
 *    know a view count for a post that has not gone out yet, so the specimen
 *    models a state the real planner cannot reach — and the reviewer signing
 *    off the language signs off that column as answerable.
 *  - The mirror defect is quieter: flip the two POSTED rows to em-dashes and
 *    every counted cell in the table is "—". `design-language-tabular-
 *    figures.test.tsx` still passes — it checks the mono CLASS, not the
 *    content — so the page's entire thesis about numerals is demonstrated by
 *    ten dashes.
 *  - The timestamps are a timetable. Hand-edit one row and the column runs
 *    backwards; the section's whole claim is that this reads like a Swiss
 *    timetable over 147 rows, and a timetable out of order is the thing it
 *    promises not to be.
 *  - "1,240,588 views" is printed one section up as the mono-data specimen.
 *    A four-figure count written "12480" in the table contradicts it in the
 *    one place a reviewer compares them.
 *
 * All asserted against the REAL component's rendered markup.
 */
import React from "react";
import { describe, it, expect } from "vitest";
import { render } from "@testing-library/react";

import { DesignLanguageClient } from "@/app/review/harness/design-language/DesignLanguageClient";

const { container } = render(<DesignLanguageClient initialTheme="light" />);

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** The em-dash the page uses for "no figure yet". */
const NONE = "—";

/** A status that has already gone out, so a view count is answerable. */
const PUBLISHED = new Set(["POSTED"]);

const table = container.querySelector<HTMLTableElement>("table.dl-table");

const headIndex = (label: string) =>
  Array.from(table?.querySelectorAll<HTMLElement>("thead th") ?? []).findIndex(
    (th) => (th.textContent ?? "").trim() === label,
  );

const COL = { when: headIndex("Scheduled"), views: headIndex("Views"), status: headIndex("Status") };

type Row = { i: number; title: string; when: string; views: string; status: string };

const ROWS: Row[] = Array.from(table?.querySelectorAll<HTMLTableRowElement>("tbody tr") ?? []).map(
  (tr, i) => {
    const cells = Array.from(tr.querySelectorAll<HTMLElement>("td"));
    const text = (n: number) => (cells[n]?.textContent ?? "").trim();
    return {
      i,
      title: text(0),
      when: text(COL.when),
      views: text(COL.views),
      status: text(COL.status),
    };
  },
);

/** "Aug 04 · 09:30" → sortable minutes. null when the column stops being a time. */
function minutes(when: string): number | null {
  const m = /^([A-Z][a-z]{2}) (\d{2}) · (\d{2}):(\d{2})$/.exec(when);
  if (!m) return null;
  const month = MONTHS.indexOf(m[1]);
  if (month < 0) return null;
  return ((month * 31 + Number(m[2])) * 24 + Number(m[3])) * 60 + Number(m[4]);
}

describe("design-language planner — the specimen rows are readable data, not filler", () => {
  it("found the three data columns and ten rows at all — a missing seam would pass every check below vacuously", () => {
    expect(table).not.toBeNull();
    expect(COL.when).toBeGreaterThan(-1);
    expect(COL.views).toBeGreaterThan(-1);
    expect(COL.status).toBeGreaterThan(-1);
    expect(ROWS.length).toBeGreaterThanOrEqual(8);
    for (const r of ROWS) {
      expect(r.when.length).toBeGreaterThan(0);
      expect(r.views.length).toBeGreaterThan(0);
      expect(r.status.length).toBeGreaterThan(0);
    }
  });

  it("counts views only where the post has already gone out — an unpublished figure is a state the product cannot reach", () => {
    const impossible = ROWS.filter((r) => !PUBLISHED.has(r.status) && r.views !== NONE).map(
      (r) => `row ${r.i + 1} (${r.status}) prints "${r.views}"`,
    );
    expect(impossible).toEqual([]);
  });

  it("does count them where it has — an all-dash column would demonstrate the mono thesis with nothing", () => {
    const counted = ROWS.filter((r) => PUBLISHED.has(r.status));
    expect(counted.length).toBeGreaterThanOrEqual(2);
    const missing = counted.filter((r) => r.views === NONE).map((r) => `row ${r.i + 1} (${r.status})`);
    expect(missing).toEqual([]);
  });

  it("groups every figure it prints, the way the mono-data specimen one section up prints its own", () => {
    const ungrouped = ROWS.filter((r) => r.views !== NONE)
      .filter((r) => !/^\d{1,3}(,\d{3})*$/.test(r.views))
      .map((r) => `row ${r.i + 1} prints "${r.views}"`);
    expect(ungrouped).toEqual([]);
  });

  it("runs the Scheduled column forwards — a timetable out of order is the one thing the section promises not to be", () => {
    const stamps = ROWS.map((r) => ({ row: r.i + 1, when: r.when, at: minutes(r.when) }));
    // Fail-closed: a reformatted column must not silently skip the ordering check.
    expect(stamps.filter((s) => s.at === null)).toEqual([]);

    const backwards = stamps
      .slice(1)
      .filter((s, k) => s.at! < stamps[k].at!)
      .map((s) => `row ${s.row} (${s.when}) lands before the row above it`);
    expect(backwards).toEqual([]);
  });
});
