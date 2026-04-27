"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { motion } from "framer-motion";
import dayjs from "dayjs";
import relativeTime from "dayjs/plugin/relativeTime";
import {
  AlertOctagon,
  ChevronDown,
  Eye,
  Heart,
  Instagram,
  RefreshCw,
  Share2,
  TrendingDown,
  TrendingUp,
  Users,
  Zap,
} from "lucide-react";

import { GlassCard } from "@/components/ui/GlassCard";
import { Button } from "@/components/ui/Button";
import { Badge } from "@/components/ui/Badge";
import { Spinner } from "@/components/ui/Spinner";
import { useToast } from "@/lib/toast-context";

dayjs.extend(relativeTime);

// ─── Types (mirror server contract) ───────────────────────────────────────

interface AccountInsightDataPoint {
  date: string;
  value: number;
}

interface AccountInsights {
  reach: AccountInsightDataPoint[];
  views: AccountInsightDataPoint[];
  accountsEngaged: AccountInsightDataPoint[];
  totalInteractions: AccountInsightDataPoint[];
  netFollowerChange: number | null;
  profileLinksTaps: number | null;
}

interface MediaInsights {
  reach: number | null;
  views: number | null;
  likes: number | null;
  comments: number | null;
  saved: number | null;
  shares: number | null;
  totalInteractions: number | null;
  avgWatchTimeMs: number | null;
}

interface AnalyticsPost {
  id: string;
  platformPostId: string;
  caption: string | null;
  mediaUrl: string | null;
  mediaType: string;
  postedAt: string;
  insights: MediaInsights | null;
}

interface AnalyticsAccount {
  id: string;
  username: string;
  displayName: string | null;
  profilePictureUrl: string | null;
  followersCount: number | null;
  mediaCount: number | null;
}

interface AnalyticsResponse {
  account: AnalyticsAccount;
  accountInsights: AccountInsights | null;
  posts: AnalyticsPost[];
  fetchedAt: string;
}

interface ConnectedAccountSummary {
  id: string;
  platform: "INSTAGRAM" | "TIKTOK" | "YOUTUBE";
  username: string;
  displayName: string | null;
  profilePictureUrl: string | null;
  followersCount: number | null;
}

// ─── Helpers ───────────────────────────────────────────────────────────────

function formatCompactNumber(n: number): string {
  if (!Number.isFinite(n)) return "0";
  const abs = Math.abs(n);
  if (abs < 1000) return Math.round(n).toString();
  if (abs < 1_000_000) return `${(n / 1000).toFixed(abs < 10_000 ? 1 : 0)}K`;
  if (abs < 1_000_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  return `${(n / 1_000_000_000).toFixed(1)}B`;
}

function sumSeries(points: AccountInsightDataPoint[]): number {
  return points.reduce((acc, p) => acc + (Number.isFinite(p.value) ? p.value : 0), 0);
}

function truncate(s: string, max: number): string {
  if (s.length <= max) return s;
  return `${s.slice(0, max - 1)}…`;
}

function postTypeLabel(mediaType: string): string {
  const upper = mediaType.toUpperCase();
  if (upper === "REELS" || upper === "REEL") return "REEL";
  if (upper === "CAROUSEL_ALBUM" || upper === "CAROUSEL") return "CAROUSEL";
  if (upper === "IMAGE") return "POST";
  if (upper === "VIDEO") return "VIDEO";
  return upper || "POST";
}

function engagementRate(insights: MediaInsights | null): string {
  if (!insights) return "—";
  if (insights.totalInteractions === null || insights.reach === null) return "—";
  if (insights.reach === 0) return "—";
  const rate = (insights.totalInteractions / insights.reach) * 100;
  return `${rate.toFixed(1)}%`;
}

function formatMetric(n: number | null): string {
  if (n === null || !Number.isFinite(n)) return "—";
  return formatCompactNumber(n);
}

// ─── Subcomponents ─────────────────────────────────────────────────────────

interface RangePillsProps {
  value: 7 | 30 | 90;
  onChange: (next: 7 | 30 | 90) => void;
}

function RangePills({ value, onChange }: RangePillsProps) {
  const options: ReadonlyArray<7 | 30 | 90> = [7, 30, 90];
  return (
    <div className="flex items-center gap-1 rounded-lg bg-[var(--surface-secondary)] p-1">
      {options.map((days) => (
        <button
          key={days}
          type="button"
          onClick={() => onChange(days)}
          className={`px-3 py-2 text-xs font-medium rounded-md transition-colors min-h-[36px] ${
            value === days
              ? "bg-[var(--color-primary)] text-white"
              : "text-themed-muted hover:text-themed"
          }`}
        >
          {days}d
        </button>
      ))}
    </div>
  );
}

interface AccountSelectorProps {
  accounts: readonly ConnectedAccountSummary[];
  selectedId: string;
  onChange: (id: string) => void;
}

function AccountSelector({ accounts, selectedId, onChange }: AccountSelectorProps) {
  const selected = accounts.find((a) => a.id === selectedId) ?? accounts[0];
  if (!selected) return null;

  return (
    <div className="relative">
      <select
        value={selectedId}
        onChange={(e) => onChange(e.target.value)}
        className="appearance-none cursor-pointer pl-10 pr-9 h-10 rounded-lg border border-themed bg-[var(--surface-secondary)] text-sm font-medium text-themed focus:outline-none focus:ring-2 focus:ring-blue-500/30"
      >
        {accounts.map((acc) => (
          <option key={acc.id} value={acc.id}>
            @{acc.username}
            {acc.displayName ? ` — ${acc.displayName}` : ""}
          </option>
        ))}
      </select>
      <Instagram className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-[var(--color-instagram)]" />
      <ChevronDown className="pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 h-4 w-4 text-themed-dim" />
    </div>
  );
}

interface StatCardProps {
  label: string;
  value: string;
  subtitle: string;
  icon: React.ComponentType<{ className?: string }>;
  tone?: "default" | "positive" | "negative";
}

function StatCard({ label, value, subtitle, icon: Icon, tone = "default" }: StatCardProps) {
  const toneClass =
    tone === "positive"
      ? "text-emerald-500"
      : tone === "negative"
        ? "text-red-500"
        : "text-themed";
  return (
    <GlassCard className="p-5">
      <div className="flex items-center gap-2 text-themed-dim mb-3">
        <Icon className="h-4 w-4" />
        <span className="text-xs font-medium uppercase tracking-wide">{label}</span>
      </div>
      <p className={`text-3xl font-semibold tabular-nums ${toneClass}`}>{value}</p>
      <p className="mt-1 text-xs text-themed-dim">{subtitle}</p>
    </GlassCard>
  );
}

// ─── Page ──────────────────────────────────────────────────────────────────

export default function AnalyticsPage() {
  const toast = useToast();

  const [accounts, setAccounts] = useState<readonly ConnectedAccountSummary[] | null>(null);
  const [accountsError, setAccountsError] = useState<string>("");
  const [selectedAccountId, setSelectedAccountId] = useState<string>("");
  const [days, setDays] = useState<7 | 30 | 90>(30);

  const [data, setData] = useState<AnalyticsResponse | null>(null);
  const [isLoadingData, setIsLoadingData] = useState(false);
  const [dataError, setDataError] = useState<string>("");

  // Fetch the user's connected accounts once on mount.
  useEffect(() => {
    let cancelled = false;
    fetch("/api/accounts")
      .then(async (res) => {
        if (!res.ok) throw new Error("Could not load connected accounts.");
        const json = (await res.json()) as ConnectedAccountSummary[];
        if (cancelled) return;
        const igOnly = json.filter((a) => a.platform === "INSTAGRAM");
        setAccounts(igOnly);
        if (igOnly.length > 0) setSelectedAccountId(igOnly[0].id);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setAccountsError(err instanceof Error ? err.message : "Could not load accounts.");
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const fetchAnalytics = useCallback(
    async (accountId: string, rangeDays: 7 | 30 | 90, isManualRefresh = false) => {
      setIsLoadingData(true);
      setDataError("");
      try {
        const res = await fetch(
          `/api/analytics/instagram?accountId=${encodeURIComponent(accountId)}&days=${rangeDays}`,
        );
        if (!res.ok) {
          const body = (await res.json().catch(() => ({}))) as { error?: string };
          throw new Error(body.error ?? `Request failed with status ${res.status}`);
        }
        const json = (await res.json()) as AnalyticsResponse;
        setData(json);
        if (isManualRefresh) toast.success("Analytics refreshed");
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : "Could not load analytics.";
        setDataError(msg);
        if (isManualRefresh) toast.error(msg);
      } finally {
        setIsLoadingData(false);
      }
    },
    [toast],
  );

  // Re-fetch whenever the account or range changes.
  useEffect(() => {
    if (!selectedAccountId) return;
    void fetchAnalytics(selectedAccountId, days);
  }, [selectedAccountId, days, fetchAnalytics]);

  const handleRefresh = () => {
    if (!selectedAccountId) return;
    void fetchAnalytics(selectedAccountId, days, true);
  };

  // ─── Empty state: no IG accounts ─────────────────────────────────────────
  if (accounts !== null && accounts.length === 0) {
    return (
      <div className="space-y-6">
        <PageHeader />
        <GlassCard className="max-w-xl mx-auto text-center py-10">
          <Instagram className="mx-auto h-10 w-10 text-[var(--color-instagram)] mb-3" />
          <h2 className="text-lg font-semibold text-themed mb-1">
            No Instagram accounts connected
          </h2>
          <p className="text-sm text-themed-muted mb-5">
            Connect an Instagram account to see analytics for your posts.
          </p>
          <Link href="/accounts">
            <Button variant="primary" size="sm">
              <Share2 className="h-4 w-4 mr-2" />
              Connect an Instagram account
            </Button>
          </Link>
        </GlassCard>
      </div>
    );
  }

  // ─── Hard error fetching the account list ────────────────────────────────
  if (accountsError) {
    return (
      <div className="flex h-[50vh] items-center justify-center">
        <GlassCard className="max-w-md text-center">
          <AlertOctagon className="mx-auto h-10 w-10 text-red-400 mb-3" />
          <h2 className="text-lg font-semibold mb-1 text-themed">
            Could not load accounts
          </h2>
          <p className="text-themed-muted text-sm">{accountsError}</p>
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

  // ─── Initial load (accounts not yet fetched) ─────────────────────────────
  if (accounts === null) {
    return (
      <div className="flex h-[50vh] items-center justify-center">
        <Spinner size="lg" />
      </div>
    );
  }

  return (
    <div className="space-y-6 2xl:space-y-8">
      <PageHeader />

      {/* Controls row */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div className="flex items-center gap-3">
          <AccountSelector
            accounts={accounts}
            selectedId={selectedAccountId}
            onChange={setSelectedAccountId}
          />
          {data && (
            <span className="text-xs text-themed-dim hidden sm:inline">
              Updated {dayjs(data.fetchedAt).fromNow()}
            </span>
          )}
        </div>
        <div className="flex items-center gap-3">
          <RangePills value={days} onChange={setDays} />
          <Button
            variant="ghost"
            size="sm"
            className="border border-themed"
            onClick={handleRefresh}
            isLoading={isLoadingData}
          >
            <motion.span
              className="mr-2 inline-flex"
              animate={{ rotate: isLoadingData ? 360 : 0 }}
              transition={{
                duration: 0.8,
                repeat: isLoadingData ? Infinity : 0,
                ease: "linear",
              }}
            >
              <RefreshCw className="h-4 w-4" />
            </motion.span>
            Refresh
          </Button>
        </div>
      </div>

      {/* Body */}
      {dataError ? (
        <GlassCard className="max-w-xl mx-auto text-center py-10">
          <AlertOctagon className="mx-auto h-10 w-10 text-red-400 mb-3" />
          <h2 className="text-lg font-semibold text-themed mb-1">
            Could not load analytics
          </h2>
          <p className="text-themed-muted text-sm mb-4">{dataError}</p>
          <Button variant="primary" size="sm" onClick={handleRefresh}>
            Try again
          </Button>
        </GlassCard>
      ) : isLoadingData && !data ? (
        <div className="flex h-[40vh] items-center justify-center">
          <Spinner size="lg" />
        </div>
      ) : data ? (
        <AnalyticsBody data={data} days={days} />
      ) : null}
    </div>
  );
}

function PageHeader() {
  return (
    <div>
      <h1 className="text-2xl 2xl:text-3xl font-bold text-themed">
        Instagram Analytics
      </h1>
      <p className="mt-1 text-sm text-themed-muted">
        Track reach, engagement, and content performance for your connected accounts.
      </p>
    </div>
  );
}

interface AnalyticsBodyProps {
  data: AnalyticsResponse;
  days: 7 | 30 | 90;
}

function AnalyticsBody({ data, days }: AnalyticsBodyProps) {
  const { account, accountInsights, posts } = data;

  const totals = useMemo(() => {
    if (!accountInsights) {
      return {
        reach: null as number | null,
        views: null as number | null,
        interactions: null as number | null,
        followerChange: null as number | null,
      };
    }
    return {
      reach: sumSeries(accountInsights.reach),
      views: sumSeries(accountInsights.views),
      interactions: sumSeries(accountInsights.totalInteractions),
      followerChange: accountInsights.netFollowerChange,
    };
  }, [accountInsights]);

  const periodLabel = `in last ${days} days`;
  const followerChange = totals.followerChange;
  const followerTone: "positive" | "negative" | "default" =
    followerChange === null
      ? "default"
      : followerChange > 0
        ? "positive"
        : followerChange < 0
          ? "negative"
          : "default";

  const followerValue =
    followerChange === null
      ? "—"
      : `${followerChange > 0 ? "+" : ""}${formatCompactNumber(followerChange)}`;

  return (
    <>
      {/* Account summary card */}
      <GlassCard className="flex flex-col sm:flex-row sm:items-center gap-4">
        <div className="flex items-center gap-4 flex-1">
          {account.profilePictureUrl ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={account.profilePictureUrl}
              alt={account.username}
              className="h-14 w-14 rounded-full object-cover border border-themed"
            />
          ) : (
            <div className="h-14 w-14 rounded-full flex items-center justify-center bg-[var(--color-instagram)]/10">
              <Instagram className="h-6 w-6 text-[var(--color-instagram)]" />
            </div>
          )}
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <h2 className="text-lg font-semibold text-themed truncate">
                @{account.username}
              </h2>
              <Badge variant="glass">Instagram</Badge>
            </div>
            {account.displayName && (
              <p className="text-sm text-themed-muted truncate">{account.displayName}</p>
            )}
          </div>
        </div>
        <div className="flex items-center gap-6">
          <div>
            <p className="text-xs uppercase tracking-wide text-themed-dim">Followers</p>
            <p className="text-xl font-semibold text-themed tabular-nums">
              {account.followersCount !== null
                ? formatCompactNumber(account.followersCount)
                : "—"}
            </p>
          </div>
          <div>
            <p className="text-xs uppercase tracking-wide text-themed-dim">Posts</p>
            <p className="text-xl font-semibold text-themed tabular-nums">
              {account.mediaCount !== null
                ? formatCompactNumber(account.mediaCount)
                : "—"}
            </p>
          </div>
        </div>
      </GlassCard>

      {/* Stat row */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <StatCard
          label="Reach"
          value={formatMetric(totals.reach)}
          subtitle={periodLabel}
          icon={Eye}
        />
        <StatCard
          label="Views"
          value={formatMetric(totals.views)}
          subtitle={periodLabel}
          icon={TrendingUp}
        />
        <StatCard
          label="Engagement"
          value={formatMetric(totals.interactions)}
          subtitle={periodLabel}
          icon={Zap}
        />
        <StatCard
          label="Net Followers"
          value={followerValue}
          subtitle={periodLabel}
          icon={followerChange !== null && followerChange < 0 ? TrendingDown : Users}
          tone={followerTone}
        />
      </div>

      {/* Recent posts */}
      <GlassCard>
        <div className="flex items-center justify-between mb-4">
          <h2 className="text-sm font-semibold text-themed">Recent Posts</h2>
          <span className="text-xs text-themed-dim">
            {posts.length} {posts.length === 1 ? "post" : "posts"}
          </span>
        </div>

        {posts.length === 0 ? (
          <div className="text-center py-8">
            <Eye className="h-8 w-8 text-themed-dim mx-auto mb-3" />
            <p className="text-sm text-themed-muted">No posts to show yet.</p>
            <p className="text-xs text-themed-dim mt-1">
              Schedule a post to start collecting insights.
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto -mx-6 px-6">
            <table className="w-full min-w-[920px] text-sm">
              <thead>
                <tr className="text-left text-xs uppercase tracking-wide text-themed-dim border-b border-themed">
                  <th className="font-medium py-2 pr-3">Post</th>
                  <th className="font-medium py-2 pr-3">Type</th>
                  <th className="font-medium py-2 pr-3">Posted</th>
                  <th className="font-medium py-2 pr-3 text-right">Reach</th>
                  <th className="font-medium py-2 pr-3 text-right">Views</th>
                  <th className="font-medium py-2 pr-3 text-right">Likes</th>
                  <th className="font-medium py-2 pr-3 text-right">Comments</th>
                  <th className="font-medium py-2 pr-3 text-right">Saves</th>
                  <th className="font-medium py-2 pr-3 text-right">Shares</th>
                  <th className="font-medium py-2 pr-3 text-right">Eng. Rate</th>
                </tr>
              </thead>
              <tbody>
                {posts.map((post) => (
                  <PostRow key={post.id} post={post} />
                ))}
              </tbody>
            </table>
          </div>
        )}
      </GlassCard>
    </>
  );
}

interface PostRowProps {
  post: AnalyticsPost;
}

function PostRow({ post }: PostRowProps) {
  const insights = post.insights;
  const captionDisplay = post.caption ? truncate(post.caption, 60) : "—";

  return (
    <tr className="border-b border-themed/50 last:border-b-0 hover:bg-[var(--surface-hover)] transition-colors">
      <td className="py-3 pr-3">
        <div className="flex items-center gap-3 min-w-0">
          {post.mediaUrl ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={post.mediaUrl}
              alt=""
              className="h-10 w-10 rounded-md object-cover border border-themed shrink-0"
              loading="lazy"
            />
          ) : (
            <div className="h-10 w-10 rounded-md bg-[var(--surface-secondary)] border border-themed flex items-center justify-center shrink-0">
              <Heart className="h-4 w-4 text-themed-dim" />
            </div>
          )}
          <span className="text-sm text-themed truncate max-w-[280px]">
            {captionDisplay}
          </span>
        </div>
      </td>
      <td className="py-3 pr-3">
        <Badge variant="default">{postTypeLabel(post.mediaType)}</Badge>
      </td>
      <td className="py-3 pr-3 text-themed-muted whitespace-nowrap">
        {dayjs(post.postedAt).fromNow()}
      </td>
      <td className="py-3 pr-3 text-right tabular-nums text-themed">
        {formatMetric(insights?.reach ?? null)}
      </td>
      <td className="py-3 pr-3 text-right tabular-nums text-themed">
        {formatMetric(insights?.views ?? null)}
      </td>
      <td className="py-3 pr-3 text-right tabular-nums text-themed">
        {formatMetric(insights?.likes ?? null)}
      </td>
      <td className="py-3 pr-3 text-right tabular-nums text-themed">
        {formatMetric(insights?.comments ?? null)}
      </td>
      <td className="py-3 pr-3 text-right tabular-nums text-themed">
        {formatMetric(insights?.saved ?? null)}
      </td>
      <td className="py-3 pr-3 text-right tabular-nums text-themed">
        {formatMetric(insights?.shares ?? null)}
      </td>
      <td className="py-3 pr-3 text-right tabular-nums text-themed">
        {engagementRate(insights)}
      </td>
    </tr>
  );
}
