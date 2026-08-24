"use client";

/**
 * Caller: CreatorProfileView analytics band.
 * Series: { date: "YYYY-MM-DD", views: number }[]. No money fields.
 * Owner: pull graphs from creator analytics; empty state if no series.
 */
import { BarChart3 } from "lucide-react";
import { Area, AreaChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import {
  ChartCard,
  ChartEmpty,
  axisTick,
  chartTooltipItemStyle,
  chartTooltipLabelStyle,
  chartTooltipStyle,
  fmtCompact,
} from "@/app/community/dashboard/charts/chart-kit";
import {
  viewsSeriesHasData,
  type PublicViewsPoint,
} from "@/lib/marketplace/views-series";

export function PortfolioAnalyticsCharts({
  series,
}: {
  series: readonly PublicViewsPoint[];
}) {
  const hasData = viewsSeriesHasData(series);

  return (
    <ChartCard
      title="Views over time"
      subtitle="Last 30 days"
      icon={BarChart3}
      height={hasData ? 220 : "auto"}
    >
      {hasData ? (
        <ResponsiveContainer width="100%" height="100%">
          <AreaChart data={[...series]} margin={{ top: 8, right: 8, left: -16, bottom: 0 }}>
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
  );
}
