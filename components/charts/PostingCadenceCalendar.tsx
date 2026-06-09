"use client";

/**
 * PostingCadenceCalendar — a GitHub-contributions-style heatmap of posting
 * cadence. Each day cell is shaded by the number of posts that day; hovering a
 * cell shows "{N} posts on {date}". Reusable: it takes a plain `days` array
 * (zero-filled UTC day grid) plus optional week/month rollups, so it can drop
 * into the brand creator-detail page now AND the dashboard cadence later.
 *
 * Client-safe: imports ONLY React + the client-safe cadence TYPES (NEVER the
 * `@/lib/community` server barrel, which would drag Prisma/ioredis into the
 * browser bundle and break `next build`). The grid is hand-rolled with divs —
 * no chart lib needed — and themed entirely via the shared `--chart-*` CSS
 * variables so it re-themes for light/dark from one place.
 *
 * Timezone: day keys are "YYYY-MM-DD" (UTC) produced upstream; the visible date
 * labels are rendered with `timeZone: "UTC"` so the cell a brand hovers matches
 * the UTC day the post was bucketed into — no off-by-one drift.
 */
import { useMemo, useState } from "react";
import type {
  CadenceDay,
  WeekRollup,
  MonthRollup,
} from "@/lib/brand/creator-cadence";

export interface PostingCadenceCalendarProps {
  /** Continuous, zero-filled UTC day grid (oldest → newest). */
  days: CadenceDay[];
  /** Optional posts-per-week rollups (Mon-anchored). */
  weeks?: WeekRollup[];
  /** Optional posts-per-month rollups. */
  months?: MonthRollup[];
  /** Optional total-posts shown in the corner caption. */
  totalPosts?: number;
}

const WEEKDAY_LABELS = ["Mon", "", "Wed", "", "Fri", "", ""];

/** Render a "YYYY-MM-DD" (UTC) day key as a readable label without TZ drift. */
function formatDayLabel(key: string): string {
  const [y, m, d] = key.split("-").map(Number);
  if (!y || !m || !d) return key;
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString("en-US", {
    weekday: "short",
    month: "short",
    day: "numeric",
    year: "numeric",
    timeZone: "UTC",
  });
}

/** "YYYY-MM" (UTC) → "Mon 'YY" month label. */
function formatMonthLabel(key: string): string {
  const [y, m] = key.split("-").map(Number);
  if (!y || !m) return key;
  return new Date(Date.UTC(y, m - 1, 1)).toLocaleDateString("en-US", {
    month: "short",
    year: "2-digit",
    timeZone: "UTC",
  });
}

/**
 * Map a post count to one of 5 intensity buckets (0..4), GitHub-style. The
 * thresholds scale to the busiest day so a low-volume creator still gets a
 * readable gradient. Bucket 0 = no posts.
 */
function intensityBucket(count: number, max: number): number {
  if (count <= 0) return 0;
  if (max <= 1) return 4;
  const ratio = count / max;
  if (ratio <= 0.25) return 1;
  if (ratio <= 0.5) return 2;
  if (ratio <= 0.75) return 3;
  return 4;
}

/** Background color for an intensity bucket, driven by the chart palette. */
function bucketColor(bucket: number): string {
  if (bucket === 0) return "var(--surface-secondary)";
  // color-mix lightens the videos accent for low counts → solid at the top.
  const pct = [0, 30, 50, 75, 100][bucket];
  return `color-mix(in srgb, var(--chart-videos) ${pct}%, var(--surface-secondary))`;
}

interface Tooltip {
  x: number;
  y: number;
  label: string;
}

/**
 * Group the flat day grid into week COLUMNS (Mon→Sun), padding the first week
 * with empty cells so the rows line up with the weekday labels. Returns an
 * array of columns, each column an array of 7 cells (null = padding).
 */
function toWeekColumns(days: CadenceDay[]): (CadenceDay | null)[][] {
  if (days.length === 0) return [];
  const columns: (CadenceDay | null)[][] = [];
  let current: (CadenceDay | null)[] = [];

  // Pad the leading days so the first real cell sits on its weekday row.
  const [fy, fm, fd] = days[0].date.split("-").map(Number);
  const firstDow = new Date(Date.UTC(fy, fm - 1, fd)).getUTCDay(); // 0=Sun..6=Sat
  const leadPad = (firstDow + 6) % 7; // Mon→0 … Sun→6
  for (let i = 0; i < leadPad; i++) current.push(null);

  for (const day of days) {
    current.push(day);
    if (current.length === 7) {
      columns.push(current);
      current = [];
    }
  }
  if (current.length > 0) {
    while (current.length < 7) current.push(null);
    columns.push(current);
  }
  return columns;
}

export function PostingCadenceCalendar({
  days,
  weeks,
  months,
  totalPosts,
}: PostingCadenceCalendarProps) {
  const [tooltip, setTooltip] = useState<Tooltip | null>(null);

  const columns = useMemo(() => toWeekColumns(days), [days]);
  const maxCount = useMemo(
    () => days.reduce((m, d) => Math.max(m, d.count), 0),
    [days],
  );

  // Month header labels positioned over the first column of each month.
  const monthHeaders = useMemo(() => {
    const out: { col: number; label: string }[] = [];
    let lastMonth = "";
    columns.forEach((col, idx) => {
      const firstReal = col.find((c) => c !== null) as CadenceDay | undefined;
      if (!firstReal) return;
      const mk = firstReal.date.slice(0, 7);
      if (mk !== lastMonth) {
        out.push({ col: idx, label: formatMonthLabel(mk) });
        lastMonth = mk;
      }
    });
    return out;
  }, [columns]);

  if (days.length === 0) {
    return (
      <div className="flex h-full min-h-[140px] items-center justify-center text-sm text-themed-dim">
        No posting activity in this window.
      </div>
    );
  }

  return (
    <div className="relative">
      {/* Heatmap grid: weekday labels column + week columns */}
      <div className="overflow-x-auto pb-1">
        <div className="inline-flex flex-col gap-1">
          {/* Month header row */}
          <div className="flex gap-[3px] pl-[34px] text-[10px] text-themed-dim">
            {columns.map((_, idx) => {
              const header = monthHeaders.find((h) => h.col === idx);
              return (
                <div key={idx} className="w-[13px] shrink-0">
                  {header ? (
                    <span className="whitespace-nowrap">{header.label}</span>
                  ) : null}
                </div>
              );
            })}
          </div>

          <div className="flex gap-[3px]">
            {/* Weekday labels */}
            <div className="mr-1 flex w-[30px] flex-col gap-[3px] text-[9px] text-themed-dim">
              {WEEKDAY_LABELS.map((lbl, i) => (
                <div key={i} className="h-[13px] leading-[13px]">
                  {lbl}
                </div>
              ))}
            </div>

            {/* Week columns */}
            {columns.map((col, ci) => (
              <div key={ci} className="flex flex-col gap-[3px]">
                {col.map((cell, ri) => {
                  if (!cell) {
                    return (
                      <div
                        key={ri}
                        className="h-[13px] w-[13px] rounded-[3px]"
                        aria-hidden
                      />
                    );
                  }
                  const bucket = intensityBucket(cell.count, maxCount);
                  const label = `${cell.count} ${
                    cell.count === 1 ? "post" : "posts"
                  } on ${formatDayLabel(cell.date)}`;
                  return (
                    <div
                      key={ri}
                      role="gridcell"
                      tabIndex={0}
                      aria-label={label}
                      data-count={cell.count}
                      data-date={cell.date}
                      title={label}
                      className="h-[13px] w-[13px] rounded-[3px] outline-none ring-offset-1 transition-transform hover:scale-110 focus-visible:ring-2 focus-visible:ring-[var(--chart-videos)]"
                      style={{
                        background: bucketColor(bucket),
                        border: "1px solid var(--glass-border)",
                      }}
                      onMouseEnter={(e) => {
                        const rect = (
                          e.currentTarget as HTMLElement
                        ).getBoundingClientRect();
                        const host = (
                          e.currentTarget.closest(
                            ".relative",
                          ) as HTMLElement | null
                        )?.getBoundingClientRect();
                        setTooltip({
                          x: rect.left - (host?.left ?? 0) + rect.width / 2,
                          y: rect.top - (host?.top ?? 0),
                          label,
                        });
                      }}
                      onMouseLeave={() => setTooltip(null)}
                      onFocus={() => setTooltip({ x: 0, y: 0, label })}
                      onBlur={() => setTooltip(null)}
                    />
                  );
                })}
              </div>
            ))}
          </div>

          {/* Legend */}
          <div className="mt-1 flex items-center gap-2 pl-[34px] text-[10px] text-themed-dim">
            {typeof totalPosts === "number" && (
              <span className="mr-auto">{totalPosts} posts</span>
            )}
            <span>Less</span>
            {[0, 1, 2, 3, 4].map((b) => (
              <span
                key={b}
                className="h-[11px] w-[11px] rounded-[3px]"
                style={{
                  background: bucketColor(b),
                  border: "1px solid var(--glass-border)",
                }}
                aria-hidden
              />
            ))}
            <span>More</span>
          </div>
        </div>
      </div>

      {/* Hover/focus tooltip */}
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

      {/* Rollups: posts-per-week + posts-per-month summary */}
      {(weeks?.length || months?.length) && (
        <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-2">
          {weeks?.length ? (
            <CadenceRollup
              title="Posts per week"
              rows={weeks.slice(-6).map((w) => ({
                key: w.weekStart,
                label: `Wk of ${formatDayLabel(w.weekStart).replace(/,.*/, "")}`,
                count: w.count,
              }))}
            />
          ) : null}
          {months?.length ? (
            <CadenceRollup
              title="Posts per month"
              rows={months.slice(-6).map((m) => ({
                key: m.month,
                label: formatMonthLabel(m.month),
                count: m.count,
              }))}
            />
          ) : null}
        </div>
      )}
    </div>
  );
}

interface RollupRow {
  key: string;
  label: string;
  count: number;
}

function CadenceRollup({
  title,
  rows,
}: {
  title: string;
  rows: RollupRow[];
}) {
  const max = rows.reduce((m, r) => Math.max(m, r.count), 0) || 1;
  return (
    <div>
      <h4 className="mb-2 text-xs font-semibold uppercase tracking-wide text-themed-dim">
        {title}
      </h4>
      <ul className="space-y-1.5">
        {rows.map((r) => {
          const pct = Math.max(2, Math.round((r.count / max) * 100));
          return (
            <li key={r.key} className="flex items-center gap-2 text-xs">
              <span className="w-24 shrink-0 truncate text-themed-muted">
                {r.label}
              </span>
              <span className="h-1.5 flex-1 overflow-hidden rounded-full bg-[var(--surface-secondary)]">
                <span
                  className="block h-full rounded-full"
                  style={{
                    width: `${pct}%`,
                    background: "var(--chart-videos)",
                  }}
                />
              </span>
              <span className="w-6 shrink-0 text-right font-semibold tabular-nums text-themed">
                {r.count}
              </span>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
