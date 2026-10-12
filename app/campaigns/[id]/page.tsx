"use client";

import { useCallback, useEffect, useState, useMemo, useRef } from "react";
import { countHashtags, MAX_HASHTAGS } from "@/lib/hashtags";
import { useParams, useRouter } from "next/navigation";
import Link from "next/link";
import { Card } from "@/components/shadcn/card";
import { RippleLoader } from "@/components/shadcn/ripple-loader";
import { DateTimePicker } from "@/components/ui/DateTimePicker";
import { VideoLinks } from "@/components/ui/VideoLinks";
import { PostCard } from "@/components/posts/PostCard";
import type { ReviewLinkSurface } from "@/lib/review-link/types";
import { ScheduledPostsPagination } from "@/components/posts/ScheduledPostsPagination";
import { InspirationSection } from "@/components/campaigns/InspirationSection";
import { AccountStatusIndicator } from "@/components/campaigns/AccountStatusIndicator";
import { ImageWithFallback } from "@/components/ui/ImageWithFallback";
import { ColorPickerPanel, DEFAULT_COLOR } from "@/components/ui/ColorPicker";
import { Tabs, type TabItem } from "@/components/ui/Tabs";
import { CampaignStatsCard } from "@/components/campaigns/CampaignStatsCard";
import { BoostCampaignPanel } from "@/components/campaigns/BoostCampaignPanel";
import { isPartnerRailCampaign } from "@/lib/plan/boosted-campaigns";
import { BoostedAccountCards } from "@/components/campaigns/BoostedAccountCards";
import { RevenueTrackingCard } from "@/components/campaigns/RevenueTrackingCard";
import { DealStatusControl } from "@/components/campaigns/DealStatusControl";
import {
  SegmentedTabs,
  type SegmentedTabOption,
} from "@/components/dashboard/RangeControls";

/** Scheduled-Posts filter strips (ui/Tabs, segmented). */
const POST_PLATFORM_TABS: readonly TabItem<PlatformFilter>[] = [
  { id: "ALL", label: "All Platforms" },
  { id: "instagram", label: "Instagram" },
  { id: "tiktok", label: "Tiktok" },
];
const SORT_TABS: readonly TabItem<SortOption>[] = [
  { id: "recent", label: "Recent" },
  { id: "upcoming", label: "Upcoming" },
  { id: "oldest", label: "Oldest" },
];
import {
  ManualMatchPanel,
  creatorMatchPanelEndpoints,
} from "@/components/campaigns/ManualMatchPanel";
import { TikTokBusinessReconnectNotice } from "@/components/accounts/TikTokBusinessReconnectNotice";
import { DocumentList } from "@/components/brand/DocumentList";
import { BrandThemeStyle } from "@/components/brand/BrandThemeStyle";
import { CreatorPayoutPrompt } from "@/components/creator/CreatorPayoutPrompt";
import { RequiredPlatformsNudge } from "@/components/creator/RequiredPlatformsNudge";
import { DealViewWindowBanner } from "@/components/campaigns/DealViewWindowBanner";
import { dealViewWindowRisk } from "@/lib/campaigns/deal-view-window";
import { resolveViewFreezeDays } from "@/lib/view-freeze";
import { parseBrandThemeColors, readableForeground } from "@/lib/brand-theme";
import { isFinishedCampaignPostStatus } from "@/lib/campaigns/scheduled-post-window";
import { PayoutInfoCard } from "@/components/creator/PayoutInfoCard";
import { CampaignIncomeOutlook } from "@/components/creator/CampaignIncomeOutlook";
import { CampaignLeaderboard } from "@/components/campaigns/CampaignLeaderboard";
import { CampaignCreatorLeaderboard } from "@/components/campaigns/CampaignCreatorLeaderboard";
import { CampaignFeedbackFeed } from "@/components/campaigns/CampaignFeedbackFeed";
import { CampaignAnalyticsSection } from "@/components/campaigns/analytics/CampaignAnalyticsSection";

/**
 * The deal page's two ACCOUNT SETS, as segments.
 *
 * Owner, 2026-08-25: *"there would be 2 sets of accounts for a ugc deal, for
 * the ugc deal page, have a boosted and normal posting tab, when they switch
 * between itll show the different sets of accounts"*.
 *
 * The labels name the RAIL, not the owner of the accounts, because that is what
 * actually differs at publish time: "Boosted" is the partner's phone farm,
 * "Normal posting" is Ripple posting through the platform APIs. Module scope so
 * the array identity is stable across renders.
 */
type AccountRail = "boosted" | "normal";
const ACCOUNT_RAIL_OPTIONS: ReadonlyArray<SegmentedTabOption<AccountRail>> = [
  // `accent` = wear the product's boosted blue when SELECTED (owner,
  // 2026-09-01: *"make these toggles more noticible theyre too small and have
  // no color or differentiation"*). Only the boosted segment takes it: blue is
  // what BOOSTED means everywhere else on this page.
  { value: "boosted", label: "Boosted", accent: true },
  { value: "normal", label: "Normal posting" },
];

/** The Earnings stat tile's scope segments. Module scope so the array identity
 *  is stable across renders (a fresh literal would re-render the control). */
type EarningsScope = "day" | "month" | "all";
const EARNINGS_SCOPE_OPTIONS: ReadonlyArray<SegmentedTabOption<EarningsScope>> = [
  { value: "day", label: "Today" },
  { value: "month", label: "This month" },
  { value: "all", label: "All time" },
];
import { SponsoredClickStats } from "@/components/campaigns/SponsoredClickStats";
import { PayStructureForm } from "@/components/campaigns/PayStructureForm";

import { FacebookIcon } from "@/components/ui/PlatformIcon";
import { useToast } from "@/lib/toast-context";
import {
  isPopupDefinitelyOpen,
  launchOAuthWithPopupFallback,
} from "@/lib/oauth-popup";
import { ConnectWarmupWarningModal } from "@/components/accounts/ConnectWarmupWarningModal";
import { BoundElsewhereCard } from "@/components/accounts/BoundElsewhereCard";
import { useConnectWithWarning } from "@/lib/hooks/useConnectWithWarning";
import {
  isPfmManaged,
  normalisePlatform,
  resolvePlatformLabel,
  parseBoundElsewhere,
  parseBoundElsewhereFromQuery,
  CONNECT_PHASE2_MAX_ATTEMPTS,
  CONNECT_POLL_INTERVAL_MS,
  CONNECT_POPUP_CLOSED_GRACE_MS,
  CONNECT_SPINNER_CAP_MS,
  CONNECT_STABLE_COUNT_TARGET,
  CONNECT_STABLE_ZERO_TARGET,
  connectTimeoutMessage,
  feedPollProgressPct,
  nextStableCount,
  nextStableZeroCount,
  reportConnectTimeout,
  shouldStopFeedPoll,
} from "@/lib/oauth-connect-helpers";
import {
  calcPay,
  composeCampaignTotal,
  viewsByPlatform,
  type ViewBonusTier,
  type CpmTier,
} from "@/lib/campaign-earnings";
import { motion, AnimatePresence } from "framer-motion";
import {
  ChevronLeft,
  ChevronDown,
  Instagram,
  CalendarClock,
  CheckCircle2,
  AlertOctagon,
  Clock,
  Video as VideoIcon,
  Plus,
  Trash2,
  DollarSign,
  Eye,
  Pencil,
  Check,
  X,
  RefreshCw,

  Hash,
  ImagePlus,
  Sparkles,
  Youtube,
} from "lucide-react";
import {
  AreaChart,
  Area,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ResponsiveContainer,
} from "recharts";
import { format, isBefore, isSameDay, startOfDay, startOfMonth, subDays } from "date-fns";
import { formatHandle } from "@/lib/platform-display";
import { formatCompactCount } from "@/lib/format-views";

type SortOption = "recent" | "upcoming" | "oldest";
type PlatformFilter = "ALL" | "instagram" | "tiktok";
type TimeRange = "7d" | "30d" | "90d";

// Scheduled Posts list is paginated client-side (campaign.scheduledPosts is
// already fully loaded with the campaign fetch — no separate limit/offset
// endpoint to page against).
const SCHEDULED_POSTS_PAGE_SIZE = 25;

interface PostTarget {
  id: string;
  connectedAccount: { platform: string; username: string };
  viewCount: number | null;
}

interface Post {
  id: string;
  description: string;
  status: string;
  scheduledAt: string;
  createdAt: string;
  video: { id?: string; filename: string; thumbnailUrl?: string };
  targets: PostTarget[];
  /** Server-derived brand-reviewer share link; null when not eligible.
   *  Optional so older cached payloads still typecheck. */
  reviewLink?: ReviewLinkSurface | null;
  /**
   * Task #129 — fields lib/posts/targetless-status.ts's mid-pipeline
   * exception needs (a live campaign, an Ultra script-drop, a written
   * script, a linked reference video, or a creativePhase moved off
   * NOT_STARTED). GET /api/campaigns/[id] already ships these as raw
   * ScheduledPost columns; optional so older cached payloads still typecheck.
   */
  campaignId?: string | null;
  creativePhase?: string;
  ultraScriptDroppedAt?: string | null;
  referenceVideoId?: string | null;
  script?: string | null;
  /**
   * Staff-sheet handoff marker. PostCard shows "In progress" off THIS field,
   * not off status — a handed-off row stays SCHEDULED until writeback — so the
   * pill is invisible unless the list ships it AND the page passes it down.
   * GET /api/campaigns/[id] ships it; guarded by
   * __tests__/design/campaign-list-handoff-pill.test.ts.
   */
  publishHandoff?: string | null;
}

interface ConnectedAccount {
  boostedFacebookCrosspost?: boolean | null;
  swelloFacebookLinked?: boolean | null;
  id: string;
  platform: string;
  username: string;
  platformUserId: string;
  // Drives which label an expired row shows (see AccountStatusIndicator /
  // lib/posts/needs-reauth.ts's reconnectBadgeLabel) — POST_FOR_ME reads
  // "Needs Reconnect", every direct provider reads "Token Expired". Already
  // selected + returned by app/api/campaigns/[id]/route.ts.
  provider: string;
  /**
   * Server-computed display marker for a PARTNER handle (the boosted rail's
   * token-less rows). Set in app/api/campaigns/[id]/route.ts from
   * `provider === "PARTNER"`; SAFETY still lives on the token server-side
   * (`hasApiRail`), which no browser payload may ever carry. Optional so a
   * stale/cached payload falls back to the provider string below rather than
   * putting a partner handle in the creator's own list.
   */
  partnerManaged?: boolean;
  tokenExpiresAt: string | null;
  tokenExpired?: boolean;
  /** Server-computed: this TikTok account is still on Post for Me's legacy
   * `tiktok` connection and has to be connected again. NOT a health signal —
   * see lib/providers/pfm-tiktok-business.ts. */
  needsTikTokBusinessReconnect?: boolean;
  cookieLinked: boolean;
  cookieExpired: boolean;
  cookieExpiresInDays: number | null;
  autoWarmup: boolean;
  createdAt: string;
}

interface Campaign {
  id: string;
  name: string;
  color: string | null;
  description: string | null;
  brandId: string | null;
  /**
   * Whether this replica is brand-SPONSORED (brand owns name/hashtags/daily/pay).
   * Server-computed from isBrandSponsoredCampaign — a COMMUNITY-org replica
   * carries a brandId but is creator-owned, so `false` there (its edit
   * affordances show). Absent on stale payloads → callers fall back to brandId.
   */
  brandSponsored?: boolean;
  brand?: {
    id: string;
    brandName: string | null;
    name: string | null;
    /** Sponsoring brand's theme JSON (raw — validated via parseBrandThemeColors). */
    brandColors?: unknown;
  } | null;
  /**
   * The campaign's OWN uploaded logo (Campaign.logo, set in the admin campaigns
   * editor), resolved server-side to a renderable URL. Preferred over
   * brandLogoUrl in the header so the admin-set campaign brand mark shows.
   * Null when none set / signing failed.
   */
  campaignLogoUrl?: string | null;
  /**
   * Sponsoring brand's uploaded logo, resolved server-side to a renderable URL
   * (signed storage URL or passthrough https). Shown beside the brand's
   * campaign in the creator-facing header. Null when no brand/logo.
   */
  brandLogoUrl?: string | null;
  /**
   * Owning org's display name (sponsoring brand, or — for community programs —
   * the community that owns the master). Used for the logo alt text and the
   * generated-monogram fallback. Null when unknown.
   */
  brandLogoName?: string | null;
  /** Set on replica rows (brand campaigns + community programs); null on self-serve. */
  masterCampaignId?: string | null;
  createdAt: string;
  /** Soft-archive (deactivate) timestamp; null = active. */
  archivedAt: string | null;
  /** Absent on stale payloads → treated as not boosted. */
  fulfilment?: "NORMAL" | "BOOSTED" | null;
  /** Deal-level Facebook cross-post setting for boosted Instagram posts (default ON). */
  boostedFacebookCrosspost: boolean;
  /**
   * PENDING BOOST — the creator chose Boosted and nothing has been charged.
   * Absent on stale payloads → treated as no pending boost. Read only through
   * `isBoostPending` / `isPartnerRailCampaign` (lib/plan/boosted-campaigns.ts),
   * never re-derived, and NEVER treated as "billed": `BOOSTED_CAMPAIGN_WHERE`
   * does not see it.
   */
  // ⛔ `boostRequestedAt` WAS DECLARED HERE AND WAS REMOVED 2026-08-31.
  // Nothing displays a pending boost any more (owner: *"what is pending
  // boost ... that shoudlnt be a thing"*); `isPartnerRailCampaign` reads
  // `fulfilment` alone. Re-declaring it here is how the false "Boosted"
  // badge comes back. Guarded by __tests__/boosted-label-reads-fulfilment.test.ts.
  paymentPerVideo: number | null;
  basePayMinViews: number;
  viewBonuses: ViewBonusTier[] | null;
  viewBonusMode: string;
  // CPM component (lib/pay-cpm.ts). Freely combinable with view bonuses
  // (owner 2026-07-22: mix and match — both, either, or none per campaign).
  cpmRate: number | null;
  cpmViewUnit: number;
  cpmCapViews: number | null;
  cpmTiers: CpmTier[] | null;
  // ADD = CPM pays on top of base pay; REPLACE = the higher of the two.
  cpmMode: string;
  // CPM starts counting after this many views (null/0 = first view).
  cpmMinViews: number | null;
  /**
   * How the CPM rate tiers read this creator's views. COMBINED_FLAT reprices
   * ALL views at the reached tier's rate retroactively, so it is editable
   * (Advanced CPM in the shared form) rather than a one-way door.
   */
  tierEvaluationMode?: string | null;
  /**
   * Stack 2: how a cross-platform video group's views feed pay math.
   * HIGHEST (default) = best platform's count; COMBINED = platforms sum.
   */
  viewAggregationMode?: string | null;
  /**
   * Stack 2 — per-campaign view-count freeze window in days (1-365).
   * null/absent = inherit the admin site-setting default.
   */
  viewFreezeDays?: number | null;
  /**
   * Stack 2 — fixed per-cycle retainer paid to every active roster member
   * regardless of views, including creators with zero posted videos. The real
   * payout path DOES read it: lib/pay-cycle-service computes
   * PayCycleEntry.retainerPay at cycle close, additively with video earnings.
   *
   * It is deliberately NOT folded into any earnings ESTIMATE on this page.
   * A retainer accrues per pay cycle and none of the estimate surfaces know how
   * many cycles have elapsed, so adding one cycle's worth to a lifetime total
   * produces a figure that is systematically N× low while looking
   * authoritative. It is rendered as its own per-cycle line instead; the
   * accrued truth lives in the ledger.
   */
  retainerEnabled?: boolean;
  /**
   * Retainer amount / cycle. Decimal on the server and NOT numeric-serialized
   * by the API (unlike paymentPerVideo), so it may arrive as a string — coerce
   * with Number() before any math. null/0 = the retainer lane is inactive.
   */
  retainerAmount?: number | string | null;
  /** One-time flat rate lane — paid ONCE per creator per campaign. Excluded
   *  from lifetime earnings estimates for the same reason as the retainer. */
  flatRateEnabled?: boolean;
  /**
   * Flat rate amount. Decimal on the server and NOT numeric-serialized by the
   * API, so it may arrive as a string — coerce with Number() before any math.
   * null/0 = the flat rate lane is inactive.
   */
  flatRateAmount?: number | string | null;
  defaultHashtags: string | null;
  notes: string | null;
  dailyVideos: number;
  // NOTE: no `budgetCap` field here (owner 2026-07-23: "budget cap is a
  // brand campaign type thing... budget cap is for brands"). It's an
  // ORG-only planning number, and the API now omits it from every response
  // this creator-facing page can ever receive — this page renders no
  // ownership case that would legitimately have it (see the ownership gate
  // in app/api/campaigns/[id]/route.ts). Never re-add it to this type
  // without also re-adding a render path, or a stale/cached payload that
  // somehow still carried a value would silently start rendering it again.
  /** Brand-set required platforms (owner request 2026-07-22). Absent on
   *  stale/cached payloads → treated as no requirement. */
  requiredPlatforms?: string[];
  connectedAccounts: ConnectedAccount[];
  /**
   * PAGINATED slice (server cap, `CAMPAIGN_SCHEDULED_POSTS_ROW_CAP`) — never
   * count stats off this. The server fills it ACTIONABLE-first (oldest/most
   * overdue first) precisely because this page then drops the finished
   * statuses below; see lib/campaigns/scheduled-post-window.ts.
   */
  scheduledPosts: Post[];
  /**
   * Actionable rows the server's window could NOT return. Optional so a
   * stale/cached payload from before 2026-08-02 reads as "nothing hidden"
   * rather than NaN.
   */
  scheduledPostsHidden?: number;
  /**
   * Whole-campaign count of really-scheduled posts, from the server's one
   * shared predicate. Optional so a stale/cached payload from before
   * 2026-08-02 falls back to the old client-side derivation instead of
   * rendering 0.
   */
  scheduledPostCount?: number;
  _count: { scheduledPosts: number; connectedAccounts: number };
}

interface CampaignVideoPost {
  id: string;
  platform: string;
  platformPostId: string;
  caption: string | null;
  mediaUrl: string | null;
  viewCount: number;
  likeCount: number;
  commentCount: number;
  postedAt: string;
  username: string;
}

interface CampaignVideo {
  id: string;
  posts: CampaignVideoPost[];
  totalViews: number;
  totalLikes: number;
  totalComments: number;
  caption: string | null;
  mediaUrl: string | null;
  postedAt: string | null;
}

const TikTokIcon = ({ className }: { className?: string }) => (
  <svg className={className} viewBox="0 0 448 512" fill="currentColor">
    <path d="M448,209.91a210.06,210.06,0,0,1-122.77-39.25V349.38A162.55,162.55,0,1,1,185,188.31V278.2a74.62,74.62,0,1,0,52.23,71.18V0l88,0a121.18,121.18,0,0,0,1.86,22.17h0A122.18,122.18,0,0,0,381,102.39a121.43,121.43,0,0,0,67,20.14Z" />
  </svg>
);

interface GraphEntry {
  date: string;
  status: string;
  views: number;
  platforms: string[];
  source: "scheduled" | "synced";
}

function buildChartData(entries: GraphEntry[], range: TimeRange, platform: PlatformFilter) {
  const days = range === "7d" ? 7 : range === "30d" ? 30 : 90;
  const now = new Date();
  return Array.from({ length: days }, (_, i) => {
    const day = subDays(now, days - 1 - i);
    let instagram = 0;
    let tiktok = 0;
    for (const entry of entries) {
      if (!isSameDay(new Date(entry.date), day)) continue;
      const platforms = entry.platforms ?? [];
      if (platforms.includes("instagram")) instagram++;
      if (platforms.includes("tiktok")) tiktok++;
      if (platforms.length === 0) instagram++;
    }
    if (platform === "instagram") tiktok = 0;
    if (platform === "tiktok") instagram = 0;
    return { date: format(day, "MMM d"), instagram, tiktok };
  });
}

function buildPlaceholderData() {
  return Array.from({ length: 30 }, (_, i) => ({
    date: format(subDays(new Date(), 29 - i), "MMM d"),
    instagram: Math.round(Math.sin(i / 4) * 1.5 + 2),
    tiktok: Math.round(Math.cos(i / 3.5) * 1.2 + 1.8),
  }));
}

function fmt(n: number) {
  return n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}
function fmtViews(n: number) {
  if (n < 1_000) return n.toLocaleString();
  // Unit ladder, carry rule and B tier live in formatCompactCount
  // (lib/format-views.ts). A private ladder here printed "1000.0K" for 999,950.
  return formatCompactCount(n);
}

export const CustomTooltip = ({ active, payload, label }: any) => {
  if (!active || !payload?.length) return null;
  return (
    <div className="bg-[var(--surface)] border border-themed rounded-xl p-3 text-sm overlay-shadow">
      <p className="text-themed-muted mb-2 text-xs">{label}</p>
      {payload.map((entry: any) => (
        <div key={entry.name} className="flex items-center gap-2">
          <div className="w-2 h-2 rounded-full" style={{ backgroundColor: entry.color }} />
          <span className="text-themed capitalize">{entry.name}</span>
          <span className="text-themed font-bold ml-1">{entry.value}</span>
        </div>
      ))}
    </div>
  );
};

/** Inline editable view count field */
function ViewCountInput({
  targetId,
  initial,
  onSave,
}: {
  targetId: string;
  initial: number | null;
  onSave: (targetId: string, value: number) => void;
}) {
  const [editing, setEditing] = useState(false);
  const [val, setVal] = useState(String(initial ?? ""));
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (editing) inputRef.current?.focus();
  }, [editing]);

  const commit = () => {
    const n = parseInt(val, 10);
    if (!isNaN(n) && n >= 0) onSave(targetId, n);
    setEditing(false);
  };

  if (editing) {
    return (
      <form
        onSubmit={(e) => { e.preventDefault(); commit(); }}
        className="flex items-center gap-1"
        onClick={(e) => e.stopPropagation()}
      >
        <input
          ref={inputRef}
          type="number"
          min="0"
          value={val}
          onChange={(e) => setVal(e.target.value)}
          className="w-20 bg-[var(--surface-hover)] border border-[var(--border-strong)] rounded-lg px-2 py-0.5 text-xs text-themed focus:outline-none focus:border-[var(--color-primary)]"
          onBlur={commit}
        />
        <button type="submit" className="text-[var(--color-success)] hover:text-[var(--color-success)]">
          <Check className="w-3.5 h-3.5" />
        </button>
        <button type="button" onClick={() => setEditing(false)} className="text-themed-dim hover:text-themed-muted">
          <X className="w-3.5 h-3.5" />
        </button>
      </form>
    );
  }

  return (
    <button
      onClick={(e) => { e.stopPropagation(); setEditing(true); }}
      className="flex items-center gap-1 text-xs text-themed-muted hover:text-themed transition-colors group"
      title="Click to update views"
    >
      <Eye className="w-3 h-3" />
      <span>{initial !== null ? fmtViews(initial) : "-"}</span>
      <Pencil className="w-2.5 h-2.5 opacity-0 group-hover:opacity-60 transition-opacity" />
    </button>
  );
}

/** Loading row shown in a platform section while an account connects. */
function ConnectingRow() {
  return (
    <div className="flex items-center gap-2 mb-2 py-2.5 px-3 rounded-xl surface-secondary border border-themed">
      <RippleLoader variant="inline" hideLabel color="current" label="Connecting" size={16} />
      <span className="text-sm text-themed-muted">Connecting account…</span>
    </div>
  );
}

/** Post-count line — switches to a loading bar while the feed scrapes. */
function PlatformPostCount({
  count,
  platformLabel,
  syncing,
  progressPct,
}: {
  count: number;
  platformLabel: string;
  syncing: boolean;
  /** Honest 0–100 fill from the poll's attempt fraction (feedPollProgressPct). */
  progressPct: number;
}) {
  if (syncing) {
    // Honest determinate bar: width tracks the real poll attempt fraction
    // instead of the old hardcoded w-1/2 pulse that jumped to half and stuck.
    const width = Math.max(0, Math.min(100, progressPct));
    return (
      <div className="mt-3">
        <div className="flex items-center justify-between text-xs text-themed-dim mb-1">
          <span>Syncing posts…</span>
          <span>{count} so far</span>
        </div>
        <div className="h-1 rounded-full bg-[var(--surface-hover)] overflow-hidden">
          <div
            className="h-full bg-[var(--color-primary)] rounded-full transition-[width] duration-500 ease-out"
            style={{ width: `${width}%` }}
          />
        </div>
      </div>
    );
  }
  return (
    <p className="text-xs text-themed-dim mt-3">
      {count} posts via {platformLabel}
    </p>
  );
}


// (removed: deriveBonusType — the lane-choice derivation the hand-rolled
// editor used. PayStructureForm derives each lane's on/off state from the
// values it is seeded with, so nothing here needs to compute it.)

export default function CampaignDetailPage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const toast = useToast();
  /**
   * WHICH SET OF ACCOUNTS THE DEAL PAGE IS SHOWING (owner, 2026-08-25:
   * *"for the ugc deal page, have a boosted and normal posting tab, when they
   * switch between itll show the different sets of accounts"*).
   *
   * "boosted" is the default and it is the RIGHT default: a boosted deal is
   * delivered by the partner, so the set the creator has business with first is
   * the partner's. A NORMAL deal never renders the toggle at all (owner:
   * *"nomral campagins can only post normally"*) and this value is then
   * ignored — `showPartnerAccountSet` below is false whatever it holds, so the
   * normal grid renders exactly as it always did.
   */
  /**
   * ⛳ `null` UNTIL THE CREATOR PICKS, so the DEFAULT can depend on the deal,
   * which is not known when this initialises. A boosted deal opens on its
   * partner-run accounts; a NORMAL deal opens on its OWN accounts and only
   * sees the boosted preview if it asks for it. ⛔ Defaulting every deal to
   * "boosted" put a normal deal's self-serve connect grid behind a tab it
   * never chose.
   */
  const [pickedRail, setPickedRail] = useState<AccountRail | null>(null);
  const [campaign, setCampaign] = useState<Campaign | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  // THREE states, never two. Any non-2xx used to `router.push("/campaigns")`,
  // so a 500 or a dropped connection was indistinguishable from "this deal was
  // deleted" — and because `fetchCampaign` also runs on the OAuth-connect
  // return, a blip ejected the creator out of the connect they were finishing.
  // A deal that really is gone (404) or not theirs (403) still routes away.
  const [loadError, setLoadError] = useState(false);
  const [platformFilter, setPlatformFilter] = useState<PlatformFilter>("ALL");
  const [sort, setSort] = useState<SortOption>("recent");
  const [postsPage, setPostsPage] = useState(1);
  // Changing the platform filter or sort re-derives the list from scratch —
  // stay on a stale page number (e.g. page 3 of a now-shorter list) instead
  // of silently resetting would show an empty page.
  useEffect(() => {
    setPostsPage(1);
  }, [platformFilter, sort]);
  const [timeRange, setTimeRange] = useState<TimeRange>("30d");
  const [chartPlatform, setChartPlatform] = useState<PlatformFilter>("ALL");
  const [graphEntries, setGraphEntries] = useState<GraphEntry[]>([]);
  const [disconnecting, setDisconnecting] = useState<string | null>(null);


  // Default hashtags
  const [editingName, setEditingName] = useState(false);
  const [draftName, setDraftName] = useState("");
  const [savingName, setSavingName] = useState(false);
  const [colorPickerOpen, setColorPickerOpen] = useState(false);
  const [savingColor, setSavingColor] = useState(false);
  const [savingLogo, setSavingLogo] = useState(false);
  const logoInputRef = useRef<HTMLInputElement>(null);
  const [editingHashtags, setEditingHashtags] = useState(false);
  const [draftHashtags, setDraftHashtags] = useState("");
  const [savingHashtags, setSavingHashtags] = useState(false);
  const [savingFacebookCrosspost, setSavingFacebookCrosspost] = useState(false);
  // "Posting Target" card — the per-day posting-target control. Formerly
  // "Budget & Target" (merged with a budget-cap planning number); the
  // budget-cap half was removed entirely for creator-side surfaces (owner
  // 2026-07-23: "budget cap is for brands... shouldn't appear on ... campaigns
  // you create yourself") — see app/api/campaigns/[id]/route.ts for the
  // server-side ownership gate this mirrors.
  const [editingBudgetTarget, setEditingBudgetTarget] = useState(false);
  const [draftDailyVideos, setDraftDailyVideos] = useState<number | string>(1);
  const [savingBudgetTarget, setSavingBudgetTarget] = useState(false);
  // hashtagsToast removed — using global toast instead

  // Synced videos (unified + standalone)
  const [campaignVideos, setCampaignVideos] = useState<CampaignVideo[]>([]);
  /** Resolved campaign-over-site freeze window from GET /videos. */
  const [effectiveViewFreezeDays, setEffectiveViewFreezeDays] = useState<
    number | null
  >(null);

  const applyVideosPayload = (vd: {
    videos?: CampaignVideo[];
    effectiveViewFreezeDays?: unknown;
  }) => {
    setCampaignVideos(vd.videos ?? []);
    if (
      typeof vd.effectiveViewFreezeDays === "number" &&
      Number.isFinite(vd.effectiveViewFreezeDays)
    ) {
      setEffectiveViewFreezeDays(vd.effectiveViewFreezeDays);
    }
  };

  // Section collapse
  const [postsOpen, setPostsOpen] = useState(true);
  const [videosOpen, setVideosOpen] = useState(true);

  // Reschedule failed posts
  const [reschedulePostId, setReschedulePostId] = useState<string | null>(null);
  const [rescheduleDate, setRescheduleDate] = useState("");
  const [rescheduling, setRescheduling] = useState(false);

  // View refresh
  const [refreshingViews, setRefreshingViews] = useState(false);
  // Bumped after Sync & Refresh lands so the INLINE matching panel reloads
  // its matched/unmatched/earnings data too - without this it shows stale
  // counts until the section is collapsed and reopened (Bugbot, PR #343).
  const [galleryRefreshToken, setGalleryRefreshToken] = useState(0);
  const [refreshesRemaining, setRefreshesRemaining] = useState<number>(1);
  const [maxRefreshes, setMaxRefreshes] = useState<number>(1);
  // Mirrors the API's `isAdmin` flag — admins bypass the daily refresh
  // cap entirely (User.adminRole === "ADMIN"). When true, we render
  // "unlimited" instead of "(remaining/cap)" and never disable the button
  // for hitting a quota.
  const [refreshIsAdmin, setRefreshIsAdmin] = useState<boolean>(false);

  // Revenue editing. The shared PayStructureForm owns EVERY pay draft now
  // (it snapshots `initial` on mount and is remounted by the `key` below when
  // the edit toggle flips), so this page keeps only the toggle + saving flag.
  // The ~10 draft* states that used to mirror the pay row here were read by
  // nothing but the removed handleSaveRevenue.
  const [editingRevenue, setEditingRevenue] = useState(false);
  const [savingRevenue, setSavingRevenue] = useState(false);

  // Plan status — used to gate Pro-only features
  const [isPro, setIsPro] = useState(false);

  useEffect(() => {
    fetch("/api/user/plan")
      .then((r) => r.ok ? r.json() : null)
      .then((data) => { setIsPro(data?.isPro || data?.trial?.isTrialing || false); })
      .catch(() => {});
  }, []);

  useEffect(() => {
    // Passive reconciliation on mount: pull any PFM connections that
    // landed on PFM's hosted success page but never got a row in our
    // DB. Do NOT pass campaignId/attach here — we don't want a refresh
    // to re-attach accounts the user has explicitly unlinked. Explicit
    // attach happens only in onOAuthComplete + focusHandler below.
    fetch("/api/accounts/sync-from-pfm", {
      method: "POST",
    })
      .then(async (r) => {
        if (!r.ok && r.status !== 503) {
          // Log non-OK responses (except 503 which is the admin/no-key
          // path) so debugging connection issues isn't blind.
          const body = await r.text().catch(() => "");
          console.warn(
            `[campaign] sync-from-pfm returned ${r.status}: ${body.slice(0, 200)}`,
          );
        } else if (r.ok) {
          const data = (await r.json().catch(() => null)) as
            | { total?: number; pfmCount?: number }
            | null;
          if (data && data.pfmCount === 0) {
            console.info(
              "[campaign] sync-from-pfm: PFM has no accounts tagged with this user — connect via /campaigns/[id] hasn't been completed yet, or external_id wasn't set.",
            );
          }
        }
        return fetchCampaign();
      })
      .catch((err) => {
        console.warn("[campaign] sync-from-pfm threw:", err);
        return fetchCampaign();
      });
    // Always still fetch — sync-from-pfm runs in parallel and may take
    // a beat; fetchCampaign() below covers the admin path immediately.
    fetchCampaign();
  }, [id]);

  // Mobile redirect return: when the connect runs as a full-page redirect
  // (mobile, where popups don't work), the callback lands the browser back
  // on /campaigns/[id]?success=<platform> (or ?error=<reason>). There's no
  // popup, so postMessage/storage/focus never fire — read the query param
  // here instead. Kick the same post-connect polling loop the popup path
  // uses (guarded by pollingActiveRef) so the account + its posts appear,
  // then strip the param so a refresh doesn't re-toast / re-poll. Runs once
  // on mount via window.location (the page doesn't otherwise need
  // useSearchParams, which would force a Suspense boundary).
  useEffect(() => {
    if (typeof window === "undefined") return;
    const params = new URLSearchParams(window.location.search);
    const success = params.get("success");
    const errorReason = params.get("error");
    if (!success && !errorReason) return;

    if (errorReason) {
      const reasonText: Record<string, string> = {
        instagram_denied: "you cancelled the authorization",
        instagram_failed: "the token exchange failed, please try again",
        session_expired: "your session expired during login, please try again",
        invalid_state: "the OAuth session was invalid, please retry",
        youtube_denied: "you cancelled the authorization",
        youtube_failed: "the token exchange failed, please try again",
        youtube_no_channel: "no YouTube channel was found for that Google account",
        post_for_me_failed: "the connection failed, please try again",
      };
      const explanation = reasonText[errorReason] ?? errorReason;
      toast.error(`Connection failed: ${explanation}`);
    } else if (success) {
      const platform = normalisePlatform(success);
      if (platform) {
        // Mobile full-page-redirect return: the callback threaded any
        // "couldn't attach" outcome as allow-listed be_* query params (there
        // was no opener to postMessage). Seed it through the SAME normalizer
        // the trusted API path uses (forged params are dropped/normalized,
        // the name is only ever rendered as inert text). A seeded slot_occupied
        // is one-shot — the row is already orphaned server-side — so DON'T run
        // the poll (it would re-derive nothing and just spin); the card renders
        // straight from state.
        const seeded = parseBoundElsewhereFromQuery(params).find(
          (b) => b.platform.toUpperCase() === platform.toUpperCase(),
        );
        if (seeded) {
          const P = platform.toUpperCase() as
            | "INSTAGRAM"
            | "TIKTOK"
            | "YOUTUBE"
            | "FACEBOOK";
          setBoundElsewhere((prev) => ({
            ...prev,
            [P]: {
              campaignName: seeded.campaignName ?? "another UGC deal",
              reason: seeded.reason ?? "bound_elsewhere",
            },
          }));
        } else {
          void runConnectPolling(platform);
        }
      }
    }

    // Strip the query param without a navigation so a manual refresh doesn't
    // re-fire this.
    window.history.replaceState({}, "", `/campaigns/${id}`);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);

  // Track whether an OAuth popup is in-flight so we can re-fetch on focus
  const oauthPendingRef = useRef(false);
  // Platform the user is currently connecting (set on Connect click) — the
  // focus fallback uses it since it doesn't get a platform from an event.
  const pendingPlatformRef = useRef<
    "instagram" | "tiktok" | "youtube" | "facebook" | null
  >(null);
  // Guards the post-connect polling loop against concurrent runs (the
  // message + storage + focus signals can all fire for one connect).
  const pollingActiveRef = useRef(false);

  // Codex CRITICAL 2: track every timer spawned by `startConnect` so we
  // can clear them on unmount + after a successful polling finish.
  // Without this the popup-closed watcher interval + the 90s spinner-cap
  // setTimeout keep firing on a navigated-away component → setState on
  // unmounted warnings + a slow leak per click.
  const connectTimersRef = useRef<{
    interval: number | null;
    timeouts: number[];
  }>({ interval: null, timeouts: [] });
  const clearConnectTimers = useCallback(() => {
    const { interval, timeouts } = connectTimersRef.current;
    if (interval !== null) window.clearInterval(interval);
    for (const t of timeouts) window.clearTimeout(t);
    connectTimersRef.current = { interval: null, timeouts: [] };
  }, []);
  useEffect(() => () => clearConnectTimers(), [clearConnectTimers]);

  // Connect-flow UI state: which platform is mid-connect (spinner),
  // mid-post-sync (loading bar on the post counter), or whether the
  // cross-platform matching pass is running after the feed scrape.
  const [connectingPlatform, setConnectingPlatform] = useState<
    "INSTAGRAM" | "TIKTOK" | "YOUTUBE" | "FACEBOOK" | null
  >(null);
  const [syncingPlatform, setSyncingPlatform] = useState<
    "INSTAGRAM" | "TIKTOK" | "YOUTUBE" | "FACEBOOK" | null
  >(null);
  // Attempt index of the in-flight feed-scrape poll (phase 2), so the syncing
  // bar can show honest progress (attempt / max) instead of a stuck half-fill.
  const [syncAttempt, setSyncAttempt] = useState(0);
  const [matchingActive, setMatchingActive] = useState(false);
  // Platform → the outcome of the last connect attempt that couldn't attach
  // (either actively bound to ANOTHER campaign, or reactivated orphaned
  // because this campaign's platform slot is already occupied), set when a
  // connect attempt's sync-from-pfm poll reports it (R1: this card used to
  // stay silent — see components/accounts/BoundElsewhereCard.tsx, which both
  // this page and the wizard's StepAccounts render for the same outcome).
  //
  // C1 (round 2): each platform block below renders this card gated ONLY on
  // `connectingPlatform !== P` — deliberately NOT on
  // `<platform>Accounts.length === 0`. The header "Connect" button stays
  // live even when a platform already has an account (connecting a SECOND
  // account for later reassignment via the Accounts page is a supported
  // workflow, same as the wizard's "Connect another <platform>" button), so
  // a bound_elsewhere/slot_occupied outcome from THAT attempt must render
  // regardless of whether an existing account is already linked — otherwise
  // this state is set and nothing ever shows it, the exact silent no-op this
  // card exists to prevent. We chose "surface independent of the gate" over
  // "suppress the header Connect button when occupied" because suppressing
  // it would block the legitimate multi-account-then-reassign flow.
  const [boundElsewhere, setBoundElsewhere] = useState<
    Partial<
      Record<
        "INSTAGRAM" | "TIKTOK" | "YOUTUBE" | "FACEBOOK",
        { readonly campaignName: string; readonly reason: "bound_elsewhere" | "slot_occupied" }
      >
    >
  >({});

  // Begin a Connect button's OAuth popup, recording the platform so the
  // focus-fallback knows what was being connected. Spinner is set
  // synchronously here (not inside runConnectPolling) so the UI reacts
  // immediately to the click — the polling loop only fires after the
  // OAuth callback signal arrives, which can be 10s+ later.
  //
  // RAW connect action — not wired to buttons directly. Every Connect /
  // Reconnect button calls `startConnect` below, which gates this behind the
  // warmed-up-account warning modal (shown on every connect-initiation).
  const runConnect = (
    platform: "instagram" | "tiktok" | "youtube" | "facebook",
  ) => {
    oauthPendingRef.current = true;
    pendingPlatformRef.current = platform;
    const P0 = platform.toUpperCase() as
      | "INSTAGRAM"
      | "TIKTOK"
      | "YOUTUBE"
      | "FACEBOOK";
    setConnectingPlatform(P0);
    // A fresh attempt supersedes any prior "already connected elsewhere"
    // state for this platform.
    setBoundElsewhere((prev) => {
      if (!(P0 in prev)) return prev;
      const next = { ...prev };
      delete next[P0];
      return next;
    });

    const launch = launchOAuthWithPopupFallback(
      `/api/oauth/${platform}?campaignId=${id}`,
    );

    // Mobile path — OR a desktop popup that the browser BLOCKED (window.open →
    // null), which launchOAuthWithPopupFallback converts into the same same-tab
    // redirect: a full-page redirect to the OAuth route is underway and this
    // page is about to unmount. No opener to watch, no spinner to cap. The user
    // returns to /campaigns/[id]?success=<platform> (or the be_* params) after
    // the callback, where the redirect-return mount effect reads it + kicks
    // runConnectPolling so the account + its posts surface.
    if (launch.mode === "redirect") return;

    const popup = launch.window;

    // Watchdog 1: if the popup closes and no signal arrives within 2s,
    // force runConnectPolling. Covers PFM's hosted success page + COOP
    // headers, where postMessage / localStorage / focus never fire on
    // the opener tab.
    if (popup) {
      const iv = window.setInterval(() => {
        let closed = false;
        try { closed = popup.closed; } catch { closed = false; }
        if (!closed) return;
        window.clearInterval(iv);
        const t = window.setTimeout(() => {
          if (!pollingActiveRef.current && oauthPendingRef.current) {
            oauthPendingRef.current = false;
            void runConnectPolling(platform);
          }
        }, CONNECT_POPUP_CLOSED_GRACE_MS);
        connectTimersRef.current.timeouts.push(t);
      }, 1000);
      connectTimersRef.current.interval = iv;
      // Safety: stop watching after 10 min even if popup never closes.
      const safety = window.setTimeout(() => window.clearInterval(iv), 10 * 60 * 1000);
      connectTimersRef.current.timeouts.push(safety);
    }

    // Watchdog 2: hard cap on the spinner so a stuck flow doesn't trap
    // the user. If polling hasn't started by 90s, clear loading state — and
    // SAY SO. This branch used to be silent, so the panel simply reverted to
    // "Connect" with no account and no explanation. The copy is deliberately
    // non-committal: at 90s an abandoned connect and a successful one whose
    // opener was severed by COOP are indistinguishable from here, so it must
    // not claim failure. "Refresh" resolves both — the mount-time
    // sync-from-pfm re-fetch surfaces an account that did connect.
    //
    // ...but ONLY when the attempt is not visibly still in flight. A user 90s
    // into the PFM interstitial + Meta login + reCAPTCHA + 2FA is mid-consent,
    // not abandoned; firing here would show a red error for a connect that is
    // about to succeed AND count a live popup in the `connect_timeout` metric.
    // Leaving `oauthPendingRef` set is load-bearing: watchdog 1 above needs it
    // to force the poll when the popup finally closes. Strict check (mirrors
    // JoinStepConnect's R5-NEW-1): a severed/throwing/null handle is NOT
    // "provably open" and falls through to clear, so the cap still backstops a
    // COOP-severed popup.
    const cap = window.setTimeout(() => {
      if (isPopupDefinitelyOpen(popup)) return;
      if (!pollingActiveRef.current) {
        setConnectingPlatform(null);
        oauthPendingRef.current = false;
        reportConnectTimeout(platform);
        toast.error(connectTimeoutMessage(platform));
      }
    }, CONNECT_SPINNER_CAP_MS);
    connectTimersRef.current.timeouts.push(cap);
  };

  // Gate every connect-initiation behind the warmed-up-account warning.
  // `startConnect` opens the warning; only "I understand — continue" runs
  // `runConnect` (the OAuth popup). Every Connect/Reconnect button on this
  // page already calls `startConnect`, so all are gated automatically.
  const { requestConnect: startConnect, modalProps: connectWarningProps } =
    useConnectWithWarning(runConnect);

  // Poll after a connect completes: reconcile the PFM account, then keep
  // refetching campaign data while its feed scrapes and cross-platform
  // matching runs — so the account, its posts, and the matched videos
  // all appear WITHOUT a manual page refresh. The flow surfaces four
  // live states: connecting → connected → syncing → matching → done.
  //
  // For non-PFM platforms (YouTube) the account is persisted directly via
  // Prisma in the OAuth callback, so we skip the PFM reconcile + scrape +
  // matching phases — running them would leave the spinner hanging for
  // up to ~110s on a path that can never produce a result.
  const runConnectPolling = async (platformRaw: string) => {
    const P = platformRaw.toUpperCase() as
      | "INSTAGRAM"
      | "TIKTOK"
      | "YOUTUBE"
      | "FACEBOOK";
    if (
      P !== "INSTAGRAM" &&
      P !== "TIKTOK" &&
      P !== "YOUTUBE" &&
      P !== "FACEBOOK"
    ) {
      return;
    }
    if (pollingActiveRef.current) return;
    pollingActiveRef.current = true;
    setConnectingPlatform(P);
    // `isPfmManaged` gates the long phase-2 (scrape) + phase-3 (matching)
    // polling. It does NOT gate the sync-from-pfm reconcile in phase 1 —
    // PFM routes YouTube too for USER/ADMIN (only REVIEWER takes the
    // direct Google OAuth path), so a freshly-connected YouTube account
    // for an ADMIN user requires the same reconcile call as IG/TikTok.
    // sync-from-pfm is idempotent + a no-op for accounts PFM doesn't
    // know about, so it's safe to call regardless of platform.
    const isPfm = isPfmManaged(P);
    try {
      // Phase 1 — connect: reconcile via PFM + look for the account row.
      // Call sync-from-pfm on every attempt regardless of platform; for
      // non-PFM (YOUTUBE_DIRECT reviewer flow) the endpoint just no-ops.
      // 6 attempts × 3s = ~18s ceiling — enough for PFM to surface a
      // YouTube channel via its hosted OAuth.
      // Facebook Page ingestion in PFM lags IG/TikTok (Page-token exchange +
      // Page metadata), so a genuinely-successful Page can be absent from PFM's
      // list at ~15s and land via the webhook a few seconds later. Give FB a
      // longer window and only declare "no account" at the very end, so a
      // slightly-late-but-successful Page connect resolves to success instead
      // of a bogus "Couldn't link a Facebook Page" (owner 2026-07-02).
      const maxAttempts = P === "FACEBOOK" ? 10 : 6;
      const earlyBreakAt = P === "FACEBOOK" ? maxAttempts - 1 : 4;
      let found = false;
      // R1: set when sync-from-pfm reports the account actively bound to
      // ANOTHER campaign (BoundElsewhereOutcome) — takes precedence over the
      // wrong-platform error below and stops the loop immediately. Previously
      // this response field was read only by the wizard's StepAccounts; the
      // campaign-detail connect card ignored it entirely and stayed on "No
      // <platform> accounts linked" forever with zero explanation.
      let boundElsewhereHit = false;
      // PFM's answer to "did the platform you clicked actually come back?".
      // false ⇒ a wrong-platform connect (e.g. clicked TikTok but a Google/
      // YouTube account was signed into the browser, so PFM linked YouTube) —
      // we warn instead of claiming success. null until the first response.
      let requestedPlatformPresent: boolean | null = null;
      for (let i = 0; i < maxAttempts && !found; i++) {
        const syncRes = await fetch(
          `/api/accounts/sync-from-pfm?campaignId=${encodeURIComponent(
            id,
          )}&attach=true&platform=${P.toLowerCase()}`,
          { method: "POST" },
        ).catch(() => null);
        if (syncRes && syncRes.ok) {
          const body = await syncRes.json().catch(() => null);
          if (body && typeof body.requestedPlatformPresent === "boolean") {
            requestedPlatformPresent = body.requestedPlatformPresent;
          }
          const be = parseBoundElsewhere(body).find(
            (b) => b.platform.toUpperCase() === P,
          );
          if (be) {
            boundElsewhereHit = true;
            setBoundElsewhere((prev) => ({
              ...prev,
              [P]: {
                campaignName: be.campaignName ?? "another UGC deal",
                reason: be.reason ?? "bound_elsewhere",
              },
            }));
            break;
          }
        }
        const data = await fetchCampaign();
        found = !!data?.connectedAccounts?.some(
          (a) => a.platform.toUpperCase() === P,
        );
        // Wrong-platform / no-account connect: PFM reports no account on the
        // clicked platform. Don't TRUST that early — PFM's /social-accounts list
        // is eventually-consistent right after a fresh connect, AND the reliable
        // bind now happens via the PFM webhook (oauth-pfm-pending-attach), which
        // can land a few seconds after the popup closes. Breaking at i>=2 (~6s)
        // surfaced a false "no <platform> account linked" error while the webhook
        // was still in flight. Hold out almost the full window (i>=4, ~15s) so a
        // slightly-late account resolves to success instead of a bogus error.
        if (!found && requestedPlatformPresent === false && i >= earlyBreakAt)
          break;
        if (!found) await new Promise((r) => setTimeout(r, 3000));
      }
      setConnectingPlatform(null);
      if (found) {
        toast.success(`${resolvePlatformLabel(P)} connected!`);
      } else if (boundElsewhereHit) {
        // The connect card now renders an explicit "already connected to
        // <campaign>" state (BoundElsewhereCard) — no toast needed, and
        // definitely no wrong-account error below (the platform DID come
        // back from PFM, it's just already claimed elsewhere).
        return;
      } else {
        // Only show the wrong-account error when PFM positively reported no
        // account on the clicked platform. If the platform IS present but the
        // row hasn't surfaced yet (slow sync), stay quiet — the account will
        // appear on the next reconcile rather than show a false error.
        if (requestedPlatformPresent === false) {
          if (P === "FACEBOOK") {
            // Facebook only links a PAGE you admin — personal-profile posting
            // was removed from the Graph API in 2018. The generic "wrong
            // browser account" tip alone sends people in circles, so lead with
            // the Page requirement (the #1 real cause). Skip the hard error when
            // a Page is already linked to this campaign (a re-connect that
            // raced) — that reads as a scary failure on a working setup. The
            // persistent empty-state card below carries the full step-by-step.
            if (facebookAccounts.length === 0) {
              toast.error(
                "Couldn't link a Facebook Page. Facebook only posts through a Page you admin. Open Connect in a private/incognito window, sign in as the Page admin, tick the Page, and turn ON every permission on Meta's screen.",
              );
            }
          } else {
            const label = resolvePlatformLabel(P);
            toast.error(
              `You clicked ${label}, but no ${label} account was linked. Post for Me uses whatever account is signed into this browser. Sign out or use a private/incognito window, then connect again.`,
            );
          }
        }
        return;
      }

      // Skip phase 2/3 for platforms that don't go through the PFM scrape
      // + cross-platform matching pipeline. Account is present → done.
      if (!isPfm) return;

      // Phase 2 — sync: posts scrape in the background. Poll until the
      // synced-video count stops climbing (data-driven, not a fixed
      // timer) so the loader clears as soon as the feed is in.
      setSyncingPlatform(P);
      setSyncAttempt(0);
      let stableCount = 0;
      let stableZeroCount = 0;
      let prevVideoCount = -1;
      for (let i = 0; ; i++) {
        await new Promise((r) => setTimeout(r, CONNECT_POLL_INTERVAL_MS));
        await fetchCampaign();
        const res = await fetch(`/api/campaigns/${id}/videos`, {
          cache: "no-store",
        }).catch(() => null);
        const count =
          res && res.ok
            ? ((await res.json().catch(() => null))?.videos?.length ?? 0)
            : 0;
        stableCount = nextStableCount({
          count,
          prevCount: prevVideoCount,
          stableCount,
        });
        stableZeroCount = nextStableZeroCount({
          count,
          prevCount: prevVideoCount,
          stableZeroCount,
        });
        prevVideoCount = count;
        setSyncAttempt(i + 1);
        // Stop when the scrape settles (two equal non-zero counts), when a
        // zero-post account confirms two zeros (valid final state — clears
        // at ~9s instead of burning the full 60s budget), or at the attempt
        // cap. The cap guarantees termination even if the count flaps forever.
        if (
          shouldStopFeedPoll({
            attempt: i + 1,
            maxAttempts: CONNECT_PHASE2_MAX_ATTEMPTS,
            stableCount,
            stableTarget: CONNECT_STABLE_COUNT_TARGET,
            stableZeroCount,
            stableZeroTarget: CONNECT_STABLE_ZERO_TARGET,
          })
        ) {
          break;
        }
      }
      // Fill the bar to 100% on completion (incl. the stable-zero early exit)
      // before it unmounts, so the progress reads as finished, never stuck.
      setSyncAttempt(CONNECT_PHASE2_MAX_ATTEMPTS);
      setSyncingPlatform(null);

      // Phase 3 — matching: cross-platform grouping runs server-side
      // after the scrape. Poll the videos endpoint until a unified
      // (multi-post) group appears, or give up after ~45s. A single
      // connected platform can never match — skip straight to done.
      // Read platforms from a fresh fetch, not the (possibly stale)
      // `campaign` closure captured when this function was defined.
      const fresh = await fetchCampaign();
      const accountPlatforms = new Set(
        (fresh?.connectedAccounts ?? []).map((a) =>
          a.platform.toUpperCase(),
        ),
      );
      if (accountPlatforms.size >= 2) {
        setMatchingActive(true);
        for (let i = 0; i < 15; i++) {
          await new Promise((r) => setTimeout(r, 3000));
          const res = await fetch(`/api/campaigns/${id}/videos`, {
            cache: "no-store",
          }).catch(() => null);
          if (res && res.ok) {
            const vids = (await res.json().catch(() => null))?.videos as
              | CampaignVideo[]
              | undefined;
            // A matched video has 2+ posts grouped under one card.
            if (vids?.some((v) => (v.posts?.length ?? 0) >= 2)) {
              await fetchCampaign();
              break;
            }
          }
        }
        setMatchingActive(false);
      }
    } finally {
      setConnectingPlatform(null);
      setSyncingPlatform(null);
      setMatchingActive(false);
      pollingActiveRef.current = false;
      // Codex CRITICAL 2: once polling concludes (success or failure)
      // the watchdog timers from startConnect are obsolete — clear them
      // so they don't leak per click.
      clearConnectTimers();
    }
  };

  // Listen for OAuth popup completion and refresh campaign data
  useEffect(() => {
    const onOAuthComplete = (
      signal: { platform?: unknown; boundElsewhere?: unknown } | null | undefined,
    ) => {
      const platformRaw = signal?.platform;
      // Resolve to a REAL platform before doing anything else. The PFM hosted
      // callback historically sent the provider name ("post-for-me"), which
      // normalises to null — runConnectPolling() then hit its platform guard
      // and no-op'd, so the spinner hung forever AND nothing refetched (the
      // root cause of the stuck-connect bug). Fall back to the platform the
      // user actually clicked Connect for (pendingPlatformRef) so a bad/legacy
      // signal payload can never strand the spinner again.
      const platform =
        normalisePlatform(platformRaw as string | null | undefined) ??
        pendingPlatformRef.current;
      if (!platform) {
        console.warn(
          "[oauth] unknown platform value from OAuth callback:",
          platformRaw,
        );
        // Clear loading state rather than no-op — a hung spinner is worse than
        // a missed auto-refresh (the user can still reload).
        setConnectingPlatform(null);
        oauthPendingRef.current = false;
        return;
      }
      oauthPendingRef.current = false;
      const P = platform.toUpperCase() as
        | "INSTAGRAM"
        | "TIKTOK"
        | "YOUTUBE"
        | "FACEBOOK";
      // The authoritative server-side reconcile ran INSIDE the OAuth callback
      // and threaded any "couldn't attach" outcome onto this signal. Seed it
      // (through the trusted normalizer — never raw) instead of polling: the
      // slot_occupied outcome is one-shot (the row was orphaned server-side),
      // so a poll would re-derive nothing and just spin. Resolve the spinner
      // and clear the connect watchdogs so the seeded state can't be undone by
      // the 90s cap or the popup-closed poller (SPINNER_CAP_MS / watchPopup).
      const seeded = signal
        ? parseBoundElsewhere(signal).find((b) => b.platform.toUpperCase() === P)
        : undefined;
      if (seeded) {
        setBoundElsewhere((prev) => ({
          ...prev,
          [P]: {
            campaignName: seeded.campaignName ?? "another UGC deal",
            reason: seeded.reason ?? "bound_elsewhere",
          },
        }));
        setConnectingPlatform(null);
        clearConnectTimers();
        return;
      }
      // Don't claim success here — the OAuth popup only tells us the user
      // FINISHED the flow, not WHICH account/platform came back. runConnect-
      // Polling reconciles, then shows "connected!" only if the platform you
      // clicked actually linked, or a wrong-account warning if it didn't. (A
      // premature toast here was the false "TikTok connected!" the user saw
      // even when PFM linked their YouTube channel instead.)
      void runConnectPolling(platform);
    };

    const messageHandler = (e: MessageEvent) => {
      if (e.origin !== window.location.origin) return;
      if (e.data?.type === "oauth_complete" && e.data?.success) {
        onOAuthComplete(e.data);
      }
    };

    // Fallback: listen for localStorage signal (window.opener can break
    // after cross-origin OAuth redirects through Instagram/TikTok/Google)
    const storageHandler = (e: StorageEvent) => {
      if (e.key !== "oauth_signal" || !e.newValue) return;
      try {
        const data = JSON.parse(e.newValue);
        if (data.type === "oauth_complete" && data.success) {
          onOAuthComplete(data);
        }
      } catch {}
      localStorage.removeItem("oauth_signal");
    };

    // Ultimate fallback: when the user returns to this tab after an OAuth
    // popup, run the same poll. Works even if postMessage and localStorage
    // signals both fail (COOP headers, popup blockers) — and covers PFM's
    // hosted success page, where those signals never fire.
    const startPendingPoll = () => {
      if (oauthPendingRef.current && !pollingActiveRef.current) {
        oauthPendingRef.current = false;
        const platform = pendingPlatformRef.current;
        if (platform) void runConnectPolling(platform);
      }
    };
    const focusHandler = () => startPendingPoll();
    // visibilitychange is the most reliable "returned to this tab" signal —
    // it fires when the OAuth popup closes / the user switches back even when
    // window `focus` doesn't, and covers PFM's hosted (COOP) redirect where
    // postMessage + storage never reach the opener. Without it the spinner can
    // hang until a manual refresh.
    const visibilityHandler = () => {
      if (document.visibilityState === "visible") startPendingPoll();
    };

    window.addEventListener("message", messageHandler);
    window.addEventListener("storage", storageHandler);
    window.addEventListener("focus", focusHandler);
    document.addEventListener("visibilitychange", visibilityHandler);
    return () => {
      window.removeEventListener("message", messageHandler);
      window.removeEventListener("storage", storageHandler);
      window.removeEventListener("focus", focusHandler);
      document.removeEventListener("visibilitychange", visibilityHandler);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Safety net: once the connecting account actually appears in the campaign
  // data — via the polling loop, a visibility re-fetch, or any other fetch —
  // the blocking "Connecting account…" spinner must clear, no matter which
  // OAuth signal (or watchdog) delivered it. This guarantees the spinner can't
  // linger once the account is present, which is the symptom users hit when
  // PFM's hosted redirect drops the postMessage/storage signal.
  useEffect(() => {
    if (!connectingPlatform) return;
    const present = (campaign?.connectedAccounts ?? []).some(
      (a) => a.platform.toUpperCase() === connectingPlatform,
    );
    if (present) setConnectingPlatform(null);
  }, [campaign, connectingPlatform]);

  // Returns the fresh campaign object (or null) so callers — notably the
  // post-connect polling loop — can inspect connectedAccounts without
  // waiting on a React state flush.
  const fetchCampaign = async (): Promise<Campaign | null> => {
    try {
      const [campaignRes, refreshRes, videosRes, graphRes] = await Promise.all([
        fetch(`/api/campaigns/${id}`, { cache: "no-store" }),
        fetch(`/api/campaigns/${id}/refresh-views`, { cache: "no-store" }),
        fetch(`/api/campaigns/${id}/videos`, { cache: "no-store" }),
        fetch(`/api/posts/graph-data?campaignId=${id}`, { cache: "no-store" }),
      ]);
      let campaignData: Campaign | null = null;
      if (campaignRes.ok) {
        const data = await campaignRes.json();
        campaignData = data;
        setCampaign(data);
        setLoadError(false);
        // Pay drafts are no longer mirrored here — PayStructureForm seeds
        // itself from `campaign` and is remounted on edit-toggle.
        setDraftHashtags(data.defaultHashtags ?? "");
        setDraftDailyVideos(data.dailyVideos ?? 1);
      } else if (campaignRes.status === 404 || campaignRes.status === 403) {
        // GONE, or never theirs. The list page is the right place to land.
        router.push("/campaigns");
      } else {
        // Anything else is OUR failure, not a missing deal. Keep the creator
        // where they are: a re-read after a mutation or an OAuth return keeps
        // the page it already has and says so in a toast; a first read with
        // nothing to fall back on gets the retry screen below.
        setLoadError(true);
        if (campaign) {
          toast.error("Couldn't refresh this UGC deal. Showing the last load.");
        }
      }
      if (refreshRes.ok) {
        const rd = await refreshRes.json();
        // Floor at 0 — admins (cap bypass) can have refreshesUsed > cap,
        // which would otherwise produce a negative "remaining" and disable
        // the button. Defensive even though the API also floors.
        setRefreshesRemaining(Math.max(0, Number(rd.refreshesRemaining ?? 0)));
        setMaxRefreshes(rd.maxRefreshes);
        setRefreshIsAdmin(Boolean(rd.isAdmin));
      }
      if (videosRes.ok) {
        const vd = await videosRes.json();
        applyVideosPayload(vd);
      }
      if (graphRes.ok) {
        const gd = await graphRes.json();
        if (Array.isArray(gd)) setGraphEntries(gd);
      }
      return campaignData;
    } catch (err) {
      console.error(err);
      return null;
    } finally {
      setIsLoading(false);
    }
  };

  // ─── Deactivate / reactivate (soft-archive) ──────────────────────────────────
  const [togglingActive, setTogglingActive] = useState(false);

  const handleDeactivate = async () => {
    if (!campaign || togglingActive) return;
    if (
      !window.confirm(
        "Deactivate this UGC deal? It stops adding new daily planner rows and is hidden from your active surfaces. Your earnings and past posts are kept, and you can reactivate it anytime.",
      )
    )
      return;
    setTogglingActive(true);
    try {
      const res = await fetch(`/api/campaigns/${id}/archive`, { method: "POST" });
      if (!res.ok) {
        const d = await res.json().catch(() => ({}));
        toast.error(d.error ?? "Could not deactivate the UGC deal.");
        return;
      }
      toast.success("UGC Deal deactivated.");
      await fetchCampaign();
    } catch {
      toast.error("Could not deactivate the UGC deal.");
    } finally {
      setTogglingActive(false);
    }
  };

  const handleReactivate = async () => {
    if (!campaign || togglingActive) return;
    setTogglingActive(true);
    try {
      const res = await fetch(`/api/campaigns/${id}/archive`, {
        method: "DELETE",
      });
      if (!res.ok) {
        const d = await res.json().catch(() => ({}));
        // 409 carries the plan-cap message ("upgrade or archive another first").
        toast.error(d.error ?? "Could not reactivate the UGC deal.");
        return;
      }
      toast.success("UGC Deal reactivated.");
      await fetchCampaign();
    } catch {
      toast.error("Could not reactivate the UGC deal.");
    } finally {
      setTogglingActive(false);
    }
  };

  const handleReschedule = async () => {
    if (!reschedulePostId || !rescheduleDate) return;
    setRescheduling(true);
    try {
      const res = await fetch(`/api/posts/${reschedulePostId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          scheduledAt: new Date(rescheduleDate).toISOString(),
        }),
      });
      if (res.ok) {
        setReschedulePostId(null);
        toast.success("Post rescheduled");
        fetchCampaign();
      } else {
        const d = await res.json().catch(() => ({}));
        toast.error(d.error || "Failed to reschedule post");
      }
    } catch {
      toast.error("Failed to reschedule post");
    } finally {
      setRescheduling(false);
    }
  };

  const handleSaveName = async () => {
    const next = draftName.trim();
    if (!next) {
      toast.error("UGC Deal name can't be empty");
      return;
    }
    if (next === campaign?.name) {
      setEditingName(false);
      return;
    }
    setSavingName(true);
    try {
      const res = await fetch(`/api/campaigns/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: next }),
      });
      const data = await res.json();
      if (res.ok) {
        setCampaign((prev) => (prev ? { ...prev, name: data.name } : prev));
        setEditingName(false);
        toast.success("UGC Deal renamed");
      } else {
        const msg = typeof data.error === "string" ? data.error : "Failed to rename UGC deal";
        toast.error(msg);
      }
    } catch {
      toast.error("Network error: could not rename UGC deal");
    } finally {
      setSavingName(false);
    }
  };

  const handleSaveColor = async (nextColor: string) => {
    if (nextColor === campaign?.color) {
      setColorPickerOpen(false);
      return;
    }
    setSavingColor(true);
    try {
      const res = await fetch(`/api/campaigns/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ color: nextColor }),
      });
      const data = await res.json();
      if (res.ok) {
        setCampaign((prev) => (prev ? { ...prev, color: data.color } : prev));
        setColorPickerOpen(false);
        toast.success("UGC Deal color updated");
      } else {
        const msg = typeof data.error === "string" ? data.error : "Failed to update color";
        toast.error(msg);
      }
    } catch {
      toast.error("Network error: could not update color");
    } finally {
      setSavingColor(false);
    }
  };

  /**
   * Custom campaign image. Reuses the SAME server-side multipart upload as the
   * brand logo (POST /api/brand/logo): the browser posts the file to our own
   * route and the route streams the buffer to storage. The presign flow used by
   * portfolio uploads would need a browser PUT straight at the bucket, which
   * this origin's CORS policy does not allow.
   *
   * The image never replaces the campaign COLOR — the color stays stored and
   * keeps driving the card edge, planner dot and composer picker. Removing the
   * image falls straight back to the colored mark.
   */
  const MAX_LOGO_BYTES = 5 * 1024 * 1024;
  const handleUploadLogo = async (file: File) => {
    // Client-side pre-check so the common mistakes fail instantly and locally;
    // the route re-validates both, so this is convenience, not the boundary.
    if (!["image/jpeg", "image/png", "image/webp"].includes(file.type)) {
      toast.error("Choose a JPEG, PNG or WebP image");
      return;
    }
    if (file.size > MAX_LOGO_BYTES) {
      toast.error("Image must be under 5 MB");
      return;
    }
    setSavingLogo(true);
    try {
      const body = new FormData();
      body.append("file", file);
      const res = await fetch(`/api/campaigns/${id}/logo`, { method: "POST", body });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast.error(typeof data.error === "string" ? data.error : "Could not upload the image");
        return;
      }
      setCampaign((prev) => (prev ? { ...prev, campaignLogoUrl: data.logoUrl } : prev));
      setColorPickerOpen(false);
      toast.success("UGC Deal image updated");
    } catch {
      toast.error("Network error: could not upload the image");
    } finally {
      setSavingLogo(false);
    }
  };

  const handleRemoveLogo = async () => {
    setSavingLogo(true);
    try {
      const res = await fetch(`/api/campaigns/${id}/logo`, { method: "DELETE" });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        toast.error(typeof data.error === "string" ? data.error : "Could not remove the image");
        return;
      }
      setCampaign((prev) => (prev ? { ...prev, campaignLogoUrl: null } : prev));
      setColorPickerOpen(false);
      toast.success("UGC Deal image removed");
    } catch {
      toast.error("Network error: could not remove the image");
    } finally {
      setSavingLogo(false);
    }
  };

  // Not optimistic: the switch keeps the saved value until the server answers.
  // A refusal (the 403 under admin view-as included) is toasted, never silently undone.
  const handleToggleFacebookCrosspost = async (next: boolean) => {
    if (savingFacebookCrosspost) return;
    setSavingFacebookCrosspost(true);
    try {
      const res = await fetch(`/api/campaigns/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ boostedFacebookCrosspost: next }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && typeof data.boostedFacebookCrosspost === "boolean") {
        const saved: boolean = data.boostedFacebookCrosspost;
        const fresh: Array<{ id: string; boostedFacebookCrosspost?: boolean | null; swelloFacebookLinked?: boolean | null }> =
          Array.isArray(data.connectedAccounts) ? data.connectedAccounts : [];
        setCampaign((prev) => prev ? {
          ...prev,
          boostedFacebookCrosspost: saved,
          connectedAccounts: prev.connectedAccounts.map((a) => {
            const r = fresh.find((x) => x.id === a.id);
            return r ? { ...a, boostedFacebookCrosspost: r.boostedFacebookCrosspost, swelloFacebookLinked: r.swelloFacebookLinked } : a;
          }),
        } : prev);
      } else {
        toast.error(typeof data.error === "string" ? data.error : "Could not save Facebook cross-posting. Try again.");
      }
    } catch {
      toast.error("Could not save Facebook cross-posting. Try again.");
    } finally {
      setSavingFacebookCrosspost(false);
    }
  };

  const handleSaveHashtags = async () => {
    setSavingHashtags(true);
    try {
      const res = await fetch(`/api/campaigns/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ defaultHashtags: draftHashtags.trim() || null }),
      });
      const data = await res.json();
      if (res.ok) {
        setCampaign((prev) => prev ? { ...prev, defaultHashtags: data.defaultHashtags } : prev);
        setEditingHashtags(false);
        toast.success("Default hashtags & @mentions saved");
      } else {
        const msg = typeof data.error === "string" ? data.error : "Failed to save hashtags";
        toast.error(msg);
      }
    } catch {
      toast.error("Network error: could not save hashtags");
    } finally {
      setSavingHashtags(false);
    }
  };

  const handleSaveBudgetTarget = async () => {
    setSavingBudgetTarget(true);
    try {
      // No budgetCap in the payload — this page never exposes a budget-cap
      // control (owner 2026-07-23 widening #981: creator-side surfaces never
      // show or set it). The server strips a stray budgetCap key anyway for
      // every creator-owned row, but there's no reason to send one.
      const res = await fetch(`/api/campaigns/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          dailyVideos: Number(draftDailyVideos) || 1,
        }),
      });
      const data = await res.json();
      if (res.ok) {
        setCampaign((prev) =>
          prev ? { ...prev, dailyVideos: data.dailyVideos } : prev,
        );
        setEditingBudgetTarget(false);
        toast.success("Posting target saved");
      } else {
        toast.error(data.error || "Failed to save posting target");
      }
    } catch {
      toast.error("Failed to save posting target");
    } finally {
      setSavingBudgetTarget(false);
    }
  };

  const handleRefreshViews = async () => {
    // Admins ignore the remaining-count gate — their cap is effectively
    // unlimited and the count can sit at 0 after the API floors it.
    if (refreshingViews || (!refreshIsAdmin && refreshesRemaining <= 0)) return;
    setRefreshingViews(true);
    try {
      const res = await fetch(`/api/campaigns/${id}/refresh-views`, { method: "POST" });
      const data = await res.json();
      if (!res.ok) {
        toast.error(data.error ?? "Refresh failed");
        return;
      }
      // Floor at 0 — admin's used count can exceed the cap.
      const remaining = Math.max(0, Number(data.refreshesRemaining ?? 0));
      setRefreshesRemaining(remaining);
      if (data.maxRefreshes) setMaxRefreshes(data.maxRefreshes);
      if (typeof data.isAdmin === "boolean") setRefreshIsAdmin(data.isAdmin);
      const errors = data.syncErrors?.length > 0 ? ` (${data.syncErrors.join(", ")})` : "";
      const remainingMsg = data.isAdmin
        ? "unlimited refreshes (admin)"
        : `${remaining} refresh${remaining !== 1 ? "es" : ""} remaining`;
      toast.success(`Synced ${data.synced} videos${errors}. ${remainingMsg}`);

      // Re-fetch videos after a delay to allow matching job to complete,
      // and nudge the inline gallery panel to silently reload the same way.
      setTimeout(async () => {
        const videosRes = await fetch(`/api/campaigns/${id}/videos`);
        if (videosRes.ok) {
          const vd = await videosRes.json();
          applyVideosPayload(vd);
        }
        setGalleryRefreshToken((t) => t + 1);
      }, 5000);
    } finally {
      setRefreshingViews(false);
    }
  };

  const handleDisconnect = async (accountId: string) => {
    if (!confirm("Unlink this account from the UGC deal? The account will remain in your database for easy re-linking.")) return;
    setDisconnecting(accountId);
    try {
      const res = await fetch(`/api/campaigns/${campaign!.id}/accounts/${accountId}`, { method: "DELETE" });
      if (res.ok) {
        setCampaign((prev) =>
          prev ? { ...prev, connectedAccounts: prev.connectedAccounts.filter((a) => a.id !== accountId), _count: { ...prev._count, connectedAccounts: prev._count.connectedAccounts - 1 } } : prev
        );
        toast.success("Account unlinked");
      } else {
        const d = await res.json().catch(() => ({}));
        toast.error(d.error || "Failed to unlink account");
      }
    } catch {
      toast.error("Failed to unlink account");
    } finally {
      setDisconnecting(null);
    }
  };

  // (removed: handleToggleAutoWarmup — the auto-warmup feature is disabled and
  // its per-account toggle UI was removed. The /api/accounts/[id]/auto-warmup
  // route stays intact server-side; restore this handler alongside the toggle.)

  // (removed: handleSaveRevenue — the hand-rolled revenue save this page used
  // before the shared PayStructureForm swap. It had no caller left once the
  // form's own handlePayFormSubmit took over, and the ~10 draft* states it was
  // the sole reader of went with it.)

  // Save handler for the shared PayStructureForm (the swapped-in editor). The
  // form hands us a ready PATCH body (base pay, bonus/CPM lanes incl. the
  // Advanced CPM settings, Stack 2 counting rules + retainer); we PATCH
  // /api/campaigns/[id] and reconcile client state from the echoed row.
  //
  // Every field below is assigned DIRECTLY from the response. The response is
  // the full updated row, so a field the server stripped (a brand-sponsored
  // replica) echoes back its unchanged persisted value — there is nothing for
  // a `?? prev` fallback to protect. What such a fallback DOES do is treat a
  // legitimately persisted `null` as "absent" and restore the stale prior
  // value: clearing viewFreezeDays or retainerAmount saved correctly, then
  // reverted in the UI, and because the form remounts (`key=` below) seeded
  // from that stale value, the NEXT save wrote the old number back. For the
  // retainer that is a money seam — the row sits at
  // (retainerEnabled: true, retainerAmount: null), which
  // `activeRetainerAmount` (lib/pay-cycle-service.ts) reads as the lane being
  // OFF, so the UI claimed "Retainer ON, $500" while the engine paid $0.
  const handlePayFormSubmit = async (body: Record<string, unknown>) => {
    if (!campaign) return;
    setSavingRevenue(true);
    try {
      const res = await fetch(`/api/campaigns/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      if (res.ok) {
        const updated = await res.json();
        setCampaign((prev) =>
          prev
            ? {
                ...prev,
                paymentPerVideo: updated.paymentPerVideo,
                basePayMinViews: updated.basePayMinViews,
                viewBonuses: updated.viewBonuses,
                viewBonusMode: updated.viewBonusMode,
                cpmRate: updated.cpmRate,
                cpmViewUnit: updated.cpmViewUnit,
                cpmCapViews: updated.cpmCapViews,
                cpmTiers: updated.cpmTiers,
                cpmMode: updated.cpmMode,
                cpmMinViews: updated.cpmMinViews,
                tierEvaluationMode: updated.tierEvaluationMode,
                viewAggregationMode: updated.viewAggregationMode,
                viewFreezeDays: updated.viewFreezeDays,
                retainerEnabled: updated.retainerEnabled,
                retainerAmount: updated.retainerAmount,
                flatRateEnabled: updated.flatRateEnabled,
                flatRateAmount: updated.flatRateAmount,
              }
            : prev,
        );
        setEditingRevenue(false);
        toast.success("Revenue settings saved");
      } else {
        const d = await res.json().catch(() => ({}));
        console.error("[Revenue Save] API error:", res.status, d);
        toast.error(
          typeof d.error === "string"
            ? d.error
            : JSON.stringify(d.error) || "Failed to save revenue settings",
        );
      }
    } catch (err) {
      console.error("[Revenue Save] Exception:", err);
      toast.error("Failed to save revenue settings");
    } finally {
      setSavingRevenue(false);
    }
  };


  // Revenue calculations — must be before early returns to satisfy Rules of Hooks
  const payPerVideo = campaign?.paymentPerVideo ?? 0;
  const bonusTiers = (campaign?.viewBonuses ?? []) as ViewBonusTier[];
  const bonusMode = campaign?.viewBonusMode === "ADD" ? "ADD" : "REPLACE";
  const cpmRateVal = campaign?.cpmRate ?? null;
  const cpmViewUnitVal = campaign?.cpmViewUnit ?? 1000;
  const cpmCapViewsVal = campaign?.cpmCapViews ?? null;
  const cpmTiersVal = useMemo(
    () => (campaign?.cpmTiers ?? []) as CpmTier[],
    [campaign?.cpmTiers],
  );
  const cpmModeVal = campaign?.cpmMode === "REPLACE" ? "REPLACE" : "ADD";
  const cpmMinViewsVal = campaign?.cpmMinViews ?? null;
  const hasCpm =
    (cpmRateVal !== null && cpmRateVal > 0) || cpmTiersVal.length > 0;
  const revenueByVideo = useMemo(() => {
    return campaignVideos.map((video) => {
      // Sum views per platform across all members (Instagram / TikTok /
      // YouTube). calcPay tier-matches on the best single-platform total by
      // default (viewAggregationMode HIGHEST); under COMBINED (stack 2) the
      // platform totals sum — either way every connected platform must be
      // represented here.
      const perPlatformViews = Object.values(viewsByPlatform(video.posts));
      const { pay, tier, cpmPay, lanes } = calcPay(
        perPlatformViews,
        payPerVideo,
        bonusTiers,
        bonusMode,
        campaign?.basePayMinViews ?? 0,
        {
          cpmRate: cpmRateVal,
          cpmViewUnit: cpmViewUnitVal,
          cpmCapViews: cpmCapViewsVal,
          cpmTiers: cpmTiersVal,
          cpmMode: cpmModeVal,
          cpmMinViews: cpmMinViewsVal,
        },
        { viewAggregationMode: campaign?.viewAggregationMode ?? null },
      );
      return { video, perPlatformViews, totalViews: video.totalViews, pay, total: pay, tier, cpmPay, lanes };
    });
    // basePayMinViews must be a dependency — calcPay gates base pay on it, so
    // a campaign rate edit that changes the view minimum has to recompute.
  }, [campaignVideos, payPerVideo, bonusTiers, bonusMode, campaign?.basePayMinViews, cpmRateVal, cpmViewUnitVal, cpmCapViewsVal, cpmTiersVal, cpmModeVal, cpmMinViewsVal, campaign?.viewAggregationMode]);

  // Both the banner's visibility AND the exposure its dismissal baselines
  // against come from one pass — see deal-view-window-dismiss.ts.
  //
  // ONE resolved window feeds BOTH the banner and the per-row "Views final"
  // tag in the Posted Videos gallery, so the page-level warning and the rows
  // can never disagree about which videos have stopped counting.
  const resolvedViewFreezeDays = useMemo(() => {
    if (!campaign) return null;
    return (
      effectiveViewFreezeDays ??
      resolveViewFreezeDays(campaign.viewFreezeDays, null)
    );
  }, [campaign, effectiveViewFreezeDays]);
  const viewWindowRisk = useMemo(() => {
    if (!campaign || resolvedViewFreezeDays == null) {
      return { atRiskPosts: 0, atRiskViews: 0 };
    }
    return dealViewWindowRisk({
      posts: campaignVideos.flatMap((video) => video.posts),
      dealCreatedAt: campaign.createdAt,
      freezeDays: resolvedViewFreezeDays,
    });
  }, [campaign, campaignVideos, resolvedViewFreezeDays]);
  const showViewWindowBanner = viewWindowRisk.atRiskPosts > 0;
  // Retainer (Stack 2): the campaign's fixed PER-PAY-CYCLE amount, paid to
  // every active roster member regardless of views. retainerAmount arrives as
  // a Decimal (may be a string) and is inactive unless enabled AND > 0 —
  // coerce before the finite/positive guard.
  //
  // It is deliberately NOT added to any earnings total on this page. The
  // engine (lib/pay-cycle-service.ts) applies this amount once per CYCLE, so
  // the accrued figure is `amount × elapsed cycles the creator was a member
  // for` — a number this page cannot derive: it has no PayCycle rows, cycles
  // exist only once a brand actually creates them, membership is brand-scoped
  // while cycles are campaign-scoped, and the amount itself can change
  // between cycles (the truthful history lives in PayCycleEntry.retainerPay).
  // Adding it ONCE to a LIFETIME total made "Total Earned" systematically low
  // by a factor that grows every cycle — worse than omitting it, because it
  // looks authoritative. It is surfaced as its own clearly-labelled per-cycle
  // line in the breakdown instead (see "Retainer" below), which is true
  // regardless of how many cycles have run.
  const retainerPerCycle = (() => {
    if (!campaign?.retainerEnabled) return 0;
    const n = Number(campaign?.retainerAmount);
    return Number.isFinite(n) && n > 0 ? n : 0;
  })();
  // Campaign totals compose the cpmMode ONCE on lane sums — summing the
  // per-video composed `total` would overstate REPLACE deals (sum of maxes
  // >= max of sums; Bugbot, PR #341). Row-level `total` stays a per-video
  // estimate, so under REPLACE the rows intentionally don't sum to this.
  // Video pay only — see retainerPerCycle above. Because the retainer is in
  // NO scope now, the day/month/lifetime scopes are consistent with each
  // other (it used to appear in lifetime and vanish on the other two).
  const grandTotal = composeCampaignTotal(revenueByVideo, cpmModeVal);

  // Earnings scope toggle on the Total Earnings card. Defaults to
  // "month" — matches the finance page's default and what most users
  // want at-a-glance (current pay cycle). Day / month / lifetime.
  // A video's full pay counts toward a scope when any of its posts
  // went live on/after the scope's cutoff.
  const [earningsScope, setEarningsScope] = useState<EarningsScope>(
    "month",
  );
  const dayCutoff = useMemo(() => startOfDay(new Date()).getTime(), []);
  const monthCutoff = useMemo(() => startOfMonth(new Date()).getTime(), []);
  const totalForCutoff = useCallback(
    (cutoff: number): number =>
      composeCampaignTotal(
        revenueByVideo.filter((r) =>
          r.video.posts.some((p) => {
            const t = new Date(p.postedAt).getTime();
            return !isNaN(t) && t >= cutoff;
          }),
        ),
        cpmModeVal,
      ),
    [revenueByVideo, cpmModeVal],
  );
  const grandTotalThisMonth = useMemo(
    () => totalForCutoff(monthCutoff),
    [totalForCutoff, monthCutoff],
  );
  // NOTE: no cap-usage indicator here — the budget-cap sub-section (value +
  // usage bar + explainer) was removed entirely from this creator-facing
  // page (owner 2026-07-23: budget cap is an org-side-only planning number).
  const grandTotalToday = useMemo(
    () => totalForCutoff(dayCutoff),
    [totalForCutoff, dayCutoff],
  );
  const displayedEarnings =
    earningsScope === "day"
      ? grandTotalToday
      : earningsScope === "month"
        ? grandTotalThisMonth
        : grandTotal;

  // Group videos by tier for the earnings breakdown summary. The CPM
  // component is its OWN line (cpmTotal) — tier/base subtotals show only the
  // base/bonus contribution (pay − cpmPay) so the rows still sum to the total.
  const tierSummary = useMemo(() => {
    const baseTierVideos = revenueByVideo.filter((r) => !r.tier);
    const sortedTiers = [...bonusTiers].sort((a, b) => a.views - b.views);
    const tiers = sortedTiers.map((t) => {
      const videos = revenueByVideo.filter((r) => r.tier && r.tier.views === t.views);
      return { tier: t, count: videos.length, subtotal: videos.reduce((s, v) => s + (v.pay - v.cpmPay), 0) };
    });
    return {
      base: { count: baseTierVideos.length, subtotal: baseTierVideos.reduce((s, v) => s + (v.pay - v.cpmPay), 0) },
      tiers,
      cpmTotal: revenueByVideo.reduce((s, v) => s + v.cpmPay, 0),
    };
  }, [revenueByVideo, bonusTiers]);

  if (isLoading) {
    return (
      <div className="relative flex h-[50vh] items-center justify-center">
        <RippleLoader variant="drop" className="absolute" />
      </div>
    );
  }

  if (!campaign) {
    return (
      <div className="flex min-h-[50vh] flex-col items-center justify-center gap-3 px-6 text-center">
        <h1 className="text-xl font-semibold text-themed">
          {loadError
            ? "We couldn't load this UGC deal"
            : "This UGC deal is unavailable"}
        </h1>
        <p className="max-w-md text-sm text-themed-muted">
          {loadError
            ? "Nothing has been deleted. This page just could not read it. Your posts, earnings and connected accounts are untouched."
            : "Taking you back to your UGC deals."}
        </p>
        <div className="flex items-center gap-3">
          <button
            onClick={() => void fetchCampaign()}
            className="rounded-lg bg-[var(--color-primary)] px-4 py-2 text-sm font-medium text-[var(--color-primary-foreground)] hover:bg-[var(--color-primary-hover)]"
          >
            Try again
          </button>
          <button
            onClick={() => router.push("/campaigns")}
            className="text-sm text-[var(--link)] hover:text-[var(--color-primary)] transition-colors"
          >
            Back to UGC deals
          </button>
        </div>
      </div>
    );
  }

  const posts = campaign.scheduledPosts;
  const hasPosts = posts.length > 0;

  // Published = unique videos across all connected platforms (deduplicated via thumbnail matching)
  const publishedCount = campaignVideos.length;
  // `posts` is the server's `take: 20` slice, so deriving the STAT TILE from it
  // capped the tile at 20 — production 2026-08-02 showed "20" on campaigns with
  // 67 and 70 actually scheduled. Stats count the whole campaign; only the list
  // below is paginated. Falls back to the old derivation for a cached payload
  // that predates `scheduledPostCount`.
  const scheduledCount = campaign.scheduledPostCount ?? posts.filter((p) => p.status === "SCHEDULED").length;
  const failedCount = posts.filter((p) => p.status === "FAILED").length;

  // ─── THE TWO ACCOUNT SETS OF A UGC DEAL ───────────────────────────────────
  // A BOOSTED deal now carries both (owner 2026-08-25): the partner's handles,
  // which an admin binds and the creator may not touch, and the creator's OWN
  // OAuth accounts, which post through the platform APIs for free. They are
  // told apart by the server-computed `partnerManaged` marker.
  //
  // ⚠️ THE SELF-SERVE GRID READS `normalAccounts`, NOT EVERY ACCOUNT. Before
  // the split it read the whole list, so on a boosted deal a partner handle
  // would have appeared in the creator's own grid — with a Disconnect button
  // the server refuses (`refuseAdminControlledCampaignWrite`).
  const isPartnerAccount = (a: ConnectedAccount) =>
    a.partnerManaged ?? a.provider === "PARTNER";
  const partnerAccounts = campaign.connectedAccounts.filter(isPartnerAccount);
  const normalAccounts = campaign.connectedAccounts.filter(
    (a) => !isPartnerAccount(a),
  );
  // ⛳ `fulfilment` AND NOTHING ELSE (owner 2026-08-31: *"voice cursor is a
  // boosted campaign what do you mean pending"*). This used to also pass
  // `boostRequestedAt`, which is how this page showed a BOOSTED badge for a
  // deal the database said was NORMAL.
  const isPartnerRailDeal = isPartnerRailCampaign({
    fulfilment: campaign.fulfilment,
  });
  const accountRail: AccountRail =
    pickedRail ?? (isPartnerRailDeal ? "boosted" : "normal");
  const showPartnerAccountSet = isPartnerRailDeal && accountRail === "boosted";
  const instagramAccounts = normalAccounts.filter((a) => a.platform.toLowerCase() === "instagram");
  const tiktokAccounts = normalAccounts.filter((a) => a.platform.toLowerCase() === "tiktok");
  const youtubeAccounts = normalAccounts.filter((a) => a.platform.toLowerCase() === "youtube");
  const facebookAccounts = normalAccounts.filter((a) => a.platform.toLowerCase() === "facebook");

  // "Finished" posts leave the Scheduled Posts list once they're done —
  // published content shows in the per-platform sections below; cancelled /
  // rejected are dead. SCHEDULED / PUBLISHING / FAILED (needs retry) stay
  // visible and actionable.
  //
  // The status list used to be a literal HERE and nowhere else, so the server
  // had no idea which rows this page was about to throw away — it spent its
  // whole 20-row budget on the most RECENT posts while this filter kept the
  // most ACTIONABLE ones, and an overdue post (oldest scheduledAt) was the
  // first row cut. Both sides now read one exported list.
  const filteredPosts = posts.filter((post) => {
    if (isFinishedCampaignPostStatus(post.status)) return false;
    if (platformFilter === "ALL") return true;
    return post.targets.some((t) => t.connectedAccount.platform.toLowerCase() === platformFilter);
  });
  // Actionable rows the server could not fit in its window. Rendered beside the
  // count badge so a display limit is never mistaken for the total.
  const hiddenPostCount = Math.max(0, campaign.scheduledPostsHidden ?? 0);

  const sortedPosts = [...filteredPosts].sort((a, b) => {
    if (sort === "upcoming") {
      const aS = a.status === "SCHEDULED" ? 0 : 1;
      const bS = b.status === "SCHEDULED" ? 0 : 1;
      if (aS !== bS) return aS - bS;
      return new Date(a.scheduledAt).getTime() - new Date(b.scheduledAt).getTime();
    }
    if (sort === "oldest") return new Date(a.scheduledAt).getTime() - new Date(b.scheduledAt).getTime();
    return new Date(b.scheduledAt).getTime() - new Date(a.scheduledAt).getTime();
  });

  // 5-per-page client-side slice — the count badge below still reads
  // sortedPosts.length (the TOTAL), never pagedPosts.length.
  const postsPageCount = Math.max(1, Math.ceil(sortedPosts.length / SCHEDULED_POSTS_PAGE_SIZE));
  const pagedPosts = sortedPosts.slice(
    (postsPage - 1) * SCHEDULED_POSTS_PAGE_SIZE,
    postsPage * SCHEDULED_POSTS_PAGE_SIZE,
  );

  const hasGraphData = graphEntries.length > 0;
  const chartData = hasGraphData ? buildChartData(graphEntries, timeRange, chartPlatform) : (hasPosts ? buildChartData([], timeRange, chartPlatform) : buildPlaceholderData());
  const accentColor = campaign.color ?? DEFAULT_COLOR;
  // Readable text for the generated monogram fallback below (hardcoded
  // `text-white` was unreadable on a light DB-snapshot campaign color).
  const accentTextColor = readableForeground(accentColor);
  // Sponsoring brand's theme (brand campaigns only; null when the brand has no
  // usable theme → page renders exactly as before). Colors ONLY — the sidebar
  // keeps the RIPPLE logo, unlike the brand login experience.
  const brandTheme = campaign.brandId
    ? parseBrandThemeColors(campaign.brand?.brandColors)
    : null;

  // Program campaigns (sponsoring brand OR community program — both are replicas
  // with a master) render an org logo in the header; genuinely self-serve
  // campaigns (no brand, no master) keep the click-to-recolor accent swatch.
  const isProgramCampaign = !!(campaign.brandId || campaign.masterCampaignId);
  // Whether the brand-controlled fields (name/hashtags/daily/pay) are locked.
  // A brand-SPONSORED replica locks them; a COMMUNITY-org replica is creator-
  // owned so the joiner controls them (matches the PATCH strip + join wizard).
  // The server sends `brandSponsored`; fall back to brandId-presence (the old
  // behavior) when the field is absent so a stale payload still fails closed for
  // brand-linked rows.
  const brandControlled = campaign.brandSponsored ?? campaign.brandId != null;
  // Owning-org name for the logo alt text and the generated-monogram fallback.
  const headerOrgName =
    campaign.brandLogoName ?? campaign.brand?.brandName ?? campaign.name ?? "";
  // Prefer the campaign's OWN admin-set logo (Campaign.logo) over the sponsoring
  // brand's generic logo; fall back to the generated monogram when neither
  // resolves — so the header is never logo-less.
  const headerLogoUrl = campaign.campaignLogoUrl ?? campaign.brandLogoUrl ?? null;
  // 1–2 letter initials for the generated monogram shown when no logo resolves.
  const headerMonogram =
    headerOrgName
      .trim()
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 2)
      .map((w) => w.charAt(0))
      .join("")
      .toUpperCase() || "?";

  return (
    <div className="space-y-8 animate-in fade-in slide-in-from-bottom-4 duration-500">
      {/* Brand theme mount — scoped to this page's lifetime; unmounting on
          navigation restores the default Ripple styling. */}
      <BrandThemeStyle colors={brandTheme} />
      {/* Header */}
      <div>
        <Link href="/campaigns" className="inline-flex items-center gap-1.5 text-sm text-themed-dim hover:text-themed-muted transition-colors mb-4">
          <ChevronLeft className="w-4 h-4" />
          UGC Deals
        </Link>
        {/* <header>, not a bare div: the deactivate control is pinned to the
            PageHeader TITLE ROW, and the placement guard identifies that row by
            `h1.closest("header")`. Landmark semantics also match what this is. */}
        <header className="flex flex-wrap items-center justify-between gap-x-4 gap-y-3">
          <div className="flex items-center gap-4 min-w-0">
          {/* Color accent — click to recolor (self-serve campaigns only;
              brand campaigns own their color, stripped server-side). */}
          {isProgramCampaign ? (
            <div className="flex items-center gap-3">
              <div className="w-4 h-12 rounded-full shrink-0" style={{ backgroundColor: accentColor }} />
              {/* Owning org's logo beside the campaign title (creator-facing).
                  For sponsoring brands this is their uploaded logo; for
                  community programs it's the community org's logo (resolved
                  server-side via the master's owning org). When no logo
                  resolves, show a GENERATED monogram on the accent color so the
                  header is never logo-less. */}
              {/* ImageWithFallback, not a bare <img>: the old onError only
                  HID the broken image, leaving a 44px hole where the mark
                  should be. Now a dead URL falls back to the same generated
                  monogram a logo-less campaign gets. */}
              <ImageWithFallback
                src={headerLogoUrl}
                alt={`${headerOrgName || "Brand"} logo`}
                className="h-11 w-11 shrink-0 rounded-control object-contain ring-1 ring-[var(--glass-border)]"
                fallback={
                  <div
                    className="flex h-11 w-11 shrink-0 items-center justify-center rounded-control text-lg font-bold ring-1 ring-[var(--glass-border)]"
                    style={{ backgroundColor: accentColor, color: accentTextColor }}
                    role="img"
                    aria-label={`${headerOrgName || "Program"} logo`}
                  >
                    {headerMonogram}
                  </div>
                }
              />
            </div>
          ) : (
            <div className="relative shrink-0">
              <button
                type="button"
                onClick={() => setColorPickerOpen((o) => !o)}
                className="relative block h-9 w-9 overflow-hidden rounded-lg border border-themed transition-transform hover:scale-105 focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-offset-[var(--background)] focus:ring-[var(--color-primary)]"
                title="Change UGC deal image or color"
                aria-label="Change UGC deal image or color"
              >
                {/* The uploaded image when there is one, the campaign COLOR
                    when there is not. ImageWithFallback, never a bare <img>:
                    a signed URL that has expired paints its alt text, and alt
                    text obeys neither border-radius nor object-fit. */}
                <ImageWithFallback
                  src={headerLogoUrl}
                  alt={`${campaign.name} image`}
                  className="h-full w-full object-cover"
                  fallback={
                    <span
                      className="block h-full w-full"
                      style={{ backgroundColor: accentColor }}
                    />
                  }
                />
              </button>
              {colorPickerOpen && (
                <>
                  {/* click-away */}
                  <div
                    className="fixed inset-0 z-10"
                    onClick={() => setColorPickerOpen(false)}
                  />
                  <div className="absolute left-0 top-11 z-20 w-56 rounded-xl glass-panel border border-themed p-3 overlay-shadow">
                    {/* The shared picker: drag, type a hex, or pick from the
                        default palette. This popover is where the palette
                        lived; it is now components/ui/ColorPicker.tsx and the
                        Creator status editor renders the same file, so the two
                        pickers cannot drift apart again. */}
                    <ColorPickerPanel
                      value={campaign.color ?? DEFAULT_COLOR}
                      onChange={(c) => handleSaveColor(c)}
                      disabled={savingColor}
                      idPrefix="campaign-color"
                      footer={
                        <>
                    {/* Image controls sit UNDER the swatches, not instead of
                        them: the color is data the rest of the product reads
                        (card edge, planner dot, composer picker), so it stays
                        editable whether or not an image is set. */}
                    <div className="mt-2 border-t border-themed pt-2 space-y-1">
                      <input
                        ref={logoInputRef}
                        type="file"
                        accept="image/jpeg,image/png,image/webp"
                        className="hidden"
                        onChange={(e) => {
                          const f = e.target.files?.[0];
                          // Reset so re-picking the SAME file still fires change.
                          e.target.value = "";
                          if (f) void handleUploadLogo(f);
                        }}
                      />
                      <button
                        type="button"
                        disabled={savingLogo}
                        onClick={() => logoInputRef.current?.click()}
                        className="flex w-full items-center gap-1.5 rounded-lg px-2 py-1.5 text-xs text-themed-muted hover:bg-[var(--surface-hover)] hover:text-themed transition-colors disabled:opacity-50"
                      >
                        {savingLogo ? (
                          <RippleLoader variant="inline" hideLabel color="current" label="Loading" size={12} />
                        ) : (
                          <ImagePlus className="h-3.5 w-3.5" />
                        )}
                        {headerLogoUrl ? "Replace image" : "Upload image"}
                      </button>
                      {headerLogoUrl && (
                        <button
                          type="button"
                          disabled={savingLogo}
                          onClick={() => void handleRemoveLogo()}
                          className="flex w-full items-center gap-1.5 rounded-lg px-2 py-1.5 text-xs text-themed-muted hover:bg-[var(--surface-hover)] hover:text-[var(--color-danger)] transition-colors disabled:opacity-50"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                          Remove image
                        </button>
                      )}
                      <p className="px-2 pt-0.5 text-[10px] text-themed-dim">JPEG, PNG or WebP. Max 5 MB.</p>
                    </div>
                        </>
                      }
                    />
                  </div>
                </>
              )}
            </div>
          )}
          <div className="min-w-0">
            {editingName ? (
              <div className="flex flex-wrap items-center gap-2">
                <input
                  type="text"
                  autoFocus
                  value={draftName}
                  maxLength={80}
                  onChange={(e) => setDraftName(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") void handleSaveName();
                    if (e.key === "Escape") setEditingName(false);
                  }}
                  className="text-2xl font-bold text-themed bg-[var(--surface-hover)] border border-themed focus:border-[var(--color-primary)] rounded-lg px-2 py-0.5 focus:outline-none transition-all"
                />
                <button
                  onClick={handleSaveName}
                  disabled={savingName}
                  className="flex items-center gap-1 text-xs text-[var(--link)] hover:text-[var(--color-primary)] border border-[color-mix(in_srgb,var(--color-primary)_30%,transparent)] hover:border-[color-mix(in_srgb,var(--color-primary)_52%,transparent)] rounded-lg px-3 py-1.5 transition-colors disabled:opacity-50"
                >
                  {savingName ? <RippleLoader variant="inline" hideLabel color="current" label="Loading" size={12} /> : <Check className="w-3 h-3" />}
                  Save
                </button>
                <button
                  onClick={() => setEditingName(false)}
                  className="text-xs text-themed-dim hover:text-themed-muted px-2 py-1 transition-colors"
                >
                  Cancel
                </button>
              </div>
            ) : (
              <div className="flex items-center gap-2">
                <h1 className="text-2xl font-bold text-themed">{campaign.name}</h1>
                {/* Brand-SPONSORED campaigns own their name (the brand PATCH
                    clobbers it), so only creator-owned campaigns (self-serve OR a
                    COMMUNITY-org replica) are renamable — matches the server's
                    isBrandSponsored strip in PATCH /api/campaigns/[id]. */}
                {!brandControlled && (
                  <button
                    onClick={() => {
                      setDraftName(campaign.name);
                      setEditingName(true);
                    }}
                    className="text-themed-dim hover:text-themed-muted transition-colors shrink-0"
                    title="Rename UGC deal"
                    aria-label="Rename UGC deal"
                  >
                    <Pencil className="w-4 h-4" />
                  </button>
                )}
              </div>
            )}
            {campaign.description && <p className="mt-1 text-themed-dim">{campaign.description}</p>}
          </div>
          </div>

          {/* Deal status — deactivate (soft-archive) / reactivate. A PAGE-level
              action, across from the deal name: it stops new planner rows and
              hides the deal from active surfaces, which has nothing to do with
              the pay structure it used to sit inside. */}
          <DealStatusControl
            archived={campaign?.archivedAt != null}
            busy={togglingActive}
            disabled={!campaign}
            onDeactivate={handleDeactivate}
            onReactivate={handleReactivate}
          />
        </header>
      </div>

      {/* Connect-bank prompt for PAID sponsored brand campaigns. Self-gated:
          it probes the payout-account endpoint which 404s while
          STRIPE_CONNECT_ENABLED is off, so it renders nothing + moves no money
          until the Connect flag is flipped. */}
      {campaign.brandId && payPerVideo > 0 && <CreatorPayoutPrompt />}

      {/* Persistent nudge for brand-required platforms not yet connected
          (owner request 2026-07-22). Renders nothing once everything required
          is connected, or when the campaign has no requirement. */}
      <RequiredPlatformsNudge
        requiredPlatforms={campaign.requiredPlatforms ?? []}
        connectedPlatforms={campaign.connectedAccounts.map((a) => a.platform)}
      />

      <DealViewWindowBanner
        visible={showViewWindowBanner}
        dealId={campaign.id}
        atRiskViews={viewWindowRisk.atRiskViews}
      />

      {/* Brand onboarding documents (only for brand campaigns) */}
      {campaign.brandId && <DocumentList campaignId={campaign.id} />}

      {/* Stats */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 items-stretch" data-tutorial="campaign-stats">
        {[
          { label: "Published", value: publishedCount, icon: CheckCircle2, color: "text-[var(--color-success)]", bg: "bg-[color-mix(in_srgb,var(--color-success)_14%,transparent)]" },
          { label: "Scheduled", value: scheduledCount, icon: CalendarClock, color: "text-themed", bg: "bg-[var(--surface-hover)]" },
          { label: "Failed", value: failedCount, icon: AlertOctagon, color: "text-[var(--color-danger)]", bg: "bg-[color-mix(in_srgb,var(--color-danger)_14%,transparent)]" },
          // Each entry above declares the tone the tile wears WHEN IT HAS
          // SOMETHING TO REPORT. `toneForValue` below decides whether it gets
          // to wear it — see the note there.
          {
            // Just "Earnings". The scope used to be spelled into the label
            // as well ("Earnings (This month)", "Total Earnings"), which
            // said the same thing as the pressed segment sitting 8px to its
            // right AND made the label too wide to share a line with the
            // toggle — so it wrapped, and the wrap is what stopped this tile
            // being a peer of the other three: its label sat 15px higher and
            // its value 15px lower than every sibling. The scope is still
            // stated, by the control that sets it.
            label: "Earnings",
            value: `$${fmt(displayedEarnings)}`,
            icon: DollarSign,
            color: "text-[var(--color-success)]",
            bg: "bg-[color-mix(in_srgb,var(--color-success)_14%,transparent)]",
            scopeToggle: true as const,
          },
        ].map((stat, i) => {
          const Icon = stat.icon;
          // ── Status colour marks the VALUE, not the category ──────────────
          // A campaign with nothing published showed a green tile; one with
          // zero failures showed a RED one. Painting the tone on the CATEGORY
          // means the red badge is always there, which teaches a creator to
          // stop reading red — the exact opposite of why red exists. A tile
          // with nothing to report is neutral, and earns its tone the moment
          // it has a non-zero value. The label still says what the tile is,
          // so nothing is carried by colour alone either way.
          const hasValue =
            typeof stat.value === "number"
              ? stat.value > 0
              : /[1-9]/.test(String(stat.value));
          const toneColor = hasValue ? stat.color : "text-themed-muted";
          const toneBg = hasValue ? stat.bg : "bg-[var(--surface-secondary)]";
          return (
            <motion.div key={stat.label} className="h-full" initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: i * 0.07 }}>
              {/* h-full: the grid row's default align-items:stretch already
                  stretches this motion.div (the actual grid item) to match
                  the tallest sibling, but the Card *inside* it is a plain
                  block div and won't fill that stretched height on its own
                  — h-full here (and on the Card below) is what makes all
                  four visible card borders line up instead of only the
                  invisible motion.div wrapper matching height while the
                  Earnings card (taller — it carries the period toggle)
                  visibly towers over its siblings. */}
              <Card className="flex items-start gap-3 p-4 min-w-0 h-full">
                <div className={`p-2 rounded-md ${toneBg} border border-themed shrink-0`}>
                  <Icon className={`w-4 h-4 ${toneColor}`} />
                </div>
                <div className="min-w-0 flex-1">
                  {/* The period toggle used to share the LABEL's line with
                      `flex-wrap` + `ml-auto` — the proven (#858) fix for the
                      overlap bug where the title was squeezed to a sliver
                      against the toggle. That fix worked, but the wrap it
                      relied on is exactly why this tile was not a peer of the
                      other three: its label sat 15px higher and its value
                      15px lower than every sibling, and the `$` icon read as
                      floating at a different height. The toggle is now on its
                      own full-width line UNDER the value, and the Card is
                      `items-start`, so all four tiles put icon, label and
                      value on the same baselines and an extra line in ONE
                      tile can no longer move them. The overlap #858 fixed
                      cannot return: nothing shares a line with the title any
                      more. `h-full`/`items-stretch` still keeps the four
                      rendered heights equal. */}
                  <p className="text-xs text-themed-dim truncate">{stat.label}</p>
                  <p className="text-2xl font-bold text-themed truncate tabular-nums">{stat.value}</p>
                  {"scopeToggle" in stat && stat.scopeToggle && (
                    /* Owner 2026-08-24: *"this is weird spacing"*. This was a
                       SECOND COPY of the segmented control, laid out with
                       `justify-between` over labels of very different widths —
                       so each gap was set by the label lengths and no two
                       matched, and picking "All time" reflowed the other two.
                       It now routes through the SHARED SegmentedTabs (the same
                       component as the page-level range selector) in its
                       equal-width `fill` mode at the stat-tile `xs` scale. */
                    <SegmentedTabs
                      ariaLabel="Earnings range"
                      className="mt-2"
                      fill
                      size="xs"
                      value={earningsScope}
                      onChange={setEarningsScope}
                      options={EARNINGS_SCOPE_OPTIONS}
                    />
                  )}
                </div>
              </Card>
            </motion.div>
          );
        })}
      </div>

      {/* Connected Accounts — FOUR PEER BUTTONS, ONE LOOK.
          The header "Connect" on each platform card does the same job on all
          four cards, so it wears the same neutral hairline button on all four.
          It used to be accent-blue on Instagram and Facebook, neutral on
          TikTok and RED on YouTube: three colours for one action, and a red
          that read as an error on a card where nothing had gone wrong. Brand
          colour belongs to the platform GLYPH, which still carries it; the
          action next to it is not the brand. The inline "Connect <platform> →"
          fallbacks are LINKS and all now take --link, which the language
          already reserves for links. */}
      {/* Connected Accounts */}
      {/* (removed: the "Link All Sessions" trigger + its BatchLinkCookiesModal —
          engagement-bot cookie linking existed only for auto-warmup, which is
          disabled. The accounts page dropped its equivalent CTA the same way.) */}
      {/* Cross-platform matching banner — shown live while the matcher
          groups the freshly-synced posts after a connect. */}
      {matchingActive && (
        <div className="flex items-center gap-2.5 rounded-xl surface-secondary border border-themed px-3.5 py-2.5">
          <RippleLoader variant="inline" hideLabel color="current" label="Loading" size={16} className="shrink-0" />
          <span className="text-sm text-themed-muted">
            Matching videos across platforms…
          </span>
        </div>
      )}
      {/* items-start is DELIBERATELY absent. These four are peers — the same
          card, once per platform — so a ragged row reads as a layout bug, not
          as breathing room. (The settings page's items-start rows pair
          genuinely different things and stay as they are.) The row height is
          set by the tallest card's real content, which is why the Facebook
          caveat below was cut to the one line that changes what you do. */}
      {/* ⛳ THE PARTNER RAIL KEEPS ITS PLATFORM CARDS (owner 2026-08-27, twice:
          *"the social media platform cards sohuld be there"*).
          This branch used to collapse the entire four-card grid into ONE
          sentence, which deleted the only place saying which platforms the
          rail even covers and made a boosted deal look like a page that failed
          to load. `BoostedAccountCards` keeps all four cards and wears the
          Klein/radius-0 boosted treatment so it cannot be mistaken for a
          broken self-serve card. ⛳ THE KLEIN/RADIUS-0 TREATMENT STAYS — it is
          what makes a partner-run card unmistakable, and it is unaffected by
          the button change below. What went, 2026-09-01, is the per-card
          "Book meeting": the deal now has exactly ONE booking action, in the
          fulfilment header directly above this grid (owner: *"move book
          meeting button to only one place on the card"*).

          ⚠️ The condition is now the deal's RAIL, not "boosted AND empty": a
          partner-attached handle is still not something the creator may detach
          (`refuseAdminControlledCampaignWrite` refuses it), so the self-serve
          grid's Connect/Disconnect buttons were never right for it either. A
          PENDING boost gets the same cards, because the creator's next action
          is the same — book the call. */}
      {/* ⛳ THE RAIL TOGGLE — ONLY ON A BOOSTED DEAL.
          A boosted deal can post BOTH ways (`resolvePublishRouting` reads
          `premiumRail` per post), so it has two sets of accounts and needs a
          way to switch between them. A NORMAL deal has ONE rail and nothing to
          switch, so it gets no toggle at all — owner: *"nomral campagins can
          only post normally"*. That asymmetry is deliberate: a disabled or
          single-option toggle would advertise a rail the deal cannot use. */}
      {isPartnerRailDeal && (
        /* The wrapper carries the test id, not the control: SegmentedTabs does
           not forward unknown props, and TypeScript waves any `data-*` through
           on a JSX component — so a `data-testid` written on it would compile
           and then simply not exist in the DOM. */
        <div data-testid="account-rail-tabs" className="w-fit">
          <SegmentedTabs
            emphasis
            ariaLabel="Which accounts to show"
            value={accountRail}
            onChange={setPickedRail}
            options={ACCOUNT_RAIL_OPTIONS}
          />
        </div>
      )}
      {showPartnerAccountSet ? (
      /* ⛳⛳ ONE SECTION, NOT TWO (owner, 2026-09-01: *"combine these
         sections"*). The fulfilment summary and the partner-run platform
         cards describe the same thing — how this UGC Deal gets posted — and
         reading as two blocks, several screens apart, made the page feel
         longer than it is. They share one card now, so the ONE booking action
         (`boost-partner-call`, inside the panel) sits directly above the grid
         it belongs to. `flush` drops the panel's own card chrome so this is a
         card, not a card inside a card. */
      <div className="surface-card space-y-4 p-5">
        <BoostCampaignPanel campaignId={id} onChanged={fetchCampaign} flush />
        <BoostedAccountCards
          accounts={partnerAccounts}
          pending={campaign.fulfilment !== "BOOSTED"}
          facebookCrosspost={campaign.boostedFacebookCrosspost}
          onFacebookCrosspostChange={(next) => void handleToggleFacebookCrosspost(next)}
          savingFacebookCrosspost={savingFacebookCrosspost}
        />
      </div>
      ) : (
      <>
      {/* THE NORMAL SET ON A BOOSTED DEAL IS USUALLY EMPTY, so this note is
          the screen, not a footnote on it. Two things it must do and one it
          must not: say what connecting an account here BUYS (Ripple posts it
          itself, free), say it is IN ADDITION (the partner keeps posting —
          switching tabs must never read as switching the product off), and
          never imply the creator has to do this. */}
      {isPartnerRailDeal && (
        <div
          data-testid="normal-rail-note"
          className="rounded-xl border border-themed surface-secondary px-3.5 py-3"
        >
          <p className="text-body-sm text-themed">
            Connect your own accounts to post this UGC Deal yourself, through
            the platform APIs.
          </p>
          <p className="mt-1 text-body-sm text-themed-muted">
            This is free, and it is <span className="font-medium">extra</span>.
            The Ripple partner keeps running the boosted accounts on the Boosted
            tab either way. These are separate accounts, so connect them here
            even if the partner already has the same platform.
          </p>
        </div>
      )}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4" data-tutorial="campaign-accounts">
        {/* Instagram */}
        <Card className="p-5">
          <div className="flex flex-wrap items-center justify-between gap-2 mb-4">
            <div className="flex items-center gap-3">
              <div className="p-2 rounded-md bg-[color-mix(in_srgb,var(--color-instagram)_12%,transparent)] border border-themed">
                <Instagram className="w-4 h-4 text-[var(--color-instagram)]" />
              </div>
              <h3 className="text-[15px] font-medium tracking-[-0.011em] text-themed">Instagram</h3>
            </div>
            <button onClick={() => startConnect("instagram")} className="flex items-center gap-1.5 text-xs text-themed-muted hover:text-themed transition-colors border border-themed hover:border-[var(--border-strong)] rounded-lg px-2.5 py-1.5">
              <Plus className="w-3.5 h-3.5" />
              Connect
            </button>
          </div>
          {connectingPlatform === "INSTAGRAM" && <ConnectingRow />}
          {connectingPlatform !== "INSTAGRAM" && boundElsewhere.INSTAGRAM && (
            <BoundElsewhereCard
              platformLabel="Instagram"
              campaignName={boundElsewhere.INSTAGRAM.campaignName}
              reason={boundElsewhere.INSTAGRAM.reason}
            />
          )}
          {instagramAccounts.length === 0 && connectingPlatform !== "INSTAGRAM" && !boundElsewhere.INSTAGRAM ? (
            <div className="py-5 text-center border border-dashed border-themed rounded-xl">
              <p className="text-sm text-themed-dim">No Instagram accounts linked</p>
              <button onClick={() => startConnect("instagram")} className="mt-2 text-xs text-[var(--link)] hover:text-[var(--color-primary)] transition-colors">Connect Instagram →</button>
            </div>
          ) : (
            <div className="space-y-2">
              {instagramAccounts.map((a) => {
                const expired = a.tokenExpired || (a.tokenExpiresAt ? isBefore(new Date(a.tokenExpiresAt), new Date()) : false);
                return (
                  <div key={a.id} className="p-3 rounded-xl surface-secondary border border-themed space-y-2">
                    <div className="flex items-center justify-between">
                      <AccountStatusIndicator expired={expired} provider={a.provider} usernameLabel={`${formatHandle(a.username)}`} />
                      {expired ? (
                        <button
                          onClick={() => startConnect(a.platform.toLowerCase() as "instagram" | "tiktok")}
                          className="-mr-1.5 flex h-9 w-9 items-center justify-center rounded-lg text-[var(--link)] hover:text-[var(--color-primary)] hover:bg-[var(--surface-hover)] transition-colors touch-manipulation"
                          aria-label="Reconnect account"
                          title="Reconnect account"
                        >
                          <RefreshCw className="w-4 h-4" />
                        </button>
                      ) : (
                        <button onClick={() => handleDisconnect(a.id)} disabled={disconnecting === a.id} aria-label="Disconnect account" className="-mr-1.5 flex h-9 w-9 items-center justify-center rounded-lg text-themed-dim hover:text-[var(--color-danger)] hover:bg-[var(--surface-hover)] transition-colors disabled:opacity-50 touch-manipulation">
                          <Trash2 className="w-4 h-4" />
                        </button>
                      )}
                    </div>
                    {/* (removed: auto-warmup feature disabled — the per-account
                        "Auto Warmup" row + Toggle were removed. autoWarmup /
                        cookieLinked / cookieExpired fields stay on the type so the
                        backend route + data layer are untouched.) */}
                  </div>
                );
              })}
            </div>
          )}
          <PlatformPostCount
            count={campaignVideos.flatMap((v) => v.posts).filter((p) => p.platform.toUpperCase() === "INSTAGRAM").length}
            platformLabel="Instagram"
            syncing={syncingPlatform === "INSTAGRAM"}
            progressPct={feedPollProgressPct({
              attempt: syncAttempt,
              maxAttempts: CONNECT_PHASE2_MAX_ATTEMPTS,
            })}
          />
        </Card>

        {/* TikTok */}
        <Card className="p-5">
          <div className="flex flex-wrap items-center justify-between gap-2 mb-4">
            <div className="flex items-center gap-3">
              <div className="p-2 rounded-md bg-[var(--surface-hover)] border border-themed">
                <TikTokIcon className="w-4 h-4 text-[var(--color-tiktok)]" />
              </div>
              <h3 className="text-[15px] font-medium tracking-[-0.011em] text-themed">TikTok</h3>
            </div>
            <button onClick={() => startConnect("tiktok")} className="flex items-center gap-1.5 text-xs text-themed-muted hover:text-themed transition-colors border border-themed hover:border-[var(--border-strong)] rounded-lg px-2.5 py-1.5">
              <Plus className="w-3.5 h-3.5" />
              Connect
            </button>
          </div>
          {connectingPlatform === "TIKTOK" && <ConnectingRow />}
          {connectingPlatform !== "TIKTOK" && boundElsewhere.TIKTOK && (
            <BoundElsewhereCard
              platformLabel="TikTok"
              campaignName={boundElsewhere.TIKTOK.campaignName}
              reason={boundElsewhere.TIKTOK.reason}
            />
          )}
          {tiktokAccounts.length === 0 && connectingPlatform !== "TIKTOK" && !boundElsewhere.TIKTOK ? (
            <div className="py-5 text-center border border-dashed border-themed rounded-xl">
              <p className="text-sm text-themed-dim">No TikTok accounts linked</p>
              <button onClick={() => startConnect("tiktok")} className="mt-2 text-xs text-[var(--link)] hover:text-[var(--color-primary)] transition-colors">Connect TikTok →</button>
            </div>
          ) : (
            <div className="space-y-2">
              {tiktokAccounts.map((a) => {
                // TikTok access tokens expire every 24h. The API gives a 24h
                // grace window past expiry (one refresh cycle) before flagging
                // — `tokenExpired` here is already platform-aware.
                const expired = a.tokenExpired ?? false;
                return (
                  <div key={a.id} className="p-3 rounded-xl surface-secondary border border-themed space-y-2">
                    <div className="flex items-center justify-between">
                      <AccountStatusIndicator expired={expired} provider={a.provider} usernameLabel={`${formatHandle(a.username)}`} />
                      {expired ? (
                        <button
                          onClick={() => startConnect(a.platform.toLowerCase() as "instagram" | "tiktok")}
                          className="-mr-1.5 flex h-9 w-9 items-center justify-center rounded-lg text-[var(--link)] hover:text-[var(--color-primary)] hover:bg-[var(--surface-hover)] transition-colors touch-manipulation"
                          aria-label="Reconnect account"
                          title="Reconnect account"
                        >
                          <RefreshCw className="w-4 h-4" />
                        </button>
                      ) : (
                        <button onClick={() => handleDisconnect(a.id)} disabled={disconnecting === a.id} aria-label="Disconnect account" className="-mr-1.5 flex h-9 w-9 items-center justify-center rounded-lg text-themed-dim hover:text-[var(--color-danger)] hover:bg-[var(--surface-hover)] transition-colors disabled:opacity-50 touch-manipulation">
                          <Trash2 className="w-4 h-4" />
                        </button>
                      )}
                    </div>
                    {/* Only for an account that genuinely still needs moving
                        onto the TikTok Business connection. A deal with no
                        TikTok account never reaches this map at all, and an
                        already-reconnected account renders nothing. */}
                    {a.needsTikTokBusinessReconnect && (
                      <TikTokBusinessReconnectNotice
                        handles={[a.username]}
                        onReconnect={() => startConnect("tiktok")}
                      />
                    )}
                    {/* (removed: auto-warmup feature disabled — the per-account
                        "Auto Warmup" row + Toggle were removed. See the Instagram
                        block above for the same change.) */}
                  </div>
                );
              })}
            </div>
          )}
          <PlatformPostCount
            count={campaignVideos.flatMap((v) => v.posts).filter((p) => p.platform.toUpperCase() === "TIKTOK").length}
            platformLabel="TikTok"
            syncing={syncingPlatform === "TIKTOK"}
            progressPct={feedPollProgressPct({
              attempt: syncAttempt,
              maxAttempts: CONNECT_PHASE2_MAX_ATTEMPTS,
            })}
          />
        </Card>

        {/* YouTube — no Auto Warmup (YouTube uses an API-only flow, no
            browser bot, so warmup never applies). */}
        <Card className="p-5">
          <div className="flex flex-wrap items-center justify-between gap-2 mb-4">
            <div className="flex items-center gap-3">
              <div className="p-2 rounded-md bg-[color-mix(in_srgb,var(--chart-youtube)_12%,transparent)] border border-themed">
                <Youtube className="w-4 h-4 text-[var(--chart-youtube)]" />
              </div>
              <h3 className="text-[15px] font-medium tracking-[-0.011em] text-themed">YouTube</h3>
            </div>
            <button onClick={() => startConnect("youtube")} className="flex items-center gap-1.5 text-xs text-themed-muted hover:text-themed transition-colors border border-themed hover:border-[var(--border-strong)] rounded-lg px-2.5 py-1.5">
              <Plus className="w-3.5 h-3.5" />
              Connect
            </button>
          </div>
          {connectingPlatform === "YOUTUBE" && <ConnectingRow />}
          {connectingPlatform !== "YOUTUBE" && boundElsewhere.YOUTUBE && (
            <BoundElsewhereCard
              platformLabel="YouTube"
              campaignName={boundElsewhere.YOUTUBE.campaignName}
              reason={boundElsewhere.YOUTUBE.reason}
            />
          )}
          {youtubeAccounts.length === 0 && connectingPlatform !== "YOUTUBE" && !boundElsewhere.YOUTUBE ? (
            <div className="py-5 text-center border border-dashed border-themed rounded-xl">
              <p className="text-sm text-themed-dim">No YouTube accounts linked</p>
              <button onClick={() => startConnect("youtube")} className="mt-2 text-xs text-[var(--link)] hover:text-[var(--color-primary)] transition-colors">Connect YouTube →</button>
            </div>
          ) : (
            <div className="space-y-2">
              {youtubeAccounts.map((a) => {
                const expired = a.tokenExpired || (a.tokenExpiresAt ? isBefore(new Date(a.tokenExpiresAt), new Date()) : false);
                return (
                  <div key={a.id} className="p-3 rounded-xl surface-secondary border border-themed space-y-2">
                    <div className="flex items-center justify-between">
                      <AccountStatusIndicator expired={expired} provider={a.provider} usernameLabel={a.username} />
                      {expired ? (
                        <button
                          onClick={() => startConnect("youtube")}
                          className="-mr-1.5 flex h-9 w-9 items-center justify-center rounded-lg text-[var(--color-danger)] hover:text-[var(--color-danger)] hover:bg-[var(--surface-hover)] transition-colors touch-manipulation"
                          aria-label="Reconnect account"
                          title="Reconnect account"
                        >
                          <RefreshCw className="w-4 h-4" />
                        </button>
                      ) : (
                        <button onClick={() => handleDisconnect(a.id)} disabled={disconnecting === a.id} aria-label="Disconnect account" className="-mr-1.5 flex h-9 w-9 items-center justify-center rounded-lg text-themed-dim hover:text-[var(--color-danger)] hover:bg-[var(--surface-hover)] transition-colors disabled:opacity-50 touch-manipulation">
                          <Trash2 className="w-4 h-4" />
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
          <PlatformPostCount
            count={campaignVideos.flatMap((v) => v.posts).filter((p) => p.platform.toUpperCase() === "YOUTUBE").length}
            platformLabel="YouTube"
            syncing={syncingPlatform === "YOUTUBE"}
            progressPct={feedPollProgressPct({
              attempt: syncAttempt,
              maxAttempts: CONNECT_PHASE2_MAX_ATTEMPTS,
            })}
          />
        </Card>

        {/* Facebook — PFM-managed like Instagram (token lifecycle handled by
            Post-for-Me; no Auto Warmup, same as YouTube). */}
        <Card className="p-5">
          <div className="flex flex-wrap items-center justify-between gap-2 mb-4">
            <div className="flex items-center gap-3">
              <div className="p-2 rounded-md bg-[color-mix(in_srgb,var(--chart-facebook)_12%,transparent)] border border-themed">
                <FacebookIcon className="w-4 h-4 text-[var(--chart-facebook)]" />
              </div>
              <h3 className="text-[15px] font-medium tracking-[-0.011em] text-themed">Facebook</h3>
            </div>
            <button onClick={() => startConnect("facebook")} className="flex items-center gap-1.5 text-xs text-themed-muted hover:text-themed transition-colors border border-themed hover:border-[var(--border-strong)] rounded-lg px-2.5 py-1.5">
              <Plus className="w-3.5 h-3.5" />
              Connect
            </button>
          </div>
          {connectingPlatform === "FACEBOOK" && <ConnectingRow />}
          {connectingPlatform !== "FACEBOOK" && boundElsewhere.FACEBOOK && (
            <BoundElsewhereCard
              platformLabel="Facebook"
              campaignName={boundElsewhere.FACEBOOK.campaignName}
              reason={boundElsewhere.FACEBOOK.reason}
            />
          )}
          {facebookAccounts.length === 0 && connectingPlatform !== "FACEBOOK" && !boundElsewhere.FACEBOOK ? (
            <div className="py-5 text-center border border-dashed border-themed rounded-xl">
              <p className="text-sm text-themed-dim">No Facebook pages linked</p>
              {/* One line, not four. The rest of it (sign in as the Page
                  admin, tick the Page, allow every permission) only matters
                  once you are ON Meta's screen, and the connect flow already
                  says it there when a link fails. What has to be known BEFORE
                  clicking is only this: a personal profile will not work. */}
              <p className="mt-1 mx-auto max-w-xs text-xs text-themed-dim">
                Needs a <span className="font-medium">Page you admin</span>, not a personal profile.
              </p>
              <button onClick={() => startConnect("facebook")} className="mt-2 text-xs text-[var(--link)] hover:text-[var(--color-primary)] transition-colors">Connect Facebook →</button>
            </div>
          ) : (
            <div className="space-y-2">
              {facebookAccounts.map((a) => {
                const expired = a.tokenExpired || (a.tokenExpiresAt ? isBefore(new Date(a.tokenExpiresAt), new Date()) : false);
                return (
                  <div key={a.id} className="p-3 rounded-xl surface-secondary border border-themed space-y-2">
                    <div className="flex items-center justify-between">
                      <AccountStatusIndicator expired={expired} provider={a.provider} usernameLabel={a.username} />
                      {expired ? (
                        <button
                          onClick={() => startConnect("facebook")}
                          className="-mr-1.5 flex h-9 w-9 items-center justify-center rounded-lg text-[var(--link)] hover:text-[var(--color-primary)] hover:bg-[var(--surface-hover)] transition-colors touch-manipulation"
                          aria-label="Reconnect account"
                          title="Reconnect account"
                        >
                          <RefreshCw className="w-4 h-4" />
                        </button>
                      ) : (
                        <button onClick={() => handleDisconnect(a.id)} disabled={disconnecting === a.id} aria-label="Disconnect account" className="-mr-1.5 flex h-9 w-9 items-center justify-center rounded-lg text-themed-dim hover:text-[var(--color-danger)] hover:bg-[var(--surface-hover)] transition-colors disabled:opacity-50 touch-manipulation">
                          <Trash2 className="w-4 h-4" />
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
          <PlatformPostCount
            count={campaignVideos.flatMap((v) => v.posts).filter((p) => p.platform.toUpperCase() === "FACEBOOK").length}
            platformLabel="Facebook"
            syncing={syncingPlatform === "FACEBOOK"}
            progressPct={feedPollProgressPct({
              attempt: syncAttempt,
              maxAttempts: CONNECT_PHASE2_MAX_ATTEMPTS,
            })}
          />
        </Card>
      </div>
      </>
      )}

      {/* Default Hashtags + Posting Target — same row (owner request: "put
          these in the same row on the campaign page"). Formerly "Budget &
          Target" — the budget-cap half was removed entirely for creator-side
          surfaces (owner 2026-07-23: "budget cap is for brands"), leaving the
          per-day posting-target control on its own. 1 column on mobile, 2 on
          md+, matching #864's connect grid / #847's admin same-row cards.
          items-stretch + h-full on each Card keeps both equal height so a
          long hashtag list doesn't leave the neighbor floating short.

          Relocated (owner-approved small-UI batch, 2026-07-24): moved from
          above the Stats grid to directly under the accounts-connection
          section (data-tutorial="campaign-accounts") — for every campaign,
          not just a subset — so hashtags/posting-target sit right next to
          the accounts they configure. */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4 items-stretch" data-testid="hashtags-daily-target-row">
        {/* Default Hashtags */}
        <Card className="p-4 h-full min-w-0">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <Hash className="w-4 h-4 text-themed-dim" />
              <span className="text-sm font-medium text-themed-muted">Default Hashtags &amp; @Mentions</span>
            </div>
            {!editingHashtags && !brandControlled && (
              <button
                onClick={() => { setDraftHashtags(campaign.defaultHashtags ?? ""); setEditingHashtags(true); }}
                className="text-xs text-themed-dim hover:text-themed-muted transition-colors flex items-center gap-1"
              >
                <Pencil className="w-3 h-3" />
                Edit
              </button>
            )}
          </div>
          {editingHashtags ? (
            <div className="mt-3 space-y-2">
              <textarea
                value={draftHashtags}
                onChange={(e) => {
                  const val = e.target.value;
                  if (countHashtags(val) <= MAX_HASHTAGS) setDraftHashtags(val);
                }}
                placeholder="#brand #marketing #ugc @yourbrand"
                rows={2}
                className="w-full bg-[var(--surface-hover)] border border-themed focus:border-[var(--color-primary)] rounded-xl px-3 py-2 text-sm text-themed focus:outline-none transition-all resize-none"
              />
              <div className="flex items-center justify-between">
                <span className={`text-xs ${countHashtags(draftHashtags) >= MAX_HASHTAGS ? "text-[var(--color-warning)]" : "text-themed-dim"}`}>
                  {countHashtags(draftHashtags)} / {MAX_HASHTAGS} hashtags · @mentions don&apos;t count
                </span>
                <div className="flex gap-2">
                  <button onClick={() => setEditingHashtags(false)} className="text-xs text-themed-dim hover:text-themed-muted px-2 py-1 transition-colors">
                    Cancel
                  </button>
                  <button
                    onClick={handleSaveHashtags}
                    disabled={savingHashtags}
                    className="flex items-center gap-1 text-xs text-[var(--link)] hover:text-[var(--color-primary)] border border-[color-mix(in_srgb,var(--color-primary)_30%,transparent)] hover:border-[color-mix(in_srgb,var(--color-primary)_52%,transparent)] rounded-lg px-3 py-1.5 transition-colors disabled:opacity-50"
                  >
                    {savingHashtags ? <RippleLoader variant="inline" hideLabel color="current" label="Loading" size={12} /> : <Check className="w-3 h-3" />}
                    Save
                  </button>
                </div>
              </div>
            </div>
          ) : (
            <p className="mt-1 text-sm text-themed-dim break-words">
              {campaign.defaultHashtags || "No default hashtags or @mentions set"}
            </p>
          )}
        </Card>

        {/* Posting Target — the per-day posting-target control. Formerly
            "Budget & Target" (#958), merged with an ORG-only $ budget-cap
            planning number. Owner 2026-07-23 (widening #981's brand-only
            fix): "budget cap is a brand campaign type thing it shouldn't
            appear on open campaigns or campaigns you create yourself...
            budget cap is for brands" — the ENTIRE budget-cap sub-section
            (value, usage bar, explainer, and its Edit affordance) is removed
            from this creator-facing page outright, for every ownership case
            (self-created, community replica, brand replica alike), not
            merely hidden for brand-controlled campaigns as #981 first shipped
            it. It lives only on ORG-side surfaces (brand/community org
            campaign management) — never here. The API mirrors this: GET/PATCH
            in app/api/campaigns/[id]/route.ts omit `budgetCap` from every
            response this route can ever hand a creator-owned row, so even a
            stale/cached client payload that somehow carried a value can't
            leak it (this card no longer reads `campaign.budgetCap` at all).
            Posting target itself stays visible read-only for a
            brand-controlled campaign — informational for doing the work,
            same as hashtags — with the Edit button gated off below exactly
            as before. */}
        <Card className="p-4 h-full min-w-0" data-testid="budget-target-card">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <VideoIcon className="w-4 h-4 text-themed-dim" />
              <span className="text-sm font-medium text-themed-muted">Posting Target</span>
            </div>
            {!editingBudgetTarget && !brandControlled && (
              <button
                onClick={() => {
                  setDraftDailyVideos(campaign.dailyVideos ?? 1);
                  setEditingBudgetTarget(true);
                }}
                className="text-xs text-themed-dim hover:text-themed-muted transition-colors flex items-center gap-1"
              >
                <Pencil className="w-3 h-3" />
                Edit
              </button>
            )}
          </div>
          {editingBudgetTarget ? (
            <div className="mt-3 space-y-3">
              <div>
                <label htmlFor="daily-target-input" className="text-xs text-themed-dim">
                  Posting target
                </label>
                <div className="mt-1 flex items-center gap-3">
                  <input
                    id="daily-target-input"
                    type="number"
                    min={1}
                    max={30}
                    value={draftDailyVideos}
                    onChange={(e) => setDraftDailyVideos(e.target.value === "" ? "" : parseInt(e.target.value) || "")}
                    onBlur={() => setDraftDailyVideos((v) => Math.min(30, Math.max(1, Number(v) || 1)))}
                    className="w-20 bg-[var(--surface-hover)] border border-themed focus:border-[var(--color-primary)] rounded-xl px-3 py-2 text-sm text-themed focus:outline-none transition-all [appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none"
                  />
                  <span className="text-xs text-themed-dim">videos per day</span>
                </div>
              </div>
              <div className="flex gap-2 justify-end">
                <button onClick={() => setEditingBudgetTarget(false)} className="text-xs text-themed-dim hover:text-themed-muted px-2 py-1 transition-colors">
                  Cancel
                </button>
                <button
                  onClick={handleSaveBudgetTarget}
                  disabled={savingBudgetTarget}
                  className="flex items-center gap-1 text-xs text-[var(--link)] hover:text-[var(--color-primary)] border border-[color-mix(in_srgb,var(--color-primary)_30%,transparent)] hover:border-[color-mix(in_srgb,var(--color-primary)_52%,transparent)] rounded-lg px-3 py-1.5 transition-colors disabled:opacity-50"
                >
                  {savingBudgetTarget ? <RippleLoader variant="inline" hideLabel color="current" label="Loading" size={12} /> : <Check className="w-3 h-3" />}
                  Save
                </button>
              </div>
            </div>
          ) : (
            <div className="mt-3 space-y-2.5">
              <div className="flex items-baseline justify-between gap-2">
                <span className="text-xs text-themed-dim">Posting target</span>
                <span className="text-sm text-themed font-medium">
                  {campaign.dailyVideos ?? 1} video{(campaign.dailyVideos ?? 1) !== 1 ? "s" : ""} per day
                </span>
              </div>
            </div>
          )}
        </Card>
      </div>

      {/* Campaign engagement metrics — aggregate views/likes/comments/
          shares/saved across the campaign's connected accounts, plus the
          per-account follower/post counts. Shows up immediately after a
          campaign has connected accounts with synced PlatformPost rows. */}
      {/* HOW THIS CAMPAIGN IS FULFILLED, and the only control that changes it.
          A boosted campaign runs on the partner's phone farm and is the one
          RECURRING charge in the product (30 credits/month beyond the 1 that
          Pro includes and the 3 that Max does), so the panel quotes the price
          and the inclusion BEFORE the creator confirms. It renders nothing on a
          joined replica, or on a database where the fulfilment migrations are
          not deployed. `fetchCampaign` re-reads the row so the header's
          fulfilment copy cannot go stale after a flip. */}
      {/* ⛳ NOT WHEN IT IS ALREADY COMBINED ABOVE. On the partner-rail set
          this panel renders inside the accounts card (owner, 2026-09-01:
          *"combine these sections"*); rendering it here too would print the
          fulfilment summary twice. Every other deal, and the Normal tab of a
          boosted one, still gets it in its original place. */}
      {!showPartnerAccountSet && (
        <BoostCampaignPanel campaignId={id} onChanged={fetchCampaign} />
      )}

      {/* ⛳ `boosted` here picks the EMPTY-STATE COPY only ("the Ripple partner
          attaches your handles" vs "no accounts connected yet"). It reads
          `fulfilment` through the one predicate — there is no pending state to
          include any more (owner 2026-08-31). */}
      <CampaignStatsCard
        campaignId={id}
        boosted={isPartnerRailDeal}
      />

      {/* Activity Chart */}
      <Card className="p-5 space-y-5">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold text-themed">Post Activity</h2>
            {!hasPosts && !hasGraphData && <p className="text-xs text-themed-dim mt-0.5">Schedule posts to see real data</p>}
          </div>
          <div className="flex gap-2">
            <div className="flex gap-1 p-1 surface-secondary border border-themed rounded-xl">
              {(["ALL", "instagram", "tiktok"] as PlatformFilter[]).map((p) => (
                <button key={p} onClick={() => setChartPlatform(p)} className={`px-3 py-1 rounded-lg text-xs font-medium transition-all ${chartPlatform === p ? "bg-[var(--surface-hover)] text-themed" : "text-themed-dim hover:text-themed-muted"}`}>
                  {p === "ALL" ? "All" : p.charAt(0).toUpperCase() + p.slice(1)}
                </button>
              ))}
            </div>
            <div className="flex gap-1 p-1 surface-secondary border border-themed rounded-xl">
              {(["7d", "30d", "90d"] as TimeRange[]).map((r) => (
                <button key={r} onClick={() => setTimeRange(r)} className={`px-3 py-1 rounded-lg text-xs font-medium transition-all ${timeRange === r ? "bg-[var(--surface-hover)] text-themed" : "text-themed-dim hover:text-themed-muted"}`}>
                  {r}
                </button>
              ))}
            </div>
          </div>
        </div>
        {/* ⚠️ THE DIMMING WRAPS THE CHART, NOT THE EMPTY STATE. Both classes
            used to sit on this outer box, which also contains the "No posts
            yet" overlay — so the overlay was rendered at 25% opacity AND its
            "Schedule your first post →" link inherited `pointer-events: none`
            and could not be clicked at all. The one call to action on an empty
            UGC deal was inert. */}
        <div className="h-52 relative">
        <div className={`h-full w-full ${!hasPosts && !hasGraphData ? "opacity-25 pointer-events-none select-none" : ""}`}>
          <ResponsiveContainer width="100%" height="100%">
            <AreaChart data={chartData} margin={{ top: 4, right: 4, left: -20, bottom: 0 }}>
              <defs>
                <linearGradient id="igGradD" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="5%" stopColor="var(--chart-instagram)" stopOpacity={0.3} />
                  <stop offset="95%" stopColor="var(--chart-instagram)" stopOpacity={0} />
                </linearGradient>
                <linearGradient id="ttGradD" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="5%" stopColor="var(--chart-tiktok)" stopOpacity={0.3} />
                  <stop offset="95%" stopColor="var(--chart-tiktok)" stopOpacity={0} />
                </linearGradient>
              </defs>
              <CartesianGrid strokeDasharray="3 3" stroke="var(--chart-grid)" />
              <XAxis dataKey="date" tick={{ fill: "var(--chart-axis)", fontSize: 11 }} axisLine={false} tickLine={false} interval={timeRange === "7d" ? 0 : timeRange === "30d" ? 4 : 13} />
              <YAxis allowDecimals={false} tick={{ fill: "var(--chart-axis)", fontSize: 11 }} axisLine={false} tickLine={false} />
              {(hasPosts || hasGraphData) && <Tooltip content={<CustomTooltip />} />}
              {(chartPlatform === "ALL" || chartPlatform === "instagram") && <Area type="monotone" dataKey="instagram" stroke="var(--chart-instagram)" strokeWidth={2} fill="url(#igGradD)" dot={false} />}
              {(chartPlatform === "ALL" || chartPlatform === "tiktok") && <Area type="monotone" dataKey="tiktok" stroke="var(--chart-tiktok)" strokeWidth={2} fill="url(#ttGradD)" dot={false} />}
            </AreaChart>
          </ResponsiveContainer>
          </div>
          {!hasPosts && !hasGraphData && (
            <div className="absolute inset-0 flex items-center justify-center">
              <div className="text-center">
                <VideoIcon className="w-8 h-8 mx-auto mb-2 text-themed-muted" />
                <p className="text-sm text-themed-muted font-medium">No posts yet</p>
                <Link href="/posts/create" className="text-xs text-[var(--link)] hover:text-[var(--color-primary)] transition-colors mt-1 inline-block">Schedule your first post →</Link>
              </div>
            </div>
          )}
        </div>
      </Card>

      {/* Revenue Tracking — the card itself lives in
          components/campaigns/RevenueTrackingCard.tsx so the no-database
          harness can render the REAL thing and its dead space can be measured.
          The deal's Active/Deactivate control is NOT here any more: it is a
          page-level action and now sits in the page header. */}
      <RevenueTrackingCard
        campaignId={campaign.id}
        brandControlled={brandControlled}
        brandLabel={campaign.brand?.brandName ?? campaign.brand?.name ?? "brand"}
        editingRevenue={editingRevenue}
        onStartEditing={() => setEditingRevenue(true)}
        onCancelEditing={() => setEditingRevenue(false)}
        savingRevenue={savingRevenue}
        onSubmit={handlePayFormSubmit}
        payFormKey={editingRevenue ? "edit" : "view"}
        payFormInitial={{
          paymentPerVideo: campaign.paymentPerVideo,
          basePayMinViews: campaign.basePayMinViews,
          viewBonuses: campaign.viewBonuses ?? [],
          viewBonusMode: campaign.viewBonusMode === "ADD" ? "ADD" : "REPLACE",
          cpmRate: campaign.cpmRate,
          cpmViewUnit: campaign.cpmViewUnit,
          cpmCapViews: campaign.cpmCapViews,
          cpmMinViews: campaign.cpmMinViews,
          cpmTiers: campaign.cpmTiers,
          cpmMode: campaign.cpmMode === "REPLACE" ? "REPLACE" : "ADD",
          tierEvaluationMode:
            campaign.tierEvaluationMode === "COMBINED_BRACKETED" ||
            campaign.tierEvaluationMode === "COMBINED_FLAT"
              ? campaign.tierEvaluationMode
              : "PER_VIDEO",
          viewAggregationMode:
            campaign.viewAggregationMode === "COMBINED" ? "COMBINED" : "HIGHEST",
          viewFreezeDays: campaign.viewFreezeDays ?? null,
          retainerEnabled: campaign.retainerEnabled ?? false,
          retainerAmount:
            campaign.retainerAmount != null ? Number(campaign.retainerAmount) : null,
          flatRateEnabled: campaign.flatRateEnabled ?? false,
          flatRateAmount:
            campaign.flatRateAmount != null ? Number(campaign.flatRateAmount) : null,
        }}
        videoCount={revenueByVideo.length}
        tierSummary={tierSummary}
        payPerVideo={payPerVideo}
        cpmRateVal={cpmRateVal}
        cpmViewUnitVal={cpmViewUnitVal}
        grandTotal={grandTotal}
        retainerPerCycle={retainerPerCycle}
      />

      {/* Video Inspiration — Pro only */}
      <div className="relative">
        {!isPro && (
          <div className="absolute inset-0 z-10 flex items-center justify-center bg-[color-mix(in_srgb,var(--foreground)_28%,transparent)] rounded-xl backdrop-blur-[2px]">
            <Link href="/pricing" className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[var(--color-primary)] text-[var(--color-primary-foreground)] text-xs font-medium hover:bg-[var(--color-primary-hover)] transition-colors">
              <Sparkles className="w-3 h-3" />
              Upgrade to Pro
            </Link>
          </div>
        )}
        <div className={!isPro ? "pointer-events-none grayscale opacity-60" : ""}>
          <InspirationSection campaignId={campaign.id} />
        </div>
      </div>

      {/* Program leaderboard (brand campaigns only) */}
      {campaign.brandId && <CampaignLeaderboard campaignId={campaign.id} />}

      {/* Per-campaign creator leaderboard — how THIS creator ranks vs the OTHER
          creators in THIS brand-sponsored campaign. Self-gates: renders nothing
          unless the campaign is brand-sponsored with ≥2 creators. NO other
          creator's money is ever shown. Additive — the existing view stays. */}
      {campaign.brandId && (
        <CampaignCreatorLeaderboard campaignId={campaign.id} />
      )}

      {/* Campaign-wide brand feedback feed — recent rejection feedback across
          the WHOLE campaign so any member can learn from peer feedback. The
          API is member-guarded (owner / brand / BrandMembership) and money-
          and email-free. The post owner's own experience (decision email +
          the card on their post page) is unchanged. Additive. */}
      {campaign.brandId && <CampaignFeedbackFeed campaignId={campaign.id} />}

      {/* Campaign analytics — community-member-view-style analytics scoped to
          THIS brand-sponsored campaign's cohort (hero KPIs incl. YOUR earnings
          only, trends, roster health, top content). Self-gates: renders nothing
          unless the campaign is brand-sponsored (creator-own campaigns are
          unchanged). Peers' money/emails never arrive. Additive — every other
          campaign surface above/below stays. */}
      {campaign.brandId && (
        <CampaignAnalyticsSection campaignId={campaign.id} />
      )}

      {campaign.brandId && (
        <SponsoredClickStats campaignId={campaign.id} />
      )}

      {/* Per-brand payout info (only for brand campaigns) — shown right above Posted Videos */}
      {campaign.brandId && (
        <PayoutInfoCard
          brandId={campaign.brandId}
          brandName={
            campaign.brand?.brandName ??
            campaign.brand?.name ??
            "Brand"
          }
        />
      )}

      {/* Posted Videos — the section IS the video gallery + matching library
          now: the shared ManualMatchPanel mounted INLINE against the creator
          endpoint family. Matched groups and unmatched posts render with
          per-platform views, canonical payout chips (click-to-edit custom
          pay), Mark Irrelevant, and a views/recency sort — no more separate
          card list + "Match Videos" slideout. */}
      <div>
        <button
          onClick={() => setVideosOpen(!videosOpen)}
          className="flex items-center gap-3 w-full mb-5"
        >
          <ChevronDown className={`w-5 h-5 text-themed-dim transition-transform ${videosOpen ? "" : "-rotate-90"}`} />
          <h2 className="text-xl font-bold text-themed flex-1 text-left">Posted Videos</h2>
          <span className="text-xs text-themed-dim">{campaignVideos.length} video{campaignVideos.length !== 1 ? "s" : ""}</span>
        </button>

        <AnimatePresence initial={false}>
          {videosOpen && (
            <motion.div
              initial={{ opacity: 0, height: 0 }}
              animate={{ opacity: 1, height: "auto" }}
              exit={{ opacity: 0, height: 0 }}
              className="overflow-hidden"
            >
              <div className="flex items-center justify-end gap-3 mb-4 flex-wrap">
                <button
                  onClick={handleRefreshViews}
                  disabled={refreshingViews || (!refreshIsAdmin && refreshesRemaining <= 0)}
                  className="flex items-center gap-1.5 text-xs text-themed-muted hover:text-themed disabled:opacity-40 disabled:pointer-events-none transition-colors border border-themed hover:border-[var(--border-strong)] rounded-lg px-3 py-1.5"
                  title={
                    refreshIsAdmin
                      ? "Unlimited refreshes (admin)"
                      : `${refreshesRemaining} refresh${refreshesRemaining !== 1 ? "es" : ""} remaining today`
                  }
                >
                  {refreshingViews ? (
                    <RippleLoader variant="inline" hideLabel color="current" label="Syncing" size={14} />
                  ) : (
                    <RefreshCw className="w-3.5 h-3.5" />
                  )}
                  {refreshingViews ? "Syncing…" : "Sync & Refresh"}
                  {refreshIsAdmin ? (
                    <span className="text-themed-dim ml-0.5">(unlimited)</span>
                  ) : (
                    <span className="text-themed-dim ml-0.5">({refreshesRemaining}/{maxRefreshes})</span>
                  )}
                </button>
              </div>

              {/* The inline gallery + matching library. `open` stays true —
                  the section's chevron collapse unmounts this whole block,
                  and a remount refetches (same as reopening the old panel). */}
              <ManualMatchPanel
                open
                variant="inline"
                payoutAttributionLens="creator"
                endpoints={creatorMatchPanelEndpoints(id)}
                creatorIrrelevantUrl={(postId) =>
                  `/api/posts/${encodeURIComponent(postId)}/irrelevant`
                }
                onClose={() => {}}
                onMatched={() => fetchCampaign()}
                onChanged={() => fetchCampaign()}
                refreshToken={galleryRefreshToken}
                viewFreezeDays={resolvedViewFreezeDays}
              />
            </motion.div>
          )}
        </AnimatePresence>
      </div>

      {/* Scheduled Posts — moved below Posted Videos (owner request). Count
          badge always shows the TOTAL (sortedPosts.length), never the
          current page's count; the list itself renders only the current
          page's SCHEDULED_POSTS_PAGE_SIZE rows (pagedPosts). */}
      <div data-tutorial="campaign-posts">
        <button
          onClick={() => setPostsOpen(!postsOpen)}
          className="flex items-center gap-3 w-full mb-5"
        >
          <ChevronDown className={`w-5 h-5 text-themed-dim transition-transform ${postsOpen ? "" : "-rotate-90"}`} />
          <h2 className="text-xl font-bold text-themed flex-1 text-left">Scheduled Posts</h2>
          <span className="text-xs text-themed-dim">
            {sortedPosts.length} post{sortedPosts.length !== 1 ? "s" : ""}
            {hiddenPostCount > 0 && (
              <span
                className="ml-1 text-themed-muted"
                title="This list is at its display limit. The oldest, most overdue posts are shown first, and the rest are hidden."
              >
                · {hiddenPostCount} hidden
              </span>
            )}
          </span>
        </button>

        <AnimatePresence initial={false}>
          {postsOpen && (
            <motion.div
              initial={{ opacity: 0, height: 0 }}
              animate={{ opacity: 1, height: "auto" }}
              exit={{ opacity: 0, height: 0 }}
              className="overflow-hidden"
            >
              {/* One control, one implementation: both strips are ui/Tabs
                  (segmented), so they carry role="tablist"/role="tab" and the
                  V2 control type scale instead of a bespoke pill row. */}
              <div className="flex flex-wrap gap-2 mb-4">
                <Tabs
                  variant="segmented"
                  label="Post platform"
                  value={platformFilter}
                  onChange={setPlatformFilter}
                  items={POST_PLATFORM_TABS}
                />
                <Tabs
                  variant="segmented"
                  label="Post order"
                  value={sort}
                  onChange={setSort}
                  items={SORT_TABS}
                />
                <Link
                  href={`/posts/create?campaignId=${encodeURIComponent(campaign.id)}`}
                  className="inline-flex min-h-11 sm:min-h-8 items-center self-center sm:ml-auto whitespace-nowrap rounded-md text-sm text-[var(--link)] hover:text-[var(--color-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)] transition-colors"
                >
                  Schedule a post →
                </Link>
              </div>

              {/* ONE outer border with hairline dividers between rows — the
                  planner list's container, not a stack of bordered cards with
                  a 12px gap. The last row's `border-b` is clipped by
                  `overflow-hidden` + the container's own bottom border, so the
                  list never ends on a doubled hairline. */}
              <div className="divide-y divide-[var(--glass-border)] overflow-hidden rounded-xl border border-themed">
                {sortedPosts.length === 0 ? (
                  <div className="py-10 text-center text-themed-dim">
                    <VideoIcon className="w-5 h-5 mx-auto mb-2.5 text-themed-dim" />
                    <p className="text-sm">No scheduled posts found.</p>
                  </div>
                ) : (
                  pagedPosts.map((post, i) => (
                    <motion.div
                      key={post.id}
                      initial={{ opacity: 0 }}
                      animate={{ opacity: 1 }}
                      transition={{ delay: Math.min(i, 8) * 0.02 }}
                    >
                      <PostCard
                        id={post.id}
                        description={post.description}
                        status={post.status}
                        video={post.video}
                        targets={post.targets}
                        scheduledAt={post.scheduledAt}
                        reviewLink={post.reviewLink}
                        campaignId={post.campaignId}
                        creativePhase={post.creativePhase}
                        ultraScriptDroppedAt={post.ultraScriptDroppedAt}
                        referenceVideoId={post.referenceVideoId}
                        script={post.script}
                        publishHandoff={post.publishHandoff}
                      />
                    </motion.div>
                  ))
                )}
              </div>

              <ScheduledPostsPagination
                page={postsPage}
                pageCount={postsPageCount}
                onPageChange={setPostsPage}
              />
            </motion.div>
          )}
        </AnimatePresence>
      </div>

      {/* Reschedule modal */}
      {reschedulePostId && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-[var(--scrim)] backdrop-blur-sm" onClick={() => setReschedulePostId(null)}>
          <div className="bg-[var(--surface)] rounded-2xl p-6 w-full max-w-sm overlay-shadow border border-themed" onClick={(e) => e.stopPropagation()}>
            <h3 className="text-lg font-bold text-themed mb-4 flex items-center gap-2">
              <CalendarClock className="w-5 h-5 text-[var(--color-warning)]" />
              Reschedule Post
            </h3>
            <label className="block text-sm text-themed-muted mb-2">New date &amp; time</label>
            <DateTimePicker
              value={rescheduleDate}
              onChange={(v) => setRescheduleDate(v)}
              min={format(new Date(), "yyyy-MM-dd'T'HH:mm")}
              className="w-full mb-4"
            />
            <div className="flex gap-3 justify-end">
              <button
                onClick={() => setReschedulePostId(null)}
                className="px-4 py-2 text-sm text-themed-muted hover:text-themed transition-colors"
              >
                Cancel
              </button>
              <button
                onClick={handleReschedule}
                disabled={rescheduling || !rescheduleDate}
                className="px-4 py-2 text-sm bg-[var(--color-primary)] hover:bg-[var(--color-primary-hover)] text-[var(--color-primary-foreground)] rounded-lg disabled:opacity-50 transition-colors flex items-center gap-2"
              >
                {rescheduling && <RippleLoader variant="inline" hideLabel color="current" label="Loading" size={14} />}
                Reschedule
              </button>
            </div>
          </div>
        </div>
      )}


      {/* Warmed-up-account warning — shown before every IG/TikTok/YouTube
          connect-initiation (per-platform Connect + per-account Reconnect). */}
      <ConnectWarmupWarningModal {...connectWarningProps} />

    </div>
  );
}
