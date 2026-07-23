"use client";

/**
 * CreatorAnalyticsBands — the brand/community dashboard bands PORTED to the
 * creator dashboard, creator-scoped (owner: "I remember telling you to
 * implement some of the components on the brand side and community side…
 * Can you bring them over? But obviously only for the creator and their
 * metrics instead"):
 *
 *   - Posting cadence — the SHARED CadenceCard (month-grid "Your Videos
 *     Calendar" browser ↔ posts-per-day bars), pointed at the creator
 *     endpoint /api/dashboard/posting-calendar.
 *   - Earnings over time — the SHARED EarningsCard (accrued per day, last
 *     30 days), the creator's OWN earnings.
 *   - Platform mix — the SHARED ContentSection trio (Views by platform
 *     donut · Videos by platform donut · View distribution histogram).
 *
 * These are the SAME components the leader dashboards mount (imported, not
 * copied) — per the parity rule, only the data scope and copy differ. Data
 * rides ONE payload: GET /api/dashboard/analytics-bands (creator-scoped
 * server-side; View-as tenant-bound).
 *
 * Self-contained: owns its fetch + loading skeleton + error/retry, exactly
 * like the other self-fetching dashboard sections — the parent remounts it
 * via a key after a manual Refresh.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { AlertOctagon, RefreshCw } from "lucide-react";
import {
  CadenceCard,
  EarningsCard,
  SectionHeading,
} from "@/app/community/dashboard/charts/TrendsSection";
import { ContentSection } from "@/app/community/dashboard/charts/ContentSection";
import type { ContentData, TrendsData } from "@/lib/community/dashboard-types";

/** Client mirror of `CreatorAnalyticsBandsApiResponse` (the route's shape) —
 *  client-safe types only, never the route module. */
interface AnalyticsBands {
  trends: TrendsData;
  content: ContentData;
}

export function CreatorAnalyticsBands() {
  const [data, setData] = useState<AnalyticsBands | null>(null);
  const [error, setError] = useState("");
  // Monotonic request id — a slow earlier load must never overwrite a newer
  // one (same discipline as every other dashboard section).
  const requestIdRef = useRef(0);

  const load = useCallback(async () => {
    const reqId = ++requestIdRef.current;
    setError("");
    try {
      const res = await fetch("/api/dashboard/analytics-bands?window=30d");
      if (!res.ok) {
        const body = await res
          .json()
          .catch(() => ({ error: "Request failed" }));
        throw new Error(body.error ?? `HTTP ${res.status}`);
      }
      const json = (await res.json()) as AnalyticsBands;
      if (reqId !== requestIdRef.current) return;
      setData(json);
    } catch (err: unknown) {
      if (reqId !== requestIdRef.current) return;
      setError(
        err instanceof Error ? err.message : "Failed to load analytics",
      );
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  if (error) {
    return (
      <div className="chart-card flex flex-col items-center justify-center p-10 text-center">
        <AlertOctagon className="mb-2 h-8 w-8 text-red-400" />
        <p className="text-sm text-themed-muted">{error}</p>
        <button
          type="button"
          onClick={() => void load()}
          className="mt-3 inline-flex items-center gap-1.5 rounded-lg surface-secondary px-3 py-1.5 text-xs font-medium text-themed transition-colors hover:bg-[var(--surface-hover)]"
        >
          <RefreshCw className="h-3.5 w-3.5" /> Retry
        </button>
      </div>
    );
  }

  if (!data) {
    return (
      <div
        className="space-y-5"
        aria-busy="true"
        aria-label="Loading creator analytics"
      >
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          <div className="chart-card skeleton-shimmer h-[320px]" />
          <div className="chart-card skeleton-shimmer h-[320px]" />
        </div>
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
          {Array.from({ length: 3 }).map((_, i) => (
            <div key={i} className="chart-card skeleton-shimmer h-[292px]" />
          ))}
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-10">
      {/* Cadence + earnings — the shared trend cards, creator-scoped. */}
      <section className="space-y-5">
        <SectionHeading
          eyebrow="Trends"
          title="Your posting & earnings"
        />
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          <CadenceCard
            cadence={data.trends.cadence}
            span="last 30 days"
            calendarEndpoint="/api/dashboard/posting-calendar"
            calendarTitle="Your Videos Calendar"
            delay={0.05}
          />
          <EarningsCard
            earnings={data.trends.earnings}
            span="last 30 days"
            delay={0.1}
          />
        </div>
      </section>

      {/* Platform mix trio — the shared Content band (platformMixOnly drops
          the static top-videos grid; the interactive Top-Videos card above
          owns that surface). */}
      <ContentSection content={data.content} platformMixOnly />
    </div>
  );
}
