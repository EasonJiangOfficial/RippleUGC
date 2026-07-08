"use client";

import { useEffect, useState, useMemo } from "react";
import { useRouter } from "next/navigation";
import { GlassCard } from "@/components/ui/GlassCard";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { Spinner } from "@/components/ui/Spinner";
import { motion, AnimatePresence } from "framer-motion";
import {
  Folders,
  Plus,
  Instagram,
  CalendarClock,
  X,
  AlertCircle,
  CheckCircle2,
  Video as VideoIcon,
  TriangleAlert,
  Link2,
} from "lucide-react";
import {
  FacebookIcon,
  TikTokIcon,
  YouTubeIcon,
} from "@/components/ui/PlatformIcon";
import {
  AreaChart,
  Area,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ResponsiveContainer,
  Legend,
} from "recharts";
import { format, isSameDay, subDays } from "date-fns";
import { useToast } from "@/lib/toast-context";
import { categorizeCampaigns } from "@/lib/campaign-categories";

const CAMPAIGN_COLORS = [
  "#2563eb", "#3b82f6", "#8b5cf6", "#10b981",
  "#f59e0b", "#ef4444", "#06b6d4", "#84cc16",
];

const COLOR_NAMES: Record<string, string> = {
  "#2563eb": "Blue",
  "#3b82f6": "Light blue",
  "#8b5cf6": "Purple",
  "#10b981": "Green",
  "#f59e0b": "Amber",
  "#ef4444": "Red",
  "#06b6d4": "Cyan",
  "#84cc16": "Lime",
};

type TimeRange = "7d" | "30d" | "90d";
type ChartPlatform = "ALL" | "instagram" | "tiktok";

interface ConnectedAccount {
  id: string;
  platform: string;
  username: string;
}

interface Campaign {
  id: string;
  name: string;
  color: string | null;
  /**
   * The campaign's OWN logo (Campaign.logo, set in the admin editor), resolved
   * server-side by GET /api/campaigns to a renderable URL. Shown as a
   * rounded-square brand mark on the card in place of the color dot. Null /
   * undefined → the card falls back to the color dot.
   */
  logoUrl?: string | null;
  description: string | null;
  createdAt: string;
  brandId: string | null;
  brand: {
    id: string;
    brandName: string | null;
    brandLogo: string | null;
    brandColors: { primary?: string; secondary?: string } | null;
    // Org sub-type. When "COMMUNITY", clicking the card opens the member-facing
    // community view instead of the campaign detail. Optional because the
    // /api/campaigns payload only carries it once that route includes it; until
    // then the field is undefined and click-through behaves normally.
    orgType?: "BRAND" | "COMMUNITY" | null;
  } | null;
  isSponsored?: boolean;
  connectedAccounts: ConnectedAccount[];
  _count: {
    scheduledPosts: number;
  };
}

interface Post {
  id: string;
  status: string;
  scheduledAt: string;
  targets: { connectedAccount: { platform: string } }[];
}

interface GraphEntry {
  date: string;
  status: string;
  views: number;
  source: "scheduled" | "synced";
  platforms?: string[];
}

// Build chart data from posts
function buildChartData(entries: GraphEntry[], range: TimeRange, platform: ChartPlatform) {
  const days = range === "7d" ? 7 : range === "30d" ? 30 : 90;
  const now = new Date();

  const data: { date: string; instagram: number; tiktok: number }[] = [];

  for (let i = days - 1; i >= 0; i--) {
    const day = subDays(now, i);
    const label = format(day, "MMM d");

    let instagram = 0;
    let tiktok = 0;

    for (const entry of entries) {
      if (!isSameDay(new Date(entry.date), day)) continue;

      const platforms = entry.platforms ?? [];
      if (platforms.includes("instagram")) instagram++;
      if (platforms.includes("tiktok")) tiktok++;
      // If no platform info (old scheduled posts), count as 1
      if (platforms.length === 0) instagram++;
    }

    if (platform === "instagram") tiktok = 0;
    if (platform === "tiktok") instagram = 0;

    data.push({ date: label, instagram, tiktok });
  }

  return data;
}

const CustomTooltip = ({ active, payload, label }: any) => {
  if (!active || !payload?.length) return null;
  return (
    <div className="bg-[var(--surface)] border border-themed rounded-lg p-3 text-sm shadow-lg">
      <p className="text-themed-muted mb-2 text-xs">{label}</p>
      {payload.map((entry: any) => (
        <div key={entry.name} className="flex items-center gap-2">
          <div className="w-2 h-2 rounded-full" style={{ backgroundColor: entry.color }} />
          <span className="text-themed capitalize">{entry.name}</span>
          <span className="text-themed font-semibold ml-1">{entry.value}</span>
        </div>
      ))}
    </div>
  );
};

function CampaignCard({
  campaign,
  onDeleteRequest,
}: {
  campaign: Campaign;
  onDeleteRequest: (campaign: Campaign) => void;
}) {
  const router = useRouter();
  const [hovered, setHovered] = useState(false);

  // Community campaigns (brand org is COMMUNITY) open the member-facing
  // community view; everything else opens the normal campaign detail.
  const isCommunity = campaign.brand?.orgType === "COMMUNITY";
  // The member-facing community view is keyed on the community ORG id (the
  // owning brand's id), not the campaign id.
  const destination = isCommunity
    ? `/community-view/${campaign.brandId ?? campaign.brand?.id ?? ""}`
    : `/campaigns/${campaign.id}`;
  const openCampaign = () => {
    if (campaign.isSponsored) {
      void fetch(`/api/campaigns/${campaign.id}/click`, { method: "POST" }).catch(() => {});
    }
    router.push(destination);
  };

  return (
    <div
      className="relative z-0 h-full"
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
    >
      <AnimatePresence>
        {hovered && !campaign.brandId && (
          <motion.button
            initial={{ opacity: 0, scale: 0.7 }}
            animate={{ opacity: 1, scale: 1 }}
            exit={{ opacity: 0, scale: 0.7 }}
            transition={{ duration: 0.15 }}
            onClick={(e) => { e.stopPropagation(); onDeleteRequest(campaign); }}
            aria-label="Delete campaign"
            className="absolute -top-2 -right-2 z-50 w-7 h-7 rounded-full bg-red-500 hover:bg-red-400 border-2 border-white dark:border-[var(--background)] flex items-center justify-center shadow-lg transition-colors"
          >
            <X className="w-3.5 h-3.5 text-white" />
          </motion.button>
        )}
      </AnimatePresence>

      <GlassCard
        className="h-full min-h-[220px] flex flex-col p-6 transition-colors cursor-pointer"
        style={
          campaign.brand?.brandColors?.primary
            ? {
                borderColor: campaign.brand.brandColors.primary,
                borderWidth: 2,
              }
            : undefined
        }
        tabIndex={0}
        role="button"
        onKeyDown={(e: React.KeyboardEvent) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            openCampaign();
          }
        }}
        onClick={openCampaign}
      >
        <div
          className="w-full h-1 rounded-full mb-5 opacity-80"
          style={{ backgroundColor: campaign.color ?? "#2563eb" }}
        />

        <div className="flex items-start justify-between mb-4">
          <div>
            <div className="flex items-center gap-2 flex-wrap">
              <h3 className="text-lg font-bold text-themed">{campaign.name}</h3>
              {campaign.isSponsored && (
                <span className="shrink-0 px-2 py-0.5 rounded-full text-[10px] font-semibold uppercase tracking-wide bg-indigo-500/15 text-indigo-500 border border-indigo-500/25">
                  Sponsored
                </span>
              )}
            </div>
            {campaign.description && (
              <p className="text-sm text-themed-dim mt-1 line-clamp-2">{campaign.description}</p>
            )}
          </div>
          {/* Logo block (falls back to the color dot). The campaign's own logo
              is the admin-set brand mark; when absent we keep the color dot so
              the card is never mark-less. */}
          {campaign.logoUrl ? (
            <img
              src={campaign.logoUrl}
              alt={`${campaign.name} logo`}
              className="w-10 h-10 rounded-lg shrink-0 object-contain shadow-sm ring-1 ring-black/5 dark:ring-white/10"
              onError={(e) => {
                // Signed URL expired / storage hiccup — hide the broken image
                // gracefully rather than showing a torn-image glyph.
                (e.currentTarget as HTMLImageElement).style.display = "none";
              }}
            />
          ) : (
            <div
              className="w-3 h-3 rounded-full shrink-0 mt-1.5"
              style={{ backgroundColor: campaign.color ?? "#2563eb" }}
            />
          )}
        </div>

        <div className="flex-1 space-y-3">
          <div className="flex items-center gap-2 text-sm text-themed-muted">
            <CalendarClock className="w-4 h-4 text-blue-400" />
            <span>{campaign._count?.scheduledPosts ?? 0} scheduled posts</span>
          </div>

          {(campaign.connectedAccounts?.length ?? 0) > 0 ? (
            <div className="flex flex-wrap gap-2">
              {campaign.connectedAccounts!.map((account) => {
                // Exhaustive per-platform glyphs. The old IG-else-TikTok
                // ternary rendered YouTube/Facebook accounts with a TikTok
                // icon, which read as "connected the wrong platform".
                const platform = account.platform.toUpperCase();
                return (
                  <div
                    key={account.id}
                    className="flex items-center gap-1.5 surface-secondary rounded-full px-2.5 py-1 text-xs text-themed-muted"
                  >
                    {platform === "INSTAGRAM" ? (
                      <Instagram className="w-3 h-3 text-[var(--color-instagram)]" />
                    ) : platform === "YOUTUBE" ? (
                      <YouTubeIcon className="w-3 h-3 text-red-500" />
                    ) : platform === "FACEBOOK" ? (
                      <FacebookIcon className="w-3 h-3 text-blue-500" />
                    ) : (
                      <TikTokIcon className="w-3 h-3 text-themed" />
                    )}
                    @{account.username}
                  </div>
                );
              })}
            </div>
          ) : (
            <p className="text-xs text-themed-dim italic">No accounts linked</p>
          )}
        </div>

      </GlassCard>
    </div>
  );
}

/**
 * One titled section ("Campaigns" / "Communities" / "Partnered Brands") of
 * campaign cards, reusing the shared card design. Rendered only when its bucket
 * is non-empty (caller hides empty sections).
 */
function CampaignSection({
  title,
  campaigns,
  onDeleteRequest,
  gridProps,
}: {
  title: string;
  campaigns: Campaign[];
  onDeleteRequest: (campaign: Campaign) => void;
  gridProps?: React.HTMLAttributes<HTMLDivElement> & Record<`data-${string}`, string>;
}) {
  return (
    <section>
      <h2 className="text-lg font-semibold text-themed-muted mb-4">{title}</h2>
      <div
        className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 items-stretch gap-6"
        {...gridProps}
      >
        {campaigns.map((campaign, i) => (
          <motion.div
            key={campaign.id}
            className="h-full"
            initial={{ opacity: 0, scale: 0.95 }}
            animate={{ opacity: 1, scale: 1 }}
            transition={{ delay: i * 0.05 }}
          >
            <CampaignCard campaign={campaign} onDeleteRequest={onDeleteRequest} />
          </motion.div>
        ))}
      </div>
    </section>
  );
}

interface JoinableCampaign {
  id: string;
  name: string;
  description: string | null;
  color: string;
  logoUrl: string | null;
  brandLabel: string;
  niche: string | null;
  paymentPerVideo: number | null;
  basePayMinViews: number;
  cpmRate: number | null;
  cpmViewUnit: number;
  cpmCapViews: number | null;
  viewBonuses: { views: number; bonus: number }[];
}

/** Compact view count for join-card pay blocks (100000 → 100K). */
function fmtJoinViews(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1).replace(/\.0$/, "")}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1).replace(/\.0$/, "")}K`;
  return String(n);
}

/** One-line payment summary for a joinable campaign's Payment block. */
function joinPaySummary(j: JoinableCampaign): string {
  if (j.cpmRate != null) {
    const cap = j.cpmCapViews ? ` · cap ${fmtJoinViews(j.cpmCapViews)}` : "";
    return `$${j.cpmRate} per ${fmtJoinViews(j.cpmViewUnit)} views${cap}`;
  }
  if (j.paymentPerVideo != null) {
    const min =
      j.basePayMinViews > 0 ? ` · min ${fmtJoinViews(j.basePayMinViews)} views` : "";
    return `$${j.paymentPerVideo}/video${min}`;
  }
  return "No base pay set";
}

export default function CampaignsPage() {
  const router = useRouter();
  const toast = useToast();
  const [campaigns, setCampaigns] = useState<Campaign[]>([]);
  // Deactivated (soft-archived) campaigns — shown read-only in their own section
  // so a creator can still find their past data (and reactivate from the detail).
  const [archivedCampaigns, setArchivedCampaigns] = useState<Campaign[]>([]);
  const [posts, setPosts] = useState<Post[]>([]);
  const [graphEntries, setGraphEntries] = useState<GraphEntry[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [showCreate, setShowCreate] = useState(false);
  const [showJoinBrand, setShowJoinBrand] = useState(false);
  const [inviteCode, setInviteCode] = useState("");
  const [joinLoading, setJoinLoading] = useState(false);
  const [joinMessage, setJoinMessage] = useState("");

  // "New Campaign" modal — Join-vs-Create tabs (campaign overhaul Phase 2).
  const [createTab, setCreateTab] = useState<"join" | "create">("join");
  const [joinable, setJoinable] = useState<JoinableCampaign[]>([]);
  const [joinableLoading, setJoinableLoading] = useState(false);
  const [joinSearch, setJoinSearch] = useState("");
  const [joiningId, setJoiningId] = useState<string | null>(null);

  // Delete confirmation modal
  const [campaignToDelete, setCampaignToDelete] = useState<Campaign | null>(null);
  const [isDeleting, setIsDeleting] = useState(false);

  // Chart controls
  const [timeRange, setTimeRange] = useState<TimeRange>("30d");
  const [chartPlatform, setChartPlatform] = useState<ChartPlatform>("ALL");

  // Create form
  const [name, setName] = useState("");
  const [color, setColor] = useState(CAMPAIGN_COLORS[0]);
  const [isCreating, setIsCreating] = useState(false);
  const [createError, setCreateError] = useState("");

  // Plan campaign cap (null = unlimited). Drives the "{used}/{limit}" label and
  // disables the create button at the limit. Fetched from /api/campaigns/limit
  // so it reflects the user's actual plan (Free 1, Pro 3, Max 10) — never a
  // hardcoded number.
  const [campaignLimit, setCampaignLimit] = useState<number | null>(null);

  // Load the OPEN (admin-flagged joinable) campaigns whenever the New
  // Campaign modal opens; default back to the Join tab each time.
  useEffect(() => {
    if (!showCreate) return;
    setCreateTab("join");
    setJoinableLoading(true);
    fetch("/api/campaigns/joinable")
      .then((r) => (r.ok ? r.json() : { campaigns: [] }))
      .then((d) => setJoinable(Array.isArray(d?.campaigns) ? d.campaigns : []))
      .catch(() => setJoinable([]))
      .finally(() => setJoinableLoading(false));
  }, [showCreate]);

  const handleJoinOpenCampaign = async (target: JoinableCampaign) => {
    if (joiningId) return;
    setJoiningId(target.id);
    try {
      const res = await fetch(`/api/campaigns/joinable/${target.id}/join`, {
        method: "POST",
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast.error(data?.error || "Failed to join campaign");
        return;
      }
      toast.success(data?.message || `Joined "${target.name}"`);
      setShowCreate(false);
      // Refresh the list so the new (or re-linked) campaign appears at once.
      const fresh = await fetch("/api/campaigns")
        .then((r) => r.json())
        .catch(() => null);
      if (Array.isArray(fresh)) setCampaigns(fresh);
    } finally {
      setJoiningId(null);
    }
  };

  useEffect(() => {
    Promise.allSettled([
      fetch("/api/campaigns").then((r) => r.json()),
      fetch("/api/posts").then((r) => r.json()),
      fetch("/api/posts/graph-data").then((r) => r.json()),
      fetch("/api/campaigns/limit").then((r) => r.json()),
      fetch("/api/campaigns?archived=1").then((r) => r.json()),
    ])
      .then(([campaignsResult, postsResult, graphResult, limitResult, archivedResult]) => {
        if (
          archivedResult.status === "fulfilled" &&
          Array.isArray(archivedResult.value)
        ) {
          setArchivedCampaigns(archivedResult.value);
        }
        if (
          limitResult.status === "fulfilled" &&
          limitResult.value &&
          (typeof limitResult.value.limit === "number" ||
            limitResult.value.limit === null)
        ) {
          setCampaignLimit(limitResult.value.limit);
        }
        if (
          campaignsResult.status === "fulfilled" &&
          Array.isArray(campaignsResult.value)
        ) {
          setCampaigns(campaignsResult.value);
        }
        if (
          postsResult.status === "fulfilled" &&
          Array.isArray(postsResult.value)
        ) {
          setPosts(postsResult.value);
        }
        if (
          graphResult.status === "fulfilled" &&
          Array.isArray(graphResult.value)
        ) {
          setGraphEntries(graphResult.value);
        }
        if (
          campaignsResult.status === "rejected" ||
          postsResult.status === "rejected" ||
          graphResult.status === "rejected"
        ) {
          toast.error("Some data failed to load");
        }
      })
      .catch(() => {
        toast.error("Failed to load campaigns");
      })
      .finally(() => setIsLoading(false));
  }, []);

  const chartData = useMemo(
    () => buildChartData(graphEntries, timeRange, chartPlatform),
    [graphEntries, timeRange, chartPlatform]
  );

  // Split the flat list into three sections: own campaigns, community programs,
  // and external partnered brands. Derived (immutable) — never mutates state.
  const { own, communities, partneredBrands } = useMemo(
    () => categorizeCampaigns(campaigns),
    [campaigns]
  );

  // Summary stats from unified graph data
  const totalPublished = graphEntries.filter((e) => e.status === "PUBLISHED").length;
  const totalScheduled = graphEntries.filter((e) => e.status === "SCHEDULED").length;
  const totalVideos = graphEntries.length;
  const igPosts = graphEntries.filter((e) =>
    (e.platforms ?? []).includes("instagram")
  ).length;
  const ttPosts = graphEntries.filter((e) =>
    (e.platforms ?? []).includes("tiktok")
  ).length;

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsCreating(true);
    setCreateError("");
    try {
      const body: Record<string, any> = { name, color };
      const res = await fetch("/api/campaigns", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Failed to create campaign");
      setCampaigns((prev) => [...prev, data]);
      toast.success("Campaign created");
      // reset
      setName(""); setColor(CAMPAIGN_COLORS[0]);
      setShowCreate(false);
    } catch (err: any) {
      setCreateError(err.message);
      toast.error(err.message || "Failed to create campaign");
    } finally {
      setIsCreating(false);
    }
  };

  const handleConfirmDelete = async () => {
    if (!campaignToDelete) return;
    setIsDeleting(true);
    try {
      const res = await fetch(`/api/campaigns/${campaignToDelete.id}`, { method: "DELETE" });
      if (res.ok) {
        setCampaigns((prev) => prev.filter((c) => c.id !== campaignToDelete.id));
        toast.success("Campaign deleted");
      } else {
        const d = await res.json().catch(() => ({}));
        toast.error(d.error || "Failed to delete campaign");
      }
    } catch {
      toast.error("Failed to delete campaign");
    } finally {
      setIsDeleting(false);
      setCampaignToDelete(null);
    }
  };

  if (isLoading) {
    return (
      <div className="flex h-[50vh] items-center justify-center">
        <Spinner size="lg" />
      </div>
    );
  }

  // Plan cap reached? (null limit = unlimited, never at limit.)
  const atCampaignLimit =
    campaignLimit !== null && campaigns.length >= campaignLimit;
  const campaignsRemaining =
    campaignLimit === null ? null : Math.max(0, campaignLimit - campaigns.length);

  return (
    <div className="space-y-8 animate-in fade-in slide-in-from-bottom-4 duration-500">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-themed">
            Campaigns
          </h1>
          <p className="mt-2 text-themed-muted">
            Track your posts and manage your campaigns.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2 sm:justify-end">
          <Button variant="secondary" onClick={() => setShowJoinBrand(true)}>
            <Link2 className="w-4 h-4 mr-2 shrink-0" />
            Join Brand/Community
          </Button>
          <Button
            data-tutorial="new-campaign-btn"
            variant="primary"
            onClick={() => setShowCreate(true)}
            disabled={atCampaignLimit}
            title={
              atCampaignLimit
                ? "Campaign limit reached. Upgrade your plan to add more"
                : undefined
            }
          >
            <Plus className="w-4 h-4 mr-2 shrink-0" />
            New Campaign
          </Button>
        </div>
      </div>

      {/* Campaign count */}
      <div className="flex items-center gap-2 text-xs text-themed-muted">
        <span className={`font-medium ${atCampaignLimit ? "text-red-500" : ""}`}>
          {campaigns.length}/{campaignLimit ?? "∞"} campaigns used
        </span>
        {campaignsRemaining === 1 && (
          <span className="text-amber-500">(1 remaining)</span>
        )}
        {atCampaignLimit && (
          <span className="text-red-500">(limit reached)</span>
        )}
      </div>

      {/* ── Analytics Section ── */}
      <GlassCard className="p-6 space-y-6">
        {/* Stats row */}
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
          {[
            { label: "Total Videos", value: totalVideos, icon: VideoIcon, color: "text-violet-500" },
            { label: "Published", value: totalPublished, icon: CheckCircle2, color: "text-emerald-500" },
            { label: "Instagram", value: igPosts, icon: Instagram, color: "text-[var(--color-instagram)]" },
            {
              label: "TikTok",
              value: ttPosts,
              icon: TikTokIcon,
              color: "text-themed",
            },
          ].map((stat) => {
            const Icon = stat.icon as any;
            return (
              <div key={stat.label} className="surface-secondary rounded-lg p-4 flex items-center gap-3">
                <div className={`shrink-0 ${stat.color}`}>
                  <Icon className="w-4 h-4" />
                </div>
                <div>
                  <p className="text-xs text-themed-dim">{stat.label}</p>
                  <p className="text-xl font-semibold text-themed tabular-nums">{stat.value}</p>
                </div>
              </div>
            );
          })}
        </div>

        {/* Chart controls */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <h2 className="text-sm font-semibold text-themed-muted uppercase tracking-wider">
            Post Activity
          </h2>
          <div className="flex gap-2">
            {/* Platform filter */}
            <div className="flex gap-1 p-1 surface-secondary rounded-lg">
              {(["ALL", "instagram", "tiktok"] as ChartPlatform[]).map((p) => (
                <button
                  key={p}
                  onClick={() => setChartPlatform(p)}
                  className={`px-3 py-2.5 rounded-md text-xs font-medium transition-all min-h-[44px] ${
                    chartPlatform === p
                      ? "bg-[var(--surface)] text-themed shadow-sm"
                      : "text-themed-dim hover:text-themed-muted"
                  }`}
                >
                  {p === "ALL" ? "All" : p.charAt(0).toUpperCase() + p.slice(1)}
                </button>
              ))}
            </div>

            {/* Time range */}
            <div className="flex gap-1 p-1 surface-secondary rounded-lg">
              {(["7d", "30d", "90d"] as TimeRange[]).map((r) => (
                <button
                  key={r}
                  onClick={() => setTimeRange(r)}
                  className={`px-3 py-2.5 rounded-md text-xs font-medium transition-all min-h-[44px] ${
                    timeRange === r
                      ? "bg-[var(--surface)] text-themed shadow-sm"
                      : "text-themed-dim hover:text-themed-muted"
                  }`}
                >
                  {r}
                </button>
              ))}
            </div>
          </div>
        </div>

        {/* Chart */}
        <div className="h-52">
          <ResponsiveContainer width="100%" height="100%">
            <AreaChart data={chartData} margin={{ top: 4, right: 4, left: -20, bottom: 0 }}>
              <defs>
                <linearGradient id="igGrad" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="5%" stopColor="#E1306C" stopOpacity={0.3} />
                  <stop offset="95%" stopColor="#E1306C" stopOpacity={0} />
                </linearGradient>
                <linearGradient id="ttGrad" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="5%" stopColor="#6366f1" stopOpacity={0.3} />
                  <stop offset="95%" stopColor="#6366f1" stopOpacity={0} />
                </linearGradient>
              </defs>
              <CartesianGrid strokeDasharray="3 3" stroke="var(--glass-border)" />
              <XAxis
                dataKey="date"
                tick={{ fill: "var(--glass-text-muted)", fontSize: 11 }}
                axisLine={false}
                tickLine={false}
                interval={timeRange === "7d" ? 0 : timeRange === "30d" ? 4 : 13}
              />
              <YAxis
                allowDecimals={false}
                tick={{ fill: "var(--glass-text-muted)", fontSize: 11 }}
                axisLine={false}
                tickLine={false}
              />
              <Tooltip content={<CustomTooltip />} />
              {(chartPlatform === "ALL" || chartPlatform === "instagram") && (
                <Area
                  type="monotone"
                  dataKey="instagram"
                  stroke="#E1306C"
                  strokeWidth={2}
                  fill="url(#igGrad)"
                  dot={false}
                  activeDot={{ r: 4, fill: "#E1306C" }}
                />
              )}
              {(chartPlatform === "ALL" || chartPlatform === "tiktok") && (
                <Area
                  type="monotone"
                  dataKey="tiktok"
                  stroke="#6366f1"
                  strokeWidth={2}
                  fill="url(#ttGrad)"
                  dot={false}
                  activeDot={{ r: 4, fill: "#6366f1" }}
                />
              )}
              {chartPlatform === "ALL" && (
                <Legend
                  wrapperStyle={{ paddingTop: 12, fontSize: 12, color: "var(--glass-text-muted)" }}
                />
              )}
            </AreaChart>
          </ResponsiveContainer>
        </div>
      </GlassCard>

      {/* ── Campaign sections ── */}
      {campaigns.length === 0 ? (
        <div>
          <h2 className="text-lg font-semibold text-themed-muted mb-4">Your Campaigns</h2>
          <div data-tutorial="campaign-list" className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
            <div className="col-span-full py-16 text-center text-themed-dim border border-dashed border-themed rounded-2xl glass-panel">
              <Folders className="w-12 h-12 mx-auto mb-4 text-themed-dim" />
              <p className="text-lg">No campaigns yet.</p>
              <p className="text-sm mt-1">Create one to organize your posts and accounts.</p>
              <button
                onClick={() => setShowCreate(true)}
                className="inline-block mt-4 text-blue-500 hover:text-blue-400 transition-colors"
              >
                Create your first campaign →
              </button>
            </div>
          </div>
        </div>
      ) : (
        <div data-tutorial="campaign-list" className="space-y-10">
          {/* Campaigns — the creator's own campaigns. The tutorial marker lives
              on this always-rendered container so it survives even when the user
              has no OWN campaigns (only communities / partnered brands). */}
          {own.length > 0 && (
            <CampaignSection
              title="Campaigns"
              campaigns={own}
              onDeleteRequest={setCampaignToDelete}
            />
          )}

          {/* Communities — community programs the creator is a member of. */}
          {communities.length > 0 && (
            <CampaignSection
              title="Communities"
              campaigns={communities}
              onDeleteRequest={setCampaignToDelete}
            />
          )}

          {/* Partnered Brands — campaigns from external partner brands. */}
          {partneredBrands.length > 0 && (
            <CampaignSection
              title="Partnered Brands"
              campaigns={partneredBrands}
              onDeleteRequest={setCampaignToDelete}
            />
          )}

          {/* Archived — deactivated campaigns. No new daily rows accrue and they
              drop out of the active pickers, but their posts + earnings are kept;
              open one to view its data or Reactivate it. */}
          {archivedCampaigns.length > 0 && (
            <div className="opacity-75">
              <CampaignSection
                title="Archived"
                campaigns={archivedCampaigns}
                onDeleteRequest={setCampaignToDelete}
              />
            </div>
          )}
        </div>
      )}

      {/* Delete confirmation modal */}
      <AnimatePresence>
        {campaignToDelete && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/70 backdrop-blur-sm"
            onClick={(e) => e.target === e.currentTarget && setCampaignToDelete(null)}
          >
            <motion.div
              initial={{ opacity: 0, scale: 0.95, y: 10 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.95, y: 10 }}
              transition={{ duration: 0.2 }}
              className="w-full max-w-sm"
            >
              <GlassCard variant="glass" className="p-7">
                <div className="flex flex-col items-center text-center gap-4">
                  <div className="w-12 h-12 rounded-full bg-red-500/10 border border-red-500/20 flex items-center justify-center">
                    <TriangleAlert className="w-6 h-6 text-red-600 dark:text-red-400" />
                  </div>
                  <div>
                    <h2 className="text-lg font-bold text-themed">Delete Campaign?</h2>
                    <p className="text-themed-muted text-sm mt-2">
                      <span className="font-semibold text-themed">&ldquo;{campaignToDelete.name}&rdquo;</span> will be permanently deleted.
                    </p>
                    {campaignToDelete.connectedAccounts.length > 0 && (
                      <div className="mt-3 p-3 bg-amber-500/10 border border-amber-500/30 rounded-xl text-left">
                        <p className="text-xs text-amber-700 dark:text-amber-300 font-medium mb-1">Connected accounts will be unlinked:</p>
                        {campaignToDelete.connectedAccounts.map((a) => (
                          <p key={a.id} className="text-xs text-amber-700/80 dark:text-amber-300/80">• @{a.username} ({a.platform})</p>
                        ))}
                      </div>
                    )}
                    <p className="text-xs text-themed-dim mt-3">This action cannot be undone.</p>
                  </div>
                  <div className="flex gap-3 w-full pt-1">
                    <Button
                      type="button"
                      variant="ghost"
                      className="flex-1"
                      onClick={() => setCampaignToDelete(null)}
                    >
                      Cancel
                    </Button>
                    <Button
                      type="button"
                      variant="danger"
                      className="flex-1"
                      isLoading={isDeleting}
                      onClick={handleConfirmDelete}
                    >
                      Delete
                    </Button>
                  </div>
                </div>
              </GlassCard>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Create campaign modal */}
      <AnimatePresence>
        {showCreate && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-sm"
            onClick={(e) => e.target === e.currentTarget && setShowCreate(false)}
          >
            <motion.div
              initial={{ opacity: 0, scale: 0.95, y: 10 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.95, y: 10 }}
              transition={{ duration: 0.2 }}
              className="w-full max-w-2xl"
            >
              <GlassCard variant="glass" className="p-8 max-h-[90vh] overflow-y-auto">
                <div className="flex items-center justify-between mb-6">
                  <h2 className="text-xl font-bold text-themed">New Campaign</h2>
                  <button
                    onClick={() => setShowCreate(false)}
                    aria-label="Close"
                    className="p-2 text-themed-dim hover:text-themed transition-colors"
                  >
                    <X className="w-5 h-5" />
                  </button>
                </div>

                {/* Join-vs-Create tabs (Phase 2): joining an OPEN campaign
                    needs no invite code — private brand campaigns keep the
                    separate invite-code modal. */}
                <div className="flex gap-1 p-1 rounded-xl bg-black/5 dark:bg-white/5 mb-6">
                  {(
                    [
                      ["join", "Join a campaign"],
                      ["create", "Create your own"],
                    ] as const
                  ).map(([key, label]) => (
                    <button
                      key={key}
                      type="button"
                      onClick={() => setCreateTab(key)}
                      className={`flex-1 px-3 py-1.5 rounded-lg text-sm font-medium transition-colors ${
                        createTab === key
                          ? "bg-[var(--surface)] text-themed shadow-sm"
                          : "text-themed-dim hover:text-themed"
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>

                {createTab === "join" ? (
                  <div className="space-y-3">
                    {!joinableLoading && joinable.length > 0 && (
                      <input
                        type="search"
                        value={joinSearch}
                        onChange={(e) => setJoinSearch(e.target.value)}
                        placeholder="Search by campaign, brand, or niche…"
                        className="w-full rounded-lg border border-themed bg-[var(--surface-secondary)] px-3 py-2 text-sm text-themed placeholder:text-themed-dim focus:outline-none focus:border-blue-500/50"
                      />
                    )}
                    {joinableLoading ? (
                      <p className="text-sm text-themed-dim text-center py-6">
                        Loading open campaigns…
                      </p>
                    ) : joinable.length === 0 ? (
                      <div className="text-center py-6 space-y-2">
                        <p className="text-sm text-themed-muted">
                          No open campaigns right now.
                        </p>
                        <p className="text-xs text-themed-dim">
                          Have an invite code from a brand? Use &ldquo;Join brand
                          campaign&rdquo; instead — or create your own.
                        </p>
                      </div>
                    ) : (() => {
                      const q = joinSearch.trim().toLowerCase();
                      const filtered = q
                        ? joinable.filter(
                            (j) =>
                              j.name.toLowerCase().includes(q) ||
                              j.brandLabel.toLowerCase().includes(q) ||
                              (j.niche?.toLowerCase().includes(q) ?? false),
                          )
                        : joinable;
                      if (filtered.length === 0) {
                        return (
                          <p className="text-sm text-themed-dim text-center py-6">
                            No campaigns match &ldquo;{joinSearch.trim()}&rdquo;.
                          </p>
                        );
                      }
                      return filtered.map((j) => (
                        <div
                          key={j.id}
                          className="p-3 rounded-xl border border-themed hover:border-blue-500/40 transition-colors space-y-2.5"
                        >
                          <div className="flex items-center gap-3">
                            {/* Logo block (falls back to the color dot) */}
                            {j.logoUrl ? (
                              // eslint-disable-next-line @next/next/no-img-element
                              <img
                                src={j.logoUrl}
                                alt=""
                                className="w-9 h-9 rounded-lg object-cover shrink-0 border border-themed"
                              />
                            ) : (
                              <span
                                className="w-9 h-9 rounded-lg shrink-0 flex items-center justify-center text-sm font-semibold text-white"
                                style={{ backgroundColor: j.color }}
                              >
                                {j.name.charAt(0).toUpperCase()}
                              </span>
                            )}
                            <div className="min-w-0 flex-1">
                              <div className="flex items-center gap-2">
                                <p className="text-sm font-medium text-themed truncate">
                                  {j.name}
                                </p>
                                {j.niche && (
                                  <span className="shrink-0 px-1.5 py-0.5 rounded-full text-[10px] font-medium uppercase tracking-wide bg-emerald-500/15 text-emerald-500">
                                    {j.niche}
                                  </span>
                                )}
                              </div>
                              <p className="text-xs text-themed-dim truncate">
                                {j.brandLabel}
                              </p>
                            </div>
                            <Button
                              type="button"
                              variant="primary"
                              size="sm"
                              onClick={() => void handleJoinOpenCampaign(j)}
                              isLoading={joiningId === j.id}
                            >
                              Join
                            </Button>
                          </div>

                          {/* Payment + View-bonus blocks */}
                          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                            <div className="rounded-lg border border-themed px-2.5 py-1.5">
                              <p className="text-[10px] uppercase tracking-wide text-themed-dim">
                                Payment
                              </p>
                              <p className="text-xs text-themed">
                                {joinPaySummary(j)}
                              </p>
                            </div>
                            <div className="rounded-lg border border-themed px-2.5 py-1.5">
                              <p className="text-[10px] uppercase tracking-wide text-themed-dim">
                                View bonuses
                              </p>
                              {j.viewBonuses.length > 0 ? (
                                <p className="text-xs text-themed">
                                  {j.viewBonuses
                                    .map(
                                      (b) =>
                                        `${fmtJoinViews(b.views)} → +$${b.bonus}`,
                                    )
                                    .join(" · ")}
                                </p>
                              ) : (
                                <p className="text-xs text-themed-dim">None</p>
                              )}
                            </div>
                          </div>
                        </div>
                      ));
                    })()}
                  </div>
                ) : (
                <form onSubmit={handleCreate} className="space-y-5">
                  {createError && (
                    <div className="p-3 bg-red-500/10 border border-red-500/30 rounded-xl flex items-center gap-2 text-red-700 dark:text-red-300 text-sm">
                      <AlertCircle size={16} />
                      <p>{createError}</p>
                    </div>
                  )}

                  <Input
                    type="text"
                    placeholder="Campaign name"
                    aria-label="Campaign name"
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    required
                  />

                  <div>
                    <p className="text-xs text-themed-dim mb-2">Pick a color</p>
                    <div className="flex gap-2 flex-wrap">
                      {CAMPAIGN_COLORS.map((c) => (
                        <button
                          key={c}
                          type="button"
                          onClick={() => setColor(c)}
                          aria-label={`Select ${COLOR_NAMES[c] ?? c} color`}
                          className="w-10 h-10 rounded-full transition-all border-2"
                          style={{
                            backgroundColor: c,
                            borderColor: color === c ? "white" : "transparent",
                            transform: color === c ? "scale(1.15)" : "scale(1)",
                          }}
                        />
                      ))}
                    </div>
                  </div>

                  <div className="flex gap-3 pt-2">
                    <Button
                      type="button"
                      variant="ghost"
                      className="flex-1"
                      onClick={() => setShowCreate(false)}
                    >
                      Cancel
                    </Button>
                    <Button
                      type="submit"
                      variant="primary"
                      className="flex-1"
                      isLoading={isCreating}
                    >
                      Create
                    </Button>
                  </div>
                </form>
                )}
              </GlassCard>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Join Brand modal */}
      <AnimatePresence>
        {showJoinBrand && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-sm"
            onClick={(e) => e.target === e.currentTarget && setShowJoinBrand(false)}
          >
            <motion.div
              initial={{ opacity: 0, scale: 0.95, y: 10 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.95, y: 10 }}
              transition={{ duration: 0.2 }}
              className="w-full max-w-md"
            >
              <GlassCard variant="glass" className="p-8">
                <div className="flex items-center justify-between mb-6">
                  <h2 className="text-xl font-bold text-themed">Join a Brand or Community</h2>
                  <button
                    onClick={() => { setShowJoinBrand(false); setJoinMessage(""); setInviteCode(""); }}
                    aria-label="Close"
                    className="p-2 text-themed-dim hover:text-themed transition-colors"
                  >
                    <X className="w-5 h-5" />
                  </button>
                </div>
                <p className="text-sm text-themed-muted mb-4">
                  Enter the invite code shared by your brand or community to link their campaign.
                </p>
                <form
                  onSubmit={async (e) => {
                    e.preventDefault();
                    setJoinLoading(true);
                    setJoinMessage("");
                    try {
                      const res = await fetch("/api/campaigns/connect", {
                        method: "POST",
                        headers: { "Content-Type": "application/json" },
                        body: JSON.stringify({ inviteCode: inviteCode.trim() }),
                      });
                      const data = await res.json();
                      if (!res.ok) throw new Error(data.error || "Failed to join");
                      // Refresh the campaigns list, then CLOSE the modal (bug
                      // fix: it used to set the success text and leave the modal
                      // open). Confirmation shows as a toast instead — matching
                      // handleJoinOpenCampaign.
                      const refreshed = await fetch("/api/campaigns").then((r) => r.json());
                      if (Array.isArray(refreshed)) setCampaigns(refreshed);
                      toast.success(data.message || "Joined!");
                      setShowJoinBrand(false);
                      setInviteCode("");
                      setJoinMessage("");
                    } catch (err: any) {
                      setJoinMessage(err.message || "Failed to join campaign");
                    } finally {
                      setJoinLoading(false);
                    }
                  }}
                  className="space-y-4"
                >
                  <Input
                    type="text"
                    placeholder="Paste invite code"
                    aria-label="Invite code"
                    icon={Link2}
                    value={inviteCode}
                    onChange={(e) => setInviteCode(e.target.value)}
                    required
                  />
                  {joinMessage && (
                    <p className={`text-sm ${joinMessage.includes("Failed") || joinMessage.includes("Invalid") ? "text-red-600 dark:text-red-400" : "text-emerald-600 dark:text-emerald-400"}`}>
                      {joinMessage}
                    </p>
                  )}
                  <Button type="submit" variant="primary" className="w-full" isLoading={joinLoading}>
                    Join Campaign
                  </Button>
                </form>
              </GlassCard>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>


    </div>
  );
}
