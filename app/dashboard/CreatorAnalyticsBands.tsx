"use client";

/**
 * Creator-dashboard analytics — the brand/community chart PRIMITIVES reused
 * (not the `ContentSection` wrapper), split into two independently-mounted,
 * independently-fetching pieces so `app/dashboard/page.tsx` can place them in
 * DIFFERENT rows (layout restructure, owner: "there are still these weird
 * gaps" — #972 tried pairing "Views by platform" with the short Engagement
 * card and pairing Earnings with the two 280px-tall platform-mix charts;
 * both pairings left one side of the row much shorter than the other, and
 * gaps persisted):
 *
 *   - `EarningsOverTimeCard` — the SHARED EarningsCard alone, mounted next to
 *     the Engagement stat card on `app/dashboard/page.tsx` (both are
 *     "totals so far" cards of comparable height — Engagement even shows an
 *     Earnings tile itself, so pairing the number with its own trend line is
 *     the natural read).
 *   - `CreatorAnalyticsBands` — "Views by platform" + "Videos by platform"
 *     (each Chart | Calendar) + "View distribution": three cards, one row
 *     on desktop (`lg:grid-cols-3`). Calendar lives ON each platform card.
 *
 * Both call the SAME endpoint (GET /api/dashboard/analytics-bands) through
 * the shared `useAnalyticsBandsData` hook below, and so does `EngagementCard`.
 * Each mount keeps its OWN state, loading, error and Retry, so every piece
 * stays self-contained/self-healing like every other dashboard section
 * (ConsistencyHeatmap, InstagramInsightsWidget, LatestPostsSection…) rather
 * than threading fetched state through page.tsx's props. What they share is
 * the REQUEST: mounts that ask for the same window within
 * `BANDS_JOIN_WINDOW_MS` of its start share one fetch (see `fetchBands`). It
 * used to be three identical requests per dashboard load, 13 SQL each
 * (2026-11-16 data-architecture audit, R6).
 *
 * RANGE WIRING (owner: "the pie chart components and the new components are
 * not really changing when the time range is changing"): both pieces accept
 * the page-level `range`/`rangePending` props `app/dashboard/page.tsx`
 * already computes for every other windowed fetch on the page (`win` /
 * `customPending` — the SAME resolved values, forwarded verbatim, per the
 * existing period-propagation idiom; no new range derivation here). A range
 * change refetches with the new window; a still-incomplete custom pick skips
 * the refetch and keeps the previous data on screen, mirroring the page's
 * own `customPending` handling for /api/dashboard/views-by-campaign. Omitting
 * `range` (undefined) is the page's "All time" default state → `window=all`. `EarningsOverTimeCard`
 * additionally accepts `earningsSpan` (e.g. "last 7 days") — the human span
 * text for its subtitle, computed by the page from the SAME range key
 * (`lib/dashboard/range.ts`'s `earningsSpanLabel`) — so the Earnings card
 * stops hardcoding "last 30 days" regardless of the selector too.
 *
 * `EarningsCard`, `ChartCard`, `Donut`, and the view-distribution histogram
 * markup are the SAME primitives/components the brand/community dashboards
 * render (imported, not copied, where a shared component exists) — per the
 * parity rule, only which cards this page composes and where differs. The
 * view-distribution chart has no standalone exported component upstream (it
 * lives inline in `ContentSection`), so its ~20 lines of recharts markup are
 * reproduced here rather than editing the shared `ContentSection`/chart-kit
 * files — keeps the brand/community trio's own file untouched and its
 * rendered output byte-identical.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { chartEmptyCopy } from "@/lib/community/chart-empty-copy";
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
  AlertOctagon,
  RefreshCw,
  PieChart as PieIcon,
  BarChart3,
  CalendarDays,
  Clapperboard,
} from "lucide-react";
import {
  EarningsCard,
  SectionHeading,
  trendsEmptyInput,
} from "@/app/community/dashboard/charts/TrendsSection";
import {
  ChartCard,
  ChartEmpty,
  PLATFORM_LABELS,
  PLATFORM_ORDER,
  axisTick,
  chartTooltipStyle,
  chartTooltipItemStyle,
  chartTooltipLabelStyle,
  seqColor,
  GRID_STROKE,
} from "@/app/community/dashboard/charts/chart-kit";
import type { DonutSlice } from "@/app/community/dashboard/charts/chart-kit";
import { PlatformDonutCalendarCard } from "@/components/dashboard/PlatformMixDonutCard";
import {
  postsSeriesFromCadence,
  viewsSeriesFromBands,
} from "@/lib/analytics/month-day-grid";
import type { ContentData, TrendsData } from "@/lib/community/dashboard-types";
// Renamed on import: `lib/dashboard/range.ts` exports its OWN `DashboardWindow`
// ({from, to} ISO bounds) — an unrelated shape from `dashboard-types.ts`'s
// `DashboardWindow` ("30d" | "90d"), which this file already imports
// transitively via `TrendsData`/`ContentData`. The alias avoids the collision.
import type { DashboardWindow as AnalyticsRangeWindow } from "@/lib/dashboard/range";

/** Client mirror of `CreatorAnalyticsBandsApiResponse` (the route's shape) —
 *  client-safe types only, never the route module. */
export interface CreatorAnalyticsBandsData {
  trends: TrendsData;
  content: ContentData;
}

/** Small inline error card — same AlertOctagon + Retry treatment both
 *  self-fetching pieces below use, sized to whichever slot it renders in. */
function AnalyticsBandsError({
  error,
  onRetry,
  className,
}: {
  error: string;
  onRetry: () => void;
  className?: string;
}) {
  return (
    <div
      className={`chart-card flex flex-col items-center justify-center p-10 text-center ${className ?? ""}`}
    >
      <AlertOctagon
        className="mb-2 h-6 w-6"
        style={{ color: "var(--color-danger)" }}
        aria-hidden="true"
      />
      <p className="text-caption leading-relaxed text-themed-muted">{error}</p>
      <button
        type="button"
        onClick={onRetry}
        className="mt-3 inline-flex min-h-9 items-center gap-1.5 rounded-md border border-themed bg-[var(--surface-secondary)] px-3 text-control font-medium text-themed transition-colors duration-state ease-state hover:bg-[var(--surface-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--background)]"
      >
        <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" /> Retry
      </button>
    </div>
  );
}

/**
 * How long a bands request stays joinable, from the moment it STARTS. The
 * three dashboard mounts do not start together: `EngagementCard` mounts with
 * the page, and the two `next/dynamic` cards commit about 300 ms later (React
 * throttles a Suspense reveal; measured in the QA lane, 2026-11-18). A fast
 * request has settled by then, so a successful result stays joinable for the
 * whole window, not only while in flight. A load that starts later than this
 * (a range flipped back, a late mount) starts its own request, so nothing
 * joins a request that has hung, and no data older than this is reused.
 */
export const BANDS_JOIN_WINDOW_MS = 3_000;

type BandsRequest = {
  promise: Promise<CreatorAnalyticsBandsData>;
  startedAt: number;
};
/** Requests by URL: in flight, or succeeded inside the window. */
const sharedBands = new Map<string, BandsRequest>();

/**
 * Forget every shared request, so the next load of each card asks the server
 * again. The dashboard's manual Refresh calls this before it remounts the
 * cards: data fetched before the refresh must not be reused after it.
 */
export function forgetAnalyticsBands(): void {
  sharedBands.clear();
}

async function requestBands(url: string): Promise<CreatorAnalyticsBandsData> {
  const res = await fetch(url);
  if (!res.ok) {
    const body = await res.json().catch(() => ({ error: "Request failed" }));
    throw new Error(body.error ?? `HTTP ${res.status}`);
  }
  return (await res.json()) as CreatorAnalyticsBandsData;
}

/**
 * One request per window, shared by every mount that asks for it within
 * `BANDS_JOIN_WINDOW_MS` of its start. `fresh` (a Retry) never joins: it
 * always starts a new request, so a retry cannot wait on the hung or failed
 * request it is retrying. A failed request leaves the map as it settles, so
 * the next load after a failure is new too.
 */
function fetchBands(
  url: string,
  fresh: boolean,
): Promise<CreatorAnalyticsBandsData> {
  const now = Date.now();
  // Drop entries past the window (custom ranges make a new URL each time).
  for (const [key, old] of sharedBands) {
    if (now - old.startedAt >= BANDS_JOIN_WINDOW_MS) sharedBands.delete(key);
  }
  const live = sharedBands.get(url);
  if (!fresh && live) return live.promise;
  const entry: BandsRequest = { promise: requestBands(url), startedAt: now };
  sharedBands.set(url, entry);
  entry.promise.catch(() => {
    if (sharedBands.get(url) === entry) sharedBands.delete(url);
  });
  return entry.promise;
}

/**
 * Shared fetch+retry logic. Each caller keeps its OWN state, loading, error
 * and Retry; the request itself is shared (`fetchBands`) — see the file
 * header. Exported so `EngagementCard` (the Engagement-tile sparklines,
 * `app/dashboard/EngagementCard.tsx`) can be a THIRD mount of the same
 * endpoint, rather than a 4th ad-hoc fetch implementation.
 *
 * `range`/`pending` are `app/dashboard/page.tsx`'s own `win`/`customPending`
 * — forwarded verbatim (not re-derived). `range` present → `?from=&to=` (the
 * exact window every other windowed fetch on the page sends); `range` null
 * (the "All time" default, or before the page mounts a value) → `?window=all`,
 * a real no-lower-bound read (see the endpoint), not the 30-day window this
 * used to send while the selector said "All time". `pending` true (a custom pick still missing a bound) → skip the
 * fetch entirely and keep whatever data is already on screen, mirroring the
 * page's own `customPending` skip for /api/dashboard/views-by-campaign.
 * Both params default to the old unwired behavior (null/false) so a caller
 * that omits them — `EngagementCard`, which doesn't (yet) thread the page's
 * range selector through — still gets the all-time fetch, which IS the page's
 * default selection.
 */
export function useAnalyticsBandsData(
  range: AnalyticsRangeWindow | null = null,
  pending: boolean = false,
) {
  const [data, setData] = useState<CreatorAnalyticsBandsData | null>(null);
  const [error, setError] = useState("");
  // Subtle opacity-dim treatment while a range switch refetches (matches the
  // page's own stat-strip `isRangeLoading` idiom) — distinct from the
  // full-skeleton state, which only applies to the very first load.
  const [isRefetching, setIsRefetching] = useState(false);
  // Monotonic request id — a slow earlier load must never overwrite a newer
  // one (same discipline as every other dashboard section).
  const requestIdRef = useRef(0);

  const load = useCallback(async (fresh = false) => {
    const reqId = ++requestIdRef.current;
    setError("");
    try {
      const params = new URLSearchParams();
      if (range) {
        params.set("from", range.from);
        params.set("to", range.to);
      } else {
        // "All time" — no lower bound. NOT `window=30d`: that made the
        // selector's widest option secretly the narrowest real window (owner
        // report: "All time" highlighted while the card read "last 30 days").
        params.set("window", "all");
      }
      const json = await fetchBands(
        `/api/dashboard/analytics-bands?${params.toString()}`,
        fresh,
      );
      if (reqId !== requestIdRef.current) return;
      setData(json);
    } catch (err: unknown) {
      if (reqId !== requestIdRef.current) return;
      setError(
        err instanceof Error ? err.message : "Failed to load analytics",
      );
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [range?.from, range?.to]);

  // Retry is always a NEW request (never joins the one that failed or hung).
  // Wrapped, not `load` itself: `onClick` passes the click event as the first
  // argument.
  const retry = useCallback(() => void load(true), [load]);

  // Mount: initial fetch for whatever range is active on first render — same
  // unconditional-on-mount behavior as the page's own `refetchPayload` (a
  // custom-pending URL at mount falls through to the all-time default,
  // matching the page-level precedent rather than special-casing it here).
  // Unmount: bump the request id, so a shared request that settles after this
  // card is gone never writes its state (the other mounts still get theirs).
  useEffect(() => {
    void load();
    return () => {
      requestIdRef.current += 1;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Range switch → refetch with the new window. Skipped on mount (handled
  // above) and while a custom pick is missing a bound — the SAME dual-effect
  // + didMountRef discipline `app/dashboard/page.tsx` uses for its own
  // range-triggered refetch (`isRangeLoading`).
  const didMountRef = useRef(false);
  useEffect(() => {
    if (!didMountRef.current) {
      didMountRef.current = true;
      return;
    }
    if (pending) return;
    setIsRefetching(true);
    void load().finally(() => setIsRefetching(false));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [range?.from, range?.to, pending]);

  return { data, error, retry, isRefetching };
}

/**
 * Earnings over time, standalone — mounted next to the Engagement stat card
 * (`app/dashboard/page.tsx`'s "Engagement & earnings" row). Both cards are
 * "totals so far" reads of comparable height, unlike the 280px-tall
 * platform-mix chart cards this used to share a row with.
 */
export function EarningsOverTimeCard({
  delay = 0.1,
  range = null,
  rangePending = false,
  /** Human span text for the subtitle (e.g. "last 7 days") —
   *  `lib/dashboard/range.ts`'s `earningsSpanLabel(rangeKey)`, computed by
   *  the page from the SAME range key `range` resolves from. Defaults to the
   *  all-time label — matching the default `range` of null. */
  earningsSpan = "all-time range",
  /** The selected range has no lower bound (`rangeIsAllTime(rangeKey)`).
   *  Suppresses the empty states' "pick a longer range" advice, which is
   *  false when the range is already as wide as it goes. NOT derivable from
   *  `range === null` here: null also means a custom pick still missing a
   *  bound. */
  allTime = true,
}: {
  delay?: number;
  /** The page-level range window (`app/dashboard/page.tsx`'s `win`,
   *  forwarded verbatim), or null for "All time" (`window=all`). */
  range?: AnalyticsRangeWindow | null;
  /** The page's `customPending` — a custom pick still missing a bound;
   *  skips the refetch and keeps the current data on screen. */
  rangePending?: boolean;
  earningsSpan?: string;
  allTime?: boolean;
}) {
  const { data, error, retry, isRefetching } = useAnalyticsBandsData(
    range,
    rangePending,
  );

  if (error) {
    return <AnalyticsBandsError error={error} onRetry={retry} />;
  }

  if (!data) {
    return (
      <div
        className="chart-card skeleton-shimmer h-[280px]"
        aria-busy="true"
        aria-label="Loading earnings"
      />
    );
  }

  return (
    // Subtle dim while a range switch refetches — same opacity-60 treatment
    // as the page's own stat-strip `isRangeLoading`. The skeleton above only
    // covers the FIRST load. `EarningsCard` doesn't forward a `className` of
    // its own, so the dimming wraps it rather than reaching into the shared
    // brand/community primitive.
    <div className={isRefetching ? "opacity-60 transition-opacity" : "transition-opacity"}>
      <EarningsCard
        earnings={data.trends.earnings}
        span={earningsSpan}
        empty={trendsEmptyInput(data.trends, earningsSpan, allTime)}
        delay={delay}
      />
    </div>
  );
}

/**
 * "Views by platform" + "Videos by platform" + "View distribution" — three
 * equal-width cards, one row on desktop (`lg:grid-cols-3`). Each platform
 * card has Chart | Calendar for THAT metric (views/day, posts/day). There
 * is no standalone Posts-by-day / Views-by-day block.
 *
 * NO Posting-cadence card here (owner correction, 2026-07-23: "posting
 * cadence and posting consistency are basically the same thing. Get rid of
 * the posting cadence one on the creator side" — the creator dashboard
 * already has its own posting-consistency heatmap, `ConsistencyHeatmap`, a
 * full-width row up on `app/dashboard/page.tsx`). NO Earnings card here
 * either (layout restructure — see file header: it moved next to Engagement,
 * a comparable-height partner instead of these fixed-280px chart cards).
 */
export function CreatorAnalyticsBands({
  range = null,
  rangePending = false,
  span = "selected dates",
  /** See `EarningsOverTimeCard`'s `allTime`. Defaults false: "selected dates"
   *  is a bounded-sounding default, so the wider-range advice still applies. */
  allTime = false,
}: {
  /** The page-level range window (`app/dashboard/page.tsx`'s `win`,
   *  forwarded verbatim), or null for "All time" (`window=all`). */
  range?: AnalyticsRangeWindow | null;
  /** The page's `customPending` — a custom pick still missing a bound;
   *  skips the refetch and keeps the current data on screen. */
  rangePending?: boolean;
  /** Human span for the empty states (e.g. "last 30 days") — the page's
   *  `earningsSpanLabel(rangeKey)`, the SAME text the earnings card shows. */
  span?: string;
  allTime?: boolean;
}) {
  const { data, error, retry, isRefetching } = useAnalyticsBandsData(
    range,
    rangePending,
  );

  if (error) {
    return <AnalyticsBandsError error={error} onRetry={retry} />;
  }

  if (!data) {
    return (
      <div
        className="space-y-5"
        aria-busy="true"
        aria-label="Loading creator analytics"
      >
        {/* 3-up skeleton — Views/Videos-by-platform + View distribution. */}
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
          {Array.from({ length: 3 }).map((_, i) => (
            <div key={i} className="chart-card skeleton-shimmer h-[280px]" />
          ))}
        </div>
      </div>
    );
  }

  const { content } = data;
  // The same all-time + in-range facts the earnings card uses, so these three
  // cards say WHICH dates they cover and whether anything exists outside them
  // instead of a bare "yet".
  const emptyInput = trendsEmptyInput(data.trends, span, allTime);
  const totalPlatformViews = content.platformViews.reduce(
    (s, p) => s + p.views,
    0,
  );
  // Donut slice color: the brand-per-platform `PLATFORM_COLORS` (pink IG /
  // teal TikTok / red YouTube / blue Facebook) is deliberately kept on the
  // brand/community dashboards — those need platform brand-recognition at a
  // glance. The CREATOR dashboard's own analytics (owner directive) instead
  // stay on-palette: every slice is a shade from the SAME brand-blue ramp
  // (`seqColor`/`--chart-N`, already used for the view-distribution bars
  // below), keyed off `PLATFORM_ORDER` so a given platform gets the same
  // blue tint in both donuts. Only this file's color choice changes —
  // `PLATFORM_LABELS`/`PLATFORM_COLORS` and every other consumer of
  // chart-kit's platform palette are untouched.
  const platformBlue = (platform: (typeof PLATFORM_ORDER)[number]) =>
    seqColor(PLATFORM_ORDER.indexOf(platform));
  const viewSlices: DonutSlice[] = content.platformViews
    .filter((p) => p.views > 0)
    .map((p) => ({
      id: p.platform,
      label: PLATFORM_LABELS[p.platform],
      value: p.views,
      color: platformBlue(p.platform),
    }));
  const videoSlices: DonutSlice[] = (content.platformVideos ?? [])
    .filter((p) => p.videos > 0)
    .map((p) => ({
      id: p.platform,
      label: PLATFORM_LABELS[p.platform],
      value: p.videos,
      color: platformBlue(p.platform),
    }));
  const histData = content.viewDistribution.map((b, i) => ({ ...b, i }));
  const histEmpty = content.viewDistribution.every((b) => b.count === 0);
  const viewsSeries = viewsSeriesFromBands(
    data.trends.cadence,
    data.trends.viewsByPlatform,
  );
  const postsSeries = postsSeriesFromCadence(data.trends.cadence);
  const calendarHasData = data.trends.cadence.some((d) => d.posts > 0);
  // Subtle dim while a range switch refetches — mirrors the page's own
  // stat-strip `isRangeLoading` opacity treatment (the skeleton above only
  // covers the FIRST load).
  const refetchClassName = isRefetching
    ? "opacity-60 transition-opacity"
    : "transition-opacity";

  return (
    <div className="space-y-5">
      <SectionHeading eyebrow="Content" title="Platform mix" />

      <div className="grid grid-cols-1 items-start gap-4 lg:grid-cols-3">
        <PlatformDonutCalendarCard
          metric="views"
          slices={viewSlices}
          total={totalPlatformViews}
          chartEmpty={
            <ChartEmpty
              icon={PieIcon}
              {...chartEmptyCopy("views", emptyInput)}
            />
          }
          calendarEmpty={
            <ChartEmpty
              icon={CalendarDays}
              {...chartEmptyCopy("views", emptyInput)}
            />
          }
          calendarSeries={viewsSeries}
          calendarHasData={calendarHasData}
          span={span}
          delay={0.05}
          className={refetchClassName}
        />
        <PlatformDonutCalendarCard
          metric="videos"
          slices={videoSlices}
          total={content.totalVideosDeduped ?? 0}
          chartEmpty={
            <ChartEmpty
              icon={Clapperboard}
              {...chartEmptyCopy("posts", emptyInput)}
            />
          }
          calendarEmpty={
            <ChartEmpty
              icon={CalendarDays}
              {...chartEmptyCopy("posts", emptyInput)}
            />
          }
          calendarSeries={postsSeries}
          calendarHasData={calendarHasData}
          span={span}
          delay={0.1}
          className={refetchClassName}
        />

        <ChartCard
          title="View distribution"
          subtitle="Posts grouped by view count"
          icon={BarChart3}
          accent="var(--chart-videos)"
          height={280}
          delay={0.15}
          className={refetchClassName}
        >
          {histEmpty ? (
            <ChartEmpty
              icon={BarChart3}
              message="Nothing to group yet"
              // Three facts, and a span explains only one of them.
              // `lastPostedAt === null` means nothing has ever been published,
              // so no date range would fill this card and naming one is a
              // false lead. `allTime` means the range is already as wide as it
              // goes, so "at least one post in the all-time range" told a
              // creator to widen what cannot widen. Only a bounded range with
              // posts outside it gets the dates said out loud.
              hint={
                emptyInput.lastPostedAt === null || allTime
                  ? "This sorts your posts into view-count buckets. It needs at least one published post."
                  : `This sorts your posts into view-count buckets. It needs at least one post in the ${span}.`
              }
            />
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
    </div>
  );
}
