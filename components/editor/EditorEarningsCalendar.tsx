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
import { EarningsCalendarView } from "@/components/finances/EarningsCalendar";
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
  const [model, setModel] = useState<EarningsCalendarModel | null>(null);
  const [loadedMonth, setLoadedMonth] = useState<string | null>(null);
  const [error, setError] = useState("");
  const current = useMemo(() => localMonthKey(), []);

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
        setError("");
        setModel(
          buildEditorEarningsCalendar({ jobs: data.jobs ?? [], month }),
        );
        setLoadedMonth(month);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setError(
          err instanceof Error
            ? err.message
            : t("calendar.loadFailed"),
        );
      });
    return () => {
      cancelled = true;
    };
  }, [month, t]);

  if (error) {
    return (
      <Card className="p-5">
        <p className="text-body-sm text-themed-muted">{error}</p>
      </Card>
    );
  }

  if (!model || loadedMonth !== month) {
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
      model={model}
      month={model.month}
      canPrev
      canNext={model.month < current}
      onPrev={() => setMonth(prevLocalMonthKey(model.month))}
      onNext={() => setMonth(nextLocalMonthKey(model.month))}
    />
  );
}
