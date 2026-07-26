"use client";

import { useEffect, useState, useCallback, useMemo } from "react";
import { Star, ChevronLeft, ChevronRight } from "lucide-react";
import { SectionHeader } from "./SectionHeader";
import { EmptyState } from "./EmptyState";
import { SkeletonGrid } from "./SkeletonGrid";
import { ErrorRetry } from "./ErrorRetry";
import {
  PopularCreatorCard,
  type PopularCreatorCardData,
} from "./PopularCreatorCard";
import {
  VideoPreviewSlideout,
  type VideoPreviewItem,
} from "./VideoPreviewSlideout";

const PAGE_SIZE = 10;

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
  // Client-side pagination — the API returns the full curated list (small,
  // admin-managed) so paging here is cheap. Reset to page 1 whenever the
  // niche filter changes (different list → starting position no longer
  // meaningful).
  const [page, setPage] = useState(1);
  // Tile click → the on-RippleUGC video preview slide-out. Null = closed.
  const [activeVideo, setActiveVideo] = useState<VideoPreviewItem | null>(
    null,
  );
  const pageCount = Math.max(1, Math.ceil(creators.length / PAGE_SIZE));
  const visibleCreators = useMemo(
    () => creators.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE),
    [creators, page],
  );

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
    setPage(1);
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
        description="Hand-picked accounts worth studying: their best videos, grouped by niche."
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
          description="Our team curates standout creators niche by niche. This list grows as new picks are added. Check back soon."
        />
      ) : (
        <>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {visibleCreators.map((creator) => (
              <PopularCreatorCard
                key={creator.id}
                creator={creator}
                onOpenVideo={setActiveVideo}
              />
            ))}
          </div>
          {pageCount > 1 && (
            <div className="mt-6 flex items-center justify-center gap-3">
              <button
                type="button"
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                disabled={page === 1}
                aria-label="Previous page"
                className="rounded-full surface-secondary p-2 text-themed-muted transition-colors hover:bg-black/[0.04] disabled:cursor-not-allowed disabled:opacity-40 dark:hover:bg-white/[0.06]"
              >
                <ChevronLeft className="h-4 w-4" />
              </button>
              <span className="text-xs font-medium text-themed-muted tabular-nums">
                Page {page} of {pageCount}
              </span>
              <button
                type="button"
                onClick={() => setPage((p) => Math.min(pageCount, p + 1))}
                disabled={page === pageCount}
                aria-label="Next page"
                className="rounded-full surface-secondary p-2 text-themed-muted transition-colors hover:bg-black/[0.04] disabled:cursor-not-allowed disabled:opacity-40 dark:hover:bg-white/[0.06]"
              >
                <ChevronRight className="h-4 w-4" />
              </button>
            </div>
          )}
        </>
      )}

      {/* Tile click → on-RippleUGC video preview slide-out. Portalled to
          document.body by SlideoutPanel, so placement here is purely
          logical. */}
      <VideoPreviewSlideout
        item={activeVideo}
        onClose={() => setActiveVideo(null)}
      />
    </section>
  );
}
