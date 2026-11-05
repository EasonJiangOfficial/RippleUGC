"use client";

/**
 * PlannerColumnHeaders — the planner grid's column header strip, defined ONCE.
 *
 * It used to be inline markup inside `BrandTable` only, which meant the header
 * row existed *solely* when the planner already had posts grouped by brand. An
 * EMPTY planner therefore had no table chrome at all to show, and that is why
 * the empty branch reached for a display-surface placeholder instead.
 *
 * Owner 2026-08: "for nothing scheduled yet i dont want a placeholder i just
 * want the people to see the post planner empty and ready to add more rows."
 * Showing the real headers over an empty body is what "empty and ready" looks
 * like — so the headers had to become something more than one branch's inline
 * markup. Extracted rather than copied: two column strips that can drift are
 * how a header ends up labelling the wrong cell.
 *
 * The grid template is duplicated verbatim from `SortableRow` on purpose — a
 * Tailwind arbitrary value cannot be interpolated from a variable without
 * falling out of the `content` scan, so the literal has to appear in the file
 * that uses it. `PLANNER_COLUMN_LABELS` below is the shared part: the labels
 * and their order are single-sourced even though the template string is not.
 *
 * `hidden sm:grid` matches the row markup: below the `sm` breakpoint a planner
 * row switches to a 3-column stacked layout, so a 4-column header would label
 * the wrong cells rather than none.
 */

import { Type as TypeIcon, CalendarDays, Layers } from "lucide-react";

/**
 * The planner's columns, in order. Exported so a guard can assert the empty
 * planner and the populated planner show the SAME columns rather than two
 * hand-maintained lists that agree today and drift tomorrow.
 */
export const PLANNER_COLUMN_LABELS = ["Name", "Phase", "Date"] as const;

export function PlannerColumnHeaders() {
  return (
    <div
      data-testid="planner-column-headers"
      role="row"
      className="hidden sm:grid grid-cols-[44px_minmax(0,3fr)_minmax(110px,1fr)_minmax(130px,165px)] gap-3 px-3 py-1 text-[11px] font-semibold uppercase tracking-[0.14em] text-themed-muted"
    >
      {/* Spacer over the 44px thumbnail tile — labelling it would name a
          column that has no header in the rows either. */}
      <div />
      <div role="columnheader" className="flex items-center gap-1">
        <TypeIcon className="w-3 h-3" aria-hidden />
        {PLANNER_COLUMN_LABELS[0]}
      </div>
      <div role="columnheader" className="flex items-center gap-1">
        <Layers className="w-3 h-3" aria-hidden />
        {PLANNER_COLUMN_LABELS[1]}
      </div>
      <div role="columnheader" className="flex items-center gap-1">
        <CalendarDays className="w-3 h-3" aria-hidden />
        {PLANNER_COLUMN_LABELS[2]}
      </div>
    </div>
  );
}
