"use client";

/**
 * The brand creator page's monthly earnings chart (`/brand/creators/[id]`,
 * below the matching library), on the dashboard kit's `ChartCard`.
 *
 * This file used to hold a three-card band (Views over time, Views by
 * platform, then Earnings or Posting cadence). The 2026-10-23 coach-page
 * ruling dropped the two views charts on both creator twins ("Views over
 * time" was not a trend; the donut's centre repeated Total views) and
 * replaced Posting cadence with the daily video target calendar
 * (components/org/CreatorTargetCalendar.tsx). Earnings is the one card with
 * a caller left, so it is all that remains.
 */
import {
  AreaChart,
  Area,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ResponsiveContainer,
} from "recharts";
import { BarChart3 } from "lucide-react";
import {
  ACCENT,
  ChartCard,
  ChartEmpty,
  axisInterval,
  axisTick,
  chartTooltipItemStyle,
  chartTooltipLabelStyle,
  chartTooltipStyle,
  fmtCurrency,
  fmtCurrencyCompact,
  fmtDayShort,
  GRID_STROKE,
} from "@/app/community/dashboard/charts/chart-kit";

export interface CreatorDetailEarningsMonth {
  month: string; // YYYY-MM
  earnings: number;
}

function allZero(values: number[]): boolean {
  return values.every((v) => !v);
}

export function MonthlyEarningsCard({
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
