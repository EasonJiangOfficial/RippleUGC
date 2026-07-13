"use client";

import { useEffect, useState, useCallback, useMemo } from "react";
import { Layers } from "lucide-react";
import { SectionHeader } from "./SectionHeader";
import { EmptyState } from "./EmptyState";
import { SkeletonGrid } from "./SkeletonGrid";
import { ErrorRetry } from "./ErrorRetry";
import {
  TrendingFormatCard,
  type TrendingFormatCardData,
  type FormatTrendSignal,
} from "./TrendingFormatCard";

interface TrendingFormatsSectionProps {
  /** Currently-selected niche id, or null for "All" — owned by the page. */
  selectedNiche: string | null;
  /** Human-readable name of the selected niche, for empty-state copy. */
  selectedNicheName: string | null;
  /** id → name lookup for labelling niche tags inside each card. */
  nicheNames: Record<string, string>;
}

interface FormatRanking {
  format: string;
  videoCount: number;
  meanTrendScore: number;
  topVideoDirection: "rising" | "played-out" | "steady";
}

/** Recency window for the display filter. */
type FormatWindow = "all" | "month" | "week";

const WINDOW_DAYS: Record<Exclude<FormatWindow, "all">, number> = {
  week: 7,
  month: 30,
};

const WINDOW_OPTIONS: ReadonlyArray<{ value: FormatWindow; label: string }> = [
  { value: "week", label: "Week" },
  { value: "month", label: "Month" },
  { value: "all", label: "All" },
];

/**
 * A format passes the window filter when at least one of its example videos
 * was posted within the last N days. "all" disables the filter. Formats
 * whose example videos carry no postedAt can't prove recency, so they only
 * show under "All" — honest behaviour for a "trending this week" view.
 */
function formatInWindow(
  format: TrendingFormatCardData,
  window: FormatWindow,
): boolean {
  if (window === "all") return true;
  const cutoff = Date.now() - WINDOW_DAYS[window] * 24 * 60 * 60 * 1000;
  return format.exampleVideos.some((v) => {
    if (!v.postedAt) return false;
    const t = Date.parse(v.postedAt);
    return Number.isFinite(t) && t >= cutoff;
  });
}

/**
 * "Trending Formats" section — admin-authored content formats and hooks.
 * Niche filtering is driven by the shared niche bar on the page.
 */
export function TrendingFormatsSection({
  selectedNiche,
  selectedNicheName,
  nicheNames,
}: TrendingFormatsSectionProps) {
  const [formats, setFormats] = useState<TrendingFormatCardData[]>([]);
  const [rankings, setRankings] = useState<FormatRanking[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [recencyWindow, setRecencyWindow] = useState<FormatWindow>("all");

  const visibleFormats = useMemo(
    () => formats.filter((f) => formatInWindow(f, recencyWindow)),
    [formats, recencyWindow],
  );

  // Case-insensitive lookup: format name → live trend signal from the corpus.
  const signalByName = useMemo(() => {
    const map = new Map<string, FormatTrendSignal>();
    for (const r of rankings) {
      map.set(r.format.toLowerCase(), {
        trendScore: r.meanTrendScore,
        videoCount: r.videoCount,
        direction: r.topVideoDirection,
      });
    }
    return map;
  }, [rankings]);

  const fetchFormats = useCallback(async (nicheId: string | null) => {
    setLoading(true);
    setError(null);
    try {
      const qs = nicheId ? `?nicheId=${encodeURIComponent(nicheId)}` : "";
      const res = await fetch(`/api/inspiration/trending-formats${qs}`);
      if (!res.ok) throw new Error("Failed to load trending formats");
      const data = await res.json();
      setFormats(data.formats ?? []);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load formats");
    } finally {
      setLoading(false);
    }
  }, []);

  // Live format rankings need a niche — only fetched when one is selected.
  const fetchRankings = useCallback(async (nicheId: string | null) => {
    if (!nicheId) {
      setRankings([]);
      return;
    }
    try {
      const res = await fetch(
        `/api/inspiration/format-rankings?nicheId=${encodeURIComponent(nicheId)}`,
      );
      if (!res.ok) {
        setRankings([]);
        return;
      }
      const data = await res.json();
      setRankings(data.rankings ?? []);
    } catch {
      // Live signal is optional — fail silently.
      setRankings([]);
    }
  }, []);

  useEffect(() => {
    fetchFormats(selectedNiche);
    fetchRankings(selectedNiche);
  }, [fetchFormats, fetchRankings, selectedNiche]);

  return (
    <section className="space-y-5" aria-labelledby="trending-formats-heading">
      <div className="flex items-start justify-between gap-4 flex-wrap">
        <SectionHeader
          eyebrow="Playbook"
          icon={Layers}
          accent="violet"
          title={
            <>
              Trending <em>formats</em>
            </>
          }
          description="Content formats and hooks that are working right now, each with example videos to model."
        />
        {/* Recency window filter — filters formats by how recently their
            example videos were posted. */}
        <div
          role="tablist"
          aria-label="Filter formats by recency"
          className="flex items-center gap-1 rounded-lg bg-[var(--surface-secondary)] p-1 shrink-0"
        >
          {WINDOW_OPTIONS.map((opt) => (
            <button
              key={opt.value}
              type="button"
              role="tab"
              aria-selected={recencyWindow === opt.value}
              onClick={() => setRecencyWindow(opt.value)}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors ${
                recencyWindow === opt.value
                  ? "bg-[var(--color-primary)] text-[var(--color-primary-foreground)]"
                  : "text-themed-muted hover:text-themed"
              }`}
            >
              {opt.label}
            </button>
          ))}
        </div>
      </div>

      {loading ? (
        <SkeletonGrid
          count={4}
          shape="card"
          gridClassName="grid grid-cols-1 lg:grid-cols-2 gap-4"
        />
      ) : error ? (
        <ErrorRetry
          message={error}
          onRetry={() => {
            fetchFormats(selectedNiche);
            fetchRankings(selectedNiche);
          }}
        />
      ) : formats.length === 0 ? (
        <EmptyState
          icon={Layers}
          title={
            selectedNicheName
              ? `No format playbook for ${selectedNicheName} yet`
              : "No formats published yet"
          }
          description="Format breakdowns are written niche by niche. As trends are analysed, proven playbooks land here."
        />
      ) : visibleFormats.length === 0 ? (
        <EmptyState
          icon={Layers}
          title={`No formats trending this ${recencyWindow === "week" ? "week" : "month"}`}
          description="No formats have example videos posted in this window. Switch to “All” to see the full playbook."
        />
      ) : (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          {visibleFormats.map((format) => (
            <TrendingFormatCard
              key={format.id}
              format={format}
              nicheNames={nicheNames}
              trendSignal={signalByName.get(format.name.toLowerCase())}
            />
          ))}
        </div>
      )}
    </section>
  );
}
