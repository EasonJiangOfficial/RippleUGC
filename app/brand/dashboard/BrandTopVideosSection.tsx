"use client";

/**
 * BrandTopVideosSection — the brand dashboard's interactive Top-Videos card,
 * extracted from app/community/dashboard/charts/ContentSection.tsx so the
 * brand page can render it SIDE-BY-SIDE with TopCreatorsSection (owner: "put
 * top creators and top videos in the same row, cut their block width in half
 * and make the rows smaller") — the rows here are the COMPACT variant for the
 * half-width column. The community dashboard keeps its static thumbnail grid
 * inside ContentSection; this card is brand-only.
 *
 * Behavior is unchanged from the in-band original: Day/Week/Month/All/Custom
 * range tabs, custom date picker, "Show more" cursor pagination, monotonic
 * request-id guards, seed reconciliation on parent refetch. ADDED (owner:
 * "allow sort by views and also by time period"): a "Views ↓ / Newest ↓" sort
 * toggle — `recent` re-orders the SAME de-duped list by postedAt desc
 * server-side; `views` keeps the original ranking byte-identical.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { ExternalLink, Film, ImageOff, Loader2 } from "lucide-react";
import {
  getPlatformProfileUrl,
  getPlatformVideoUrl,
} from "@/lib/platform-display";
import { PostThumbnail } from "@/components/posts/PostThumbnail";
import type {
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

/**
 * Fetch one page of top videos for the brand Top-Videos controls. The PARENT owns
 * the network call (it knows the brand endpoint); ContentSection only drives the
 * range tabs / custom picker / Show-more and renders the returned page. Omitted on
 * the community dashboard → the static (top-N) grid renders, unchanged.
 */
export type FetchTopVideos = (args: {
  range: TopVideosRange;
  start?: string;
  end?: string;
  offset: number;
  /** Order of the de-duped list — "views" (default ranking) or "recent". */
  sort: TopVideosSort;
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

/** Segmented Day/Week/Month/All/Custom control, styled like {@link WindowToggle}. */
function RangeTabs({ value, onChange, disabled }: RangeTabsProps) {
  return (
    <div
      role="group"
      aria-label="Top videos range"
      className={`flex flex-wrap items-center gap-1 rounded-lg surface-secondary p-0.5 transition-opacity ${
        disabled ? "pointer-events-none opacity-60" : ""
      }`}
    >
      {RANGE_TABS.map((t) => (
        <button
          key={t.value}
          type="button"
          aria-pressed={value === t.value}
          onClick={() => onChange(t.value)}
          className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${
            value === t.value
              ? "bg-[var(--surface)] text-themed shadow-sm"
              : "text-themed-muted hover:text-themed"
          }`}
        >
          {t.label}
        </button>
      ))}
    </div>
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

/** Segmented "Views ↓ / Newest ↓" control, styled like {@link RangeTabs}. */
function SortTabs({ value, onChange, disabled }: SortTabsProps) {
  return (
    <div
      role="group"
      aria-label="Top videos sort"
      className={`flex flex-wrap items-center gap-1 rounded-lg surface-secondary p-0.5 transition-opacity ${
        disabled ? "pointer-events-none opacity-60" : ""
      }`}
    >
      {SORT_TABS.map((t) => (
        <button
          key={t.value}
          type="button"
          aria-pressed={value === t.value}
          disabled={disabled}
          onClick={() => onChange(t.value)}
          className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${
            value === t.value
              ? "bg-[var(--surface)] text-themed shadow-sm"
              : "text-themed-muted hover:text-themed"
          }`}
        >
          {t.label}
        </button>
      ))}
    </div>
  );
}

interface CustomRangePickerProps {
  start: string;
  end: string;
  onStart: (v: string) => void;
  onEnd: (v: string) => void;
  disabled?: boolean;
}

/** Native start–end date inputs shown only when the `custom` tab is active. */
function CustomRangePicker({
  start,
  end,
  onStart,
  onEnd,
  disabled,
}: CustomRangePickerProps) {
  const inputCls =
    "rounded-md border border-themed bg-[var(--surface-secondary)] px-2 py-1 text-xs text-themed focus:outline-none focus:ring-1 focus:ring-[var(--chart-8)] disabled:opacity-60";
  return (
    <div className="flex flex-wrap items-center gap-2">
      <label className="flex items-center gap-1.5 text-xs text-themed-dim">
        <span>From</span>
        <input
          type="date"
          aria-label="Custom range start"
          value={start}
          max={end || undefined}
          disabled={disabled}
          onChange={(e) => onStart(e.target.value)}
          className={inputCls}
        />
      </label>
      <label className="flex items-center gap-1.5 text-xs text-themed-dim">
        <span>To</span>
        <input
          type="date"
          aria-label="Custom range end"
          value={end}
          min={start || undefined}
          disabled={disabled}
          onChange={(e) => onEnd(e.target.value)}
          className={inputCls}
        />
      </label>
    </div>
  );
}

export interface BrandTopVideosProps {
  /** First page baked into the dashboard payload (all-time top-N), shown until a
   * tab/refetch replaces it — avoids a blank flash on mount. */
  initialVideos: readonly TopVideo[];
  fetchTopVideos: FetchTopVideos;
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
}

/**
 * BRAND Top-Videos card with Day/Week/Month/All/Custom range tabs, a custom
 * date-range picker, and "Show more" pagination. Owns its own state; the parent
 * only supplies the page fetcher. A monotonic request id guards against a slow
 * earlier range resolving after a newer one (rapid tab toggling), and "Show more"
 * appends the next batch via the server `nextOffset` cursor.
 */
export function BrandTopVideos({
  initialVideos,
  fetchTopVideos,
  scopeLabel = "on your campaign",
  thumbnailHealUrl,
}: BrandTopVideosProps) {
  const [range, setRange] = useState<TopVideosRange>("all");
  const [sort, setSort] = useState<TopVideosSort>("views");
  const [customStart, setCustomStart] = useState("");
  const [customEnd, setCustomEnd] = useState("");
  const [videos, setVideos] = useState<TopVideo[]>([...initialVideos]);
  const [nextOffset, setNextOffset] = useState<number | null>(
    // The baked-in payload is the all-time first page; assume more may exist so the
    // first "Show more" probes the server (which returns nextOffset: null if not).
    initialVideos.length > 0 ? initialVideos.length : null,
  );
  const [total, setTotal] = useState<number | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  // INITIAL-load error (range switch / mount / retry) → replaces the whole card
  // with an error + Retry. An APPEND ("Show more") failure must NOT wipe the
  // already-loaded grid, so it surfaces in `appendError` instead — an inline
  // message + retry near the Show-more button, leaving the videos visible.
  const [error, setError] = useState("");
  const [appendError, setAppendError] = useState("");
  // `all` first page comes from the payload, so skip the redundant mount fetch.
  const isInitialAll = useRef(true);
  const requestIdRef = useRef(0);
  // Identity of the last-applied seed. Lets the reconcile effect below tell a
  // genuine parent refetch (new `initialVideos` reference) apart from an
  // ordinary re-render that re-passes the SAME seed — so a "Show more"-appended
  // page is never wiped just because the parent re-rendered.
  const seedRef = useRef<readonly TopVideo[]>(initialVideos);

  const customReady = Boolean(customStart && customEnd);

  /**
   * Load page 0 for the active range (replaces the grid), or append the next
   * batch (`append: true`, uses the live cursor). Custom needs both dates.
   *
   * Error handling is split by intent: an INITIAL load (range switch / retry)
   * failing sets `error` (full-card error + Retry); an APPEND failing sets
   * `appendError` (inline message near "Show more") and KEEPS the loaded grid.
   */
  const load = useCallback(
    async (opts: { append: boolean }) => {
      if (range === "custom" && !customReady) return;
      const reqId = ++requestIdRef.current;
      const offset = opts.append ? nextOffset ?? 0 : 0;
      setIsLoading(true);
      // An append retry clears only its own inline error (keeps any full-card
      // error). A fresh load (range switch / custom / full-card retry) replaces
      // the grid, so clear BOTH channels — otherwise a stale "Show more" inline
      // alert lingers under the new range's grid.
      if (opts.append) {
        setAppendError("");
      } else {
        setError("");
        setAppendError("");
      }
      try {
        const page = await fetchTopVideos({
          range,
          start: range === "custom" ? customStart : undefined,
          end: range === "custom" ? customEnd : undefined,
          offset,
          sort,
        });
        if (reqId !== requestIdRef.current) return; // superseded by a newer load
        setVideos((prev) =>
          opts.append ? [...prev, ...page.videos] : page.videos,
        );
        setNextOffset(page.nextOffset);
        setTotal(page.total);
      } catch (err: unknown) {
        if (reqId !== requestIdRef.current) return;
        const message =
          err instanceof Error ? err.message : "Failed to load top videos";
        // Append failure: keep the existing grid, surface inline. Initial
        // failure: full-card error/retry (no grid to preserve yet).
        if (opts.append) setAppendError(message);
        else setError(message);
      } finally {
        if (reqId === requestIdRef.current) setIsLoading(false);
      }
    },
    [range, sort, customReady, customStart, customEnd, nextOffset, fetchTopVideos],
  );

  // Refetch page 0 whenever the range, the sort, or a complete custom range
  // changes. The initial `all`+`views` render reuses the baked-in payload, so
  // it's skipped once (the seed IS page 0 of that default combination).
  useEffect(() => {
    if (range === "all" && sort === "views" && isInitialAll.current) {
      isInitialAll.current = false;
      return;
    }
    isInitialAll.current = false;
    if (range === "custom" && !customReady) return;
    void load({ append: false });
    // `load` is intentionally omitted — we refetch on range/sort/custom-bounds
    // change, not on every cursor mutation (which `load` closes over).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [range, sort, customStart, customEnd]);

  // Reconcile when the PARENT hands down a NEW seed. The dashboard bakes page 0
  // of the default (all-time) range into `content.topVideos`; on a refresh or a
  // 30d/90d trend-window reload the parent refetches and passes a fresh
  // `initialVideos` reference. Without this, the grid + cursor would stay frozen
  // on the old seed while every other chart updated. Keyed on the seed's
  // IDENTITY, not its contents — so a same-seed re-render after "Show more" does
  // NOT clobber the appended page (that only happens on a real new reference).
  useEffect(() => {
    // Mount run, or a re-render that re-passed the same seed → nothing to do.
    if (initialVideos === seedRef.current) return;
    seedRef.current = initialVideos;
    // Discard any in-flight range/append load from the OLD seed: bumping the
    // request id makes its resolve fail the `reqId === requestIdRef.current`
    // guard in `load`, so it can't overwrite the fresh seed.
    requestIdRef.current++;
    // The new seed IS page 0 of the default range+sort, so re-arm the mount
    // guard: resetting `range`/`sort` to "all"/"views" (below) must reuse this
    // seed, not refetch it.
    isInitialAll.current = true;
    setVideos([...initialVideos]);
    setNextOffset(initialVideos.length > 0 ? initialVideos.length : null);
    setTotal(null);
    setError("");
    setAppendError("");
    setIsLoading(false);
    setRange("all");
    setSort("views");
    setCustomStart("");
    setCustomEnd("");
    // Identity-keyed on `initialVideos` only — the setters are stable.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialVideos]);

  const showCount = videos.length;
  const sortLabel = sort === "recent" ? "Newest posts" : "Most-viewed posts";
  const subtitle =
    total != null
      ? `${sortLabel} · showing ${showCount} of ${total}`
      : `${sortLabel} ${scopeLabel}`;

  return (
    <ChartCard
      title="Top videos"
      subtitle={subtitle}
      icon={Film}
      accent="var(--chart-8)"
      height="auto"
      delay={0.05}
      action={
        // Range tabs over the sort toggle — the half-width card can't fit
        // both controls side by side without wrapping awkwardly.
        <div className="flex flex-col items-end gap-1.5">
          <RangeTabs value={range} onChange={setRange} disabled={isLoading} />
          {/* Sort stays disabled while custom is missing a date — the refetch
              effect early-returns then, so a toggle would only flip the label
              while the grid kept the prior range's views ranking. */}
          <SortTabs
            value={sort}
            onChange={setSort}
            disabled={isLoading || (range === "custom" && !customReady)}
          />
        </div>
      }
    >
      {range === "custom" && (
        <div className="mb-4">
          <CustomRangePicker
            start={customStart}
            end={customEnd}
            onStart={setCustomStart}
            onEnd={setCustomEnd}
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
            onClick={() => void load({ append: false })}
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
              the cumulative ranked list, so "Show more" pages continue 6, 7… */}
          <ol className="space-y-1">
            {videos.map((v, i) => (
              <TopVideoRankedRow
                key={v.platformPostId}
                video={v}
                rank={i + 1}
                thumbnailHealUrl={thumbnailHealUrl}
              />
            ))}
          </ol>
          {/* Inline APPEND error — a failed "Show more" keeps the loaded grid
              above and surfaces here with a retry, instead of wiping the card. */}
          {appendError && (
            <div
              role="alert"
              className="mt-4 flex flex-wrap items-center justify-center gap-2 text-center"
            >
              <span className="text-xs text-themed-muted">{appendError}</span>
              <button
                type="button"
                onClick={() => void load({ append: true })}
                disabled={isLoading}
                className="rounded-md surface-secondary px-2.5 py-1 text-xs font-medium text-themed hover:bg-[var(--surface-hover)] disabled:opacity-60"
              >
                Retry
              </button>
            </div>
          )}
          {nextOffset != null && (
            <div className="mt-4 flex justify-center">
              <button
                type="button"
                onClick={() => void load({ append: true })}
                disabled={isLoading}
                className="inline-flex items-center gap-2 rounded-lg surface-secondary px-4 py-2 text-sm font-medium text-themed transition-colors hover:bg-[var(--surface-hover)] disabled:opacity-60"
              >
                {isLoading && <Loader2 className="h-4 w-4 animate-spin" />}
                {isLoading ? "Loading…" : "Show more"}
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
      <span className="inline-flex items-center gap-1 font-medium text-cyan-600 dark:text-cyan-400">
        <TikTokIcon className={cls} /> TikTok
      </span>
    );
  }
  if (platform === "INSTAGRAM") {
    return (
      <span className="inline-flex items-center gap-1 font-medium text-pink-600 dark:text-pink-400">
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
    <span className="inline-flex items-center gap-1 font-medium text-red-600 dark:text-red-400">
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
    <div className="relative h-16 w-12 shrink-0 overflow-hidden rounded-lg surface-secondary">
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
    <li className="flex items-center gap-3 rounded-xl px-2 py-2 transition-colors hover:bg-[var(--surface-hover)]">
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
          className="shrink-0 rounded-lg transition-opacity hover:opacity-85 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--chart-8)]"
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
              aria-label={`Open @${video.username}'s ${PLATFORM_LABELS[video.platform]} profile`}
              className="rounded transition-colors hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--chart-8)]"
            >
              @{video.username}
            </a>
          ) : video.username ? (
            `@${video.username}`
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
              className="inline-flex items-center gap-1 rounded transition-opacity hover:opacity-80 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--chart-8)]"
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
          {fmtCompact(video.views)}
        </p>
        <p className="text-[10px] leading-tight text-themed-dim">views</p>
        <p className="mt-0.5 text-[11px] tabular-nums text-themed-muted">
          {fmtCompact(video.likes)} likes
        </p>
      </div>
    </li>
  );
}
