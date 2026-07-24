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
 *   - `CreatorAnalyticsBands` — "Views by platform" + "Videos by platform" +
 *     "View distribution": three cards that all use the SAME shared
 *     `ChartCard` at the SAME fixed height (280), rendered as `lg:grid-cols-3`
 *     — the identical pattern the brand/community trio already proves
 *     gap-free (same component, same height, same grid). Homogeneous height
 *     within a row is what actually closes the gap; hunting for a
 *     "cleverly-matched" partner for a card of very different natural height
 *     is what kept reopening it.
 *
 * Both call the SAME endpoint (GET /api/dashboard/analytics-bands?window=30d)
 * through the shared `useAnalyticsBandsData` hook below — each mount gets its
 * OWN request (two cheap JSON fetches, not a shared cache) so both pieces
 * stay self-contained/self-healing exactly like every other dashboard
 * section (ConsistencyHeatmap, InstagramInsightsWidget, LatestPostsSection…)
 * rather than threading fetched state through page.tsx's props.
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
  PLATFORM_LABELS,
  PLATFORM_ORDER,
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
 * file header for why that's the intentional trade-off here. Exported so
 * `EngagementCard` (the Engagement-tile sparklines, `app/dashboard/
 * EngagementCard.tsx`) can be a THIRD independent mount of the same
 * endpoint, rather than a 4th ad-hoc fetch implementation.
 */
export function useAnalyticsBandsData() {
  const [data, setData] = useState<CreatorAnalyticsBandsData | null>(null);
  const [error, setError] = useState("");
  // Monotonic request id — a slow earlier load must never overwrite a newer
  // one (same discipline as every other dashboard section).
  const requestIdRef = useRef(0);

  const load = useCallback(async () => {
    const reqId = ++requestIdRef.current;
    setError("");
    try {
      const res = await fetch("/api/dashboard/analytics-bands?window=30d");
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
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  return { data, error, retry: load };
}

/**
 * Earnings over time, standalone — mounted next to the Engagement stat card
 * (`app/dashboard/page.tsx`'s "Engagement & earnings" row). Both cards are
 * "totals so far" reads of comparable height, unlike the 280px-tall
 * platform-mix chart cards this used to share a row with.
 */
export function EarningsOverTimeCard({ delay = 0.1 }: { delay?: number }) {
  const { data, error, retry } = useAnalyticsBandsData();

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
    <EarningsCard
      earnings={data.trends.earnings}
      span="last 30 days"
      delay={delay}
    />
  );
}

/**
 * "Views by platform" + "Videos by platform" + "View distribution" — three
 * equal-width, equal-HEIGHT cards (all the shared `ChartCard` at height=280),
 * one row on desktop (matches the brand/community trio's own proven-gap-free
 * `lg:grid-cols-3`).
 *
 * NO Posting-cadence card here (owner correction, 2026-07-23: "posting
 * cadence and posting consistency are basically the same thing. Get rid of
 * the posting cadence one on the creator side" — the creator dashboard
 * already has its own posting-consistency heatmap, `ConsistencyHeatmap`, a
 * full-width row up on `app/dashboard/page.tsx`). NO Earnings card here
 * either (layout restructure — see file header: it moved next to Engagement,
 * a comparable-height partner instead of these fixed-280px chart cards).
 */
export function CreatorAnalyticsBands() {
  const { data, error, retry } = useAnalyticsBandsData();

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

  return (
    <div className="space-y-5">
      <SectionHeading eyebrow="Content" title="Platform mix" />

      <div className="grid grid-cols-1 items-start gap-4 lg:grid-cols-3">
        <ChartCard
          title="Views by platform"
          subtitle="Share of total views"
          icon={PieIcon}
          accent="var(--chart-views)"
          height={280}
          delay={0.05}
        >
          {viewSlices.length === 0 ? (
            <ChartEmpty icon={PieIcon} message="No views to split yet" />
          ) : (
            <Donut
              slices={viewSlices}
              centerValue={fmtCompact(totalPlatformViews)}
              centerLabel="total views"
            />
          )}
        </ChartCard>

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
