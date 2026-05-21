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
      <SectionHeader
        eyebrow="Playbook"
        icon={Layers}
        accent="violet"
        title={
          <>
            Trending <em>formats</em>
          </>
        }
        description="Content formats and hooks that are working right now — each with example videos to model."
      />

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
      ) : (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          {formats.map((format) => (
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
