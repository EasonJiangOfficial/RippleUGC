"use client";

/**
 * components/editor/EditorEarningsCalendar.tsx — the editor's month of pay.
 *
 * Owner, 2026-08-27: *"bring over the finance earnign claendar from creator
 * side and adapt it to editors side earnings"*.
 *
 * ═══ ⛔ THE CALENDAR ITSELF IS NOT IN THIS FILE ════════════════════════════
 * It renders the SHIPPED `EarningsCalendarView` (components/finances/
 * EarningsCalendar.tsx) with `variant="editor"`, over a model built by the
 * SHIPPED `buildEarningsCalendar` (lib/finances/earnings-calendar.ts) via the
 * mapping in lib/editor/earnings-calendar.ts. Nothing about the grid, the
 * money tint, the pager or the highlights is re-spelled here — this file is a
 * fetch and a month of local state.
 *
 * ⛔ NO MONEY IS COMPUTED HERE. The route sends whole cents already recorded.
 */
import { useEffect, useMemo, useState } from "react";
import { Card } from "@/components/shadcn/card";
import {
  EarningsCalendarView,
  type CalendarTodayStats,
} from "@/components/finances/EarningsCalendar";
import {
  localMonthKey,
  localMonthRange,
  nextLocalMonthKey,
  prevLocalMonthKey,
  type EarningsCalendarModel,
} from "@/lib/finances/earnings-calendar";
import {
  buildEditorEarningsCalendar,
  type EditorCalendarJob,
} from "@/lib/editor/earnings-calendar";
import { useEditorT } from "@/lib/i18n/useEditorLocale";

export function EditorEarningsCalendar() {
  const t = useEditorT("earnings");
  const [month, setMonth] = useState(() => localMonthKey());
  const [loaded, setLoaded] = useState<{ month: string; model: EarningsCalendarModel } | null>(null);
  const [failed, setFailed] = useState<{ month: string; message: string } | null>(null);
  const current = useMemo(() => localMonthKey(), []);
  /** Some month settled or failed: from then on, never the full loader. */
  const [primed, setPrimed] = useState(false);
  /** Today's figures (the current month's read), for the today rows on a past month. */
  const [today, setToday] = useState<CalendarTodayStats | undefined>(undefined);

  useEffect(() => {
    let cancelled = false;
    // Send the window the BROWSER means, not just the month key. Resolving
    // `month` server-side uses the server's timezone, so a job recorded in the
    // first hours of a local month fell in no request's window at all. The
    // route prefers start/end and keeps `month` as its fallback — same shape
    // components/finances/EarningsCalendar.tsx sends to /api/finances.
    const { start, end } = localMonthRange(month);
    const params = new URLSearchParams({
      month,
      start: start.toISOString(),
      end: end.toISOString(),
    });
    fetch(`/api/editor/earnings/calendar?${params}`, { cache: "no-store" })
      .then((res) => {
        if (!res.ok) throw new Error(t("calendar.loadFailed"));
        return res.json() as Promise<{ jobs?: EditorCalendarJob[] }>;
      })
      .then((data) => {
        if (cancelled) return;
        const model = buildEditorEarningsCalendar({ jobs: data.jobs ?? [], month });
        setLoaded({ month, model });
        if (month === current) setToday(model.sidebar);
        setPrimed(true);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setPrimed(true);
        setFailed({
          month,
          message: err instanceof Error ? err.message : t("calendar.loadFailed"),
        });
      });
    return () => {
      cancelled = true;
    };
  }, [month, t, current]);

  // Owner, 2026-10-20: never one month's figures under another month's label.
  // A month not landed yet is THAT month's empty frame with placeholders; a
  // failed month is its own frame with the error inside the grid.
  const fresh = loaded?.month === month ? loaded.model : null;
  const error = failed?.month === month ? failed.message : undefined;
  const blank = useMemo(
    () => buildEditorEarningsCalendar({ jobs: [], month }),
    [month],
  );

  const go = (m: string) => {
    setFailed(null); // a revisit retries, shown as pending, not the old error
    setMonth(m);
  };

  if (!primed) {
    return (
      <Card
        className="skeleton-shimmer h-[28rem]"
        aria-busy="true"
        aria-label={t("calendar.loading")}
      />
    );
  }

  return (
    <EarningsCalendarView
      variant="editor"
      model={fresh ?? blank}
      month={month}
      canPrev
      canNext={month < current}
      onPrev={() => go(prevLocalMonthKey(month))}
      onNext={() => go(nextLocalMonthKey(month))}
      pending={!fresh && !error}
      frame={loaded?.model}
      gridError={error}
      todayStats={today}
    />
  );
}
