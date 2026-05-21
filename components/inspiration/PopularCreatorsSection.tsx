"use client";

import { useEffect, useState, useCallback } from "react";
import { Star } from "lucide-react";
import { SectionHeader } from "./SectionHeader";
import { EmptyState } from "./EmptyState";
import { SkeletonGrid } from "./SkeletonGrid";
import { ErrorRetry } from "./ErrorRetry";
import {
  PopularCreatorCard,
  type PopularCreatorCardData,
} from "./PopularCreatorCard";

interface PopularCreatorsSectionProps {
  /** Currently-selected niche id, or null for "All" — owned by the page. */
  selectedNiche: string | null;
  /** Human-readable name of the selected niche, for empty-state copy. */
  selectedNicheName: string | null;
}

/**
 * "Popular Creators" section — admin-curated creators worth studying. Niche
 * filtering is driven by the shared niche bar on the page.
 */
export function PopularCreatorsSection({
  selectedNiche,
  selectedNicheName,
}: PopularCreatorsSectionProps) {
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
    <section className="space-y-5" aria-labelledby="popular-creators-heading">
      <SectionHeader
        eyebrow="Curated picks"
        icon={Star}
        accent="amber"
        title={
          <>
            Popular <em>creators</em>
          </>
        }
        description="Hand-picked accounts worth studying — their best videos, grouped by niche."
        meta={
          !loading && !error && creators.length > 0 ? (
            <span className="hidden rounded-full surface-secondary px-3 py-1 text-xs font-medium text-themed-muted sm:inline">
              {creators.length} creators
            </span>
          ) : undefined
        }
      />

      {loading ? (
        <SkeletonGrid
          count={3}
          shape="card"
          gridClassName="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4"
        />
      ) : error ? (
        <ErrorRetry
          message={error}
          onRetry={() => fetchCreators(selectedNiche)}
        />
      ) : creators.length === 0 ? (
        <EmptyState
          icon={Star}
          title={
            selectedNicheName
              ? `No creators picked for ${selectedNicheName} yet`
              : "No creators picked yet"
          }
          description="Our team curates standout creators niche by niche. This list grows as new picks are added — check back soon."
        />
      ) : (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {creators.map((creator) => (
            <PopularCreatorCard key={creator.id} creator={creator} />
          ))}
        </div>
      )}
    </section>
  );
}
