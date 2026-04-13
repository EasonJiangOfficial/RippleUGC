"use client";

import { useEffect, useState, useCallback } from "react";
import { GlassCard } from "@/components/ui/GlassCard";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Spinner } from "@/components/ui/Spinner";
import { motion, useMotionValue, useSpring } from "framer-motion";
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
import dayjs from "dayjs";
import relativeTime from "dayjs/plugin/relativeTime";

dayjs.extend(relativeTime);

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

function AnimatedNumber({ value }: { value: number }) {
  const motionVal = useMotionValue(0);
  const spring = useSpring(motionVal, { stiffness: 100, damping: 20, mass: 0.5 });
  const [display, setDisplay] = useState(0);

  useEffect(() => {
    motionVal.set(value);
  }, [value, motionVal]);

  useEffect(() => {
    const unsub = spring.on("change", (v) => setDisplay(Math.round(v)));
    return unsub;
  }, [spring]);

  return <>{display.toLocaleString()}</>;
}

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

  const stats = [
    { label: "Creators", value: data.totalCreators, icon: Users, color: "text-blue-500" },
    { label: "Videos", value: data.totalVideosPosted, icon: Video, color: "text-violet-500" },
    { label: "Views", value: data.totalViews, icon: Eye, color: "text-cyan-500" },
    { label: "Spent", value: data.totalSpent, icon: DollarSign, color: "text-emerald-500", prefix: "$" },
    { label: "Pending", value: data.pendingPayments, icon: Clock, color: data.pendingPayments > 0 ? "text-amber-500" : "text-themed-dim", prefix: "$" },
  ];

  // ── Render ──────────────────────────────────────────────────────────────

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-end sm:justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-themed">
            Your <span className="font-display italic text-blue-600 dark:text-blue-400">command center</span>
          </h1>
          <p className="mt-1 text-sm text-themed-muted">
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
        >
          <RefreshCw className="h-4 w-4 mr-2" />
          Refresh
        </Button>
      </div>

      {/* Compact Stat Strip */}
      <div className="surface-card p-0 overflow-hidden">
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 divide-x divide-[var(--glass-border)]">
          {stats.map((stat, i) => {
            const Icon = stat.icon;
            return (
              <motion.div
                key={stat.label}
                className="flex items-center gap-3 p-4 2xl:p-5"
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                transition={{ delay: i * 0.04 }}
              >
                <Icon className={`h-4 w-4 shrink-0 ${stat.color}`} />
                <div className="min-w-0">
                  <p className="text-xs text-themed-dim truncate">{stat.label}</p>
                  <p className="text-lg font-semibold text-themed tabular-nums">
                    {stat.prefix ?? ""}
                    <AnimatedNumber value={stat.value} />
                  </p>
                </div>
              </motion.div>
            );
          })}
        </div>
      </div>

      {/* Charts — 90-day trends for views, videos, engagements, payments */}
      {data.timeSeries && data.timeSeries.length > 0 && (
        <DashboardCharts series={data.timeSeries} />
      )}

      {/* Creator Performance Table */}
      <motion.div
        initial={{ opacity: 0, y: 12 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.35, ease: "easeOut", delay: 0.1 }}
      >
        <GlassCard>
          <div className="flex items-center gap-3 mb-6 pb-4 border-b border-themed">
            <Users className="h-5 w-5 text-blue-500 dark:text-blue-400" />
            <h2 className="text-base font-semibold text-themed">
              Creator Performance
            </h2>
            <Badge variant="glass" className="ml-auto">
              {data.creatorPerformance.length} creator
              {data.creatorPerformance.length !== 1 ? "s" : ""}
            </Badge>
          </div>

          {sortedCreators.length === 0 ? (
            <div className="flex flex-col items-center justify-center py-12 text-center">
              <Users className="h-10 w-10 text-themed-dim mb-3" />
              <p className="text-sm text-themed-muted">
                No creator activity yet. Invite creators to your campaigns to see performance data.
              </p>
            </div>
          ) : (
            <div className="overflow-x-auto -mx-6">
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
                        { field: "pendingPayment" as SortField, label: "Payment Status" },
                      ] as const
                    ).map((col) => (
                      <th
                        key={col.field}
                        className="px-4 py-3 text-left text-xs font-medium text-themed-dim uppercase tracking-wide cursor-pointer hover:text-themed transition-colors select-none"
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
                      <td className="px-4 py-3 text-sm">
                        <span className="font-medium text-themed">
                          {creator.creatorName}
                        </span>
                      </td>
                      <td className="px-4 py-3 text-sm text-themed-muted tabular-nums">
                        {creator.videosPosted}
                      </td>
                      <td className="px-4 py-3 text-sm text-themed-muted tabular-nums">
                        {creator.totalViews.toLocaleString()}
                      </td>
                      <td className="px-4 py-3 text-sm text-themed-muted tabular-nums">
                        {creator.avgViews.toLocaleString()}
                      </td>
                      <td className="px-4 py-3 text-sm font-medium text-themed tabular-nums">
                        {formatCurrency(creator.totalEarnings)}
                      </td>
                      <td className="px-4 py-3">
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
        </GlassCard>
      </motion.div>

      {/* Recent Activity */}
      <motion.div
        initial={{ opacity: 0, y: 12 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.35, ease: "easeOut", delay: 0.15 }}
      >
        <GlassCard>
          <div className="flex items-center gap-3 mb-6 pb-4 border-b border-themed">
            <Activity className="h-5 w-5 text-blue-500 dark:text-blue-400" />
            <h2 className="text-base font-semibold text-themed">
              Recent Creator Activity
            </h2>
          </div>

          <div className="space-y-2">
            {data.recentActivity.length === 0 ? (
              <div className="flex flex-col items-center justify-center py-10 text-center">
                <Activity className="h-10 w-10 text-themed-dim mb-3" />
                <p className="text-sm text-themed-muted">
                  No recent activity. Creator posts will appear here once published.
                </p>
              </div>
            ) : (
              data.recentActivity.map((item) => (
                <div
                  key={item.postId}
                  className="flex items-center justify-between rounded-lg p-4 surface-secondary hover:bg-[var(--surface-hover)] transition-colors"
                >
                  <div className="flex items-start gap-4 flex-1 min-w-0">
                    <div className="rounded-lg p-2 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400">
                      <Video className="h-4 w-4" />
                    </div>
                    <div className="flex-1 min-w-0">
                      <p className="text-sm font-medium text-themed truncate">
                        {item.creatorName}
                      </p>
                      <div className="mt-1 flex items-center gap-2 text-xs text-themed-dim flex-wrap">
                        <span>{item.campaignName}</span>
                        <span>·</span>
                        <span>{dayjs(item.publishedAt).fromNow()}</span>
                      </div>
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5 text-themed-muted">
                    <Eye className="h-4 w-4" />
                    <span className="text-sm font-medium tabular-nums">
                      {item.views.toLocaleString()}
                    </span>
                  </div>
                </div>
              ))
            )}
          </div>
        </GlassCard>
      </motion.div>
    </div>
  );
}

// ─── Charts ─────────────────────────────────────────────────────────────────

function fmtDateShort(iso: string): string {
  return dayjs(iso).format("MMM D");
}

function fmtCompact(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
  return String(n);
}

const chartTooltipStyle = {
  background: "var(--surface)",
  border: "1px solid var(--glass-border)",
  borderRadius: 8,
  fontSize: 12,
  color: "var(--glass-text)",
} as const;

interface ChartCardProps {
  title: string;
  subtitle?: string;
  icon: React.ComponentType<{ className?: string }>;
  iconColor: string;
  delay?: number;
  children: React.ReactNode;
}

function ChartCard({ title, subtitle, icon: Icon, iconColor, delay = 0, children }: ChartCardProps) {
  return (
    <motion.div
      initial={{ opacity: 0, y: 12 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.35, ease: "easeOut", delay }}
    >
      <GlassCard>
        <div className="flex items-center gap-3 mb-4 pb-4 border-b border-themed">
          <Icon className={`h-5 w-5 ${iconColor}`} />
          <div className="min-w-0">
            <h2 className="text-base font-semibold text-themed">{title}</h2>
            {subtitle && (
              <p className="text-xs text-themed-dim mt-0.5">{subtitle}</p>
            )}
          </div>
        </div>
        <div className="h-[220px]">{children}</div>
      </GlassCard>
    </motion.div>
  );
}

function DashboardCharts({ series }: { series: TimeSeriesPoint[] }) {
  // Pre-format x-axis labels once
  const data = series.map((p) => ({
    ...p,
    dateLabel: fmtDateShort(p.date),
  }));

  return (
    <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
      <ChartCard
        title="Views over time"
        subtitle="Platform views, last 90 days"
        icon={Eye}
        iconColor="text-cyan-500 dark:text-cyan-400"
        delay={0.1}
      >
        <ResponsiveContainer width="100%" height="100%">
          <AreaChart data={data} margin={{ top: 8, right: 12, bottom: 0, left: 0 }}>
            <defs>
              <linearGradient id="viewsFill" x1="0" y1="0" x2="0" y2="1">
                <stop offset="5%" stopColor="#06B6D4" stopOpacity={0.4} />
                <stop offset="95%" stopColor="#06B6D4" stopOpacity={0} />
              </linearGradient>
            </defs>
            <CartesianGrid stroke="var(--glass-border)" strokeDasharray="3 3" vertical={false} />
            <XAxis
              dataKey="dateLabel"
              tick={{ fill: "var(--glass-text-dim)", fontSize: 11 }}
              axisLine={false}
              tickLine={false}
              interval={Math.max(1, Math.floor(data.length / 6))}
            />
            <YAxis
              tick={{ fill: "var(--glass-text-dim)", fontSize: 11 }}
              axisLine={false}
              tickLine={false}
              tickFormatter={fmtCompact}
              width={44}
            />
            <Tooltip contentStyle={chartTooltipStyle} formatter={(v) => [Number(v ?? 0).toLocaleString(), "Views"]} />
            <Area type="monotone" dataKey="views" stroke="#06B6D4" strokeWidth={2} fill="url(#viewsFill)" />
          </AreaChart>
        </ResponsiveContainer>
      </ChartCard>

      <ChartCard
        title="Videos posted"
        subtitle="New videos per day, last 90 days"
        icon={Video}
        iconColor="text-violet-500 dark:text-violet-400"
        delay={0.15}
      >
        <ResponsiveContainer width="100%" height="100%">
          <BarChart data={data} margin={{ top: 8, right: 12, bottom: 0, left: 0 }}>
            <CartesianGrid stroke="var(--glass-border)" strokeDasharray="3 3" vertical={false} />
            <XAxis
              dataKey="dateLabel"
              tick={{ fill: "var(--glass-text-dim)", fontSize: 11 }}
              axisLine={false}
              tickLine={false}
              interval={Math.max(1, Math.floor(data.length / 6))}
            />
            <YAxis
              tick={{ fill: "var(--glass-text-dim)", fontSize: 11 }}
              axisLine={false}
              tickLine={false}
              allowDecimals={false}
              width={30}
            />
            <Tooltip contentStyle={chartTooltipStyle} formatter={(v) => [Number(v ?? 0), "Videos"]} />
            <Bar dataKey="videos" fill="#8B5CF6" radius={[4, 4, 0, 0]} />
          </BarChart>
        </ResponsiveContainer>
      </ChartCard>

      <ChartCard
        title="Engagement"
        subtitle="Post comments, last 90 days"
        icon={MessageSquare}
        iconColor="text-blue-500 dark:text-blue-400"
        delay={0.2}
      >
        <ResponsiveContainer width="100%" height="100%">
          <AreaChart data={data} margin={{ top: 8, right: 12, bottom: 0, left: 0 }}>
            <defs>
              <linearGradient id="engagementFill" x1="0" y1="0" x2="0" y2="1">
                <stop offset="5%" stopColor="#3B82F6" stopOpacity={0.4} />
                <stop offset="95%" stopColor="#3B82F6" stopOpacity={0} />
              </linearGradient>
            </defs>
            <CartesianGrid stroke="var(--glass-border)" strokeDasharray="3 3" vertical={false} />
            <XAxis
              dataKey="dateLabel"
              tick={{ fill: "var(--glass-text-dim)", fontSize: 11 }}
              axisLine={false}
              tickLine={false}
              interval={Math.max(1, Math.floor(data.length / 6))}
            />
            <YAxis
              tick={{ fill: "var(--glass-text-dim)", fontSize: 11 }}
              axisLine={false}
              tickLine={false}
              allowDecimals={false}
              width={30}
            />
            <Tooltip contentStyle={chartTooltipStyle} formatter={(v) => [Number(v ?? 0), "Engagements"]} />
            <Area type="monotone" dataKey="engagements" stroke="#3B82F6" strokeWidth={2} fill="url(#engagementFill)" />
          </AreaChart>
        </ResponsiveContainer>
      </ChartCard>

      <ChartCard
        title="Payments sent"
        subtitle="Amount paid per day, last 90 days"
        icon={TrendingUp}
        iconColor="text-emerald-500 dark:text-emerald-400"
        delay={0.25}
      >
        <ResponsiveContainer width="100%" height="100%">
          <BarChart data={data} margin={{ top: 8, right: 12, bottom: 0, left: 0 }}>
            <CartesianGrid stroke="var(--glass-border)" strokeDasharray="3 3" vertical={false} />
            <XAxis
              dataKey="dateLabel"
              tick={{ fill: "var(--glass-text-dim)", fontSize: 11 }}
              axisLine={false}
              tickLine={false}
              interval={Math.max(1, Math.floor(data.length / 6))}
            />
            <YAxis
              tick={{ fill: "var(--glass-text-dim)", fontSize: 11 }}
              axisLine={false}
              tickLine={false}
              tickFormatter={(v: number) => `$${fmtCompact(v)}`}
              width={50}
            />
            <Tooltip
              contentStyle={chartTooltipStyle}
              formatter={(_v, _name, ctx) => {
                const p = (ctx as { payload?: TimeSeriesPoint })?.payload;
                if (!p) return [formatCurrency(Number(_v ?? 0)), "Paid"];
                return [
                  `${formatCurrency(p.paymentAmount)} · ${p.paymentCount} payment${p.paymentCount === 1 ? "" : "s"}`,
                  "Paid",
                ];
              }}
            />
            <Bar dataKey="paymentAmount" fill="#10B981" radius={[4, 4, 0, 0]} />
          </BarChart>
        </ResponsiveContainer>
      </ChartCard>
    </div>
  );
}
