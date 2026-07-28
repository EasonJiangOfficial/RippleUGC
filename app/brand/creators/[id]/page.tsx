"use client";

import { use, useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { motion } from "framer-motion";
import {
  ArrowLeft,
  Eye,
  Video,
  DollarSign,
  Share2,
  BarChart3,
  TrendingUp,
  Instagram,
} from "lucide-react";
import {
  TikTokIcon,
  YouTubeIcon,
  FacebookIcon,
} from "@/components/ui/PlatformIcon";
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
import { GlassCard } from "@/components/ui/GlassCard";
import { Spinner } from "@/components/ui/Spinner";
import { getPlatformProfileUrl } from "@/lib/platform-display";
import { CreatorCadenceSection } from "@/components/charts/CreatorCadenceSection";
import { BrandTopVideos } from "@/app/brand/dashboard/BrandTopVideosSection";
import type { FetchTopVideos } from "@/app/brand/dashboard/BrandTopVideosSection";
import { LatestPostsSection } from "@/app/brand/dashboard/LatestPostsSection";
import type { FetchLatestPosts } from "@/app/brand/dashboard/LatestPostsSection";
import type {
  DashboardCampaignOption,
  LatestPostsPage,
  TopVideosPage,
} from "@/lib/community/dashboard-types";
import { BrandMatchingLibrary } from "@/components/brand/BrandVideoMatchingSection";
import { CreatorPayoutInfoCard } from "@/components/brand/CreatorPayoutInfoCard";
import { CreatorPaymentCustomizeCard } from "@/components/brand/CreatorPaymentCustomizeCard";
import { CreatorWeeklyGoalEditor } from "@/components/community/CreatorWeeklyGoalEditor";
import { useToast } from "@/lib/toast-context";
import { useImpersonation } from "@/components/ImpersonationBanner";
import { ProgressLogTimeline } from "@/components/org/ProgressLogTimeline";

interface CreatorDetail {
  id: string;
  name: string | null;
  email: string;
  image: string | null;
  username: string | null;
  joinedAt: string;
  totalViews: number;
  videoCount: number;
  totalPaid: number;
  platforms: string[];
  connectedAccountCount: number;
  /** Connected social accounts (platform + handle) for clickable profile links.
   *  `profileUrl` is server-resolved (YouTube channel id / TikTok permalink
   *  handle) since the bare username 404s for YT/TikTok. */
  accounts?: { platform: string; username: string; profileUrl?: string | null }[];
}

interface ViewsOverTimeEntry {
  date: string;
  views: number;
}
interface EarningsEntry {
  month: string;
  earnings: number;
}
interface PostFrequencyEntry {
  date: string;
  posts: number;
}
interface CreatorResponse {
  creator: CreatorDetail;
  viewsOverTime: ViewsOverTimeEntry[];
  viewsPerPlatform: {
    instagram: number;
    tiktok: number;
    youtube?: number;
    facebook?: number;
  };
  earningsPerMonth: EarningsEntry[];
  postFrequency: PostFrequencyEntry[];
  /** Baked all-time top videos (legacy seed; interactive card refetches). */
  topVideos: unknown[];
  campaignOptions?: DashboardCampaignOption[];
}

function formatNumber(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
  return String(n);
}

function formatMoney(n: number): string {
  return n.toLocaleString("en-US", { style: "currency", currency: "USD" });
}

function formatDate(iso: string): string {
  return new Date(iso).toLocaleDateString();
}

function initials(name: string | null, email: string): string {
  const src = name?.trim() ? name : email;
  return src
    .split(/[\s@.]+/)
    .filter(Boolean)
    .map((w) => w[0])
    .join("")
    .toUpperCase()
    .slice(0, 2);
}

function SectionHeader({
  icon: Icon,
  title,
  iconColor = "text-blue-500 dark:text-blue-400",
}: {
  icon: React.ComponentType<React.SVGProps<SVGSVGElement>>;
  title: string;
  iconColor?: string;
}) {
  return (
    <div className="flex items-center gap-3 mb-6 pb-4 border-b border-themed">
      <Icon className={`h-5 w-5 ${iconColor}`} />
      <h2 className="text-base font-semibold text-themed">{title}</h2>
    </div>
  );
}

/**
 * Exhaustive platform glyph — every Platform enum value renders its brand
 * icon. The old inline IG/TikTok-only checks left a creator's connected
 * YouTube (and Facebook) accounts invisible on this page. Each glyph carries
 * an aria-label with the platform name so screen readers (and tests) can see
 * which accounts are connected.
 */
function PlatformGlyph({
  platform,
  className = "h-4 w-4",
}: {
  platform: string;
  className?: string;
}) {
  if (platform === "INSTAGRAM") {
    return (
      <span role="img" aria-label="Instagram" className="inline-flex">
        <Instagram className={`${className} text-[var(--color-instagram)]`} />
      </span>
    );
  }
  if (platform === "TIKTOK") {
    return (
      <span role="img" aria-label="TikTok" className="inline-flex">
        <TikTokIcon className={`${className} text-themed`} />
      </span>
    );
  }
  if (platform === "YOUTUBE") {
    return (
      <span role="img" aria-label="YouTube" className="inline-flex">
        <YouTubeIcon className={className} />
      </span>
    );
  }
  if (platform === "FACEBOOK") {
    return (
      <span role="img" aria-label="Facebook" className="inline-flex">
        <FacebookIcon className={`${className} text-[#1877F2]`} />
      </span>
    );
  }
  return null;
}

const tooltipStyle = {
  background: "var(--surface)",
  border: "1px solid var(--glass-border)",
  borderRadius: "0.5rem",
  color: "var(--glass-text)",
  fontSize: "12px",
};

export default function BrandCreatorDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id: creatorId } = use(params);
  const router = useRouter();
  const toast = useToast();
  const { readOnly } = useImpersonation();
  const [data, setData] = useState<CreatorResponse | null>(null);
  const [loading, setLoading] = useState(true);
  // Bumped after every match/unmatch in the inline matching library AND every
  // Mark Irrelevant / Undo / pay override (library cards or the ledger table —
  // both live in the combined Videos card) — remounts the keyed cadence
  // section, silently refreshes the ledger AND the library (via their
  // refreshToken props, preserving optimistic state), and silently refetches
  // the page's own GET (hero totals + charts) below, which excludes flagged
  // posts server-side.
  const [matchVersion, setMatchVersion] = useState(0);

  // `silent` skips the loading flip so a refetch never collapses the mounted
  // page into the full-page spinner (that would unmount the matching panel /
  // breakdown mid-session). Stale data stays visible until the fresh payload
  // lands.
  const loadDetail = useCallback(
    async ({ silent = false }: { silent?: boolean } = {}) => {
      if (!silent) setLoading(true);
      try {
        const res = await fetch(`/api/brand/creators/${creatorId}`);
        if (!res.ok) throw new Error("load-failed");
        const body: CreatorResponse = await res.json();
        setData(body);
      } catch {
        toast.error("Failed to load creator");
      } finally {
        if (!silent) setLoading(false);
      }
    },
    [creatorId, toast],
  );

  // Top Videos + Latest Posts fetchers — SHARED BrandTopVideos /
  // LatestPostsSection (dashboard unification) pointed at this ONE creator.
  const fetchTopVideos = useCallback<FetchTopVideos>(async (args) => {
    const searchParams = new URLSearchParams({
      range: args.range,
      offset: String(args.offset),
      sort: args.sort,
    });
    if (args.range === "custom") {
      if (args.start) searchParams.set("start", args.start);
      if (args.end) searchParams.set("end", args.end);
    }
    if (args.campaignId) searchParams.set("campaignId", args.campaignId);
    const res = await fetch(
      `/api/brand/creators/${creatorId}/top-videos?${searchParams.toString()}`,
    );
    if (!res.ok) {
      const body = await res.json().catch(() => ({ error: "Request failed" }));
      throw new Error(body.error ?? `HTTP ${res.status}`);
    }
    return (await res.json()) as TopVideosPage;
  }, [creatorId]);

  const fetchLatestPosts = useCallback<FetchLatestPosts>(
    async ({ offset, limit, campaignId }) => {
      const searchParams = new URLSearchParams({
        offset: String(offset),
        limit: String(limit),
      });
      if (campaignId) searchParams.set("campaignId", campaignId);
      const res = await fetch(
        `/api/brand/creators/${creatorId}/latest-posts?${searchParams.toString()}`,
      );
      if (!res.ok) {
        const body = await res
          .json()
          .catch(() => ({ error: "Request failed" }));
        throw new Error(body.error ?? `HTTP ${res.status}`);
      }
      return (await res.json()) as LatestPostsPage;
    },
    [creatorId],
  );

  // Thumbnail self-heal (B4) — the brand-lens second rung, keyed by the
  // PlatformPost ROW id. Same endpoint the brand dashboard's Top Videos /
  // Latest Posts rows already use.
  const thumbnailHealUrl = useCallback(
    (postId: string) => `/api/brand/posts/${encodeURIComponent(postId)}/thumbnail`,
    [],
  );

  useEffect(() => {
    loadDetail();
  }, [loadDetail]);

  // Match / irrelevant changes alter the page-level payload server-side
  // (hero totals, views/earnings charts, top videos all exclude
  // marked-irrelevant posts) — refetch it on every bump, silently.
  useEffect(() => {
    if (matchVersion === 0) return;
    loadDetail({ silent: true });
  }, [matchVersion, loadDetail]);

  if (loading || !data) {
    return (
      <div className="flex items-center justify-center py-24">
        <Spinner size="lg" />
      </div>
    );
  }

  const { creator } = data;
  // IG / TikTok / YouTube always chart; Facebook only when it has views
  // (mirrors the dashboard overview chips, so FB-less brands see no change).
  const facebookViews = data.viewsPerPlatform.facebook ?? 0;
  const platformData = [
    { name: "Instagram", views: data.viewsPerPlatform.instagram, fill: "#E1306C" },
    { name: "TikTok", views: data.viewsPerPlatform.tiktok, fill: "#6366f1" },
    {
      name: "YouTube",
      views: data.viewsPerPlatform.youtube ?? 0,
      fill: "var(--chart-youtube)",
    },
    ...(facebookViews > 0
      ? [
          {
            name: "Facebook",
            views: facebookViews,
            fill: "var(--chart-facebook)",
          },
        ]
      : []),
  ];

  const stats = [
    { label: "Total Views", value: formatNumber(creator.totalViews), icon: Eye, color: "text-cyan-500" },
    { label: "Total Videos", value: formatNumber(creator.videoCount), icon: Video, color: "text-violet-500" },
    { label: "Total Paid", value: formatMoney(creator.totalPaid), icon: DollarSign, color: "text-emerald-500" },
    { label: "Platforms", value: String(creator.platforms.length), icon: Share2, color: "text-blue-500" },
  ];

  return (
    <div className="space-y-6">
      {/* Back button */}
      <button
        type="button"
        onClick={() => router.push("/brand/creators")}
        className="flex items-center gap-2 text-sm text-themed-muted hover:text-themed transition-colors"
      >
        <ArrowLeft size={16} />
        Back to Creators
      </button>

      {/* Creator header */}
      <GlassCard>
        <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex items-center gap-4">
            {creator.image ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={creator.image}
                alt=""
                className="h-16 w-16 rounded-full object-cover border border-themed"
              />
            ) : (
              <div className="flex h-16 w-16 items-center justify-center rounded-full bg-blue-600/15 border border-themed text-lg font-bold text-themed">
                {initials(creator.name, creator.email)}
              </div>
            )}
            <div>
              <h1 className="text-2xl font-bold tracking-tight text-themed">
                {creator.name ?? creator.email}
              </h1>
              <p className="mt-1 text-sm text-themed-muted">
                {creator.username
                  ? `@${creator.username}`
                  : creator.email}
                <span className="mx-2 text-themed-dim">•</span>
                Joined {formatDate(creator.joinedAt)}
              </p>
            </div>
          </div>

          {/* Connected accounts block — one glyph per connected platform.
              Rendered from the payload's platforms array (exhaustive), so a
              YouTube or Facebook account shows up exactly like IG/TikTok. */}
          <div className="flex items-center gap-2">
            {creator.platforms.map((p) => (
              <PlatformGlyph key={p} platform={p} className="h-5 w-5" />
            ))}
          </div>
        </div>

        {/* Clickable account handles — open each connected social profile in a
            new tab. Glyphs alone showed WHICH platforms were connected but not
            the handles/links the brand can actually visit. */}
        {creator.accounts && creator.accounts.length > 0 && (
          <div className="mt-4 flex flex-wrap items-center gap-2">
            {creator.accounts.map((a) => {
              // Server-resolved URL (YouTube channel id / TikTok handle);
              // fall back to the username-based builder for legacy payloads.
              const href =
                a.profileUrl ?? getPlatformProfileUrl(a.platform, a.username);
              const key = `${a.platform}:${a.username}`;
              const cls =
                "inline-flex items-center gap-1.5 rounded-full surface-secondary px-2.5 py-1 text-xs font-medium text-themed";
              const body = (
                <>
                  <PlatformGlyph platform={a.platform} className="h-3.5 w-3.5" />
                  <span className="truncate">@{a.username}</span>
                </>
              );
              return href ? (
                <a
                  key={key}
                  href={href}
                  target="_blank"
                  rel="noopener noreferrer"
                  className={`${cls} transition hover:underline hover:opacity-80`}
                  aria-label={`Open @${a.username} on ${a.platform}`}
                >
                  {body}
                </a>
              ) : (
                <span key={key} className={cls}>
                  {body}
                </span>
              );
            })}
          </div>
        )}
      </GlassCard>

      {/* Payout Info */}
      <CreatorPayoutInfoCard creatorId={creatorId} />

      {/* Customize payment — per-creator override of the campaign deal
          (base pay / CPM / view bonuses, each independently inheritable). */}
      <CreatorPaymentCustomizeCard creatorId={creatorId} />

      {/* Daily Discord digest — relocated to the Alerts page's per-creator
          list (owner decision 2026-07-16); CreatorDigestToggleCard removed. */}

      <CreatorWeeklyGoalEditor memberId={creatorId} apiPrefix="/api/brand/creators" orgLabel="brand" />

      {/* Daily progress log — the creator's own dated check-ins, plus any
          leader notes added alongside them. */}
      <ProgressLogTimeline orgKind="brand" creatorId={creatorId} readOnly={readOnly} />

      {/* Videos — the matching library IS the whole surface (owner: "the
          matching library should just be that"; the old per-video ledger
          card is gone). The library carries the canonical payout chips,
          click-to-edit pay pills, Mark Irrelevant, self-healing thumbnails
          and post click-throughs. refreshToken (NOT a remount key — a
          remount would wipe optimistic state) silently refetches it when
          anything else bumps matchVersion, and its own onChanged bumps the
          SAME matchVersion so the hero totals, charts and cadence refetch
          too — the irrelevant flag drops the post from every brand
          statistic, not just this card. */}
      <GlassCard>
        <div className="flex items-center gap-3 mb-6 pb-4 border-b border-themed">
          <Video className="h-5 w-5 text-emerald-500 dark:text-emerald-400 shrink-0" />
          <div className="min-w-0">
            <h2 className="text-base font-semibold text-themed">Videos</h2>
            <p className="text-xs text-themed-dim">
              Every video on {creator.name ?? "this creator"}&apos;s connected
              accounts: match cross-platform copies, set custom pay, and mark
              videos irrelevant. A matched group counts once, on its best
              platform. Click a thumbnail to open the post.
            </p>
          </div>
        </div>
        <BrandMatchingLibrary
          creatorId={creatorId}
          refreshToken={matchVersion}
          onChanged={() => setMatchVersion((v) => v + 1)}
        />
      </GlassCard>

      {/* Compact Stat Strip */}
      <div className="surface-card p-0 overflow-hidden">
        <div className="grid grid-cols-2 lg:grid-cols-4 divide-x divide-[var(--glass-border)]">
          {stats.map((stat, i) => {
            const Icon = stat.icon;
            return (
              <motion.div
                key={stat.label}
                className="flex items-center gap-3 p-4"
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                transition={{ delay: i * 0.04 }}
              >
                <Icon className={`h-4 w-4 shrink-0 ${stat.color}`} />
                <div className="min-w-0">
                  <p className="text-xs text-themed-dim truncate">{stat.label}</p>
                  <p className="text-lg font-semibold text-themed tabular-nums">
                    {stat.value}
                  </p>
                </div>
              </motion.div>
            );
          })}
        </div>
      </div>

      {/* Chart 1: Views Over Time — this creator's individual views trend */}
      <GlassCard>
        <SectionHeader
          icon={BarChart3}
          title="Views Over Time: this creator (last 90 days)"
          iconColor="text-blue-500 dark:text-blue-400"
        />
        <ResponsiveContainer width="100%" height={280}>
          <AreaChart data={data.viewsOverTime}>
            <defs>
              <linearGradient id="creatorViewsGradient" x1="0" y1="0" x2="0" y2="1">
                <stop offset="5%" stopColor="#3b82f6" stopOpacity={0.3} />
                <stop offset="95%" stopColor="#3b82f6" stopOpacity={0} />
              </linearGradient>
            </defs>
            <CartesianGrid strokeDasharray="3 3" stroke="var(--glass-border)" />
            <XAxis
              dataKey="date"
              tick={{ fill: "var(--glass-text-dim)", fontSize: 11 }}
              tickFormatter={(v: string) => v.slice(5)}
            />
            <YAxis
              tick={{ fill: "var(--glass-text-dim)", fontSize: 11 }}
              tickFormatter={(v: number) => formatNumber(v)}
            />
            <Tooltip
              contentStyle={tooltipStyle}
              formatter={(value) => [formatNumber(Number(value ?? 0)), "Views"]}
            />
            <Area
              type="monotone"
              dataKey="views"
              stroke="#3b82f6"
              fill="url(#creatorViewsGradient)"
              strokeWidth={2}
            />
          </AreaChart>
        </ResponsiveContainer>
      </GlassCard>

      {/* Chart 2: Views Per Platform */}
      <GlassCard>
        <SectionHeader
          icon={Share2}
          title="Views Per Platform"
          iconColor="text-pink-500 dark:text-pink-400"
        />
        <ResponsiveContainer width="100%" height={240}>
          <BarChart data={platformData}>
            <CartesianGrid strokeDasharray="3 3" stroke="var(--glass-border)" />
            <XAxis
              dataKey="name"
              tick={{ fill: "var(--glass-text-dim)", fontSize: 12 }}
            />
            <YAxis
              tick={{ fill: "var(--glass-text-dim)", fontSize: 11 }}
              tickFormatter={(v: number) => formatNumber(v)}
            />
            <Tooltip
              contentStyle={tooltipStyle}
              formatter={(value) => [formatNumber(Number(value ?? 0)), "Views"]}
            />
            <Bar dataKey="views" radius={[8, 8, 0, 0]} />
          </BarChart>
        </ResponsiveContainer>
      </GlassCard>

      {/* Chart 3: Earnings per month */}
      <GlassCard>
        <SectionHeader
          icon={TrendingUp}
          title="Earnings Per Month (last 12 months)"
          iconColor="text-amber-500 dark:text-amber-400"
        />
        <ResponsiveContainer width="100%" height={280}>
          <BarChart data={data.earningsPerMonth}>
            <CartesianGrid strokeDasharray="3 3" stroke="var(--glass-border)" />
            <XAxis
              dataKey="month"
              tick={{ fill: "var(--glass-text-dim)", fontSize: 11 }}
            />
            <YAxis
              tick={{ fill: "var(--glass-text-dim)", fontSize: 11 }}
              tickFormatter={(v: number) => `$${formatNumber(v)}`}
            />
            <Tooltip
              contentStyle={tooltipStyle}
              formatter={(value) => [
                formatMoney(Number(value ?? 0)),
                "Earnings",
              ]}
            />
            <Bar dataKey="earnings" fill="#f59e0b" radius={[8, 8, 0, 0]} />
          </BarChart>
        </ResponsiveContainer>
      </GlassCard>

      {/* Top Videos + Latest Posts — side by side >=lg (owner 2026-07-28:
          same SHARED BrandTopVideos + LatestPostsSection the creator /
          community dashboards use, with campaign filter). */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <BrandTopVideos
          key={`tv-${creatorId}-${matchVersion}`}
          initialVideos={[]}
          fetchTopVideos={fetchTopVideos}
          scopeLabel={`from ${creator.name ?? "this creator"}`}
          thumbnailHealUrl={thumbnailHealUrl}
          campaignOptions={data.campaignOptions ?? []}
        />
        <LatestPostsSection
          key={`lp-${creatorId}-${matchVersion}`}
          fetchLatestPosts={fetchLatestPosts}
          subtitle={`Newest posts from ${creator.name ?? "this creator"} · cross-platform copies listed separately`}
          thumbnailHealUrl={thumbnailHealUrl}
          campaignOptions={data.campaignOptions ?? []}
        />
      </div>

      {/* Posting cadence — calendar heatmap ↔ bars toggle, week/month rollups,
          and a date-filtered video list. Self-contained (fetches its own
          per-creator cadence data, scoped to this brand). Supersedes the old
          standalone Post-Frequency bar card; the bars live behind the toggle.
          Keyed on matchVersion — the video list dedups by UnifiedVideo group. */}
      <CreatorCadenceSection key={`cadence-${matchVersion}`} creatorId={creatorId} />

    </div>
  );
}

// CreatorPayoutInfoBrandView moved to components/brand/CreatorPayoutInfoCard
// (file-size cap) — same redacted brand-side payout view.
