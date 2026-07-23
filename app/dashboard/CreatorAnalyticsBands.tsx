"use client";

/**
 * Creator-dashboard analytics — the brand/community chart PRIMITIVES reused
 * (not the `ContentSection` wrapper) so the "Views by platform" donut can
 * live in a DIFFERENT slot on the page than the rest of the platform-mix
 * cards (owner, after #968 removed the old bars-based views-by-platform
 * tile: "move views by platform into the slot where the other one was
 * before… now there's this weird gap").
 *
 * Two independently-mounted, independently-fetching pieces come out of this
 * module:
 *
 *   - `ViewsByPlatformCard` — the lone donut, mounted in the Charts Row on
 *     `app/dashboard/page.tsx` (the RIGHT column, stacked under Engagement —
 *     the exact slot the pre-#968 bars-based tile used to occupy).
 *   - `CreatorAnalyticsBands` — Earnings over time (the SHARED EarningsCard)
 *     sharing a row with "Videos by platform" and "View distribution", all
 *     three equal-width (matches the brand/community trio's own
 *     `lg:grid-cols-3`, a pattern already proven gap-free there).
 *
 * Both call the SAME endpoint (GET /api/dashboard/analytics-bands) through
 * the shared `useAnalyticsBandsData` hook below — each mount gets its OWN
 * request (two cheap JSON fetches, not a shared cache) so both pieces stay
 * self-contained/self-healing exactly like every other dashboard section
 * (ConsistencyHeatmap, InstagramInsightsWidget, LatestPostsSection…) rather
 * than threading fetched state through page.tsx's props.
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
 * `range` (undefined) reproduces the OLD hardcoded `window=30d` mount fetch
 * byte-for-byte — the page's "All time" default state.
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
  Clapperboard,
} from "lucide-react";
import { EarningsCard, SectionHeading } from "@/app/community/dashboard/charts/TrendsSection";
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
  seqColor,
  GRID_STROKE,
} from "@/app/community/dashboard/charts/chart-kit";
import type { DonutSlice } from "@/app/community/dashboard/charts/chart-kit";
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
      <AlertOctagon className="mb-2 h-8 w-8 text-red-400" />
      <p className="text-sm text-themed-muted">{error}</p>
      <button
        type="button"
        onClick={onRetry}
        className="mt-3 inline-flex items-center gap-1.5 rounded-lg surface-secondary px-3 py-1.5 text-xs font-medium text-themed transition-colors hover:bg-[var(--surface-hover)]"
      >
        <RefreshCw className="h-3.5 w-3.5" /> Retry
      </button>
    </div>
  );
}

/**
 * Shared fetch+retry logic. Each caller gets its OWN request/state — see the
 * file header for why that's the intentional trade-off here.
 *
 * `range`/`pending` are `app/dashboard/page.tsx`'s own `win`/`customPending`
 * — forwarded verbatim (not re-derived). `range` present → `?from=&to=` (the
 * exact window every other windowed fetch on the page sends); `range` null
 * (the "All time" default, or before the page mounts a value) → the OLD
 * hardcoded `?window=30d` call, byte-identical to before this range was
 * wired up. `pending` true (a custom pick still missing a bound) → skip the
 * fetch entirely and keep whatever data is already on screen, mirroring the
 * page's own `customPending` skip for /api/dashboard/views-by-campaign.
 */
function useAnalyticsBandsData(
  range: AnalyticsRangeWindow | null,
  pending: boolean,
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

  const load = useCallback(async () => {
    const reqId = ++requestIdRef.current;
    setError("");
    try {
      const params = new URLSearchParams();
      if (range) {
        params.set("from", range.from);
        params.set("to", range.to);
      } else {
        params.set("window", "30d");
      }
      const res = await fetch(
        `/api/dashboard/analytics-bands?${params.toString()}`,
      );
      if (!res.ok) {
        const body = await res
          .json()
          .catch(() => ({ error: "Request failed" }));
        throw new Error(body.error ?? `HTTP ${res.status}`);
      }
      const json = (await res.json()) as CreatorAnalyticsBandsData;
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

  // Mount: initial fetch for whatever range is active on first render — same
  // unconditional-on-mount behavior as the page's own `refetchPayload` (a
  // custom-pending URL at mount falls through to the `window=30d` default,
  // matching the page-level precedent rather than special-casing it here).
  useEffect(() => {
    void load();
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

  return { data, error, retry: load, isRefetching };
}

/**
 * The "Views by platform" donut, standalone — mounted in the Charts Row's
 * right column (`app/dashboard/page.tsx`), stacked under Engagement. The
 * SOLE views-by-platform surface on the creator dashboard (owner: "just
 * replace that one with this pie chart one") — nothing else on the page
 * renders this data.
 */
export function ViewsByPlatformCard({
  delay = 0.1,
  range = null,
  rangePending = false,
}: {
  delay?: number;
  /** The page-level range window (`app/dashboard/page.tsx`'s `win`,
   *  forwarded verbatim), or null for "All time" (the old hardcoded
   *  `window=30d` fetch). */
  range?: AnalyticsRangeWindow | null;
  /** The page's `customPending` — a custom pick still missing a bound;
   *  skips the refetch and keeps the current data on screen. */
  rangePending?: boolean;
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
        className="chart-card skeleton-shimmer h-[380px]"
        aria-busy="true"
        aria-label="Loading views by platform"
      />
    );
  }

  const totalPlatformViews = data.content.platformViews.reduce(
    (s, p) => s + p.views,
    0,
  );
  const platformSlices: DonutSlice[] = data.content.platformViews
    .filter((p) => p.views > 0)
    .map((p) => ({
      id: p.platform,
      label: PLATFORM_LABELS[p.platform],
      value: p.views,
      color: PLATFORM_COLORS[p.platform],
    }));

  return (
    <ChartCard
      title="Views by platform"
      subtitle="Share of total views"
      icon={PieIcon}
      accent="var(--chart-views)"
      height={280}
      delay={delay}
      // Subtle dim while a range switch refetches — same opacity-60
      // treatment as the page's own stat-strip `isRangeLoading`. The
      // skeleton above only covers the FIRST load.
      className={isRefetching ? "opacity-60 transition-opacity" : "transition-opacity"}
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
  );
}

/**
 * Earnings over time + the remaining platform-mix pair (Videos by platform ·
 * View distribution) — three equal-width cards, one row on desktop (matches
 * the brand/community trio's own proven-gap-free `lg:grid-cols-3`).
 *
 * NO Posting-cadence card here (owner correction, 2026-07-23: "posting
 * cadence and posting consistency are basically the same thing. Get rid of
 * the posting cadence one on the creator side" — the creator dashboard
 * already has its own posting-consistency heatmap, `ConsistencyHeatmap`, one
 * band up on `app/dashboard/page.tsx`).
 */
export function CreatorAnalyticsBands({
  range = null,
  rangePending = false,
  /** Human span text for the Earnings card's subtitle (e.g. "last 7 days") —
   *  `lib/dashboard/range.ts`'s `earningsSpanLabel(rangeKey)`, computed by
   *  the page from the SAME range key `range` resolves from. Defaults to the
   *  old hardcoded copy so a caller that omits it (tests, Storybook) still
   *  renders sensible text. */
  earningsSpan = "last 30 days",
}: {
  range?: AnalyticsRangeWindow | null;
  rangePending?: boolean;
  earningsSpan?: string;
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
        {/* 3-up skeleton — Earnings + the remaining platform-mix pair. */}
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
          {Array.from({ length: 3 }).map((_, i) => (
            <div key={i} className="chart-card skeleton-shimmer h-[280px]" />
          ))}
        </div>
      </div>
    );
  }

  const { content } = data;
  const videoSlices: DonutSlice[] = (content.platformVideos ?? [])
    .filter((p) => p.videos > 0)
    .map((p) => ({
      id: p.platform,
      label: PLATFORM_LABELS[p.platform],
      value: p.videos,
      color: PLATFORM_COLORS[p.platform],
    }));
  const histData = content.viewDistribution.map((b, i) => ({ ...b, i }));
  const histEmpty = content.viewDistribution.every((b) => b.count === 0);
  // Subtle dim while a range switch refetches — mirrors the page's own
  // stat-strip `isRangeLoading` opacity treatment (the skeleton above only
  // covers the FIRST load).
  const refetchClassName = isRefetching
    ? "opacity-60 transition-opacity"
    : "transition-opacity";

  return (
    <div
      className={refetchClassName}
      aria-busy={isRefetching || undefined}
    >
      <SectionHeading eyebrow="Content" title="Earnings & platform mix" />

      <div className="mt-5 grid grid-cols-1 items-start gap-4 lg:grid-cols-3">
        <EarningsCard
          earnings={data.trends.earnings}
          span={earningsSpan}
          delay={0.05}
        />

        <ChartCard
          title="Videos by platform"
          subtitle="Posts published per platform"
          icon={Clapperboard}
          accent="var(--chart-videos)"
          height={280}
          delay={0.1}
        >
          {videoSlices.length === 0 ? (
            <ChartEmpty icon={Clapperboard} message="No videos to split yet" />
          ) : (
            <Donut
              slices={videoSlices}
              centerValue={fmtCompact(content.totalVideosDeduped ?? 0)}
              centerLabel="total videos"
              valueFormatter={(n) => String(Math.round(n))}
            />
          )}
        </ChartCard>

        <ChartCard
          title="View distribution"
          subtitle="Posts grouped by view count"
          icon={BarChart3}
          accent="var(--chart-videos)"
          height={280}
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
    </div>
  );
}
