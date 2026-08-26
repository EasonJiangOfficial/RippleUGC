"use client";

/**
 * CampaignsPageContent — the campaigns index body (Ripple V2.1 · Signal · Grid
 * · Klein). Rendered by `/campaigns` and mounted as the Auto Poster's third tab
 * (`hideHeading`).
 *
 * Plan unit 3.4 — CONSOLIDATION FIRST, then the restyle:
 *
 *   1. `CampaignCard` and `CampaignSection` were defined INLINE here while
 *      `components/campaigns/` already held nine extracted pieces. Both now
 *      live in their own files; the `Campaign` type travels with the card.
 *   2. The whole charting apparatus was DEAD. `buildChartData`, `CustomTooltip`,
 *      the `recharts` + `date-fns` imports, the `TimeRange` / `ChartPlatform` /
 *      `GraphEntry` / `Post` types, the `posts` + `graphEntries` + `timeRange` +
 *      `chartPlatform` state and the `chartData` memo were all still here, and
 *      nothing had rendered a chart since the stat/graph row was cut (UI cleanup
 *      batch 2). With them go the two fetches that fed them — `/api/posts` and
 *      `/api/posts/graph-data` — which this surface requested on every mount and
 *      never displayed. That also takes `recharts` out of this route's bundle
 *      (see the deep-link flake note in `e2e/visual/capture.ts`).
 *   3. The three modals were three copies of the same overlay + panel shell.
 *      One local `CampaignModal` now draws it, wearing the spec's frame (a
 *      load-bearing border plus an offset hairline, like a drawing's
 *      registration frame) instead of a blurred backdrop and a drop shadow.
 *
 * Primitives adopted: `ui/PageHeader` (the title block), `ui/EmptyState` (the
 * one poster moment), `ui/Tabs` (the Join/Create switch — it was a local tab
 * strip), `ui/Avatar` (the joinable rows' ad-hoc initials plate).
 */
import { useEffect, useRef, useState, useMemo } from "react";
import { useRouter } from "next/navigation";
import { Card } from "@/components/shadcn/card";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { Avatar } from "@/components/ui/Avatar";
import { EmptyState } from "@/components/ui/EmptyState";
import { PageHeader } from "@/components/ui/PageHeader";
import { Tabs, type TabItem } from "@/components/ui/Tabs";
import { RippleLoader } from "@/components/shadcn/ripple-loader";
import { motion, AnimatePresence } from "framer-motion";
import { Folders, Plus, X, TriangleAlert, Link2 } from "lucide-react";
import { cn } from "@/lib/utils";
import { useToast } from "@/lib/toast-context";
import { useFocusTrap } from "@/lib/use-focus-trap";
import { categorizeCampaigns } from "@/lib/campaign-categories";
import { formatHandle } from "@/lib/platform-display";
import { readableForeground } from "@/lib/brand-theme";
import { campaignEdgeColors } from "@/lib/campaign-edge-color";
import { ImageWithFallback } from "@/components/ui/ImageWithFallback";
import { formatCompactCount } from "@/lib/format-views";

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
    <div className="bg-[var(--surface)] border border-themed rounded-lg p-3 text-sm overlay-shadow">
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

  const edge = campaignEdgeColors(campaign.color);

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
            aria-label="Delete UGC deal"
            className="absolute -top-2 -right-2 z-50 w-7 h-7 rounded-full bg-[var(--color-danger)] hover:bg-[color-mix(in_srgb,var(--color-danger)_86%,black)] border-2 border-[var(--background)] flex items-center justify-center transition-colors"
          >
            <X className="w-3.5 h-3.5 text-[var(--destructive-foreground)]" />
          </motion.button>
        )}
      </AnimatePresence>

      <Card
        className="h-full min-h-[124px] flex flex-col p-4 overflow-hidden transition-colors duration-state ease-state cursor-pointer hover:bg-[var(--surface-hover)] hover:border-[var(--border-strong)]"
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
        {/* The campaign's colour as the card's top edge, bled to the frame.
            The stored colour is DATA (which campaign this is), not decoration,
            so it is exempt from the blue-only accent rule the same way chart
            series are. `overflow-hidden` on the Card clips it to the 12px
            top corners. The value is clamped per theme to a 3:1 floor against
            the card surface (lib/campaign-edge-color.ts) so a near-white or
            near-black campaign colour stays visible; the STORED colour is
            untouched. */}
        <div
          className="-mx-4 -mt-4 mb-4 h-[3px] bg-[var(--campaign-edge)] dark:bg-[var(--campaign-edge-dark)]"
          style={
            {
              "--campaign-edge": edge.light,
              "--campaign-edge-dark": edge.dark,
            } as React.CSSProperties
          }
        />

        <div className="flex items-start justify-between mb-3">
          <div>
            <div className="flex items-center gap-2 flex-wrap">
              <h3 className="text-[15px] font-medium tracking-[-0.011em] text-themed">{campaign.name}</h3>
              {campaign.isSponsored && (
                <span className="shrink-0 px-2 py-0.5 rounded-full text-[10px] font-semibold uppercase tracking-wide bg-[color-mix(in_srgb,var(--color-primary)_14%,transparent)] text-[var(--link)] border border-[color-mix(in_srgb,var(--color-primary)_30%,transparent)]">
                  Sponsored
                </span>
              )}
            </div>
            {campaign.description && (
              <p className="text-[13px] text-themed-dim mt-1 line-clamp-2">{campaign.description}</p>
            )}
          </div>
          {/* Logo block. The campaign's own logo is the admin-set brand mark.
              The colour dot that used to stand in for it is gone: the top edge
              already carries the same colour, and two marks of one colour on a
              124px card is one too many. */}
          {/* ImageWithFallback, not a bare <img> + onError: a dead signed URL
              paints its ALT TEXT, which ignores border-radius and object-fit
              and spills across the card title. The card's colour top edge is
              already the campaign's mark, so the fallback here is nothing. */}
          <ImageWithFallback
            src={campaign.logoUrl}
            alt={`${campaign.name} logo`}
            className="w-10 h-10 rounded-lg shrink-0 object-contain ring-1 ring-[var(--glass-border)]"
            fallback={null}
          />
        </div>

        <div className="flex-1 space-y-2">
          <div className="flex items-center gap-2 text-[13px] text-themed-muted">
            <CalendarClock className="w-3.5 h-3.5 text-themed-dim" />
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
                      <YouTubeIcon className="w-3 h-3 text-[var(--color-danger)]" />
                    ) : platform === "FACEBOOK" ? (
                      <FacebookIcon className="w-3 h-3 text-[var(--chart-facebook)]" />
                    ) : (
                      <TikTokIcon className="w-3 h-3 text-themed" />
                    )}
                    {formatHandle(account.username)}
                  </div>
                );
              })}
            </div>
          ) : (
            <p className="text-xs text-themed-dim">No accounts linked</p>
          )}
        </div>

      </Card>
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
      <h2 className="mb-3 text-[11px] font-medium uppercase tracking-[0.14em] text-themed-dim">{title}</h2>
      <div
        className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 items-stretch gap-4"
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

type CreateTab = "join" | "create";

const CREATE_TABS: readonly TabItem<CreateTab>[] = [
  { id: "join", label: "Join a campaign" },
  { id: "create", label: "Create your own" },
];

/** Compact view count for join-card pay blocks (100000 → 100K). */
function fmtJoinViews(n: number): string {
  // Unit ladder, carry rule and B tier live in formatCompactCount
  // (lib/format-views.ts). A private ladder here printed "1000.0K" for 999,950.
  return formatCompactCount(n).replace(/\.0(?=[KMB]$)/, "");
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

const MICRO_LABEL = "font-mono text-micro uppercase text-themed-muted";

/**
 * The overlay + panel shell the three modals on this page shared verbatim.
 *
 * V2.1: the scrim is `--scrim` (no `backdrop-blur` — blur is on the kill list),
 * and the panel wears the frame — a load-bearing 1px border plus a second
 * hairline at `outline-offset: 5px` — instead of the shadow the shadcn Card
 * ships with. `modal-panel` is the house height cap, so a tall panel scrolls
 * inside itself rather than overflowing the viewport.
 */
function CampaignModal({
  open,
  onClose,
  width,
  children,
}: {
  open: boolean;
  onClose: () => void;
  /** Tailwind max-width class for the panel. */
  width: string;
  children: React.ReactNode;
}) {
  return (
    <AnimatePresence>
      {open && (
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.2 }}
          className="fixed inset-0 z-50 flex items-center justify-center bg-[var(--scrim)] p-4"
          onClick={(e) => e.target === e.currentTarget && onClose()}
        >
          <motion.div
            initial={{ opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: 8 }}
            transition={{ duration: 0.2 }}
            className={cn("w-full", width)}
          >
            <Card className="modal-panel overflow-y-auto border-[var(--border-strong)] bg-[var(--surface)] p-6 shadow-none outline outline-1 outline-offset-[5px] outline-[var(--hairline)]">
              {children}
            </Card>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}

/** Modal title row — heading plus the close affordance. */
function ModalHeader({ title, onClose }: { title: string; onClose: () => void }) {
  return (
    <div className="mb-6 flex items-center justify-between gap-4">
      <h2 className="text-heading-2 text-themed">{title}</h2>
      <button
        type="button"
        onClick={onClose}
        aria-label="Close"
        className="p-2 text-themed-dim transition-colors duration-state ease-state hover:text-themed"
      >
        <X className="h-5 w-5" />
      </button>
    </div>
  );
}

export interface CampaignsPageContentProps {
  /**
   * Drop the "Campaigns" title + subtitle block, keeping the action buttons.
   *
   * Set by the Auto Poster, which mounts this component as its third tab and
   * already renders an `<h1>Auto Poster</h1>` — two `<h1>`s on one page is a
   * real screen-reader problem, and a second page title inside a tab panel
   * reads as a nested page. Same shape as `AccountsContent`'s `hideHeading`,
   * for the same reason. `/campaigns` (the standalone route) passes nothing.
   */
  readonly hideHeading?: boolean;
}

export function CampaignsPageContent({
  hideHeading = false,
}: CampaignsPageContentProps = {}) {
  const router = useRouter();
  const toast = useToast();
  const [campaigns, setCampaigns] = useState<Campaign[]>([]);
  // Deactivated (soft-archived) campaigns — shown read-only in their own section
  // so a creator can still find their past data (and reactivate from the detail).
  const [archivedCampaigns, setArchivedCampaigns] = useState<Campaign[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [showCreate, setShowCreate] = useState(false);

  // Dialog contract for the bespoke New Campaign overlay below.
  const createModalRef = useRef<HTMLDivElement>(null);
  useFocusTrap(createModalRef, showCreate);
  useEffect(() => {
    if (!showCreate) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setShowCreate(false);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [showCreate]);
  const [showJoinBrand, setShowJoinBrand] = useState(false);
  const [inviteCode, setInviteCode] = useState("");
  const [joinLoading, setJoinLoading] = useState(false);
  const [joinMessage, setJoinMessage] = useState("");

  // "New Campaign" modal — Join-vs-Create tabs (campaign overhaul Phase 2).
  const [createTab, setCreateTab] = useState<CreateTab>("join");
  const [joinable, setJoinable] = useState<JoinableCampaign[]>([]);
  const [joinableLoading, setJoinableLoading] = useState(false);
  const [joinSearch, setJoinSearch] = useState("");
  const [joiningId, setJoiningId] = useState<string | null>(null);

  // Delete confirmation modal
  const [campaignToDelete, setCampaignToDelete] = useState<Campaign | null>(null);
  const [isDeleting, setIsDeleting] = useState(false);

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

  // Joining an OPEN campaign now routes into the guided JOIN wizard
  // (/campaigns/join?master=<id>) instead of a one-click POST + toast. The
  // wizard does the actual join at its entry (link-or-create the replica),
  // then lets the joiner SEE the prefilled defaults and edit what's theirs to
  // edit (brand-fixed lanes are shown read-only) before committing. Routing —
  // not fetching — keeps this handler thin; the wizard owns the join response
  // handling (created / already-linked / plan-cap / name-conflict / not-creator).
  const handleJoinOpenCampaign = (target: JoinableCampaign) => {
    if (joiningId) return;
    setJoiningId(target.id);
    setShowCreate(false);
    router.push(`/campaigns/join?master=${encodeURIComponent(target.id)}`);
  };

  useEffect(() => {
    Promise.allSettled([
      // excludeCommunities=1: brands only (nav restructuring) — communities
      // are reachable exclusively through the Sidebar's Communities section
      // now, so the server stops returning them to this surface.
      fetch("/api/campaigns?excludeCommunities=1").then((r) => r.json()),
      fetch("/api/campaigns/limit").then((r) => r.json()),
      fetch("/api/campaigns?archived=1&excludeCommunities=1").then((r) => r.json()),
    ])
      .then(([campaignsResult, limitResult, archivedResult]) => {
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
        } else if (campaignsResult.status === "rejected") {
          toast.error("Some data failed to load");
        }
      })
      .catch(() => {
        toast.error("Failed to load UGC deals");
      })
      .finally(() => setIsLoading(false));
  }, []);

  // Split the flat list into own campaigns and external partnered brands.
  // Server-side excludeCommunities already keeps community campaigns out of
  // `campaigns`, but categorizeCampaigns is reused as-is (the third
  // `communities` bucket is simply never rendered below — the Communities
  // section moved to the Sidebar's nav dropdown). Derived (immutable) —
  // never mutates state.
  const { own, partneredBrands } = useMemo(
    () => categorizeCampaigns(campaigns),
    [campaigns]
  );

  const handleConfirmDelete = async () => {
    if (!campaignToDelete) return;
    setIsDeleting(true);
    try {
      const res = await fetch(`/api/campaigns/${campaignToDelete.id}`, { method: "DELETE" });
      if (res.ok) {
        setCampaigns((prev) => prev.filter((c) => c.id !== campaignToDelete.id));
        toast.success("UGC Deal deleted");
      } else {
        const d = await res.json().catch(() => ({}));
        toast.error(d.error || "Failed to delete UGC deal");
      }
    } catch {
      toast.error("Failed to delete UGC deal");
    } finally {
      setIsDeleting(false);
      setCampaignToDelete(null);
    }
  };

  if (isLoading) {
    return (
      <div className="relative flex h-[50vh] items-center justify-center">
        <RippleLoader variant="drop" className="absolute" />
      </div>
    );
  }

  // Plan cap reached? (null limit = unlimited, never at limit.)
  const atCampaignLimit =
    campaignLimit !== null && campaigns.length >= campaignLimit;
  const campaignsRemaining =
    campaignLimit === null ? null : Math.max(0, campaignLimit - campaigns.length);

  const headerActions = (
    <>
      <Button variant="secondary" onClick={() => setShowJoinBrand(true)}>
        <Link2 className="mr-2 h-4 w-4 shrink-0" />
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
        {!hideHeading && (
          <div>
            <h1 className="text-2xl font-bold text-themed">
              UGC Deals
            </h1>
            <p className="mt-2 text-themed-muted">
              Track your posts and manage your UGC deals.
            </p>
          </div>
        )}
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
                ? "UGC Deal limit reached. Upgrade your plan to add more"
                : undefined
            }
          >
            <Plus className="w-4 h-4 mr-2 shrink-0" />
            New UGC Deal
          </Button>
        </div>
      </div>

      {/* Campaign count */}
      <div className="flex items-center gap-2 text-xs text-themed-muted">
        <span className={`font-medium ${atCampaignLimit ? "text-[var(--color-danger)]" : ""}`}>
          {campaigns.length}/{campaignLimit ?? "∞"} UGC deals used
        </span>
        {campaignsRemaining === 1 && (
          <span className="text-[var(--color-warning)]">(1 remaining)</span>
        )}
        {atCampaignLimit && (
          <span className="text-[var(--color-danger)]">(limit reached)</span>
        )}
      </div>

      {/* ── Campaign sections ── */}
      {campaigns.length === 0 ? (
        <div>
          <h2 className="mb-3 text-[11px] font-medium uppercase tracking-[0.14em] text-themed-dim">Your UGC deals</h2>
          <div data-tutorial="campaign-list" className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
            <div className="col-span-full py-12 text-center text-themed-dim border border-dashed border-themed rounded-xl surface-secondary">
              <Folders className="w-5 h-5 mx-auto mb-3 text-themed-dim" />
              <p className="text-sm font-medium text-themed">No UGC deals yet.</p>
              <p className="text-[13px] mt-1">Create one to organize your posts and accounts.</p>
              <button
                onClick={() => setShowCreate(true)}
                className="inline-block mt-3 text-[13px] text-[var(--link)] hover:text-[var(--color-primary)] transition-colors"
              >
                Create your first UGC deal →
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
              title="UGC Deals"
              campaigns={own}
              onDeleteRequest={setCampaignToDelete}
            />
          )}

          {/* Partnered Brands — campaigns from external partner brands.
              Communities moved to the Sidebar's Communities nav section — this
              page is brands only (nav restructuring). */}
          {partneredBrands.length > 0 && (
            <CampaignSection
              title="Partnered Brands"
              campaigns={partneredBrands}
              onDeleteRequest={setCampaignToDelete}
            />
          )}

          {/* Archived — deactivated campaigns. No new daily rows accrue and they
              drop out of the active pickers, but their posts + earnings are kept;
              open one to view its data or Reactivate it. The section used to be
              wrapped in `opacity-75`, which dropped its muted body copy under
              the 4.5:1 floor — the heading carries the distinction instead. */}
          {archivedCampaigns.length > 0 && (
            <CampaignSection
              title="Archived"
              campaigns={archivedCampaigns}
              onDeleteRequest={setCampaignToDelete}
            />
          )}
        </div>
      )}

      {/* Delete confirmation modal */}
      <CampaignModal
        open={campaignToDelete !== null}
        onClose={() => setCampaignToDelete(null)}
        width="max-w-sm"
      >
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
              <Card className="p-6">
                <div className="flex flex-col items-center text-center gap-4">
                  <div className="w-12 h-12 rounded-full bg-[color-mix(in_srgb,var(--color-danger)_14%,transparent)] border border-[color-mix(in_srgb,var(--color-danger)_30%,transparent)] flex items-center justify-center">
                    <TriangleAlert className="w-6 h-6 text-[var(--color-danger)]" />
                  </div>
                  <div>
                    <h2 className="text-lg font-bold text-themed">Delete UGC Deal?</h2>
                    <p className="text-themed-muted text-sm mt-2">
                      <span className="font-semibold text-themed">&ldquo;{campaignToDelete.name}&rdquo;</span> will be permanently deleted.
                    </p>
                    {campaignToDelete.connectedAccounts.length > 0 && (
                      <div className="mt-3 p-3 bg-[color-mix(in_srgb,var(--color-warning)_14%,transparent)] border border-[color-mix(in_srgb,var(--color-warning)_30%,transparent)] rounded-xl text-left">
                        <p className="text-xs text-[var(--color-warning)] font-medium mb-1">Connected accounts will be unlinked:</p>
                        {campaignToDelete.connectedAccounts.map((a) => (
                          <p key={a.id} className="text-xs text-[color-mix(in_srgb,var(--color-warning)_80%,transparent)]">• {formatHandle(a.username)} ({a.platform})</p>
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
              </Card>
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
            {/* This is a BESPOKE overlay, not components/ui/Modal — which is
                why the shared modal's dialog contract never reached it. It had
                no role, no aria-modal, and no focus containment: Tab walked
                all seven campaign cards underneath before reaching Close, and
                Escape closed it leaving focus on whatever was behind. Same
                hook the shared overlays use (lib/use-focus-trap.ts). */}
            <motion.div
              ref={createModalRef}
              role="dialog"
              aria-modal="true"
              aria-label="New UGC Deal"
              initial={{ opacity: 0, scale: 0.95, y: 10 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.95, y: 10 }}
              transition={{ duration: 0.2 }}
              className="w-full max-w-2xl"
            >
              <Card className="p-6 max-h-[90vh] overflow-y-auto">
                <div className="flex items-center justify-between mb-6">
                  <h2 className="text-xl font-bold text-themed">New UGC Deal</h2>
                  <button
                    onClick={() => setShowCreate(false)}
                    aria-label="Close"
                    className="p-2 text-themed-dim hover:text-themed transition-colors"
                  >
                    <X className="w-5 h-5" />
                  </button>
                </div>

                {/* Join-vs-Create tabs (Phase 2): joining an OPEN campaign
                    needs no invite code. Private brand campaigns keep the
                    separate invite-code modal. */}
                <div className="flex gap-1 p-1 rounded-xl bg-[var(--surface-hover)] mb-6">
                  {(
                    [
                      ["join", "Join a UGC deal"],
                      ["create", "Create your own"],
                    ] as const
                  ).map(([key, label]) => (
                    <button
                      key={key}
                      type="button"
                      onClick={() => setCreateTab(key)}
                      className={`flex-1 px-3 py-1.5 rounded-lg text-sm font-medium transition-colors ${
                        createTab === key
                          ? "bg-[var(--surface)] text-themed"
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
                        placeholder="Search by UGC deal, brand, or niche…"
                        className="w-full rounded-lg border border-themed bg-[var(--surface-secondary)] px-3 py-2 text-sm text-themed placeholder:text-themed-dim focus:outline-none focus:border-[var(--color-primary)]"
                      />
                    )}
                    {joinableLoading ? (
                      <p className="text-sm text-themed-dim text-center py-6">
                        Loading open UGC deals…
                      </p>
                    ) : joinable.length === 0 ? (
                      <div className="text-center py-6 space-y-2">
                        <p className="text-sm text-themed-muted">
                          No open UGC deals right now.
                        </p>
                        <p className="text-xs text-themed-dim">
                          Have an invite code from a brand? Use &ldquo;Join brand
                          UGC deal&rdquo; instead, or create your own.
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
                            No UGC deals match &ldquo;{joinSearch.trim()}&rdquo;.
                          </p>
                        );
                      }
                      return filtered.map((j) => (
                        <div
                          key={j.id}
                          className="p-3 rounded-xl border border-themed hover:border-[color-mix(in_srgb,var(--color-primary)_52%,transparent)] transition-colors space-y-2.5"
                        >
                          <div className="flex items-center gap-3">
                            {/* Logo block (falls back to the color dot) */}
                            <ImageWithFallback
                              src={j.logoUrl}
                              alt=""
                              className="w-9 h-9 rounded-lg object-cover shrink-0 border border-themed"
                              fallback={
                                <span
                                  className="w-9 h-9 rounded-lg shrink-0 flex items-center justify-center text-sm font-semibold"
                                  style={{ backgroundColor: j.color, color: readableForeground(j.color) }}
                                >
                                  {j.name.charAt(0).toUpperCase()}
                                </span>
                              }
                            />
                            <div className="min-w-0 flex-1">
                              <div className="flex items-center gap-2">
                                <p className="text-sm font-medium text-themed truncate">
                                  {j.name}
                                </p>
                                {j.niche && (
                                  <span className="shrink-0 px-1.5 py-0.5 rounded-full text-[10px] font-medium uppercase tracking-wide bg-[color-mix(in_srgb,var(--color-success)_14%,transparent)] text-[var(--color-success)]">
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
                  // Create-your-own now routes into the guided multi-screen
                  // wizard (the STANDARD creator campaign-creation flow, owner
                  // feature #70) instead of the old one-shot name+color form.
                  <div className="space-y-5 py-2 text-center">
                    <div className="mx-auto w-10 h-10 rounded-md bg-[var(--surface-hover)] border border-themed flex items-center justify-center">
                      <Plus className="w-4 h-4 text-themed-dim" />
                    </div>
                    <div className="space-y-1.5">
                      <p className="text-sm font-medium text-themed">
                        Set up your UGC deal step by step
                      </p>
                      <p className="text-xs text-themed-dim max-w-sm mx-auto">
                        Name and color, default hashtags, daily posting cadence,
                        pay structure, and connected accounts, one screen at a
                        time. You can change any of it later.
                      </p>
                    </div>
                    <div className="flex gap-3 pt-1">
                      <Button
                        type="button"
                        variant="ghost"
                        className="flex-1"
                        onClick={() => setShowCreate(false)}
                      >
                        Cancel
                      </Button>
                      <Button
                        type="button"
                        variant="primary"
                        className="flex-1"
                        onClick={() => router.push("/campaigns/new")}
                      >
                        Start setup
                      </Button>
                    </div>
                  </div>
                )}
              </Card>
            </motion.div>
          </motion.div>
        )}
      </CampaignModal>

      {/* Create campaign modal */}
      <CampaignModal
        open={showCreate}
        onClose={() => setShowCreate(false)}
        width="max-w-2xl"
      >
        <ModalHeader title="New Campaign" onClose={() => setShowCreate(false)} />

        {/* Join-vs-Create switch (Phase 2): joining an OPEN campaign needs no
            invite code — private brand campaigns keep the separate invite-code
            modal. This was a local tab strip; it is now ui/Tabs. */}
        <Tabs
          items={CREATE_TABS}
          value={createTab}
          onChange={setCreateTab}
          variant="segmented"
          label="New campaign mode"
          className="mb-6"
        />

        {createTab === "join" ? (
          <div className="space-y-3">
            {!joinableLoading && joinable.length > 0 && (
              <input
                type="search"
                value={joinSearch}
                onChange={(e) => setJoinSearch(e.target.value)}
                placeholder="Search by campaign, brand, or niche…"
                className="glass-input w-full px-3 py-2 text-body-sm focus:outline-none"
              />
            )}
            {joinableLoading ? (
              <p className="py-6 text-center text-body-sm text-themed-muted">
                Loading open campaigns…
              </p>
            ) : joinable.length === 0 ? (
              <div className="space-y-2 py-6 text-center">
                <p className="text-body-sm text-themed-muted">
                  No open campaigns right now.
                </p>
                <p className="text-body-sm text-themed-dim">
                  Have an invite code from a brand? Use &ldquo;Join brand
                  campaign&rdquo; instead, or create your own.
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
                  <p className="py-6 text-center text-body-sm text-themed-muted">
                    No campaigns match &ldquo;{joinSearch.trim()}&rdquo;.
                  </p>
                );
              }
              return filtered.map((j) => (
                <div
                  key={j.id}
                  className="space-y-2.5 border border-[var(--hairline)] p-3 transition-colors duration-state ease-state hover:border-[var(--border-strong)]"
                >
                  <div className="flex items-center gap-3">
                    {/* Logo, with the ui/Avatar initials plate as the fallback. */}
                    <Avatar src={j.logoUrl} name={j.name} size={36} />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <p className="truncate text-body-sm font-medium text-themed">
                          {j.name}
                        </p>
                        {j.niche && (
                          <span className="shrink-0 rounded-sm border border-current px-1.5 py-0.5 font-mono text-micro uppercase text-[var(--color-success)]">
                            {j.niche}
                          </span>
                        )}
                      </div>
                      <p className="truncate font-mono text-mono-data text-themed-muted">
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
                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                    <div className="border border-[var(--hairline)] px-2.5 py-1.5">
                      <p className={MICRO_LABEL}>Payment</p>
                      <p className="mt-0.5 font-mono text-mono-data tabular-nums text-themed">
                        {joinPaySummary(j)}
                      </p>
                    </div>
                    <div className="border border-[var(--hairline)] px-2.5 py-1.5">
                      <p className={MICRO_LABEL}>View bonuses</p>
                      {j.viewBonuses.length > 0 ? (
                        <p className="mt-0.5 font-mono text-mono-data tabular-nums text-themed">
                          {j.viewBonuses
                            .map((b) => `${fmtJoinViews(b.views)} → +$${b.bonus}`)
                            .join(" · ")}
                        </p>
                      ) : (
                        <p className="mt-0.5 font-mono text-mono-data text-themed-dim">None</p>
                      )}
                    </div>
                  </div>
                </div>
              ));
            })()}
          </div>
        ) : (
          // Create-your-own routes into the guided multi-screen wizard (the
          // STANDARD creator campaign-creation flow, owner feature #70) instead
          // of the old one-shot name+color form.
          <div className="space-y-5 py-2 text-center">
            <div className="mx-auto flex h-12 w-12 items-center justify-center border border-[var(--hairline)] bg-[var(--sel)]">
              <Plus className="h-6 w-6 text-[var(--color-primary)]" />
            </div>
            <div className="space-y-1.5">
              <p className="text-body font-medium text-themed">
                Set up your campaign step by step
              </p>
              <p className="mx-auto max-w-sm text-body-sm text-themed-muted">
                Name and color, default hashtags, daily posting cadence,
                pay structure, and connected accounts, one screen at a
                time. You can change any of it later.
              </p>
            </div>
            <div className="flex gap-3 pt-1">
              <Button
                type="button"
                variant="ghost"
                className="flex-1"
                onClick={() => setShowCreate(false)}
              >
                Cancel
              </Button>
              <Button
                type="button"
                variant="primary"
                className="flex-1"
                onClick={() => router.push("/campaigns/new")}
              >
                Start setup
              </Button>
            </div>
          </div>
        )}
      </CampaignModal>

      {/* Join Brand modal */}
      <CampaignModal
        open={showJoinBrand}
        onClose={() => setShowJoinBrand(false)}
        width="max-w-md"
      >
        <ModalHeader
          title="Join a Brand or Community"
          onClose={() => { setShowJoinBrand(false); setJoinMessage(""); setInviteCode(""); }}
        />
        <p className="mb-4 text-body-sm text-themed-muted">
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
              // Refresh the campaigns list, then CLOSE the modal (bug fix: it
              // used to set the success text and leave the modal open).
              // Confirmation shows as a toast instead — matching
              // handleJoinOpenCampaign.
              const refreshed = await fetch("/api/campaigns?excludeCommunities=1").then((r) => r.json());
              if (Array.isArray(refreshed)) setCampaigns(refreshed);
              // The joined org may be a community — this page never shows
              // those (excludeCommunities=1 above), but the Sidebar's
              // Communities section (CreatorProgramNav) persists across
              // client-side navigation and only fetches on mount, so it needs
              // an explicit nudge to pick up a brand-new membership without a
              // full reload (mirrors the settings pages' "brand-logo-updated"
              // → Sidebar event).
              window.dispatchEvent(new CustomEvent("ripple:creator-programs-refresh"));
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
            <p
              className={cn(
                "text-body-sm",
                joinMessage.includes("Failed") || joinMessage.includes("Invalid")
                  ? "text-[var(--color-danger)]"
                  : "text-[var(--color-success)]",
              )}
            >
              <Card className="p-6">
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
                  Enter the invite code shared by your brand or community to link their UGC deal.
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
                      const refreshed = await fetch("/api/campaigns?excludeCommunities=1").then((r) => r.json());
                      if (Array.isArray(refreshed)) setCampaigns(refreshed);
                      // The joined org may be a community — this page never
                      // shows those (excludeCommunities=1 above), but the
                      // Sidebar's Communities section (CreatorProgramNav)
                      // persists across client-side navigation and only
                      // fetches on mount, so it needs an explicit nudge to
                      // pick up a brand-new membership without a full reload
                      // (mirrors the settings pages' "brand-logo-updated" →
                      // Sidebar event).
                      window.dispatchEvent(new CustomEvent("ripple:creator-programs-refresh"));
                      toast.success(data.message || "Joined!");
                      setShowJoinBrand(false);
                      setInviteCode("");
                      setJoinMessage("");
                    } catch (err: any) {
                      setJoinMessage(err.message || "Failed to join UGC deal");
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
                    <p className={`text-sm ${joinMessage.includes("Failed") || joinMessage.includes("Invalid") ? "text-[var(--color-danger)]" : "text-[var(--color-success)]"}`}>
                      {joinMessage}
                    </p>
                  )}
                  <Button type="submit" variant="primary" className="w-full" isLoading={joinLoading}>
                    Join UGC Deal
                  </Button>
                </form>
              </Card>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>


    </div>
  );
}
