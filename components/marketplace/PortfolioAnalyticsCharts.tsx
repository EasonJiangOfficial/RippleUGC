"use client";

/**
 * Caller: CreatorProfileView analytics band.
 * Same non-pay charts as the creator analytics page.
 * Owner: more than the single views-over-time card. No money fields.
 */
import { useMemo, useState } from "react";
import { BarChart3, Clapperboard, LineChart, PieChart as PieIcon } from "lucide-react";
import {
  CustomRangePicker,
  SegmentedTabs,
} from "@/components/dashboard/RangeControls";
import {
  DASHBOARD_RANGE_TABS,
  type DashboardRangeKey,
} from "@/lib/dashboard/range";
import { resolvePublicAnalytics } from "@/lib/marketplace/public-analytics";
import {
  normalizePortfolioDisplay,
  PORTFOLIO_PUBLIC_DEFAULT_RANGE,
  type PortfolioDisplay,
} from "@/lib/marketplace/profile-display";
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Line,
  LineChart as ReLineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import {
  ChartCard,
  ChartEmpty,
  Donut,
  PLATFORM_LABELS,
  PLATFORM_ORDER,
  axisTick,
  chartTooltipItemStyle,
  chartTooltipLabelStyle,
  chartTooltipStyle,
  fmtCompact,
  seqColor,
  GRID_STROKE,
} from "@/app/community/dashboard/charts/chart-kit";
import type { DonutSlice } from "@/app/community/dashboard/charts/chart-kit";
import { viewsSeriesHasData, type PublicViewsPoint } from "@/lib/marketplace/views-series";
import {
  dealViewsHasData,
  engagementSeriesHasData,
  viewDistributionHasData,
  type PublicDealViews,
  type PublicEngagementPoint,
  type PublicPlatformSlice,
  type PublicViewBucket,
} from "@/lib/marketplace/public-analytics";
import type { CreatorPublicProfile } from "@/lib/marketplace/types";

function platformSlices(rows: readonly PublicPlatformSlice[]): DonutSlice[] {
  return rows
    .filter((p) => p.value > 0)
    .map((p) => ({
      id: p.platform,
      label: PLATFORM_LABELS[p.platform],
      value: p.value,
      color: seqColor(PLATFORM_ORDER.indexOf(p.platform)),
    }));
}

function rangeSubtitle(
  range: DashboardRangeKey,
  customStart: string,
  customEnd: string,
): string {
  if (range === "1d") return "Last 24 hours";
  if (range === "1w") return "Last 7 days";
  if (range === "2w") return "Last 14 days";
  if (range === "1m") return "Last 30 days";
  if (range === "all") return "All time";
  if (customStart && customEnd) return `${customStart} to ${customEnd}`;
  return "Custom range";
}

export function PortfolioAnalyticsCharts({
  profile,
  display,
}: {
  profile: Pick<
    CreatorPublicProfile,
    | "viewsSeries"
    | "platformViews"
    | "platformVideos"
    | "viewDistribution"
    | "dealViews"
    | "engagementSeries"
    | "totalLikes"
    | "totalComments"
    | "analyticsPosts"
    | "videoCount"
  >;
  display?: PortfolioDisplay;
}) {
  const [range, setRange] = useState<DashboardRangeKey>(PORTFOLIO_PUBLIC_DEFAULT_RANGE);
  const [customStart, setCustomStart] = useState("");
  const [customEnd, setCustomEnd] = useState("");
  const flags = normalizePortfolioDisplay(display).charts;
  const computed = useMemo(
    () => resolvePublicAnalytics(profile, range, { customStart, customEnd }),
    [profile, range, customStart, customEnd],
  );

  const views: readonly PublicViewsPoint[] = computed.viewsSeries;
  const dealViews: PublicDealViews = computed.charts.dealViews;
  const engagement: readonly PublicEngagementPoint[] = computed.charts.engagementSeries;
  const buckets: readonly PublicViewBucket[] = computed.charts.viewDistribution;
  const hasViews = viewsSeriesHasData(views);
  const hasEngagement = engagementSeriesHasData(engagement);
  const hasDeals = dealViewsHasData(dealViews);
  const viewSlices = platformSlices(computed.charts.platformViews);
  const videoSlices = platformSlices(computed.charts.platformVideos);
  const histData = buckets.map((b, i) => ({ ...b, i }));
  const histEmpty = !viewDistributionHasData(buckets);
  const totalPlatformViews = computed.charts.platformViews.reduce((s, p) => s + p.value, 0);
  // The centre must be the denominator its own slices' percentages were
  // computed against. `buildPublicPlatformVideos` counts POSTS per platform —
  // a video cross-posted to Instagram and TikTok is one slice unit on each —
  // and takes its `pct` over that per-platform SUM. `uniqueVideoCount` dedupes
  // cross-posts globally, so pairing the two put slices of 10 and 10, each
  // labelled "50%", around a centre reading 10. Sum the slices instead, and
  // say "posts" — matching this card's own subtitle, "Posts published per
  // platform", and the views donut one card over, whose centre is likewise the
  // sum of its slices. The deduped video count is unaffected and still shown
  // on the KPI strip (`profile.videoCount`).
  const totalPlatformVideos = computed.charts.platformVideos.reduce(
    (s, p) => s + p.value,
    0,
  );
  const subtitle = rangeSubtitle(range, customStart, customEnd);
  const anyChart = Object.values(flags).some(Boolean);
  if (!anyChart) return null;

  return (
    <div className="space-y-4" data-testid="portfolio-analytics">
      <div className="flex flex-wrap items-center gap-3">
        <SegmentedTabs
          options={DASHBOARD_RANGE_TABS}
          value={range}
          onChange={setRange}
          ariaLabel="Analytics range"
        />
        {range === "custom" ? (
          <CustomRangePicker
            start={customStart}
            end={customEnd}
            onStart={setCustomStart}
            onEnd={setCustomEnd}
          />
        ) : null}
      </div>
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        {flags.viewsOverTime ? (
        <ChartCard
          title="Views over time"
          subtitle={subtitle}
          icon={BarChart3}
          height={hasViews ? 220 : "auto"}
        >
          {hasViews ? (
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart data={[...views]} margin={{ top: 8, right: 8, left: -16, bottom: 0 }}>
                <defs>
                  <linearGradient id="portfolioViewsFill" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor="var(--color-primary)" stopOpacity={0.28} />
                    <stop offset="100%" stopColor="var(--color-primary)" stopOpacity={0} />
                  </linearGradient>
                </defs>
                <XAxis dataKey="date" tick={axisTick} tickLine={false} axisLine={false} hide />
                <YAxis tick={axisTick} tickLine={false} axisLine={false} tickFormatter={fmtCompact} />
                <Tooltip
                  contentStyle={chartTooltipStyle}
                  itemStyle={chartTooltipItemStyle}
                  labelStyle={chartTooltipLabelStyle}
                  formatter={(value) => [fmtCompact(Number(value ?? 0)), "Views"]}
                />
                <Area
                  type="monotone"
                  dataKey="views"
                  stroke="var(--color-primary)"
                  fill="url(#portfolioViewsFill)"
                  strokeWidth={2}
                  isAnimationActive={false}
                />
              </AreaChart>
            </ResponsiveContainer>
          ) : (
            <ChartEmpty message="Views show here once posts sync." />
          )}
        </ChartCard>
        ) : null}

        {flags.engagement ? (
        <ChartCard
          title="Engagement"
          subtitle={`${fmtCompact(computed.charts.totalLikes)} likes · ${fmtCompact(computed.charts.totalComments)} comments`}
          icon={LineChart}
          height={hasEngagement ? 220 : "auto"}
        >
          {hasEngagement ? (
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart
                data={engagement.map((p) => ({ ...p, pct: p.rate * 100 }))}
                margin={{ top: 8, right: 8, left: -16, bottom: 0 }}
              >
                <XAxis dataKey="date" tick={axisTick} tickLine={false} axisLine={false} hide />
                <YAxis
                  tick={axisTick}
                  tickLine={false}
                  axisLine={false}
                  tickFormatter={(v) => `${Number(v).toFixed(0)}%`}
                />
                <Tooltip
                  contentStyle={chartTooltipStyle}
                  itemStyle={chartTooltipItemStyle}
                  labelStyle={chartTooltipLabelStyle}
                  formatter={(value) => [`${Number(value ?? 0).toFixed(1)}%`, "Engagement"]}
                />
                <Area
                  type="monotone"
                  dataKey="pct"
                  stroke="var(--chart-2)"
                  fill="color-mix(in srgb, var(--chart-2) 22%, transparent)"
                  strokeWidth={2}
                  isAnimationActive={false}
                />
              </AreaChart>
            </ResponsiveContainer>
          ) : (
            <ChartEmpty message="Engagement shows here once posts sync." />
          )}
        </ChartCard>
        ) : null}
      </div>

      {flags.dealViews ? (
      <ChartCard
        title="Views by UGC Deal"
        subtitle={subtitle}
        icon={LineChart}
        height={hasDeals ? 220 : "auto"}
      >
        {hasDeals ? (
          <ResponsiveContainer width="100%" height="100%">
            <ReLineChart data={dealViews.series} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
              <CartesianGrid stroke={GRID_STROKE} strokeDasharray="3 3" vertical={false} />
              <XAxis dataKey="date" tick={axisTick} tickLine={false} axisLine={false} hide />
              <YAxis
                width="auto"
                tick={axisTick}
                tickLine={false}
                axisLine={false}
                tickFormatter={fmtCompact}
              />
              <Tooltip
                contentStyle={chartTooltipStyle}
                itemStyle={chartTooltipItemStyle}
                labelStyle={chartTooltipLabelStyle}
                formatter={(value, name) => {
                  const deal = dealViews.deals.find((d) => d.id === name);
                  return [fmtCompact(Number(value ?? 0)), deal?.name ?? String(name)];
                }}
              />
              {dealViews.deals.map((deal, i) => (
                <Line
                  key={deal.id}
                  type="monotone"
                  dataKey={deal.id}
                  stroke={seqColor(i)}
                  strokeWidth={2}
                  dot={false}
                  isAnimationActive={false}
                />
              ))}
            </ReLineChart>
          </ResponsiveContainer>
        ) : (
          <ChartEmpty message="Views land here once a UGC deal of yours has published posts." />
        )}
      </ChartCard>
      ) : null}

      {(flags.platformViews || flags.platformVideos || flags.viewDistribution) ? (
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
        {flags.platformViews ? (
        <ChartCard
          title="Views by platform"
          subtitle="Share of total views"
          icon={PieIcon}
          height={viewSlices.length === 0 ? "auto" : 280}
        >
          {viewSlices.length === 0 ? (
            <ChartEmpty icon={PieIcon} message="Views show here once posts sync." />
          ) : (
            <Donut
              slices={viewSlices}
              centerValue={fmtCompact(totalPlatformViews)}
              centerLabel="total views"
            />
          )}
        </ChartCard>
        ) : null}

        {flags.platformVideos ? (
        <ChartCard
          title="Videos by platform"
          subtitle="Posts published per platform"
          icon={Clapperboard}
          height={videoSlices.length === 0 ? "auto" : 280}
        >
          {videoSlices.length === 0 ? (
            <ChartEmpty
              icon={Clapperboard}
              message="Videos show here once posts sync."
            />
          ) : (
            <Donut
              slices={videoSlices}
              centerValue={fmtCompact(totalPlatformVideos)}
              centerLabel="total posts"
              valueFormatter={(n) => String(Math.round(n))}
            />
          )}
        </ChartCard>
        ) : null}

        {flags.viewDistribution ? (
        <ChartCard
          title="View distribution"
          subtitle="Posts grouped by view count"
          icon={BarChart3}
          height={histEmpty ? "auto" : 280}
        >
          {histEmpty ? (
            <ChartEmpty
              message="Nothing to group yet"
              hint="This sorts posts into view-count buckets. It needs at least one published post."
            />
          ) : (
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={histData} margin={{ top: 8, right: 12, bottom: 0, left: 0 }}>
                <CartesianGrid stroke={GRID_STROKE} strokeDasharray="3 3" vertical={false} />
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
                <YAxis tick={axisTick} axisLine={false} tickLine={false} allowDecimals={false} width={34} />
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
        ) : null}
      </div>
      ) : null}
    </div>
  );
}
