"use client";

/**
 * PostingCalendarSection — the brand dashboard's month-by-month posting
 * calendar (the "All Creators Videos Calendar" browser). Renders inside the
 * Trends cadence card's Calendar view (brand variant only) in place of the
 * 53-week heatmap strip.
 *
 *   Title block ("All Creators Videos Calendar" + history subtitle)
 *   → MonthPostingCalendar (the pure Sun→Sat month grid)
 *
 * Owns the data flow: fetches GET /api/brand/posting-calendar?month=YYYY-MM
 * per navigation, with a loading skeleton (first load), an error + retry
 * state, and a monotonic request id so a slow earlier month can't overwrite a
 * newer one (rapid ‹/› clicking). An empty month still renders the full
 * all-gray grid — the API zero-seeds every day — never a blank card.
 *
 * Nav clamping: ‹ prev stops at the org's `firstActivityMonth` (from the API)
 * and next › stops at the current UTC month — no browsing before tracked
 * history or into the future.
 *
 * Client-safe: imports only the pure grid component + the client-safe
 * posting-calendar leaf module — never the `@/lib/community` server barrel.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { AlertOctagon, RefreshCw } from "lucide-react";
import { MonthPostingCalendar } from "@/components/charts/MonthPostingCalendar";
import {
  clampMonthKey,
  currentUtcMonthKey,
  nextMonthKey,
  prevMonthKey,
  type MonthCalendarData,
} from "@/lib/brand/posting-calendar";

export function PostingCalendarSection() {
  const [month, setMonth] = useState<string>(() => currentUtcMonthKey());
  const [data, setData] = useState<MonthCalendarData | null>(null);
  const [error, setError] = useState("");
  const [isLoading, setIsLoading] = useState(true);
  // Monotonic request id — only the LATEST month fetch may apply its result,
  // so rapid ‹/› navigation can't land a stale month over a newer one.
  const requestIdRef = useRef(0);

  const load = useCallback(async (m: string) => {
    const reqId = ++requestIdRef.current;
    setIsLoading(true);
    try {
      const res = await fetch(`/api/brand/posting-calendar?month=${m}`);
      if (!res.ok) {
        const body = await res
          .json()
          .catch(() => ({ error: "Request failed" }));
        throw new Error(body.error ?? `HTTP ${res.status}`);
      }
      const json: MonthCalendarData = await res.json();
      if (reqId !== requestIdRef.current) return; // superseded by newer nav
      setData(json);
      setError("");
    } catch (err: unknown) {
      if (reqId !== requestIdRef.current) return; // stale failure — ignore
      setError(err instanceof Error ? err.message : "Failed to load calendar");
    } finally {
      if (reqId === requestIdRef.current) setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    load(month);
  }, [load, month]);

  // Clamp bounds: the current UTC month caps next ›; the org's first tracked
  // month (when known) caps ‹ prev. Until the first response lands we only
  // allow forward-to-now; once `firstActivityMonth` is known, history opens.
  const currentMonth = currentUtcMonthKey();
  const firstActivityMonth = data?.firstActivityMonth ?? null;
  const canPrev =
    !isLoading && firstActivityMonth !== null && month > firstActivityMonth;
  const canNext = !isLoading && month < currentMonth;

  /** Step one month, re-clamped defensively (buttons disable at the edges). */
  const goPrev = useCallback(() => {
    setMonth((m) => clampMonthKey(prevMonthKey(m), firstActivityMonth, currentMonth));
  }, [firstActivityMonth, currentMonth]);
  const goNext = useCallback(() => {
    setMonth((m) => clampMonthKey(nextMonthKey(m), firstActivityMonth, currentMonth));
  }, [firstActivityMonth, currentMonth]);

  return (
    <div>
      {/* Title block — the Bloss-style heading for the month browser. */}
      <div className="mb-4">
        <h4 className="text-sm font-semibold text-themed">
          All Creators Videos Calendar
        </h4>
        <p className="mt-0.5 text-xs text-themed-dim">
          Browse month-by-month across all tracked history
        </p>
      </div>

      {error ? (
        <div className="flex flex-col items-center justify-center py-10 text-center">
          <AlertOctagon className="mb-2 h-8 w-8 text-red-400" />
          <p className="text-sm text-themed-muted">{error}</p>
          <button
            type="button"
            onClick={() => load(month)}
            className="mt-3 inline-flex items-center gap-1.5 rounded-lg surface-secondary px-3 py-1.5 text-xs font-medium text-themed transition-colors hover:bg-[var(--surface-hover)]"
          >
            <RefreshCw className="h-3.5 w-3.5" /> Retry
          </button>
        </div>
      ) : !data ? (
        /* First-load skeleton mirroring the grid layout (nav + cells + footer). */
        <div
          className="space-y-3"
          aria-busy="true"
          aria-label="Loading posting calendar"
        >
          <div className="skeleton-shimmer h-7 rounded-lg bg-[var(--surface-secondary)]" />
          <div className="skeleton-shimmer h-[240px] rounded-lg bg-[var(--surface-secondary)]" />
          <div className="skeleton-shimmer h-16 rounded-lg bg-[var(--surface-secondary)]" />
        </div>
      ) : (
        /* Month-nav refetches keep the last month visible (no flash); the nav
           buttons disable while in flight via canPrev/canNext. */
        <MonthPostingCalendar
          month={data.month}
          days={data.days}
          stats={data.stats}
          onPrevMonth={goPrev}
          onNextMonth={goNext}
          canPrev={canPrev}
          canNext={canNext}
        />
      )}
    </div>
  );
}
