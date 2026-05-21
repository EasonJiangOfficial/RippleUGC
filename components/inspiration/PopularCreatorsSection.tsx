"use client";

import { useEffect, useState, useCallback } from "react";
import { Star, Loader2 } from "lucide-react";
import { NicheFilterChips, type NicheOption } from "./NicheFilterChips";
import {
  PopularCreatorCard,
  type PopularCreatorCardData,
} from "./PopularCreatorCard";

interface PopularCreatorsSectionProps {
  niches: NicheOption[];
}

/**
 * "Popular Creators" section — admin-curated creators filterable by niche.
 */
export function PopularCreatorsSection({ niches }: PopularCreatorsSectionProps) {
  const [selectedNiche, setSelectedNiche] = useState<string | null>(null);
  const [creators, setCreators] = useState<PopularCreatorCardData[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const fetchCreators = useCallback(async (nicheId: string | null) => {
    setLoading(true);
    setError(null);
    try {
      const qs = nicheId ? `?nicheId=${encodeURIComponent(nicheId)}` : "";
      const res = await fetch(`/api/inspiration/popular-creators${qs}`);
      if (!res.ok) throw new Error("Failed to load popular creators");
      const data = await res.json();
      setCreators(data.creators ?? []);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load creators");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchCreators(selectedNiche);
  }, [fetchCreators, selectedNiche]);

  return (
    <section className="space-y-4">
      <div className="flex items-center gap-2">
        <Star className="w-5 h-5 text-amber-400" />
        <h2 className="text-xl font-semibold text-themed">Popular Creators</h2>
      </div>
      <p className="text-sm text-themed/60">
        Hand-picked creators worth studying — browse by niche to find the ones
        in your space.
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
      ) : creators.length === 0 ? (
        <div className="text-center py-12 text-themed/40 text-sm">
          <Star className="w-8 h-8 mx-auto mb-2 opacity-30" />
          <p>No popular creators in this niche yet — check back soon.</p>
        </div>
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
          {creators.map((creator) => (
            <PopularCreatorCard key={creator.id} creator={creator} />
          ))}
        </div>
      )}
    </section>
  );
}
