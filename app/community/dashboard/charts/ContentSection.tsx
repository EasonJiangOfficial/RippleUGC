"use client";

/**
 * Content / Platform — visuals 13–15: top-videos thumbnail grid (13, the hero
 * visual of this band), views-by-platform donut (14), and the view-distribution
 * histogram (15). Thumbnails arrive already routed through the self-heal proxy
 * by the data module (`thumbnailUrl`); null → a themed placeholder.
 *
 * Client-safe: types from `@/lib/community/dashboard-types`, primitives from
 * `./chart-kit`.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import {
  BarChart,
  Bar,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ResponsiveContainer,
  Cell,
} from "recharts";
import {
  Film,
  PieChart as PieIcon,
  BarChart3,
  Eye,
  Heart,
  ImageOff,
  Clapperboard,
  Loader2,
} from "lucide-react";
import type {
  ContentData,
  TopVideo,
  TopVideosPage,
  TopVideosRange,
  DashboardPlatform,
} from "@/lib/community/dashboard-types";
import {
  TikTokIcon,
  InstagramIcon,
  YouTubeIcon,
} from "@/components/ui/PlatformIcon";
import { timeAgo } from "@/lib/relative-time";
import type { DashboardVariant } from "./CampaignsSection";
import { SectionHeading } from "./TrendsSection";
import {
  ChartCard,
  ChartEmpty,
  Donut,
  PLATFORM_COLORS,
  PLATFORM_LABELS,
  axisTick,
  chartTooltipStyle,
  chartTooltipItemStyle,
  chartTooltipLabelStyle,
  fmtCompact,
  fmtIsoDayShort,
  seqColor,
  GRID_STROKE,
} from "./chart-kit";
import type { DonutSlice } from "./chart-kit";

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
}) => Promise<TopVideosPage>;

interface ContentSectionProps {
  content: ContentData;
  /** Defaults to `"community"` (back-compatible). `"brand"` adds the
   * videos-per-platform COUNT tile beside the views donut. */
  variant?: DashboardVariant;
  /**
   * BRAND-only: when provided (with `variant="brand"`), the Top-Videos card gains
   * the Day/Week/Month/Custom range tabs + a custom date picker + a "Show more"
   * pagination control, all driven by this fetcher. When omitted, the Top-Videos
   * grid renders the static `content.topVideos` (the community + un-wired brand
   * behavior is byte-for-byte unchanged).
   */
  onFetchTopVideos?: FetchTopVideos;
}

export function ContentSection({
  content,
  variant = "community",
  onFetchTopVideos,
}: ContentSectionProps) {
  const {
    topVideos,
    platformViews,
    viewDistribution,
    platformVideos,
    totalVideosDeduped,
  } = content;
  const isBrand = variant === "brand";
  const topVideosInteractive = isBrand && Boolean(onFetchTopVideos);

  const totalPlatformViews = platformViews.reduce((s, p) => s + p.views, 0);
  const platformSlices: DonutSlice[] = platformViews
    .filter((p) => p.views > 0)
    .map((p) => ({
      id: p.platform,
      label: PLATFORM_LABELS[p.platform],
      value: p.views,
      color: PLATFORM_COLORS[p.platform],
    }));

  // Videos-COUNT-per-platform donut (brand variant). `platformVideos` is always
  // present on the payload, but only the brand dashboard renders this tile so the
  // community copy/layout stays unchanged.
  const videoSlices: DonutSlice[] = (platformVideos ?? [])
    .filter((p) => p.videos > 0)
    .map((p) => ({
      id: p.platform,
      label: PLATFORM_LABELS[p.platform],
      value: p.videos,
      color: PLATFORM_COLORS[p.platform],
    }));

  const histData = viewDistribution.map((b, i) => ({ ...b, i }));
  const histEmpty = viewDistribution.every((b) => b.count === 0);

  return (
    <section className="space-y-5">
      <SectionHeading eyebrow="Content" title="Top performers & platform mix" />

      {/* (13) Top videos thumbnail grid — hero of this band. The BRAND dashboard
          wires `onFetchTopVideos` to gain range tabs + a custom date picker +
          "Show more" pagination; community (and any un-wired brand) renders the
          static top-N grid below, unchanged. */}
      {topVideosInteractive ? (
        <BrandTopVideos
          initialVideos={topVideos}
          fetchTopVideos={onFetchTopVideos!}
        />
      ) : (
        <ChartCard
          title="Top videos"
          subtitle="Most-viewed posts across the community"
          icon={Film}
          accent="var(--chart-8)"
          height="auto"
          delay={0.05}
        >
          {topVideos.length === 0 ? (
            <ChartEmpty
              icon={Film}
              message="No videos yet"
              hint="Top posts surface here as members' content syncs."
            />
          ) : (
            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-6 gap-3">
              {topVideos.map((v) => (
                <TopVideoCard key={v.platformPostId} video={v} />
              ))}
            </div>
          )}
        </ChartCard>
      )}

      <div
        className={`grid grid-cols-1 gap-4 ${
          isBrand ? "lg:grid-cols-3" : "lg:grid-cols-2"
        }`}
      >
        {/* (14) Views by platform donut. */}
        <ChartCard
          title="Views by platform"
          subtitle="Share of total views"
          icon={PieIcon}
          accent="var(--chart-views)"
          height={240}
          delay={0.1}
        >
          {platformSlices.length === 0 ? (
            <ChartEmpty icon={PieIcon} message="No views to split yet" />
          ) : (
            <Donut
              slices={platformSlices}
              centerValue={fmtCompact(totalPlatformViews)}
              centerLabel="total views"
            />
          )}
        </ChartCard>

        {/* (14b) Videos by platform COUNT donut — BRAND variant only. The
            companion to the views donut: how many videos were posted to each
            platform (de-duped). The center reads the combined de-duped total. */}
        {isBrand && (
          <ChartCard
            title="Videos by platform"
            subtitle="Posts published per platform"
            icon={Clapperboard}
            accent="var(--chart-videos)"
            height={240}
            delay={0.12}
          >
            {videoSlices.length === 0 ? (
              <ChartEmpty
                icon={Clapperboard}
                message="No videos to split yet"
              />
            ) : (
              <Donut
                slices={videoSlices}
                centerValue={fmtCompact(totalVideosDeduped ?? 0)}
                centerLabel="total videos"
                valueFormatter={(n) => String(Math.round(n))}
              />
            )}
          </ChartCard>
        )}

        {/* (15) View-distribution histogram. */}
        <ChartCard
          title="View distribution"
          subtitle="Posts grouped by view count"
          icon={BarChart3}
          accent="var(--chart-videos)"
          height={240}
          delay={0.15}
        >
          {histEmpty ? (
            <ChartEmpty icon={BarChart3} message="No posts to bucket yet" />
          ) : (
            <ResponsiveContainer width="100%" height="100%">
              <BarChart
                data={histData}
                margin={{ top: 8, right: 12, bottom: 0, left: 0 }}
              >
                <CartesianGrid
                  stroke={GRID_STROKE}
                  strokeDasharray="3 3"
                  vertical={false}
                />
                <XAxis
                  dataKey="label"
                  tick={axisTick}
                  axisLine={false}
                  tickLine={false}
                  interval={0}
                  angle={-20}
                  textAnchor="end"
                  height={48}
                />
                <YAxis
                  tick={axisTick}
                  axisLine={false}
                  tickLine={false}
                  allowDecimals={false}
                  width={34}
                />
                <Tooltip
                  cursor={{ fill: "var(--surface-hover)", radius: 4 }}
                  contentStyle={chartTooltipStyle}
                  itemStyle={chartTooltipItemStyle}
                  labelStyle={chartTooltipLabelStyle}
                  formatter={(val) => [Number(val ?? 0), "Posts"]}
                  labelFormatter={(l) => `${l} views`}
                />
                <Bar dataKey="count" radius={[4, 4, 0, 0]} maxBarSize={48}>
                  {histData.map((b) => (
                    <Cell key={b.label} fill={seqColor(b.i)} />
                  ))}
                </Bar>
              </BarChart>
            </ResponsiveContainer>
          )}
        </ChartCard>
      </div>
    </section>
  );
}

// ───────────────────── BRAND · interactive Top Videos ──────────────────────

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

interface BrandTopVideosProps {
  /** First page baked into the dashboard payload (all-time top-N), shown until a
   * tab/refetch replaces it — avoids a blank flash on mount. */
  initialVideos: readonly TopVideo[];
  fetchTopVideos: FetchTopVideos;
}

/**
 * BRAND Top-Videos card with Day/Week/Month/All/Custom range tabs, a custom
 * date-range picker, and "Show more" pagination. Owns its own state; the parent
 * only supplies the page fetcher. A monotonic request id guards against a slow
 * earlier range resolving after a newer one (rapid tab toggling), and "Show more"
 * appends the next batch via the server `nextOffset` cursor.
 */
function BrandTopVideos({ initialVideos, fetchTopVideos }: BrandTopVideosProps) {
  const [range, setRange] = useState<TopVideosRange>("all");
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
    [range, customReady, customStart, customEnd, nextOffset, fetchTopVideos],
  );

  // Refetch page 0 whenever the range (or a complete custom range) changes. The
  // initial `all` render reuses the baked-in payload, so it's skipped once.
  useEffect(() => {
    if (range === "all" && isInitialAll.current) {
      isInitialAll.current = false;
      return;
    }
    isInitialAll.current = false;
    if (range === "custom" && !customReady) return;
    void load({ append: false });
    // `load` is intentionally omitted — we refetch on range/custom-bounds change,
    // not on every cursor mutation (which `load` closes over).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [range, customStart, customEnd]);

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
    // The new seed IS page 0 of the default range, so re-arm the mount guard:
    // resetting `range` to "all" (below) must reuse this seed, not refetch it.
    isInitialAll.current = true;
    setVideos([...initialVideos]);
    setNextOffset(initialVideos.length > 0 ? initialVideos.length : null);
    setTotal(null);
    setError("");
    setAppendError("");
    setIsLoading(false);
    setRange("all");
    setCustomStart("");
    setCustomEnd("");
    // Identity-keyed on `initialVideos` only — the setters are stable.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialVideos]);

  const showCount = videos.length;
  const subtitle =
    total != null
      ? `Most-viewed posts · showing ${showCount} of ${total}`
      : "Most-viewed posts on your campaign";

  return (
    <ChartCard
      title="Top videos"
      subtitle={subtitle}
      icon={Film}
      accent="var(--chart-8)"
      height="auto"
      delay={0.05}
      action={
        <RangeTabs value={range} onChange={setRange} disabled={isLoading} />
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
              : "Try a wider range — top posts surface as content syncs."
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

interface TopVideoCardProps {
  video: TopVideo;
}

function platformDot(platform: DashboardPlatform): string {
  return PLATFORM_COLORS[platform];
}

/** Platform icon + brand-colored label, inline (the ranked-row byline). */
function PlatformInline({ platform }: { platform: DashboardPlatform }) {
  const cls = "h-3.5 w-3.5";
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
 */
function TopVideoRankedRow({
  video,
  rank,
}: {
  video: TopVideo;
  rank: number;
}) {
  return (
    <li className="flex items-center gap-4 rounded-xl px-2 py-3 transition-colors hover:bg-[var(--surface-hover)]">
      {/* Rank — plain muted number, like the reference. */}
      <span
        aria-label={`rank ${rank}`}
        className="w-6 shrink-0 text-center text-base font-semibold tabular-nums text-themed-dim"
      >
        {rank}
      </span>

      {/* Vertical (9:16-ish) thumbnail. */}
      <div className="relative h-24 w-[4.25rem] shrink-0 overflow-hidden rounded-lg surface-secondary">
        {video.thumbnailUrl ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={video.thumbnailUrl}
            alt={video.caption ?? "Top video"}
            loading="lazy"
            className="h-full w-full object-cover"
          />
        ) : (
          <div className="flex h-full w-full items-center justify-center">
            <ImageOff className="h-5 w-5 text-themed-dim" />
          </div>
        )}
      </div>

      {/* Identity + byline + caption. */}
      <div className="min-w-0 flex-1">
        <p className="truncate text-sm font-semibold text-themed">
          {video.username
            ? `@${video.username}`
            : video.creatorName ?? "Unknown creator"}
        </p>
        {video.creatorEmail && (
          <p className="truncate text-xs text-themed-dim">
            {video.creatorEmail}
          </p>
        )}
        <p className="mt-1 flex items-center gap-1.5 text-xs">
          <PlatformInline platform={video.platform} />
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
        <p className="mt-1 truncate text-xs text-themed-muted">
          {video.caption?.trim() || "No caption"}
        </p>
      </div>

      {/* Metrics — views dominant, likes quiet beneath. */}
      <div className="shrink-0 text-right">
        <p className="text-base font-bold leading-tight tabular-nums text-themed">
          {fmtCompact(video.views)}
        </p>
        <p className="text-[11px] leading-tight text-themed-dim">views</p>
        <p className="mt-1 text-xs tabular-nums text-themed-muted">
          {fmtCompact(video.likes)} likes
        </p>
      </div>
    </li>
  );
}

/** One vertical (9:16) thumbnail tile with a views overlay + caption. */
function TopVideoCard({ video }: TopVideoCardProps) {
  return (
    <div className="group overflow-hidden rounded-xl surface-secondary">
      <div className="relative aspect-[9/16] w-full overflow-hidden bg-[var(--surface-secondary)]">
        {video.thumbnailUrl ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={video.thumbnailUrl}
            alt={video.caption ?? "Top video"}
            loading="lazy"
            className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-105"
          />
        ) : (
          <div className="flex h-full w-full items-center justify-center">
            <ImageOff className="h-6 w-6 text-themed-dim" />
          </div>
        )}

        {/* Gradient scrim for legibility. */}
        <div className="pointer-events-none absolute inset-x-0 bottom-0 h-2/3 bg-gradient-to-t from-black/70 to-transparent" />

        {/* Platform chip. */}
        <span
          className="absolute left-2 top-2 inline-flex items-center gap-1 rounded-full bg-black/55 px-2 py-0.5 text-[10px] font-medium text-white backdrop-blur"
          title={PLATFORM_LABELS[video.platform]}
        >
          <span
            aria-hidden
            className="h-1.5 w-1.5 rounded-full"
            style={{ background: platformDot(video.platform) }}
          />
          {PLATFORM_LABELS[video.platform]}
        </span>

        {/* Views + engagement readout. */}
        <div className="absolute inset-x-0 bottom-0 p-2 text-white">
          <div className="flex items-center gap-2 text-xs font-semibold tabular-nums">
            <span className="inline-flex items-center gap-1">
              <Eye className="h-3 w-3" />
              {fmtCompact(video.views)}
            </span>
            <span className="inline-flex items-center gap-1 opacity-90">
              <Heart className="h-3 w-3" />
              {fmtCompact(video.likes)}
            </span>
          </div>
        </div>
      </div>

      <div className="p-2">
        <p className="truncate text-xs font-medium text-themed">
          {video.creatorName ?? "Unknown Member"}
        </p>
        <p className="truncate text-[11px] text-themed-dim">
          {video.caption?.trim() || "No caption"} · {fmtIsoDayShort(video.postedAt)}
        </p>
      </div>
    </div>
  );
}
