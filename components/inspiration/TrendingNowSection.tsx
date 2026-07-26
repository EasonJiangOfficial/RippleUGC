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
  type SelfHealingThumbSource,
} from "@/lib/inspiration/thumbnail-proxy";
import type { ReferenceVideoType } from "@/lib/planner/reference-video";
import { timeAgo } from "@/lib/relative-time";
import { SectionHeader } from "./SectionHeader";
import { EmptyState } from "./EmptyState";
import { SkeletonGrid } from "./SkeletonGrid";
import { ErrorRetry } from "./ErrorRetry";
import { CopyLinkButton } from "./CopyLinkButton";
import { AddToPlannerSlideout } from "./AddToPlannerSlideout";
import { formatCompact } from "./format";

const PAGE_SIZE = 10;

/**
 * Map a trending-feed row's source model to the self-healing thumbnail
 * endpoint's source type. The feed is primarily TrendVideo but pads with
 * PublicCreatorVideos (getTrendingFeed); the thumbnail route resolves the id
 * against the model named by `type`, so a padded row MUST be resolved as
 * PUBLIC_CREATOR_VIDEO or it 404s into a blank tile. Exported for direct test.
 *
 * The return type is the INTERSECTION of the thumbnail-source union and the
 * reference-video enum: the two values this mapper produces are members of
 * both, so the one mapping doubles as the `type` for the reference-video
 * PATCH + transcript hook (AddToPlannerSlideout) without a cast.
 */
export function trendingThumbType(
  source: "TREND_VIDEO" | "PUBLIC_CREATOR",
): SelfHealingThumbSource & ReferenceVideoType {
  return source === "PUBLIC_CREATOR" ? "PUBLIC_CREATOR_VIDEO" : "TREND_VIDEO";
}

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

export interface TrendingItem {
  id: string;
  platform: "INSTAGRAM" | "TIKTOK" | "YOUTUBE";
  creatorHandle: string;
  caption: string | null;
  hook: string | null;
  format: string | null;
  thumbnailUrl: string | null;
  postUrl: string;
  viewCount: number;
  velocity: number;
  trendScore: number;
  direction: "rising" | "played-out" | "steady";
  /**
   * ISO 8601 — when the video was actually POSTED, not when we scraped the
   * row. Null when unknown (never happened in production as of 2026-07-26,
   * but the API stays defensive — see trending-feed.ts). A null MUST render
   * as omitted, never as a scrape date or an epoch-derived "56 years ago".
   */
  postedAt: string | null;
  /**
   * Which model this row came from. The feed is PRIMARILY TrendVideo, but it
   * pads with admin-curated PublicCreatorVideos when the trend corpus is thin
   * (getTrendingFeed). The thumbnail endpoint resolves by source model, so a
   * padded row's id must be looked up in PublicCreatorVideo — NOT TrendVideo —
   * or it 404s into a blank tile (the exact bug when ingest goes stale and the
   * feed is mostly padded).
   */
  source: "TREND_VIDEO" | "PUBLIC_CREATOR";
}

interface TrendingNowSectionProps {
  /** Currently-selected niche id, or null for "All" — owned by the page. */
  selectedNiche: string | null;
  /** Human-readable name of the selected niche, for empty-state copy. */
  selectedNicheName: string | null;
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

  const fetchFeed = useCallback(
    async (nicheId: string | null, recencyDays: number | null) => {
      setLoading(true);
      setError(null);
      try {
        const params = new URLSearchParams();
        if (nicheId) params.set("nicheId", nicheId);
        if (recencyDays != null) params.set("recencyDays", String(recencyDays));
        const qs = params.toString() ? `?${params.toString()}` : "";
        const res = await fetch(`/api/inspiration/trending${qs}`);
        if (!res.ok) throw new Error("Failed to load the trending feed");
        const data = await res.json();
        setItems(data.items ?? []);
      } catch (err) {
        setError(err instanceof Error ? err.message : "Failed to load feed");
      } finally {
        setLoading(false);
      }
    },
    [],
  );

  useEffect(() => {
    fetchFeed(selectedNiche, RECENCY_DAYS[recencyRange]);
    setPage(1);
  }, [fetchFeed, selectedNiche, recencyRange]);

  return (
    <section
      ref={sectionRef}
      className="space-y-5"
      aria-labelledby="trending-now-heading"
    >
      <SectionHeader
        eyebrow="Live feed"
        icon={Flame}
        accent="orange"
        title={
          <>
            Trending <em>now</em>
          </>
        }
        description="The fastest-moving videos from popular creators, ranked by views per hour and weighted for recency."
        meta={
          !loading && !error && items.length > 0 ? (
            <span className="hidden rounded-full surface-secondary px-3 py-1 text-xs font-medium text-themed-muted sm:inline">
              {items.length} videos
            </span>
          ) : undefined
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
                  ? "rounded-full bg-blue-500/10 px-3 py-1 text-blue-600"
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
            fetchFeed(selectedNiche, RECENCY_DAYS[recencyRange])
          }
        />
      ) : items.length === 0 ? (
        <EmptyState
          icon={Flame}
          pulsing
          title={
            selectedNicheName
              ? `No popular-creator trends in ${selectedNicheName} yet`
              : "Still gathering trends"
          }
          description="Trending only shows videos from popular creators. Nothing has landed in this time range yet — try a wider range, or check back as new posts come in."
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
                className="rounded-full surface-secondary p-2 text-themed-muted transition-colors hover:bg-black/[0.04] disabled:cursor-not-allowed disabled:opacity-40 dark:hover:bg-white/[0.06]"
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
                className="rounded-full surface-secondary p-2 text-themed-muted transition-colors hover:bg-black/[0.04] disabled:cursor-not-allowed disabled:opacity-40 dark:hover:bg-white/[0.06]"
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
      <AddToPlannerSlideout
        item={activeItem}
        onClose={() => setActiveItem(null)}
      />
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
          className="inline-flex h-6 w-6 items-center justify-center rounded-full bg-black/60 text-white opacity-0 pointer-events-none backdrop-blur-sm transition-opacity hover:bg-black/80 focus-visible:opacity-100 focus-visible:pointer-events-auto focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600/60 group-hover:opacity-100 group-hover:pointer-events-auto"
        />
      </div>
      {/* The tile opens the in-app add-to-planner slide-out (preview /
          transcribe / draft). Opening the original post moved to the
          slide-out's "Watch on <platform>" link + the copy-link overlay. */}
      <button
        type="button"
        onClick={() => onSelect(item)}
        className="relative block w-full aspect-[9/16] surface-secondary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600/60"
        aria-label={`Preview ${item.hook ?? item.caption ?? "trending video"} by @${item.creatorHandle}`}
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
          <span className="flex items-center gap-0.5 text-[10px] font-semibold text-blue-300">
            <Flame className="h-3 w-3" />
            {formatVelocity(item.velocity)}
          </span>
        </div>
      </button>

      <div className="flex flex-col gap-1.5 p-2.5">
        <div className="flex items-baseline justify-between gap-2">
          <p className="truncate text-xs font-medium text-themed">
            @{item.creatorHandle}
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
