"use client";

/**
 * MonthPostingCalendar — a TRUE month-grid posting calendar (one rounded
 * square per day, Sun→Sat columns), modeled on the Bloss reference:
 *
 *   ‹ prev / "Jun 2026" / next ›  month navigation (clamping is the CALLER's
 *   job via `canPrev`/`canNext` — this component just disables the buttons)
 *   S M T W T F S column headers
 *   one cell per day labeled "Jun 1" … colored by posting intensity
 *   "Less ○○○○○○ More" legend (6-step scale)
 *   footer stats: active days · total posts · peak day volume
 *
 * PURE + presentational: it takes the month's zero-seeded `days` and `stats`
 * and renders — no fetching (the brand section wrapper owns that). Hovering or
 * focusing a day shows a tooltip with the exact post count, reusing the
 * tooltip pattern from `PostingCadenceCalendar`.
 *
 * Theming: the 6-step intensity scale walks the app's data-viz tokens —
 * surface gray → progressively deeper shades of blue (--chart-members →
 * --chart-videos → --chart-earnings, a monochromatic blue ramp per the
 * palette consolidation) — all CSS variables, so it re-themes for light/dark
 * from one place. Date labels render with `timeZone: "UTC"` to match the UTC
 * day bucketing upstream (no off-by-one drift).
 */
import { useMemo, useRef, useState } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import type { CadenceDay } from "@/lib/brand/creator-cadence";
import {
  daysInUtcMonth,
  formatMonthDayFull,
  formatMonthHeading,
  monthIntensityBucket,
  MONTH_INTENSITY_STEPS,
  type MonthCalendarStats,
} from "@/lib/brand/posting-calendar";

export interface MonthPostingCalendarProps {
  /** "YYYY-MM" — the displayed month. */
  month: string;
  /** Zero-seeded day grid covering every day of `month` (oldest → newest). */
  days: CadenceDay[];
  /** Footer stats for the displayed month. */
  stats: MonthCalendarStats;
  /** Navigate one month back / forward. */
  onPrevMonth: () => void;
  onNextMonth: () => void;
  /** History clamps — false disables the matching nav button. */
  canPrev: boolean;
  canNext: boolean;
}

/** Sun→Sat column headers (the reference grid is Sunday-anchored). */
const WEEKDAY_HEADERS = ["S", "M", "T", "W", "T", "F", "S"];

/**
 * Background per intensity bucket (0..5): surface gray for empty days, then a
 * progressively deeper blue walk across the theme's chart tokens. `color-mix`
 * builds the in-between steps so both light and dark palettes blend natively.
 */
export const BUCKET_COLORS: readonly string[] = [
  "var(--surface-secondary)",
  "color-mix(in srgb, var(--chart-members) 35%, var(--surface-secondary))",
  "var(--chart-members)",
  "var(--chart-videos)",
  "color-mix(in srgb, var(--chart-videos) 45%, var(--chart-earnings))",
  "var(--chart-earnings)",
];

/** Background color for an intensity bucket (defensive index clamp). */
function bucketColor(bucket: number): string {
  return BUCKET_COLORS[Math.min(Math.max(bucket, 0), BUCKET_COLORS.length - 1)];
}

export type CellInkToken = "--glass-text" | "--glass-text-muted" | "--background";

/**
 * Day-number ink per theme. Every pair clears WCAG AA 4.5:1 on its fill; the
 * fills are theme tokens and color-mix() of them, so the choice is a table and
 * __tests__/components/month-posting-calendar-contrast.test.tsx recomputes
 * every fill from app/globals.css to hold it there.
 *
 * Measured 2026-11-04 (the old ink was muted on buckets 0-1 and 95% white on
 * 2-5: 3.29:1 light / 3.41:1 dark on bucket 1, 3.53:1 dark on bucket 2):
 * - 0, empty: muted, 5.55:1 light / 5.52:1 dark.
 * - 1, pale blue: --glass-text, 11.82:1 / 11.07:1.
 * - 2, --chart-members: canvas ink --background in both, 4.73:1 / 5.32:1.
 *   White is only 3.74:1 on the dark #317fff.
 * - 3-5, deep blue: --background light (6.35:1+), --glass-text dark (4.82:1+).
 */
export function cellInk(bucket: number): { light: CellInkToken; dark: CellInkToken } {
  if (bucket <= 0) return { light: "--glass-text-muted", dark: "--glass-text-muted" };
  if (bucket === 1) return { light: "--glass-text", dark: "--glass-text" };
  if (bucket === 2) return { light: "--background", dark: "--background" };
  return { light: "--background", dark: "--glass-text" };
}

interface TooltipState {
  x: number;
  y: number;
  label: string;
}

export function MonthPostingCalendar({
  month,
  days,
  stats,
  onPrevMonth,
  onNextMonth,
  canPrev,
  canNext,
}: MonthPostingCalendarProps) {
  const [tooltip, setTooltip] = useState<TooltipState | null>(null);
  const hostRef = useRef<HTMLDivElement | null>(null);

  // Leading pad so day 1 sits under its weekday column (Sun→0 … Sat→6).
  const leadPad = useMemo(() => {
    if (days.length === 0) return 0;
    const [y, m, d] = days[0].date.split("-").map(Number);
    return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  }, [days]);

  const maxCount = useMemo(
    () => days.reduce((max, d) => Math.max(max, d.count), 0),
    [days],
  );

  const daysInMonth = daysInUtcMonth(month);

  /** Position the tooltip above a hovered/focused cell (host-relative). */
  function showTooltip(cell: HTMLElement, label: string) {
    const rect = cell.getBoundingClientRect();
    const host = hostRef.current?.getBoundingClientRect();
    setTooltip({
      x: rect.left - (host?.left ?? 0) + rect.width / 2,
      y: rect.top - (host?.top ?? 0),
      label,
    });
  }

  return (
    <div ref={hostRef} className="relative">
      {/* ‹ Month › navigation header */}
      <div className="mb-3 flex items-center justify-between">
        <button
          type="button"
          aria-label="Previous month"
          onClick={onPrevMonth}
          disabled={!canPrev}
          className="inline-flex h-7 w-7 items-center justify-center rounded-md surface-secondary text-themed-muted transition-colors hover:text-themed disabled:cursor-not-allowed disabled:opacity-40"
        >
          <ChevronLeft className="h-4 w-4" />
        </button>
        <span className="text-sm font-semibold tabular-nums text-themed">
          {formatMonthHeading(month)}
        </span>
        <button
          type="button"
          aria-label="Next month"
          onClick={onNextMonth}
          disabled={!canNext}
          className="inline-flex h-7 w-7 items-center justify-center rounded-md surface-secondary text-themed-muted transition-colors hover:text-themed disabled:cursor-not-allowed disabled:opacity-40"
        >
          <ChevronRight className="h-4 w-4" />
        </button>
      </div>

      {/* Grid width is CAPPED (not stretched to the card's full width) so day
          cells stay compact regardless of how wide the card is — an
          `aspect-square` cell sized off the FULL card width could run
          80-100px per day, which is what made this card dwarf its neighbors
          (owner: "the calendar component also does not have to be that big").
          Centering a smaller fixed-width grid keeps the "one square per day"
          design while capping the worst case (a 6-row month) to a
          reasonable, predictable height — small enough that the in-cell
          label drops to just the day NUMBER ("5", not "Jul 5"; the month is
          already the card's own heading) so it still reads clearly at this
          size. */}
      <div className="mx-auto w-full max-w-[196px]">
        {/* S M T W T F S column headers */}
        <div className="grid grid-cols-7 gap-1" aria-hidden>
          {WEEKDAY_HEADERS.map((label, i) => (
            <div
              key={i}
              className="pb-1 text-center text-[9px] font-semibold uppercase text-themed-muted"
            >
              {label}
            </div>
          ))}
        </div>

        {/* Month grid — one rounded square per day, padded to the weekday. */}
        <div className="grid grid-cols-7 gap-1" role="grid" aria-label={`Posting calendar for ${formatMonthHeading(month)}`}>
          {Array.from({ length: leadPad }).map((_, i) => (
            <div key={`pad-${i}`} className="aspect-square" aria-hidden />
          ))}
          {days.map((day) => {
            const bucket = monthIntensityBucket(day.count, maxCount);
            const label = `${day.count} ${day.count === 1 ? "post" : "posts"} on ${formatMonthDayFull(day.date)}`;
            const ink = cellInk(bucket);
            return (
              <div
                key={day.date}
                role="gridcell"
                tabIndex={0}
                aria-label={label}
                data-count={day.count}
                data-date={day.date}
                data-bucket={bucket}
                title={label}
                className="flex aspect-square items-center justify-center rounded-md border text-[var(--cell-ink)] outline-none transition-transform hover:scale-105 focus-visible:ring-2 focus-visible:ring-[var(--color-primary)] dark:text-[var(--cell-ink-dark)]"
                style={{
                  ["--cell-ink" as string]: `var(${ink.light})`,
                  ["--cell-ink-dark" as string]: `var(${ink.dark})`,
                  background: bucketColor(bucket),
                  borderColor: "var(--glass-border)",
                }}
                onMouseEnter={(e) => showTooltip(e.currentTarget, label)}
                onMouseLeave={() => setTooltip(null)}
                onFocus={(e) => showTooltip(e.currentTarget, label)}
                onBlur={() => setTooltip(null)}
              >
                <span className="nums text-[9px] font-semibold leading-none">
                  {Number(day.date.slice(-2))}
                </span>
              </div>
            );
          })}
        </div>
      </div>

      {/* Less → More intensity legend */}
      <div className="mt-2 flex items-center justify-end gap-1 text-[9px] text-themed-muted">
        <span className="mr-0.5">Less</span>
        {Array.from({ length: MONTH_INTENSITY_STEPS }).map((_, b) => (
          <span
            key={b}
            aria-hidden
            className="h-2.5 w-2.5 rounded-sm border"
            style={{
              background: bucketColor(b),
              borderColor: "var(--glass-border)",
            }}
          />
        ))}
        <span className="ml-0.5">More</span>
      </div>

      {/* Hover/focus tooltip — same pattern as PostingCadenceCalendar. */}
      {tooltip && (
        <div
          role="tooltip"
          className="pointer-events-none absolute z-20 -translate-x-1/2 -translate-y-full rounded-lg px-2.5 py-1.5 text-xs font-medium shadow-lg"
          style={{
            left: tooltip.x,
            top: tooltip.y - 6,
            background: "var(--surface)",
            border: "1px solid var(--glass-border)",
            color: "var(--glass-text)",
            whiteSpace: "nowrap",
          }}
        >
          {tooltip.label}
        </div>
      )}

      {/* Footer stats for the displayed month */}
      <dl className="mt-3 space-y-1.5 border-t border-themed pt-2 text-[11px]">
        <div className="flex items-center justify-between gap-2">
          <dt className="text-themed-muted">Active days this month</dt>
          <dd className="font-semibold tabular-nums text-themed">
            {stats.activeDays} / {daysInMonth} days
          </dd>
        </div>
        <div className="flex items-center justify-between gap-2">
          <dt className="text-themed-muted">Total posts (month)</dt>
          <dd className="font-semibold tabular-nums text-themed">
            {stats.totalPosts} {stats.totalPosts === 1 ? "post" : "posts"}
          </dd>
        </div>
        <div className="flex items-center justify-between gap-2">
          <dt className="text-themed-muted">Peak day volume</dt>
          <dd className="font-semibold tabular-nums text-themed">
            {stats.peakDay} {stats.peakDay === 1 ? "post" : "posts"}
          </dd>
        </div>
      </dl>
    </div>
  );
}
