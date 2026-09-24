"use client";

import { useState, useEffect, useCallback, useMemo } from "react";
import { motion } from "framer-motion";
import { RippleLoader } from "@/components/shadcn/ripple-loader";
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
  Shield,
  Building2,
  CreditCard,
  RefreshCw,
  Instagram,
  UserCheck,

  Trash2,
  HardDrive,
  Database,
  Mail,
  Server,
  Zap,
} from "lucide-react";
import { TikTokIcon, YouTubeIcon } from "@/components/ui/PlatformIcon";
import { AdminPlanControl } from "./AdminPlanControl";
import { PLAN_TIERS, PLAN_TIER_LABELS } from "@/lib/plan-tiers";
import { StatCard } from "@/components/ui/StatCard";
import { AdminSectionHeader } from "./AdminSectionHeader";
import { mrrLegacyNote } from "./mrr-legacy-note";
import {
  chartTooltipStyle,
  type AdminStats,
  type UsageData,
} from "./AdminUI";
import { rankBrandsByActivity } from "@/lib/admin/brand-deal-summary";

// ─── Props ──────────────────────────────────────────────────────────────────

interface AdminStatsTabProps {
  stats: AdminStats | null;
  usageData: UsageData | null;
  usageRange: "7" | "30" | "90";
  usageLoading: boolean;
  deletingId: string | null;
  togglingPlanId: string | null;
  togglingAdminRoleId: string | null;
  togglingOnboardingId: string | null;
  currentUserId: string | null;
  onSetUsageRange: (range: "7" | "30" | "90") => void;
  onDeleteBrand: (id: string) => void;
  /** See AdminManageTab — the cycle became an explicit selector. */
  onSetPlan: (
    userId: string,
    currentPlan: string,
    newPlan: string,
    userLabel: string,
  ) => void;
  onToggleAdminRole: (userId: string, currentRole: string) => void;
  onToggleOnboarding: (userId: string, currentValue: boolean) => void;
}

// ─── Component ──────────────────────────────────────────────────────────────

export default function AdminStatsTab({
  stats,
  usageData,
  usageRange,
  usageLoading,
  deletingId,
  togglingPlanId,
  togglingAdminRoleId,
  togglingOnboardingId,
  currentUserId,
  onSetUsageRange,
  onDeleteBrand,
  onSetPlan,
  onToggleAdminRole,
  onToggleOnboarding,
}: AdminStatsTabProps) {
  // Brands ranked by activity, with each brand's chip-worthy deals resolved.
  // See lib/admin/brand-deal-summary.ts for the rule and the reason for it.
  const rankedBrands = useMemo(
    () => rankBrandsByActivity(stats?.brands.brandList ?? []),
    [stats],
  );

  // ─── Worker status ────────────────────────────────────────────────────────

  interface ServiceHB {
    service: string;
    status: "ok" | "error" | "running";
    lastRunAt: string;
    lastDurationMs?: number;
    message?: string;
    stale: boolean;
  }

  interface WorkerLivenessDTO {
    state: "never" | "alive" | "quiet" | "down";
    lastSeenAt: string | null;
    lastSeenService: string | null;
    ageMs: number | null;
    startedAt: string | null;
  }

  const [workerStatus, setWorkerStatus] = useState<{
    services: Record<string, ServiceHB>;
    workerStartedAt: string | null;
    liveness: WorkerLivenessDTO;
    /** Every service that is SUPPOSED to report — the never-run denominator. */
    known: string[];
  } | null>(null);
  const [workerLoading, setWorkerLoading] = useState(false);
  const [showHealthyServices, setShowHealthyServices] = useState(false);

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
    "clip-retention-sweep": { label: "Clip Retention Sweep", description: "Hourly. Deletes S3 bytes once every post using a clip is published, after the 7 day grace" },
    "refresh-orchestrator": { label: "Refresh Orchestrator", description: "Hourly liveness stamp for the view refresh lanes" },
    "health-alert-digest": { label: "Health Alert Digest", description: "Rolls up system health alerts every 10 minutes" },
    "escrow-disburse": { label: "Escrow Disbursement", description: "Releases held UGC Deal funds every 5 minutes" },
  };

  /** kebab-case service id to a readable fallback label. */
  const prettyService = (key: string) =>
    key.split("-").map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(" ");

  // The union of "has ever reported" and "is supposed to report". A key that
  // is only in the second set has NEVER RUN, which is deliberately a different
  // card from a job that ran and found nothing to do.
  const ALL_SERVICES = useMemo(() => {
    const known = workerStatus?.known ?? [];
    const reported = Object.keys(workerStatus?.services ?? {});
    return Array.from(new Set([...known, ...reported])).sort();
  }, [workerStatus]);

  // Sort key. `never` sits LAST, not with the failures: a job that has never
  // reported is usually a role this deployment does not run, so ranking it as
  // a problem buries the one sweep that genuinely broke. It is still its own
  // bucket, never folded into "healthy" and never shown as a zero.
  const serviceRank = (hb: ServiceHB | undefined) =>
    !hb ? 3 : hb.status === "error" ? 0 : hb.stale ? 1 : 2;

  const orderedServices = useMemo(
    () =>
      [...ALL_SERVICES].sort((a, b) => {
        const d = serviceRank(workerStatus?.services[a]) - serviceRank(workerStatus?.services[b]);
        return d !== 0 ? d : a.localeCompare(b);
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [ALL_SERVICES, workerStatus],
  );

  const attentionServices = orderedServices.filter(
    (k) => serviceRank(workerStatus?.services[k]) <= 1,
  );
  const neverRunServices = orderedServices.filter(
    (k) => serviceRank(workerStatus?.services[k]) === 3,
  );
  const healthyServices = orderedServices.filter(
    (k) => serviceRank(workerStatus?.services[k]) === 2,
  );
  const visibleServices = showHealthyServices
    ? orderedServices
    : attentionServices;

  const relativeAge = (ms: number) => {
    if (ms < 60_000) return "less than a minute";
    if (ms < 3_600_000) {
      const m = Math.floor(ms / 60_000);
      return `${m} minute${m === 1 ? "" : "s"}`;
    }
    if (ms < 86_400_000) {
      const h = Math.floor(ms / 3_600_000);
      return `${h} hour${h === 1 ? "" : "s"}`;
    }
    const d = Math.floor(ms / 86_400_000);
    return `${d} day${d === 1 ? "" : "s"}`;
  };

  // The derived "is it alive" answer, in words. `never` is NOT collapsed into
  // `down`: nothing has ever reported, which usually means a fresh Redis or a
  // worker that has not booted since the hash was created.
  const liveness = workerStatus?.liveness;
  const livenessCopy: Record<
    WorkerLivenessDTO["state"],
    { headline: string; tone: "ok" | "warn" | "bad" }
  > = {
    alive: { headline: "Worker is alive", tone: "ok" },
    quiet: { headline: "Worker has gone quiet", tone: "warn" },
    down: { headline: "Worker is not reporting", tone: "bad" },
    never: { headline: "Worker has never reported", tone: "bad" },
  };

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
          /**
           * ⚠️ THIS SAID "active PRO subscriber". It is not a PRO count and
           * never was: `subscriptions.list({status:"active"})` filters on
           * status, never on tier, so it counts LITE, PRO, MAX and every other
           * subscription billed on the account.
           *
           * ⚠️ AND IT IS A FLOOR, NOT A TOTAL. That call takes Stripe's
           * per-page maximum of 100 and has never paged, so at 101 active
           * subscriptions the card silently reported the first 100 — and it
           * UNDER-reports, so nothing looks wrong. `truncated` is Stripe's own
           * `has_more`; when it is set the caption says so rather than
           * printing a confident wrong number.
           */
          detail: usageData.services.stripe.truncated
            ? `100+ active subscriptions. Stripe returned more than one page, so this is a FLOOR, not a total.`
            : `${usageData.services.stripe.proUsers} active subscription${usageData.services.stripe.proUsers !== 1 ? "s" : ""} (all tiers)`,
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
          <h2 className="text-body-sm text-themed flex items-center gap-2">
            <Zap className="h-4 w-4 text-themed-dim" />
            Service &amp; API Usage
          </h2>
          <p className="text-sm text-themed-muted mt-1">
            Infrastructure costs, API calls, and growth metrics
          </p>
        </div>
        {/* A range picker is not the view's primary action, so its selected
            state is the raised neutral rung, not a second filled blue (§6).
            Track on rung 1, selected pill on rung 2, so it elevates in BOTH
            themes. */}
        <div className="flex items-center gap-1 rounded-md border border-themed bg-[var(--surface)] p-1">
          {(["7", "30", "90"] as const).map((range) => (
            <button
              key={range}
              onClick={() => onSetUsageRange(range)}
              className={`text-control min-h-[28px] rounded-sm px-2.5 transition-colors duration-state ease-state ${
                usageRange === range
                  ? "bg-[var(--surface-secondary)] text-themed ring-1 ring-[var(--glass-border)]"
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
                  {/* The 48px tinted icon plate is gone (§8: nothing
                      decorative that carries no information) and the figure
                      leaves the mono face for Inter with tabular figures —
                      §3 keeps mono for IDs and technical metadata, and a
                      dollar total at 24px in mono reads like a terminal. */}
                  <div className="flex flex-col gap-2 rounded-xl border border-themed bg-[var(--surface)] p-4">
                    <div className="flex items-center justify-between gap-2">
                      <p className="text-micro uppercase text-themed-muted">
                        {card.title}
                      </p>
                      <Icon className="h-3.5 w-3.5 shrink-0 text-themed-dim" aria-hidden />
                    </div>
                    <p className="nums text-heading-3 leading-none text-themed">
                      {card.value}
                    </p>
                    <p className="text-label text-themed-dim">{card.detail}</p>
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
              <div className="rounded-xl border border-themed bg-[var(--surface)] p-5">
                <div className="mb-4 flex items-center gap-2 border-b border-themed pb-3">
                  <Activity className="text-themed-dim h-4 w-4" />
                  <h3 className="text-body-sm text-themed">
                    Usage Over Time
                  </h3>
                </div>
                {usageData.usageOverTime.length > 0 ? (
                  <ResponsiveContainer width="100%" height={250}>
                    <AreaChart data={usageData.usageOverTime}>
                      <defs>
                        <linearGradient id="postGrad" x1="0" y1="0" x2="0" y2="1">
                          <stop offset="5%" stopColor="var(--chart-1)" stopOpacity={0.3} />
                          <stop offset="95%" stopColor="var(--chart-1)" stopOpacity={0} />
                        </linearGradient>
                        <linearGradient id="videoGradAdmin" x1="0" y1="0" x2="0" y2="1">
                          <stop offset="5%" stopColor="var(--chart-2)" stopOpacity={0.3} />
                          <stop offset="95%" stopColor="var(--chart-2)" stopOpacity={0} />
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
                      {/* --chart-N, not pre-V2 Tailwind literals: the axes and
                          grid on these admin charts were already tokens, so the
                          series were the only thing not following the theme. */}
                      <Area type="monotone" dataKey="posts" stroke="var(--chart-1)" fill="url(#postGrad)" strokeWidth={2} name="Posts" />
                      <Area type="monotone" dataKey="videos" stroke="var(--chart-2)" fill="url(#videoGradAdmin)" strokeWidth={2} name="Videos" />
                    </AreaChart>
                  </ResponsiveContainer>
                ) : (
                  <div className="h-[250px] flex items-center justify-center text-themed-dim text-sm">
                    No activity data for this range
                  </div>
                )}
                <div className="flex items-center gap-6 mt-4 pt-4 border-t border-themed">
                  <div className="flex items-center gap-2">
                    <span className="inline-block h-3 w-3 rounded-full bg-[var(--color-primary)]" />
                    <span className="text-xs text-themed-muted">Posts Created</span>
                  </div>
                  <div className="flex items-center gap-2">
                    <span className="inline-block h-3 w-3 rounded-full bg-[var(--color-success)]" />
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
              <div className="rounded-xl border border-themed bg-[var(--surface)] p-5">
                <div className="mb-4 flex items-center gap-2 border-b border-themed pb-3">
                  <BarChart3 className="text-themed-dim h-4 w-4" />
                  <h3 className="text-body-sm text-themed">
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
                        <Bar dataKey="posts" fill="var(--chart-1)" radius={[4, 4, 0, 0]} name="Posts" />
                      </BarChart>
                    </ResponsiveContainer>
                    <div className={`grid gap-4 mt-4 pt-4 border-t border-themed ${
                      (usageData.apiCalls.youtube ?? 0) > 0 ? "grid-cols-3" : "grid-cols-2"
                    }`}>
                      <div className="rounded-xl surface-secondary border border-themed p-3 text-center">
                        <div className="flex items-center justify-center gap-2 mb-1">
                          <Instagram className="h-4 w-4 text-[var(--chart-instagram)]" />
                          <span className="text-xs text-themed-muted">Instagram</span>
                        </div>
                        <p className="nums text-body-lg text-themed">{usageData.apiCalls.instagram}</p>
                      </div>
                      <div className="rounded-xl surface-secondary border border-themed p-3 text-center">
                        <div className="flex items-center justify-center gap-2 mb-1">
                          <TikTokIcon className="h-4 w-4 text-themed" />
                          <span className="text-xs text-themed-muted">TikTok</span>
                        </div>
                        <p className="nums text-body-lg text-themed">{usageData.apiCalls.tiktok}</p>
                      </div>
                      {(usageData.apiCalls.youtube ?? 0) > 0 && (
                        <div className="rounded-xl surface-secondary border border-themed p-3 text-center">
                          <div className="flex items-center justify-center gap-2 mb-1">
                            <YouTubeIcon className="h-4 w-4 text-[var(--chart-youtube)]" />
                            <span className="text-xs text-themed-muted">YouTube</span>
                          </div>
                          <p className="nums text-body-lg text-themed">{usageData.apiCalls.youtube ?? 0}</p>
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
            <div className="rounded-xl border border-themed bg-[var(--surface)] p-5">
              <div className="mb-4 flex items-center gap-2 border-b border-themed pb-3">
                <Users className="text-themed-dim h-4 w-4" />
                <h3 className="text-body-sm text-themed">
                  User Growth
                </h3>
                <div className="ml-auto flex items-center gap-4">
                  <div className="rounded-lg surface-secondary border border-themed px-3 py-1.5">
                    <span className="text-xs text-themed-dim">Active 7d: </span>
                    <span className="nums text-caption text-themed">{usageData.activeUsers.last7d}</span>
                  </div>
                  <div className="rounded-lg surface-secondary border border-themed px-3 py-1.5">
                    <span className="text-xs text-themed-dim">Active 30d: </span>
                    <span className="nums text-caption text-themed">{usageData.activeUsers.last30d}</span>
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
                      stroke="var(--chart-2)"
                      strokeWidth={2}
                      dot={false}
                      name="New Users"
                    />
                    <Line
                      yAxisId="right"
                      type="monotone"
                      dataKey="totalUsers"
                      stroke="var(--chart-5)"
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
                  <span className="inline-block h-3 w-3 rounded-full bg-[var(--color-success)]" />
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
            <div className="rounded-xl border border-themed bg-[var(--surface)] p-5">
              <div className="mb-4 flex items-center gap-2 border-b border-themed pb-3">
                <Database className="text-themed-dim h-4 w-4" />
                <h3 className="text-body-sm text-themed">
                  Database Breakdown
                </h3>
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
                {Object.entries(usageData.services.database.breakdown).map(([table, count]) => (
                  <div key={table} className="rounded-xl surface-secondary border border-themed p-3 text-center">
                    <p className="nums text-body-sm text-themed">{count.toLocaleString()}</p>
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

      <div data-testid="worker-health" className="border-t border-themed pt-6 space-y-4">
        <AdminSectionHeader
          eyebrow="Background worker"
          title="Worker health"
          description="Is the worker alive, and what did each recurring job do on its last run."
          icon={Server}
          accent="blue"
          meta={
            <button
              onClick={loadWorkerStatus}
              disabled={workerLoading}
              className="px-3 py-1.5 rounded-lg text-xs font-medium surface-secondary border border-themed hover:border-themed-strong transition-colors flex items-center gap-1.5"
            >
              {workerLoading ? (
                <RippleLoader variant="inline" hideLabel color="current" label="Refreshing" size={14} />
              ) : (
                <RefreshCw className="w-3.5 h-3.5" />
              )}
              Refresh
            </button>
          }
        />

        {/* ── Liveness banner ────────────────────────────────────────────── */}
        {liveness && (() => {
          const copy = livenessCopy[liveness.state];
          const ink =
            copy.tone === "ok"
              ? "var(--color-success)"
              : copy.tone === "warn"
                ? "var(--color-warning)"
                : "var(--color-danger)";
          return (
            <div
              className="rounded-xl border p-4 space-y-1"
              style={{
                borderColor: `color-mix(in srgb, ${ink} 35%, transparent)`,
                background: `color-mix(in srgb, ${ink} 8%, transparent)`,
              }}
            >
              <div className="flex items-center gap-2">
                <span
                  className="w-2 h-2 rounded-full shrink-0"
                  style={{ background: ink }}
                />
                <h3 className="text-body-sm font-medium" style={{ color: ink }}>
                  {copy.headline}
                </h3>
              </div>
              <p className="text-sm text-themed">
                {liveness.state === "never"
                  ? "No background job has ever written a heartbeat. Either the worker has not started since this Redis was created, or it cannot reach Redis."
                  : `Last seen ${relativeAge(liveness.ageMs ?? 0)} ago, from ${
                      SERVICE_LABELS[liveness.lastSeenService ?? ""]?.label ??
                      prettyService(liveness.lastSeenService ?? "")
                    }.`}
              </p>
              <p className="text-xs text-themed-muted">
                {liveness.state === "alive"
                  ? "A recurring job ran in the last 15 minutes, so the process is ticking. This does not prove every replica is up. Check the per job list below for that."
                  : liveness.state === "never"
                    ? "This is not the same as a job that ran and found nothing to do."
                    : "Short cadence jobs run every 5 to 10 minutes, so a gap this long means the process is not ticking."}
              </p>
              <p className="text-xs text-themed-dim pt-1">
                {liveness.startedAt
                  ? `Process last booted ${new Date(liveness.startedAt).toLocaleString()}. A boot stamp only proves it started once.`
                  : "No boot stamp recorded."}
              </p>
            </div>
          );
        })()}

        {/* ── Per job results ────────────────────────────────────────────── */}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-caption text-themed-muted">
            {attentionServices.length === 0
              ? `No recurring job needs a look.`
              : `${attentionServices.length} recurring job${attentionServices.length === 1 ? "" : "s"} need${attentionServices.length === 1 ? "s" : ""} a look.`}
            {" "}
            {healthyServices.length} reporting normally, {neverRunServices.length} never run.
          </p>
          {orderedServices.length > attentionServices.length && (
            <button
              onClick={() => setShowHealthyServices((v) => !v)}
              className="text-xs text-themed-muted hover:text-themed underline underline-offset-2"
            >
              {showHealthyServices
                ? "Show only jobs that need a look"
                : `Show all ${orderedServices.length} jobs`}
            </button>
          )}
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
          {visibleServices.map((key) => {
            const hb = workerStatus?.services[key];
            const meta = SERVICE_LABELS[key] ?? {
              label: prettyService(key),
              description: "",
            };

            const statusColor = !hb
              ? "text-themed-muted"
              : hb.stale
              ? "text-[var(--color-warning)]"
              : hb.status === "ok"
              ? "text-[var(--color-success)]"
              : hb.status === "error"
              ? "text-[var(--color-danger)]"
              : "text-[var(--color-primary)]";

            const statusBg = !hb
              ? "bg-[var(--surface-hover)]"
              : hb.stale
              ? "bg-[color-mix(in_srgb,var(--color-warning)_12%,transparent)]"
              : hb.status === "ok"
              ? "bg-[color-mix(in_srgb,var(--color-success)_12%,transparent)]"
              : hb.status === "error"
              ? "bg-[color-mix(in_srgb,var(--color-danger)_12%,transparent)]"
              : "bg-[color-mix(in_srgb,var(--color-primary)_12%,transparent)]";

            const statusLabel = !hb
              ? "Never run"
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
                  <h3 className="text-caption text-themed">{meta.label}</h3>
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
                      <p className={`text-xs mt-1 ${hb.status === "error" ? "text-[var(--color-danger)]" : "text-themed-dim"}`}>
                        {hb.message.length > 120 ? `${hb.message.slice(0, 120)}...` : hb.message}
                      </p>
                    )}
                  </div>
                ) : (
                  <p className="text-xs text-themed-muted pt-1 border-t border-themed">
                    Never run. No heartbeat has ever been recorded, so this is
                    not the same as a run that found nothing to do.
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
        <h2 className="text-body-sm text-themed flex items-center gap-2 mb-2">
          <BarChart3 className="h-4 w-4 text-themed-dim" />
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
            <h2 className="text-body-sm text-themed mb-3 flex items-center gap-2">
              <Users className="h-4 w-4 text-themed-dim" />
              User Analytics
            </h2>
            {/* ⛳ FOUR ROLLUPS, THEN THE BREAKDOWN THAT SUMS TO THE FIRST.
                This row used to be Total / Free / Paying(Pro-Max) /
                Trial-non-paying-MAX, with "Active (7d)" stranded alone on a
                four-column row below it. LITE appeared on none of them —
                because the route had no LITE count to render — so Ripple V2's
                entry paid tier was invisible on the only screen that reports
                who is on what, and the cards silently stopped summing to Total
                by exactly the number of Lite subscribers. */}
            <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
              <StatCard label="Total Users" value={stats.users.total} icon={Users} />
              <StatCard label="Paying subscribers" value={stats.users.paying} icon={Crown} tone="warn" />
              {/* ⚠️ THIS CARD READ "Trial / non-paying MAX" WHILE THE QUERY
                  BEHIND IT WAS `plan IN (PRO, MAX)`, so every non-paying PRO
                  row was counted here and then labelled MAX to the operator.
                  The count covers every SOLD tier now and the label says so. */}
              <StatCard label="On a paid tier, not paying" value={stats.users.nonPayingPaidTier} icon={Users} />
              <StatCard label="Active (7d)" value={stats.users.active7d} icon={Activity} tone="ok" />
            </div>

            {stats.users.trialConversion && (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4 mt-4">
                <StatCard
                  label="Trial → paid"
                  value={`${stats.users.trialConversion.ratePercent}%`}
                  sub={`${stats.users.trialConversion.converted} of ${stats.users.trialConversion.started} paid themselves. Leaves out Catalyst, org-paid, and admin comps.`}
                  icon={UserCheck}
                  tone="ok"
                />
              </div>
            )}

            <p className="text-caption text-themed-dim mt-4 mb-2">
              By plan. These five add up to Total Users.
            </p>
            {/* Driven by `PLAN_TIERS`, the canonical union: a tier added to the
                schema gets a card here without anyone remembering to add one,
                and `byPlan` is a groupBy seeded with every tier, so an EMPTY
                tier renders 0 rather than disappearing. "LITE is missing" and
                "LITE is empty" are different facts. */}
            <div className="grid grid-cols-2 md:grid-cols-5 gap-4">
              {PLAN_TIERS.map((tier) => (
                <StatCard
                  key={tier}
                  label={`${PLAN_TIER_LABELS[tier]} (${tier})`}
                  value={stats.users.byPlan[tier] ?? 0}
                  icon={tier === "ADMIN" ? Shield : Users}
                />
              ))}
            </div>

            <div className="grid grid-cols-3 gap-4 mt-4">
              <StatCard label="New Today" value={stats.users.newToday} icon={TrendingUp} tone="ok" />
              <StatCard label="New This Week" value={stats.users.newThisWeek} icon={TrendingUp} />
              <StatCard label="New This Month" value={stats.users.newThisMonth} icon={TrendingUp} />
            </div>

            {/* Signup Trend */}
            {stats.users.signupTrend.length > 0 && (
              <motion.div
                initial={{ opacity: 0, y: 20 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ delay: 0.5 }}
                className="mt-4"
              >
                <div className="rounded-xl border border-themed bg-[var(--surface)] p-5">
                  <h3 className="text-caption text-themed-muted mb-3">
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
                          className="flex-1 bg-[color-mix(in_srgb,var(--color-primary)_12%,transparent)] rounded-t hover:bg-[color-mix(in_srgb,var(--color-primary)_20%,transparent)] transition-colors relative group"
                          style={{ height: `${Math.max(pct, 4)}%` }}
                          title={`${d.date}: ${d.count}`}
                        >
                          <div className="absolute -top-6 left-1/2 -translate-x-1/2 hidden group-hover:block text-xs text-themed bg-[var(--surface-secondary)] px-1.5 py-0.5 rounded whitespace-nowrap font-mono tabular-nums">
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
            <h2 className="text-body-sm text-themed mb-3 flex items-center gap-2">
              <Send className="h-4 w-4 text-themed-dim" />
              Posting Analytics
            </h2>
            <div className="grid grid-cols-2 md:grid-cols-5 gap-4">
              <StatCard label="Total Posts" value={stats.posts.total} icon={Send} />
              <StatCard label="Scheduled" value={stats.posts.scheduled} icon={Send} />
              <StatCard label="Published" value={stats.posts.published} icon={CheckCircle2} tone="ok" />
              <StatCard label="Failed" value={stats.posts.failed} icon={AlertTriangle} tone="danger" />
              <StatCard label="Avg / User" value={stats.posts.avgPerUser} icon={TrendingUp} tone="warn" />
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
                  tone={stats.publishing.tiktokCapFailures24h > 0 ? "danger" : "ok"}
                />
                <StatCard
                  label="TikTok cap fails (7d)"
                  value={stats.publishing.tiktokCapFailures7d}
                  icon={AlertTriangle}
                  tone={stats.publishing.tiktokCapFailures7d > 0 ? "warn" : "ok"}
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
                <div className="rounded-xl border border-themed bg-[var(--surface)] p-5">
                  <h3 className="text-caption text-themed-muted mb-3">
                    Top 10 Most Active Users
                  </h3>
                  <div className="space-y-2">
                    {stats.posts.topUsers.map((u, i) => (
                      <div key={u.id} className="flex items-center gap-3 text-sm">
                        <span className="w-6 text-right text-themed-dim font-mono">#{i + 1}</span>
                        <span className="flex-1 text-themed truncate">{u.name || u.email}</span>
                        {/* ⛳ The shared selector. This badge was the WORST of
                            the four: it imported `adminPlanBadgeClass` and
                            NEVER CALLED IT (tsconfig has no noUnusedLocals, so
                            it compiled silently) while inlining its own 12%
                            ternary, and it called `adminPlanCycleTitle` — so
                            the tooltip said "FREE → LITE" while the click ran
                            the handler's FREE → PRO. The label lied in the
                            OPPOSITE direction from the drift plan-cycle.ts was
                            written to prevent. */}
                        <AdminPlanControl
                          plan={u.plan}
                          displayPlan={u.planDisplay}
                          userId={u.id}
                          userLabel={u.name || u.email}
                          busy={togglingPlanId === u.id}
                          hasRealSubscription={u.hasRealSubscription}
                          onSelect={(next) =>
                            onSetPlan(u.id, u.plan, next, u.name || u.email)
                          }
                        />
                        <button
                          onClick={() => onToggleAdminRole(u.id, u.adminRole)}
                          disabled={togglingAdminRoleId === u.id}
                          className={`px-2 py-0.5 rounded-full text-xs font-medium cursor-pointer hover:opacity-80 transition-opacity disabled:opacity-50 ${
                            u.adminRole === "ADMIN"
                              ? "bg-[color-mix(in_srgb,var(--color-primary)_12%,transparent)] text-[var(--color-primary)]"
                              : "bg-[var(--surface-hover)] text-themed-dim"
                          }`}
                          title={`Admin role (platform permission, separate from plan). Click to flip ${u.adminRole} → ${u.adminRole === "ADMIN" ? "USER" : "ADMIN"}${u.id === currentUserId ? ". WARNING: this is YOUR account. Demoting locks you out of /admin." : ""}`}
                        >
                          {togglingAdminRoleId === u.id ? "..." : u.adminRole === "ADMIN" ? "★ ADMIN" : "user"}
                        </button>
                        <button
                          onClick={() => onToggleOnboarding(u.id, u.onboardingCompleted)}
                          disabled={togglingOnboardingId === u.id}
                          className={`px-2 py-0.5 rounded-full text-xs font-medium cursor-pointer hover:opacity-80 transition-opacity disabled:opacity-50 ${
                            u.onboardingCompleted ? "bg-[color-mix(in_srgb,var(--color-success)_12%,transparent)] text-[var(--color-success)]" : "bg-[color-mix(in_srgb,var(--color-warning)_12%,transparent)] text-[var(--color-warning)]"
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
            <h2 className="text-body-sm text-themed mb-3 flex items-center gap-2">
              <Bot className="h-4 w-4 text-themed-dim" />
              Engagement Bot
            </h2>
            <div className="grid grid-cols-3 gap-4">
              <StatCard label="Total Sessions" value={stats.bot.totalSessions} icon={Bot} tone="ok" />
              <StatCard label="Completed" value={stats.bot.completed} icon={CheckCircle2} />
              <StatCard label="Failed" value={stats.bot.failed} icon={AlertTriangle} tone="danger" />
            </div>
          </div>

          {/* Revenue */}
          <div>
            <h2 className="text-body-sm text-themed mb-3 flex items-center gap-2">
              <DollarSign className="h-4 w-4 text-themed-dim" />
              Revenue
            </h2>
            <div className="grid grid-cols-2 gap-4">
              <StatCard label="Active Subscriptions" value={stats.revenue.activeSubscriptions} icon={Crown} tone="warn" />
              <StatCard
                label="MRR"
                value={`$${stats.revenue.mrr}`}
                icon={DollarSign}
                tone="ok"
                sub={mrrLegacyNote(stats.revenue)}
              />
            </div>
          </div>

          {/* Brand Analytics */}
          <div>
            <h2 className="text-body-sm text-themed mb-3 flex items-center gap-2">
              <Building2 className="h-4 w-4 text-themed-dim" />
              Brand Analytics
            </h2>
            <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
              <StatCard label="Total Brands" value={stats.brands.total} icon={Building2} />
              <StatCard label="Total Payments" value={stats.brands.payments.total} icon={CreditCard} />
              <StatCard label="Pending Payments" value={stats.brands.payments.pending} icon={AlertTriangle} tone="warn" />
              <StatCard label="Sent Payments" value={stats.brands.payments.sent} icon={CheckCircle2} tone="ok" />
            </div>

            <div className="grid grid-cols-2 gap-4 mt-4">
              <StatCard label="Total Payment Volume" value={`$${stats.brands.payments.totalVolume.toLocaleString()}`} icon={DollarSign} />
              <StatCard label="Sent Volume" value={`$${stats.brands.payments.sentVolume.toLocaleString()}`} icon={DollarSign} tone="ok" />
            </div>

            {/* ── Brands ───────────────────────────────────────────────
                Owner ask (2026-08-20): "this section of the admin panel makes
                no sense". It rendered EVERY UGC Deal of every brand as a chip
                carrying the deal's name and post count — and the names repeat
                verbatim inside a brand, so Creator Catalyst shipped 47 chips
                reading "Creator Catalyst UGC Program (0)" forty-seven times.
                Forty-seven identical chips say only "47 rows exist", which the
                header already says, and they pushed the next brand a screen
                and a half down.

                What an admin actually needs here is: which brands exist, and
                which of their deals are DOING anything. So:

                  · the deal NAME is not a distinguishing field inside a brand
                    (it repeats), so it is no longer the reason a chip renders.
                    postCount is the only field the API returns that separates
                    one deal from another, so it decides;
                  · a chip renders ONLY for a deal with posts, biggest first,
                    capped at LIVE_DEAL_CHIPS. Everything else collapses into
                    one muted "+N idle" — Creator Catalyst's forty-seven zeroes
                    become zero chips, because the header's "47 UGC Deals"
                    already carries the count;
                  · brands sort by total posts, so the ones with activity are
                    at the top instead of wherever the user query happened to
                    put them;
                  · a brand is ONE row (name, email, count, delete). A brand
                    with no deals therefore renders one line, not an empty
                    bordered region.

                "UGC Deals" is the product-wide rename of "campaigns". */}
            {stats.brands.brandList.length > 0 && (
              <motion.div
                initial={{ opacity: 0, y: 20 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ delay: 0.6 }}
                className="mt-4"
              >
                <div className="rounded-xl border border-themed bg-[var(--surface)] p-5">
                  <h3 className="text-caption text-themed-muted mb-2">Brands</h3>
                  <div
                    className="divide-y divide-[var(--border-hairline)]"
                    data-testid="admin-brand-list"
                  >
                    {rankedBrands.map(({ brand: b, live, idle }) => (
                      <div
                        key={b.id}
                        className="flex items-start justify-between gap-3 py-2 first:pt-0 last:pb-0"
                        data-testid="admin-brand-row"
                      >
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-baseline gap-x-2">
                            <span className="text-sm font-medium text-themed">{b.brandName || b.email}</span>
                            <span className="truncate text-xs text-themed-dim">{b.email}</span>
                          </div>
                          {/* No live deals means NO second line at all: "15 idle"
                              next to "15 UGC Deals" is the same fact twice, and
                              two of the five real brands are in exactly that
                              state. `idle` only earns its place beside a chip,
                              where it says what the chips are NOT showing. */}
                          {live.length > 0 && (
                            <div className="mt-1 flex flex-wrap items-center gap-1.5" data-testid="admin-brand-deals">
                              {live.map((c) => (
                                <span
                                  key={c.id}
                                  className="inline-flex max-w-[14rem] items-center gap-1 rounded-full border border-themed bg-[var(--surface-secondary)] px-2 py-0.5 text-xs text-themed"
                                  data-testid="admin-brand-deal-chip"
                                  title={c.name}
                                >
                                  <span className="truncate">{c.name}</span>
                                  <span className="font-mono tabular-nums text-themed-muted">{c.postCount}</span>
                                </span>
                              ))}
                              {idle > 0 && (
                                <span className="text-xs text-themed-dim" data-testid="admin-brand-idle">
                                  <span className="font-mono tabular-nums">{idle}</span> idle
                                </span>
                              )}
                            </div>
                          )}
                        </div>
                        <div className="flex shrink-0 items-center gap-2">
                          <span className="text-xs text-themed-muted">
                            <span className="font-mono tabular-nums">{b.campaignCount}</span> UGC Deal{b.campaignCount !== 1 ? "s" : ""}
                          </span>
                          <button
                            onClick={() => onDeleteBrand(b.id)}
                            disabled={deletingId === b.id}
                            className="rounded-md p-1 text-[var(--color-danger)] transition-colors hover:bg-[color-mix(in_srgb,var(--color-danger)_20%,transparent)] hover:text-[color-mix(in_srgb,var(--color-danger)_78%,var(--foreground))] disabled:opacity-50"
                            title="Delete brand"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              </motion.div>
            )}
          </div>

        </>
      )}
    </motion.div>
  );
}
