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
} from "lucide-react";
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

function AnimatedNumber({ value, prefix }: { value: number; prefix?: string }) {
  const [display, setDisplay] = useState(0);

  useEffect(() => {
    if (value === 0) {
      setDisplay(0);
      return;
    }
    const duration = 800;
    const steps = 30;
    const increment = value / steps;
    let current = 0;
    const timer = setInterval(() => {
      current += increment;
      if (current >= value) {
        setDisplay(value);
        clearInterval(timer);
      } else {
        setDisplay(Math.floor(current));
      }
    }, duration / steps);
    return () => clearInterval(timer);
  }, [value]);

  return (
    <>
      {prefix}
      {display.toLocaleString()}
    </>
  );
}

function formatCurrency(amount: number): string {
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: 0,
    maximumFractionDigits: 0,
  }).format(amount);
}

// ─── Stat Card Config ───────────────────────────────────────────────────────

function buildStatCards(data: BrandDashboardData) {
  return [
    {
      title: "Total Creators",
      value: data.totalCreators,
      icon: Users,
      gradient: "from-blue-500/20 to-blue-600/10",
      iconBg: "bg-blue-500/10 border-blue-500/20",
      iconColor: "text-blue-500 dark:text-blue-400",
    },
    {
      title: "Videos Posted",
      value: data.totalVideosPosted,
      icon: Video,
      gradient: "from-blue-600/20 to-blue-700/10",
      iconBg: "bg-blue-600/10 border-blue-600/20",
      iconColor: "text-blue-600 dark:text-blue-500",
    },
    {
      title: "Total Views",
      value: data.totalViews,
      icon: Eye,
      gradient: "from-emerald-500/20 to-emerald-600/10",
      iconBg: "bg-emerald-500/10 border-emerald-500/20",
      iconColor: "text-emerald-500 dark:text-emerald-400",
    },
    {
      title: "Total Spent",
      value: data.totalSpent,
      icon: DollarSign,
      gradient: "from-amber-500/20 to-amber-600/10",
      iconBg: "bg-amber-500/10 border-amber-500/20",
      iconColor: "text-amber-500 dark:text-amber-400",
      prefix: "$",
    },
    {
      title: "Pending Payments",
      value: data.pendingPayments,
      icon: Clock,
      gradient: "from-red-500/20 to-red-600/10",
      iconBg: "bg-red-500/10 border-red-500/20",
      iconColor: "text-red-500 dark:text-red-400",
      prefix: "$",
    },
  ] as { title: string; value: number; icon: any; gradient: string; iconBg: string; iconColor: string; prefix?: string }[];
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
          <AlertOctagon className="mx-auto h-12 w-12 text-red-400 mb-4" />
          <h2 className="text-xl font-semibold mb-2 text-themed">
            Error Loading Dashboard
          </h2>
          <p className="text-themed-muted mb-4">{error}</p>
          <Button variant="secondary" size="sm" onClick={fetchData}>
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

  const statCards = buildStatCards(data);

  // ── Render ──────────────────────────────────────────────────────────────

  return (
    <div className="space-y-8 animate-in fade-in slide-in-from-bottom-4 duration-500">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="text-3xl font-bold text-black dark:text-white">
            {data.brandName} Dashboard
          </h1>
          <p className="mt-2 text-themed-muted">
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

      {/* Overview Cards */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-5">
        {statCards.map((stat, i) => {
          const Icon = stat.icon;
          return (
            <motion.div
              key={stat.title}
              initial={{ opacity: 0, y: 20 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ delay: i * 0.05 }}
            >
              <GlassCard
                className={`flex items-center gap-4 p-5 bg-gradient-to-br ${stat.gradient}`}
              >
                <div
                  className={`rounded-xl p-3 border ${stat.iconBg} ${stat.iconColor}`}
                >
                  <Icon className="h-6 w-6" />
                </div>
                <div>
                  <p className="text-sm font-medium text-themed-muted">
                    {stat.title}
                  </p>
                  <p className="mt-0.5 text-2xl font-bold tracking-tight text-themed">
                    <AnimatedNumber
                      value={stat.value}
                      prefix={stat.prefix}
                    />
                  </p>
                </div>
              </GlassCard>
            </motion.div>
          );
        })}
      </div>

      {/* Creator Performance Table */}
      <motion.div
        initial={{ opacity: 0, y: 20 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ delay: 0.3 }}
      >
        <GlassCard>
          <div className="flex items-center gap-3 mb-6 pb-4 border-b border-themed">
            <Users className="text-blue-500 dark:text-blue-400 h-5 w-5" />
            <h2 className="text-lg font-semibold text-themed">
              Creator Performance
            </h2>
            <Badge variant="glass" className="ml-auto">
              {data.creatorPerformance.length} creator
              {data.creatorPerformance.length !== 1 ? "s" : ""}
            </Badge>
          </div>

          {sortedCreators.length === 0 ? (
            <p className="text-themed-muted text-center py-8">
              No creator activity yet. Invite creators to your campaigns to see
              performance data.
            </p>
          ) : (
            <div className="overflow-x-auto -mx-6">
              <table className="w-full min-w-[700px]">
                <thead>
                  <tr className="text-left text-xs font-semibold text-themed-dim uppercase tracking-wider">
                    {(
                      [
                        { field: "creatorName" as SortField, label: "Creator" },
                        { field: "videosPosted" as SortField, label: "Videos" },
                        {
                          field: "totalViews" as SortField,
                          label: "Total Views",
                        },
                        { field: "avgViews" as SortField, label: "Avg Views" },
                        {
                          field: "totalEarnings" as SortField,
                          label: "Earnings",
                        },
                        {
                          field: "pendingPayment" as SortField,
                          label: "Payment Status",
                        },
                      ] as const
                    ).map((col) => (
                      <th
                        key={col.field}
                        className="px-6 py-3 cursor-pointer hover:text-themed transition-colors select-none"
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
                <tbody className="divide-y divide-themed">
                  {sortedCreators.map((creator) => (
                    <tr
                      key={creator.creatorId}
                      className="hover:bg-black/[0.03] dark:hover:bg-white/[0.03] transition-colors"
                    >
                      <td className="px-6 py-4">
                        <span className="font-medium text-themed">
                          {creator.creatorName}
                        </span>
                      </td>
                      <td className="px-6 py-4 text-themed-muted">
                        {creator.videosPosted}
                      </td>
                      <td className="px-6 py-4 text-themed-muted">
                        {creator.totalViews.toLocaleString()}
                      </td>
                      <td className="px-6 py-4 text-themed-muted">
                        {creator.avgViews.toLocaleString()}
                      </td>
                      <td className="px-6 py-4 font-medium text-themed">
                        {formatCurrency(creator.totalEarnings)}
                      </td>
                      <td className="px-6 py-4">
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
        initial={{ opacity: 0, y: 20 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ delay: 0.4 }}
      >
        <GlassCard>
          <div className="flex items-center gap-3 mb-6 pb-4 border-b border-themed">
            <Activity className="text-blue-600 dark:text-blue-500 h-5 w-5" />
            <h2 className="text-lg font-semibold text-themed">
              Recent Creator Activity
            </h2>
          </div>

          <div className="space-y-3">
            {data.recentActivity.length === 0 ? (
              <p className="text-themed-muted text-center py-6">
                No recent activity. Creator posts will appear here once
                published.
              </p>
            ) : (
              data.recentActivity.map((item) => (
                <div
                  key={item.postId}
                  className="flex items-center justify-between rounded-xl p-4 bg-black/5 dark:bg-white/5 border border-themed hover:bg-black/[0.07] dark:hover:bg-white/[0.07] transition-colors"
                >
                  <div className="flex items-start gap-4 flex-1 min-w-0">
                    <div className="rounded-xl p-2.5 bg-emerald-500/10 border border-emerald-500/20 text-emerald-500 dark:text-emerald-400">
                      <Video className="h-4 w-4" />
                    </div>
                    <div className="flex-1 min-w-0">
                      <p className="font-medium text-themed truncate">
                        {item.creatorName}
                      </p>
                      <div className="mt-1 flex items-center gap-3 text-sm text-themed-dim flex-wrap">
                        <span>{item.campaignName}</span>
                        <span>-</span>
                        <span>{dayjs(item.publishedAt).fromNow()}</span>
                      </div>
                    </div>
                  </div>
                  <div className="flex items-center gap-2 text-themed-muted">
                    <Eye className="h-4 w-4" />
                    <span className="text-sm font-medium">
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
