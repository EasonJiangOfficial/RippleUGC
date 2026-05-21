"use client";

import { useEffect, useState, useCallback, useMemo } from "react";
import { TrendingUp, Loader2 } from "lucide-react";
import { NicheFilterChips, type NicheOption } from "./NicheFilterChips";
import {
  TrendingFormatCard,
  type TrendingFormatCardData,
} from "./TrendingFormatCard";

interface TrendingFormatsSectionProps {
  niches: NicheOption[];
}

/**
 * "Trending Formats" section — admin-authored formats filterable by niche.
 */
export function TrendingFormatsSection({ niches }: TrendingFormatsSectionProps) {
  const [selectedNiche, setSelectedNiche] = useState<string | null>(null);
  const [formats, setFormats] = useState<TrendingFormatCardData[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const nicheNames = useMemo(() => {
    const map: Record<string, string> = {};
    for (const n of niches) map[n.id] = n.name;
    return map;
  }, [niches]);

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

  useEffect(() => {
    fetchFormats(selectedNiche);
  }, [fetchFormats, selectedNiche]);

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
            />
          ))}
        </div>
      )}
    </section>
  );
}
