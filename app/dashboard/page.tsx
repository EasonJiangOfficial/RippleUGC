"use client";

import { useEffect, useState, useCallback } from "react";
import { useSearchParams } from "next/navigation";
import { useSession } from "next-auth/react";
import Link from "next/link";
import { GlassCard } from "@/components/ui/GlassCard";
import { Button } from "@/components/ui/Button";
import { Spinner } from "@/components/ui/Spinner";
import { Confetti } from "@/components/ui/Confetti";
import { useToast } from "@/lib/toast-context";
import { motion } from "framer-motion";
import {
  AreaChart,
  Area,
  LineChart,
  Line,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ResponsiveContainer,
} from "recharts";
import {
  CalendarClock,
  CheckCircle2,
  AlertOctagon,
  Activity,
  Eye,
  DollarSign,
  TrendingUp,
  RefreshCw,
  PlusCircle,
  Folders,
  Share2,
  Instagram,
} from "lucide-react";
import { PostCard } from "@/components/posts/PostCard";
import dayjs from "dayjs";
import relativeTime from "dayjs/plugin/relativeTime";

dayjs.extend(relativeTime);

interface DashboardData {
  scheduledCount: number;
  publishedToday: number;
  publishedThisWeek: number;
  failedTotal: number;
  totalPosted: number;
  totalViews: number;
  totalLikes: number;
  totalComments: number;
  platformPostCount: number;
  totalEarnings: number;
  instagramViews: number;
  tiktokViews: number;
  refreshCount: number;
  maxRefreshes: number;
  canRefresh: boolean;
  recentPosts: any[];
  campaigns: any[];
}

function AnimatedNumber({ value }: { value: number }) {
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

  return <>{display.toLocaleString()}</>;
}

function getGreeting(): string {
  const hour = new Date().getHours();
  if (hour < 12) return "Good morning";
  if (hour < 17) return "Good afternoon";
  return "Good evening";
}

function TikTokIcon({ className }: { className?: string }) {
  return (
    <svg
      className={className}
      viewBox="0 0 448 512"
      xmlns="http://www.w3.org/2000/svg"
      fill="currentColor"
    >
      <path d="M448,209.91a210.06,210.06,0,0,1-122.77-39.25V349.38A162.55,162.55,0,1,1,185,188.31V278.2a74.62,74.62,0,1,0,52.23,71.18V0l88,0a121.18,121.18,0,0,0,1.86,22.17h0A122.18,122.18,0,0,0,381,102.39a121.43,121.43,0,0,0,67,20.14Z" />
    </svg>
  );
}

export default function DashboardPage() {
  const { data: session } = useSession();
  const searchParams = useSearchParams();
  const toast = useToast();
  const [data, setData] = useState<DashboardData | null>(null);
  const [error, setError] = useState("");
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [showConfetti, setShowConfetti] = useState(false);
  const [viewRange, setViewRange] = useState<"7" | "30" | "90">("30");
  const [campaignViewData, setCampaignViewData] = useState<{ campaigns: any[]; data: any[] } | null>(null);

  const isDemo = searchParams.get("demo") === "true";

  const fetchData = useCallback(async () => {
    try {
      const res = await fetch(`/api/dashboard${isDemo ? "?demo=true" : ""}`);
      if (!res.ok) throw new Error("Failed to fetch dashboard data");
      const json = await res.json();
      setData(json);
    } catch (err: any) {
      setError(err.message);
    }
  }, [isDemo]);

  useEffect(() => {
    fetchData();
  }, [fetchData]);

  useEffect(() => {
    fetch(`/api/dashboard/views-by-campaign?range=${viewRange}`)
      .then(res => res.json())
      .then(setCampaignViewData)
      .catch(console.error);
  }, [viewRange]);

  // Show success toast when redirected from Stripe after upgrade
  useEffect(() => {
    if (searchParams.get("upgraded") === "true") {
      toast.success("Welcome to Pro! All features are now unlocked.");
      setShowConfetti(true);
      // Clean up URL
      window.history.replaceState({}, "", "/dashboard");
    }
  }, [searchParams]);

  const handleRefresh = async () => {
    if (!data?.canRefresh) {
      toast.warning(
        `Daily refresh limit reached (0/${data?.maxRefreshes} remaining).`
      );
      return;
    }
    setIsRefreshing(true);
    try {
      const res = await fetch("/api/dashboard", { method: "POST" });
      const json = await res.json();
      if (!res.ok) {
        toast.error(json.error || "Refresh failed");
      } else {
        toast.success(`Refreshed views for ${json.updated} posts`);
        await fetchData();
      }
    } catch {
      toast.error("Could not refresh views");
    } finally {
      setIsRefreshing(false);
    }
  };

  if (error) {
    return (
      <div className="flex h-[50vh] items-center justify-center">
        <GlassCard className="max-w-md text-center">
          <AlertOctagon className="mx-auto h-12 w-12 text-red-400 mb-4" />
          <h2 className="text-xl font-semibold mb-2 text-themed">
            Error Loading Dashboard
          </h2>
          <p className="text-themed-muted">{error}</p>
        </GlassCard>
      </div>
    );
  }

  if (!data) {
    return (
      <div className="flex h-[50vh] items-center justify-center">
        <Spinner size="lg" />
      </div>
    );
  }

  const statCards = [
    {
      title: "Total Posted",
      value: data.totalPosted,
      icon: CheckCircle2,
      color: "text-emerald-500 dark:text-emerald-400",
    },
    {
      title: "Scheduled",
      value: data.scheduledCount,
      icon: CalendarClock,
      color: "text-blue-500 dark:text-blue-400",
    },
    {
      title: "Total Views",
      value: data.totalViews,
      icon: Eye,
      color: "text-blue-600 dark:text-blue-500",
    },
    {
      title: "Earnings",
      value: data.totalEarnings,
      icon: DollarSign,
      color: "text-amber-500 dark:text-amber-400",
      prefix: "$",
    },
    {
      title: "This Week",
      value: data.publishedThisWeek,
      icon: TrendingUp,
      color: "text-cyan-500 dark:text-cyan-400",
    },
    {
      title: "Failed",
      value: data.failedTotal,
      icon: AlertOctagon,
      color: "text-red-500 dark:text-red-400",
    },
  ];

  const viewsChartData = [
    { name: "Instagram", views: data.instagramViews },
    { name: "TikTok", views: data.tiktokViews },
  ];

  return (
    <div className="space-y-8 animate-in fade-in slide-in-from-bottom-4 duration-500">
      {/* Greeting Banner */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="text-3xl font-bold text-black dark:text-white">
            {getGreeting()}, {session?.user?.name || "Creator"}
          </h1>
          <p className="mt-2 text-themed-muted">
            Here&apos;s your content performance at a glance.
          </p>
        </div>
        <div className="flex items-center gap-3">
          <Button
            variant="ghost"
            size="sm"
            className="border border-themed"
            onClick={handleRefresh}
            isLoading={isRefreshing}
            data-tutorial="refresh-views"
          >
            <RefreshCw className="h-4 w-4 mr-2" />
            Refresh Views
          </Button>
          <span className="text-xs text-themed-dim">
            {data.maxRefreshes - data.refreshCount}/{data.maxRefreshes} remaining
          </span>
        </div>
      </div>

      {/* Confetti overlay */}
      <Confetti active={showConfetti} onComplete={() => setShowConfetti(false)} />

      {/* Stat Cards */}
      <div data-tutorial="stat-cards" className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {statCards.map((stat, i) => {
          const Icon = stat.icon;
          return (
            <motion.div
              key={stat.title}
              initial={{ opacity: 0, y: 20 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ delay: i * 0.05 }}
            >
              <GlassCard className="flex items-center gap-5 p-5">
                <div
                  className={`rounded-xl p-3 bg-black/5 dark:bg-white/5 border border-themed ${stat.color}`}
                >
                  <Icon className="h-6 w-6" />
                </div>
                <div>
                  <p className="text-sm font-medium text-themed-muted">
                    {stat.title}
                  </p>
                  <p className="mt-0.5 text-2xl font-bold tracking-tight text-themed">
                    {stat.prefix ?? ""}
                    <AnimatedNumber value={stat.value} />
                  </p>
                </div>
              </GlassCard>
            </motion.div>
          );
        })}
      </div>

      {/* Charts Row */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* Views by Platform */}
        <motion.div
          data-tutorial="views-chart"
          initial={{ opacity: 0, y: 20 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ delay: 0.3 }}
        >
          <GlassCard>
            <div className="flex items-center gap-3 mb-6 pb-4 border-b border-themed">
              <Eye className="text-blue-600 dark:text-blue-500 h-5 w-5" />
              <h2 className="text-lg font-semibold text-themed">
                Views by Platform
              </h2>
            </div>
            <div className="flex items-center gap-8 mb-6">
              <div className="flex items-center gap-3">
                <div className="flex items-center gap-2">
                  <Instagram className="h-4 w-4 text-blue-500" />
                  <span className="text-sm text-themed-muted">Instagram</span>
                </div>
                <span className="text-xl font-bold text-themed">
                  {data.instagramViews.toLocaleString()}
                </span>
              </div>
              <div className="flex items-center gap-3">
                <div className="flex items-center gap-2">
                  <TikTokIcon className="h-4 w-4 text-themed" />
                  <span className="text-sm text-themed-muted">TikTok</span>
                </div>
                <span className="text-xl font-bold text-themed">
                  {data.tiktokViews.toLocaleString()}
                </span>
              </div>
            </div>
            {data.totalViews > 0 ? (
              <ResponsiveContainer width="100%" height={200}>
                <AreaChart data={viewsChartData}>
                  <defs>
                    <linearGradient id="viewGrad" x1="0" y1="0" x2="0" y2="1">
                      <stop
                        offset="5%"
                        stopColor="#2563eb"
                        stopOpacity={0.3}
                      />
                      <stop
                        offset="95%"
                        stopColor="#2563eb"
                        stopOpacity={0}
                      />
                    </linearGradient>
                  </defs>
                  <CartesianGrid
                    strokeDasharray="3 3"
                    stroke="var(--glass-border)"
                  />
                  <XAxis
                    dataKey="name"
                    tick={{ fill: "var(--glass-text-muted)", fontSize: 12 }}
                    axisLine={{ stroke: "var(--glass-border)" }}
                  />
                  <YAxis
                    tick={{ fill: "var(--glass-text-muted)", fontSize: 12 }}
                    axisLine={{ stroke: "var(--glass-border)" }}
                  />
                  <Tooltip
                    contentStyle={{
                      background: "var(--glass-bg)",
                      border: "1px solid var(--glass-border)",
                      borderRadius: "0.75rem",
                      backdropFilter: "blur(12px)",
                      color: "var(--glass-text)",
                    }}
                  />
                  <Area
                    type="monotone"
                    dataKey="views"
                    stroke="#2563eb"
                    fill="url(#viewGrad)"
                    strokeWidth={2}
                  />
                </AreaChart>
              </ResponsiveContainer>
            ) : (
              <div className="h-[200px] flex items-center justify-center text-themed-dim text-sm">
                Connect an account and sync posts to see view data
              </div>
            )}
          </GlassCard>
        </motion.div>

        {/* Engagement Summary */}
        <motion.div
          initial={{ opacity: 0, y: 20 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ delay: 0.35 }}
        >
          <GlassCard>
            <div className="flex items-center gap-3 mb-6 pb-4 border-b border-themed">
              <TrendingUp className="text-cyan-500 dark:text-cyan-400 h-5 w-5" />
              <h2 className="text-lg font-semibold text-themed">
                Engagement Summary
              </h2>
            </div>
            <div className="grid grid-cols-2 gap-4">
              <div className="rounded-xl bg-black/5 dark:bg-white/5 border border-themed p-4 text-center">
                <p className="text-2xl font-bold text-themed">
                  <AnimatedNumber value={data.totalViews} />
                </p>
                <p className="text-xs text-themed-dim mt-1">Total Views</p>
              </div>
              <div className="rounded-xl bg-black/5 dark:bg-white/5 border border-themed p-4 text-center">
                <p className="text-2xl font-bold text-themed">
                  <AnimatedNumber value={data.totalLikes} />
                </p>
                <p className="text-xs text-themed-dim mt-1">Total Likes</p>
              </div>
              <div className="rounded-xl bg-black/5 dark:bg-white/5 border border-themed p-4 text-center">
                <p className="text-2xl font-bold text-themed">
                  <AnimatedNumber value={data.totalComments} />
                </p>
                <p className="text-xs text-themed-dim mt-1">Total Comments</p>
              </div>
              <div className="rounded-xl bg-black/5 dark:bg-white/5 border border-themed p-4 text-center">
                <p className="text-2xl font-bold text-themed">
                  <AnimatedNumber value={data.platformPostCount} />
                </p>
                <p className="text-xs text-themed-dim mt-1">Unique Videos</p>
              </div>
            </div>
            {data.totalEarnings > 0 && (
              <div className="mt-4 rounded-xl bg-gradient-to-r from-amber-500/10 to-orange-500/10 border border-amber-500/20 p-4 text-center">
                <p className="text-sm text-themed-muted">Total Earnings</p>
                <p className="text-3xl font-bold text-amber-500 dark:text-amber-400 mt-1">
                  ${data.totalEarnings.toLocaleString()}
                </p>
              </div>
            )}
          </GlassCard>
        </motion.div>
      </div>

      {/* Views by Campaign */}
      <motion.div
        data-tutorial="views-by-campaign"
        initial={{ opacity: 0, y: 20 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ delay: 0.37 }}
      >
        <GlassCard>
          <div className="flex items-center justify-between mb-6 pb-4 border-b border-themed">
            <div className="flex items-center gap-3">
              <Folders className="text-blue-500 dark:text-blue-400 h-5 w-5" />
              <h2 className="text-lg font-semibold text-themed">
                Views by Campaign
              </h2>
            </div>
            <div className="flex items-center gap-1 rounded-lg bg-black/5 dark:bg-white/5 border border-themed p-1">
              {(["7", "30", "90"] as const).map((range) => (
                <button
                  key={range}
                  onClick={() => setViewRange(range)}
                  className={`px-3 py-1 text-xs font-medium rounded-md transition-colors ${
                    viewRange === range
                      ? "bg-blue-600 text-white"
                      : "text-themed-muted hover:text-themed"
                  }`}
                >
                  {range}d
                </button>
              ))}
            </div>
          </div>
          {campaignViewData && campaignViewData.campaigns.length > 0 && campaignViewData.data.length > 0 ? (
            <>
              <ResponsiveContainer width="100%" height={250}>
                <LineChart data={campaignViewData.data}>
                  <CartesianGrid
                    strokeDasharray="3 3"
                    stroke="var(--glass-border)"
                  />
                  <XAxis
                    dataKey="date"
                    tick={{ fill: "var(--glass-text-muted)", fontSize: 12 }}
                    axisLine={{ stroke: "var(--glass-border)" }}
                  />
                  <YAxis
                    tick={{ fill: "var(--glass-text-muted)", fontSize: 12 }}
                    axisLine={{ stroke: "var(--glass-border)" }}
                  />
                  <Tooltip
                    contentStyle={{
                      background: "var(--glass-bg)",
                      border: "1px solid var(--glass-border)",
                      borderRadius: "0.75rem",
                      backdropFilter: "blur(12px)",
                      color: "var(--glass-text)",
                    }}
                    formatter={(value, name) => {
                      const campaign = campaignViewData.campaigns.find(
                        (c) => c.id === name
                      );
                      return [String(value ?? 0), campaign?.name ?? String(name)];
                    }}
                  />
                  {campaignViewData.campaigns.map((campaign) => (
                    <Line
                      key={campaign.id}
                      type="monotone"
                      dataKey={campaign.id}
                      stroke={campaign.color}
                      strokeWidth={2}
                      dot={false}
                    />
                  ))}
                </LineChart>
              </ResponsiveContainer>
              <div className="flex flex-wrap items-center gap-4 mt-4 pt-4 border-t border-themed">
                {campaignViewData.campaigns.map((campaign) => (
                  <div key={campaign.id} className="flex items-center gap-2">
                    <span
                      className="inline-block h-3 w-3 rounded-full"
                      style={{ backgroundColor: campaign.color }}
                    />
                    <span className="text-xs text-themed-muted">
                      {campaign.name}
                    </span>
                  </div>
                ))}
              </div>
            </>
          ) : (
            <div className="h-[250px] flex items-center justify-center text-themed-dim text-sm">
              Connect accounts and sync posts to see campaign view trends
            </div>
          )}
        </GlassCard>
      </motion.div>

      {/* Recent Activity */}
      <motion.div
        data-tutorial="recent-activity"
        initial={{ opacity: 0, y: 20 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ delay: 0.4 }}
      >
        <GlassCard>
          <div className="flex items-center gap-3 mb-6 pb-4 border-b border-themed">
            <Activity className="text-blue-600 dark:text-blue-500" />
            <h2 className="text-lg font-semibold text-themed">
              Recent Activity
            </h2>
          </div>

          <div className="space-y-3">
            {data.recentPosts.length === 0 ? (
              <p className="text-themed-muted text-center py-6">
                No recent posts found. Schedule your first post!
              </p>
            ) : (
              data.recentPosts.map((post) => (
                <PostCard
                  key={post.id}
                  id={post.id}
                  description={post.description}
                  status={post.status}
                  video={post.video}
                  targets={post.targets ?? []}
                />
              ))
            )}
          </div>
        </GlassCard>
      </motion.div>

      {/* Quick Actions */}
      <motion.div
        data-tutorial="quick-actions"
        initial={{ opacity: 0, y: 20 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ delay: 0.45 }}
      >
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
          <Link href="/posts/create">
            <GlassCard className="flex items-center gap-4 p-5 cursor-pointer hover:bg-black/[0.03] dark:hover:bg-white/[0.03] transition-colors">
              <div className="rounded-xl p-3 bg-blue-600/10 border border-blue-600/20 text-blue-600 dark:text-blue-500">
                <PlusCircle className="h-5 w-5" />
              </div>
              <div>
                <p className="font-medium text-themed">Create Post</p>
                <p className="text-xs text-themed-dim">Schedule a new post</p>
              </div>
            </GlassCard>
          </Link>
          <Link href="/campaigns">
            <GlassCard className="flex items-center gap-4 p-5 cursor-pointer hover:bg-black/[0.03] dark:hover:bg-white/[0.03] transition-colors">
              <div className="rounded-xl p-3 bg-blue-500/10 border border-blue-500/20 text-blue-500 dark:text-blue-400">
                <Folders className="h-5 w-5" />
              </div>
              <div>
                <p className="font-medium text-themed">Campaigns</p>
                <p className="text-xs text-themed-dim">
                  Manage your campaigns
                </p>
              </div>
            </GlassCard>
          </Link>
          <Link href="/accounts">
            <GlassCard className="flex items-center gap-4 p-5 cursor-pointer hover:bg-black/[0.03] dark:hover:bg-white/[0.03] transition-colors">
              <div className="rounded-xl p-3 bg-blue-500/10 border border-blue-500/20 text-blue-500 dark:text-blue-400">
                <Share2 className="h-5 w-5" />
              </div>
              <div>
                <p className="font-medium text-themed">Accounts</p>
                <p className="text-xs text-themed-dim">
                  Connect social accounts
                </p>
              </div>
            </GlassCard>
          </Link>
        </div>
      </motion.div>



    </div>
  );
}
