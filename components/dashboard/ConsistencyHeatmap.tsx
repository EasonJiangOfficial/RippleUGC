"use client";

/**
 * GitHub-style posting-consistency heatmap.
 *
 * 7 rows (Sun-Sat) × N week-columns showing how many posts went live on
 * each day over the trailing window. Intensity scales 0 / 1 / 2-3 / 4-5 /
 * 6+ (owner: "the consistent trackers are green right now. Make it blue" —
 * V2.1 keeps that call and makes the blue the ONE pigment, Klein, mixed
 * against the ground so every step is a real ramp in both themes rather than
 * five hardcoded `blue-500` alphas). Each cell is a hover-tooltipped fixed-px
 * square — no day-of-month labels (matches GitHub). Month labels render above
 * the first column of each month.
 *
 * ── Column count fills the card, cell size never grows ─────────────────
 * A first pass (rejected, owner verbatim: "The post consistency GitHub
 * style component is too elongated. It's too fucking long.") GREW the cell
 * size to fill the card's width — square cells meant the row got taller too,
 * which is what read as "elongated". The owner's follow-up correction:
 * "Just add more days onto the post consistency thing… So then it's fully
 * filled out. The entire row is fully filled out." — i.e. fill the width by
 * adding COLUMNS (more weeks of history), never by growing the cells.
 *
 * `useFittedColumns` measures the card's content width (ResizeObserver on
 * the returned callback ref) and derives how many week-columns fit at the
 * FIXED cell size: `weeks = floor((width + gap) / (cellPx + gap))`. Cell
 * size itself only ever nudges up by a sub-pixel amount (never past
 * CELL_PX_FILL_MAX, 1px above the base) to close the leftover-pixel
 * remainder so the row is flush against BOTH edges — the owner's core
 * requirement ("completely filled out... no dead gap"), achieved without
 * the rejected "grow the squares" approach.
 *
 * On a card too narrow to fit MORE columns than the natural (fetched) data
 * already provides — the mobile / narrow-desktop case — the hook reports
 * `weeks: null` and the grid falls back to the natural, unfitted week count
 * from the fetched data (exactly the pre-fitting behavior): the
 * `overflow-x-auto` wrapper scrolls horizontally instead. This is also the
 * path taken on the very first paint and in every jsdom test (ResizeObserver
 * is a no-op stub there — see vitest.setup.ts — so width never resolves
 * above 0), which is why `__tests__/components/ConsistencyHeatmapMobile.
 * component.test.tsx`'s assertions (fixed-px cells, "last 365 days" label,
 * horizontal scroll) stay byte-identical.
 *
 * ── Widening real history for very wide cards ───────────────────────────
 * The default fetch is a 365-day window (~53 natural columns). A 1440px+
 * card can fit MORE columns than that — rather than padding the extra
 * columns with empty zero-state cells, `ConsistencyHeatmap` re-requests a
 * wider window from the same endpoint (`?days=`, additive/optional — see
 * the route doc) once it knows how many columns the fitted layout needs, so
 * wide viewports show real posting history. Any portion still outside
 * tracked history (very old columns, or while the wider fetch is in
 * flight) renders as empty zero-state cells (`buildFittedDays`) — the row
 * stays completely filled edge-to-edge either way.
 *
 * Pure client component — fetches /api/dashboard/posting-consistency once
 * on mount, polls every 5 min so freshly-published posts tint their cell
 * without a manual refresh.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Flame, CalendarDays, Trophy } from "lucide-react";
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
 * Cell + gap sizing (px). FIXED — this is the "too fucking long" rejection's
 * direct fix: no MAX_CELL_PX growth path. CELL_PX is the pre-#986-rework
 * size; CELL_PX_FILL_MAX is a hard 1px ceiling used ONLY to close the
 * sub-pixel remainder left after fitting N columns into the measured width
 * (see `useFittedColumns`) — never a general "grow to fill" mechanism.
 * GAP_PX stays fixed at every size.
 */
const CELL_PX = 11;
const CELL_PX_FILL_MAX = 12;
const GAP_PX = 3;
/** Day-label gutter — wide enough for 3-letter labels (Mon/Wed/Fri). */
const LABEL_COL_PX = 30;
/** Mirrors the API route's MAX_WINDOW_DAYS clamp — see route.ts doc. */
const MAX_WINDOW_DAYS = 730;
const DEFAULT_WINDOW_DAYS = 365;

/**
 * Measures the card's available content width (ResizeObserver on the
 * returned callback ref) and derives how many week-columns fit at the fixed
 * cell size. Returns `weeks: null` — "use the natural/unfitted week count
 * from the fetched data" — whenever:
 *   - the width hasn't been measured yet (initial paint, every jsdom test), or
 *   - the fitted count wouldn't EXCEED the natural count (mobile / a card
 *     narrower than the natural data already renders) — the pre-existing
 *     fixed-cell + horizontal-scroll behavior, unchanged.
 * Only grows PAST the natural count on a wide-enough card; `cellPx` in that
 * case is nudged up by at most 1px (never past CELL_PX_FILL_MAX) to close
 * the leftover-pixel remainder so the row is flush against both edges.
 */
function useFittedColumns(naturalWeeks: number) {
  // Callback ref (not a plain ref read in a mount-only effect): the measured
  // div only enters the DOM once `data` has loaded (see the `data ? (...) :
  // null` branch below), which is AFTER this hook's own first render. The
  // callback ref fires exactly when React attaches (or detaches) the node,
  // whichever render that happens on, so the observer always gets set up.
  const [node, setNode] = useState<HTMLDivElement | null>(null);
  const measureRef = useCallback((el: HTMLDivElement | null) => {
    setNode(el);
  }, []);
  const [width, setWidth] = useState(0);

  useEffect(() => {
    if (!node) return;
    const ro = new ResizeObserver((entries) => {
      const w = entries[0]?.contentRect.width;
      if (w) setWidth(w);
    });
    ro.observe(node);
    return () => ro.disconnect();
  }, [node]);

  const { weeks, cellPx } = useMemo(() => {
    if (width <= 0 || naturalWeeks <= 0) {
      return { weeks: null as number | null, cellPx: CELL_PX };
    }
    const gridWidth = width - LABEL_COL_PX - GAP_PX;
    const fitted = Math.floor((gridWidth + GAP_PX) / (CELL_PX + GAP_PX));
    if (fitted <= naturalWeeks) {
      return { weeks: null as number | null, cellPx: CELL_PX };
    }
    // Close the leftover sub-pixel remainder — the row must be flush
    // against both edges — but never grow past a 1px nudge (that's the
    // rejected "balloon the squares" behavior). Rounded to a whole pixel:
    // cellPx renders directly as a CSS px value, and a fractional nudge
    // would silently defeat the "fixed size" guarantee the rework promises.
    const exact = Math.round((gridWidth - (fitted - 1) * GAP_PX) / fitted);
    const fillCellPx = Math.min(CELL_PX_FILL_MAX, Math.max(CELL_PX, exact));
    return { weeks: fitted, cellPx: fillCellPx };
  }, [width, naturalWeeks]);

  return { measureRef, weeks, cellPx };
}

/**
 * The Klein ramp. `--color-primary` is #0B62C4 in Day and the lifted #7C96FF
 * in Night, and each step is mixed toward `--surface` (the card's own fill)
 * rather than toward transparent — so the ramp reads as one pigment at four
 * densities in BOTH themes instead of a light-theme wash that vanishes on the
 * near-black ground. The empty cell is the neutral surface tint with a
 * hairline, so a zero day is still a visible cell, not a hole.
 */
function intensityClass(count: number): string {
  if (count === 0) {
    return "bg-[var(--surface-secondary)] border border-[var(--hairline)]";
  }
  if (count === 1)
    return "bg-[color-mix(in_srgb,var(--color-primary)_28%,var(--surface))]";
  if (count <= 3)
    return "bg-[color-mix(in_srgb,var(--color-primary)_52%,var(--surface))]";
  if (count <= 5)
    return "bg-[color-mix(in_srgb,var(--color-primary)_76%,var(--surface))]";
  return "bg-[var(--color-primary)]";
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

/** Local YYYY-MM-DD key for a Date — mirrors the API route's date keys. */
function localDateKey(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

/**
 * Group days into a 7×N grid where each column is a week (Sun → Sat).
 * The first column may have leading nulls if `days[0]` isn't a Sunday;
 * the last may have trailing nulls. Nulls render as empty placeholders.
 *
 * This is the NATURAL (unfitted) grouping — used verbatim whenever
 * `useFittedColumns` reports `weeks: null` (mobile / narrow / unmeasured).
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

/**
 * Build EXACTLY `weeksTarget` week-columns (Sun → Sat), ending at the last
 * fetched day ("today", per the API route's semantics — its final bucket is
 * always the request's `now`). Any date in range that isn't in the fetched
 * `days` (older than tracked history, or a widen-fetch still in flight)
 * renders as a `count: 0` zero-state cell — the row stays completely filled
 * edge-to-edge regardless of how much real history is loaded yet. Dates
 * after "today" (trailing days in the final week) stay `null` placeholders,
 * matching `groupIntoWeeks`'s existing trailing-null convention.
 */
function buildFittedDays(
  days: DayBucket[],
  weeksTarget: number,
): (DayBucket | null)[][] {
  if (days.length === 0) return [];
  const byDate = new Map(days.map((d) => [d.date, d]));

  const todayIso = days[days.length - 1].date;
  const [ty, tm, td] = todayIso.split("-").map((n) => parseInt(n, 10));
  const today = new Date(ty, tm - 1, td);

  const weekStartOfToday = new Date(today);
  weekStartOfToday.setDate(today.getDate() - today.getDay());
  const gridStart = new Date(weekStartOfToday);
  gridStart.setDate(weekStartOfToday.getDate() - (weeksTarget - 1) * 7);

  const weeks: (DayBucket | null)[][] = [];
  let week: (DayBucket | null)[] = [];
  const cursor = new Date(gridStart);
  while (cursor.getTime() <= today.getTime()) {
    const key = localDateKey(cursor);
    week.push(byDate.get(key) ?? { date: key, count: 0 });
    if (week.length === 7) {
      weeks.push(week);
      week = [];
    }
    cursor.setDate(cursor.getDate() + 1);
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
  // Last `days` value requested (starts at the default fetch's window) —
  // guards the widen-fetch effect below so it only ever asks for a STRICTLY
  // wider window than it already has, never repeats a request.
  const requestedDaysRef = useRef(DEFAULT_WINDOW_DAYS);

  useEffect(() => {
    let cancelled = false;
    const load = async (days?: number): Promise<void> => {
      try {
        const qs = days ? `?days=${days}` : "";
        const res = await fetch(`/api/dashboard/posting-consistency${qs}`);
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
    const iv = window.setInterval(() => void load(), POLL_MS);
    return () => {
      cancelled = true;
      window.clearInterval(iv);
    };
  }, []);

  const naturalWeeks = useMemo(
    () => (data ? groupIntoWeeks(data.days).length : 0),
    [data],
  );
  // Cell size stays fixed; the fitted count grows the number of COLUMNS to
  // fill the card's measured width — see useFittedColumns's doc comment.
  const { measureRef, weeks: fittedWeeks, cellPx } =
    useFittedColumns(naturalWeeks);

  // Widen the fetched window (real data, not empty padding) once the fitted
  // layout needs more days than are currently loaded. Best-effort: on
  // failure the existing (narrower) data stays and `buildFittedDays` pads
  // the uncovered range with zero-state cells instead.
  useEffect(() => {
    if (!data || fittedWeeks == null) return;
    const neededDays = fittedWeeks * 7;
    if (
      neededDays > data.windowDays &&
      neededDays > requestedDaysRef.current
    ) {
      const requestDays = Math.min(neededDays, MAX_WINDOW_DAYS);
      requestedDaysRef.current = requestDays;
      let cancelled = false;
      fetch(`/api/dashboard/posting-consistency?days=${requestDays}`)
        .then((res) => (res.ok ? (res.json() as Promise<ConsistencyResponse>) : null))
        .then((json) => {
          if (!cancelled && json) setData(json);
        })
        .catch(() => {
          /* best-effort widen — zero-state padding covers the gap */
        });
      return () => {
        cancelled = true;
      };
    }
  }, [data, fittedWeeks]);

  const weeks = useMemo(() => {
    if (!data) return [];
    return fittedWeeks != null
      ? buildFittedDays(data.days, fittedWeeks)
      : groupIntoWeeks(data.days);
  }, [data, fittedWeeks]);

  // Header label: the actual span being displayed — the fitted column count
  // when the card grew the window, else the natural fetched window (365 by
  // default). Replaces the old hardcoded "last 365 days".
  const displayDays =
    fittedWeeks != null ? fittedWeeks * 7 : (data?.windowDays ?? DEFAULT_WINDOW_DAYS);

  // Month labels above the grid — one label at the first week-column
  // whose first non-null day lands in a new month. Every column (including
  // zero-state padding) carries a real date, so this stays correct across
  // the whole fitted range.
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
    // `.surface-card` (flat: raised fill + hairline + radius 0) replaces the
    // shadcn `Card`, whose bare `shadow` is the blur-depth the spec kills.
    <div className="surface-card p-5">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 items-center gap-2">
          <CalendarDays className="h-4 w-4 shrink-0 text-themed-muted" />
          <h2 className="truncate text-heading-3 text-themed">
            Posting consistency
          </h2>
          <span className="ml-1 font-mono text-micro uppercase tabular-nums text-themed-muted">
            last {displayDays} days
          </span>
        </div>
        {data && (
          // Figure readouts: mono, tabular, micro-caps label. Klein is spent
          // on the current streak only — the one live signal in this header.
          <div className="flex items-center gap-4 font-mono text-micro uppercase text-themed-muted">
            <span className="inline-flex items-center gap-1.5">
              <Flame className="h-3.5 w-3.5 text-[var(--color-primary)]" />
              <span className="tabular-nums text-themed">
                {data.currentStreak}
              </span>{" "}
              <span>day streak</span>
            </span>
            <span className="inline-flex items-center gap-1.5">
              <Trophy className="h-3.5 w-3.5" />
              <span className="tabular-nums text-themed">
                {data.longestStreak}
              </span>{" "}
              <span>best</span>
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="tabular-nums text-themed">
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
        <div className="py-8 text-center text-body-sm text-themed-muted">
          {error}
        </div>
      ) : data ? (
        <div
          ref={measureRef}
          data-testid="heatmap-scroll"
          className="overflow-x-auto pb-1"
        >
          {/* This block-level container reports the CARD's full available
              width (its own layout width doesn't shrink to the inline-block
              content below, even though overflow-x-auto lets that content
              overflow/scroll past it on a narrow viewport) — exactly the
              width useFittedColumns needs to size the column count from. */}
          <div className="inline-block">
            {/* Month-label row, aligned to the day-label gutter on the left.
                Fixed-px columns (cellPx) keep every column the same width as
                the grid below so labels line up regardless of viewport. */}
            <div className="flex">
              <div
                className="shrink-0"
                style={{ width: LABEL_COL_PX }}
              />
              <div
                className="grid mb-1.5"
                style={{
                  gridTemplateColumns: `repeat(${weeks.length}, ${cellPx}px)`,
                  gap: GAP_PX,
                }}
              >
                {Array.from({ length: weeks.length }).map((_, i) => {
                  const label = monthLabels.find((m) => m.index === i)?.label;
                  return (
                    <div
                      key={`m-${i}`}
                      className="whitespace-nowrap font-mono text-[10px] uppercase tracking-[0.08em] text-themed-muted"
                    >
                      {label ?? ""}
                    </div>
                  );
                })}
              </div>
            </div>

            {/* Day-label column + week columns. Cells are fixed-px squares
                (cellPx — see useFittedColumns) so the grid never falls back
                to collapsible 1fr columns — on a narrow viewport the
                parent's overflow-x-auto scrolls horizontally instead of
                squishing cells into dots. The label gutter is a fixed width
                (LABEL_COL_PX) so 3-letter labels never clip. */}
            <div className="flex" style={{ gap: GAP_PX }}>
              {/* Day-label column */}
              <div
                className="flex flex-col shrink-0 pr-1"
                style={{ width: LABEL_COL_PX, gap: GAP_PX }}
              >
                {DAY_LABELS.map((d, i) => (
                  <div
                    key={d}
                    className="flex items-center whitespace-nowrap font-mono text-[10px] text-themed-muted"
                    style={{
                      height: cellPx,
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
                  gridTemplateColumns: `repeat(${weeks.length}, ${cellPx}px)`,
                  gridTemplateRows: `repeat(7, ${cellPx}px)`,
                  gridAutoFlow: "column",
                  gap: GAP_PX,
                }}
              >
                {weeks.map((week, wi) =>
                  week.map((day, di) => {
                    const cellKey = `${wi}-${di}`;
                    if (!day) {
                      return <div key={cellKey} />;
                    }
                    const title = `${formatDateLabel(day.date)}: ${day.count} post${day.count === 1 ? "" : "s"}`;
                    return (
                      // rounded-sm = --radius-sm (2px): the spec's ONE radius
                      // exception, for elements under 24px tall.
                      <div
                        key={cellKey}
                        title={title}
                        className={`cursor-default rounded-sm transition-transform duration-state ease-state hover:scale-125 ${intensityClass(day.count)}`}
                      />
                    );
                  }),
                )}
              </div>
            </div>

            {/* Legend */}
            <div className="mt-3 flex items-center justify-end gap-1.5 font-mono text-micro uppercase text-themed-muted">
              <span>Less</span>
              <div className={`h-2.5 w-2.5 rounded-sm ${intensityClass(0)}`} />
              <div className={`h-2.5 w-2.5 rounded-sm ${intensityClass(1)}`} />
              <div className={`h-2.5 w-2.5 rounded-sm ${intensityClass(3)}`} />
              <div className={`h-2.5 w-2.5 rounded-sm ${intensityClass(5)}`} />
              <div className={`h-2.5 w-2.5 rounded-sm ${intensityClass(6)}`} />
              <span>More</span>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
