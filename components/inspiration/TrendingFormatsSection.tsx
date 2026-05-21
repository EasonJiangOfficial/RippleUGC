"use client";

import { useEffect, useState, useCallback, useMemo } from "react";
import { TrendingUp, Loader2 } from "lucide-react";
import { NicheFilterChips, type NicheOption } from "./NicheFilterChips";
import {
  TrendingFormatCard,
  type TrendingFormatCardData,
  type FormatTrendSignal,
} from "./TrendingFormatCard";

interface TrendingFormatsSectionProps {
  niches: NicheOption[];
}

interface FormatRanking {
  format: string;
  videoCount: number;
  meanTrendScore: number;
  topVideoDirection: "rising" | "played-out" | "steady";
}

/**
 * "Trending Formats" section — admin-authored formats filterable by niche.
 */
export function TrendingFormatsSection({ niches }: TrendingFormatsSectionProps) {
  const [selectedNiche, setSelectedNiche] = useState<string | null>(null);
  const [formats, setFormats] = useState<TrendingFormatCardData[]>([]);
  const [rankings, setRankings] = useState<FormatRanking[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const nicheNames = useMemo(() => {
    const map: Record<string, string> = {};
    for (const n of niches) map[n.id] = n.name;
    return map;
  }, [niches]);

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
    <section className="space-y-4">
      <div className="flex items-center gap-2">
        <TrendingUp className="w-5 h-5 text-amber-400" />
        <h2 className="text-xl font-semibold text-themed">Trending Formats</h2>
      </div>
      <p className="text-sm text-themed/60">
        Content formats and hooks that are working right now — with example
        videos to model.
      </p>

      {niches.length > 0 && (
        <NicheFilterChips
          niches={niches}
          selectedId={selectedNiche}
          onSelect={setSelectedNiche}
        />
      )}

      {loading ? (
        <div className="flex items-center justify-center py-12">
          <Loader2 className="w-6 h-6 animate-spin text-themed/40" />
        </div>
      ) : error ? (
        <p className="text-sm text-red-400 py-6">{error}</p>
      ) : formats.length === 0 ? (
        <div className="text-center py-12 text-themed/40 text-sm">
          <TrendingUp className="w-8 h-8 mx-auto mb-2 opacity-30" />
          <p>No trending formats in this niche yet — check back soon.</p>
        </div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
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
