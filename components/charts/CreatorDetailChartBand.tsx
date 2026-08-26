"use client";

/**
 * Compact analytics band for brand/community creator-detail pages.
 *
 * Replaces the three stacked full-width GlassCard + recharts blocks with the
 * SAME dashboard primitives (`ChartCard`, `Donut`, cadence/earnings cards)
 * used on brand/community/creator dashboards — one `lg:grid-cols-3` row
 * instead of a vertical chart wall.
 */
import {
  AreaChart,
  Area,
  BarChart,
  Bar,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ResponsiveContainer,
} from "recharts";
import {
  BarChart3,
  CalendarDays,
  Eye,
  PieChart as PieIcon,
} from "lucide-react";
import {
  ACCENT,
  ChartCard,
  ChartEmpty,
  Donut,
  PLATFORM_COLORS,
  PLATFORM_LABELS,
  PLATFORM_ORDER,
  axisInterval,
  axisTick,
  chartTooltipItemStyle,
  chartTooltipLabelStyle,
  chartTooltipStyle,
  fmtCompact,
  fmtCurrency,
  fmtCurrencyCompact,
  fmtDayShort,
  GRID_STROKE,
} from "@/app/community/dashboard/charts/chart-kit";
import type { DonutSlice } from "@/app/community/dashboard/charts/chart-kit";
import type { DashboardPlatform } from "@/lib/community/dashboard-types";

export interface CreatorDetailViewsPoint {
  date: string;
  views: number;
}

export interface CreatorDetailPlatformViews {
  instagram: number;
  tiktok: number;
  youtube?: number;
  facebook?: number;
}

export interface CreatorDetailEarningsMonth {
  month: string; // YYYY-MM
  earnings: number;
}

export interface CreatorDetailCadencePoint {
  date: string;
  posts: number;
}

type BrandProps = {
  variant: "brand";
  viewsOverTime: CreatorDetailViewsPoint[];
  viewsPerPlatform: CreatorDetailPlatformViews;
  earningsPerMonth: CreatorDetailEarningsMonth[];
};

type CommunityProps = {
  variant: "community";
  viewsOverTime: CreatorDetailViewsPoint[];
  viewsPerPlatform: CreatorDetailPlatformViews;
  postFrequency: CreatorDetailCadencePoint[];
};

export type CreatorDetailChartBandProps = BrandProps | CommunityProps;

function allZero(values: number[]): boolean {
  return values.every((v) => !v);
}

function platformSlices(views: CreatorDetailPlatformViews): DonutSlice[] {
  const byPlatform: Record<DashboardPlatform, number> = {
    INSTAGRAM: views.instagram,
    TIKTOK: views.tiktok,
    YOUTUBE: views.youtube ?? 0,
    FACEBOOK: views.facebook ?? 0,
  };
  return PLATFORM_ORDER.filter((p) => byPlatform[p] > 0).map((p) => ({
    id: p,
    label: PLATFORM_LABELS[p],
    value: byPlatform[p],
    color: PLATFORM_COLORS[p],
  }));
}

function ViewsOverTimeCard({
  series,
}: {
  series: CreatorDetailViewsPoint[];
}) {
  const data = series.map((p) => ({
    ...p,
    label: fmtDayShort(p.date),
  }));
  const empty = allZero(data.map((p) => p.views));

  return (
    <ChartCard
      title="Views over time"
      subtitle="Daily views · last 90 days"
      icon={Eye}
      accent="var(--chart-views)"
      height={280}
      delay={0.05}
    >
      {empty ? (
        <ChartEmpty
          icon={Eye}
          message="No views in the last 90 days"
          hint="Nothing this creator published in the last 90 days has views yet. Anything older sits outside this chart."
        />
      ) : (
        <ResponsiveContainer width="100%" height="100%">
          <AreaChart
            data={data}
            margin={{ top: 8, right: 12, bottom: 0, left: 0 }}
          >
            <defs>
              <linearGradient
                id="fill-creator-detail-views"
                x1="0"
                y1="0"
                x2="0"
                y2="1"
              >
                <stop offset="5%" stopColor={ACCENT.views} stopOpacity={0.4} />
                <stop offset="95%" stopColor={ACCENT.views} stopOpacity={0} />
              </linearGradient>
            </defs>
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
              interval={axisInterval(data.length)}
              minTickGap={16}
            />
            <YAxis
              tick={axisTick}
              axisLine={false}
              tickLine={false}
              tickFormatter={fmtCompact}
              width={48}
            />
            <Tooltip
              contentStyle={chartTooltipStyle}
              itemStyle={chartTooltipItemStyle}
              labelStyle={chartTooltipLabelStyle}
              formatter={(v) => [fmtCompact(Number(v ?? 0)), "Views"]}
            />
            <Area
              type="monotone"
              dataKey="views"
              stroke={ACCENT.views}
              strokeWidth={2}
              fill="url(#fill-creator-detail-views)"
            />
          </AreaChart>
        </ResponsiveContainer>
      )}
    </ChartCard>
  );
}

function ViewsByPlatformCard({
  viewsPerPlatform,
}: {
  viewsPerPlatform: CreatorDetailPlatformViews;
}) {
  const slices = platformSlices(viewsPerPlatform);
  const total = slices.reduce((s, p) => s + p.value, 0);

  return (
    <ChartCard
      title="Views by platform"
      subtitle="Share of total views"
      icon={PieIcon}
      accent="var(--chart-views)"
      height={280}
      delay={0.1}
    >
      {slices.length === 0 ? (
        <ChartEmpty
          icon={PieIcon}
          message="No views to split yet"
          hint="This splits the creator's views across Instagram, TikTok and YouTube. It fills in once their posts have views."
        />
      ) : (
        <Donut
          slices={slices}
          centerValue={fmtCompact(total)}
          centerLabel="total views"
        />
      )}
    </ChartCard>
  );
}

function MonthlyEarningsCard({
  earningsPerMonth,
}: {
  earningsPerMonth: CreatorDetailEarningsMonth[];
}) {
  const data = earningsPerMonth.map((p) => ({
    earnings: p.earnings,
    label: fmtDayShort(`${p.month}-01`).replace(/\s+\d+$/, ""),
  }));
  const empty = allZero(data.map((p) => p.earnings));

  return (
    <ChartCard
      title="Earnings over time"
      subtitle="Accrued per month · last 12 months"
      icon={BarChart3}
      accent="var(--chart-earnings)"
      height={280}
      delay={0.15}
    >
      {empty ? (
        <ChartEmpty
          icon={BarChart3}
          message="No earnings in the last 12 months"
          hint="This creator has not accrued anything in these months. Either they have not published on a paid UGC deal, or the UGC deal has no pay rate set."
        />
      ) : (
        <ResponsiveContainer width="100%" height="100%">
          <AreaChart
            data={data}
            margin={{ top: 8, right: 12, bottom: 0, left: 0 }}
          >
            <defs>
              <linearGradient
                id="fill-creator-detail-earnings"
                x1="0"
                y1="0"
                x2="0"
                y2="1"
              >
                <stop
                  offset="5%"
                  stopColor={ACCENT.earnings}
                  stopOpacity={0.4}
                />
                <stop
                  offset="95%"
                  stopColor={ACCENT.earnings}
                  stopOpacity={0}
                />
              </linearGradient>
            </defs>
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
              interval={axisInterval(data.length)}
              minTickGap={16}
            />
            <YAxis
              tick={axisTick}
              axisLine={false}
              tickLine={false}
              tickFormatter={fmtCurrencyCompact}
              width={48}
            />
            <Tooltip
              contentStyle={chartTooltipStyle}
              itemStyle={chartTooltipItemStyle}
              labelStyle={chartTooltipLabelStyle}
              formatter={(v) => [fmtCurrency(Number(v ?? 0)), "Earnings"]}
            />
            <Area
              type="monotone"
              dataKey="earnings"
              stroke={ACCENT.earnings}
              strokeWidth={2}
              fill="url(#fill-creator-detail-earnings)"
            />
          </AreaChart>
        </ResponsiveContainer>
      )}
    </ChartCard>
  );
}

function PostingCadenceBarsCard({
  postFrequency,
}: {
  postFrequency: CreatorDetailCadencePoint[];
}) {
  const data = postFrequency.map((p) => ({
    ...p,
    label: fmtDayShort(p.date),
  }));
  const empty = allZero(data.map((p) => p.posts));

  return (
    <ChartCard
      title="Posting cadence"
      subtitle="Posts per day · last 90 days"
      icon={CalendarDays}
      accent="var(--chart-videos)"
      height={280}
      delay={0.15}
    >
      {empty ? (
        <ChartEmpty
          icon={CalendarDays}
          message="No posts in the last 90 days"
          hint="This creator has not published in the last 90 days. Anything older sits outside this chart."
        />
      ) : (
        <ResponsiveContainer width="100%" height="100%">
          <BarChart
            data={data}
            margin={{ top: 8, right: 8, bottom: 0, left: 0 }}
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
              interval={axisInterval(data.length)}
              minTickGap={16}
            />
            <YAxis
              tick={axisTick}
              axisLine={false}
              tickLine={false}
              allowDecimals={false}
              width={30}
            />
            <Tooltip
              contentStyle={chartTooltipStyle}
              itemStyle={chartTooltipItemStyle}
              labelStyle={chartTooltipLabelStyle}
              cursor={{ fill: "var(--surface-hover)", radius: 4 }}
              formatter={(v) => [Number(v ?? 0), "Posts"]}
            />
            <Bar
              dataKey="posts"
              fill={ACCENT.videos}
              radius={[4, 4, 0, 0]}
              maxBarSize={28}
            />
          </BarChart>
        </ResponsiveContainer>
      )}
    </ChartCard>
  );
}

export function CreatorDetailChartBand(props: CreatorDetailChartBandProps) {
  return (
    <div className="grid grid-cols-1 items-start gap-4 lg:grid-cols-3">
      <ViewsOverTimeCard series={props.viewsOverTime} />
      <ViewsByPlatformCard viewsPerPlatform={props.viewsPerPlatform} />
      {props.variant === "brand" ? (
        <MonthlyEarningsCard earningsPerMonth={props.earningsPerMonth} />
      ) : (
        <PostingCadenceBarsCard postFrequency={props.postFrequency} />
      )}
    </div>
  );
}
