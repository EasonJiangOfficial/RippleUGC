"use client";

import { useEffect, useRef, useState, useCallback, useMemo } from "react";
import {
  Flame,
  Eye,
  Play,
  Instagram,
  TrendingUp,
  TrendingDown,
  ChevronLeft,
  ChevronRight,
} from "lucide-react";
import { GlassCard } from "@/components/ui/GlassCard";
import { Badge } from "@/components/ui/Badge";
import { TikTokIcon } from "@/components/ui/PlatformIcon";
import {
  loadedTerminalThumbPixel,
  selfHealingThumbUrl,
} from "@/lib/inspiration/thumbnail-proxy";
import { timeAgo } from "@/lib/relative-time";
import { SectionHeader } from "./SectionHeader";
import { EmptyState } from "@/components/ui/EmptyState";
import { SkeletonGrid } from "./SkeletonGrid";
import { ErrorRetry } from "./ErrorRetry";
import { CopyLinkButton } from "./CopyLinkButton";
import { AddToPlannerSlideout } from "./AddToPlannerSlideout";
import { formatCompact } from "./format";
// Leaf module — see its header: this indirection is what breaks the
// TrendingNowSection ⇄ AddToPlannerSlideout import cycle (TDZ crash).
import { trendingThumbType, type TrendingItem } from "./trending-item";
import { formatHandle } from "@/lib/platform-display";
import { INSPIRATION_VIDEO_PARAM } from "@/lib/inspiration/deep-link";

/**
 * Owner, 2026-08-28: *"make the load limit for this section on the inspo page
 * 8 vids"*. This constant is the ONLY thing that decides how many tiles the
 * section shows at a time — `/api/inspiration/trending` returns the whole
 * velocity-ranked feed (capped server-side, default 24) and paging is done
 * here, so the number is not enforced twice. It also matches the skeleton
 * grid's `count={8}`, so the loading state is now the same size as the feed.
 */
const PAGE_SIZE = 8;

type RecencyRange = "daily" | "weekly" | "all";
const RECENCY_OPTIONS: ReadonlyArray<{ id: RecencyRange; label: string }> = [
  { id: "daily", label: "Daily" },
  { id: "weekly", label: "Weekly" },
  { id: "all", label: "All" },
];
const RECENCY_DAYS: Record<RecencyRange, number | null> = {
  daily: 1,
  weekly: 7,
  all: null,
};

interface TrendingNowSectionProps {
  /** Currently-selected niche id, or null for "All" — owned by the page. */
  selectedNiche: string | null;
  /** `?video=<id>` from the URL: open the slide-out on this video on load. */
  deepLinkVideoId?: string | null;
  /** Human-readable name of the selected niche, for empty-state copy. */
  selectedNicheName: string | null;
  /** The page's UGC deal filter, or null. Overrides the niche when set. */
  selectedDeal?: string | null;
  /** Name of the selected UGC deal, for empty-state copy. */
  selectedDealName?: string | null;
}

/**
 * "Trending Now" — velocity-ranked feed of videos from POPULAR CREATORS ONLY
 * (owner ruling, 2026-07-26). The server unions two pools, both gated on
 * current popularity: the ingested `TrendVideo` corpus (handle-matched back
 * onto `PublicCreator`) and popular creators' own `PublicCreatorVideo` rows.
 * See lib/inspiration/trending-feed.ts. Niche filtering is driven by the
 * shared niche bar on the page.
 */
export function TrendingNowSection({
  selectedNiche,
  selectedNicheName,
  deepLinkVideoId = null,
  selectedDeal = null,
  selectedDealName = null,
}: TrendingNowSectionProps) {
  const [items, setItems] = useState<TrendingItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  // Client-side pagination — the trending API returns the velocity-ranked
  // feed in full (capped server-side) so paging here is cheap and avoids
  // round-trips when flipping between pages. Reset to page 1 whenever the
  // niche filter changes (different list → starting position no longer
  // meaningful).
  const [page, setPage] = useState(1);
  // Time-range filter — defaults to "weekly". "all" omits recencyDays so the
  // server applies its default lookback window.
  const [recencyRange, setRecencyRange] = useState<RecencyRange>("weekly");
  // Tile click → the add-to-planner slide-out (preview / transcribe / create
  // a draft post with this video as the reference). Null = closed.
  const [activeItem, setActiveItem] = useState<TrendingItem | null>(null);
  const pageCount = Math.max(1, Math.ceil(items.length / PAGE_SIZE));
  const visibleItems = useMemo(
    () => items.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE),
    [items, page],
  );

  const sectionRef = useRef<HTMLElement>(null);
  // Change page AND bring the section's top into view. Pagination is
  // client-side, so a shorter last page makes the grid (and the whole
  // document) shrink — the viewport then ends up showing the section BELOW,
  // which reads as "it scrolled down." Anchoring to the section top on every
  // page change shows the new page from the top deterministically.
  const goToPage = useCallback((updater: (p: number) => number) => {
    setPage(updater);
    sectionRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
  }, []);

  // Only the latest request may write state: switching deal, niche or range
  // quickly must never let a slower, older answer land last.
  const feedSeq = useRef(0);
  const fetchFeed = useCallback(
    async (
      nicheId: string | null,
      recencyDays: number | null,
      dealId: string | null = null,
    ) => {
      const seq = ++feedSeq.current;
      setLoading(true);
      setError(null);
      try {
        const params = new URLSearchParams();
        // The deal overrides the niche (lib/inspiration/deal-scope.ts).
        if (dealId) params.set("campaignId", dealId);
        else if (nicheId) params.set("nicheId", nicheId);
        if (recencyDays != null) params.set("recencyDays", String(recencyDays));
        const qs = params.toString() ? `?${params.toString()}` : "";
        const res = await fetch(`/api/inspiration/trending${qs}`);
        if (!res.ok) throw new Error("Failed to load the trending feed");
        const data = await res.json();
        if (seq !== feedSeq.current) return;
        setItems(data.items ?? []);
      } catch (err) {
        if (seq !== feedSeq.current) return;
        setError(err instanceof Error ? err.message : "Failed to load feed");
      } finally {
        if (seq === feedSeq.current) setLoading(false);
      }
    },
    [],
  );

  useEffect(() => {
    fetchFeed(selectedNiche, RECENCY_DAYS[recencyRange], selectedDeal);
    setPage(1);
  }, [fetchFeed, selectedNiche, recencyRange, selectedDeal]);

  // Deep link (`/inspiration?video=<id>`, lib/inspiration/deep-link.ts — the
  // Discord trending drop posts it): open the slide-out on that video. Fetched
  // by id, so it opens even when the video is not on the grid's first page.
  // An unknown or removed id drops the param and leaves the plain library.
  useEffect(() => {
    if (!deepLinkVideoId) return;
    let cancelled = false;
    fetch(`/api/inspiration/trending/${encodeURIComponent(deepLinkVideoId)}`)
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (cancelled) return;
        if (data?.item) setActiveItem(data.item as TrendingItem);
        else clearDeepLinkParam();
      })
      .catch(() => {
        if (!cancelled) clearDeepLinkParam();
      });
    return () => {
      cancelled = true;
    };
  }, [deepLinkVideoId]);

  const closeSlideout = useCallback(() => {
    setActiveItem(null);
    clearDeepLinkParam();
  }, []);

  return (
    <section
      ref={sectionRef}
      className="space-y-5"
      aria-labelledby="trending-now-heading"
    >
      {/* Owner, 2026-08 ("remove live feed and video counter"): no eyebrow and
          no "N videos" pill.
          ⛔ AND NO `description` since 2026-08-31 — the owner screenshotted this
          block captioned *"remove this subtext"*. The heading carries it. The
          grid / skeleton / <EmptyState> below always fills the block, so the
          heading is never left over blank space. Do not put one back. */}
      <SectionHeader
        icon={Flame}
        accent="orange"
        title={
          <>
            Trending <em>now</em>
          </>
        }
      />

      <div
        role="tablist"
        aria-label="Time range"
        className="flex items-center gap-1 rounded-full surface-secondary p-1 text-xs font-medium w-fit"
      >
        {RECENCY_OPTIONS.map((opt) => {
          const active = opt.id === recencyRange;
          return (
            <button
              key={opt.id}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => setRecencyRange(opt.id)}
              className={
                active
                  ? "rounded-full bg-[color-mix(in_srgb,var(--color-primary)_14%,transparent)] px-3 py-1 text-[var(--link)]"
                  : "rounded-full px-3 py-1 text-themed-muted transition-colors hover:text-themed"
              }
            >
              {opt.label}
            </button>
          );
        })}
      </div>

      {loading ? (
        <SkeletonGrid count={8} shape="9/16" />
      ) : error ? (
        <ErrorRetry
          message={error}
          onRetry={() =>
            fetchFeed(selectedNiche, RECENCY_DAYS[recencyRange], selectedDeal)
          }
        />
      ) : items.length === 0 ? (
        <EmptyState
          icon={Flame}
          title={
            selectedDeal
              ? `No popular-creator trends in ${selectedDealName ?? "this UGC deal"} yet`
              : selectedNicheName
                ? `No popular-creator trends in ${selectedNicheName} yet`
                : "Still gathering trends"
          }
          // Under a deal the title alone names it: the niche copy would
          // misdescribe a deal's list.
          description={
            selectedDeal
              ? undefined
              : "Trending only shows videos from popular creators. Nothing has landed in this time range yet. Try a wider range, or check back as new posts come in."
          }
        />
      ) : (
        <>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
            {visibleItems.map((item, i) => (
              <TrendingVideoCard
                key={item.id}
                item={item}
                rank={(page - 1) * PAGE_SIZE + i + 1}
                onSelect={setActiveItem}
              />
            ))}
          </div>
          {pageCount > 1 && (
            <div className="mt-6 flex items-center justify-center gap-3">
              <button
                type="button"
                onClick={() => goToPage((p) => Math.max(1, p - 1))}
                disabled={page === 1}
                aria-label="Previous page"
                className="rounded-full surface-secondary p-2 text-themed-muted transition-colors hover:bg-[var(--surface-hover)] disabled:cursor-not-allowed disabled:opacity-40"
              >
                <ChevronLeft className="h-4 w-4" />
              </button>
              <span className="text-xs font-medium text-themed-muted tabular-nums">
                Page {page} of {pageCount}
              </span>
              <button
                type="button"
                onClick={() => goToPage((p) => Math.min(pageCount, p + 1))}
                disabled={page === pageCount}
                aria-label="Next page"
                className="rounded-full surface-secondary p-2 text-themed-muted transition-colors hover:bg-[var(--surface-hover)] disabled:cursor-not-allowed disabled:opacity-40"
              >
                <ChevronRight className="h-4 w-4" />
              </button>
            </div>
          )}
        </>
      )}

      {/* Tile click → preview / transcribe / add-to-planner slide-out.
          Portalled to document.body by SlideoutPanel, so placement here is
          purely logical. */}
      <AddToPlannerSlideout item={activeItem} onClose={closeSlideout} />
    </section>
  );
}

/** Velocity in views/hour, abbreviated. */
function formatVelocity(v: number): string {
  return `${formatCompact(v)}/hr`;
}

/** A single video tile in the Trending Now grid. */
function TrendingVideoCard({
  item,
  rank,
  onSelect,
}: {
  item: TrendingItem;
  rank: number;
  /** Tile click → open the add-to-planner slide-out for this video. */
  onSelect: (item: TrendingItem) => void;
}) {
  const [broken, setBroken] = useState(false);
  // Signed IG/TikTok CDN URLs expire — route through the SELF-HEALING
  // /api/thumbnail so an expired URL is recovered + mirrored durably instead of
  // 410ing through the byte-forwarding proxy. CRITICAL: resolve by the row's
  // OWN source model (see trendingThumbType) — a padded PublicCreatorVideo id
  // looked up in TrendVideo 404s into a blank tile.
  const proxied = selfHealingThumbUrl(
    item.id,
    trendingThumbType(item.source),
    item.thumbnailUrl,
  );
  return (
    <GlassCard className="group relative flex flex-col overflow-hidden !p-0">
      {/* Copy-link sits OUTSIDE the tile button (a <button> can't nest inside
          another <button>), absolutely positioned over the thumbnail. Reveals
          on card hover/focus. */}
      <div className="absolute right-1.5 top-1.5 z-10">
        <CopyLinkButton
          postUrl={item.postUrl}
          platform={item.platform}
          className="inline-flex h-6 w-6 items-center justify-center rounded-full bg-black/60 text-white opacity-0 pointer-events-none backdrop-blur-sm transition-opacity hover:bg-black/80 focus-visible:opacity-100 focus-visible:pointer-events-auto focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-primary)] group-hover:opacity-100 group-hover:pointer-events-auto"
        />
      </div>
      {/* The tile opens the in-app add-to-planner slide-out (preview /
          transcribe / draft). Opening the original post moved to the
          slide-out's "Watch on <platform>" link + the copy-link overlay. */}
      <button
        type="button"
        onClick={() => onSelect(item)}
        className="relative block w-full aspect-[9/16] surface-secondary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-primary)]"
        aria-label={`Preview ${item.hook ?? item.caption ?? "trending video"} by ${formatHandle(item.creatorHandle)}`}
      >
        {proxied && !broken ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={proxied}
            alt={item.hook ?? item.caption ?? "Trending video"}
            loading="lazy"
            decoding="async"
            onError={() => setBroken(true)}
            // /api/thumbnail answers terminal failure with 200 + a 1×1 GIF
            // (never a broken-image glyph), so onError can't catch it — detect
            // the placeholder pixel and flip to the icon fallback.
            onLoad={(e) => {
              if (loadedTerminalThumbPixel(e.currentTarget)) setBroken(true);
            }}
            className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-[1.04]"
          />
        ) : (
          <div className="flex h-full w-full items-center justify-center text-themed-dim">
            <Play className="h-6 w-6" />
          </div>
        )}

        {/* Rank badge */}
        <div className="absolute left-1.5 top-1.5 flex h-6 w-6 items-center justify-center rounded-full bg-black/70 text-xs font-bold text-white backdrop-blur-sm">
          {rank}
        </div>
        {/* Platform icon (copy-link button is a sibling overlay, above) */}
        <div className="absolute right-1.5 top-1.5">
          {item.platform === "TIKTOK" ? (
            <TikTokIcon className="h-4 w-4 text-white drop-shadow opacity-100 transition-opacity group-hover:opacity-0" />
          ) : (
            <Instagram className="h-4 w-4 text-white drop-shadow opacity-100 transition-opacity group-hover:opacity-0" />
          )}
        </div>
        {/* Velocity overlay */}
        <div className="absolute inset-x-0 bottom-0 flex items-center justify-between bg-gradient-to-t from-black/80 to-transparent px-1.5 py-1.5">
          <span className="flex items-center gap-0.5 text-[10px] font-medium text-white">
            <Eye className="h-3 w-3" />
            {formatCompact(item.viewCount)}
          </span>
          {/* On the from-black/80 scrim, NOT on a page surface: --link is
              #1350d6 in light mode, which is a dark blue on a dark plate.
              White is the only value that reads on both. */}
          <span className="flex items-center gap-0.5 text-[10px] font-semibold text-white">
            <Flame className="h-3 w-3" />
            {formatVelocity(item.velocity)}
          </span>
        </div>
      </button>

      <div className="flex flex-col gap-1.5 p-2.5">
        <div className="flex items-baseline justify-between gap-2">
          <p className="truncate text-xs font-medium text-themed">
            {formatHandle(item.creatorHandle)}
          </p>
          {/* Posted date, not scrape date — omitted entirely when unknown
              rather than showing a misleading or epoch-derived age. */}
          {item.postedAt && timeAgo(item.postedAt) && (
            <span className="shrink-0 text-[10px] text-themed-dim">
              {timeAgo(item.postedAt)}
            </span>
          )}
        </div>
        {item.hook && (
          <p className="line-clamp-2 text-[11px] leading-snug text-themed-muted">
            {item.hook}
          </p>
        )}
        <div className="flex flex-wrap items-center gap-1.5">
          {item.format && (
            <Badge variant="glass" className="!px-2 !py-0 !text-[10px]">
              {item.format}
            </Badge>
          )}
          {item.direction === "rising" && (
            <Badge variant="success" className="!px-2 !py-0 !text-[10px]">
              <TrendingUp className="mr-0.5 h-3 w-3" />
              Rising
            </Badge>
          )}
          {item.direction === "played-out" && (
            <Badge variant="warning" className="!px-2 !py-0 !text-[10px]">
              <TrendingDown className="mr-0.5 h-3 w-3" />
              Cooling
            </Badge>
          )}
        </div>
      </div>
    </GlassCard>
  );
}

/**
 * Drop `?video=` from the address bar with replaceState: closing the deep-linked
 * slide-out must not leave a URL that reopens it on reload, and must not add a
 * history entry (Back still leaves the page, as it would have before).
 */
function clearDeepLinkParam() {
  const url = new URL(window.location.href);
  if (!url.searchParams.has(INSPIRATION_VIDEO_PARAM)) return;
  url.searchParams.delete(INSPIRATION_VIDEO_PARAM);
  window.history.replaceState(
    null,
    "",
    `${url.pathname}${url.search}${url.hash}`,
  );
}
