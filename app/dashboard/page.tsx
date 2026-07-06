"use client";

import { useEffect, useState, useCallback } from "react";
import { useSearchParams } from "next/navigation";
import { useSession } from "next-auth/react";
import Link from "next/link";
import { GlassCard } from "@/components/ui/GlassCard";
import { Button } from "@/components/ui/Button";
import { Spinner } from "@/components/ui/Spinner";
import { Confetti } from "@/components/ui/Confetti";
import { ConsistencyHeatmap } from "@/components/dashboard/ConsistencyHeatmap";
import { ExpiredTokenBanner } from "@/components/dashboard/ExpiredTokenBanner";
import { TikTokIcon, YouTubeIcon } from "@/components/ui/PlatformIcon";
import { useToast } from "@/lib/toast-context";
import dynamic from "next/dynamic";
import { motion, useMotionValue, useSpring } from "framer-motion";

// Lazy-load the recharts chart so the dashboard shell and stat cards
// paint immediately without blocking on the heavy recharts bundle.
const CampaignViewsChart = dynamic(
  () =>
    import("@/components/dashboard/CampaignViewsChart").then(
      (m) => m.CampaignViewsChart,
    ),
  {
    ssr: false,
    loading: () => (
      <div className="h-[220px] flex items-center justify-center">
        <Spinner size="md" />
      </div>
    ),
  },
);
import {
  CalendarClock,
  CheckCircle2,
  AlertOctagon,
  Activity,
  Eye,
  Heart,
  MessageCircle,
  DollarSign,
  TrendingUp,
  RefreshCw,
  PlusCircle,
  Folders,
  Share2,
  Instagram,
  Video,
  Users,
  MousePointerClick,
} from "lucide-react";
import { PostCard } from "@/components/posts/PostCard";
// Direct module import (NOT the @/lib/community barrel) — this hook is
// client-safe by construction and the barrel would drag Prisma/ioredis into
// the browser bundle. Same import the Sidebar uses.
import { useImpersonationStatus } from "@/lib/community/use-impersonation";
// Greeting name selection (creator name while impersonating, else session name).
// Lives in its own pure module so it is unit-testable without this heavy page.
import { resolveGreetingName } from "@/lib/dashboard/greeting-name";
import { RoadmapNextUpCard } from "@/components/community/RoadmapNextUpCard";
import { CreatorTodoCard } from "@/components/community/CreatorTodoCard";
import { MyTodosCard } from "@/components/community/MyTodosCard";
import { MyWeeklyGoalsCard } from "@/components/community/MyWeeklyGoalsCard";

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
  youtubeViews: number;
  refreshCount: number;
  maxRefreshes: number;
  canRefresh: boolean;
  plan?: string;
  recentPosts: any[];
  campaigns: any[];
}

// Compact format ("1.8M", "126K") keeps stat tiles readable when numbers
// grow. Below 10k we stay precise; at scale the precision noise hurts more
// than it helps for an at-a-glance card.
function formatCompactNumber(n: number): string {
  if (!Number.isFinite(n)) return "0";
  if (Math.abs(n) < 10_000) return n.toLocaleString();
  return new Intl.NumberFormat("en", {
    notation: "compact",
    maximumFractionDigits: 1,
  }).format(n);
}

function AnimatedNumber({
  value,
  compact = false,
}: {
  value: number;
  compact?: boolean;
}) {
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

  return <>{compact ? formatCompactNumber(display) : display.toLocaleString()}</>;
}

function getGreeting(): string {
  const hour = new Date().getHours();
  if (hour < 12) return "Good morning";
  if (hour < 17) return "Good afternoon";
  return "Good evening";
}

// ─── Instagram (last 30 days) widget ───────────────────────────────────────

interface DashboardAccountInsightDataPoint {
  readonly date: string;
  readonly value: number;
}

interface DashboardAccountInsights {
  readonly reach: DashboardAccountInsightDataPoint[];
  readonly views: DashboardAccountInsightDataPoint[];
  readonly accountsEngaged: DashboardAccountInsightDataPoint[];
  readonly totalInteractions: DashboardAccountInsightDataPoint[];
  readonly netFollowerChange: number | null;
  readonly profileLinksTaps: number | null;
}

interface DashboardAccountSummary {
  readonly username: string;
  readonly profilePictureUrl: string | null;
}

interface InstagramInsightsResponse {
  readonly accountInsights: DashboardAccountInsights | null;
  readonly account: DashboardAccountSummary | null;
  /**
   * Set when the only IG accounts the user has are POST_FOR_ME-provider —
   * Meta Insights can't authenticate with PFM tokens, so the widget
   * hides itself instead of rendering a useless "Connect Instagram"
   * prompt for a user who clearly has IG connected for posting.
   */
  readonly providerLimitation?: "PFM_ONLY";
}

function sumSeries(series: readonly DashboardAccountInsightDataPoint[]): number {
  return series.reduce((sum, p) => sum + p.value, 0);
}

function fmtCompact(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
  return n.toLocaleString();
}

function InstagramInsightsWidget() {
  const [data, setData] = useState<InstagramInsightsResponse | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setIsLoading(true);
    setErrorMessage(null);

    fetch("/api/dashboard/instagram-insights")
      .then(async (res) => {
        const json = (await res.json().catch(() => null)) as
          | (InstagramInsightsResponse & { error?: string })
          | null;
        if (cancelled) return;
        if (!res.ok) {
          setErrorMessage(json?.error ?? "Could not load Instagram insights.");
          setData(null);
          return;
        }
        setData(json ?? null);
      })
      .catch(() => {
        if (cancelled) return;
        setErrorMessage("Could not load Instagram insights.");
      })
      .finally(() => {
        if (!cancelled) setIsLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, []);

  if (isLoading) {
    return (
      <GlassCard className="p-5">
        <div className="flex items-center gap-2 mb-4">
          <Instagram className="h-4 w-4 text-blue-400" />
          <h2 className="text-sm font-semibold text-themed">
            Instagram (last 30 days)
          </h2>
        </div>
        <div className="flex items-center justify-center py-8">
          <Spinner size="md" />
        </div>
      </GlassCard>
    );
  }

  // PFM-only users get no widget — Meta Insights can't authenticate
  // with PFM tokens, so the "Connect Instagram" prompt would be a
  // confusing dead end for users who CLEARLY have IG connected for
  // posting. Render nothing.
  if (data?.providerLimitation === "PFM_ONLY") {
    return null;
  }

  // No IG account connected → connect prompt
  if (!data || data.account === null) {
    return (
      <GlassCard className="p-5">
        <div className="flex items-center gap-2 mb-3">
          <Instagram className="h-4 w-4 text-blue-400" />
          <h2 className="text-sm font-semibold text-themed">
            Instagram (last 30 days)
          </h2>
        </div>
        <div className="flex flex-col items-center justify-center py-4 gap-2">
          <p className="text-xs text-themed-dim text-center">
            Connect an Instagram Business account to see reach, engagement, and follower stats here.
          </p>
          <Link href="/accounts">
            <Button variant="primary" size="sm">
              Connect Instagram
            </Button>
          </Link>
        </div>
      </GlassCard>
    );
  }

  if (errorMessage || data.accountInsights === null) {
    return (
      <GlassCard className="p-5">
        <div className="flex items-center gap-2 mb-3">
          <Instagram className="h-4 w-4 text-blue-400" />
          <h2 className="text-sm font-semibold text-themed">
            Instagram (last 30 days)
          </h2>
          <span className="text-xs text-themed-dim ml-auto">@{data.account.username}</span>
        </div>
        <div className="py-4 text-center">
          <AlertOctagon className="h-5 w-5 text-amber-400 mx-auto mb-2" />
          <p className="text-xs text-themed-muted">
            {errorMessage ?? "Insights are temporarily unavailable. Try again in a few minutes."}
          </p>
        </div>
      </GlassCard>
    );
  }

  const insights = data.accountInsights;
  const reachTotal = sumSeries(insights.reach);
  const interactionsTotal = sumSeries(insights.totalInteractions);
  const profileTaps = insights.profileLinksTaps ?? 0;
  const netFollowers = insights.netFollowerChange ?? 0;

  return (
    <GlassCard className="p-5">
      <div className="flex items-center gap-2 mb-4">
        <Instagram className="h-4 w-4 text-blue-400" />
        <h2 className="text-sm font-semibold text-themed">
          Instagram (last 30 days)
        </h2>
        <span className="text-xs text-themed-dim ml-auto">@{data.account.username}</span>
      </div>

      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
        <div className="surface-secondary border border-themed rounded-xl p-3">
          <div className="flex items-center gap-1.5 text-themed-dim mb-1">
            <Eye className="w-3.5 h-3.5" />
            <span className="text-[10px] font-medium uppercase tracking-wider">Reach</span>
          </div>
          <p className="text-lg font-semibold text-themed tabular-nums">
            {fmtCompact(reachTotal)}
          </p>
        </div>

        <div className="surface-secondary border border-themed rounded-xl p-3">
          <div className="flex items-center gap-1.5 text-themed-dim mb-1">
            <Heart className="w-3.5 h-3.5" />
            <span className="text-[10px] font-medium uppercase tracking-wider">Engagement</span>
          </div>
          <p className="text-lg font-semibold text-themed tabular-nums">
            {fmtCompact(interactionsTotal)}
          </p>
        </div>

        <div className="surface-secondary border border-themed rounded-xl p-3">
          <div className="flex items-center gap-1.5 text-themed-dim mb-1">
            <MousePointerClick className="w-3.5 h-3.5" />
            <span className="text-[10px] font-medium uppercase tracking-wider">Profile Taps</span>
          </div>
          <p className="text-lg font-semibold text-themed tabular-nums">
            {fmtCompact(profileTaps)}
          </p>
        </div>

        <div className="surface-secondary border border-themed rounded-xl p-3">
          <div className="flex items-center gap-1.5 text-themed-dim mb-1">
            <Users className="w-3.5 h-3.5" />
            <span className="text-[10px] font-medium uppercase tracking-wider">Net Followers</span>
          </div>
          <p
            className={`text-lg font-semibold tabular-nums ${
              netFollowers > 0
                ? "text-emerald-500"
                : netFollowers < 0
                  ? "text-red-500"
                  : "text-themed"
            }`}
          >
            {netFollowers > 0 ? "+" : ""}
            {fmtCompact(netFollowers)}
          </p>
        </div>
      </div>
    </GlassCard>
  );
}

export default function DashboardPage() {
  const { data: session } = useSession();
  // Read-only "View as": when a leader impersonates a creator, the dashboard
  // greeting (and any other identity surface) must show the CREATOR, not the
  // leader/brand. Same hook the Sidebar uses to swap its profile name/avatar.
  const { impersonating, name: impersonatedName } = useImpersonationStatus();
  const searchParams = useSearchParams();
  const toast = useToast();
  const [data, setData] = useState<DashboardData | null>(null);
  const [error, setError] = useState("");
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [showConfetti, setShowConfetti] = useState(false);
  const [viewRange, setViewRange] = useState<"7" | "30" | "90">("30");
  const [showRefreshPulse, setShowRefreshPulse] = useState(false);
  const [campaignViewData, setCampaignViewData] = useState<{
    campaigns: any[];
    data: any[];
  } | null>(null);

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
      .then((res) => {
        if (!res.ok) throw new Error(`views-by-campaign failed: ${res.status}`);
        return res.json();
      })
      .then(setCampaignViewData)
      .catch(console.error);
  }, [viewRange]);

  useEffect(() => {
    if (searchParams.get("upgraded") === "true") {
      toast.success("Welcome to Pro! All features are now unlocked.");
      setShowConfetti(true);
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
        setShowRefreshPulse(true);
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
          <AlertOctagon className="mx-auto h-10 w-10 text-red-400 mb-3" />
          <h2 className="text-lg font-semibold mb-1 text-themed">
            Could not load dashboard
          </h2>
          <p className="text-themed-muted text-sm">{error}</p>
          <Button
            variant="primary"
            size="sm"
            className="mt-4"
            onClick={() => window.location.reload()}
          >
            Try again
          </Button>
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

  return (
    <div className="space-y-6 2xl:space-y-8">
      {/* Expired-token warning — persistent until dismissed */}
      <ExpiredTokenBanner />

      {/* Greeting + Actions */}
      <div className="flex flex-col sm:flex-row sm:items-end sm:justify-between gap-3">
        <div>
          <h1 className="text-2xl 2xl:text-3xl font-bold text-themed">
            {getGreeting()}, <span className="font-display italic text-[1.12em]">{resolveGreetingName(impersonating, impersonatedName, session?.user?.name)}</span>
          </h1>
          <p className="mt-1 text-sm text-themed-muted">
            Here&apos;s your content performance overview.
          </p>
        </div>
        <div className="flex items-center gap-3">
          {/* Bell moved to the global AppLayout header (owner 2026-07-02). */}
          <div className="relative">
            <Button
              variant="ghost"
              size="sm"
              className="border border-themed"
              onClick={handleRefresh}
              isLoading={isRefreshing}
              // Gray out + block when the plan can't refresh (Free = 0/day) or a
              // refresh is in flight. Previously the button had no disabled prop,
              // so a Free user could click it and consume a refresh.
              disabled={isRefreshing || !data?.canRefresh}
              title={!data?.canRefresh ? "Upgrade to Pro to refresh metrics" : undefined}
              data-tutorial="refresh-views"
            >
              <motion.span className="mr-2 inline-flex" animate={{ rotate: isRefreshing ? 360 : 0 }} transition={{ duration: 0.8, repeat: isRefreshing ? Infinity : 0, ease: "linear" }}>
                <RefreshCw className="h-4 w-4" />
              </motion.span>
              Refresh
            </Button>
            {showRefreshPulse && (
              <motion.span
                className="absolute inset-0 rounded-lg border-2 border-emerald-400"
                initial={{ opacity: 0.8, scale: 1 }}
                animate={{ opacity: 0, scale: 1.5 }}
                transition={{ duration: 0.6 }}
                onAnimationComplete={() => setShowRefreshPulse(false)}
              />
            )}
          </div>
          <span className="text-xs text-themed-dim">
            {data.plan === "ADMIN" ? "unlimited" : `${data.maxRefreshes - data.refreshCount}/${data.maxRefreshes} left`}
          </span>
        </div>
      </div>

      <Confetti active={showConfetti} onComplete={() => setShowConfetti(false)} />

      {/* Community roadmap "next-up" — self-hides unless the creator is in a
          community with a published roadmap. */}
      <RoadmapNextUpCard />

      {/* Personal per-creator to-dos assigned by a community leader — self-hides
          unless the creator has assigned to-dos. */}
      <CreatorTodoCard />

      {/* The creator's OWN personal to-dos (self-managed). Always visible so
          there's an obvious place to add one. */}
      <MyTodosCard />

      <MyWeeklyGoalsCard />

      {/* ── Quick Actions (moved to top for discoverability) ── */}
      <div data-tutorial="quick-actions" className="grid grid-cols-1 sm:grid-cols-3 gap-3">
        <Link href="/posts/create">
          <motion.div whileHover={{ y: -2 }} whileTap={{ scale: 0.98 }} transition={{ type: "spring", stiffness: 400, damping: 25 }}>
            <div className="surface-card flex items-center gap-3 p-4 hover:bg-[var(--surface-hover)] transition-colors cursor-pointer">
              <div className="rounded-lg p-2 bg-blue-600/10 text-blue-600 dark:text-blue-400">
                <PlusCircle className="h-4 w-4" />
              </div>
              <div>
                <p className="text-sm font-medium text-themed">Create Post</p>
                <p className="text-xs text-themed-dim">Schedule new content</p>
              </div>
            </div>
          </motion.div>
        </Link>
        <Link href="/campaigns">
          <motion.div whileHover={{ y: -2 }} whileTap={{ scale: 0.98 }} transition={{ type: "spring", stiffness: 400, damping: 25 }}>
            <div className="surface-card flex items-center gap-3 p-4 hover:bg-[var(--surface-hover)] transition-colors cursor-pointer">
              <div className="rounded-lg p-2 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400">
                <Folders className="h-4 w-4" />
              </div>
              <div>
                <p className="text-sm font-medium text-themed">Campaigns</p>
                <p className="text-xs text-themed-dim">Manage campaigns</p>
              </div>
            </div>
          </motion.div>
        </Link>
        <Link href="/accounts">
          <motion.div whileHover={{ y: -2 }} whileTap={{ scale: 0.98 }} transition={{ type: "spring", stiffness: 400, damping: 25 }}>
            <div className="surface-card flex items-center gap-3 p-4 hover:bg-[var(--surface-hover)] transition-colors cursor-pointer">
              <div className="rounded-lg p-2 bg-purple-500/10 text-purple-600 dark:text-purple-400">
                <Share2 className="h-4 w-4" />
              </div>
              <div>
                <p className="text-sm font-medium text-themed">Accounts</p>
                <p className="text-xs text-themed-dim">Connect social accounts</p>
              </div>
            </div>
          </motion.div>
        </Link>
      </div>

      {/* ── Compact Stat Strip ── */}
      <div data-tutorial="stat-cards" className="surface-card p-0 overflow-hidden">
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 divide-x divide-[var(--glass-border)]">
          {[
            { label: "Posted", value: data.totalPosted, icon: CheckCircle2, color: "text-emerald-500" },
            { label: "Scheduled", value: data.scheduledCount, icon: CalendarClock, color: "text-blue-500" },
            // publishedThisWeek counts posts published THROUGH Ripple in the
            // last 7 days (a scheduling stat), while "Posted" covers the full
            // account history of every connected platform. The label makes
            // that scope explicit so the two numbers don't read as
            // contradictory.
            { label: "Via Ripple (7d)", value: data.publishedThisWeek, icon: TrendingUp, color: "text-cyan-500" },
            { label: "Videos", value: data.platformPostCount, icon: Video, color: "text-violet-500" },
            {
              label: "Earnings",
              value: data.totalEarnings,
              icon: DollarSign,
              color: "text-amber-500",
              prefix: "$",
            },
            { label: "Failed", value: data.failedTotal, icon: AlertOctagon, color: data.failedTotal > 0 ? "text-red-500" : "text-themed-dim" },
          ].map((stat, i) => {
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
                  <p className="text-lg 2xl:text-xl font-semibold text-themed tabular-nums">
                    {stat.prefix ?? ""}
                    <AnimatedNumber value={stat.value} />
                  </p>
                </div>
              </motion.div>
            );
          })}
        </div>
      </div>

      {/* ── Instagram (last 30 days) widget ── */}
      <InstagramInsightsWidget />

      {/* ── Charts Row ──
          5-col grid. Left column (col-span-3) is itself a flex-column
          stacking Views by Campaign on top of the GitHub-style Posting
          consistency heatmap so it fills the dead space that used to sit
          beneath the chart while the right column (Engagement + Platform
          split) extends further down. The whole row lines up vertically. */}
      <div className="grid grid-cols-1 lg:grid-cols-5 gap-4">
        {/* Left stack — Views by Campaign + Posting consistency */}
        <div className="lg:col-span-3 flex flex-col gap-4 min-w-0">
        <motion.div
          data-tutorial="views-by-campaign"
          initial={{ opacity: 0, y: 12 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ delay: 0.15 }}
        >
          <GlassCard>
            <div className="flex items-center justify-between mb-5">
              <h2 className="text-sm font-semibold text-themed">
                Views by Campaign
              </h2>
              <div className="flex items-center gap-1 rounded-lg bg-[var(--surface-secondary)] p-1">
                {(["7", "30", "90"] as const).map((range) => (
                  <button
                    key={range}
                    onClick={() => setViewRange(range)}
                    className={`px-3 py-2.5 text-xs font-medium rounded-md transition-colors min-h-[44px] ${
                      viewRange === range
                        ? "bg-[var(--color-primary)] text-white"
                        : "text-themed-muted hover:text-themed"
                    }`}
                  >
                    {range}d
                  </button>
                ))}
              </div>
            </div>
            {campaignViewData &&
            campaignViewData.campaigns.length > 0 &&
            campaignViewData.data.length > 0 ? (
              <CampaignViewsChart
                campaigns={campaignViewData.campaigns}
                data={campaignViewData.data}
              />
            ) : (
              <div className="h-[220px] flex flex-col items-center justify-center gap-3">
                <Folders className="h-8 w-8 text-themed-dim" />
                <p className="text-sm text-themed-dim">
                  No campaign data yet
                </p>
                <Link href="/campaigns">
                  <Button variant="primary" size="sm">
                    Create a campaign
                  </Button>
                </Link>
              </div>
            )}
          </GlassCard>
        </motion.div>

        {/* Posting consistency (GitHub-style heatmap) — fills the dead
            space under Views by Campaign so the row visually balances
            with the taller Engagement + Platform stack on the right. */}
        <motion.div
          className="flex-1 min-w-0"
          initial={{ opacity: 0, y: 12 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ delay: 0.22 }}
        >
          <ConsistencyHeatmap />
        </motion.div>
        </div>

        {/* Engagement + Platform split — narrower.
            `flex flex-col h-full` makes the column stretch to match the
            taller left stack; the Platform card claims `flex-1` so the
            empty space below it gets absorbed instead of showing as a
            visible gap on tall viewports. */}
        <motion.div
          className="lg:col-span-2 flex flex-col gap-4 h-full"
          initial={{ opacity: 0, y: 12 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ delay: 0.2 }}
        >
          {/* Engagement summary */}
          <GlassCard className="p-5">
            <h2 className="text-sm font-semibold text-themed mb-4">
              Engagement
            </h2>
            <div className="grid grid-cols-2 gap-3">
              <div className="surface-secondary p-3 rounded-lg min-w-0">
                <div className="flex items-center gap-1.5 mb-1">
                  <Eye className="h-3.5 w-3.5 text-themed-dim shrink-0" />
                  <span className="text-xs text-themed-dim">Views</span>
                </div>
                <p
                  className="text-lg sm:text-xl 2xl:text-2xl font-semibold text-themed tabular-nums truncate"
                  title={data.totalViews.toLocaleString()}
                >
                  <AnimatedNumber value={data.totalViews} compact />
                </p>
              </div>
              <div className="surface-secondary p-3 rounded-lg min-w-0">
                <div className="flex items-center gap-1.5 mb-1">
                  <Heart className="h-3.5 w-3.5 text-themed-dim shrink-0" />
                  <span className="text-xs text-themed-dim">Likes</span>
                </div>
                <p
                  className="text-lg sm:text-xl 2xl:text-2xl font-semibold text-themed tabular-nums truncate"
                  title={data.totalLikes.toLocaleString()}
                >
                  <AnimatedNumber value={data.totalLikes} compact />
                </p>
              </div>
              <div className="surface-secondary p-3 rounded-lg min-w-0">
                <div className="flex items-center gap-1.5 mb-1">
                  <MessageCircle className="h-3.5 w-3.5 text-themed-dim shrink-0" />
                  <span className="text-xs text-themed-dim">Comments</span>
                </div>
                <p
                  className="text-lg sm:text-xl 2xl:text-2xl font-semibold text-themed tabular-nums truncate"
                  title={data.totalComments.toLocaleString()}
                >
                  <AnimatedNumber value={data.totalComments} compact />
                </p>
              </div>
              {data.totalEarnings > 0 && (
                <div className="surface-secondary p-3 rounded-lg border border-amber-500/20 min-w-0">
                  <div className="flex items-center gap-1.5 mb-1">
                    <DollarSign className="h-3.5 w-3.5 text-amber-500 shrink-0" />
                    <span className="text-xs text-amber-600 dark:text-amber-400">
                      Earnings
                    </span>
                  </div>
                  <p
                    className="text-lg sm:text-xl font-semibold text-amber-600 dark:text-amber-400 tabular-nums truncate"
                    title={`$${data.totalEarnings.toLocaleString()}`}
                  >
                    ${formatCompactNumber(data.totalEarnings)}
                  </p>
                </div>
              )}
            </div>
          </GlassCard>

          {/* Platform split — grows to fill remaining height so the right
              column matches the left stack and the gap below is absorbed. */}
          <GlassCard data-tutorial="views-chart" className="p-5 flex-1">
            <h2 className="text-sm font-semibold text-themed mb-4">
              Views by Platform
            </h2>
            {data.totalViews > 0 ? (
              <div className="space-y-3">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <Instagram className="h-4 w-4 text-[var(--color-instagram)]" />
                    <span className="text-sm text-themed">Instagram</span>
                  </div>
                  <span className="text-sm font-semibold text-themed tabular-nums">
                    {data.instagramViews.toLocaleString()}
                  </span>
                </div>
                <div className="h-2 rounded-full bg-[var(--surface-secondary)] overflow-hidden">
                  <motion.div
                    className="h-full rounded-full origin-left"
                    initial={{ scaleX: 0 }}
                    animate={{ scaleX: Math.max(0.02, data.instagramViews / Math.max(data.totalViews, 1)) }}
                    transition={{ type: "spring", stiffness: 120, damping: 20, delay: 0.3 }}
                    style={{ backgroundColor: "var(--color-instagram)" }}
                  />
                </div>
                <div className="flex items-center justify-between mt-2">
                  <div className="flex items-center gap-2">
                    <TikTokIcon className="h-4 w-4 text-themed" />
                    <span className="text-sm text-themed">TikTok</span>
                  </div>
                  <span className="text-sm font-semibold text-themed tabular-nums">
                    {data.tiktokViews.toLocaleString()}
                  </span>
                </div>
                <div className="h-2 rounded-full bg-[var(--surface-secondary)] overflow-hidden">
                  <motion.div
                    className="h-full rounded-full origin-left"
                    initial={{ scaleX: 0 }}
                    animate={{ scaleX: Math.max(0.02, data.tiktokViews / Math.max(data.totalViews, 1)) }}
                    transition={{ type: "spring", stiffness: 120, damping: 20, delay: 0.3 }}
                    style={{ backgroundColor: "var(--color-tiktok-accent)" }}
                  />
                </div>
                {data.youtubeViews > 0 && (
                  <>
                    <div className="flex items-center justify-between mt-2">
                      <div className="flex items-center gap-2">
                        <YouTubeIcon className="h-4 w-4 text-red-500" />
                        <span className="text-sm text-themed">YouTube</span>
                      </div>
                      <span className="text-sm font-semibold text-themed tabular-nums">
                        {data.youtubeViews.toLocaleString()}
                      </span>
                    </div>
                    <div className="h-2 rounded-full bg-[var(--surface-secondary)] overflow-hidden">
                      <motion.div
                        className="h-full rounded-full origin-left"
                        initial={{ scaleX: 0 }}
                        animate={{ scaleX: Math.max(0.02, data.youtubeViews / Math.max(data.totalViews, 1)) }}
                        transition={{ type: "spring", stiffness: 120, damping: 20, delay: 0.3 }}
                        style={{ backgroundColor: "#ef4444" }}
                      />
                    </div>
                  </>
                )}
              </div>
            ) : (
              <div className="flex flex-col items-center justify-center py-6 gap-2">
                <Eye className="h-6 w-6 text-themed-dim" />
                <p className="text-xs text-themed-dim text-center">
                  Connect accounts and sync posts to see views
                </p>
                <Link href="/accounts">
                  <Button variant="ghost" size="sm">
                    Connect account
                  </Button>
                </Link>
              </div>
            )}
          </GlassCard>
        </motion.div>
      </div>

      {/* ── Recent Activity ── */}
      <motion.div
        data-tutorial="recent-activity"
        initial={{ opacity: 0, y: 12 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ delay: 0.25 }}
      >
        <GlassCard>
          <div className="flex items-center gap-2 mb-4">
            <Activity className="text-themed-muted h-4 w-4" />
            <h2 className="text-sm font-semibold text-themed">
              Recent Activity
            </h2>
          </div>

          <div className="space-y-2">
            {data.recentPosts.length === 0 ? (
              <div className="text-center py-8">
                <CalendarClock className="h-8 w-8 text-themed-dim mx-auto mb-3" />
                <p className="text-sm text-themed-muted mb-1">
                  No posts yet
                </p>
                <p className="text-xs text-themed-dim mb-4">
                  Schedule your first post to see activity here
                </p>
                <Link href="/posts/create">
                  <Button variant="primary" size="sm">
                    <PlusCircle className="h-4 w-4 mr-2" />
                    Create your first post
                  </Button>
                </Link>
              </div>
            ) : (
              data.recentPosts.map((post) => (
                <PostCard
                  key={post.id}
                  id={post.id}
                  description={post.description}
                  status={post.status}
                  video={post.video}
                  targets={post.targets ?? []}
                  campaign={post.campaign ?? null}
                  scheduledAt={post.scheduledAt ?? null}
                />
              ))
            )}
          </div>
        </GlassCard>
      </motion.div>
    </div>
  );
}
