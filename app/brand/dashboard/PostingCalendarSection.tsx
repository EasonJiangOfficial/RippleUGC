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
 * Owns the data flow: fetches GET `${endpoint}?month=YYYY-MM` per navigation
 * (the brand dashboard's /api/brand/posting-calendar by default; the community
 * dashboard passes its own /api/community/posting-calendar — both serve the
 * same {@link MonthCalendarData} shape), with a loading skeleton (first load),
 * an error + retry state, and a monotonic request id so a slow earlier month
 * can't overwrite a newer one (rapid ‹/› clicking). An empty month still
 * renders the full all-gray grid — the API zero-seeds every day — never a
 * blank card.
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
  formatMonthHeading,
  nextMonthKey,
  prevMonthKey,
  type MonthCalendarData,
} from "@/lib/brand/posting-calendar";

interface PostingCalendarSectionProps {
  /**
   * Month-calendar API endpoint. Defaults to the brand dashboard's route; the
   * community dashboard passes `/api/community/posting-calendar`, the creator
   * dashboard `/api/dashboard/posting-calendar`. All serve the identical
   * {@link MonthCalendarData} shape.
   */
  endpoint?: string;
  /** Title-block heading — the creator dashboard reframes the org copy
   *  ("Your Videos Calendar"); layout/behavior identical (parity rule:
   *  per-surface differences are copy/accent + data scope only). */
  title?: string;
}

export function PostingCalendarSection({
  endpoint = "/api/brand/posting-calendar",
  title = "All Creators Videos Calendar",
}: PostingCalendarSectionProps = {}) {
  const [month, setMonth] = useState<string>(() => currentUtcMonthKey());
  const [data, setData] = useState<MonthCalendarData | null>(null);
  // FIRST-load failure (nothing on screen yet) → full error panel. A failed
  // month NAVIGATION must NOT hide the month already shown, so it lands in
  // `navError` instead — an inline banner over the still-visible grid.
  const [error, setError] = useState("");
  const [navError, setNavError] = useState<{
    month: string;
    message: string;
  } | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  // Monotonic request id — only the LATEST month fetch may apply its result,
  // so rapid ‹/› navigation can't land a stale month over a newer one.
  const requestIdRef = useRef(0);
  // Latest applied payload — lets a failed nav roll `month` back to the month
  // still on screen without `load` closing over `data`.
  const dataRef = useRef<MonthCalendarData | null>(null);
  // One-shot guard: that rollback must not refetch the month already shown.
  const skipNextLoadRef = useRef(false);

  const load = useCallback(async (m: string) => {
    const reqId = ++requestIdRef.current;
    setIsLoading(true);
    setNavError(null);
    try {
      const res = await fetch(`${endpoint}?month=${m}`);
      if (!res.ok) {
        const body = await res
          .json()
          .catch(() => ({ error: "Request failed" }));
        throw new Error(body.error ?? `HTTP ${res.status}`);
      }
      const json: MonthCalendarData = await res.json();
      if (reqId !== requestIdRef.current) return; // superseded by newer nav
      dataRef.current = json;
      setData(json);
      setError("");
    } catch (err: unknown) {
      if (reqId !== requestIdRef.current) return; // stale failure — ignore
      const message =
        err instanceof Error ? err.message : "Failed to load calendar";
      const shown = dataRef.current;
      if (!shown) {
        setError(message);
      } else {
        // Nav failure: keep the prior month's grid and step `month` back to
        // it, so ‹/› keep navigating from what's actually on screen.
        setNavError({ month: m, message });
        if (shown.month !== m) {
          skipNextLoadRef.current = true;
          setMonth(shown.month);
        }
      }
    } finally {
      if (reqId === requestIdRef.current) setIsLoading(false);
    }
  }, [endpoint]);

  useEffect(() => {
    if (skipNextLoadRef.current) {
      skipNextLoadRef.current = false;
      return;
    }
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
      {/* Title block — the Bloss-style heading for the month browser. Just
          the ONE line: the ChartCard's own subtitle ("Month-by-month · all
          tracked history") already says what the dropped second line here
          used to repeat — keeping both was redundant AND the biggest single
          contributor to this card's oversized footprint (owner: "the
          calendar component also does not have to be that big"). */}
      <h4 className="mb-2 text-sm font-semibold text-themed">{title}</h4>

      {error ? (
        <div className="flex flex-col items-center justify-center py-10 text-center">
          <AlertOctagon className="mb-2 h-8 w-8 text-[var(--color-danger)]" />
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
          <div className="skeleton-shimmer mx-auto h-[170px] w-full max-w-[196px] rounded-lg bg-[var(--surface-secondary)]" />
          <div className="skeleton-shimmer h-14 rounded-lg bg-[var(--surface-secondary)]" />
        </div>
      ) : (
        /* Month-nav refetches keep the last month visible (no flash); the nav
           buttons disable while in flight via canPrev/canNext. A failed nav
           keeps this grid too — the inline banner above it carries the retry. */
        <>
          {navError && (
            <div
              role="alert"
              className="mb-3 flex flex-wrap items-center justify-center gap-2 rounded-lg border border-[color-mix(in_srgb,var(--color-danger)_30%,transparent)] bg-[color-mix(in_srgb,var(--color-danger)_12%,transparent)] px-3 py-2 text-center"
            >
              <span className="text-xs text-themed-muted">
                Couldn&apos;t load {formatMonthHeading(navError.month)}:{" "}
                {navError.message}
              </span>
              <button
                type="button"
                onClick={() => {
                  const target = navError.month;
                  setNavError(null);
                  setMonth(target);
                }}
                className="inline-flex items-center gap-1 rounded-md surface-secondary px-2 py-1 text-xs font-medium text-themed transition-colors hover:bg-[var(--surface-hover)]"
              >
                <RefreshCw className="h-3 w-3" /> Retry
              </button>
            </div>
          )}
          <MonthPostingCalendar
            month={data.month}
            days={data.days}
            stats={data.stats}
            onPrevMonth={goPrev}
            onNextMonth={goNext}
            canPrev={canPrev}
            canNext={canNext}
          />
        </>
      )}
    </div>
  );
}
