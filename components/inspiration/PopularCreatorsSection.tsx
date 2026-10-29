"use client";

import { useEffect, useRef, useState, useCallback, useMemo } from "react";
import { Star, ChevronLeft, ChevronRight, Search } from "lucide-react";
import { SectionHeader } from "./SectionHeader";
import { EmptyState } from "@/components/ui/EmptyState";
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
 * Owner, 2026-08-28: *"Load limit on this should be nine"*. Nine fills exactly
 * three rows of the 3-wide desktop grid, so the page never ends on a ragged
 * part-row. The grid is responsive — `grid-cols-1 sm:grid-cols-2
 * lg:grid-cols-3` — so 9 is 3 full rows at >=1024px, 4 full rows + 1 at the
 * 2-wide tablet width, and 9 stacked cards on mobile. Only the desktop case is
 * exact, which is the one the owner was looking at.
 *
 * This supersedes the 2026-07-26 bump to 24, which existed because 164 popular
 * creators at 10/page was a lot of clicking. The search box + sort control
 * below are what make a smaller page workable — finding a specific creator
 * does not depend on the page size.
 */
const PAGE_SIZE = 9;

interface PopularCreatorsSectionProps {
  /** Currently-selected niche id, or null for "All" — owned by the page. */
  selectedNiche: string | null;
  /** Human-readable name of the selected niche, for empty-state copy. */
  selectedNicheName: string | null;
  /**
   * The page's UGC deal filter, or null. Strict: only creators attached to
   * this deal (or its master), and it overrides the niche.
   */
  selectedDeal?: string | null;
  /** Name of the selected UGC deal, for empty-state copy. */
  selectedDealName?: string | null;
}

/**
 * "Popular Creators" section — admin-curated creators worth studying. Niche
 * filtering is driven by the shared niche bar on the page.
 */
export function PopularCreatorsSection({
  selectedNiche,
  selectedNicheName,
  selectedDeal = null,
  selectedDealName = null,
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
  const [activeVideo, setActiveVideo] = useState<VideoPreviewItem | null>(null);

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

  // Only the latest request may write state: switching deal or niche quickly
  // must never let a slower, older answer land last.
  const creatorsSeq = useRef(0);
  const fetchCreators = useCallback(
    async (nicheId: string | null, dealId: string | null = null) => {
      const seq = ++creatorsSeq.current;
      setLoading(true);
      setError(null);
      try {
        // The deal overrides the niche (lib/inspiration/deal-scope.ts).
        const qs = dealId
          ? `?campaignId=${encodeURIComponent(dealId)}`
          : nicheId
            ? `?nicheId=${encodeURIComponent(nicheId)}`
            : "";
        const res = await fetch(`/api/inspiration/popular-creators${qs}`);
        if (!res.ok) throw new Error("Failed to load popular creators");
        const data = await res.json();
        if (seq !== creatorsSeq.current) return;
        setCreators(data.creators ?? []);
      } catch (err) {
        if (seq !== creatorsSeq.current) return;
        setError(
          err instanceof Error ? err.message : "Failed to load creators",
        );
      } finally {
        if (seq === creatorsSeq.current) setLoading(false);
      }
    },
    [],
  );

  useEffect(() => {
    fetchCreators(selectedNiche, selectedDeal);
    setQuery("");
  }, [fetchCreators, selectedNiche, selectedDeal]);

  return (
    <section className="space-y-5" aria-labelledby="popular-creators-heading">
      {/* Owner, 2026-08 ("same with this remove the mini text and the counter
          of creators"): no eyebrow and no "N creators" pill.
          ⛔ AND NO `description` since 2026-08-31 — screenshotted, captioned
          *"remove this subtext"*. The heading carries it; the cards, skeleton
          or <EmptyState> below always fill the block. Do not put one back. */}
      <SectionHeader
        icon={Star}
        accent="amber"
        title={
          <>
            Popular <em>creators</em>
          </>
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
          onRetry={() => fetchCreators(selectedNiche, selectedDeal)}
        />
      ) : creators.length === 0 ? (
        <EmptyState
          icon={Star}
          title={
            selectedDeal
              ? `No creators picked for ${selectedDealName ?? "this UGC deal"} yet`
              : selectedNicheName
                ? `No creators picked for ${selectedNicheName} yet`
                : "No creators picked yet"
          }
          // Under a deal the title alone names it: the niche copy would
          // misdescribe a deal's list.
          description={
            selectedDeal
              ? undefined
              : "Our team curates standout creators niche by niche. This list grows as new picks are added. Check back soon."
          }
        />
      ) : (
        <>
          {/* Toolbar — search + sort, same idiom as the admin "All creators"
              hub (lib/inspiration/creator-hub.ts / AllCreatorsSection.tsx),
              scaled down to the fields this public card shape carries. Only
              worth showing once there's more than one page to dig through. */}
          {creators.length > PAGE_SIZE && (
            <div className="flex flex-col gap-3 rounded-xl border border-themed surface-card p-3 sm:flex-row sm:items-center">
              <label className="relative flex-1">
                <span className="sr-only">Search popular creators</span>
                <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-themed-dim" />
                <input
                  type="search"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="Search by handle or name…"
                  className="w-full rounded-xl border border-themed surface-secondary py-2 pl-9 pr-3 text-sm text-themed placeholder:text-themed-dim focus:border-[var(--color-primary)] focus:outline-none"
                />
              </label>
              <label className="flex items-center gap-2 text-xs text-themed-muted">
                <span className="shrink-0">Sort</span>
                <select
                  aria-label="Sort"
                  value={sort}
                  onChange={(e) =>
                    setSort(e.target.value as PopularCreatorSortKey)
                  }
                  title={
                    POPULAR_CREATOR_SORTS.find((s) => s.key === sort)?.hint
                  }
                  className="rounded-xl border border-themed surface-secondary px-2.5 py-2 text-sm text-themed focus:border-[var(--color-primary)] focus:outline-none"
                >
                  {POPULAR_CREATOR_SORTS.map((option) => (
                    <option key={option.key} value={option.key}>
                      {option.label}
                    </option>
                  ))}
                </select>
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
                    className="rounded-full surface-secondary p-2 text-themed-muted transition-colors hover:bg-[var(--surface-hover)] disabled:cursor-not-allowed disabled:opacity-40"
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
                    className="rounded-full surface-secondary p-2 text-themed-muted transition-colors hover:bg-[var(--surface-hover)] disabled:cursor-not-allowed disabled:opacity-40"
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
