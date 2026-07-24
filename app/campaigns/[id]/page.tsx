"use client";

import { useCallback, useEffect, useState, useMemo, useRef } from "react";
import { useParams, useRouter } from "next/navigation";
import Link from "next/link";
import { Card } from "@/components/shadcn/card";
import { RippleLoader } from "@/components/shadcn/ripple-loader";
import { Spinner } from "@/components/ui/Spinner";
import { Badge } from "@/components/ui/Badge";
import { DateTimePicker } from "@/components/ui/DateTimePicker";
import { VideoLinks } from "@/components/ui/VideoLinks";
import { PostCard } from "@/components/posts/PostCard";
import { ScheduledPostsPagination } from "@/components/posts/ScheduledPostsPagination";
import { InspirationSection } from "@/components/campaigns/InspirationSection";
import { CampaignStatsCard } from "@/components/campaigns/CampaignStatsCard";
import {
  ManualMatchPanel,
  creatorMatchPanelEndpoints,
} from "@/components/campaigns/ManualMatchPanel";
import { DocumentList } from "@/components/brand/DocumentList";
import { BrandThemeStyle } from "@/components/brand/BrandThemeStyle";
import { CreatorPayoutPrompt } from "@/components/creator/CreatorPayoutPrompt";
import { RequiredPlatformsNudge } from "@/components/creator/RequiredPlatformsNudge";
import { parseBrandThemeColors, readableForeground } from "@/lib/brand-theme";
import { PayoutInfoCard } from "@/components/creator/PayoutInfoCard";
import { CampaignIncomeOutlook } from "@/components/creator/CampaignIncomeOutlook";
import { CampaignLeaderboard } from "@/components/campaigns/CampaignLeaderboard";
import { CampaignCreatorLeaderboard } from "@/components/campaigns/CampaignCreatorLeaderboard";
import { CampaignFeedbackFeed } from "@/components/campaigns/CampaignFeedbackFeed";
import { CampaignAnalyticsSection } from "@/components/campaigns/analytics/CampaignAnalyticsSection";
import { SponsoredClickStats } from "@/components/campaigns/SponsoredClickStats";

import { FacebookIcon } from "@/components/ui/PlatformIcon";
import { useToast } from "@/lib/toast-context";
import { launchOAuthWithPopupFallback } from "@/lib/oauth-popup";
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
  feedPollProgressPct,
  nextStableCount,
  nextStableZeroCount,
  shouldStopFeedPoll,
} from "@/lib/oauth-connect-helpers";
import {
  calcPay,
  composeCampaignTotal,
  viewsByPlatform,
  type ViewBonusTier,
  type CpmTier,
} from "@/lib/campaign-earnings";
import { seedViewBonusTiers } from "@/lib/pay-tier-seeds";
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
  ShieldAlert,
  DollarSign,
  Eye,
  Pencil,
  Check,
  X,
  RefreshCw,
  Loader2,
  Hash,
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

type SortOption = "recent" | "upcoming" | "oldest";
type PlatformFilter = "ALL" | "instagram" | "tiktok";
type TimeRange = "7d" | "30d" | "90d";

// Scheduled Posts list is paginated client-side (campaign.scheduledPosts is
// already fully loaded with the campaign fetch — no separate limit/offset
// endpoint to page against).
const SCHEDULED_POSTS_PAGE_SIZE = 5;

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
}

interface ConnectedAccount {
  id: string;
  platform: string;
  username: string;
  platformUserId: string;
  tokenExpiresAt: string | null;
  tokenExpired?: boolean;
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
   * Stack 2: how a cross-platform video group's views feed pay math.
   * HIGHEST (default) = best platform's count; COMBINED = platforms sum.
   */
  viewAggregationMode?: string | null;
  defaultHashtags: string | null;
  notes: string | null;
  dailyVideos: number;
  /**
   * Org-only PLANNING number — optional $ cap on this cycle's spend. Never a
   * hard stop. Absent entirely (not merely null) on a brand-sponsored
   * campaign's payload — the API omits the key so a creator viewing a brand
   * campaign can never see the org's own financial planning data, on the
   * network response OR the rendered page. Present (number | null) for a
   * creator's own campaign or a COMMUNITY-org replica, both creator-owned.
   */
  budgetCap?: number | null;
  /** Brand-set required platforms (owner request 2026-07-22). Absent on
   *  stale/cached payloads → treated as no requirement. */
  requiredPlatforms?: string[];
  connectedAccounts: ConnectedAccount[];
  scheduledPosts: Post[];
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
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
  return n.toLocaleString();
}

export const CustomTooltip = ({ active, payload, label }: any) => {
  if (!active || !payload?.length) return null;
  return (
    <div className="bg-[var(--surface)] border border-themed rounded-xl p-3 text-sm shadow-xl">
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
          className="w-20 bg-black/10 dark:bg-white/10 border border-black/20 dark:border-white/20 rounded-lg px-2 py-0.5 text-xs text-themed focus:outline-none focus:border-blue-600"
          onBlur={commit}
        />
        <button type="submit" className="text-emerald-400 hover:text-emerald-300">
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

/** Spinner row shown in a platform section while an account connects. */
function ConnectingRow() {
  return (
    <div className="flex items-center gap-2 mb-2 py-2.5 px-3 rounded-xl surface-secondary border border-themed">
      <Spinner size="sm" />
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
        <div className="h-1 rounded-full bg-black/10 dark:bg-white/10 overflow-hidden">
          <div
            className="h-full bg-blue-500 rounded-full transition-[width] duration-500 ease-out"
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


/** Derive the bonus-type choice from what's actually active on the deal. */
function deriveBonusType(d: {
  viewBonuses?: ViewBonusTier[] | null;
  cpmRate?: number | null;
  cpmTiers?: CpmTier[] | null;
}): "NONE" | "VIEW_BONUSES" | "CPM" | "BOTH" {
  const bonusesActive = (d.viewBonuses ?? []).length > 0;
  const cpmActive =
    (d.cpmRate !== null && d.cpmRate !== undefined && d.cpmRate > 0) ||
    (d.cpmTiers ?? []).length > 0;
  if (bonusesActive && cpmActive) return "BOTH";
  if (bonusesActive) return "VIEW_BONUSES";
  if (cpmActive) return "CPM";
  return "NONE";
}

export default function CampaignDetailPage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const toast = useToast();
  const [campaign, setCampaign] = useState<Campaign | null>(null);
  const [isLoading, setIsLoading] = useState(true);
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
  const [editingHashtags, setEditingHashtags] = useState(false);
  const [draftHashtags, setDraftHashtags] = useState("");
  const [savingHashtags, setSavingHashtags] = useState(false);
  // "Budget & Target" card — merges the posting-target control with the new
  // budget-cap planning number (owner request: redesign into one intentional
  // card). One shared edit/save lifecycle for both fields.
  const [editingBudgetTarget, setEditingBudgetTarget] = useState(false);
  const [draftDailyVideos, setDraftDailyVideos] = useState<number | string>(1);
  // "" = no cap (clearable) while editing; saved as null.
  const [draftBudgetCap, setDraftBudgetCap] = useState<number | string>("");
  const [savingBudgetTarget, setSavingBudgetTarget] = useState(false);
  // hashtagsToast removed — using global toast instead

  // Synced videos (unified + standalone)
  const [campaignVideos, setCampaignVideos] = useState<CampaignVideo[]>([]);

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

  // Revenue editing
  const [editingRevenue, setEditingRevenue] = useState(false);
  const [draftPayment, setDraftPayment] = useState("");
  const [draftMinViews, setDraftMinViews] = useState("");
  const [draftTiers, setDraftTiers] = useState<ViewBonusTier[]>([]);
  const [draftBonusMode, setDraftBonusMode] = useState("REPLACE");
  const [draftCpmRate, setDraftCpmRate] = useState("");
  const [draftCpmViewUnit, setDraftCpmViewUnit] = useState("1000");
  const [draftCpmCap, setDraftCpmCap] = useState("");
  const [draftCpmTiers, setDraftCpmTiers] = useState<CpmTier[]>([]);
  const [draftCpmMode, setDraftCpmMode] = useState("ADD");
  const [draftCpmMinViews, setDraftCpmMinViews] = useState("");
  // Bonus lanes: view bonuses / CPM are independently toggleable (owner
  // 2026-07-22 — mix and match). BOTH is a first-class choice; a lane
  // toggled OFF clears its inputs on save.
  const [draftBonusType, setDraftBonusType] = useState<
    "NONE" | "VIEW_BONUSES" | "CPM" | "BOTH"
  >("NONE");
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
              campaignName: seeded.campaignName ?? "another campaign",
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
    // the user. If polling hasn't started by 90s, clear loading state.
    const cap = window.setTimeout(() => {
      if (!pollingActiveRef.current) {
        setConnectingPlatform(null);
        oauthPendingRef.current = false;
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
                campaignName: be.campaignName ?? "another campaign",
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
                "Couldn't link a Facebook Page. Facebook only posts through a Page you admin — open Connect in a private/incognito window, sign in as the Page admin, tick the Page, and turn ON every permission on Meta's screen.",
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
            campaignName: seeded.campaignName ?? "another campaign",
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
        setDraftPayment(String(data.paymentPerVideo ?? ""));
        setDraftMinViews(String(data.basePayMinViews || ""));
        setDraftTiers(data.viewBonuses ?? []);
        setDraftBonusMode(data.viewBonusMode ?? "REPLACE");
        setDraftCpmRate(String(data.cpmRate ?? ""));
        setDraftCpmViewUnit(String(data.cpmViewUnit ?? 1000));
        setDraftCpmCap(String(data.cpmCapViews ?? ""));
        setDraftCpmTiers(data.cpmTiers ?? []);
        setDraftCpmMode(data.cpmMode ?? "ADD");
        setDraftCpmMinViews(data.cpmMinViews ? String(data.cpmMinViews) : "");
        setDraftBonusType(deriveBonusType(data));
        setDraftHashtags(data.defaultHashtags ?? "");
        setDraftDailyVideos(data.dailyVideos ?? 1);
        setDraftBudgetCap(typeof data.budgetCap === "number" ? data.budgetCap : "");
      } else {
        router.push("/campaigns");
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
        setCampaignVideos(vd.videos ?? []);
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
        "Deactivate this campaign? It stops adding new daily planner rows and is hidden from your active surfaces. Your earnings and past posts are kept, and you can reactivate it anytime.",
      )
    )
      return;
    setTogglingActive(true);
    try {
      const res = await fetch(`/api/campaigns/${id}/archive`, { method: "POST" });
      if (!res.ok) {
        const d = await res.json().catch(() => ({}));
        toast.error(d.error ?? "Could not deactivate the campaign.");
        return;
      }
      toast.success("Campaign deactivated.");
      await fetchCampaign();
    } catch {
      toast.error("Could not deactivate the campaign.");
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
        toast.error(d.error ?? "Could not reactivate the campaign.");
        return;
      }
      toast.success("Campaign reactivated.");
      await fetchCampaign();
    } catch {
      toast.error("Could not reactivate the campaign.");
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
      toast.error("Campaign name can't be empty");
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
        toast.success("Campaign renamed");
      } else {
        const msg = typeof data.error === "string" ? data.error : "Failed to rename campaign";
        toast.error(msg);
      }
    } catch {
      toast.error("Network error: could not rename campaign");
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
        toast.success("Campaign color updated");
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
        toast.success("Default hashtags saved");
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
      // "" (cleared while editing) saves as null — clearable, per spec.
      const budgetCapValue =
        draftBudgetCap === "" ? null : Number(draftBudgetCap);
      const res = await fetch(`/api/campaigns/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          dailyVideos: Number(draftDailyVideos) || 1,
          budgetCap: budgetCapValue,
        }),
      });
      const data = await res.json();
      if (res.ok) {
        setCampaign((prev) =>
          prev ? { ...prev, dailyVideos: data.dailyVideos, budgetCap: data.budgetCap } : prev,
        );
        setEditingBudgetTarget(false);
        toast.success("Budget & target saved");
      } else {
        toast.error(data.error || "Failed to save budget & target");
      }
    } catch {
      toast.error("Failed to save budget & target");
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
          setCampaignVideos(vd.videos ?? []);
        }
        setGalleryRefreshToken((t) => t + 1);
      }, 5000);
    } finally {
      setRefreshingViews(false);
    }
  };

  const handleDisconnect = async (accountId: string) => {
    if (!confirm("Unlink this account from the campaign? The account will remain in your database for easy re-linking.")) return;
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

  const handleSaveRevenue = async () => {
    if (!campaign) return;
    setSavingRevenue(true);
    try {
      const payment = parseFloat(draftPayment);
      const minViews = parseInt(draftMinViews, 10);
      const cpmRate = parseFloat(draftCpmRate);
      const cpmViewUnit = parseInt(draftCpmViewUnit, 10);
      const cpmCap = parseInt(draftCpmCap, 10);
      const cpmMinViews = parseInt(draftCpmMinViews, 10);
      // A lane toggled OFF saves EMPTY so disabling it cleanly clears the old
      // config (its inputs are hidden in the editor anyway). Both lanes may
      // be active together (owner 2026-07-22).
      const bonusesSelected =
        draftBonusType === "VIEW_BONUSES" || draftBonusType === "BOTH";
      const cpmSelected =
        draftBonusType === "CPM" || draftBonusType === "BOTH";
      const body: Record<string, any> = {
        paymentPerVideo: isNaN(payment) ? null : payment,
        basePayMinViews: isNaN(minViews) ? 0 : minViews,
        // Both fields must be filled for a tier to persist — this also drops
        // untouched pre-seeded rows (threshold filled, bonus left blank).
        viewBonuses: bonusesSelected
          ? draftTiers.filter((t) => t.views > 0 && t.bonus > 0)
          : [],
        viewBonusMode: draftBonusMode,
        cpmRate: cpmSelected && !isNaN(cpmRate) ? cpmRate : null,
        cpmViewUnit: isNaN(cpmViewUnit) || cpmViewUnit < 1 ? 1000 : cpmViewUnit,
        cpmCapViews: cpmSelected && !isNaN(cpmCap) ? cpmCap : null,
        // A threshold of 0 is not a valid tier — drop unfinished rows.
        cpmTiers: cpmSelected ? draftCpmTiers.filter((t) => t.views > 0) : [],
        cpmMode: draftCpmMode === "REPLACE" ? "REPLACE" : "ADD",
        // An explicit 0 is a deliberate "counts from the first view" and must
        // persist as 0, not null — matching the brand editor and the override
        // API (Bugbot, PR #341). Only an empty/invalid input clears to null.
        cpmMinViews:
          cpmSelected && !isNaN(cpmMinViews) && cpmMinViews >= 0
            ? cpmMinViews
            : null,
      };
      const res = await fetch(`/api/campaigns/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      if (res.ok) {
        const updated = await res.json();
        setCampaign((prev) => prev ? { ...prev, paymentPerVideo: updated.paymentPerVideo, basePayMinViews: updated.basePayMinViews, viewBonuses: updated.viewBonuses, viewBonusMode: updated.viewBonusMode, cpmRate: updated.cpmRate, cpmViewUnit: updated.cpmViewUnit, cpmCapViews: updated.cpmCapViews, cpmTiers: updated.cpmTiers, cpmMode: updated.cpmMode, cpmMinViews: updated.cpmMinViews } : prev);
        setDraftBonusType(deriveBonusType(updated));
        setEditingRevenue(false);
        toast.success("Revenue settings saved");
      } else {
        const d = await res.json().catch(() => ({}));
        console.error("[Revenue Save] API error:", res.status, d);
        toast.error(typeof d.error === "string" ? d.error : JSON.stringify(d.error) || "Failed to save revenue settings");
      }
    } catch (err) {
      console.error("[Revenue Save] Exception:", err);
      toast.error("Failed to save revenue settings");
    } finally {
      setSavingRevenue(false);
    }
  };

  const handleUpdateViews = async (targetId: string, viewCount: number) => {
    const res = await fetch(`/api/targets/${targetId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ viewCount }),
    });
    if (res.ok) {
      setCampaign((prev) => {
        if (!prev) return prev;
        return {
          ...prev,
          scheduledPosts: prev.scheduledPosts.map((post) => ({
            ...post,
            targets: post.targets.map((t) =>
              t.id === targetId ? { ...t, viewCount } : t
            ),
          })),
        };
      });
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
  // Campaign totals compose the cpmMode ONCE on lane sums — summing the
  // per-video composed `total` would overstate REPLACE deals (sum of maxes
  // >= max of sums; Bugbot, PR #341). Row-level `total` stays a per-video
  // estimate, so under REPLACE the rows intentionally don't sum to this.
  const grandTotal = composeCampaignTotal(revenueByVideo, cpmModeVal);

  // Earnings scope toggle on the Total Earnings card. Defaults to
  // "month" — matches the finance page's default and what most users
  // want at-a-glance (current pay cycle). Day / month / lifetime.
  // A video's full pay counts toward a scope when any of its posts
  // went live on/after the scope's cutoff.
  const [earningsScope, setEarningsScope] = useState<"day" | "month" | "all">(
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
  // Budget & Target card's inline cap-usage indicator — reuses the SAME
  // this-month earnings total the "Total Earnings" stat already computes
  // (composeCampaignTotal over revenueByVideo), read-only. Mirrors the
  // 80%/100% thresholds lib/alerts/budget-cap/evaluate.ts fires alerts on,
  // purely as a display preview; this never fires an alert itself.
  const budgetCapPct =
    typeof campaign?.budgetCap === "number" && campaign.budgetCap > 0
      ? (grandTotalThisMonth / campaign.budgetCap) * 100
      : null;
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

  if (!campaign) return null;

  const posts = campaign.scheduledPosts;
  const hasPosts = posts.length > 0;

  // Published = unique videos across all connected platforms (deduplicated via thumbnail matching)
  const publishedCount = campaignVideos.length;
  const scheduledCount = posts.filter((p) => p.status === "SCHEDULED").length;
  const failedCount = posts.filter((p) => p.status === "FAILED").length;

  const instagramAccounts = campaign.connectedAccounts.filter((a) => a.platform.toLowerCase() === "instagram");
  const tiktokAccounts = campaign.connectedAccounts.filter((a) => a.platform.toLowerCase() === "tiktok");
  const youtubeAccounts = campaign.connectedAccounts.filter((a) => a.platform.toLowerCase() === "youtube");
  const facebookAccounts = campaign.connectedAccounts.filter((a) => a.platform.toLowerCase() === "facebook");

  // "Finished" posts leave the Scheduled Posts list once they're done —
  // published content shows in the per-platform sections below; cancelled /
  // rejected are dead. SCHEDULED / PUBLISHING / FAILED (needs retry) stay
  // visible and actionable.
  const FINISHED_STATUSES: readonly string[] = [
    "PUBLISHED",
    "PARTIALLY_PUBLISHED",
    "CANCELLED",
    "REJECTED",
  ];
  const filteredPosts = posts.filter((post) => {
    if (FINISHED_STATUSES.includes(post.status)) return false;
    if (platformFilter === "ALL") return true;
    return post.targets.some((t) => t.connectedAccount.platform.toLowerCase() === platformFilter);
  });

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
  const accentColor = campaign.color ?? "#2563eb";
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
          Campaigns
        </Link>
        <div className="flex items-center gap-4">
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
              {headerLogoUrl ? (
                <img
                  src={headerLogoUrl}
                  alt={`${headerOrgName || "Brand"} logo`}
                  className="h-11 w-11 shrink-0 rounded-xl object-contain shadow-sm ring-1 ring-black/5 dark:ring-white/10"
                  onError={(e) => {
                    (e.currentTarget as HTMLImageElement).style.display = "none";
                  }}
                />
              ) : (
                <div
                  className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl text-lg font-bold shadow-sm ring-1 ring-black/5 dark:ring-white/10"
                  style={{ backgroundColor: accentColor, color: accentTextColor }}
                  role="img"
                  aria-label={`${headerOrgName || "Program"} logo`}
                >
                  {headerMonogram}
                </div>
              )}
            </div>
          ) : (
            <div className="relative shrink-0">
              <button
                type="button"
                onClick={() => setColorPickerOpen((o) => !o)}
                className="w-4 h-12 rounded-full transition-transform hover:scale-110 focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-offset-[var(--background)] focus:ring-blue-500"
                style={{ backgroundColor: accentColor }}
                title="Change campaign color"
                aria-label="Change campaign color"
              />
              {colorPickerOpen && (
                <>
                  {/* click-away */}
                  <div
                    className="fixed inset-0 z-10"
                    onClick={() => setColorPickerOpen(false)}
                  />
                  <div className="absolute left-0 top-14 z-20 p-2 rounded-xl glass-panel border border-themed shadow-lg">
                    {/* Fixed-width columns (1.75rem = w-7), NOT grid-cols-4.
                        grid-cols-4 uses minmax(0,1fr) tracks, which collapse to
                        0 width inside this shrink-to-fit absolute popover —
                        stacking all 8 swatches on top of each other. Explicit
                        column tracks keep them in a clean 4×2 grid. */}
                    <div
                      className="grid gap-2"
                      style={{ gridTemplateColumns: "repeat(4, 1.75rem)" }}
                    >
                      {["#2563eb", "#3b82f6", "#8b5cf6", "#10b981", "#f59e0b", "#ef4444", "#06b6d4", "#84cc16"].map((c) => (
                        <button
                          key={c}
                          type="button"
                          disabled={savingColor}
                          onClick={() => handleSaveColor(c)}
                          className={`w-7 h-7 rounded-full transition-transform hover:scale-110 disabled:opacity-50 ${
                            (campaign.color ?? "#2563eb").toLowerCase() === c.toLowerCase()
                              ? "ring-2 ring-offset-2 ring-offset-[var(--background)] ring-themed"
                              : ""
                          }`}
                          style={{ backgroundColor: c }}
                          aria-label={`Set color ${c}`}
                        />
                      ))}
                    </div>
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
                  className="text-2xl font-bold text-themed bg-black/5 dark:bg-white/5 border border-themed focus:border-blue-600/50 rounded-lg px-2 py-0.5 focus:outline-none transition-all"
                />
                <button
                  onClick={handleSaveName}
                  disabled={savingName}
                  className="flex items-center gap-1 text-xs text-blue-500 hover:text-blue-400 border border-blue-600/30 hover:border-blue-600/50 rounded-lg px-3 py-1.5 transition-colors disabled:opacity-50"
                >
                  {savingName ? <Loader2 className="w-3 h-3 animate-spin" /> : <Check className="w-3 h-3" />}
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
                    title="Rename campaign"
                    aria-label="Rename campaign"
                  >
                    <Pencil className="w-4 h-4" />
                  </button>
                )}
              </div>
            )}
            {campaign.description && <p className="mt-1 text-themed-dim">{campaign.description}</p>}
          </div>
        </div>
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

      {/* Brand onboarding documents (only for brand campaigns) */}
      {campaign.brandId && <DocumentList campaignId={campaign.id} />}

      {/* Default Hashtags + Budget & Target — same row (owner request:
          "put these in the same row on the campaign page", extended by the
          budget-cap redesign — owner: "set a budget cap and also target
          videos a week... redesign the UI so it's more intentional"). The
          former "Daily Video Target" card is now "Budget & Target": one
          compact card housing the optional $ budget cap (a brand-only
          PLANNING number — never a hard stop) alongside the existing
          per-day posting-target control, aligned labels + tight rhythm
          instead of two disconnected fields. 1 column on mobile, 2 on md+,
          matching #864's connect grid / #847's admin same-row cards.
          items-stretch + h-full on each Card keeps both equal height so a
          long hashtag list doesn't leave the neighbor floating short. */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4 items-stretch" data-testid="hashtags-daily-target-row">
        {/* Default Hashtags */}
        <Card className="p-4 h-full min-w-0">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <Hash className="w-4 h-4 text-blue-500" />
              <span className="text-sm font-medium text-themed-muted">Default Hashtags</span>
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
                  const count = (val.match(/#\S+/g) ?? []).length;
                  if (count <= 5) setDraftHashtags(val);
                }}
                placeholder="#brand #marketing #ugc"
                rows={2}
                className="w-full bg-black/5 dark:bg-white/5 border border-themed focus:border-blue-600/50 rounded-xl px-3 py-2 text-sm text-themed focus:outline-none transition-all resize-none"
              />
              <div className="flex items-center justify-between">
                <span className={`text-xs ${(draftHashtags.match(/#\S+/g) ?? []).length >= 5 ? "text-amber-400" : "text-themed-dim"}`}>
                  {(draftHashtags.match(/#\S+/g) ?? []).length} / 5 hashtags
                </span>
                <div className="flex gap-2">
                  <button onClick={() => setEditingHashtags(false)} className="text-xs text-themed-dim hover:text-themed-muted px-2 py-1 transition-colors">
                    Cancel
                  </button>
                  <button
                    onClick={handleSaveHashtags}
                    disabled={savingHashtags}
                    className="flex items-center gap-1 text-xs text-blue-500 hover:text-blue-400 border border-blue-600/30 hover:border-blue-600/50 rounded-lg px-3 py-1.5 transition-colors disabled:opacity-50"
                  >
                    {savingHashtags ? <Loader2 className="w-3 h-3 animate-spin" /> : <Check className="w-3 h-3" />}
                    Save
                  </button>
                </div>
              </div>
            </div>
          ) : (
            <p className="mt-1 text-sm text-themed-dim break-words">
              {campaign.defaultHashtags || "No default hashtags set"}
            </p>
          )}
        </Card>

        {/* Budget & Target — redesigned (owner: "set a budget cap and also
            target videos a week... redesign the UI so it's more
            intentional"). One card, two aligned rows + one explainer line —
            replaces the old standalone "Daily Video Target" card. Budget cap
            is an ORG-only PLANNING number: optional, clearable, currency-
            formatted, and NEVER a hard stop (see the explainer copy below
            and lib/alerts/budget-cap/evaluate.ts, which is the only thing
            that reads it — to fire 80%/100% spend alerts, nothing else).
            ---
            CREATOR-ON-A-BRAND-CAMPAIGN SPLIT (owner: "Why do I see the budget
            cap on the creator side?... It's the brand's budget cap. The
            creator shouldn't have access or should not be able to view
            that."): when `brandControlled`, the entire budget-cap sub-section
            (value, usage bar, explainer line) is omitted — not shown
            read-only, not shown at all. The API already omits `budgetCap`
            from the payload for these campaigns (GET/PATCH in
            app/api/campaigns/[id]/route.ts), so this is belt-and-suspenders:
            even a stale/cached client payload that somehow carried a value
            still can't render it. Posting target stays visible read-only —
            it's informational for doing the work, same as hashtags — with
            the Edit button already gated off above. The card's own title
            reflects what it actually shows: "Posting Target" (no dollar
            content) for a brand-controlled view, "Budget & Target" otherwise. */}
        <Card className="p-4 h-full min-w-0" data-testid="budget-target-card">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              {brandControlled ? (
                <VideoIcon className="w-4 h-4 text-blue-500" />
              ) : (
                <DollarSign className="w-4 h-4 text-blue-500" />
              )}
              <span className="text-sm font-medium text-themed-muted">
                {brandControlled ? "Posting Target" : "Budget & Target"}
              </span>
            </div>
            {!editingBudgetTarget && !brandControlled && (
              <button
                onClick={() => {
                  setDraftDailyVideos(campaign.dailyVideos ?? 1);
                  setDraftBudgetCap(typeof campaign.budgetCap === "number" ? campaign.budgetCap : "");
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
                <label htmlFor="budget-cap-input" className="text-xs text-themed-dim">
                  Budget cap
                </label>
                <div className="mt-1 flex items-center gap-1.5">
                  <span className="text-sm text-themed-dim">$</span>
                  <input
                    id="budget-cap-input"
                    type="number"
                    min={0}
                    step="1"
                    inputMode="decimal"
                    placeholder="No cap"
                    value={draftBudgetCap}
                    onChange={(e) =>
                      setDraftBudgetCap(e.target.value === "" ? "" : Number(e.target.value))
                    }
                    className="w-28 bg-black/5 dark:bg-white/5 border border-themed focus:border-blue-600/50 rounded-xl px-3 py-2 text-sm text-themed focus:outline-none transition-all [appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none"
                  />
                  {draftBudgetCap !== "" && (
                    <button
                      type="button"
                      onClick={() => setDraftBudgetCap("")}
                      className="text-xs text-themed-dim hover:text-themed-muted px-1.5 py-1 transition-colors"
                    >
                      Clear
                    </button>
                  )}
                </div>
              </div>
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
                    className="w-20 bg-black/5 dark:bg-white/5 border border-themed focus:border-blue-600/50 rounded-xl px-3 py-2 text-sm text-themed focus:outline-none transition-all [appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none"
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
                  className="flex items-center gap-1 text-xs text-blue-500 hover:text-blue-400 border border-blue-600/30 hover:border-blue-600/50 rounded-lg px-3 py-1.5 transition-colors disabled:opacity-50"
                >
                  {savingBudgetTarget ? <Loader2 className="w-3 h-3 animate-spin" /> : <Check className="w-3 h-3" />}
                  Save
                </button>
              </div>
            </div>
          ) : (
            <div className="mt-3 space-y-2.5">
              {/* Budget cap — the org's own financial-planning number. Never
                  rendered for a brand-controlled view: not read-only, absent
                  entirely (owner: "The creator shouldn't have access or
                  should not be able to view that."). */}
              {!brandControlled && (
                <>
                  <div className="flex items-baseline justify-between gap-2">
                    <span className="text-xs text-themed-dim">Budget cap</span>
                    <span className="text-sm text-themed font-medium">
                      {typeof campaign.budgetCap === "number" ? `$${fmt(campaign.budgetCap)}` : "No cap set"}
                    </span>
                  </div>
                  {budgetCapPct !== null && (
                    <div>
                      <div className="h-1.5 rounded-full bg-black/5 dark:bg-white/10 overflow-hidden">
                        <div
                          className={`h-full rounded-full transition-all ${
                            budgetCapPct >= 100
                              ? "bg-red-500"
                              : budgetCapPct >= 80
                                ? "bg-amber-500"
                                : "bg-blue-500"
                          }`}
                          style={{ width: `${Math.min(100, budgetCapPct)}%` }}
                        />
                      </div>
                      <div className="mt-1 flex items-center justify-between gap-2">
                        <span className="text-[11px] text-themed-dim">
                          ${fmt(grandTotalThisMonth)} spent this cycle
                        </span>
                        {budgetCapPct >= 80 && (
                          <Badge
                            variant={budgetCapPct >= 100 ? "error" : "warning"}
                            className="px-1.5 py-0 text-[10px] leading-4"
                          >
                            {Math.round(budgetCapPct)}%
                          </Badge>
                        )}
                      </div>
                    </div>
                  )}
                </>
              )}
              <div
                className={`flex items-baseline justify-between gap-2 ${
                  brandControlled ? "" : "pt-2 border-t border-themed/60"
                }`}
              >
                <span className="text-xs text-themed-dim">Posting target</span>
                <span className="text-sm text-themed font-medium">
                  {campaign.dailyVideos ?? 1} video{(campaign.dailyVideos ?? 1) !== 1 ? "s" : ""} per day
                </span>
              </div>
              {/* Explainer is about the cap specifically — only makes sense
                  alongside it. */}
              {!brandControlled && (
                <p className="text-[11px] leading-snug text-themed-dim/80">
                  Planning numbers — the cap drives 80%/100% spend alerts; neither hard-stops posting.
                </p>
              )}
            </div>
          )}
        </Card>
      </div>

      {/* Stats */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 items-stretch" data-tutorial="campaign-stats">
        {[
          { label: "Published", value: publishedCount, icon: CheckCircle2, color: "text-emerald-400", bg: "bg-emerald-400/10" },
          { label: "Scheduled", value: scheduledCount, icon: CalendarClock, color: "text-blue-400", bg: "bg-blue-400/10" },
          { label: "Failed", value: failedCount, icon: AlertOctagon, color: "text-red-400", bg: "bg-red-400/10" },
          {
            label:
              earningsScope === "day"
                ? "Earnings (Today)"
                : earningsScope === "month"
                  ? "Earnings (This month)"
                  : "Total Earnings",
            value: `$${fmt(displayedEarnings)}`,
            icon: DollarSign,
            color: "text-emerald-400",
            bg: "bg-emerald-400/10",
            scopeToggle: true as const,
          },
        ].map((stat, i) => {
          const Icon = stat.icon;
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
              <Card className="flex items-center gap-4 p-5 min-w-0 h-full">
                <div className={`p-3 rounded-xl ${stat.bg} border border-themed shrink-0`}>
                  <Icon className={`w-5 h-5 ${stat.color}`} />
                </div>
                <div className="min-w-0 flex-1">
                  {/* flex-wrap (not justify-between on a single nowrap line):
                      at narrow card widths (e.g. lg:grid-cols-4 on medium
                      viewports) a `justify-between` row squeezes the title
                      toward 0 width via its flex-shrink auto-min-size, since
                      the 3-button toggle is shrink-0 and claims whatever
                      space it needs — the title can end up reduced to a
                      sliver of a single character sitting right against the
                      toggle (looks like the toggle is "on top of" the
                      title). Wrapping lets the toggle drop to its own line,
                      right-aligned via ml-auto, so the title is always
                      rendered at full (or gracefully truncated) width.
                      This wrap is the proven (#858, owner-verified) fix for
                      the overlap bug — kept as-is on purpose. Any resulting
                      extra line only affects this card's *intrinsic*
                      content height; the h-full/items-stretch above is what
                      keeps all four cards' *rendered* height equal so the
                      Earnings card never again reads as "bigger than the
                      others" regardless of whether the toggle wraps. */}
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                    <p className="text-xs text-themed-dim truncate">{stat.label}</p>
                    {"scopeToggle" in stat && stat.scopeToggle && (
                      <div
                        role="group"
                        aria-label="Earnings range"
                        className="flex gap-0.5 p-0.5 surface-secondary border border-themed rounded-md shrink-0 ml-auto"
                      >
                        {(["day", "month", "all"] as const).map((s) => (
                          <button
                            key={s}
                            type="button"
                            onClick={() => setEarningsScope(s)}
                            aria-pressed={earningsScope === s}
                            className={`px-1.5 py-0.5 rounded-[5px] text-[10px] font-medium transition-colors ${
                              earningsScope === s
                                ? "bg-black/10 dark:bg-white/10 text-themed"
                                : "text-themed-dim hover:text-themed-muted"
                            }`}
                          >
                            {s === "day" ? "Today" : s === "month" ? "This month" : "All time"}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                  <p className="text-2xl font-bold text-themed truncate tabular-nums">{stat.value}</p>
                </div>
              </Card>
            </motion.div>
          );
        })}
      </div>

      {/* Connected Accounts */}
      {/* (removed: the "Link All Sessions" trigger + its BatchLinkCookiesModal —
          engagement-bot cookie linking existed only for auto-warmup, which is
          disabled. The accounts page dropped its equivalent CTA the same way.) */}
      {/* Cross-platform matching banner — shown live while the matcher
          groups the freshly-synced posts after a connect. */}
      {matchingActive && (
        <div className="flex items-center gap-2.5 rounded-xl surface-secondary border border-themed px-3.5 py-2.5">
          <Loader2 className="w-4 h-4 text-blue-500 animate-spin shrink-0" />
          <span className="text-sm text-themed-muted">
            Matching videos across platforms…
          </span>
        </div>
      )}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4" data-tutorial="campaign-accounts">
        {/* Instagram */}
        <Card className="p-5">
          <div className="flex flex-wrap items-center justify-between gap-2 mb-4">
            <div className="flex items-center gap-3">
              <div className="p-2 rounded-xl bg-[var(--color-primary)]/10 border border-themed">
                <Instagram className="w-5 h-5 text-blue-400" />
              </div>
              <h3 className="font-semibold text-themed">Instagram</h3>
            </div>
            <button onClick={() => startConnect("instagram")} className="flex items-center gap-1.5 text-xs text-blue-400 hover:text-blue-300 transition-colors border border-blue-500/20 hover:border-blue-500/40 rounded-lg px-2.5 py-1.5">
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
              <button onClick={() => startConnect("instagram")} className="mt-2 text-xs text-blue-400 hover:text-blue-300 transition-colors">Connect Instagram →</button>
            </div>
          ) : (
            <div className="space-y-2">
              {instagramAccounts.map((a) => {
                const expired = a.tokenExpired || (a.tokenExpiresAt ? isBefore(new Date(a.tokenExpiresAt), new Date()) : false);
                return (
                  <div key={a.id} className="p-3 rounded-xl surface-secondary border border-themed space-y-2">
                    <div className="flex items-center justify-between">
                      <div className="flex items-center gap-2">
                        <div className={`w-1.5 h-1.5 rounded-full ${expired ? "bg-red-400" : "bg-emerald-400"}`} />
                        <span className="text-sm text-themed-muted">@{a.username}</span>
                        {expired && <div className="flex items-center gap-1 text-xs text-red-400"><ShieldAlert className="w-3 h-3" />Expired</div>}
                      </div>
                      {expired ? (
                        <button
                          onClick={() => startConnect(a.platform.toLowerCase() as "instagram" | "tiktok")}
                          className="-mr-1.5 flex h-9 w-9 items-center justify-center rounded-lg text-blue-400 hover:text-blue-300 hover:bg-black/5 dark:hover:bg-white/5 transition-colors touch-manipulation"
                          aria-label="Reconnect account"
                          title="Reconnect account"
                        >
                          <RefreshCw className="w-4 h-4" />
                        </button>
                      ) : (
                        <button onClick={() => handleDisconnect(a.id)} disabled={disconnecting === a.id} aria-label="Disconnect account" className="-mr-1.5 flex h-9 w-9 items-center justify-center rounded-lg text-themed-dim hover:text-red-400 hover:bg-black/5 dark:hover:bg-white/5 transition-colors disabled:opacity-50 touch-manipulation">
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
              <div className="p-2 rounded-xl bg-black/40 dark:bg-black/40 border border-themed">
                <TikTokIcon className="w-5 h-5 text-white" />
              </div>
              <h3 className="font-semibold text-themed">TikTok</h3>
            </div>
            <button onClick={() => startConnect("tiktok")} className="flex items-center gap-1.5 text-xs text-themed-muted hover:text-themed transition-colors border border-themed hover:border-black/20 dark:hover:border-white/20 rounded-lg px-2.5 py-1.5">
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
              <button onClick={() => startConnect("tiktok")} className="mt-2 text-xs text-themed-dim hover:text-themed-muted transition-colors">Connect TikTok →</button>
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
                      <div className="flex items-center gap-2">
                        <div className={`w-1.5 h-1.5 rounded-full ${expired ? "bg-red-400" : "bg-emerald-400"}`} />
                        <span className="text-sm text-themed-muted">@{a.username}</span>
                        {expired && <div className="flex items-center gap-1 text-xs text-red-400"><ShieldAlert className="w-3 h-3" />Expired</div>}
                      </div>
                      {expired ? (
                        <button
                          onClick={() => startConnect(a.platform.toLowerCase() as "instagram" | "tiktok")}
                          className="-mr-1.5 flex h-9 w-9 items-center justify-center rounded-lg text-blue-400 hover:text-blue-300 hover:bg-black/5 dark:hover:bg-white/5 transition-colors touch-manipulation"
                          aria-label="Reconnect account"
                          title="Reconnect account"
                        >
                          <RefreshCw className="w-4 h-4" />
                        </button>
                      ) : (
                        <button onClick={() => handleDisconnect(a.id)} disabled={disconnecting === a.id} aria-label="Disconnect account" className="-mr-1.5 flex h-9 w-9 items-center justify-center rounded-lg text-themed-dim hover:text-red-400 hover:bg-black/5 dark:hover:bg-white/5 transition-colors disabled:opacity-50 touch-manipulation">
                          <Trash2 className="w-4 h-4" />
                        </button>
                      )}
                    </div>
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
              <div className="p-2 rounded-xl bg-[var(--chart-youtube)]/15 border border-themed">
                <Youtube className="w-5 h-5 text-[var(--chart-youtube)]" />
              </div>
              <h3 className="font-semibold text-themed">YouTube</h3>
            </div>
            <button onClick={() => startConnect("youtube")} className="flex items-center gap-1.5 text-xs text-[var(--chart-youtube)] hover:opacity-80 transition-opacity border border-[var(--chart-youtube)]/20 hover:border-[var(--chart-youtube)]/40 rounded-lg px-2.5 py-1.5">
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
              <button onClick={() => startConnect("youtube")} className="mt-2 text-xs text-[var(--chart-youtube)] hover:opacity-80 transition-opacity">Connect YouTube →</button>
            </div>
          ) : (
            <div className="space-y-2">
              {youtubeAccounts.map((a) => {
                const expired = a.tokenExpired || (a.tokenExpiresAt ? isBefore(new Date(a.tokenExpiresAt), new Date()) : false);
                return (
                  <div key={a.id} className="p-3 rounded-xl surface-secondary border border-themed space-y-2">
                    <div className="flex items-center justify-between">
                      <div className="flex items-center gap-2">
                        <div className={`w-1.5 h-1.5 rounded-full ${expired ? "bg-red-400" : "bg-emerald-400"}`} />
                        <span className="text-sm text-themed-muted">{a.username}</span>
                        {expired && <div className="flex items-center gap-1 text-xs text-red-400"><ShieldAlert className="w-3 h-3" />Expired</div>}
                      </div>
                      {expired ? (
                        <button
                          onClick={() => startConnect("youtube")}
                          className="-mr-1.5 flex h-9 w-9 items-center justify-center rounded-lg text-red-400 hover:text-red-300 hover:bg-black/5 dark:hover:bg-white/5 transition-colors touch-manipulation"
                          aria-label="Reconnect account"
                          title="Reconnect account"
                        >
                          <RefreshCw className="w-4 h-4" />
                        </button>
                      ) : (
                        <button onClick={() => handleDisconnect(a.id)} disabled={disconnecting === a.id} aria-label="Disconnect account" className="-mr-1.5 flex h-9 w-9 items-center justify-center rounded-lg text-themed-dim hover:text-red-400 hover:bg-black/5 dark:hover:bg-white/5 transition-colors disabled:opacity-50 touch-manipulation">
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
              <div className="p-2 rounded-xl bg-[var(--chart-facebook)]/15 border border-themed">
                <FacebookIcon className="w-5 h-5 text-[var(--chart-facebook)]" />
              </div>
              <h3 className="font-semibold text-themed">Facebook</h3>
            </div>
            <button onClick={() => startConnect("facebook")} className="flex items-center gap-1.5 text-xs text-blue-400 hover:text-blue-300 transition-colors border border-blue-500/20 hover:border-blue-500/40 rounded-lg px-2.5 py-1.5">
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
              <p className="mt-1 mx-auto max-w-xs text-xs text-themed-dim">
                Facebook connects through a <span className="font-medium">Page you admin</span> — a personal profile won&apos;t work. Sign in as the Page admin, then tick the Page and allow every permission on Meta&apos;s screen.
              </p>
              <button onClick={() => startConnect("facebook")} className="mt-2 text-xs text-blue-400 hover:text-blue-300 transition-colors">Connect Facebook →</button>
            </div>
          ) : (
            <div className="space-y-2">
              {facebookAccounts.map((a) => {
                const expired = a.tokenExpired || (a.tokenExpiresAt ? isBefore(new Date(a.tokenExpiresAt), new Date()) : false);
                return (
                  <div key={a.id} className="p-3 rounded-xl surface-secondary border border-themed space-y-2">
                    <div className="flex items-center justify-between">
                      <div className="flex items-center gap-2">
                        <div className={`w-1.5 h-1.5 rounded-full ${expired ? "bg-red-400" : "bg-emerald-400"}`} />
                        <span className="text-sm text-themed-muted">{a.username}</span>
                        {expired && <div className="flex items-center gap-1 text-xs text-red-400"><ShieldAlert className="w-3 h-3" />Expired</div>}
                      </div>
                      {expired ? (
                        <button
                          onClick={() => startConnect("facebook")}
                          className="-mr-1.5 flex h-9 w-9 items-center justify-center rounded-lg text-blue-400 hover:text-blue-300 hover:bg-black/5 dark:hover:bg-white/5 transition-colors touch-manipulation"
                          aria-label="Reconnect account"
                          title="Reconnect account"
                        >
                          <RefreshCw className="w-4 h-4" />
                        </button>
                      ) : (
                        <button onClick={() => handleDisconnect(a.id)} disabled={disconnecting === a.id} aria-label="Disconnect account" className="-mr-1.5 flex h-9 w-9 items-center justify-center rounded-lg text-themed-dim hover:text-red-400 hover:bg-black/5 dark:hover:bg-white/5 transition-colors disabled:opacity-50 touch-manipulation">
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

      {/* Campaign engagement metrics — aggregate views/likes/comments/
          shares/saved across the campaign's connected accounts, plus the
          per-account follower/post counts. Shows up immediately after a
          campaign has connected accounts with synced PlatformPost rows. */}
      <CampaignStatsCard campaignId={id} />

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
                <button key={p} onClick={() => setChartPlatform(p)} className={`px-3 py-1 rounded-lg text-xs font-medium transition-all ${chartPlatform === p ? "bg-black/10 dark:bg-white/10 text-themed" : "text-themed-dim hover:text-themed-muted"}`}>
                  {p === "ALL" ? "All" : p.charAt(0).toUpperCase() + p.slice(1)}
                </button>
              ))}
            </div>
            <div className="flex gap-1 p-1 surface-secondary border border-themed rounded-xl">
              {(["7d", "30d", "90d"] as TimeRange[]).map((r) => (
                <button key={r} onClick={() => setTimeRange(r)} className={`px-3 py-1 rounded-lg text-xs font-medium transition-all ${timeRange === r ? "bg-black/10 dark:bg-white/10 text-themed" : "text-themed-dim hover:text-themed-muted"}`}>
                  {r}
                </button>
              ))}
            </div>
          </div>
        </div>
        <div className={`h-52 relative ${!hasPosts && !hasGraphData ? "opacity-25 pointer-events-none select-none" : ""}`}>
          <ResponsiveContainer width="100%" height="100%">
            <AreaChart data={chartData} margin={{ top: 4, right: 4, left: -20, bottom: 0 }}>
              <defs>
                <linearGradient id="igGradD" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="5%" stopColor="#E1306C" stopOpacity={0.3} />
                  <stop offset="95%" stopColor="#E1306C" stopOpacity={0} />
                </linearGradient>
                <linearGradient id="ttGradD" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="5%" stopColor="#6366f1" stopOpacity={0.3} />
                  <stop offset="95%" stopColor="#6366f1" stopOpacity={0} />
                </linearGradient>
              </defs>
              <CartesianGrid strokeDasharray="3 3" stroke="var(--glass-border)" />
              <XAxis dataKey="date" tick={{ fill: "var(--glass-text-muted)", fontSize: 11 }} axisLine={false} tickLine={false} interval={timeRange === "7d" ? 0 : timeRange === "30d" ? 4 : 13} />
              <YAxis allowDecimals={false} tick={{ fill: "var(--glass-text-muted)", fontSize: 11 }} axisLine={false} tickLine={false} />
              {(hasPosts || hasGraphData) && <Tooltip content={<CustomTooltip />} />}
              {(chartPlatform === "ALL" || chartPlatform === "instagram") && <Area type="monotone" dataKey="instagram" stroke="#E1306C" strokeWidth={2} fill="url(#igGradD)" dot={false} />}
              {(chartPlatform === "ALL" || chartPlatform === "tiktok") && <Area type="monotone" dataKey="tiktok" stroke="#6366f1" strokeWidth={2} fill="url(#ttGradD)" dot={false} />}
            </AreaChart>
          </ResponsiveContainer>
          {!hasPosts && !hasGraphData && (
            <div className="absolute inset-0 flex items-center justify-center">
              <div className="text-center">
                <VideoIcon className="w-8 h-8 mx-auto mb-2 text-themed-muted" />
                <p className="text-sm text-themed-muted font-medium">No posts yet</p>
                <Link href="/posts/create" className="text-xs text-blue-500 hover:text-blue-400 transition-colors mt-1 inline-block">Schedule your first post →</Link>
              </div>
            </div>
          )}
        </div>
      </Card>

      {/* Revenue Tracking */}
      <Card className="p-5">
        <div className="flex items-center justify-between mb-5">
          <div className="flex items-center gap-3">
            <div className="p-2 rounded-xl bg-emerald-500/10 border border-emerald-500/20">
              <DollarSign className="w-5 h-5 text-emerald-400" />
            </div>
            <h2 className="text-base font-semibold text-themed">Revenue Tracking</h2>
          </div>
          {brandControlled ? (
            <span className="text-[10px] uppercase tracking-wider px-2 py-1 rounded-md border border-themed text-themed-dim">
              Set by {campaign.brand?.brandName ?? campaign.brand?.name ?? "brand"}
            </span>
          ) : !editingRevenue ? (
            <button onClick={() => setEditingRevenue(true)} className="flex items-center gap-1.5 text-xs text-themed-muted hover:text-themed transition-colors border border-themed hover:border-black/20 dark:hover:border-white/20 rounded-lg px-3 py-1.5">
              <Pencil className="w-3.5 h-3.5" />
              Edit
            </button>
          ) : (
            <div className="flex gap-2">
              <button onClick={() => { setEditingRevenue(false); setDraftPayment(String(campaign.paymentPerVideo ?? "")); setDraftMinViews(String(campaign.basePayMinViews || "")); setDraftTiers(campaign.viewBonuses ?? []); setDraftBonusMode(campaign.viewBonusMode ?? "REPLACE"); setDraftCpmRate(String(campaign.cpmRate ?? "")); setDraftCpmViewUnit(String(campaign.cpmViewUnit ?? 1000)); setDraftCpmCap(String(campaign.cpmCapViews ?? "")); setDraftCpmTiers(campaign.cpmTiers ?? []); setDraftCpmMode(campaign.cpmMode ?? "ADD"); setDraftCpmMinViews(campaign.cpmMinViews ? String(campaign.cpmMinViews) : ""); setDraftBonusType(deriveBonusType(campaign)); }} className="text-xs text-themed-dim hover:text-themed-muted border border-themed rounded-lg px-3 py-1.5 transition-colors">
                Cancel
              </button>
              <button onClick={handleSaveRevenue} disabled={savingRevenue} className="flex items-center gap-1.5 text-xs text-emerald-400 hover:text-emerald-300 border border-emerald-500/30 hover:border-emerald-500/50 rounded-lg px-3 py-1.5 transition-colors disabled:opacity-50">
                <Check className="w-3.5 h-3.5" />
                {savingRevenue ? "Saving…" : "Save"}
              </button>
            </div>
          )}
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
          {/* Settings */}
          <div className="space-y-4">
            {/* Campaign status — deactivate (soft-archive) / reactivate */}
            <div className="rounded-xl border border-themed p-3">
              <div className="flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <p className="text-sm font-medium text-themed">
                    {campaign?.archivedAt ? "Deactivated" : "Active"}
                  </p>
                  <p className="text-xs text-themed-dim mt-0.5">
                    {campaign?.archivedAt
                      ? "No new daily rows and hidden from active surfaces. Past posts & earnings are kept — reactivate anytime."
                      : "Deactivating stops new daily planner rows and hides this campaign from active surfaces. Earnings & past posts stay intact; it's reversible."}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={campaign?.archivedAt ? handleReactivate : handleDeactivate}
                  disabled={togglingActive || !campaign}
                  className={`shrink-0 text-xs font-semibold px-3 py-1.5 rounded-lg border transition-colors disabled:opacity-50 ${
                    campaign?.archivedAt
                      ? "border-blue-600 text-blue-500 hover:bg-blue-600/10"
                      : "border-amber-500/50 text-amber-500 hover:bg-amber-500/10"
                  }`}
                >
                  {togglingActive
                    ? "…"
                    : campaign?.archivedAt
                      ? "Reactivate"
                      : "Deactivate"}
                </button>
              </div>
            </div>

            <div>
              <label className="text-xs text-themed-dim mb-1.5 block">Base pay per video</label>
              {editingRevenue ? (
                <div className="relative">
                  <span className="absolute left-3 top-1/2 -translate-y-1/2 text-themed-dim text-sm">$</span>
                  <input
                    type="number"
                    min="0"
                    step="0.01"
                    placeholder="0.00"
                    value={draftPayment}
                    onChange={(e) => setDraftPayment(e.target.value)}
                    className="w-full bg-black/5 dark:bg-white/5 border border-themed focus:border-black/30 dark:focus:border-white/30 focus:ring-1 focus:ring-black/30 dark:focus:ring-white/30 rounded-xl pl-7 pr-4 py-2.5 text-themed text-sm focus:outline-none transition-all"
                  />
                </div>
              ) : (
                <p className="text-2xl font-bold text-themed">${fmt(payPerVideo)}</p>
              )}
            </div>

            <div>
              <label className="text-xs text-themed-dim mb-1.5 block">Minimum views for base pay</label>
              {editingRevenue ? (
                <input
                  type="number"
                  min="0"
                  step="1"
                  placeholder="0 (no minimum)"
                  value={draftMinViews}
                  onChange={(e) => setDraftMinViews(e.target.value)}
                  className="w-full bg-black/5 dark:bg-white/5 border border-themed focus:border-black/30 dark:focus:border-white/30 focus:ring-1 focus:ring-black/30 dark:focus:ring-white/30 rounded-xl px-4 py-2.5 text-themed text-sm focus:outline-none transition-all"
                />
              ) : (
                <p className="text-sm text-themed-muted">
                  {(campaign?.basePayMinViews ?? 0) > 0
                    ? `${fmtViews(campaign!.basePayMinViews)} views required`
                    : "No minimum"}
                </p>
              )}
            </div>

            {/* Bonus components — independently toggleable lanes (owner
                2026-07-22): view bonuses and CPM pay mix and match on top of
                base pay. Both off = base pay only. */}
            {editingRevenue && (
              <div>
                <label className="text-xs text-themed-dim mb-1.5 block">Bonus components</label>
                <p className="text-xs text-themed-dim mb-2">
                  Mix and match on top of base pay: view bonuses, CPM pay,
                  both together, or neither.
                </p>
                <div className="flex flex-wrap gap-2" role="group" aria-label="Bonus components">
                  {(
                    [
                      ["VIEW_BONUSES", "View bonuses"],
                      ["CPM", "CPM pay"],
                    ] as const
                  ).map(([value, label]) => {
                    const active =
                      draftBonusType === value || draftBonusType === "BOTH";
                    const otherActive =
                      draftBonusType === "BOTH" ||
                      (value === "VIEW_BONUSES"
                        ? draftBonusType === "CPM"
                        : draftBonusType === "VIEW_BONUSES");
                    return (
                      <button
                        key={value}
                        type="button"
                        onClick={() => {
                          const other =
                            value === "VIEW_BONUSES" ? "CPM" : "VIEW_BONUSES";
                          setDraftBonusType(
                            active
                              ? otherActive
                                ? other
                                : "NONE"
                              : otherActive
                                ? "BOTH"
                                : value,
                          );
                          // Enabling view bonuses with NO tiers yet pre-seeds
                          // the five common thresholds so the user only types
                          // the pay amounts. Rows left with a blank/0 bonus are
                          // dropped on save (handleSaveRevenue); existing tiers
                          // are never overwritten.
                          if (value === "VIEW_BONUSES" && !active) {
                            setDraftTiers((tiers) =>
                              tiers.length === 0 ? seedViewBonusTiers() : tiers,
                            );
                          }
                        }}
                        aria-pressed={active}
                        className={`text-xs px-2.5 py-1 rounded-md transition-colors ${active ? "bg-blue-600 text-white" : "text-themed-muted hover:text-themed border border-themed"}`}
                      >
                        {label}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {/* CPM component — combinable with view bonuses */}
            {(!editingRevenue || draftBonusType === "CPM" || draftBonusType === "BOTH") && (
            <div>
              <div className="flex items-center justify-between mb-2">
                <div>
                  <label className="text-xs text-themed-dim">CPM pay (per views)</label>
                  <p className="text-xs text-themed-dim mt-0.5">
                    Pays per view block, e.g. $2 per 1,000 views
                  </p>
                </div>
                {editingRevenue && (
                  <button
                    type="button"
                    onClick={() => setDraftCpmTiers((t) => [...t, { views: 0, ratePerUnit: 0 }])}
                    className="flex items-center gap-1 text-xs text-blue-500 hover:text-blue-400 transition-colors"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    Add CPM tier
                  </button>
                )}
              </div>
              {editingRevenue ? (
                <div className="space-y-2">
                  <div className="flex items-center gap-2">
                    <div className="relative flex-1">
                      <span className="absolute left-2.5 top-1/2 -translate-y-1/2 text-themed-dim text-xs">$</span>
                      <input
                        type="number"
                        min="0"
                        step="0.01"
                        placeholder="Rate"
                        aria-label="CPM rate in dollars"
                        value={draftCpmRate}
                        onChange={(e) => setDraftCpmRate(e.target.value)}
                        className="w-full bg-black/5 dark:bg-white/5 border border-themed focus:border-black/30 dark:focus:border-white/30 rounded-xl pl-7 pr-3 py-2 text-themed text-xs focus:outline-none transition-all"
                      />
                    </div>
                    <span className="text-themed-dim text-xs shrink-0">per</span>
                    <input
                      type="number"
                      min="1"
                      placeholder="1000"
                      aria-label="CPM view unit"
                      value={draftCpmViewUnit}
                      onChange={(e) => setDraftCpmViewUnit(e.target.value)}
                      className="flex-1 bg-black/5 dark:bg-white/5 border border-themed focus:border-black/30 dark:focus:border-white/30 rounded-xl px-3 py-2 text-themed text-xs focus:outline-none transition-all"
                    />
                    <span className="text-themed-dim text-xs shrink-0">views</span>
                  </div>
                  <div className="relative">
                    <Eye className="absolute left-2.5 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-themed-dim" />
                    <input
                      type="number"
                      min="0"
                      placeholder="View cap: flat rate stops here (optional)"
                      aria-label="CPM view cap"
                      value={draftCpmCap}
                      onChange={(e) => setDraftCpmCap(e.target.value)}
                      className="w-full bg-black/5 dark:bg-white/5 border border-themed focus:border-black/30 dark:focus:border-white/30 rounded-xl pl-8 pr-3 py-2 text-themed text-xs focus:outline-none transition-all"
                    />
                  </div>
                  {draftCpmTiers.map((tier, i) => (
                    <div key={i} className="flex items-center gap-2">
                      <div className="relative flex-1">
                        <Eye className="absolute left-2.5 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-themed-dim" />
                        <input
                          type="number"
                          min="0"
                          placeholder="Above views"
                          aria-label="CPM tier views threshold"
                          value={tier.views || ""}
                          onChange={(e) => setDraftCpmTiers((ts) => ts.map((t, j) => j === i ? { ...t, views: parseInt(e.target.value) || 0 } : t))}
                          className="w-full bg-black/5 dark:bg-white/5 border border-themed focus:border-black/30 dark:focus:border-white/30 rounded-xl pl-8 pr-3 py-2 text-themed text-xs focus:outline-none transition-all"
                        />
                      </div>
                      <span className="text-themed-dim text-xs shrink-0">→</span>
                      <div className="relative flex-1">
                        <span className="absolute left-2.5 top-1/2 -translate-y-1/2 text-themed-dim text-xs">$</span>
                        <input
                          type="number"
                          min="0"
                          step="0.01"
                          placeholder="Rate"
                          aria-label="CPM tier rate per unit"
                          value={tier.ratePerUnit || ""}
                          onChange={(e) => setDraftCpmTiers((ts) => ts.map((t, j) => j === i ? { ...t, ratePerUnit: parseFloat(e.target.value) || 0 } : t))}
                          className="w-full bg-black/5 dark:bg-white/5 border border-themed focus:border-black/30 dark:focus:border-white/30 rounded-xl pl-7 pr-3 py-2 text-themed text-xs focus:outline-none transition-all"
                        />
                      </div>
                      <button onClick={() => setDraftCpmTiers((ts) => ts.filter((_, j) => j !== i))} className="text-themed-dim hover:text-red-400 transition-colors shrink-0" aria-label="Remove CPM tier">
                        <X className="w-4 h-4" />
                      </button>
                    </div>
                  ))}
                  {/* CPM mode: add on top of base pay vs replace it */}
                  <div className="flex items-center gap-2 flex-wrap p-2.5 rounded-lg surface-secondary border border-themed">
                    <span className="text-xs text-themed-dim shrink-0">CPM mode:</span>
                    <button
                      type="button"
                      onClick={() => setDraftCpmMode("ADD")}
                      aria-pressed={draftCpmMode === "ADD"}
                      className={`text-xs px-2.5 py-1 rounded-md transition-colors ${draftCpmMode === "ADD" ? "bg-blue-600 text-white" : "text-themed-muted hover:text-themed border border-themed"}`}
                    >
                      Adds to base pay
                    </button>
                    <button
                      type="button"
                      onClick={() => setDraftCpmMode("REPLACE")}
                      aria-pressed={draftCpmMode === "REPLACE"}
                      className={`text-xs px-2.5 py-1 rounded-md transition-colors ${draftCpmMode === "REPLACE" ? "bg-blue-600 text-white" : "text-themed-muted hover:text-themed border border-themed"}`}
                    >
                      Replaces base pay, creator gets the higher
                    </button>
                  </div>
                  {/* CPM starting floor */}
                  <div>
                    <label className="text-xs text-themed-dim mb-1 block">
                      CPM starts counting after this many views (0 or empty = from the first view)
                    </label>
                    <input
                      type="number"
                      min="0"
                      step="1"
                      placeholder="e.g. 10000"
                      aria-label="CPM starts counting after views"
                      value={draftCpmMinViews}
                      onChange={(e) => setDraftCpmMinViews(e.target.value)}
                      className="w-full bg-black/5 dark:bg-white/5 border border-themed focus:border-black/30 dark:focus:border-white/30 rounded-xl px-3 py-2 text-themed text-xs focus:outline-none transition-all"
                    />
                  </div>
                </div>
              ) : hasCpm ? (
                <div className="space-y-1.5">
                  <div className="flex items-center gap-1.5 flex-wrap">
                    <span className="text-[10px] px-2 py-0.5 rounded-full bg-blue-600/10 text-blue-400 border border-blue-600/20">
                      {cpmModeVal === "REPLACE"
                        ? "Replaces base pay, creator gets the higher"
                        : "Adds to base pay"}
                    </span>
                    {cpmMinViewsVal !== null && cpmMinViewsVal > 0 && (
                      <span className="text-[10px] px-2 py-0.5 rounded-full bg-blue-600/10 text-blue-400 border border-blue-600/20">
                        Starts counting after {fmtViews(cpmMinViewsVal)} views
                      </span>
                    )}
                  </div>
                  {cpmRateVal !== null && cpmRateVal > 0 && (
                    <p className="text-sm text-themed-muted">
                      <span className="text-blue-400 font-medium">${fmt(cpmRateVal)}</span>
                      {" "}per {fmtViews(cpmViewUnitVal)} views
                      {cpmCapViewsVal && cpmCapViewsVal > 0
                        ? ` up to ${fmtViews(cpmCapViewsVal)} views`
                        : ""}
                    </p>
                  )}
                  {cpmTiersVal.map((tier, i) => (
                    <div key={i} className="flex items-center gap-3 text-sm">
                      <div className="flex items-center gap-1.5 text-themed-muted">
                        <Eye className="w-3.5 h-3.5 text-blue-500" />
                        <span>Above {fmtViews(tier.views)} views</span>
                      </div>
                      <span className="text-themed-dim">→</span>
                      <span className="text-blue-400 font-medium">${fmt(tier.ratePerUnit)} / {fmtViews(cpmViewUnitVal)}</span>
                    </div>
                  ))}
                </div>
              ) : (
                <p className="text-sm text-themed-dim italic">No CPM pay set</p>
              )}
            </div>
            )}

            {/* View pay tiers — combinable with CPM */}
            {(!editingRevenue || draftBonusType === "VIEW_BONUSES" || draftBonusType === "BOTH") && (
            <div>
              <div className="flex items-center justify-between mb-2">
                <div>
                  <label className="text-xs text-themed-dim">View pay tiers</label>
                  <p className="text-xs text-themed-dim mt-0.5">
                    {(editingRevenue ? draftBonusMode : bonusMode) === "ADD"
                      ? "Bonus adds onto base pay when views threshold is met"
                      : "Replaces base pay when views threshold is met"}
                  </p>
                </div>
                {editingRevenue && (
                  <button
                    type="button"
                    onClick={() => setDraftTiers((t) => [...t, { views: 0, bonus: 0 }])}
                    className="flex items-center gap-1 text-xs text-blue-500 hover:text-blue-400 transition-colors"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    Add tier
                  </button>
                )}
              </div>

              {/* Bonus mode toggle */}
              {editingRevenue && (
                <div className="flex items-center gap-3 mb-3 p-2.5 rounded-lg surface-secondary border border-themed">
                  <span className="text-xs text-themed-dim">Bonus mode:</span>
                  <button
                    type="button"
                    onClick={() => setDraftBonusMode("REPLACE")}
                    className={`text-xs px-2.5 py-1 rounded-md transition-colors ${draftBonusMode === "REPLACE" ? "bg-blue-600 text-white" : "text-themed-muted hover:text-themed border border-themed"}`}
                  >
                    Replaces base pay
                  </button>
                  <button
                    type="button"
                    onClick={() => setDraftBonusMode("ADD")}
                    className={`text-xs px-2.5 py-1 rounded-md transition-colors ${draftBonusMode === "ADD" ? "bg-blue-600 text-white" : "text-themed-muted hover:text-themed border border-themed"}`}
                  >
                    Adds to base pay
                  </button>
                </div>
              )}
              {!editingRevenue && bonusTiers.length > 0 && (
                <div className="mb-2">
                  <span className="text-[10px] px-2 py-0.5 rounded-full bg-blue-600/10 text-blue-400 border border-blue-600/20">
                    {bonusMode === "ADD" ? "Adds to base pay" : "Replaces base pay"}
                  </span>
                </div>
              )}

              {editingRevenue ? (
                <div className="space-y-2">
                  {draftTiers.length === 0 && (
                    <p className="text-xs text-themed-dim italic">No view pay tiers yet. Click "Add tier" to create one.</p>
                  )}
                  {draftTiers.map((tier, i) => (
                    <div key={i} className="flex items-center gap-2">
                      <div className="relative flex-1">
                        <Eye className="absolute left-2.5 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-themed-dim" />
                        <input
                          type="number"
                          min="0"
                          placeholder="Views"
                          value={tier.views || ""}
                          onChange={(e) => setDraftTiers((ts) => ts.map((t, j) => j === i ? { ...t, views: parseInt(e.target.value) || 0 } : t))}
                          className="w-full bg-black/5 dark:bg-white/5 border border-themed focus:border-black/30 dark:focus:border-white/30 rounded-xl pl-8 pr-3 py-2 text-themed text-xs focus:outline-none transition-all"
                        />
                      </div>
                      <span className="text-themed-dim text-xs shrink-0">→</span>
                      <div className="relative flex-1">
                        <span className="absolute left-2.5 top-1/2 -translate-y-1/2 text-themed-dim text-xs">$</span>
                        <input
                          type="number"
                          min="0"
                          step="0.01"
                          placeholder="Pay"
                          value={tier.bonus || ""}
                          onChange={(e) => setDraftTiers((ts) => ts.map((t, j) => j === i ? { ...t, bonus: parseFloat(e.target.value) || 0 } : t))}
                          className="w-full bg-black/5 dark:bg-white/5 border border-themed focus:border-black/30 dark:focus:border-white/30 rounded-xl pl-7 pr-3 py-2 text-themed text-xs focus:outline-none transition-all"
                        />
                      </div>
                      <button onClick={() => setDraftTiers((ts) => ts.filter((_, j) => j !== i))} className="text-themed-dim hover:text-red-400 transition-colors shrink-0">
                        <X className="w-4 h-4" />
                      </button>
                    </div>
                  ))}
                </div>
              ) : (
                <div className="space-y-1.5">
                  {bonusTiers.length === 0 ? (
                    <p className="text-sm text-themed-dim italic">No view pay tiers set</p>
                  ) : (
                    [...bonusTiers].sort((a, b) => a.views - b.views).map((tier, i) => (
                      <div key={i} className="flex items-center gap-3 text-sm">
                        <div className="flex items-center gap-1.5 text-themed-muted">
                          <Eye className="w-3.5 h-3.5 text-blue-500" />
                          <span>{fmtViews(tier.views)} views</span>
                        </div>
                        <span className="text-themed-dim">→</span>
                        <span className="text-emerald-400 font-medium">${fmt(tier.bonus)}</span>
                      </div>
                    ))
                  )}
                </div>
              )}
            </div>
            )}
          </div>

          {/* Earnings breakdown — grouped by tier */}
          <div className="bg-black/[0.03] dark:bg-white/[0.03] border border-themed rounded-xl p-4 space-y-3">
            <h3 className="text-xs text-themed-dim uppercase tracking-wider mb-3">Earnings breakdown</h3>

            {revenueByVideo.length === 0 ? (
              <p className="text-sm text-themed-dim italic">No posted videos yet</p>
            ) : (
              <div className="space-y-2">
                {/* Base pay tier */}
                {tierSummary.base.count > 0 && (
                  <div className="flex justify-between items-center text-sm">
                    <div className="flex items-center gap-2 text-themed-muted">
                      <span className="text-xs px-2 py-0.5 rounded-md surface-secondary border border-themed font-medium">Base</span>
                      <span>{tierSummary.base.count} video{tierSummary.base.count !== 1 ? "s" : ""} × ${fmt(payPerVideo)}</span>
                    </div>
                    <span className="text-themed font-medium">${fmt(tierSummary.base.subtotal)}</span>
                  </div>
                )}
                {/* View bonus tiers */}
                {tierSummary.tiers.map((t) => (
                  t.count > 0 && (
                    <div key={t.tier.views} className="flex justify-between items-center text-sm">
                      <div className="flex items-center gap-2 text-themed-muted">
                        <span className="text-xs px-2 py-0.5 rounded-md bg-emerald-500/10 border border-emerald-500/20 text-emerald-400 font-medium">{fmtViews(t.tier.views)}+</span>
                        <span>{t.count} video{t.count !== 1 ? "s" : ""} × ${fmt(t.tier.bonus)}</span>
                      </div>
                      <span className="text-emerald-400 font-medium">${fmt(t.subtotal)}</span>
                    </div>
                  )
                ))}
                {/* CPM earnings — its own line so rows still sum to the total */}
                {tierSummary.cpmTotal > 0 && (
                  <div className="flex justify-between items-center text-sm">
                    <div className="flex items-center gap-2 text-themed-muted">
                      <span className="text-xs px-2 py-0.5 rounded-md bg-blue-500/10 border border-blue-500/20 text-blue-400 font-medium">CPM</span>
                      <span>
                        {cpmRateVal !== null && cpmRateVal > 0
                          ? `$${fmt(cpmRateVal)} / ${fmtViews(cpmViewUnitVal)} views`
                          : "tiered rate"}
                      </span>
                    </div>
                    <span className="text-blue-400 font-medium">${fmt(tierSummary.cpmTotal)}</span>
                  </div>
                )}
              </div>
            )}

            <div className="border-t border-themed pt-3 flex justify-between">
              <span className="font-semibold text-themed-muted">Total Earned</span>
              <span className="font-bold text-xl text-emerald-400">${fmt(grandTotal)}</span>
            </div>
          </div>
        </div>

        {/* Display-only Current / Projected / Realistic — same lib math as
            the finances page, scoped to this campaign (never feeds payouts). */}
        <CampaignIncomeOutlook campaignId={campaign.id} />
      </Card>

      {/* Video Inspiration — Pro only */}
      <div className="relative">
        {!isPro && (
          <div className="absolute inset-0 z-10 flex items-center justify-center bg-gray-400/30 dark:bg-gray-700/40 rounded-xl backdrop-blur-[2px]">
            <Link href="/pricing" className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-blue-600 text-white text-xs font-medium hover:bg-blue-500 transition-colors">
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
                  className="flex items-center gap-1.5 text-xs text-themed-muted hover:text-themed disabled:opacity-40 disabled:pointer-events-none transition-colors border border-themed hover:border-black/20 dark:hover:border-white/20 rounded-lg px-3 py-1.5"
                  title={
                    refreshIsAdmin
                      ? "Unlimited refreshes (admin)"
                      : `${refreshesRemaining} refresh${refreshesRemaining !== 1 ? "es" : ""} remaining today`
                  }
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${refreshingViews ? "animate-spin" : ""}`} />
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
              />
            </motion.div>
          )}
        </AnimatePresence>
      </div>

      {/* Scheduled Posts — moved below Posted Videos (owner request). Count
          badge always shows the TOTAL (sortedPosts.length), never the
          current page's count; the list itself renders only the current
          page's 5 rows (pagedPosts). */}
      <div data-tutorial="campaign-posts">
        <button
          onClick={() => setPostsOpen(!postsOpen)}
          className="flex items-center gap-3 w-full mb-5"
        >
          <ChevronDown className={`w-5 h-5 text-themed-dim transition-transform ${postsOpen ? "" : "-rotate-90"}`} />
          <h2 className="text-xl font-bold text-themed flex-1 text-left">Scheduled Posts</h2>
          <span className="text-xs text-themed-dim">{sortedPosts.length} post{sortedPosts.length !== 1 ? "s" : ""}</span>
        </button>

        <AnimatePresence initial={false}>
          {postsOpen && (
            <motion.div
              initial={{ opacity: 0, height: 0 }}
              animate={{ opacity: 1, height: "auto" }}
              exit={{ opacity: 0, height: 0 }}
              className="overflow-hidden"
            >
              <div className="flex flex-wrap gap-2 mb-4">
                <div className="flex gap-1 p-1 glass-panel rounded-xl">
                  {(["ALL", "instagram", "tiktok"] as PlatformFilter[]).map((f) => (
                    <button key={f} onClick={() => setPlatformFilter(f)} className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-all ${platformFilter === f ? "bg-black/10 dark:bg-white/10 text-themed" : "text-themed-dim hover:text-themed-muted"}`}>
                      {f === "ALL" ? "All Platforms" : f.charAt(0).toUpperCase() + f.slice(1)}
                    </button>
                  ))}
                </div>
                <div className="flex gap-1 p-1 glass-panel rounded-xl">
                  {([{ value: "recent", label: "Recent" }, { value: "upcoming", label: "Upcoming" }, { value: "oldest", label: "Oldest" }] as { value: SortOption; label: string }[]).map((s) => (
                    <button key={s.value} onClick={() => setSort(s.value)} className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-all ${sort === s.value ? "bg-black/10 dark:bg-white/10 text-themed" : "text-themed-dim hover:text-themed-muted"}`}>
                      {s.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="space-y-3">
                {sortedPosts.length === 0 ? (
                  <div className="py-16 text-center text-themed-dim border border-dashed border-themed rounded-2xl glass-panel">
                    <VideoIcon className="w-10 h-10 mx-auto mb-3 text-themed-dim" />
                    <p>No scheduled posts found.</p>
                    <Link href="/posts/create" className="inline-block mt-3 text-blue-500 hover:text-blue-400 text-sm transition-colors">Schedule a post →</Link>
                  </div>
                ) : (
                  pagedPosts.map((post, i) => (
                    <motion.div
                      key={post.id}
                      initial={{ opacity: 0, x: -10 }}
                      animate={{ opacity: 1, x: 0 }}
                      transition={{ delay: i * 0.04 }}
                    >
                      <PostCard
                        id={post.id}
                        description={post.description}
                        status={post.status}
                        video={post.video}
                        targets={post.targets}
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
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-sm" onClick={() => setReschedulePostId(null)}>
          <div className="bg-[var(--surface)] rounded-2xl p-6 w-full max-w-sm shadow-2xl border border-themed" onClick={(e) => e.stopPropagation()}>
            <h3 className="text-lg font-bold text-themed mb-4 flex items-center gap-2">
              <CalendarClock className="w-5 h-5 text-amber-600 dark:text-amber-400" />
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
                className="px-4 py-2 text-sm bg-blue-600 hover:bg-blue-500 text-white rounded-lg disabled:opacity-50 transition-colors flex items-center gap-2"
              >
                {rescheduling && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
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
