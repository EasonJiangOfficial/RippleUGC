"use client";

/**
 * Monthly posting-consistency heatmap.
 *
 * Calendar-grid view of the current month — each cell is one day, with
 * intensity scaled by how many posts went live that day. Users can step
 * back to previous months via the prev/next chevrons. Stats row shows
 * current streak, longest streak (year-over-year), and total posts in
 * the selected month.
 *
 * Pure client component — fetches the full /api/dashboard/posting-consistency
 * window once on mount (it already returns the trailing 365 days, so we
 * can slice the requested month out of it without an extra request) and
 * re-polls every 5 minutes so freshly-published posts tint their cell.
 */
import { useEffect, useMemo, useState } from "react";
import { ChevronLeft, ChevronRight, Flame, CalendarDays, Trophy } from "lucide-react";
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
const DAY_LABELS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

function intensityClass(count: number): string {
  if (count === 0) {
    return "bg-black/[0.04] dark:bg-white/[0.05] border border-black/[0.04] dark:border-white/[0.04]";
  }
  if (count === 1) return "bg-emerald-500/25";
  if (count <= 3) return "bg-emerald-500/45";
  if (count <= 5) return "bg-emerald-500/70";
  return "bg-emerald-500";
}

function intensityTextClass(count: number): string {
  // Light cells need dark text; saturated cells need light.
  return count >= 4
    ? "text-white"
    : "text-themed-muted";
}

function formatYYYYMMDD(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const dd = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${dd}`;
}

function monthLabel(d: Date): string {
  return d.toLocaleDateString(undefined, { month: "long", year: "numeric" });
}

/**
 * Build the 7-column calendar grid for the given year/month. Returns an
 * array of `daysInMonth + leadingBlanks + trailingBlanks` slots, padded
 * with nulls so the grid fills full Sun-Sat rows. Each non-null slot
 * carries the YYYY-MM-DD date string + the count from `daysIndex`.
 */
function buildMonthGrid(
  year: number,
  month: number,
  daysIndex: ReadonlyMap<string, number>,
): (DayBucket | null)[] {
  const firstOfMonth = new Date(year, month, 1);
  const daysInMonth = new Date(year, month + 1, 0).getDate();
  const leading = firstOfMonth.getDay(); // 0 = Sunday
  const cells: (DayBucket | null)[] = [];
  for (let i = 0; i < leading; i++) cells.push(null);
  for (let day = 1; day <= daysInMonth; day++) {
    const iso = formatYYYYMMDD(new Date(year, month, day));
    cells.push({ date: iso, count: daysIndex.get(iso) ?? 0 });
  }
  // Trailing blanks to round out the final week
  while (cells.length % 7 !== 0) cells.push(null);
  return cells;
}

export function ConsistencyHeatmap() {
  const [data, setData] = useState<ConsistencyResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // The month being viewed. Defaults to "this month".
  const today = useMemo(() => new Date(), []);
  const [cursor, setCursor] = useState<{ year: number; month: number }>(() => ({
    year: today.getFullYear(),
    month: today.getMonth(),
  }));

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

  const daysIndex = useMemo(() => {
    const m = new Map<string, number>();
    for (const d of data?.days ?? []) m.set(d.date, d.count);
    return m;
  }, [data]);

  const monthCells = useMemo(
    () => buildMonthGrid(cursor.year, cursor.month, daysIndex),
    [cursor, daysIndex],
  );

  const monthTotalPosts = useMemo(() => {
    return monthCells.reduce(
      (acc, cell) => acc + (cell ? cell.count : 0),
      0,
    );
  }, [monthCells]);

  const todayIso = formatYYYYMMDD(today);
  const cursorDate = useMemo(
    () => new Date(cursor.year, cursor.month, 1),
    [cursor],
  );

  // Disable "next" when viewing the current month — no future data to show.
  const isCurrentMonth =
    cursor.year === today.getFullYear() && cursor.month === today.getMonth();
  // Disable "prev" when stepping back would go before the data window
  // (~365 days). Compute the earliest covered month.
  const earliestCovered = useMemo(() => {
    if (!data || data.days.length === 0) return null;
    const earliest = data.days[0]?.date;
    if (!earliest) return null;
    const [y, m] = earliest.split("-").map((n) => parseInt(n, 10));
    return { year: y, month: m - 1 };
  }, [data]);
  const canGoPrev = earliestCovered
    ? cursor.year > earliestCovered.year ||
      (cursor.year === earliestCovered.year && cursor.month > earliestCovered.month)
    : true;

  const stepMonth = (delta: -1 | 1): void => {
    setCursor((c) => {
      const d = new Date(c.year, c.month + delta, 1);
      return { year: d.getFullYear(), month: d.getMonth() };
    });
  };

  return (
    <GlassCard className="p-6">
      <div className="flex items-center justify-between mb-5 gap-3 flex-wrap">
        <div className="flex items-center gap-2 min-w-0">
          <CalendarDays className="h-4 w-4 text-emerald-500 shrink-0" />
          <h2 className="text-sm font-semibold text-themed truncate">
            Posting consistency
          </h2>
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
                {monthTotalPosts}
              </span>{" "}
              this month
            </span>
          </div>
        )}
      </div>

      {/* Month nav — width-matched to the 220px grid below so nav + grid +
          legend stay visually aligned on the left side of the card. */}
      <div className="flex items-center justify-between mb-2" style={{ width: "220px" }}>
        <button
          type="button"
          onClick={() => stepMonth(-1)}
          disabled={!canGoPrev}
          aria-label="Previous month"
          className="inline-flex items-center justify-center h-6 w-6 rounded-md text-themed-muted hover:text-themed hover:bg-[var(--surface-secondary)] disabled:opacity-30 disabled:cursor-not-allowed transition-colors"
        >
          <ChevronLeft className="h-3.5 w-3.5" />
        </button>
        <span className="text-xs font-medium text-themed tabular-nums">
          {monthLabel(cursorDate)}
        </span>
        <button
          type="button"
          onClick={() => stepMonth(1)}
          disabled={isCurrentMonth}
          aria-label="Next month"
          className="inline-flex items-center justify-center h-6 w-6 rounded-md text-themed-muted hover:text-themed hover:bg-[var(--surface-secondary)] disabled:opacity-30 disabled:cursor-not-allowed transition-colors"
        >
          <ChevronRight className="h-3.5 w-3.5" />
        </button>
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
        // Constrained-width wrapper. Each cell is a fixed 28×28px square so
        // the calendar stays compact (the previous version stretched cells
        // to fill the entire card column, blowing up to ~150px squares).
        // Total grid width = 7 × 28px + 6 × 4px gaps = 220px.
        <div className="inline-block">
          {/* Day-of-week header (Sun-Sat) */}
          <div className="grid grid-cols-7 gap-1 mb-1" style={{ width: "fit-content" }}>
            {DAY_LABELS.map((d) => (
              <div
                key={d}
                className="text-[10px] text-themed-dim font-medium text-center w-7"
              >
                {d}
              </div>
            ))}
          </div>

          {/* Day cells — 7 columns, ~5-6 rows depending on the month. */}
          <div className="grid grid-cols-7 gap-1" style={{ width: "fit-content" }}>
            {monthCells.map((cell, i) => {
              if (!cell) {
                return <div key={`blank-${i}`} className="w-7 h-7" />;
              }
              const dayNum = parseInt(cell.date.slice(-2), 10);
              const isToday = cell.date === todayIso;
              const title = `${new Date(cell.date + "T00:00:00").toLocaleDateString(
                undefined,
                { weekday: "short", month: "short", day: "numeric" },
              )} — ${cell.count} post${cell.count === 1 ? "" : "s"}`;
              return (
                <div
                  key={cell.date}
                  title={title}
                  className={`w-7 h-7 rounded-[5px] flex items-center justify-center text-[10px] font-medium tabular-nums transition-transform hover:scale-110 cursor-default ${intensityClass(cell.count)} ${intensityTextClass(cell.count)} ${
                    isToday
                      ? "ring-1.5 ring-emerald-500/70 ring-offset-1 ring-offset-[var(--surface-primary)]"
                      : ""
                  }`}
                >
                  {dayNum}
                </div>
              );
            })}
          </div>

          {/* Legend */}
          <div className="flex items-center gap-1.5 mt-3 text-[10px] text-themed-dim">
            <span>Less</span>
            <div className={`w-2.5 h-2.5 rounded-sm ${intensityClass(0)}`} />
            <div className={`w-2.5 h-2.5 rounded-sm ${intensityClass(1)}`} />
            <div className={`w-2.5 h-2.5 rounded-sm ${intensityClass(3)}`} />
            <div className={`w-2.5 h-2.5 rounded-sm ${intensityClass(5)}`} />
            <div className={`w-2.5 h-2.5 rounded-sm ${intensityClass(6)}`} />
            <span>More</span>
          </div>
        </div>
      ) : null}
    </GlassCard>
  );
}
