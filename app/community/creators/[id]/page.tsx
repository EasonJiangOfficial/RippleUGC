"use client";

/**
 * Community LEADER creator-detail page — money-free per-member analytics.
 *
 * Mirrors the BRAND creator-detail page (`app/brand/creators/[id]/page.tsx`)
 * layout (back button → header card → compact stat strip → charts) but for the
 * COMMUNITY lens:
 *  - MONEY-FREE: no earnings/pay chart, no payout cards. Metrics only.
 *  - COMMUNITY-SCOPED: stats aggregate the member's activity across ALL their
 *    brands/campaigns (the `/api/community/creators/[id]` route is keyed on
 *    their userId), not pinned to one brand.
 *
 * Renders inside the authed community dashboard shell (`app/community/layout`),
 * using the same themed/GlassCard styling as the brand page — NOT the public
 * dark marketplace theme. See docs/plans/community-feature.md.
 */
import { use, useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { motion } from "framer-motion";
import {
  ArrowLeft,
  Eye,
  Video,
  Share2,
  Building2,
  BarChart3,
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
import { BrandTopVideos } from "@/app/brand/dashboard/BrandTopVideosSection";
import type { FetchTopVideos } from "@/app/brand/dashboard/BrandTopVideosSection";
import { LatestPostsSection } from "@/app/brand/dashboard/LatestPostsSection";
import type { FetchLatestPosts } from "@/app/brand/dashboard/LatestPostsSection";
import type {
  DashboardCampaignOption,
  LatestPostsPage,
  TopVideosPage,
} from "@/lib/community/dashboard-types";
import { MemberRoadmapProgressCard } from "@/components/community/MemberRoadmapProgressCard";
import { CreatorTodoEditor } from "@/components/community/CreatorTodoEditor";
import { CreatorWeeklyGoalEditor } from "@/components/community/CreatorWeeklyGoalEditor";
import { CreatorInfoCard } from "@/components/community/CreatorInfoCard";
import { ViewProfileButton } from "@/components/marketplace/ViewProfileButton";
import { getPlatformProfileUrl } from "@/lib/platform-display";
import { useToast } from "@/lib/toast-context";
import { useImpersonation } from "@/components/ImpersonationBanner";
import { ProgressLogTimeline } from "@/components/org/ProgressLogTimeline";

interface CreatorDetail {
  id: string;
  name: string | null;
  image: string | null;
  username: string | null;
  joinedAt: string;
  totalViews: number;
  videoCount: number;
  platforms: string[];
  connectedAccountCount: number;
  brands: string[];
  brandCount: number;
  campaigns: string[];
  campaignCount: number;
  publicProfileUrl: string | null;
  /** Connected social accounts (platform + handle) for clickable profile links.
   *  `profileUrl` is server-resolved (YouTube channel id / TikTok permalink
   *  handle) since the bare username 404s for YT/TikTok. */
  accounts?: { platform: string; username: string; profileUrl?: string | null }[];
}

interface ViewsOverTimeEntry {
  date: string;
  views: number;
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

function formatDate(iso: string): string {
  return new Date(iso).toLocaleDateString();
}

function initials(name: string | null, username: string | null): string {
  const src = name?.trim() ? name : username?.trim() ? username : "?";
  return src
    .split(/[\s@._]+/)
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
 * Exhaustive platform glyph — every Platform enum value renders its brand icon,
 * each with an aria-label so screen readers (and tests) can see which accounts
 * are connected. Mirrors the brand page.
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

export default function CommunityCreatorDetailPage({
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

  const loadDetail = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch(`/api/community/creators/${creatorId}`);
      if (!res.ok) throw new Error("load-failed");
      const body: CreatorResponse = await res.json();
      setData(body);
    } catch {
      toast.error("Failed to load creator");
    } finally {
      setLoading(false);
    }
  }, [creatorId, toast]);

  // Top Videos + Latest Posts fetchers — SHARED BrandTopVideos /
  // LatestPostsSection pointed at this ONE member.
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
      `/api/community/creators/${creatorId}/top-videos?${searchParams.toString()}`,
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
        `/api/community/creators/${creatorId}/latest-posts?${searchParams.toString()}`,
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

  // Thumbnail self-heal (B4) — the SAME rung the community dashboard's Top
  // Videos / Latest Posts rows already use: `/api/thumbnail`'s org-scope
  // guard admits a community leader for any of their members' posts, so no
  // dedicated lens route is needed here (mirrors the community dashboard's
  // established pattern, not the brand-only dedicated route).
  const thumbnailHealUrl = useCallback(
    (postId: string) =>
      `/api/thumbnail?id=${encodeURIComponent(postId)}&type=PLATFORM_POST`,
    [],
  );

  useEffect(() => {
    loadDetail();
  }, [loadDetail]);

  if (loading || !data) {
    return (
      <div className="flex items-center justify-center py-24">
        <Spinner size="lg" />
      </div>
    );
  }

  const { creator } = data;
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

  // Money-free stat strip: views, videos, platforms, brands (NO earnings).
  const stats = [
    { label: "Total Views", value: formatNumber(creator.totalViews), icon: Eye, color: "text-blue-500" },
    { label: "Total Videos", value: formatNumber(creator.videoCount), icon: Video, color: "text-blue-500" },
    { label: "Platforms", value: String(creator.platforms.length), icon: Share2, color: "text-blue-500" },
    { label: "Brands", value: String(creator.brandCount), icon: Building2, color: "text-amber-500" },
  ];

  return (
    <div className="space-y-6">
      {/* Back button */}
      <button
        type="button"
        onClick={() => router.push("/community/creators")}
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
              <div className="flex h-16 w-16 items-center justify-center rounded-full bg-[var(--color-primary)]/15 border border-themed text-lg font-bold text-themed">
                {initials(creator.name, creator.username)}
              </div>
            )}
            <div>
              <h1 className="text-2xl font-bold tracking-tight text-themed">
                {creator.name ?? creator.username ?? "Unknown Member"}
              </h1>
              <p className="mt-1 text-sm text-themed-muted">
                {creator.username ? `@${creator.username}` : "No connected handle"}
                <span className="mx-2 text-themed-dim">•</span>
                Joined {formatDate(creator.joinedAt)}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-3">
            {/* Public marketplace profile link (when listed). */}
            <ViewProfileButton href={creator.publicProfileUrl} />
            {/* One glyph per connected platform (exhaustive). */}
            <div className="flex items-center gap-2">
              {creator.platforms.map((p) => (
                <PlatformGlyph key={p} platform={p} className="h-5 w-5" />
              ))}
            </div>
          </div>
        </div>

        {/* Clickable account handles — open each connected social profile in a
            new tab. */}
        {creator.accounts && creator.accounts.length > 0 && (
          <div className="mt-4 flex flex-wrap items-center gap-2">
            {creator.accounts.map((a) => {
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

      {/* Compact Stat Strip (money-free) */}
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

      {/* Roadmap progress — renders only when this community has a published
          roadmap and this member has steps (the component self-hides otherwise). */}
      <MemberRoadmapProgressCard memberId={creatorId} />

      {/* Personal to-dos the leader assigns to THIS member (always shown). */}
      <CreatorTodoEditor memberId={creatorId} />

      <CreatorWeeklyGoalEditor memberId={creatorId} apiPrefix="/api/community/creators" orgLabel="community" />

      {/* Leader-entered personal info (phone, weekly meeting, portfolio link). */}
      <CreatorInfoCard memberId={creatorId} />

      {/* Daily progress log — the member's own dated check-ins, plus any
          leader notes added alongside them. */}
      <ProgressLogTimeline orgKind="community" creatorId={creatorId} readOnly={readOnly} />

      {/* Brands & campaigns this member is in (cross-brand context). */}
      {(creator.brands.length > 0 || creator.campaigns.length > 0) && (
        <GlassCard>
          <SectionHeader
            icon={Building2}
            title="Brands & Campaigns"
            iconColor="text-amber-500 dark:text-amber-400"
          />
          <div className="space-y-4">
            <div>
              <p className="text-xs text-themed-dim uppercase tracking-wide mb-2">
                Brands ({creator.brands.length})
              </p>
              {creator.brands.length > 0 ? (
                <div className="flex flex-wrap gap-2">
                  {creator.brands.map((b) => (
                    <span
                      key={b}
                      className="inline-flex items-center gap-1.5 rounded-full surface-secondary px-2.5 py-1 text-xs font-medium text-themed"
                    >
                      <Building2 className="h-3.5 w-3.5 text-themed-dim" />
                      {b}
                    </span>
                  ))}
                </div>
              ) : (
                <p className="text-sm text-themed-dim">No external brands yet.</p>
              )}
            </div>
            <div>
              <p className="text-xs text-themed-dim uppercase tracking-wide mb-2">
                Campaigns ({creator.campaigns.length})
              </p>
              {creator.campaigns.length > 0 ? (
                <div className="flex flex-wrap gap-2">
                  {creator.campaigns.map((c) => (
                    <span
                      key={c}
                      className="rounded-full surface-secondary px-2.5 py-1 text-xs font-medium text-themed"
                    >
                      {c}
                    </span>
                  ))}
                </div>
              ) : (
                <p className="text-sm text-themed-dim">No campaigns yet.</p>
              )}
            </div>
          </div>
        </GlassCard>
      )}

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
              <linearGradient id="communityCreatorViewsGradient" x1="0" y1="0" x2="0" y2="1">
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
              fill="url(#communityCreatorViewsGradient)"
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
          iconColor="text-blue-500 dark:text-blue-400"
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

      {/* Chart 3: Post Frequency (last 90 days) — money-free replacement for the
          brand page's Earnings chart. One count per de-duped video by post date. */}
      <GlassCard>
        <SectionHeader
          icon={BarChart3}
          title="Posting Cadence (last 90 days)"
          iconColor="text-emerald-500 dark:text-emerald-400"
        />
        <ResponsiveContainer width="100%" height={240}>
          <BarChart data={data.postFrequency}>
            <CartesianGrid strokeDasharray="3 3" stroke="var(--glass-border)" />
            <XAxis
              dataKey="date"
              tick={{ fill: "var(--glass-text-dim)", fontSize: 11 }}
              tickFormatter={(v: string) => v.slice(5)}
            />
            <YAxis
              allowDecimals={false}
              tick={{ fill: "var(--glass-text-dim)", fontSize: 11 }}
            />
            <Tooltip
              contentStyle={tooltipStyle}
              formatter={(value) => [String(value ?? 0), "Videos"]}
            />
            <Bar dataKey="posts" fill="#10b981" radius={[8, 8, 0, 0]} />
          </BarChart>
        </ResponsiveContainer>
      </GlassCard>

      {/* Top Videos + Latest Posts — side by side >=lg (owner 2026-07-28:
          same SHARED BrandTopVideos + LatestPostsSection the dashboards use,
          with campaign filter). */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <BrandTopVideos
          key={`tv-${creatorId}`}
          initialVideos={[]}
          fetchTopVideos={fetchTopVideos}
          scopeLabel={`from ${creator.name ?? creator.username ?? "this member"}`}
          thumbnailHealUrl={thumbnailHealUrl}
          campaignOptions={data.campaignOptions ?? []}
        />
        <LatestPostsSection
          key={`lp-${creatorId}`}
          fetchLatestPosts={fetchLatestPosts}
          subtitle={`Newest posts from ${creator.name ?? creator.username ?? "this member"} · cross-platform copies listed separately`}
          thumbnailHealUrl={thumbnailHealUrl}
          campaignOptions={data.campaignOptions ?? []}
        />
      </div>
    </div>
  );
}
