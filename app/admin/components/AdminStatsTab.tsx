"use client";

import { useState, useEffect, useCallback } from "react";
import { motion } from "framer-motion";
import { RippleLoader } from "@/components/shadcn/ripple-loader";
import {
  platformShortLabel,
  isScrapablePlatform,
} from "@/lib/platform-display";
import {
  AreaChart,
  Area,
  LineChart,
  Line,
  BarChart,
  Bar,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ResponsiveContainer,
} from "recharts";
import {
  Users,
  Send,
  Bot,
  DollarSign,
  TrendingUp,
  AlertTriangle,
  CheckCircle2,
  BarChart3,
  Activity,
  Crown,
  Building2,
  CreditCard,
  Sparkles,
  RefreshCw,
  Instagram,
  Loader2,
  Plus,
  Trash2,
  HardDrive,
  Database,
  Mail,
  Server,
  Zap,
} from "lucide-react";
import { TikTokIcon, YouTubeIcon } from "@/components/ui/PlatformIcon";
import {
  StatCard,
  chartTooltipStyle,
  type AdminStats,
  type UsageData,
  type InspirationStats,
} from "./AdminUI";

// ─── Props ──────────────────────────────────────────────────────────────────

interface AdminStatsTabProps {
  stats: AdminStats | null;
  usageData: UsageData | null;
  usageRange: "7" | "30" | "90";
  usageLoading: boolean;
  inspirationStats: InspirationStats | null;
  refreshingCreators: boolean;
  refreshResult: string | null;
  addCreatorPlatform: "INSTAGRAM" | "TIKTOK";
  addCreatorUsername: string;
  addingCreator: boolean;
  syncingCreatorId: string | null;
  deletingCreatorId: string | null;
  deletingId: string | null;
  togglingPlanId: string | null;
  togglingAdminRoleId: string | null;
  togglingOnboardingId: string | null;
  currentUserId: string | null;
  onSetUsageRange: (range: "7" | "30" | "90") => void;
  onSetAddCreatorPlatform: (platform: "INSTAGRAM" | "TIKTOK") => void;
  onSetAddCreatorUsername: (username: string) => void;
  onBulkRefresh: () => void;
  onAddCreator: () => void;
  onSyncCreator: (id: string) => void;
  onDeleteCreator: (id: string) => void;
  onDeleteBrand: (id: string) => void;
  onTogglePlan: (userId: string, currentPlan: string) => void;
  onToggleAdminRole: (userId: string, currentRole: string) => void;
  onToggleOnboarding: (userId: string, currentValue: boolean) => void;
}

// ─── Component ──────────────────────────────────────────────────────────────

export default function AdminStatsTab({
  stats,
  usageData,
  usageRange,
  usageLoading,
  inspirationStats,
  refreshingCreators,
  refreshResult,
  addCreatorPlatform,
  addCreatorUsername,
  addingCreator,
  syncingCreatorId,
  deletingCreatorId,
  deletingId,
  togglingPlanId,
  togglingAdminRoleId,
  togglingOnboardingId,
  currentUserId,
  onSetUsageRange,
  onSetAddCreatorPlatform,
  onSetAddCreatorUsername,
  onBulkRefresh,
  onAddCreator,
  onSyncCreator,
  onDeleteCreator,
  onDeleteBrand,
  onTogglePlan,
  onToggleAdminRole,
  onToggleOnboarding,
}: AdminStatsTabProps) {
  // ─── Worker status ────────────────────────────────────────────────────────

  interface ServiceHB {
    service: string;
    status: "ok" | "error" | "running";
    lastRunAt: string;
    lastDurationMs?: number;
    message?: string;
    stale: boolean;
  }

  const [workerStatus, setWorkerStatus] = useState<{
    services: Record<string, ServiceHB>;
    workerStartedAt: string | null;
  } | null>(null);
  const [workerLoading, setWorkerLoading] = useState(false);

  const loadWorkerStatus = useCallback(async () => {
    setWorkerLoading(true);
    try {
      const res = await fetch("/api/admin/worker-status");
      if (res.ok) setWorkerStatus(await res.json());
    } catch {} finally { setWorkerLoading(false); }
  }, []);

  useEffect(() => { loadWorkerStatus(); }, [loadWorkerStatus]);

  const SERVICE_LABELS: Record<string, { label: string; description: string }> = {
    "posting-bot": { label: "Scheduling / Posting Bot", description: "Publishes scheduled posts to Instagram & TikTok" },
    "google-drive-watcher": { label: "Google Drive Watcher", description: "Polls Drive folders for new videos" },
    "inspiration-scraper": { label: "Inspiration Scraper", description: "Refreshes public creator content daily" },
    "auto-refresh-views": { label: "Auto View Refresh", description: "Daily view count sync for all users" },
    "token-refresh": { label: "Token Refresh", description: "Renews expiring Instagram/TikTok tokens" },
  };

  const ALL_SERVICES = ["posting-bot", "google-drive-watcher", "inspiration-scraper", "auto-refresh-views", "token-refresh"];

  // ─── Service cost cards for usage tracker ─────────────────────────────────

  const costCards = usageData
    ? [
        {
          title: "S3 Storage",
          value: `$${usageData.services.s3.estimatedCost.toFixed(2)}`,
          detail: `${usageData.services.s3.estimatedStorageGB.toFixed(1)} GB (${usageData.services.s3.videoCount} videos)`,
          icon: HardDrive,
          iconBg: "bg-[var(--surface-secondary)]",
        },
        {
          title: "Stripe Revenue (est.)",
          value: `$${usageData.services.stripe.estimatedRevenue.toLocaleString()}/mo`,
          detail: `${usageData.services.stripe.proUsers} active PRO subscriber${usageData.services.stripe.proUsers !== 1 ? "s" : ""}`,
          icon: CreditCard,
          iconBg: "bg-[var(--surface-secondary)]",
        },
        {
          title: "Database",
          value: `${usageData.services.database.totalRows.toLocaleString()} rows`,
          detail: usageData.services.database.estimatedTier,
          icon: Database,
          iconBg: "bg-[var(--surface-secondary)]",
        },
        {
          title: "Redis Queue",
          value: `${usageData.services.redis.queuedJobs}`,
          detail: "Pending + Scheduled jobs",
          icon: Server,
          iconBg: "bg-[var(--surface-secondary)]",
        },
        {
          title: "SMTP / Email",
          value: `$${usageData.services.email.estimatedCost.toFixed(4)}`,
          detail: `${usageData.services.email.usersWithFailedPosts} failure notifications`,
          icon: Mail,
          iconBg: "bg-[var(--surface-secondary)]",
        },
        {
          title: "Total Monthly Cost",
          value: `$${usageData.totalMonthlyCost.toFixed(2)}`,
          detail: `Revenue: $${usageData.stripeRevenue.toLocaleString()}`,
          icon: Zap,
          iconBg: "bg-[var(--surface-secondary)]",
        },
      ]
    : [];

  return (
    <motion.div
      key="stats"
      initial={{ opacity: 0, y: 10 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, y: -10 }}
      className="space-y-8"
    >
      {/* ════════════════════════════════════════════════════════════════
          SERVICE / USAGE TRACKER (new section at top)
          ════════════════════════════════════════════════════════════ */}

      {/* Section header with range toggle */}
      <div className="flex items-center justify-between">
        <div>
          <h2 className="text-xl font-bold text-themed flex items-center gap-2">
            <Zap className="w-5 h-5 text-blue-600 dark:text-blue-500" />
            Service &amp; API Usage
          </h2>
          <p className="text-sm text-themed-muted mt-1">
            Infrastructure costs, API calls, and growth metrics
          </p>
        </div>
        <div className="flex items-center gap-1 rounded-lg surface-secondary border border-themed p-1">
          {(["7", "30", "90"] as const).map((range) => (
            <button
              key={range}
              onClick={() => onSetUsageRange(range)}
              className={`px-3 py-1 text-xs font-medium rounded-md transition-colors ${
                usageRange === range
                  ? "bg-blue-600 text-white"
                  : "text-themed-muted hover:text-themed"
              }`}
            >
              {range}d
            </button>
          ))}
        </div>
      </div>

      {/* Service Cost Cards */}
      {usageLoading && !usageData ? (
        <div className="flex items-center justify-center py-12">
          <RippleLoader variant="inline" />
        </div>
      ) : usageData ? (
        <>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {costCards.map((card, i) => {
              const Icon = card.icon;
              return (
                <motion.div
                  key={card.title}
                  initial={{ opacity: 0, y: 20 }}
                  animate={{ opacity: 1, y: 0 }}
                  transition={{ delay: i * 0.05 }}
                >
                  <div className="rounded-xl border border-themed bg-[var(--surface)] flex items-center gap-5 p-5">
                    <div
                      className={`rounded-xl p-3 ${card.iconBg} text-themed border border-themed`}
                    >
                      <Icon className="h-6 w-6" />
                    </div>
                    <div>
                      <p className="text-sm font-medium text-themed-muted">
                        {card.title}
                      </p>
                      <p className="mt-0.5 text-2xl font-bold tracking-tight text-themed font-mono tabular-nums">
                        {card.value}
                      </p>
                      <p className="text-xs text-themed-dim mt-0.5">
                        {card.detail}
                      </p>
                    </div>
                  </div>
                </motion.div>
              );
            })}
          </div>

          {/* Charts Row: Usage Over Time + Platform Breakdown */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            {/* Usage Over Time (AreaChart) */}
            <motion.div
              initial={{ opacity: 0, y: 20 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ delay: 0.3 }}
            >
              <div className="rounded-xl border border-themed bg-[var(--surface)] p-6">
                <div className="flex items-center gap-3 mb-6 pb-4 border-b border-themed">
                  <Activity className="text-blue-600 dark:text-blue-500 h-5 w-5" />
                  <h3 className="text-lg font-semibold text-themed">
                    Usage Over Time
                  </h3>
                </div>
                {usageData.usageOverTime.length > 0 ? (
                  <ResponsiveContainer width="100%" height={250}>
                    <AreaChart data={usageData.usageOverTime}>
                      <defs>
                        <linearGradient id="postGrad" x1="0" y1="0" x2="0" y2="1">
                          <stop offset="5%" stopColor="#2563eb" stopOpacity={0.3} />
                          <stop offset="95%" stopColor="#2563eb" stopOpacity={0} />
                        </linearGradient>
                        <linearGradient id="videoGradAdmin" x1="0" y1="0" x2="0" y2="1">
                          <stop offset="5%" stopColor="#10b981" stopOpacity={0.3} />
                          <stop offset="95%" stopColor="#10b981" stopOpacity={0} />
                        </linearGradient>
                      </defs>
                      <CartesianGrid strokeDasharray="3 3" stroke="var(--glass-border)" />
                      <XAxis
                        dataKey="date"
                        tick={{ fill: "var(--glass-text-muted)", fontSize: 11 }}
                        axisLine={{ stroke: "var(--glass-border)" }}
                        tickFormatter={(v: string) => v.slice(5)}
                      />
                      <YAxis
                        tick={{ fill: "var(--glass-text-muted)", fontSize: 11 }}
                        axisLine={{ stroke: "var(--glass-border)" }}
                      />
                      <Tooltip contentStyle={chartTooltipStyle} />
                      <Area type="monotone" dataKey="posts" stroke="#2563eb" fill="url(#postGrad)" strokeWidth={2} name="Posts" />
                      <Area type="monotone" dataKey="videos" stroke="#10b981" fill="url(#videoGradAdmin)" strokeWidth={2} name="Videos" />
                    </AreaChart>
                  </ResponsiveContainer>
                ) : (
                  <div className="h-[250px] flex items-center justify-center text-themed-dim text-sm">
                    No activity data for this range
                  </div>
                )}
                <div className="flex items-center gap-6 mt-4 pt-4 border-t border-themed">
                  <div className="flex items-center gap-2">
                    <span className="inline-block h-3 w-3 rounded-full bg-blue-600" />
                    <span className="text-xs text-themed-muted">Posts Created</span>
                  </div>
                  <div className="flex items-center gap-2">
                    <span className="inline-block h-3 w-3 rounded-full bg-emerald-500" />
                    <span className="text-xs text-themed-muted">Videos Uploaded</span>
                  </div>
                </div>
              </div>
            </motion.div>

            {/* Platform Breakdown (BarChart) */}
            <motion.div
              initial={{ opacity: 0, y: 20 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ delay: 0.35 }}
            >
              <div className="rounded-xl border border-themed bg-[var(--surface)] p-6">
                <div className="flex items-center gap-3 mb-6 pb-4 border-b border-themed">
                  <BarChart3 className="text-amber-500 dark:text-amber-400 h-5 w-5" />
                  <h3 className="text-lg font-semibold text-themed">
                    Platform Breakdown
                  </h3>
                  <span className="text-xs text-themed-dim ml-auto">
                    Last {usageRange}d
                  </span>
                </div>
                {usageData.apiCalls.total > 0 ? (
                  <>
                    <ResponsiveContainer width="100%" height={250}>
                      <BarChart data={usageData.platformBreakdown} barGap={16}>
                        <CartesianGrid strokeDasharray="3 3" stroke="var(--glass-border)" />
                        <XAxis
                          dataKey="platform"
                          tick={{ fill: "var(--glass-text-muted)", fontSize: 12 }}
                          axisLine={{ stroke: "var(--glass-border)" }}
                        />
                        <YAxis
                          tick={{ fill: "var(--glass-text-muted)", fontSize: 12 }}
                          axisLine={{ stroke: "var(--glass-border)" }}
                        />
                        <Tooltip contentStyle={chartTooltipStyle} />
                        <Bar dataKey="posts" fill="#6366f1" radius={[6, 6, 0, 0]} name="Posts" />
                      </BarChart>
                    </ResponsiveContainer>
                    <div className={`grid gap-4 mt-4 pt-4 border-t border-themed ${
                      (usageData.apiCalls.youtube ?? 0) > 0 ? "grid-cols-3" : "grid-cols-2"
                    }`}>
                      <div className="rounded-xl surface-secondary border border-themed p-3 text-center">
                        <div className="flex items-center justify-center gap-2 mb-1">
                          <Instagram className="h-4 w-4 text-blue-500" />
                          <span className="text-xs text-themed-muted">Instagram</span>
                        </div>
                        <p className="text-xl font-bold text-themed font-mono tabular-nums">{usageData.apiCalls.instagram}</p>
                      </div>
                      <div className="rounded-xl surface-secondary border border-themed p-3 text-center">
                        <div className="flex items-center justify-center gap-2 mb-1">
                          <TikTokIcon className="h-4 w-4 text-themed" />
                          <span className="text-xs text-themed-muted">TikTok</span>
                        </div>
                        <p className="text-xl font-bold text-themed font-mono tabular-nums">{usageData.apiCalls.tiktok}</p>
                      </div>
                      {(usageData.apiCalls.youtube ?? 0) > 0 && (
                        <div className="rounded-xl surface-secondary border border-themed p-3 text-center">
                          <div className="flex items-center justify-center gap-2 mb-1">
                            <YouTubeIcon className="h-4 w-4 text-red-500" />
                            <span className="text-xs text-themed-muted">YouTube</span>
                          </div>
                          <p className="text-xl font-bold text-themed font-mono tabular-nums">{usageData.apiCalls.youtube ?? 0}</p>
                        </div>
                      )}
                    </div>
                  </>
                ) : (
                  <div className="h-[250px] flex items-center justify-center text-themed-dim text-sm">
                    No platform posts in this range
                  </div>
                )}
              </div>
            </motion.div>
          </div>

          {/* User Growth Chart (LineChart) */}
          <motion.div
            initial={{ opacity: 0, y: 20 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ delay: 0.4 }}
          >
            <div className="rounded-xl border border-themed bg-[var(--surface)] p-6">
              <div className="flex items-center gap-3 mb-6 pb-4 border-b border-themed">
                <Users className="text-emerald-500 dark:text-emerald-400 h-5 w-5" />
                <h3 className="text-lg font-semibold text-themed">
                  User Growth
                </h3>
                <div className="ml-auto flex items-center gap-4">
                  <div className="rounded-lg surface-secondary border border-themed px-3 py-1.5">
                    <span className="text-xs text-themed-dim">Active 7d: </span>
                    <span className="text-sm font-bold text-themed font-mono tabular-nums">{usageData.activeUsers.last7d}</span>
                  </div>
                  <div className="rounded-lg surface-secondary border border-themed px-3 py-1.5">
                    <span className="text-xs text-themed-dim">Active 30d: </span>
                    <span className="text-sm font-bold text-themed font-mono tabular-nums">{usageData.activeUsers.last30d}</span>
                  </div>
                </div>
              </div>
              {usageData.userGrowth.length > 0 ? (
                <ResponsiveContainer width="100%" height={250}>
                  <LineChart data={usageData.userGrowth}>
                    <CartesianGrid strokeDasharray="3 3" stroke="var(--glass-border)" />
                    <XAxis
                      dataKey="date"
                      tick={{ fill: "var(--glass-text-muted)", fontSize: 11 }}
                      axisLine={{ stroke: "var(--glass-border)" }}
                      tickFormatter={(v: string) => v.slice(5)}
                    />
                    <YAxis
                      yAxisId="left"
                      tick={{ fill: "var(--glass-text-muted)", fontSize: 11 }}
                      axisLine={{ stroke: "var(--glass-border)" }}
                    />
                    <YAxis
                      yAxisId="right"
                      orientation="right"
                      tick={{ fill: "var(--glass-text-muted)", fontSize: 11 }}
                      axisLine={{ stroke: "var(--glass-border)" }}
                    />
                    <Tooltip contentStyle={chartTooltipStyle} />
                    <Line
                      yAxisId="left"
                      type="monotone"
                      dataKey="newUsers"
                      stroke="#10b981"
                      strokeWidth={2}
                      dot={false}
                      name="New Users"
                    />
                    <Line
                      yAxisId="right"
                      type="monotone"
                      dataKey="totalUsers"
                      stroke="#6366f1"
                      strokeWidth={2}
                      dot={false}
                      name="Total Users"
                      strokeDasharray="5 5"
                    />
                  </LineChart>
                </ResponsiveContainer>
              ) : (
                <div className="h-[250px] flex items-center justify-center text-themed-dim text-sm">
                  No user data for this range
                </div>
              )}
              <div className="flex items-center gap-6 mt-4 pt-4 border-t border-themed">
                <div className="flex items-center gap-2">
                  <span className="inline-block h-3 w-3 rounded-full bg-emerald-500" />
                  <span className="text-xs text-themed-muted">New Users / Day</span>
                </div>
                <div className="flex items-center gap-2">
                  <span className="inline-block h-0.5 w-5" style={{ borderBottom: "2px dashed var(--color-tiktok-accent)" }} />
                  <span className="text-xs text-themed-muted">Total Users (cumulative)</span>
                </div>
              </div>
            </div>
          </motion.div>

          {/* DB breakdown detail */}
          <motion.div
            initial={{ opacity: 0, y: 20 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ delay: 0.45 }}
          >
            <div className="rounded-xl border border-themed bg-[var(--surface)] p-6">
              <div className="flex items-center gap-3 mb-4 pb-4 border-b border-themed">
                <Database className="text-blue-600 dark:text-blue-500 h-5 w-5" />
                <h3 className="text-lg font-semibold text-themed">
                  Database Breakdown
                </h3>
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
                {Object.entries(usageData.services.database.breakdown).map(([table, count]) => (
                  <div key={table} className="rounded-xl surface-secondary border border-themed p-3 text-center">
                    <p className="text-lg font-bold text-themed font-mono tabular-nums">{count.toLocaleString()}</p>
                    <p className="text-xs text-themed-dim mt-0.5 capitalize">{table}</p>
                  </div>
                ))}
              </div>
            </div>
          </motion.div>
        </>
      ) : null}

      {/* ════════════════════════════════════════════════════════════════
          WORKER STATUS
          ════════════════════════════════════════════════════════════ */}

      <div className="border-t border-themed pt-6">
        <div className="flex items-center justify-between mb-4">
          <div>
            <h2 className="text-xl font-bold text-themed flex items-center gap-2">
              <Server className="w-5 h-5 text-blue-600 dark:text-blue-500" />
              Worker Services
            </h2>
            <p className="text-sm text-themed-muted mt-1">
              Live status of background services
              {workerStatus?.workerStartedAt && (
                <span className="ml-2 text-xs text-themed-dim">
                  &middot; Worker started {new Date(workerStatus.workerStartedAt).toLocaleString()}
                </span>
              )}
            </p>
          </div>
          <button
            onClick={loadWorkerStatus}
            disabled={workerLoading}
            className="px-3 py-1.5 rounded-lg text-xs font-medium surface-secondary border border-themed hover:border-black/20 dark:hover:border-white/20 transition-colors flex items-center gap-1.5"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${workerLoading ? "animate-spin" : ""}`} />
            Refresh
          </button>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
          {ALL_SERVICES.map((key) => {
            const hb = workerStatus?.services[key];
            const meta = SERVICE_LABELS[key] ?? { label: key, description: "" };

            const statusColor = !hb
              ? "text-zinc-400"
              : hb.stale
              ? "text-amber-400"
              : hb.status === "ok"
              ? "text-emerald-400"
              : hb.status === "error"
              ? "text-red-400"
              : "text-blue-400";

            const statusBg = !hb
              ? "bg-zinc-500/10"
              : hb.stale
              ? "bg-amber-500/10"
              : hb.status === "ok"
              ? "bg-emerald-500/10"
              : hb.status === "error"
              ? "bg-red-500/10"
              : "bg-blue-500/10";

            const statusLabel = !hb
              ? "No data"
              : hb.stale
              ? "Stale"
              : hb.status === "ok"
              ? "Healthy"
              : hb.status === "error"
              ? "Error"
              : "Running";

            const timeAgo = hb?.lastRunAt
              ? (() => {
                  const ms = Date.now() - new Date(hb.lastRunAt).getTime();
                  if (ms < 60_000) return "just now";
                  if (ms < 3_600_000) return `${Math.floor(ms / 60_000)}m ago`;
                  if (ms < 86_400_000) return `${Math.floor(ms / 3_600_000)}h ago`;
                  return `${Math.floor(ms / 86_400_000)}d ago`;
                })()
              : null;

            return (
              <div
                key={key}
                className="rounded-xl border border-themed surface-secondary p-4 space-y-2"
              >
                <div className="flex items-center justify-between">
                  <h3 className="text-sm font-semibold text-themed">{meta.label}</h3>
                  <span className={`inline-flex items-center gap-1 text-xs font-medium px-2 py-0.5 rounded-full ${statusBg} ${statusColor}`}>
                    <span className={`w-1.5 h-1.5 rounded-full ${statusColor.replace("text-", "bg-")}`} />
                    {statusLabel}
                  </span>
                </div>
                <p className="text-xs text-themed-dim">{meta.description}</p>
                {hb ? (
                  <div className="space-y-1 pt-1 border-t border-themed">
                    <div className="flex justify-between text-xs">
                      <span className="text-themed-muted">Last run</span>
                      <span className="text-themed">{timeAgo}</span>
                    </div>
                    {hb.lastDurationMs != null && (
                      <div className="flex justify-between text-xs">
                        <span className="text-themed-muted">Duration</span>
                        <span className="text-themed">
                          {hb.lastDurationMs < 1000
                            ? `${hb.lastDurationMs}ms`
                            : hb.lastDurationMs < 60_000
                            ? `${(hb.lastDurationMs / 1000).toFixed(1)}s`
                            : `${Math.floor(hb.lastDurationMs / 60_000)}m ${Math.floor((hb.lastDurationMs % 60_000) / 1000)}s`}
                        </span>
                      </div>
                    )}
                    {hb.message && (
                      <p className={`text-xs mt-1 ${hb.status === "error" ? "text-red-400" : "text-themed-dim"}`}>
                        {hb.message.length > 120 ? `${hb.message.slice(0, 120)}...` : hb.message}
                      </p>
                    )}
                  </div>
                ) : (
                  <p className="text-xs text-themed-dim italic pt-1">
                    Never run, waiting for first execution
                  </p>
                )}
              </div>
            );
          })}
        </div>
      </div>

      {/* ════════════════════════════════════════════════════════════════
          EXISTING STATS SECTIONS (preserved below usage tracker)
          ════════════════════════════════════════════════════════════ */}

      {/* Divider */}
      <div className="border-t border-themed pt-4">
        <h2 className="text-xl font-bold text-themed flex items-center gap-2 mb-2">
          <BarChart3 className="w-5 h-5 text-blue-500" />
          Platform Analytics
        </h2>
        <p className="text-sm text-themed-muted">Detailed user, post, and engagement data</p>
      </div>

      {!stats ? (
        <div className="text-center py-20 text-themed-muted">
          Loading stats...
        </div>
      ) : (
        <>
          {/* User Analytics */}
          <div>
            <h2 className="text-lg font-semibold text-themed mb-3 flex items-center gap-2">
              <Users className="w-5 h-5 text-blue-500" />
              User Analytics
            </h2>
            <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
              <StatCard label="Total Users" value={stats.users.total} icon={Users} color="primary" />
              <StatCard label="Free Users" value={stats.users.free} icon={Users} color="blue" />
              <StatCard label="Paying (Pro/Max)" value={stats.users.pro} icon={Crown} color="amber" />
              <StatCard label="Trial / non-paying MAX" value={stats.users.nonPayingMax} icon={Users} color="blue" />
            </div>
            <div className="grid grid-cols-2 md:grid-cols-4 gap-4 mt-4">
              <StatCard label="Active (7d)" value={stats.users.active7d} icon={Activity} color="green" />
            </div>

            <div className="grid grid-cols-3 gap-4 mt-4">
              <StatCard label="New Today" value={stats.users.newToday} icon={TrendingUp} color="green" />
              <StatCard label="New This Week" value={stats.users.newThisWeek} icon={TrendingUp} color="blue" />
              <StatCard label="New This Month" value={stats.users.newThisMonth} icon={TrendingUp} color="primary" />
            </div>

            {/* Signup Trend */}
            {stats.users.signupTrend.length > 0 && (
              <motion.div
                initial={{ opacity: 0, y: 20 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ delay: 0.5 }}
                className="mt-4"
              >
                <div className="rounded-xl border border-themed bg-[var(--surface)] p-6">
                  <h3 className="text-sm font-medium text-themed-muted mb-3">
                    Signups (last 30 days)
                  </h3>
                  <div className="flex items-end gap-1 h-24">
                    {stats.users.signupTrend.map((d) => {
                      const max = Math.max(
                        ...stats.users.signupTrend.map((x) => x.count),
                        1
                      );
                      const pct = (d.count / max) * 100;
                      return (
                        <div
                          key={d.date}
                          className="flex-1 bg-blue-600/30 rounded-t hover:bg-blue-600/50 transition-colors relative group"
                          style={{ height: `${Math.max(pct, 4)}%` }}
                          title={`${d.date}: ${d.count}`}
                        >
                          <div className="absolute -top-6 left-1/2 -translate-x-1/2 hidden group-hover:block text-xs text-themed bg-zinc-800 px-1.5 py-0.5 rounded whitespace-nowrap font-mono tabular-nums">
                            {d.count}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              </motion.div>
            )}
          </div>

          {/* Posting Analytics */}
          <div>
            <h2 className="text-lg font-semibold text-themed mb-3 flex items-center gap-2">
              <Send className="w-5 h-5 text-blue-400" />
              Posting Analytics
            </h2>
            <div className="grid grid-cols-2 md:grid-cols-5 gap-4">
              <StatCard label="Total Posts" value={stats.posts.total} icon={Send} color="blue" />
              <StatCard label="Scheduled" value={stats.posts.scheduled} icon={Send} color="primary" />
              <StatCard label="Published" value={stats.posts.published} icon={CheckCircle2} color="green" />
              <StatCard label="Failed" value={stats.posts.failed} icon={AlertTriangle} color="red" />
              <StatCard label="Avg / User" value={stats.posts.avgPerUser} icon={TrendingUp} color="amber" />
            </div>

            {/* Publishing health — TikTok app-level posting-cap hit rate. High +
                rising = PFM's shared TikTok client quota is exhausted (push PFM to
                raise it, or move to our own audited TikTok app). The reason lives
                only in PostLog text, so these are matched on `reached_active_user_cap`. */}
            {stats.publishing && (
              <div className="mt-4 grid grid-cols-2 md:grid-cols-5 gap-4">
                <StatCard
                  label="TikTok cap fails (24h)"
                  value={stats.publishing.tiktokCapFailures24h}
                  icon={AlertTriangle}
                  color={stats.publishing.tiktokCapFailures24h > 0 ? "red" : "green"}
                />
                <StatCard
                  label="TikTok cap fails (7d)"
                  value={stats.publishing.tiktokCapFailures7d}
                  icon={AlertTriangle}
                  color={stats.publishing.tiktokCapFailures7d > 0 ? "amber" : "green"}
                />
              </div>
            )}

            {/* Top Users */}
            {stats.posts.topUsers.length > 0 && (
              <motion.div
                initial={{ opacity: 0, y: 20 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ delay: 0.55 }}
                className="mt-4"
              >
                <div className="rounded-xl border border-themed bg-[var(--surface)] p-6">
                  <h3 className="text-sm font-medium text-themed-muted mb-3">
                    Top 10 Most Active Users
                  </h3>
                  <div className="space-y-2">
                    {stats.posts.topUsers.map((u, i) => (
                      <div key={u.id} className="flex items-center gap-3 text-sm">
                        <span className="w-6 text-right text-themed-dim font-mono">#{i + 1}</span>
                        <span className="flex-1 text-themed truncate">{u.name || u.email}</span>
                        <button
                          onClick={() => onTogglePlan(u.id, u.plan)}
                          disabled={togglingPlanId === u.id}
                          className={`px-2 py-0.5 rounded-full text-xs font-medium cursor-pointer hover:opacity-80 transition-opacity disabled:opacity-50 ${
                            u.plan === "ADMIN" ? "bg-red-500/20 text-red-300" : u.plan === "MAX" ? "bg-blue-500/20 text-blue-400" : u.plan === "PRO" ? "bg-amber-500/20 text-amber-300" : "bg-zinc-500/20 text-themed-muted"
                          }`}
                          title={`Plan (billing tier). Click to cycle: ${u.plan} → ${u.plan === "FREE" ? "PRO" : u.plan === "PRO" ? "ADMIN" : "FREE"}`}
                        >
                          {togglingPlanId === u.id ? "..." : u.plan}
                        </button>
                        <button
                          onClick={() => onToggleAdminRole(u.id, u.adminRole)}
                          disabled={togglingAdminRoleId === u.id}
                          className={`px-2 py-0.5 rounded-full text-xs font-medium cursor-pointer hover:opacity-80 transition-opacity disabled:opacity-50 ${
                            u.adminRole === "ADMIN"
                              ? "bg-blue-500/20 text-blue-400"
                              : "bg-zinc-500/20 text-themed-dim"
                          }`}
                          title={`Admin role (platform permission, separate from plan). Click to flip ${u.adminRole} → ${u.adminRole === "ADMIN" ? "USER" : "ADMIN"}${u.id === currentUserId ? ". WARNING: this is YOUR account. Demoting locks you out of /admin." : ""}`}
                        >
                          {togglingAdminRoleId === u.id ? "..." : u.adminRole === "ADMIN" ? "★ ADMIN" : "user"}
                        </button>
                        <button
                          onClick={() => onToggleOnboarding(u.id, u.onboardingCompleted)}
                          disabled={togglingOnboardingId === u.id}
                          className={`px-2 py-0.5 rounded-full text-xs font-medium cursor-pointer hover:opacity-80 transition-opacity disabled:opacity-50 ${
                            u.onboardingCompleted ? "bg-emerald-500/20 text-emerald-400" : "bg-amber-500/20 text-amber-400"
                          }`}
                          title={`Onboarding ${u.onboardingCompleted ? "completed" : "not completed"}. Click to ${u.onboardingCompleted ? "reset" : "mark complete"}`}
                        >
                          {togglingOnboardingId === u.id ? "..." : u.onboardingCompleted ? "Onboarded" : "Not onboarded"}
                        </button>
                        <span className="text-themed-muted font-mono tabular-nums">{u.postCount} posts</span>
                      </div>
                    ))}
                  </div>
                </div>
              </motion.div>
            )}
          </div>

          {/* Bot Analytics */}
          <div>
            <h2 className="text-lg font-semibold text-themed mb-3 flex items-center gap-2">
              <Bot className="w-5 h-5 text-emerald-500 dark:text-emerald-400" />
              Engagement Bot
            </h2>
            <div className="grid grid-cols-3 gap-4">
              <StatCard label="Total Sessions" value={stats.bot.totalSessions} icon={Bot} color="green" />
              <StatCard label="Completed" value={stats.bot.completed} icon={CheckCircle2} color="blue" />
              <StatCard label="Failed" value={stats.bot.failed} icon={AlertTriangle} color="red" />
            </div>
          </div>

          {/* Revenue */}
          <div>
            <h2 className="text-lg font-semibold text-themed mb-3 flex items-center gap-2">
              <DollarSign className="w-5 h-5 text-amber-400" />
              Revenue
            </h2>
            <div className="grid grid-cols-2 gap-4">
              <StatCard label="Active Subscriptions" value={stats.revenue.activeSubscriptions} icon={Crown} color="amber" />
              <StatCard label="MRR" value={`$${stats.revenue.mrr}`} icon={DollarSign} color="green" />
            </div>
          </div>

          {/* Brand Analytics */}
          <div>
            <h2 className="text-lg font-semibold text-themed mb-3 flex items-center gap-2">
              <Building2 className="w-5 h-5 text-blue-400" />
              Brand Analytics
            </h2>
            <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
              <StatCard label="Total Brands" value={stats.brands.total} icon={Building2} color="secondary" />
              <StatCard label="Total Payments" value={stats.brands.payments.total} icon={CreditCard} color="primary" />
              <StatCard label="Pending Payments" value={stats.brands.payments.pending} icon={AlertTriangle} color="amber" />
              <StatCard label="Sent Payments" value={stats.brands.payments.sent} icon={CheckCircle2} color="green" />
            </div>

            <div className="grid grid-cols-2 gap-4 mt-4">
              <StatCard label="Total Payment Volume" value={`$${stats.brands.payments.totalVolume.toLocaleString()}`} icon={DollarSign} color="blue" />
              <StatCard label="Sent Volume" value={`$${stats.brands.payments.sentVolume.toLocaleString()}`} icon={DollarSign} color="green" />
            </div>

            {/* Brand List */}
            {stats.brands.brandList.length > 0 && (
              <motion.div
                initial={{ opacity: 0, y: 20 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ delay: 0.6 }}
                className="mt-4"
              >
                <div className="rounded-xl border border-themed bg-[var(--surface)] p-6">
                  <h3 className="text-sm font-medium text-themed-muted mb-3">Brands</h3>
                  <div className="space-y-3">
                    {stats.brands.brandList.map((b) => (
                      <div key={b.id} className="border border-themed rounded-lg p-3">
                        <div className="flex items-center justify-between mb-1">
                          <span className="text-sm font-medium text-themed">{b.brandName || b.email}</span>
                          <div className="flex items-center gap-2">
                            <span className="text-xs text-themed-muted">{b.campaignCount} campaign{b.campaignCount !== 1 ? "s" : ""}</span>
                            <button
                              onClick={() => onDeleteBrand(b.id)}
                              disabled={deletingId === b.id}
                              className="p-1 rounded-md text-red-400/60 hover:text-red-400 hover:bg-red-500/10 transition-colors disabled:opacity-50"
                              title="Delete brand"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </div>
                        <span className="text-xs text-themed-dim">{b.email}</span>
                        {b.campaigns.length > 0 && (
                          <div className="mt-2 flex flex-wrap gap-2">
                            {b.campaigns.map((c) => (
                              <span key={c.id} className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-[var(--surface-secondary)] border border-themed text-themed text-xs">
                                {c.name}
                                <span className="text-themed-dim font-mono tabular-nums">({c.postCount})</span>
                              </span>
                            ))}
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                </div>
              </motion.div>
            )}
          </div>

          {/* Inspiration / Public Creators */}
          <div>
            <div className="flex items-center justify-between mb-3">
              <h2 className="text-lg font-semibold text-themed flex items-center gap-2">
                <Sparkles className="w-5 h-5 text-amber-400" />
                Public Creators (Inspiration)
              </h2>
              <button
                onClick={onBulkRefresh}
                disabled={refreshingCreators}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-amber-600/20 hover:bg-amber-600/30 text-amber-400 text-xs font-medium transition-colors disabled:opacity-50"
              >
                {refreshingCreators ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <RefreshCw className="w-3.5 h-3.5" />
                )}
                Refresh All Creators
              </button>
            </div>

            {refreshResult && (
              <div className="mb-4 px-3 py-2 rounded-lg bg-emerald-500/10 text-emerald-400 text-sm">
                {refreshResult}
              </div>
            )}

            {/* Add Creator Form */}
            <div className="rounded-xl border border-themed bg-[var(--surface)] p-6 mb-4">
              <h3 className="text-sm font-medium text-themed-muted mb-3">Add Public Creator</h3>
              <div className="flex items-center gap-3">
                {/* Platform toggle */}
                <div className="flex rounded-lg overflow-hidden border border-themed">
                  <button
                    type="button"
                    onClick={() => onSetAddCreatorPlatform("INSTAGRAM")}
                    className={`flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium transition-colors ${
                      addCreatorPlatform === "INSTAGRAM"
                        ? "bg-blue-500/30 text-blue-300"
                        : "bg-[var(--surface-secondary)] text-themed-muted hover:text-themed"
                    }`}
                  >
                    <Instagram className="w-3.5 h-3.5" />
                    IG
                  </button>
                  <button
                    type="button"
                    onClick={() => onSetAddCreatorPlatform("TIKTOK")}
                    className={`flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium transition-colors ${
                      addCreatorPlatform === "TIKTOK"
                        ? "bg-zinc-400/30 text-zinc-200"
                        : "bg-[var(--surface-secondary)] text-themed-muted hover:text-themed"
                    }`}
                  >
                    <Activity className="w-3.5 h-3.5" />
                    TT
                  </button>
                </div>
                {/* Username input */}
                <input
                  type="text"
                  placeholder="username"
                  value={addCreatorUsername}
                  onChange={(e) => onSetAddCreatorUsername(e.target.value.toLowerCase())}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") onAddCreator();
                  }}
                  className="flex-1 rounded-lg border border-themed bg-[var(--surface-secondary)] px-3 py-1.5 text-sm text-themed placeholder:text-themed-dim focus:outline-none focus:border-blue-500/50"
                />
                {/* Add button */}
                <button
                  onClick={onAddCreator}
                  disabled={addingCreator || !addCreatorUsername.trim()}
                  className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-600/20 hover:bg-emerald-600/30 text-emerald-400 text-xs font-medium transition-colors disabled:opacity-50"
                >
                  {addingCreator ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Plus className="w-3.5 h-3.5" />
                  )}
                  Add
                </button>
              </div>
            </div>

            {inspirationStats ? (
              <>
                <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
                  <StatCard label="Total Creators" value={inspirationStats.stats.totalCreators} icon={Users} color="amber" />
                  <StatCard label="Total Videos" value={inspirationStats.stats.totalVideos} icon={Sparkles} color="blue" />
                  <StatCard label="Scraped (24h)" value={inspirationStats.stats.recentlyScraped} icon={CheckCircle2} color="green" />
                  <StatCard label="With Errors" value={inspirationStats.stats.withErrors} icon={AlertTriangle} color="red" />
                </div>

                <div className="grid grid-cols-3 gap-4 mt-4">
                  <StatCard label="Instagram Creators" value={inspirationStats.stats.igCreators} icon={Instagram} color="secondary" />
                  <StatCard label="TikTok Creators" value={inspirationStats.stats.ttCreators} icon={Activity} color="primary" />
                  <StatCard label="Campaigns Using" value={inspirationStats.stats.campaignsUsingInspiration} icon={BarChart3} color="green" />
                </div>

                {/* Creator list */}
                {inspirationStats.creators.length > 0 && (
                  <motion.div
                    initial={{ opacity: 0, y: 20 }}
                    animate={{ opacity: 1, y: 0 }}
                    transition={{ delay: 0.65 }}
                    className="mt-4"
                  >
                    <div className="rounded-xl border border-themed bg-[var(--surface)] p-6">
                      <h3 className="text-sm font-medium text-themed-muted mb-3">
                        Public Creators ({inspirationStats.creators.length})
                      </h3>
                      <div className="space-y-2 max-h-80 overflow-y-auto">
                        {inspirationStats.creators.map((c) => (
                          <div key={c.id} className="flex items-center gap-3 text-sm py-1.5">
                            <span className="px-1.5 py-0.5 rounded text-[10px] font-bold uppercase bg-[var(--surface-secondary)] border border-themed text-themed-muted">
                              {platformShortLabel(c.platform)}
                            </span>
                            <span className="text-themed flex-1 truncate">@{c.username}</span>
                            <span className="text-themed-muted font-mono tabular-nums text-xs">{c.videoCount} videos</span>
                            <span className="text-themed-dim text-xs">{c.usedByCampaigns} campaign{c.usedByCampaigns !== 1 ? "s" : ""}</span>
                            {c.scrapeError ? (
                              <span title={c.scrapeError ?? undefined}>
                                <AlertTriangle className="w-3.5 h-3.5 text-red-400 flex-shrink-0" />
                              </span>
                            ) : c.lastScrapedAt ? (
                              <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 flex-shrink-0" />
                            ) : (
                              <span className="w-3.5 h-3.5 rounded-full bg-zinc-600 flex-shrink-0" />
                            )}
                            {/* Sync button — disabled for platforms the worker
                                has no scraper for (YouTube/Facebook), which
                                otherwise 501 on every click. */}
                            <button
                              onClick={() => onSyncCreator(c.id)}
                              disabled={
                                syncingCreatorId === c.id ||
                                !isScrapablePlatform(c.platform)
                              }
                              className="p-1 rounded hover:bg-[var(--surface-secondary)] text-themed-muted hover:text-blue-400 transition-colors disabled:opacity-50"
                              title={
                                isScrapablePlatform(c.platform)
                                  ? "Sync this creator"
                                  : `No ${platformShortLabel(c.platform)} scraper yet — this creator can't be refreshed`
                              }
                            >
                              {syncingCreatorId === c.id ? (
                                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                              ) : (
                                <RefreshCw className="w-3.5 h-3.5" />
                              )}
                            </button>
                            {/* Delete button */}
                            <button
                              onClick={() => {
                                if (confirm(`Delete @${c.username} (${c.platform})? This will remove all their videos and inspiration links.`)) {
                                  onDeleteCreator(c.id);
                                }
                              }}
                              disabled={deletingCreatorId === c.id}
                              className="p-1 rounded hover:bg-[var(--surface-secondary)] text-themed-muted hover:text-red-400 transition-colors disabled:opacity-50"
                              title="Delete this creator"
                            >
                              {deletingCreatorId === c.id ? (
                                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                              ) : (
                                <Trash2 className="w-3.5 h-3.5" />
                              )}
                            </button>
                          </div>
                        ))}
                      </div>
                    </div>
                  </motion.div>
                )}
              </>
            ) : (
              <div className="text-sm text-themed-muted">
                Loading inspiration stats...
              </div>
            )}
          </div>
        </>
      )}
    </motion.div>
  );
}
