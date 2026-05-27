"use client";

/**
 * GitHub-style posting-consistency heatmap.
 *
 * 53-week × 7-day grid showing how many posts went live on each day over
 * the past year. Color intensity scales with post count: 0 / 1 / 2-3 /
 * 4-5 / 6+. Tooltip on hover shows the exact date + count. Three small
 * stat tiles below the grid: total posts, current streak, longest
 * streak.
 *
 * Pure client component — fetches from /api/dashboard/posting-consistency
 * on mount and re-renders on a 5-min poll so freshly-published posts
 * tint their cell without a manual refresh.
 *
 * Layout note: the heatmap now lives inside the lg:col-span-3 column of
 * the dashboard charts grid (roughly 600-700px wide on desktop). 53
 * weeks at 10px + 2px gap = ~636px which fits cleanly without forcing
 * horizontal scroll. We keep `overflow-x-auto` as a safety net for
 * very narrow viewports / sidebar-collapsed states.
 */
import { useEffect, useMemo, useState } from "react";
import { Flame, CalendarDays, Trophy } from "lucide-react";
import { GlassCard } from "@/components/ui/GlassCard";
import { Spinner } from "@/components/ui/Spinner";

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

/**
 * Pick a tint level by count. Buckets match GitHub's contribution graph
 * scaling — 0 = empty, 1 = light, 2-3 = medium, 4-5 = darker, 6+ = darkest.
 * Tailwind classes are emerald-tinted to match the dashboard's existing
 * Earnings accent.
 */
function intensityClass(count: number): string {
  if (count === 0) {
    return "bg-black/[0.04] dark:bg-white/[0.05] border border-black/[0.02] dark:border-white/[0.02]";
  }
  if (count === 1) return "bg-emerald-500/25";
  if (count <= 3) return "bg-emerald-500/45";
  if (count <= 5) return "bg-emerald-500/70";
  return "bg-emerald-500";
}

function formatDateLabel(iso: string): string {
  // iso = "YYYY-MM-DD"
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
 * The first column may have leading null cells if `days[0]` isn't a
 * Sunday — those render as empty placeholders so the rows align.
 */
function groupIntoWeeks(days: DayBucket[]): (DayBucket | null)[][] {
  if (days.length === 0) return [];
  const weeks: (DayBucket | null)[][] = [];
  let week: (DayBucket | null)[] = [];

  // Leading nulls so day-of-week rows line up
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

const DAY_LABELS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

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

  // Month labels above the grid — render a label at the first column of
  // each month so the user can scan "May", "Jun", etc.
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
    <GlassCard className="p-6">
      <div className="flex items-center justify-between mb-5">
        <div className="flex items-center gap-2">
          <CalendarDays className="h-4 w-4 text-emerald-500" />
          <h2 className="text-sm font-semibold text-themed">
            Posting consistency
          </h2>
          <span className="text-xs text-themed-dim ml-1">last 365 days</span>
        </div>
        {data && (
          <div className="flex items-center gap-4 text-xs text-themed-muted">
            <span className="inline-flex items-center gap-1.5">
              <Flame className="h-3.5 w-3.5 text-orange-500" />
              <span className="tabular-nums font-medium text-themed">
                {data.currentStreak}
              </span>{" "}
              <span className="text-themed-dim">day streak</span>
            </span>
            <span className="inline-flex items-center gap-1.5">
              <Trophy className="h-3.5 w-3.5 text-amber-500" />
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
          <Spinner size="md" />
        </div>
      ) : error ? (
        <div className="text-center py-8 text-xs text-themed-dim">
          {error}
        </div>
      ) : data ? (
        // Cells are 10px (was 12px) so a 53-week year fits inside a
        // ~640px container without horizontal scroll. Trade-off: cells
        // are slightly less hover-friendly than GitHub's 11px; still
        // easily clickable at 10px and the layout-fit win matters more
        // for the dashboard. overflow-x-auto remains as a fallback for
        // ultra-narrow viewports.
        <div className="overflow-x-auto pb-1">
          <div className="inline-block min-w-full">
            {/* Month-label row */}
            <div
              className="grid gap-[2px] mb-1.5 pl-[26px]"
              style={{
                gridTemplateColumns: `repeat(${weeks.length}, minmax(0, 1fr))`,
              }}
            >
              {Array.from({ length: weeks.length }).map((_, i) => {
                const label = monthLabels.find((m) => m.index === i)?.label;
                return (
                  <div
                    key={`m-${i}`}
                    className="text-[10px] text-themed-dim font-medium"
                  >
                    {label ?? ""}
                  </div>
                );
              })}
            </div>

            {/* Grid: 7 rows (days of week) × N columns (weeks) */}
            <div className="flex gap-1">
              {/* Day-label column */}
              <div className="flex flex-col gap-[2px] pr-1.5">
                {DAY_LABELS.map((d, i) => (
                  <div
                    key={d}
                    className="text-[10px] text-themed-dim h-[10px] flex items-center"
                    style={{ visibility: i % 2 === 1 ? "visible" : "hidden" }}
                  >
                    {d}
                  </div>
                ))}
              </div>
              {/* Week columns */}
              <div
                className="grid gap-[2px]"
                style={{
                  gridTemplateColumns: `repeat(${weeks.length}, minmax(0, 1fr))`,
                  gridAutoFlow: "column",
                }}
              >
                {weeks.map((week, wi) =>
                  week.map((day, di) => {
                    const cellKey = `${wi}-${di}`;
                    if (!day) {
                      return (
                        <div
                          key={cellKey}
                          className="w-[10px] h-[10px] rounded-[2px]"
                        />
                      );
                    }
                    const title = `${formatDateLabel(day.date)} — ${day.count} post${day.count === 1 ? "" : "s"}`;
                    return (
                      <div
                        key={cellKey}
                        title={title}
                        className={`w-[10px] h-[10px] rounded-[2px] transition-transform hover:scale-125 cursor-default ${intensityClass(day.count)}`}
                      />
                    );
                  }),
                )}
              </div>
            </div>

            {/* Legend */}
            <div className="flex items-center gap-1.5 mt-3 text-[10px] text-themed-dim">
              <span>Less</span>
              <div className={`w-[10px] h-[10px] rounded-[2px] ${intensityClass(0)}`} />
              <div className={`w-[10px] h-[10px] rounded-[2px] ${intensityClass(1)}`} />
              <div className={`w-[10px] h-[10px] rounded-[2px] ${intensityClass(3)}`} />
              <div className={`w-[10px] h-[10px] rounded-[2px] ${intensityClass(5)}`} />
              <div className={`w-[10px] h-[10px] rounded-[2px] ${intensityClass(6)}`} />
              <span>More</span>
            </div>
          </div>
        </div>
      ) : null}
    </GlassCard>
  );
}
