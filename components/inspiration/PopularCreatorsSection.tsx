"use client";

import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/shadcn/select";

import { useEffect, useState, useCallback, useMemo } from "react";
import { Star, ChevronLeft, ChevronRight, Search } from "lucide-react";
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
import {
  DEFAULT_POPULAR_CREATOR_SORT,
  POPULAR_CREATOR_SORTS,
  filterPopularCreators,
  sortPopularCreators,
  type PopularCreatorSortKey,
} from "@/lib/inspiration/popular-creator-sort";

/**
 * Bumped from 10 → 24 (owner follow-up, 2026-07-26): promoting 121
 * externally-sourced creators took the popular-creator count from 43 to
 * 164, and 10/page made that 17 pages of clicking. 24 fills 8 rows of the
 * 3-wide desktop grid per page; paired with the search box + sort control
 * below, finding a specific creator no longer requires paging through most
 * of the list.
 */
const PAGE_SIZE = 24;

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
  // Search + sort — client-side, same reasoning as the pagination below: the
  // API already returned the full curated list for this niche.
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState<PopularCreatorSortKey>(
    DEFAULT_POPULAR_CREATOR_SORT,
  );
  // Client-side pagination — the API returns the full curated list (small,
  // admin-managed) so paging here is cheap.
  const [page, setPage] = useState(1);
  // Tile click → the on-RippleUGC video preview slide-out. Null = closed.
  const [activeVideo, setActiveVideo] = useState<VideoPreviewItem | null>(
    null,
  );

  const filteredCreators = useMemo(
    () => filterPopularCreators(creators, query),
    [creators, query],
  );
  const sortedCreators = useMemo(
    () => sortPopularCreators(filteredCreators, sort),
    [filteredCreators, sort],
  );

  const pageCount = Math.max(1, Math.ceil(sortedCreators.length / PAGE_SIZE));
  // Reset to page 1 whenever the niche filter, search query, or sort changes
  // — a stale page index would otherwise show a mismatched (or entirely
  // out-of-range) slice. Adjusted DURING render (React's documented "adjust
  // state when a prop changes" pattern), not in a useEffect — see
  // TrendingFormatsSection's identical `pageResetFor` comment for why: an
  // effect-based reset lands one commit later, briefly rendering the NEW
  // list at the STALE page index.
  const [pageResetFor, setPageResetFor] = useState({
    creators,
    query,
    sort,
  });
  if (
    pageResetFor.creators !== creators ||
    pageResetFor.query !== query ||
    pageResetFor.sort !== sort
  ) {
    setPageResetFor({ creators, query, sort });
    setPage(1);
  }

  const clampedPage = Math.min(page, pageCount);
  const visibleCreators = useMemo(
    () =>
      sortedCreators.slice(
        (clampedPage - 1) * PAGE_SIZE,
        clampedPage * PAGE_SIZE,
      ),
    [sortedCreators, clampedPage],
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
    setQuery("");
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
          {/* Toolbar — search + sort, same idiom as the admin "All creators"
              hub (lib/inspiration/creator-hub.ts / AllCreatorsSection.tsx),
              scaled down to the fields this public card shape carries. Only
              worth showing once there's more than one page to dig through. */}
          {creators.length > PAGE_SIZE && (
            <div className="flex flex-col gap-3 rounded-[14px] border border-themed surface-card p-3 sm:flex-row sm:items-center">
              <label className="relative flex-1">
                <span className="sr-only">Search popular creators</span>
                <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-themed-dim" />
                <input
                  type="search"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="Search by handle or name…"
                  className="w-full rounded-xl border border-themed surface-secondary py-2 pl-9 pr-3 text-sm text-themed placeholder:text-themed-dim focus:border-[color-mix(in_srgb,var(--focus)_50%,transparent)] focus:outline-none"
                />
              </label>
              <label className="flex items-center gap-2 text-xs text-themed-muted">
                <span className="shrink-0">Sort</span>
                <Select value={sort || "__empty__"} onValueChange={(v) =>
                    setSort(v as PopularCreatorSortKey)}>
                  <SelectTrigger className="rounded-xl border border-themed surface-secondary px-2.5 py-2 text-sm text-themed focus:border-[color-mix(in_srgb,var(--focus)_50%,transparent)] focus:outline-none" aria-label="Sort">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>

                  {POPULAR_CREATOR_SORTS.map((option) => (
                    <SelectItem key={option.key} value={option.key}>
                      {option.label}
                    </SelectItem>
                  ))}
                                  </SelectContent>
                </Select>
              </label>
            </div>
          )}

          {sortedCreators.length === 0 ? (
            <EmptyState
              icon={Search}
              title={`No creators match “${query.trim()}”`}
              description="Try a different handle or name, or clear the search to see the full list."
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
                    disabled={clampedPage === 1}
                    aria-label="Previous page"
                    className="rounded-full surface-secondary p-2 text-themed-muted transition-colors hover:bg-black/[0.04] disabled:cursor-not-allowed disabled:opacity-40 dark:hover:bg-white/[0.06]"
                  >
                    <ChevronLeft className="h-4 w-4" />
                  </button>
                  <span className="text-xs font-medium text-themed-muted tabular-nums">
                    Page {clampedPage} of {pageCount}
                  </span>
                  <button
                    type="button"
                    onClick={() => setPage((p) => Math.min(pageCount, p + 1))}
                    disabled={clampedPage === pageCount}
                    aria-label="Next page"
                    className="rounded-full surface-secondary p-2 text-themed-muted transition-colors hover:bg-black/[0.04] disabled:cursor-not-allowed disabled:opacity-40 dark:hover:bg-white/[0.06]"
                  >
                    <ChevronRight className="h-4 w-4" />
                  </button>
                </div>
              )}
            </>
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
