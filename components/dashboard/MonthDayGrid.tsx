"use client";

/**
 * Compact Sunday-start month grid for analytics ChartCard bodies.
 *
 * Not MonthPostingCalendar: that one is a posting-intensity heatmap with its
 * own chrome. This grid is the body of "Posts by day" / "Views by day" and
 * sits under ChartCard's icon + title + subtitle header.
 *
 * `value: null` renders the existing no-reading glyph. Empty days (0) show
 * only the date. Today uses the primary ring, same as other Linear chrome.
 */
import { ChevronLeft, ChevronRight } from "lucide-react";
import { fmtCompact } from "@/app/community/dashboard/charts/chart-kit";
import { NO_VIEW_READING } from "@/lib/format-views";
import type { MonthGridCell } from "@/lib/analytics/month-day-grid";
import {
  formatMonthHeading,
  monthIntensityBucket,
} from "@/lib/brand/posting-calendar";

const WEEKDAY_HEADERS = ["S", "M", "T", "W", "T", "F", "S"] as const;

export type MonthDayMetric = "posts" | "views";

/** Percent of the metric token mixed into --surface-secondary for a bucket. */
export function cellMix(bucket: number): number {
  if (bucket <= 0) return 0;
  return bucket <= 1 ? 22 : bucket <= 3 ? 40 : bucket <= 4 ? 58 : 78;
}

export function cellFillToken(metric: MonthDayMetric): string {
  return metric === "posts" ? "--chart-videos" : "--chart-views";
}

function cellFill(metric: MonthDayMetric, bucket: number): string {
  const mix = cellMix(bucket);
  if (mix === 0) return "var(--surface-secondary)";
  return `color-mix(in srgb, var(${cellFillToken(metric)}) ${mix}%, var(--surface-secondary))`;
}

export type CellInkToken = "--glass-text" | "--glass-text-muted" | "--background";

/**
 * Text ink for a cell's day number and value, per theme. Every pair clears
 * WCAG AA 4.5:1 on its fill; the fills are color-mix() of theme tokens, so the
 * choice is a table and __tests__/components/month-day-grid-contrast.test.tsx
 * recomputes every fill from app/globals.css to hold it there.
 *
 * Measured 2026-11-04 (the old day ink, --glass-text-dim, was 1.07-3.11:1):
 * - empty: muted, 5.55:1 day / 5.52:1 night.
 * - filled: --glass-text, lowest 4.61:1 (day, posts, 78%). White there is
 *   only 4.32:1, so a light ink would fail on the darkest day cell.
 * - night, views, 78%: white is 4.26:1, so it takes the canvas ink
 *   --background (#08090a), 4.68:1.
 */
export function cellInk(
  metric: MonthDayMetric,
  bucket: number,
): { light: CellInkToken; dark: CellInkToken } {
  if (cellMix(bucket) === 0) {
    return { light: "--glass-text-muted", dark: "--glass-text-muted" };
  }
  if (metric === "views" && cellMix(bucket) >= 78) {
    return { light: "--glass-text", dark: "--background" };
  }
  return { light: "--glass-text", dark: "--glass-text" };
}

export function MonthPager({
  month,
  canPrev,
  canNext,
  onPrev,
  onNext,
}: {
  month: string;
  canPrev: boolean;
  canNext: boolean;
  onPrev: () => void;
  onNext: () => void;
}) {
  return (
    <div className="flex items-center gap-1" role="group" aria-label="Month">
      <button
        type="button"
        aria-label="Previous month"
        disabled={!canPrev}
        onClick={onPrev}
        className="inline-flex h-7 w-7 items-center justify-center rounded-md text-themed-muted transition-colors hover:bg-[var(--surface-hover)] hover:text-themed disabled:pointer-events-none disabled:opacity-30"
      >
        <ChevronLeft className="h-3.5 w-3.5" />
      </button>
      <span className="min-w-[4.75rem] text-center text-label tabular-nums text-themed">
        {formatMonthHeading(month)}
      </span>
      <button
        type="button"
        aria-label="Next month"
        disabled={!canNext}
        onClick={onNext}
        className="inline-flex h-7 w-7 items-center justify-center rounded-md text-themed-muted transition-colors hover:bg-[var(--surface-hover)] hover:text-themed disabled:pointer-events-none disabled:opacity-30"
      >
        <ChevronRight className="h-3.5 w-3.5" />
      </button>
    </div>
  );
}

export function MonthDayGrid({
  cells,
  metric,
}: {
  cells: readonly MonthGridCell[];
  metric: MonthDayMetric;
}) {
  const known = cells
    .filter((c) => c.inMonth && c.value != null && c.value > 0)
    .map((c) => c.value as number);
  const max = known.reduce((m, n) => Math.max(m, n), 0);

  return (
    <div>
      <div className="mb-1.5 grid grid-cols-7 gap-1">
        {WEEKDAY_HEADERS.map((d, i) => (
          <div
            key={`${d}-${i}`}
            className="text-center text-[10px] font-medium uppercase tracking-wide text-themed-muted"
          >
            {d}
          </div>
        ))}
      </div>
      <div role="grid" className="grid grid-cols-7 gap-1">
        {cells.map((cell, i) => {
          if (cell.isPad) {
            return <div key={`pad-${i}`} role="presentation" />;
          }
          const unknown = cell.value == null;
          const empty = cell.value === 0;
          const bucket =
            unknown || empty ? 0 : monthIntensityBucket(cell.value ?? 0, max);
          const label = unknown
            ? NO_VIEW_READING
            : empty
              ? ""
              : fmtCompact(cell.value ?? 0);
          const ink = cellInk(metric, bucket);
          return (
            <div
              key={cell.date}
              role="gridcell"
              aria-label={
                unknown
                  ? `${cell.date}, no reading`
                  : `${cell.date}, ${cell.value ?? 0} ${metric}`
              }
              data-bucket={bucket}
              className="flex min-h-[52px] flex-col items-center justify-center rounded-md border px-0.5 py-1 text-[var(--cell-ink)] dark:text-[var(--cell-ink-dark)]"
              style={{
                ["--cell-ink" as string]: `var(${ink.light})`,
                ["--cell-ink-dark" as string]: `var(${ink.dark})`,
                background: cellFill(metric, bucket),
                borderColor: cell.isToday
                  ? "var(--color-primary)"
                  : "var(--glass-border)",
                boxShadow: cell.isToday
                  ? "0 0 0 1px var(--color-primary)"
                  : undefined,
              }}
            >
              <span className="nums text-[10px] leading-none">
                {cell.dayOfMonth}
              </span>
              {label !== "" && (
                <span className="nums mt-1 text-[11px] font-semibold leading-none">
                  {label}
                </span>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
