"use client";

import { use, useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { motion } from "framer-motion";
import {
  ArrowLeft,
  Eye,
  EyeOff,
  Video,
  DollarSign,
  Share2,
  BarChart3,
  TrendingUp,
  Instagram,
  Layers,
  Unlink,
} from "lucide-react";
import { TikTokIcon } from "@/components/ui/PlatformIcon";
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
import { Button } from "@/components/ui/Button";
import { Spinner } from "@/components/ui/Spinner";
import { CreatorCadenceSection } from "@/components/charts/CreatorCadenceSection";
import { BrandVideoMatchingSection } from "@/components/brand/BrandVideoMatchingSection";
import { useToast } from "@/lib/toast-context";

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
interface TopVideo {
  postId: string;
  thumbnail: string | null;
  views: number;
  platform: string;
  publishedAt: string;
}

interface CreatorResponse {
  creator: CreatorDetail;
  viewsOverTime: ViewsOverTimeEntry[];
  viewsPerPlatform: { instagram: number; tiktok: number };
  earningsPerMonth: EarningsEntry[];
  postFrequency: PostFrequencyEntry[];
  topVideos: TopVideo[];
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
  icon: React.ElementType;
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
  const [data, setData] = useState<CreatorResponse | null>(null);
  const [loading, setLoading] = useState(true);
  // Bumped after every match/unmatch in the Video Matching panel — remounts
  // the grouping-dependent sections (earnings breakdown, cadence dedup) so
  // they refetch against the new UnifiedVideo state.
  const [matchVersion, setMatchVersion] = useState(0);

  const loadDetail = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch(`/api/brand/creators/${creatorId}`);
      if (!res.ok) throw new Error("load-failed");
      const body: CreatorResponse = await res.json();
      setData(body);
    } catch {
      toast.error("Failed to load creator");
    } finally {
      setLoading(false);
    }
  }, [creatorId, toast]);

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
  const platformData = [
    { name: "Instagram", views: data.viewsPerPlatform.instagram, fill: "#E1306C" },
    { name: "TikTok", views: data.viewsPerPlatform.tiktok, fill: "#6366f1" },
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
              <div className="flex h-16 w-16 items-center justify-center rounded-full bg-gradient-to-br from-blue-600/30 to-cyan-500/30 border border-themed text-lg font-bold text-themed">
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

          <div className="flex items-center gap-2">
            {creator.platforms.includes("INSTAGRAM") && (
              <Instagram className="h-5 w-5 text-[var(--color-instagram)]" />
            )}
            {creator.platforms.includes("TIKTOK") && (
              <TikTokIcon className="h-5 w-5 text-themed" />
            )}
          </div>
        </div>
      </GlassCard>

      {/* Payout Info */}
      <CreatorPayoutInfoBrandView creatorId={creatorId} />

      {/* Earnings by Video — breakdown + match/unmatch controls. Keyed on
          matchVersion so a grouping change in the Video Matching panel below
          refetches the breakdown (group membership drives best-platform pay). */}
      <CreatorVideoBreakdown key={`breakdown-${matchVersion}`} creatorId={creatorId} />

      {/* Video Matching — the creator-grade cross-platform match panel,
          scoped to this brand's campaign + this creator. Orthogonal to the
          payout Match/Unmatch toggle above (excludeFromEarnings). */}
      <BrandVideoMatchingSection
        creatorId={creatorId}
        onChanged={() => setMatchVersion((v) => v + 1)}
      />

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
          title="Views Over Time — this creator (last 90 days)"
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

      {/* Posting cadence — calendar heatmap ↔ bars toggle, week/month rollups,
          and a date-filtered video list. Self-contained (fetches its own
          per-creator cadence data, scoped to this brand). Supersedes the old
          standalone Post-Frequency bar card; the bars live behind the toggle.
          Keyed on matchVersion — the video list dedups by UnifiedVideo group. */}
      <CreatorCadenceSection key={`cadence-${matchVersion}`} creatorId={creatorId} />

      {/* Top Videos */}
      <GlassCard>
        <SectionHeader
          icon={Video}
          title="Top Videos"
          iconColor="text-emerald-500 dark:text-emerald-400"
        />
        {data.topVideos.length === 0 ? (
          <div className="flex flex-col items-center justify-center py-10 text-center">
            <Video className="h-10 w-10 text-themed-dim mb-3" />
            <p className="text-sm text-themed-muted">No published videos yet.</p>
          </div>
        ) : (
          <div className="overflow-x-auto -mx-6">
            <table className="w-full">
              <thead>
                <tr className="border-b border-themed">
                  <th className="px-4 py-3 text-left text-xs font-medium text-themed-dim uppercase tracking-wide">
                    Video
                  </th>
                  <th className="px-4 py-3 text-left text-xs font-medium text-themed-dim uppercase tracking-wide">
                    Platform
                  </th>
                  <th className="px-4 py-3 text-right text-xs font-medium text-themed-dim uppercase tracking-wide">
                    Views
                  </th>
                  <th className="px-4 py-3 text-right text-xs font-medium text-themed-dim uppercase tracking-wide">
                    Published
                  </th>
                </tr>
              </thead>
              <tbody>
                {data.topVideos.map((video, i) => (
                  <tr
                    key={video.postId}
                    className="border-b border-themed last:border-b-0 hover:bg-[var(--surface-hover)] transition-colors"
                  >
                    <td className="px-4 py-3">
                      <div className="flex items-center gap-3">
                        <span className="text-xs text-themed-dim w-6 text-right font-mono">
                          #{i + 1}
                        </span>
                        <div className="w-10 h-10 rounded-lg surface-secondary flex items-center justify-center overflow-hidden shrink-0">
                          {video.thumbnail ? (
                            // eslint-disable-next-line @next/next/no-img-element
                            <img
                              src={video.thumbnail}
                              alt=""
                              className="w-full h-full object-cover"
                            />
                          ) : (
                            <Video className="w-4 h-4 text-themed-dim" />
                          )}
                        </div>
                      </div>
                    </td>
                    <td className="px-4 py-3">
                      {video.platform === "INSTAGRAM" ? (
                        <Instagram className="h-4 w-4 text-[var(--color-instagram)]" />
                      ) : (
                        <TikTokIcon className="h-4 w-4 text-themed" />
                      )}
                    </td>
                    <td className="px-4 py-3 text-right text-sm text-themed tabular-nums">
                      {formatNumber(video.views)}
                    </td>
                    <td className="px-4 py-3 text-right text-xs text-themed-dim tabular-nums">
                      {formatDate(video.publishedAt)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </GlassCard>
    </div>
  );
}

// ─── Brand-side view of creator's payout info (redacted) ────────────────────

function CreatorPayoutInfoBrandView({ creatorId }: { creatorId: string }) {
  const [info, setInfo] = useState<{
    method: string | null;
    paypalEmailMasked?: string;
    wiseEmailMasked?: string;
    hasPaymentLink?: boolean;
  } | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    fetch(`/api/brand/creators/${creatorId}/payout-info`)
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => setInfo(data))
      .catch(() => setInfo(null))
      .finally(() => setLoading(false));
  }, [creatorId]);

  if (loading) return null;

  return (
    <GlassCard>
      <div className="flex items-center gap-3 mb-6 pb-4 border-b border-themed">
        <DollarSign className="h-5 w-5 text-emerald-500 dark:text-emerald-400" />
        <h2 className="text-base font-semibold text-themed">Payout Info</h2>
      </div>
      {info?.method ? (
        <div className="space-y-2">
          <div className="flex items-center gap-2">
            <span className="inline-flex items-center rounded-full bg-[var(--surface-secondary)] px-2.5 py-0.5 text-xs font-medium text-themed">
              {info.method === "PAYPAL" ? "PayPal" : "Wise"}
            </span>
          </div>
          <p className="text-sm text-themed-muted">
            {info.method === "PAYPAL"
              ? info.paypalEmailMasked
              : info.wiseEmailMasked}
          </p>
          {info.method === "WISE" && info.hasPaymentLink && (
            <p className="text-xs text-themed-dim">Wise payment link on file</p>
          )}
        </div>
      ) : (
        <p className="text-sm text-themed-dim">
          Creator hasn&apos;t set up payout info yet.
        </p>
      )}
    </GlassCard>
  );
}

// ─── Earnings-by-video breakdown + match/unmatch controls ───────────────────

interface BreakdownPlatform {
  postId: string;
  platform: string;
  views: number;
  postedAt: string;
  thumbnail: string | null;
}
interface BreakdownVideo {
  earningId: string;
  unifiedVideoId: string | null;
  platforms: BreakdownPlatform[];
  bestPlatform: string;
  views: number;
  postedAt: string;
  excluded: boolean;
  hasOverride: boolean;
  basePay: number;
  bonusPay: number;
  totalPay: number;
}
interface BreakdownResponse {
  videos: BreakdownVideo[];
  totalEarnings: number;
  // The view bonus is ONE aggregate line (matched on the creator's summed
  // non-excluded views), not a per-video amount — so the per-video `totalPay`
  // column plus this bonus reconciles to `totalEarnings`.
  bonus: {
    amount: number;
    mode: string;
    basePay: number;
    totalViews: number;
  };
  rate: {
    paymentPerVideo: number;
    basePayMinViews: number;
    viewBonusMode: string;
    currency: string;
  };
}

function PlatformGlyph({ platform }: { platform: string }) {
  if (platform === "INSTAGRAM")
    return <Instagram className="h-4 w-4 text-[var(--color-instagram)]" />;
  if (platform === "TIKTOK") return <TikTokIcon className="h-4 w-4 text-themed" />;
  return <Video className="h-4 w-4 text-themed-dim" />;
}

function CreatorVideoBreakdown({ creatorId }: { creatorId: string }) {
  const toast = useToast();
  const [data, setData] = useState<BreakdownResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch(`/api/brand/creators/${creatorId}/videos`);
      if (!res.ok) throw new Error("load-failed");
      setData(await res.json());
    } catch {
      setData(null);
    } finally {
      setLoading(false);
    }
  }, [creatorId]);

  useEffect(() => {
    load();
  }, [load]);

  // Match / unmatch this video TO the brand's campaign for payout. A matched
  // video counts toward the creator's payout; an unmatched one pays $0 and drops
  // out of the bonus-view aggregate. Drives PlatformPost.excludeFromEarnings via
  // /api/brand/posts/[id]/match (matched === !excluded).
  const toggleMatch = useCallback(
    async (video: BreakdownVideo) => {
      // Use the best platform's PlatformPost id — the endpoint propagates to
      // the whole cross-platform group.
      const postId = video.platforms[0]?.postId;
      if (!postId) return;
      // Currently matched when NOT excluded; the toggle flips that.
      const nextMatched = video.excluded;
      setBusyId(video.earningId);
      try {
        const res = await fetch(`/api/brand/posts/${postId}/match`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ matched: nextMatched }),
        });
        if (!res.ok) throw new Error("failed");
        toast.success(
          nextMatched
            ? "Video matched — it now counts toward this campaign"
            : "Video unmatched — it no longer counts toward this campaign",
        );
        await load();
      } catch {
        toast.error("Couldn't update video");
      } finally {
        setBusyId(null);
      }
    },
    [load, toast],
  );

  const unmatch = useCallback(
    async (video: BreakdownVideo, postId: string) => {
      setBusyId(video.earningId);
      try {
        const res = await fetch(`/api/brand/posts/${postId}/unmatch`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action: "unmatch" }),
        });
        if (!res.ok) throw new Error("failed");
        toast.success("Split from group — this platform now pays on its own");
        await load();
      } catch {
        toast.error("Couldn't split video");
      } finally {
        setBusyId(null);
      }
    },
    [load, toast],
  );

  if (loading) {
    return (
      <GlassCard>
        <SectionHeader icon={DollarSign} title="Earnings by Video" iconColor="text-emerald-500 dark:text-emerald-400" />
        <div className="flex items-center justify-center py-8">
          <Spinner size="md" />
        </div>
      </GlassCard>
    );
  }

  if (!data || data.videos.length === 0) {
    return (
      <GlassCard>
        <SectionHeader icon={DollarSign} title="Earnings by Video" iconColor="text-emerald-500 dark:text-emerald-400" />
        <div className="flex flex-col items-center justify-center py-10 text-center">
          <Video className="h-10 w-10 text-themed-dim mb-3" />
          <p className="text-sm text-themed-muted">No videos in your program yet.</p>
        </div>
      </GlassCard>
    );
  }

  return (
    <GlassCard>
      <SectionHeader icon={DollarSign} title="Earnings by Video" iconColor="text-emerald-500 dark:text-emerald-400" />
      <p className="-mt-3 mb-4 text-xs text-themed-dim">
        Match or unmatch each video to this campaign — only matched videos count
        toward the creator&apos;s payout. Pay computed at the campaign&apos;s
        current rate
        {data.rate.paymentPerVideo > 0
          ? ` (${formatMoney(data.rate.paymentPerVideo)}/video over ${formatNumber(
              data.rate.basePayMinViews,
            )} views)`
          : ""}
        . Manual overrides are respected. Total:{" "}
        <span className="font-semibold text-themed">{formatMoney(data.totalEarnings)}</span>
      </p>
      <div className="overflow-x-auto -mx-6">
        <table className="w-full">
          <thead>
            <tr className="border-b border-themed">
              <th className="px-4 py-3 text-left text-xs font-medium text-themed-dim uppercase tracking-wide">Video</th>
              <th className="px-4 py-3 text-left text-xs font-medium text-themed-dim uppercase tracking-wide">Posted</th>
              <th className="px-4 py-3 text-right text-xs font-medium text-themed-dim uppercase tracking-wide">Views</th>
              <th className="px-4 py-3 text-right text-xs font-medium text-themed-dim uppercase tracking-wide">Pay</th>
              <th className="px-4 py-3 text-right text-xs font-medium text-themed-dim uppercase tracking-wide">Actions</th>
            </tr>
          </thead>
          <tbody>
            {data.videos.map((video) => {
              const busy = busyId === video.earningId;
              const isGroup = video.platforms.length > 1;
              return (
                <tr
                  key={video.earningId}
                  className={`border-b border-themed last:border-b-0 hover:bg-[var(--surface-hover)] transition-colors ${
                    video.excluded ? "opacity-60" : ""
                  }`}
                >
                  <td className="px-4 py-3">
                    <div className="flex items-center gap-2">
                      {video.platforms.map((p) => (
                        <span key={p.postId} title={p.platform}>
                          <PlatformGlyph platform={p.platform} />
                        </span>
                      ))}
                      {isGroup && (
                        <span className="inline-flex items-center gap-1 rounded-full bg-[var(--surface-secondary)] px-2 py-0.5 text-[10px] font-medium text-themed-muted">
                          <Layers className="h-3 w-3" /> Matched
                        </span>
                      )}
                      {video.excluded ? (
                        <span className="inline-flex items-center gap-1 rounded-full bg-rose-500/15 px-2 py-0.5 text-[10px] font-medium text-rose-500">
                          <EyeOff className="h-3 w-3" /> Unmatched
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/15 px-2 py-0.5 text-[10px] font-medium text-emerald-500">
                          <Eye className="h-3 w-3" /> Matched
                        </span>
                      )}
                      {video.hasOverride && (
                        <span className="inline-flex items-center rounded-full bg-amber-500/15 px-2 py-0.5 text-[10px] font-medium text-amber-500">
                          Override
                        </span>
                      )}
                    </div>
                  </td>
                  <td className="px-4 py-3 text-left text-xs text-themed-dim tabular-nums">
                    {formatDate(video.postedAt)}
                  </td>
                  <td className="px-4 py-3 text-right text-sm text-themed tabular-nums">
                    {formatNumber(video.views)}
                  </td>
                  <td className="px-4 py-3 text-right text-sm tabular-nums">
                    {video.excluded ? (
                      <span className="text-themed-dim">{formatMoney(0)}</span>
                    ) : (
                      <span className="font-medium text-themed">
                        {formatMoney(video.totalPay)}
                      </span>
                    )}
                  </td>
                  <td className="px-4 py-3">
                    <div className="flex items-center justify-end gap-2">
                      <Button
                        size="sm"
                        variant="ghost"
                        disabled={busy}
                        title={
                          video.excluded
                            ? "Match this video so it counts toward this campaign's payout"
                            : "Unmatch this video so it no longer counts toward this campaign's payout"
                        }
                        onClick={() => toggleMatch(video)}
                      >
                        {video.excluded ? (
                          <>
                            <Eye className="h-3.5 w-3.5" /> Match
                          </>
                        ) : (
                          <>
                            <EyeOff className="h-3.5 w-3.5" /> Unmatch
                          </>
                        )}
                      </Button>
                      {isGroup &&
                        video.platforms.map((p) => (
                          <Button
                            key={p.postId}
                            size="sm"
                            variant="ghost"
                            disabled={busy}
                            title={`Split ${p.platform} out of this cross-platform group so it pays on its own`}
                            onClick={() => unmatch(video, p.postId)}
                          >
                            <Unlink className="h-3.5 w-3.5" /> {p.platform.slice(0, 2)}
                          </Button>
                        ))}
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
          {data.bonus.amount > 0 && (
            <tfoot>
              <tr className="border-t border-themed">
                <td
                  colSpan={3}
                  className="px-4 py-3 text-left text-sm text-themed"
                >
                  <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/15 px-2 py-0.5 text-[10px] font-medium text-emerald-500">
                    Bonus
                  </span>{" "}
                  <span className="text-themed-dim">
                    {data.bonus.mode === "REPLACE" ? "replaces base if higher" : "added on top"}{" "}
                    · {formatNumber(data.bonus.totalViews)} total views
                  </span>
                </td>
                <td className="px-4 py-3 text-right text-sm font-medium text-emerald-500 tabular-nums">
                  {data.bonus.mode === "REPLACE" ? "" : "+"}
                  {formatMoney(data.bonus.amount)}
                </td>
                <td />
              </tr>
            </tfoot>
          )}
        </table>
      </div>
    </GlassCard>
  );
}
