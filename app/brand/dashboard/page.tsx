"use client";

import { useEffect, useState, useCallback } from "react";
import { GlassCard } from "@/components/ui/GlassCard";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Spinner } from "@/components/ui/Spinner";
import { motion } from "framer-motion";
import {
  Users,
  Video,
  Eye,
  DollarSign,
  Clock,
  AlertOctagon,
  ArrowUpDown,
  Activity,
  ChevronUp,
  ChevronDown,
  RefreshCw,
  MessageSquare,
  TrendingUp,
} from "lucide-react";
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
import { format } from "date-fns";
import { timeAgo } from "@/lib/relative-time";
import {
  ChartCard,
  ACCENT,
  axisTick,
  axisInterval,
  GRID_STROKE,
  chartTooltipStyle,
  chartTooltipLabelStyle,
  chartTooltipItemStyle,
  fmtCompact,
  fmtCurrency,
  fmtCurrencyCompact,
} from "@/app/community/dashboard/charts/chart-kit";
import { BrandSectionHeading, BrandKpiRow } from "@/components/brand/BrandSection";
import type { BrandKpi } from "@/components/brand/BrandSection";

// ─── Types ──────────────────────────────────────────────────────────────────

interface CreatorPerformance {
  creatorId: string;
  creatorName: string;
  videosPosted: number;
  totalViews: number;
  avgViews: number;
  totalEarnings: number;
  pendingPayment: number;
  paidAmount: number;
}

interface CreatorActivity {
  postId: string;
  creatorName: string;
  campaignName: string;
  views: number;
  publishedAt: string;
}

interface TimeSeriesPoint {
  date: string;
  views: number;
  videos: number;
  engagements: number;
  paymentCount: number;
  paymentAmount: number;
}

interface BrandDashboardData {
  brandName: string;
  totalCreators: number;
  totalVideosPosted: number;
  totalViews: number;
  totalSpent: number;
  pendingPayments: number;
  campaignCount: number;
  creatorPerformance: CreatorPerformance[];
  recentActivity: CreatorActivity[];
  timeSeries?: TimeSeriesPoint[];
}

type SortField =
  | "creatorName"
  | "videosPosted"
  | "totalViews"
  | "avgViews"
  | "totalEarnings"
  | "pendingPayment";

type SortDirection = "asc" | "desc";

// ─── Helpers ────────────────────────────────────────────────────────────────

function formatCurrency(amount: number): string {
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: 0,
    maximumFractionDigits: 0,
  }).format(amount);
}

// ─── Sort Icon ──────────────────────────────────────────────────────────────

function SortIcon({
  field,
  activeField,
  direction,
}: {
  field: SortField;
  activeField: SortField;
  direction: SortDirection;
}) {
  if (field !== activeField) {
    return <ArrowUpDown className="h-3 w-3 opacity-40" />;
  }
  return direction === "asc" ? (
    <ChevronUp className="h-3 w-3" />
  ) : (
    <ChevronDown className="h-3 w-3" />
  );
}

// ─── Main Component ─────────────────────────────────────────────────────────

export default function BrandDashboardPage() {
  const [data, setData] = useState<BrandDashboardData | null>(null);
  const [error, setError] = useState("");
  const [isLoading, setIsLoading] = useState(true);
  const [sortField, setSortField] = useState<SortField>("totalViews");
  const [sortDirection, setSortDirection] = useState<SortDirection>("desc");

  const fetchData = useCallback(async () => {
    setIsLoading(true);
    try {
      const res = await fetch("/api/brand/dashboard");
      if (!res.ok) {
        const body = await res.json().catch(() => ({ error: "Request failed" }));
        throw new Error(body.error ?? `HTTP ${res.status}`);
      }
      const json: BrandDashboardData = await res.json();
      setData(json);
      setError("");
    } catch (err: unknown) {
      const message =
        err instanceof Error ? err.message : "Failed to load dashboard";
      setError(message);
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchData();
  }, [fetchData]);

  // Sort handler
  const handleSort = (field: SortField) => {
    if (sortField === field) {
      setSortDirection((prev) => (prev === "asc" ? "desc" : "asc"));
    } else {
      setSortField(field);
      setSortDirection("desc");
    }
  };

  // Sort creators
  const sortedCreators = data
    ? [...data.creatorPerformance].sort((a, b) => {
        const aVal = a[sortField];
        const bVal = b[sortField];
        if (typeof aVal === "string" && typeof bVal === "string") {
          return sortDirection === "asc"
            ? aVal.localeCompare(bVal)
            : bVal.localeCompare(aVal);
        }
        const numA = aVal as number;
        const numB = bVal as number;
        return sortDirection === "asc" ? numA - numB : numB - numA;
      })
    : [];

  // ── Error State ─────────────────────────────────────────────────────────

  if (error) {
    return (
      <div className="flex h-[50vh] items-center justify-center">
        <GlassCard className="max-w-md text-center">
          <AlertOctagon className="mx-auto h-10 w-10 text-red-400 mb-3" />
          <h2 className="text-lg font-semibold mb-1 text-themed">
            Could not load dashboard
          </h2>
          <p className="text-themed-muted text-sm">{error}</p>
          <Button variant="primary" size="sm" className="mt-4" onClick={fetchData}>
            <RefreshCw className="h-4 w-4 mr-2" />
            Retry
          </Button>
        </GlassCard>
      </div>
    );
  }

  // ── Loading State ───────────────────────────────────────────────────────

  if (isLoading || !data) {
    return (
      <div className="flex h-[50vh] items-center justify-center">
        <Spinner size="lg" />
      </div>
    );
  }

  // Hero KPIs — same metric-card vocabulary as the community HeroKpiRow,
  // routed through the shared --chart-* accent palette.
  const kpis: BrandKpi[] = [
    {
      label: "Creators",
      value: fmtCompact(data.totalCreators),
      icon: Users,
      accent: ACCENT.members,
    },
    {
      label: "Videos",
      value: fmtCompact(data.totalVideosPosted),
      icon: Video,
      accent: ACCENT.videos,
    },
    {
      label: "Views",
      value: fmtCompact(data.totalViews),
      icon: Eye,
      accent: ACCENT.views,
    },
    {
      label: "Spent",
      value: fmtCurrency(data.totalSpent),
      icon: DollarSign,
      accent: ACCENT.earnings,
      caption:
        data.pendingPayments > 0
          ? `${formatCurrency(data.pendingPayments)} pending`
          : "All paid out",
    },
  ];

  // ── Render ──────────────────────────────────────────────────────────────

  return (
    <div className="space-y-10">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-end sm:justify-between gap-3">
        <div>
          <p className="mb-1 text-[11px] font-semibold uppercase tracking-[0.16em] text-blue-600 dark:text-blue-400">
            Brand analytics
          </p>
          <h1 className="text-3xl sm:text-4xl font-bold leading-[1.05] tracking-tight text-themed">
            Your{" "}
            <span className="font-display italic text-blue-600 dark:text-blue-400">
              command center
            </span>
          </h1>
          <p className="mt-1.5 text-sm text-themed-muted">
            {data.campaignCount} active campaign
            {data.campaignCount !== 1 ? "s" : ""} across{" "}
            {data.totalCreators} creator
            {data.totalCreators !== 1 ? "s" : ""}
          </p>
        </div>
        <Button
          variant="ghost"
          size="sm"
          className="border border-themed"
          onClick={fetchData}
          disabled={isLoading}
        >
          <RefreshCw
            className={`h-4 w-4 mr-2 ${isLoading ? "animate-spin" : ""}`}
          />
          {isLoading ? "Refreshing…" : "Refresh"}
        </Button>
      </div>

      {/* Hero KPI row */}
      <BrandKpiRow kpis={kpis} />

      {/* Trends — 90-day series for views, videos, engagement, payments. */}
      {data.timeSeries && data.timeSeries.length > 0 && (
        <section className="space-y-5">
          <BrandSectionHeading
            eyebrow="Trends"
            title="Program activity"
          />
          <DashboardCharts series={data.timeSeries} />
        </section>
      )}

      {/* Creators band — performance table. */}
      <section className="space-y-5">
        <BrandSectionHeading
          eyebrow="Creators"
          title="Creator performance"
          action={
            <Badge variant="glass">
              {data.creatorPerformance.length} creator
              {data.creatorPerformance.length !== 1 ? "s" : ""}
            </Badge>
          }
        />

        <motion.div
          initial={{ opacity: 0, y: 14 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.4, ease: [0.16, 1, 0.3, 1] }}
          className="chart-card overflow-hidden"
        >
          {sortedCreators.length === 0 ? (
            <div className="flex flex-col items-center justify-center py-12 text-center">
              <Users className="h-10 w-10 text-themed-dim mb-3" />
              <p className="text-sm text-themed-muted">
                No creator activity yet. Invite creators to your campaigns to see
                performance data.
              </p>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[700px]">
                <thead>
                  <tr className="border-b border-themed">
                    {(
                      [
                        { field: "creatorName" as SortField, label: "Creator" },
                        { field: "videosPosted" as SortField, label: "Videos" },
                        { field: "totalViews" as SortField, label: "Total Views" },
                        { field: "avgViews" as SortField, label: "Avg Views" },
                        { field: "totalEarnings" as SortField, label: "Earnings" },
                        {
                          field: "pendingPayment" as SortField,
                          label: "Payment Status",
                        },
                      ] as const
                    ).map((col) => (
                      <th
                        key={col.field}
                        className="px-5 py-3.5 text-left text-[11px] font-semibold text-themed-dim uppercase tracking-wide cursor-pointer hover:text-themed transition-colors select-none"
                        onClick={() => handleSort(col.field)}
                      >
                        <div className="flex items-center gap-1.5">
                          {col.label}
                          <SortIcon
                            field={col.field}
                            activeField={sortField}
                            direction={sortDirection}
                          />
                        </div>
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {sortedCreators.map((creator) => (
                    <tr
                      key={creator.creatorId}
                      className="border-b border-themed last:border-0 hover:bg-[var(--surface-hover)] transition-colors"
                    >
                      <td className="px-5 py-3.5 text-sm">
                        <span className="font-medium text-themed">
                          {creator.creatorName}
                        </span>
                      </td>
                      <td className="px-5 py-3.5 text-sm text-themed-muted nums">
                        {creator.videosPosted}
                      </td>
                      <td className="px-5 py-3.5 text-sm text-themed-muted nums">
                        {creator.totalViews.toLocaleString()}
                      </td>
                      <td className="px-5 py-3.5 text-sm text-themed-muted nums">
                        {creator.avgViews.toLocaleString()}
                      </td>
                      <td className="px-5 py-3.5 text-sm font-medium text-themed nums">
                        {formatCurrency(creator.totalEarnings)}
                      </td>
                      <td className="px-5 py-3.5">
                        {creator.pendingPayment > 0 ? (
                          <Badge variant="warning">
                            {formatCurrency(creator.pendingPayment)} pending
                          </Badge>
                        ) : creator.paidAmount > 0 ? (
                          <Badge variant="success">Paid</Badge>
                        ) : (
                          <Badge variant="glass">No payments</Badge>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </motion.div>
      </section>

      {/* Activity band — recent creator posts. */}
      <section className="space-y-5">
        <BrandSectionHeading eyebrow="Activity" title="Recent creator posts" />

        <motion.div
          initial={{ opacity: 0, y: 14 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.4, ease: [0.16, 1, 0.3, 1], delay: 0.05 }}
          className="chart-card p-5 sm:p-6"
        >
          <div className="space-y-2">
            {data.recentActivity.length === 0 ? (
              <div className="flex flex-col items-center justify-center py-10 text-center">
                <Activity className="h-10 w-10 text-themed-dim mb-3" />
                <p className="text-sm text-themed-muted">
                  No recent activity. Creator posts will appear here once
                  published.
                </p>
              </div>
            ) : (
              data.recentActivity.map((item) => (
                <div
                  key={item.postId}
                  className="flex items-center justify-between rounded-lg p-4 surface-secondary hover:bg-[var(--surface-hover)] transition-colors"
                >
                  <div className="flex items-start gap-4 flex-1 min-w-0">
                    <span
                      aria-hidden
                      className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg"
                      style={{
                        background: `color-mix(in srgb, ${ACCENT.videos} 14%, transparent)`,
                        color: ACCENT.videos,
                      }}
                    >
                      <Video className="h-4 w-4" />
                    </span>
                    <div className="flex-1 min-w-0">
                      <p className="text-sm font-medium text-themed truncate">
                        {item.creatorName}
                      </p>
                      <div className="mt-1 flex items-center gap-2 text-xs text-themed-dim flex-wrap">
                        <span>{item.campaignName}</span>
                        <span>·</span>
                        <span>{timeAgo(item.publishedAt)}</span>
                      </div>
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5 text-themed-muted">
                    <Eye className="h-4 w-4" />
                    <span className="text-sm font-medium nums">
                      {item.views.toLocaleString()}
                    </span>
                  </div>
                </div>
              ))
            )}
          </div>
        </motion.div>
      </section>
    </div>
  );
}

// ─── Charts ─────────────────────────────────────────────────────────────────

function fmtDateShort(iso: string): string {
  return format(new Date(iso), "MMM d");
}

function DashboardCharts({ series }: { series: TimeSeriesPoint[] }) {
  // Pre-format x-axis labels once
  const data = series.map((p) => ({
    ...p,
    dateLabel: fmtDateShort(p.date),
  }));
  const interval = axisInterval(data.length);

  return (
    <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
      <ChartCard
        title="Views over time"
        subtitle="Platform views, last 90 days"
        icon={Eye}
        accent={ACCENT.views}
        delay={0.05}
      >
        <ResponsiveContainer width="100%" height="100%">
          <AreaChart data={data} margin={{ top: 8, right: 12, bottom: 0, left: 0 }}>
            <defs>
              <linearGradient id="brandViewsFill" x1="0" y1="0" x2="0" y2="1">
                <stop offset="5%" stopColor={ACCENT.views} stopOpacity={0.35} />
                <stop offset="95%" stopColor={ACCENT.views} stopOpacity={0} />
              </linearGradient>
            </defs>
            <CartesianGrid stroke={GRID_STROKE} strokeDasharray="3 3" vertical={false} />
            <XAxis
              dataKey="dateLabel"
              tick={axisTick}
              axisLine={false}
              tickLine={false}
              interval={interval}
            />
            <YAxis
              tick={axisTick}
              axisLine={false}
              tickLine={false}
              tickFormatter={fmtCompact}
              width={44}
            />
            <Tooltip
              contentStyle={chartTooltipStyle}
              labelStyle={chartTooltipLabelStyle}
              itemStyle={chartTooltipItemStyle}
              formatter={(v) => [Number(v ?? 0).toLocaleString(), "Views"]}
            />
            <Area
              type="monotone"
              dataKey="views"
              stroke={ACCENT.views}
              strokeWidth={2}
              fill="url(#brandViewsFill)"
            />
          </AreaChart>
        </ResponsiveContainer>
      </ChartCard>

      <ChartCard
        title="Videos posted"
        subtitle="New videos per day, last 90 days"
        icon={Video}
        accent={ACCENT.videos}
        delay={0.1}
      >
        <ResponsiveContainer width="100%" height="100%">
          <BarChart data={data} margin={{ top: 8, right: 12, bottom: 0, left: 0 }}>
            <CartesianGrid stroke={GRID_STROKE} strokeDasharray="3 3" vertical={false} />
            <XAxis
              dataKey="dateLabel"
              tick={axisTick}
              axisLine={false}
              tickLine={false}
              interval={interval}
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
              labelStyle={chartTooltipLabelStyle}
              itemStyle={chartTooltipItemStyle}
              formatter={(v) => [Number(v ?? 0), "Videos"]}
            />
            <Bar dataKey="videos" fill={ACCENT.videos} radius={[4, 4, 0, 0]} />
          </BarChart>
        </ResponsiveContainer>
      </ChartCard>

      <ChartCard
        title="Engagement"
        subtitle="Post comments, last 90 days"
        icon={MessageSquare}
        accent={ACCENT.members}
        delay={0.15}
      >
        <ResponsiveContainer width="100%" height="100%">
          <AreaChart data={data} margin={{ top: 8, right: 12, bottom: 0, left: 0 }}>
            <defs>
              <linearGradient id="brandEngagementFill" x1="0" y1="0" x2="0" y2="1">
                <stop offset="5%" stopColor={ACCENT.members} stopOpacity={0.35} />
                <stop offset="95%" stopColor={ACCENT.members} stopOpacity={0} />
              </linearGradient>
            </defs>
            <CartesianGrid stroke={GRID_STROKE} strokeDasharray="3 3" vertical={false} />
            <XAxis
              dataKey="dateLabel"
              tick={axisTick}
              axisLine={false}
              tickLine={false}
              interval={interval}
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
              labelStyle={chartTooltipLabelStyle}
              itemStyle={chartTooltipItemStyle}
              formatter={(v) => [Number(v ?? 0), "Engagements"]}
            />
            <Area
              type="monotone"
              dataKey="engagements"
              stroke={ACCENT.members}
              strokeWidth={2}
              fill="url(#brandEngagementFill)"
            />
          </AreaChart>
        </ResponsiveContainer>
      </ChartCard>

      <ChartCard
        title="Payments sent"
        subtitle="Amount paid per day, last 90 days"
        icon={TrendingUp}
        accent={ACCENT.earnings}
        delay={0.2}
      >
        <ResponsiveContainer width="100%" height="100%">
          <BarChart data={data} margin={{ top: 8, right: 12, bottom: 0, left: 0 }}>
            <CartesianGrid stroke={GRID_STROKE} strokeDasharray="3 3" vertical={false} />
            <XAxis
              dataKey="dateLabel"
              tick={axisTick}
              axisLine={false}
              tickLine={false}
              interval={interval}
            />
            <YAxis
              tick={axisTick}
              axisLine={false}
              tickLine={false}
              tickFormatter={fmtCurrencyCompact}
              width={50}
            />
            <Tooltip
              contentStyle={chartTooltipStyle}
              labelStyle={chartTooltipLabelStyle}
              itemStyle={chartTooltipItemStyle}
              formatter={(_v, _name, ctx) => {
                const p = (ctx as { payload?: TimeSeriesPoint })?.payload;
                if (!p) return [formatCurrency(Number(_v ?? 0)), "Paid"];
                return [
                  `${formatCurrency(p.paymentAmount)} · ${p.paymentCount} payment${p.paymentCount === 1 ? "" : "s"}`,
                  "Paid",
                ];
              }}
            />
            <Bar
              dataKey="paymentAmount"
              fill={ACCENT.earnings}
              radius={[4, 4, 0, 0]}
            />
          </BarChart>
        </ResponsiveContainer>
      </ChartCard>
    </div>
  );
}
