"use client";
import { RippleLoader } from "@/components/shadcn/ripple-loader";

/**
 * BrandTopVideosSection — the brand dashboard's interactive Top-Videos card,
 * extracted from app/community/dashboard/charts/ContentSection.tsx so the
 * brand page can render it SIDE-BY-SIDE with TopCreatorsSection (owner: "put
 * top creators and top videos in the same row, cut their block width in half
 * and make the rows smaller") — the rows here are the COMPACT variant for the
 * half-width column. The community dashboard keeps its static thumbnail grid
 * inside ContentSection; this card is brand-only.
 *
 * Behavior: Day/Week/Month/All/Custom range tabs, custom date picker,
 * monotonic request-id guards, seed reconciliation on parent refetch. ADDED
 * (owner: "allow sort by views and also by time period"): a "Views ↓ /
 * Newest ↓" sort toggle — `recent` re-orders the SAME de-duped list by
 * postedAt desc server-side; `views` keeps the original ranking
 * byte-identical.
 *
 * PAGINATION (owner 2026-07-21): the footer is PAGE-BASED — Prev/Next with a
 * "1–5 of N" indicator over the same server offset/nextOffset cursor — the
 * old "Show more" append-expand is gone (generic UX correction, all three
 * dashboards).
 *
 * CONTROLLED RANGE (owner 2026-07-21, creator dashboard): `controlledRange`
 * hands the range window to the PARENT — the card hides its own range tabs +
 * custom picker and refetches whenever the prop window changes (the creator
 * /dashboard page-level 1d/1w/2w/1m/All/Custom selector drives it). The
 * brand/community dashboards omit the prop and keep their card-level tabs
 * exactly as before. The sort toggle stays card-owned in both modes.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { ExternalLink, Film, ImageOff } from "lucide-react";
import {
  CampaignFilterSelect,
  CustomRangePicker,
  SegmentedTabs,
} from "@/components/dashboard/RangeControls";
import {
  getPlatformProfileUrl,
  getPlatformVideoUrl,
  formatHandle,
} from "@/lib/platform-display";
import { PostThumbnail } from "@/components/posts/PostThumbnail";
import type {
  DashboardCampaignOption,
  TopVideo,
  TopVideosPage,
  TopVideosRange,
  TopVideosSort,
  DashboardPlatform,
} from "@/lib/community/dashboard-types";
import {
  TikTokIcon,
  InstagramIcon,
  YouTubeIcon,
  FacebookIcon,
} from "@/components/ui/PlatformIcon";
import { timeAgo } from "@/lib/relative-time";
import {
  ChartCard,
  ChartEmpty,
  fmtCompact,
  PLATFORM_LABELS,
} from "@/app/community/dashboard/charts/chart-kit";
import { formatViewCount } from "@/lib/format-views";

/**
 * Fetch one page of top videos for the brand Top-Videos controls. The PARENT owns
 * the network call (it knows the brand endpoint); the card only drives the
 * range tabs / custom picker / Prev-Next pager and renders the returned page.
 * Omitted on the community dashboard → the static (top-N) grid renders, unchanged.
 */
export type FetchTopVideos = (args: {
  range: TopVideosRange;
  start?: string;
  end?: string;
  offset: number;
  /** Order of the de-duped list — "views" (default ranking) or "recent". */
  sort: TopVideosSort;
  /** Optional single-campaign filter (`?campaignId=`). Omit / undefined = all. */
  campaignId?: string;
}) => Promise<TopVideosPage>;

/** Range-tab presets, in display order. `custom` reveals the date-range picker. */
const RANGE_TABS: ReadonlyArray<{ value: TopVideosRange; label: string }> = [
  { value: "day", label: "Day" },
  { value: "week", label: "Week" },
  { value: "month", label: "Month" },
  { value: "all", label: "All time" },
  { value: "custom", label: "Custom" },
];

interface RangeTabsProps {
  value: TopVideosRange;
  onChange: (r: TopVideosRange) => void;
  disabled?: boolean;
}

/**
 * Segmented Day/Week/Month/All/Custom control — the shared
 * {@link SegmentedTabs} (extracted from this file's original markup, DOM
 * unchanged) under this card's aria-label.
 */
function RangeTabs({ value, onChange, disabled }: RangeTabsProps) {
  return (
    <SegmentedTabs
      options={RANGE_TABS}
      value={value}
      onChange={onChange}
      ariaLabel="Top videos range"
      disabled={disabled}
    />
  );
}

/** Sort presets, in display order. `views` is the default ranked order. */
const SORT_TABS: ReadonlyArray<{ value: TopVideosSort; label: string }> = [
  { value: "views", label: "Views ↓" },
  { value: "recent", label: "Newest ↓" },
];

interface SortTabsProps {
  value: TopVideosSort;
  onChange: (s: TopVideosSort) => void;
  disabled?: boolean;
}

/**
 * Segmented "Views ↓ / Newest ↓" control — the shared {@link SegmentedTabs}
 * in its button-disabling variant (the original SortTabs DOM, unchanged).
 */
function SortTabs({ value, onChange, disabled }: SortTabsProps) {
  return (
    <SegmentedTabs
      options={SORT_TABS}
      value={value}
      onChange={onChange}
      ariaLabel="Top videos sort"
      disabled={disabled}
      disableButtons
    />
  );
}

/**
 * PARENT-owned range window for the card (creator dashboard). `start`/`end`
 * are read only when `range === "custom"` and may be YYYY-MM-DD or full ISO
 * timestamps (the endpoints accept both).
 */
export interface ControlledTopVideosRange {
  range: TopVideosRange;
  start?: string;
  end?: string;
}

export interface BrandTopVideosProps {
  /** First page baked into the dashboard payload (top-N of the mount-time
   * range window), shown until a tab/refetch replaces it — avoids a blank
   * flash on mount. */
  initialVideos: readonly TopVideo[];
  fetchTopVideos: FetchTopVideos;
  /**
   * PAGE-CONTROLLED range (creator dashboard): when set, the card hides its
   * own range tabs + custom picker and follows THIS window instead — a prop
   * change refetches page 0. The parent contracts that `initialVideos` is
   * page 0 of the window it passes at mount/seed time. Omitted
   * (brand/community dashboards) → the card keeps its own tabs, unchanged.
   */
  controlledRange?: ControlledTopVideosRange;
  /** Subtitle scope phrase shown before the first total lands. Defaults to the
   *  brand copy; the community dashboard passes "across the community". */
  scopeLabel?: string;
  /**
   * Self-heal endpoint builder for a row's thumbnail, keyed by the
   * PlatformPost ROW id (`TopVideo.postId`). The BRAND dashboard passes its
   * lens-scoped route (/api/brand/posts/[id]/thumbnail); surfaces without a
   * heal route (community dashboard) omit it — broken thumbnails then fall
   * straight to the placeholder instead of looping.
   */
  thumbnailHealUrl?: (postId: string) => string;
  /**
   * Campaigns available for the campaign filter dropdown. Empty / omitted →
   * the control is hidden (dashboards with a single unnamed campaign, etc.).
   */
  campaignOptions?: readonly DashboardCampaignOption[];
}

/**
 * Client page size — mirrors the server default (`TOP_VIDEOS_DEFAULT_LIMIT`
 * in lib/community/dashboard/content.ts; that module is server-only —
 * importing it here would drag prisma into the client bundle). The fetchers
 * don't send a `limit`, so every server page is exactly this size; "Prev"
 * steps back by it.
 */
const PAGE_SIZE = 5;

/**
 * Stable empty seed for callers that don't bake any TopVideo-shaped payload
 * server-side (the creator-detail pages — this card's page fetcher does all
 * the real loading there; `initialVideos` is just the mount-time seed
 * optimization). Passing a fresh `[]` LITERAL instead would hand the
 * seed-reconcile effect below a new reference on every unrelated parent
 * re-render — indistinguishable, by the identity check it deliberately uses
 * (see that effect's comment), from a genuine new parent payload — and the
 * effect would blank the already-loaded grid, cancel any in-flight load, and
 * reset the sort/campaign filter, with nothing left to trigger a refetch.
 * Sharing this one reference keeps the seed identity-stable across
 * re-renders so the reconcile effect only fires when a caller hands down an
 * actual new (non-empty) payload.
 */
export const EMPTY_TOP_VIDEOS: readonly TopVideo[] = [];

/**
 * BRAND Top-Videos card with Day/Week/Month/All/Custom range tabs, a custom
 * date-range picker, and Prev/Next PAGE pagination ("1–5 of N") over the
 * server offset/nextOffset cursor. Owns its own state; the parent only
 * supplies the page fetcher (and, on the creator dashboard, the controlled
 * range window). A monotonic request id guards against a slow earlier page
 * resolving after a newer one (rapid tab/page toggling).
 */
export function BrandTopVideos({
  initialVideos,
  fetchTopVideos,
  controlledRange,
  scopeLabel = "on your UGC deal",
  thumbnailHealUrl,
  campaignOptions = [],
}: BrandTopVideosProps) {
  const [internalRange, setInternalRange] = useState<TopVideosRange>("all");
  const [sort, setSort] = useState<TopVideosSort>("views");
  // "" = all campaigns. Card-owned so each instance filters independently.
  const [campaignId, setCampaignId] = useState("");
  const [internalStart, setInternalStart] = useState("");
  const [internalEnd, setInternalEnd] = useState("");
  // Controlled mode: the PARENT owns the range window (page-level selector);
  // the internal tab/picker state is bypassed and the controls are hidden.
  const isRangeControlled = controlledRange !== undefined;
  const range = isRangeControlled ? controlledRange.range : internalRange;
  const customStart = isRangeControlled
    ? controlledRange.start ?? ""
    : internalStart;
  const customEnd = isRangeControlled ? controlledRange.end ?? "" : internalEnd;
  const [videos, setVideos] = useState<TopVideo[]>([...initialVideos]);
  // 0-based offset of the CURRENT page's first row (drives the rank numbers
  // and the "X–Y of N" indicator; "Prev" targets pageOffset − PAGE_SIZE).
  const [pageOffset, setPageOffset] = useState(0);
  const [nextOffset, setNextOffset] = useState<number | null>(
    // The baked-in payload is the first page; assume more may exist so the
    // first "Next" probes the server (which returns nextOffset: null if not).
    initialVideos.length > 0 ? initialVideos.length : null,
  );
  const [total, setTotal] = useState<number | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  // INITIAL-load error (range switch / mount / retry) → replaces the whole card
  // with an error + Retry. A PAGE-NAVIGATION (Prev/Next) failure must NOT wipe
  // the page already on screen, so it surfaces in `pageError` instead — an
  // inline message + retry near the pager, leaving the rows visible.
  const [error, setError] = useState("");
  const [pageError, setPageError] = useState("");
  // The seed first page comes from the payload, so skip the redundant mount fetch.
  const isInitialAll = useRef(true);
  const requestIdRef = useRef(0);
  // Offset of the last attempted Prev/Next navigation — the inline retry target.
  const navOffsetRef = useRef(0);
  // Identity of the last-applied seed. Lets the reconcile effect below tell a
  // genuine parent refetch (new `initialVideos` reference) apart from an
  // ordinary re-render that re-passes the SAME seed — so a "Show more"-appended
  // page is never wiped just because the parent re-rendered.
  const seedRef = useRef<readonly TopVideo[]>(initialVideos);

  const customReady = Boolean(customStart && customEnd);

  /**
   * Load ONE page at `offset` (replaces the visible page). Custom needs both
   * dates.
   *
   * Error handling is split by intent: an INITIAL load (range/sort switch /
   * retry, `nav` unset) failing sets `error` (full-card error + Retry); a
   * PAGE NAVIGATION (`nav: true`, Prev/Next) failing sets `pageError`
   * (inline message near the pager) and KEEPS the page on screen.
   */
  const load = useCallback(
    async (opts: { offset: number; nav?: boolean }) => {
      if (range === "custom" && !customReady) return;
      const reqId = ++requestIdRef.current;
      setIsLoading(true);
      // A navigation retry clears only its own inline error (keeps any
      // full-card error). A fresh load (range/sort switch / full-card retry)
      // replaces the page, so clear BOTH channels — otherwise a stale pager
      // alert lingers under the new range's rows.
      if (opts.nav) {
        navOffsetRef.current = opts.offset;
        setPageError("");
      } else {
        setError("");
        setPageError("");
      }
      try {
        const page = await fetchTopVideos({
          range,
          start: range === "custom" ? customStart : undefined,
          end: range === "custom" ? customEnd : undefined,
          offset: opts.offset,
          sort,
          campaignId: campaignId || undefined,
        });
        if (reqId !== requestIdRef.current) return; // superseded by a newer load
        setVideos(page.videos);
        setPageOffset(opts.offset);
        setNextOffset(page.nextOffset);
        setTotal(page.total);
      } catch (err: unknown) {
        if (reqId !== requestIdRef.current) return;
        const message =
          err instanceof Error ? err.message : "Failed to load top videos";
        // Navigation failure: keep the visible page, surface inline. Initial
        // failure: full-card error/retry (no page worth preserving yet).
        if (opts.nav) setPageError(message);
        else setError(message);
      } finally {
        if (reqId === requestIdRef.current) setIsLoading(false);
      }
    },
    [range, sort, campaignId, customReady, customStart, customEnd, fetchTopVideos],
  );

  // Refetch page 0 whenever the range (own tabs OR controlled prop), the
  // sort, or a complete custom range changes. The initial render reuses the
  // baked-in payload, so it's skipped once — in self-owned mode the seed IS
  // page 0 of the default `all`+`views` combination; in controlled mode the
  // PARENT contracts that the seed is page 0 of the window it passed at
  // mount, whatever that window is (e.g. a URL-restored 1w).
  useEffect(() => {
    // Skip the redundant first fetch when the parent baked page 0 of the
    // default all+views+all-campaigns window. An EMPTY seed (creator-detail
    // pages don't bake a TopVideo-shaped payload) still needs a first fetch.
    // A non-empty campaign filter also forces a fetch (seed is unfiltered).
    if (
      (isRangeControlled || range === "all") &&
      sort === "views" &&
      !campaignId &&
      initialVideos.length > 0 &&
      isInitialAll.current
    ) {
      isInitialAll.current = false;
      return;
    }
    isInitialAll.current = false;
    if (range === "custom" && !customReady) return;
    void load({ offset: 0 });
    // `load` is intentionally omitted — we refetch on range/sort/campaign/
    // custom-bounds change, not on every cursor mutation (which `load` closes over).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [range, sort, campaignId, customStart, customEnd]);

  // Reconcile when the PARENT hands down a NEW seed. The dashboard bakes page 0
  // of the mount-time range window into `content.topVideos`; on a refresh or a
  // 30d/90d trend-window reload the parent refetches and passes a fresh
  // `initialVideos` reference. Without this, the grid + cursor would stay frozen
  // on the old seed while every other chart updated. Keyed on the seed's
  // IDENTITY, not its contents — so a same-seed re-render after a page
  // navigation does NOT clobber the visible page (that only happens on a real
  // new reference).
  useEffect(() => {
    // Mount run, or a re-render that re-passed the same seed → nothing to do.
    if (initialVideos === seedRef.current) return;
    seedRef.current = initialVideos;
    // Discard any in-flight range/page load from the OLD seed: bumping the
    // request id makes its resolve fail the `reqId === requestIdRef.current`
    // guard in `load`, so it can't overwrite the fresh seed.
    requestIdRef.current++;
    // The new seed IS page 0 of the active window's default sort, so re-arm
    // the mount guard: resetting `sort` to "views" (and `range` to "all" in
    // self-owned mode) must reuse this seed, not refetch it. In controlled
    // mode the range is prop-owned — the parent contracts that a new seed
    // matches its CURRENT window, so only the card-owned state resets.
    isInitialAll.current = true;
    setVideos([...initialVideos]);
    setPageOffset(0);
    setNextOffset(initialVideos.length > 0 ? initialVideos.length : null);
    setTotal(null);
    setError("");
    setPageError("");
    setIsLoading(false);
    if (!isRangeControlled) {
      setInternalRange("all");
      setInternalStart("");
      setInternalEnd("");
    }
    setSort("views");
    setCampaignId("");
    // Identity-keyed on `initialVideos` only — the setters are stable and
    // `isRangeControlled` is fixed for a mounted card.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialVideos]);

  const sortLabel = sort === "recent" ? "Newest posts" : "Most-viewed posts";
  const subtitle =
    total != null
      ? `${sortLabel} · ${total} total`
      : `${sortLabel} ${scopeLabel}`;

  // Pager bounds: "Prev" steps back one fixed-size page; "Next" follows the
  // server cursor. The indicator is 1-based inclusive ("1–5 of 578").
  const hasPrev = pageOffset > 0;
  const hasNext = nextOffset != null;
  const pagerLabel =
    videos.length > 0
      ? `${pageOffset + 1}–${pageOffset + videos.length}${
          total != null ? ` of ${total}` : ""
        }`
      : "";

  return (
    <ChartCard
      title="Top videos"
      subtitle={subtitle}
      icon={Film}
      accent="var(--chart-8)"
      height="auto"
      delay={0.05}
      cardKey="topVideos"
      action={
        // Range tabs over the sort toggle — the half-width card can't fit
        // both controls side by side without wrapping awkwardly. In
        // controlled mode the PAGE owns the range selector, so only the
        // card-owned sort toggle renders.
        <div className="flex flex-col items-end gap-1.5">
          {!isRangeControlled && (
            <RangeTabs
              value={range}
              onChange={setInternalRange}
              disabled={isLoading}
            />
          )}
          {/* Sort stays disabled while custom is missing a date — the refetch
              effect early-returns then, so a toggle would only flip the label
              while the grid kept the prior range's views ranking. */}
          <SortTabs
            value={sort}
            onChange={setSort}
            disabled={isLoading || (range === "custom" && !customReady)}
          />
          <CampaignFilterSelect
            options={campaignOptions}
            value={campaignId}
            onChange={setCampaignId}
            disabled={isLoading || (range === "custom" && !customReady)}
            ariaLabel="Top videos UGC deal filter"
          />
        </div>
      }
    >
      {!isRangeControlled && range === "custom" && (
        <div className="mb-4">
          <CustomRangePicker
            start={customStart}
            end={customEnd}
            onStart={setInternalStart}
            onEnd={setInternalEnd}
            disabled={isLoading}
          />
          {!customReady && (
            <p className="mt-2 text-xs text-themed-dim">
              Pick a start and end date to see top videos for that range.
            </p>
          )}
        </div>
      )}

      {error ? (
        <div className="flex flex-col items-center justify-center py-10 text-center">
          <p className="text-sm text-themed-muted">{error}</p>
          <button
            type="button"
            onClick={() => void load({ offset: 0 })}
            className="mt-3 rounded-md surface-secondary px-3 py-1.5 text-xs font-medium text-themed hover:bg-[var(--surface-hover)]"
          >
            Retry
          </button>
        </div>
      ) : videos.length === 0 ? (
        <ChartEmpty
          icon={Film}
          message={
            range === "custom" && !customReady
              ? "Choose a date range"
              : "No videos in this range"
          }
          hint={
            range === "custom" && !customReady
              ? undefined
              : "Try a wider range. Top posts surface as content syncs."
          }
        />
      ) : (
        <>
          {/* Ranked rows (owner-requested layout): rank · thumbnail · handle/
              email/platform/age/caption · views+likes. Rank is the position in
              the ranked list, so page 2 continues 6, 7… */}
          <ol className="space-y-1">
            {videos.map((v, i) => (
              <TopVideoRankedRow
                key={v.platformPostId}
                video={v}
                rank={pageOffset + i + 1}
                thumbnailHealUrl={thumbnailHealUrl}
              />
            ))}
          </ol>
          {/* Inline PAGE-NAVIGATION error — a failed Prev/Next keeps the page
              above and surfaces here with a retry, instead of wiping the card. */}
          {pageError && (
            <div
              role="alert"
              className="mt-4 flex flex-wrap items-center justify-center gap-2 text-center"
            >
              <span className="text-xs text-themed-muted">{pageError}</span>
              <button
                type="button"
                onClick={() =>
                  void load({ offset: navOffsetRef.current, nav: true })
                }
                disabled={isLoading}
                className="rounded-md surface-secondary px-2.5 py-1 text-xs font-medium text-themed hover:bg-[var(--surface-hover)] disabled:opacity-60"
              >
                Retry
              </button>
            </div>
          )}
          {/* Prev/Next PAGE pagination over the server cursor (replaces the
              old "Show more" append-expand): fixed-size pages with a
              1-based "X–Y of N" indicator. Hidden when everything fits on
              one page. */}
          {(hasPrev || hasNext) && (
            <div className="mt-4 flex items-center justify-center gap-3">
              <button
                type="button"
                onClick={() =>
                  void load({
                    offset: Math.max(0, pageOffset - PAGE_SIZE),
                    nav: true,
                  })
                }
                disabled={isLoading || !hasPrev}
                className="rounded-lg surface-secondary px-3 py-1.5 text-xs font-medium text-themed transition-colors hover:bg-[var(--surface-hover)] disabled:opacity-60"
              >
                Prev
              </button>
              <span
                aria-label="Top videos page"
                className="inline-flex items-center gap-1.5 text-xs tabular-nums text-themed-dim"
              >
                {isLoading && <RippleLoader variant="inline" hideLabel color="current" label="Loading" size={14} />}
                {pagerLabel}
              </span>
              <button
                type="button"
                onClick={() => {
                  if (nextOffset != null)
                    void load({ offset: nextOffset, nav: true });
                }}
                disabled={isLoading || !hasNext}
                className="rounded-lg surface-secondary px-3 py-1.5 text-xs font-medium text-themed transition-colors hover:bg-[var(--surface-hover)] disabled:opacity-60"
              >
                Next
              </button>
            </div>
          )}
        </>
      )}
    </ChartCard>
  );
}

/** Platform icon + brand-colored label, inline (the ranked-row byline). */
function PlatformInline({ platform }: { platform: DashboardPlatform }) {
  const cls = "h-3 w-3";
  if (platform === "TIKTOK") {
    return (
      <span className="inline-flex items-center gap-1 font-medium text-[var(--color-tiktok-accent)]">
        <TikTokIcon className={cls} /> TikTok
      </span>
    );
  }
  if (platform === "INSTAGRAM") {
    return (
      <span className="inline-flex items-center gap-1 font-medium text-instagram">
        <InstagramIcon className={cls} /> Instagram
      </span>
    );
  }
  if (platform === "FACEBOOK") {
    return (
      <span className="inline-flex items-center gap-1 font-medium text-[var(--chart-facebook)]">
        <FacebookIcon className={cls} /> Facebook
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1 font-medium text-[var(--color-danger)]">
      <YouTubeIcon className={cls} /> YouTube
    </span>
  );
}

/**
 * One BRAND Top-Videos row (owner-requested ranked-list layout): rank number ·
 * vertical thumbnail · @handle / creator email / platform + age / caption ·
 * right-aligned views + likes. The community dashboard keeps the thumbnail
 * GRID ({@link TopVideoCard}); this row layout is the brand variant only.
 *
 * CLICK-THROUGHS (owner: "I'd want to click on the video or the tiktok logo
 * and then that send me to that video", then: "it should go to the video,
 * not just the platform"): the THUMBNAIL and the PLATFORM CHIP each open the
 * live POST in a new tab via the shared `getPlatformVideoUrl` builder
 * (permalink-first) — and render plain non-links when no working post URL
 * resolves (numeric IG id without a permalink, a TikTok row whose legacy
 * data has no handle, unknown platform). They never substitute the
 * creator's profile page; THAT destination lives on the @handle headline,
 * which links to the creator's platform profile instead. The rest of the
 * row (caption, metrics) stays inert.
 */
function TopVideoRankedRow({
  video,
  rank,
  thumbnailHealUrl,
}: {
  video: TopVideo;
  rank: number;
  /** See {@link BrandTopVideosProps.thumbnailHealUrl}. */
  thumbnailHealUrl?: (postId: string) => string;
}) {
  // Stored permalink (sync-time canonical URL) wins; otherwise constructed.
  // null when only a dead or profile URL would result — the post affordances
  // then render as non-links (never a dead link, never a profile bait).
  const postUrl = getPlatformVideoUrl(
    video.platform,
    video.platformPostId,
    video.username ?? "",
    video.permalinkUrl,
  );
  // The creator's platform profile — the @handle headline's destination. For
  // TikTok the real handle lives in this video's own permalink (the stored
  // username is the display name); pass it so the link resolves.
  const profileUrl = video.username
    ? getPlatformProfileUrl(video.platform, video.username, {
        sampleVideoUrl: video.permalinkUrl,
      })
    : null;

  const thumbnail = (
    <div className="relative h-12 w-9 shrink-0 overflow-hidden rounded-lg surface-secondary">
      <PostThumbnail
        src={video.thumbnailUrl}
        healUrl={thumbnailHealUrl ? thumbnailHealUrl(video.postId) : null}
        alt={video.caption ?? "Top video"}
        imgClassName="h-full w-full object-cover"
        fallback={
          <div className="flex h-full w-full items-center justify-center">
            <ImageOff className="h-4 w-4 text-themed-dim" />
          </div>
        }
      />
    </div>
  );

  return (
    <li className="flex items-center gap-2.5 rounded-xl px-2 py-1 transition-colors hover:bg-[var(--surface-hover)]">
      {/* Rank — plain muted number, like the reference. */}
      <span
        aria-label={`rank ${rank}`}
        className="w-5 shrink-0 text-center text-sm font-semibold tabular-nums text-themed-dim"
      >
        {rank}
      </span>

      {/* Vertical (9:16-ish) thumbnail — links to the live post when possible. */}
      {postUrl ? (
        <a
          href={postUrl}
          target="_blank"
          rel="noopener noreferrer"
          aria-label="Open this post on its platform"
          className="shrink-0 rounded-lg transition-opacity hover:opacity-85 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]"
        >
          {thumbnail}
        </a>
      ) : (
        thumbnail
      )}

      {/* Identity + byline + caption. The @handle keeps the creator-page
          destination (their platform profile) — the thumbnail/chip promise
          the VIDEO and never substitute the profile. */}
      <div className="min-w-0 flex-1">
        <p className="truncate text-sm font-semibold text-themed">
          {video.username && profileUrl ? (
            <a
              href={profileUrl}
              target="_blank"
              rel="noopener noreferrer"
              aria-label={`Open ${formatHandle(video.username)}'s ${PLATFORM_LABELS[video.platform]} profile`}
              className="rounded transition-colors hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]"
            >
              {formatHandle(video.username)}
            </a>
          ) : video.username ? (
            `${formatHandle(video.username)}`
          ) : (
            video.creatorName ?? "Unknown creator"
          )}
        </p>
        {video.creatorEmail && (
          <p className="truncate text-[11px] text-themed-dim">
            {video.creatorEmail}
          </p>
        )}
        <p className="mt-0.5 flex items-center gap-1.5 text-[11px]">
          {postUrl ? (
            <a
              href={postUrl}
              target="_blank"
              rel="noopener noreferrer"
              aria-label={`Open this post on ${PLATFORM_LABELS[video.platform]}`}
              className="inline-flex items-center gap-1 rounded transition-opacity hover:opacity-80 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]"
            >
              <PlatformInline platform={video.platform} />
              <ExternalLink className="h-3 w-3 text-themed-dim" />
            </a>
          ) : (
            <PlatformInline platform={video.platform} />
          )}
          {/* The data layer coalesces a missing postedAt to the Unix epoch
              (TopVideo.postedAt is a non-null ISO string) — suppress the age
              for those legacy rows instead of rendering "56 years ago"
              (Codex). */}
          {!video.postedAt.startsWith("1970-01-01") && (
            <span className="text-themed-dim">
              · {timeAgo(video.postedAt)}
            </span>
          )}
        </p>
        <p className="mt-0.5 truncate text-[11px] text-themed-muted">
          {video.caption?.trim() || "No caption"}
        </p>
      </div>

      {/* Metrics — views dominant, likes quiet beneath. */}
      <div className="shrink-0 text-right">
        <p className="text-sm font-bold leading-tight tabular-nums text-themed">
          {formatViewCount(video.views)}
        </p>
        <p className="text-[10px] leading-tight text-themed-dim">views</p>
        <p className="mt-0.5 text-[11px] tabular-nums text-themed-muted">
          {fmtCompact(video.likes)} likes
        </p>
      </div>
    </li>
  );
}
