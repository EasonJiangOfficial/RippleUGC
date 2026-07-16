"use client";

/**
 * GitHub-style posting-consistency heatmap.
 *
 * 7 rows (Sun-Sat) × ~52 week-columns showing how many posts went live
 * on each day over the past year. Intensity scales 0 / 1 / 2-3 / 4-5 /
 * 6+. Each cell is a hover-tooltipped fixed 11×11px square — no day-of-
 * month labels (matches GitHub). Month labels render above the first
 * column of each month.
 *
 * Mobile: cells are fixed px (not 1fr / aspect-square), so the grid keeps
 * its natural ~52-column width and the overflow-x-auto wrapper scrolls
 * horizontally on a narrow viewport instead of squishing cells into dots.
 * The day-label gutter is a fixed width so 3-letter labels never clip.
 *
 * Pure client component — fetches /api/dashboard/posting-consistency
 * (365-day window) once on mount, polls every 5 min so freshly-
 * published posts tint their cell without a manual refresh.
 */
import { useEffect, useMemo, useState } from "react";
import { Flame, CalendarDays, Trophy } from "lucide-react";
import { Card } from "@/components/shadcn/card";
import { RippleLoader } from "@/components/shadcn/ripple-loader";

interface DayBucket {
  date: string;
  count: number;
}

interface ConsistencyResponse {
  windowDays: number;
  days: DayBucket[];
  totalPosts: number;
  currentStreak: number;
  longestStreak: number;
}

const POLL_MS = 5 * 60 * 1000;
const DAY_LABELS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

/**
 * Fixed cell + gap sizing (px). The grid uses these as a *minimum* legible
 * cell size rather than stretching `1fr` columns to fill the card — on a
 * narrow viewport `1fr` columns collapsed the 52-week grid into illegible
 * dots. With fixed-px cells the grid keeps its natural width and the
 * `overflow-x-auto` wrapper lets the user scroll horizontally through the
 * year on mobile while every cell stays a legible square.
 */
const CELL_PX = 11;
const GAP_PX = 3;
/** Day-label gutter — wide enough for 3-letter labels (Mon/Wed/Fri). */
const LABEL_COL_PX = 30;

function intensityClass(count: number): string {
  if (count === 0) {
    return "bg-black/[0.04] dark:bg-white/[0.05] border border-black/[0.04] dark:border-white/[0.04]";
  }
  if (count === 1) return "bg-emerald-500/25";
  if (count <= 3) return "bg-emerald-500/45";
  if (count <= 5) return "bg-emerald-500/70";
  return "bg-emerald-500";
}

function formatDateLabel(iso: string): string {
  const [y, m, d] = iso.split("-").map((n) => parseInt(n, 10));
  const dt = new Date(y, m - 1, d);
  return dt.toLocaleDateString(undefined, {
    weekday: "short",
    month: "short",
    day: "numeric",
    year: "numeric",
  });
}

/**
 * Group days into a 7×N grid where each column is a week (Sun → Sat).
 * The first column may have leading nulls if `days[0]` isn't a Sunday;
 * the last may have trailing nulls. Nulls render as empty placeholders.
 */
function groupIntoWeeks(days: DayBucket[]): (DayBucket | null)[][] {
  if (days.length === 0) return [];
  const weeks: (DayBucket | null)[][] = [];
  let week: (DayBucket | null)[] = [];

  const firstDate = new Date(days[0].date + "T00:00:00");
  const leadingNulls = firstDate.getDay(); // 0 = Sunday
  for (let i = 0; i < leadingNulls; i++) week.push(null);

  for (const d of days) {
    week.push(d);
    if (week.length === 7) {
      weeks.push(week);
      week = [];
    }
  }
  if (week.length > 0) {
    while (week.length < 7) week.push(null);
    weeks.push(week);
  }
  return weeks;
}

export function ConsistencyHeatmap() {
  const [data, setData] = useState<ConsistencyResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    const load = async (): Promise<void> => {
      try {
        const res = await fetch("/api/dashboard/posting-consistency");
        if (!res.ok) throw new Error("Failed to load consistency data");
        const json = (await res.json()) as ConsistencyResponse;
        if (!cancelled) {
          setData(json);
          setError(null);
        }
      } catch (err) {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : "Failed to load");
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    };
    void load();
    const iv = window.setInterval(load, POLL_MS);
    return () => {
      cancelled = true;
      window.clearInterval(iv);
    };
  }, []);

  const weeks = useMemo(
    () => (data ? groupIntoWeeks(data.days) : []),
    [data],
  );

  // Month labels above the grid — one label at the first week-column
  // whose first non-null day lands in a new month.
  const monthLabels = useMemo(() => {
    if (weeks.length === 0) return [] as { index: number; label: string }[];
    const out: { index: number; label: string }[] = [];
    let lastMonth = -1;
    weeks.forEach((week, i) => {
      const firstReal = week.find((d) => d !== null);
      if (!firstReal) return;
      const dt = new Date(firstReal.date + "T00:00:00");
      const m = dt.getMonth();
      if (m !== lastMonth) {
        out.push({
          index: i,
          label: dt.toLocaleDateString(undefined, { month: "short" }),
        });
        lastMonth = m;
      }
    });
    return out;
  }, [weeks]);

  return (
    <Card className="p-5">
      <div className="flex items-center justify-between mb-4 gap-3 flex-wrap">
        <div className="flex items-center gap-2 min-w-0">
          <CalendarDays className="h-4 w-4 text-blue-500 shrink-0" />
          <h2 className="text-sm font-semibold text-themed truncate">
            Posting consistency
          </h2>
          <span className="text-xs text-themed-dim ml-1">last 365 days</span>
        </div>
        {data && (
          <div className="flex items-center gap-4 text-xs text-themed-muted">
            <span className="inline-flex items-center gap-1.5">
              <Flame className="h-3.5 w-3.5 text-blue-500" />
              <span className="tabular-nums font-medium text-themed">
                {data.currentStreak}
              </span>{" "}
              <span className="text-themed-dim">day streak</span>
            </span>
            <span className="inline-flex items-center gap-1.5">
              <Trophy className="h-3.5 w-3.5 text-blue-700 dark:text-blue-300" />
              <span className="tabular-nums font-medium text-themed">
                {data.longestStreak}
              </span>{" "}
              <span className="text-themed-dim">best</span>
            </span>
            <span className="inline-flex items-center gap-1.5 text-themed-dim">
              <span className="tabular-nums font-medium text-themed">
                {data.totalPosts}
              </span>{" "}
              posts
            </span>
          </div>
        )}
      </div>

      {loading ? (
        <div className="flex items-center justify-center py-12">
          <RippleLoader variant="inline" />
        </div>
      ) : error ? (
        <div className="text-center py-8 text-xs text-themed-dim">{error}</div>
      ) : data ? (
        <div
          data-testid="heatmap-scroll"
          className="overflow-x-auto pb-1"
        >
          <div className="inline-block">
            {/* Month-label row, aligned to the day-label gutter on the left.
                Fixed-px columns (CELL_PX) keep every column the same width as
                the grid below so labels line up regardless of viewport. */}
            <div className="flex">
              <div
                className="shrink-0"
                style={{ width: LABEL_COL_PX }}
              />
              <div
                className="grid mb-1.5"
                style={{
                  gridTemplateColumns: `repeat(${weeks.length}, ${CELL_PX}px)`,
                  gap: GAP_PX,
                }}
              >
                {Array.from({ length: weeks.length }).map((_, i) => {
                  const label = monthLabels.find((m) => m.index === i)?.label;
                  return (
                    <div
                      key={`m-${i}`}
                      className="text-[10px] text-themed-dim font-medium whitespace-nowrap"
                    >
                      {label ?? ""}
                    </div>
                  );
                })}
              </div>
            </div>

            {/* Day-label column + week columns. Cells are fixed-px squares
                (CELL_PX) so the grid keeps its natural width — on a narrow
                viewport the parent's overflow-x-auto scrolls horizontally
                instead of squishing cells into dots. The label gutter is a
                fixed width (LABEL_COL_PX) so 3-letter labels never clip. */}
            <div className="flex" style={{ gap: GAP_PX }}>
              {/* Day-label column */}
              <div
                className="flex flex-col shrink-0 pr-1"
                style={{ width: LABEL_COL_PX, gap: GAP_PX }}
              >
                {DAY_LABELS.map((d, i) => (
                  <div
                    key={d}
                    className="text-[10px] text-themed-dim flex items-center whitespace-nowrap"
                    style={{
                      height: CELL_PX,
                      visibility: i % 2 === 1 ? "visible" : "hidden",
                    }}
                  >
                    {d}
                  </div>
                ))}
              </div>
              {/* Week columns — fixed-px square cells. */}
              <div
                className="grid"
                style={{
                  gridTemplateColumns: `repeat(${weeks.length}, ${CELL_PX}px)`,
                  gridTemplateRows: `repeat(7, ${CELL_PX}px)`,
                  gridAutoFlow: "column",
                  gap: GAP_PX,
                }}
              >
                {weeks.map((week, wi) =>
                  week.map((day, di) => {
                    const cellKey = `${wi}-${di}`;
                    if (!day) {
                      return (
                        <div
                          key={cellKey}
                          className="rounded-[3px]"
                        />
                      );
                    }
                    const title = `${formatDateLabel(day.date)}: ${day.count} post${day.count === 1 ? "" : "s"}`;
                    return (
                      <div
                        key={cellKey}
                        title={title}
                        className={`rounded-[3px] transition-transform hover:scale-125 cursor-default ${intensityClass(day.count)}`}
                      />
                    );
                  }),
                )}
              </div>
            </div>

            {/* Legend */}
            <div className="flex items-center justify-end gap-1.5 mt-3 text-[10px] text-themed-dim">
              <span>Less</span>
              <div className={`w-2.5 h-2.5 rounded-sm ${intensityClass(0)}`} />
              <div className={`w-2.5 h-2.5 rounded-sm ${intensityClass(1)}`} />
              <div className={`w-2.5 h-2.5 rounded-sm ${intensityClass(3)}`} />
              <div className={`w-2.5 h-2.5 rounded-sm ${intensityClass(5)}`} />
              <div className={`w-2.5 h-2.5 rounded-sm ${intensityClass(6)}`} />
              <span>More</span>
            </div>
          </div>
        </div>
      ) : null}
    </Card>
  );
}
