import type { ComponentPropsWithoutRef, ReactNode } from "react";

/**
 * Table — the V2.1 "Swiss timetable" table (visual spec § Components → Tables).
 *
 * Raised frame, one header rule at `border` weight, hairline row rules, NO
 * zebra, hover = a 4–5% tint, and the whole thing scrolls sideways inside its
 * own frame so the page never does. Columns are declared once; rows are data.
 *
 * ─────────────────────────────────────────────────────────────────────────
 * WHY `PostPlannerTable` DOES NOT USE THIS, and must not be migrated to it
 * ─────────────────────────────────────────────────────────────────────────
 * The redesign plan (unit 0.6) proposed generalising one primitive out of
 * three "tables". Two of them — this file's consumers — are real `<table>`s.
 * `components/posts/PostPlannerTable.tsx` is not a table at all; it is a list
 * of block-cards wearing the word. Concretely, and each of these on its own
 * is disqualifying:
 *
 *  1. It renders NO table element. Rows are `<div role="row">` inside a CSS
 *     grid; there is no `<th>`, no `<tbody>`, no `role="table"`.
 *  2. Its rows REFLOW rather than scroll. A row is
 *     `grid-cols-[44px_minmax(0,1fr)_auto]` on mobile and
 *     `sm:grid-cols-[44px_…_minmax(130px,165px)]` above it, with cells using
 *     `col-span-2`, `row-span-2` and `col-start-*` to wrap onto a second line
 *     on a phone. A `<td>` cannot leave its column.
 *  3. Its default view has no column headers at all. The 4-column header only
 *     exists in the opt-in phase-grouped view, once per BRAND sub-group, and
 *     is `hidden sm:grid` — a sibling of the rows, not a `<thead>` for them.
 *  4. Rows are dnd-kit sortables. Each row takes `useSortable`'s transform and
 *     spreads dnd-kit `attributes` (which set `role="button"`, overriding the
 *     row role) plus its drag `listeners` onto the row element itself.
 *  5. The drop targets are the SECTIONS, which are `<section>` elements with
 *     their own `useDroppable`, their own `SortableContext`, and a framer-
 *     motion `height: auto` collapse wrapper. Those cannot live between a
 *     `<table>` and its `<tr>`s — any element other than a row group there
 *     breaks table layout.
 *  6. Its rows are individually bordered cards with a 3px campaign-coloured
 *     left edge and a dashed placeholder variant, over polled data with
 *     optimistic insert/delete/reorder and synthetic `placeholder:*` ids.
 *
 * A shared table the biggest table cannot use is a liability, not a
 * primitive. The planner stays bespoke and is restyled in place in unit 3.2.
 */

export interface TableColumn<T> {
  /** Stable per-column key — also the React key for the cell. */
  readonly key: string;
  readonly header: ReactNode;
  /** Default left. Numerals and figures go right; icon cells go center. */
  readonly align?: "left" | "center" | "right";
  /** Extra classes on this column's `<td>`. */
  readonly className?: string;
  /** Extra classes on this column's `<th>`. */
  readonly headClassName?: string;
  readonly render: (row: T, index: number) => ReactNode;
}

/** `<tr>` attributes, plus the `data-*` hooks tests hang off rows. */
type RowAttrs = Omit<ComponentPropsWithoutRef<"tr">, "children"> & {
  readonly [key: `data-${string}`]: string | undefined;
};

export interface TableProps<T> {
  readonly columns: ReadonlyArray<TableColumn<T>>;
  readonly rows: ReadonlyArray<T>;
  readonly rowKey: (row: T, index: number) => string;
  /** Per-row `<tr>` attributes (test ids, aria, handlers). */
  readonly rowProps?: (row: T, index: number) => RowAttrs;
  /** Extra classes on `<table>` — e.g. a `min-w-[…]` for a wide table. */
  readonly className?: string;
}

const ALIGN = {
  left: "text-left",
  center: "text-center",
  right: "text-right",
} as const;

export function Table<T>({
  columns,
  rows,
  rowKey,
  rowProps,
  className,
}: TableProps<T>) {
  return (
    <div className="overflow-x-auto border border-[var(--hairline)] bg-[var(--surface)]">
      <table
        className={`w-full border-collapse text-themed ${className ?? ""}`}
      >
        <thead>
          <tr>
            {columns.map((col) => (
              <th
                key={col.key}
                scope="col"
                className={`border-b border-[var(--border-strong)] px-4 py-2.5 text-[11px] font-semibold uppercase tracking-[0.14em] text-themed-muted ${
                  ALIGN[col.align ?? "left"]
                } ${col.headClassName ?? ""}`}
              >
                {col.header}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, index) => {
            const { className: rowClassName, ...attrs } =
              rowProps?.(row, index) ?? {};
            return (
              <tr
                key={rowKey(row, index)}
                {...attrs}
                className={`border-b border-[var(--hairline)] transition-colors duration-state ease-state last:border-b-0 hover:bg-[var(--surface-hover)] ${
                  rowClassName ?? ""
                }`}
              >
                {columns.map((col) => (
                  <td
                    key={col.key}
                    className={`px-4 py-[11px] align-middle text-body-sm ${
                      ALIGN[col.align ?? "left"]
                    } ${col.className ?? ""}`}
                  >
                    {col.render(row, index)}
                  </td>
                ))}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
