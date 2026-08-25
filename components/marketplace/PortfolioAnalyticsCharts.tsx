"use client";

/**
 * Caller: CreatorProfileView analytics band.
 * Same non-pay charts as the creator analytics page.
 * Owner: more than the single views-over-time card. No money fields.
 */
import { BarChart3, Clapperboard, LineChart, PieChart as PieIcon } from "lucide-react";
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
  platformSliceHasData,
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

export function PortfolioAnalyticsCharts({
  profile,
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
  >;
}) {
  const views: readonly PublicViewsPoint[] = profile.viewsSeries;
  const dealViews: PublicDealViews = profile.dealViews;
  const engagement: readonly PublicEngagementPoint[] = profile.engagementSeries;
  const buckets: readonly PublicViewBucket[] = profile.viewDistribution;
  const hasViews = viewsSeriesHasData(views);
  const hasEngagement = engagementSeriesHasData(engagement);
  const hasDeals = dealViewsHasData(dealViews);
  const viewSlices = platformSlices(profile.platformViews);
  const videoSlices = platformSlices(profile.platformVideos);
  const histData = buckets.map((b, i) => ({ ...b, i }));
  const histEmpty = !viewDistributionHasData(buckets);
  const totalPlatformViews = profile.platformViews.reduce((s, p) => s + p.value, 0);
  const totalVideos = profile.platformVideos.reduce((s, p) => s + p.value, 0);

  return (
    <div className="space-y-4" data-testid="portfolio-analytics">
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <ChartCard
          title="Views over time"
          subtitle="Last 30 days"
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

        <ChartCard
          title="Engagement"
          subtitle={`${fmtCompact(profile.totalLikes)} likes · ${fmtCompact(profile.totalComments)} comments`}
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
      </div>

      <ChartCard
        title="Views by UGC Deal"
        subtitle="Last 30 days"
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

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
        <ChartCard
          title="Views by platform"
          subtitle="Share of total views"
          icon={PieIcon}
          height={platformSliceHasData(profile.platformViews) ? 280 : "auto"}
        >
          {viewSlices.length === 0 ? (
            <ChartEmpty message="Views show here once posts sync." />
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
          height={platformSliceHasData(profile.platformVideos) ? 280 : "auto"}
        >
          {videoSlices.length === 0 ? (
            <ChartEmpty message="Videos show here once posts sync." />
          ) : (
            <Donut
              slices={videoSlices}
              centerValue={fmtCompact(totalVideos)}
              centerLabel="total videos"
              valueFormatter={(n) => String(Math.round(n))}
            />
          )}
        </ChartCard>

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
      </div>
    </div>
  );
}
