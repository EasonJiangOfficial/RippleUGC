"use client";

import { useState, useEffect, useCallback, useRef } from "react";
import type { KeyboardEvent, ReactNode } from "react";
import {
  Ban,
  DollarSign,
  Info,
  ExternalLink,
  Instagram,
  Eye,

  Link2,
  Link2Off,
  X,
  Plus,
} from "lucide-react";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/shadcn/tooltip";
import { getPlatformVideoUrl, formatHandle } from "@/lib/platform-display";
import {
  FacebookIcon,
  TikTokIcon,
  YouTubeIcon,
} from "@/components/ui/PlatformIcon";
import { Card } from "@/components/shadcn/card";
import { SlideoutPanel } from "@/components/ui/SlideoutPanel";
import { RippleLoader } from "@/components/shadcn/ripple-loader";
import { PostThumbnail } from "@/components/posts/PostThumbnail";
import { ScheduledPostsPagination } from "@/components/posts/ScheduledPostsPagination";
import { useToast } from "@/lib/toast-context";
import { formatViewCount, formatCompactCount } from "@/lib/format-views";
import { isRowViewsFrozen } from "@/lib/campaigns/deal-view-window";
import {
  emptySelection,
  selectPost,
  removeCommitted,
  removeFromDraft,
  draftPostIds,
  committedPostIds,
  isDraftComplete,
  finalizeMatches,
  pendingMatchCount,
  selectionFromMatches,
  type MatchSelection,
  type MatchPlatform,
} from "@/lib/matching/match-draft";
import {
  sortMatchGroupsByMostRecent,
  sortMatchGroupsByOldest,
  sortMatchGroupsByMostViews,
  sortMatchGroupsByLeastViews,
} from "@/lib/matching/sort";

// ─── Endpoints ──────────────────────────────────────────────────────────────

/**
 * URL builders for the matching API family this panel drives.
 *
 * The panel itself is surface-agnostic: the CREATOR side points it at the
 * /api/unified-videos family (scoped by campaignId), and the BRAND side points
 * it at /api/brand/creators/[id]/matching (scoped server-side to the brand's
 * campaign + one creator). Both families return identical response shapes, so
 * everything else in the panel — the match-draft state machine, sorting,
 * partial-submit retry — is shared verbatim.
 */
export interface MatchPanelEndpoints {
  /** GET — matched groups list ({ items: MatchedGroup[] }). */
  matchedUrl: string;
  /** GET — unmatched posts ({ items: UnmatchedPost[] }), optionally filtered
   *  to one platform (the missing-platform picker passes its platform). */
  unmatchedUrl: (platform?: MatchPlatform) => string;
  /** POST { platformPostIds } — create ONE group per committed match. */
  createUrl: string;
  /** POST { platformPostId } — add a post to an existing group. */
  addLinkUrl: (groupId: string) => string;
  /** DELETE — remove one post (link) from a group. */
  removeLinkUrl: (groupId: string, linkId: string) => string;
  /**
   * GET — the canonical per-video earnings breakdown for this scope
   * (lib/video-earnings buildVideoEarningsBreakdown payload: { videos,
   * totalEarnings, ... }). Drives the payout chip on every group/video card
   * and the total in the panel header. The numbers are IDENTICAL on both
   * sides (creator: /api/campaigns/[id]/videos/earnings, brand:
   * /api/brand/creators/[id]/videos) — same shared pay math, different authz
   * lens. Optional: when absent (or the fetch fails) the panel simply shows
   * no money, never an error — matching always works without it.
   */
  earningsUrl?: string;
  /**
   * GET — the SELF-HEALING thumbnail endpoint for one PlatformPost row id
   * (B4: TikTok/IG CDN thumbnails expire; the card's <img> swaps here once
   * on error). Lens-scoped like the rest of the family — brand:
   * /api/brand/posts/[id]/thumbnail, creator:
   * /api/platform-posts/[id]/thumbnail. Optional: when absent a broken
   * thumbnail just falls to the placeholder (the pre-heal behavior).
   */
  thumbnailUrl?: (postId: string) => string;
  /**
   * PATCH — set / clear a per-video custom pay amount (the click-to-edit pay
   * pill). Each family maps the panel's intent onto ITS existing override
   * route — both write the SAME PlatformPost.manualEarningsOverride column
   * the canonical pay engine reads, group-propagated server-side:
   *  - creator: PATCH /api/finances/post-payment { earningId, paymentOverride }
   *  - brand:   PATCH /api/brand/posts/[postId]/override { override }
   * `override` null clears ("reset to standard"). Returns null when the
   * target can't be addressed (no postId for the brand family). Optional:
   * when absent the payout chips stay read-only.
   */
  overrideRequest?: (
    target: { earningId: string; postId: string | null },
    override: number | null,
  ) => { url: string; body: unknown } | null;
}

/**
 * The creator-side endpoint family (the original behavior of this panel).
 * Scopes both lists to the campaign so an unattached account's posts
 * (campaignId=null) never leak into a campaign's panel.
 */
export function creatorMatchPanelEndpoints(
  campaignId: string,
): MatchPanelEndpoints {
  const cq = `campaignId=${encodeURIComponent(campaignId)}`;
  return {
    matchedUrl: `/api/unified-videos?${cq}&limit=50`,
    unmatchedUrl: (platform) =>
      `/api/unified-videos/unmatched?${cq}${
        platform ? `&platform=${platform}` : ""
      }&limit=100`,
    createUrl: "/api/unified-videos/create",
    addLinkUrl: (groupId) => `/api/unified-videos/${groupId}/link`,
    removeLinkUrl: (groupId, linkId) =>
      `/api/unified-videos/${groupId}/link/${linkId}`,
    // The creator's OWN canonical payout numbers for this campaign — the same
    // figures the brand sees for them (shared pay math, creator authz).
    earningsUrl: `/api/campaigns/${encodeURIComponent(
      campaignId,
    )}/videos/earnings`,
    // Creator-lens thumbnail self-heal (ownership-scoped server-side).
    thumbnailUrl: (postId) =>
      `/api/platform-posts/${encodeURIComponent(postId)}/thumbnail`,
    // Click-to-edit pay pill — the creator's existing per-post payment
    // control endpoint (ownership-authorized, group-propagated server-side).
    // earningId is the UnifiedVideo id for a group / the post id standalone,
    // exactly what that route expects.
    overrideRequest: ({ earningId }, override) => ({
      url: "/api/finances/post-payment",
      body: { earningId, paymentOverride: override },
    }),
  };
}

// ─── Types ──────────────────────────────────────────────────────────────────

interface UnmatchedPost {
  id: string;
  platform: MatchPlatform;
  username: string;
  caption: string | null;
  mediaUrl: string | null;
  /**
   * Canonical post URL captured at sync time (PlatformPost.permalinkUrl, B3)
   * — drives the thumbnail click-through. Optional: a payload without it
   * just constructs (or renders a non-link, never a dead one).
   */
  permalinkUrl?: string | null;
  /**
   * Platform-EXTERNAL post id (`id` above is the DB ROW id) — constructs the
   * click-through URL when no permalink is stored.
   */
  externalPostId?: string;
  viewCount: number;
  likeCount: number;
  commentCount: number;
  postedAt: string;
  hashStatus: "pending" | "hashed" | "failed";
  /**
   * "Mark Irrelevant" (both families). A flagged post renders muted with a
   * red Irrelevant badge and can't join a NEW manual match, but it stays
   * listed so the flag can be undone right on the card.
   */
  markedIrrelevant?: boolean;
  /**
   * Who set the CURRENT irrelevant mark (creator family only — the brand
   * family doesn't send it). Drives the creator-side undo affordance: a
   * creator may only undo their OWN marks, never the brand's (money safety —
   * absent/unknown actors are treated as BRAND, fail closed).
   */
  markedIrrelevantBy?: "BRAND" | "CREATOR" | null;
  /**
   * Member visibility (BRAND family only — absent on the creator side,
   * treated as true). false = the post lives on the member's PERSONAL
   * campaign: visible but DISPLAY-ONLY — it can't join matches and carries
   * no mutation controls (the brand mutation routes 404 it anyway).
   */
  onCampaign?: boolean;
}

interface MatchedPairPost {
  linkId: string;
  /** DB ROW id of the PlatformPost (a long-standing misnomer — the heal +
   *  irrelevant endpoints key on it). See `externalPostId` for the
   *  platform's own id. */
  platformPostId: string;
  platform: string;
  username: string;
  caption: string | null;
  mediaUrl: string | null;
  /** See {@link UnmatchedPost.permalinkUrl}. */
  permalinkUrl?: string | null;
  /** See {@link UnmatchedPost.externalPostId}. */
  externalPostId?: string;
  viewCount: number;
  postedAt: string;
  /** See {@link UnmatchedPost.markedIrrelevant}. */
  markedIrrelevant?: boolean;
  /** See {@link UnmatchedPost.markedIrrelevantBy} — creator family only. */
  markedIrrelevantBy?: "BRAND" | "CREATOR" | null;
  /** See {@link UnmatchedPost.onCampaign} — brand family only. */
  onCampaign?: boolean;
}

interface MatchedGroup {
  id: string;
  platformPosts: MatchedPairPost[];
}

/**
 * One video's canonical payout row from the earnings endpoint (the subset of
 * lib/video-earnings VideoBreakdownRow the panel renders). `earningId` is the
 * UnifiedVideo id for a group / the PlatformPost id for a standalone post, so
 * both tabs can look their money up by the ids they already hold.
 */
interface PanelPayoutVideo {
  earningId: string;
  unifiedVideoId: string | null;
  platforms: Array<{ postId: string }>;
  excluded: boolean;
  markedIrrelevant: boolean;
  /** True when a manual pay override is set — drives the "Custom" badge. */
  hasOverride?: boolean;
  /**
   * Who set the current override — "SELF" (the creator) | "BRAND" (their brand)
   * | null (legacy / unknown). On the CREATOR lens a "BRAND" source upgrades the
   * bare "Custom" badge to "Adjusted by your brand: $orig → $new"; every other
   * value keeps the plain "Custom" badge.
   */
  overrideSource?: "SELF" | "BRAND" | null;
  /** Standard computed own-pay (cents) the override replaced — the "$orig".
   *  Only stamped on brand overrides. */
  overrideOriginalCents?: number | null;
  /** Optional brand note explaining the adjustment. */
  overrideReason?: string | null;
  attributedBonus: number;
  attributedTotal: number;
}

interface PanelEarnings {
  videos: PanelPayoutVideo[];
  totalEarnings: number;
}

/** Look up a payout row by group id, post id, or earning id. */
type PayoutLookup = (key: string) => PanelPayoutVideo | null;

interface ManualMatchPanelProps {
  open: boolean;
  /**
   * The matching API family this panel drives. Use
   * `creatorMatchPanelEndpoints(campaignId)` on the creator side or
   * `brandMatchPanelEndpoints(creatorId)` (components/brand) on the brand side.
   */
  endpoints: MatchPanelEndpoints;
  /**
   * Where the panel renders. The default "slideout" wraps the content in the
   * shared SlideoutPanel (portal + backdrop). "inline" renders the SAME
   * content in place with no chrome, so a host surface can embed the panel
   * directly — e.g. the payments roster's expanded creator row, which scopes
   * the endpoints to one pay cycle. State, data flow, and every control are
   * identical in both variants; inline simply ignores onClose.
   */
  variant?: "slideout" | "inline";
  /**
   * Hide every mutating control (unmatch, add-to-group, the match builder's
   * submit). Used while a read-only "View as" impersonation session is live —
   * the middleware already rejects non-GET requests, this keeps the UI honest.
   */
  readOnly?: boolean;
  /**
   * Which side is viewing the payout attribution. On "creator" a brand-set
   * override renders "Adjusted by your brand: $orig → $new (reason)" instead of
   * the bare "Custom" badge; on "brand" (the DEFAULT — the brand set the amount
   * itself, "your brand" would be nonsense) the plain "Custom" badge is kept.
   * Defaulting to "brand" is the money-safe choice: the special message can only
   * ever appear when a lens explicitly opts in as the creator's.
   */
  payoutAttributionLens?: "creator" | "brand";
  /**
   * BRAND-side "Mark Irrelevant" support: URL of the irrelevant toggle for a
   * post (POST marks, DELETE undoes — /api/brand/posts/[id]/irrelevant).
   * When provided, every panel card gets a red 🚫 Mark Irrelevant / Undo
   * control and flagged cards render muted with an "Irrelevant" badge.
   * Mutually exclusive with creatorIrrelevantUrl.
   */
  irrelevantUrl?: (postId: string) => string;
  /**
   * CREATOR-side "Mark Irrelevant" support: URL of the owner-authorized
   * toggle (PATCH { irrelevant } — /api/posts/[id]/irrelevant). Same control
   * and badge as the brand family, with ONE asymmetry: undo is disabled on
   * posts whose mark is the BRAND's (post.markedIrrelevantBy !== "CREATOR")
   * — the server 403s those too; only the brand can re-include a video it
   * disowned. Mutually exclusive with irrelevantUrl.
   */
  creatorIrrelevantUrl?: (postId: string) => string;
  onClose: () => void;
  /** Fired after a batch match — closes the panel and refreshes the campaign. */
  onMatched: () => void;
  /**
   * Fired after a unmatch — refreshes the campaign's data WITHOUT closing the
   * panel, so the user can unmatch several groups in one sitting. Optional:
   * falls back to onMatched when not provided.
   */
  onChanged?: () => void;
  /**
   * Bump to force a silent reload of the panel's data from OUTSIDE — e.g.
   * the campaign page's Sync & Refresh, which refetches its own video list
   * but would otherwise leave an inline panel showing stale counts until it
   * is collapsed and reopened (Bugbot, PR #343). Any changing value works;
   * the host typically increments a counter after its sync completes.
   */
  refreshToken?: number | string;
  /**
   * Resolved campaign-over-site view-counting window in days
   * (`resolveViewFreezeDays`). When set, every row DERIVES its own frozen
   * state from its OWN `postedAt` against this window and shows the
   * "Views final" tag once it is past. Per POST, never per deal — a
   * deal-level flag on a row was the defect fixed in a0c5a97ee.
   *
   * Omitted (the brand lens today) = no tag anywhere, so this stays a
   * creator-side disclosure until a host opts in.
   */
  viewFreezeDays?: number | null;
}

// ─── Platform display ───────────────────────────────────────────────────────

const PLATFORM_ORDER: MatchPlatform[] = [
  "INSTAGRAM",
  "TIKTOK",
  "YOUTUBE",
  "FACEBOOK",
];
const PLATFORM_LABEL: Record<MatchPlatform, string> = {
  INSTAGRAM: "Instagram",
  TIKTOK: "TikTok",
  YOUTUBE: "YouTube",
  FACEBOOK: "Facebook",
};

function PlatformIcon({
  platform,
  className = "w-3 h-3",
}: {
  platform: string;
  className?: string;
}) {
  const p = platform.toUpperCase();
  if (p === "INSTAGRAM")
    return <Instagram className={`${className} text-instagram shrink-0`} />;
  if (p === "YOUTUBE")
    // YouTubeIcon paints its own fixed brand fill — no text color needed.
    return <YouTubeIcon className={`${className} shrink-0`} />;
  if (p === "FACEBOOK")
    // Facebook brand blue — platform token.
    return (
      <FacebookIcon className={`${className} text-[var(--chart-facebook)] shrink-0`} />
    );
  return <TikTokIcon className={`${className} shrink-0`} />;
}

// ─── Colors ─────────────────────────────────────────────────────────────────

// The match color-code is CATEGORICAL (each in-progress/committed match gets a
// distinct identity color), so it draws from the shared --chart-* ramp — the
// same categorical palette the dashboard charts use — instead of ad-hoc
// off-palette Tailwind hues. color-mix carries the var into the tinted
// bg/ring; the solid border/dot reference the var directly. Every class is a
// FULL static literal (no interpolation) so Tailwind's JIT scanner emits them.
const MATCH_COLORS = [
  { border: "border-[var(--chart-1)]", bg: "bg-[color-mix(in_srgb,var(--chart-1)_15%,transparent)]", ring: "ring-[color-mix(in_srgb,var(--chart-1)_30%,transparent)]", dot: "bg-[var(--chart-1)]" },
  { border: "border-[var(--chart-2)]", bg: "bg-[color-mix(in_srgb,var(--chart-2)_15%,transparent)]", ring: "ring-[color-mix(in_srgb,var(--chart-2)_30%,transparent)]", dot: "bg-[var(--chart-2)]" },
  { border: "border-[var(--chart-3)]", bg: "bg-[color-mix(in_srgb,var(--chart-3)_15%,transparent)]", ring: "ring-[color-mix(in_srgb,var(--chart-3)_30%,transparent)]", dot: "bg-[var(--chart-3)]" },
  { border: "border-[var(--chart-4)]", bg: "bg-[color-mix(in_srgb,var(--chart-4)_15%,transparent)]", ring: "ring-[color-mix(in_srgb,var(--chart-4)_30%,transparent)]", dot: "bg-[var(--chart-4)]" },
  { border: "border-[var(--chart-5)]", bg: "bg-[color-mix(in_srgb,var(--chart-5)_15%,transparent)]", ring: "ring-[color-mix(in_srgb,var(--chart-5)_30%,transparent)]", dot: "bg-[var(--chart-5)]" },
  { border: "border-[var(--chart-6)]", bg: "bg-[color-mix(in_srgb,var(--chart-6)_15%,transparent)]", ring: "ring-[color-mix(in_srgb,var(--chart-6)_30%,transparent)]", dot: "bg-[var(--chart-6)]" },
  { border: "border-[var(--chart-7)]", bg: "bg-[color-mix(in_srgb,var(--chart-7)_15%,transparent)]", ring: "ring-[color-mix(in_srgb,var(--chart-7)_30%,transparent)]", dot: "bg-[var(--chart-7)]" },
  { border: "border-[var(--chart-8)]", bg: "bg-[color-mix(in_srgb,var(--chart-8)_15%,transparent)]", ring: "ring-[color-mix(in_srgb,var(--chart-8)_30%,transparent)]", dot: "bg-[var(--chart-8)]" },
] as const;

// Matched-videos list, 5-per-page client-side slice — same pattern as
// SCHEDULED_POSTS_PAGE_SIZE on app/campaigns/[id]/page.tsx. The "Matched (N)"
// tab label above still reads groups.length (the TOTAL), never the current
// page's count.
const MATCHED_GROUPS_PAGE_SIZE = 5;

// ─── Helpers ────────────────────────────────────────────────────────────────


function fmtPostedDate(iso: string): string | null {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  return d.toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
  });
}

function fmtMoney(n: number): string {
  return n.toLocaleString("en-US", { style: "currency", currency: "USD" });
}

function truncate(text: string, maxLen: number): string {
  return text.length <= maxLen ? text : text.slice(0, maxLen) + "...";
}

/** Visual style for a card based on the current selection. */
interface PostStyle {
  border: string;
  bg: string;
  ring: string;
  dotColor: string;
  label: string;
}

/** Display-only cent rounding for the optimistic total adjustments. */
function roundDisplayCents(n: number): number {
  return Math.round(n * 100) / 100;
}

// ─── Sort option ────────────────────────────────────────────────────────────

// ONE panel-level sort, applied to BOTH lists: matched groups (by the
// group's best/most-recent member — lib/matching/sort) and the unmatched
// platform columns (per-post below).
type PanelSortOption = "most-recent" | "oldest" | "most-views" | "least-views";

const PANEL_SORT_OPTIONS: { value: PanelSortOption; label: string }[] = [
  { value: "most-recent", label: "Most recent" },
  { value: "oldest", label: "Oldest" },
  { value: "most-views", label: "Most views" },
  { value: "least-views", label: "Least views" },
];

/** Pure per-post sort for the unmatched columns (never mutates the input). */
function sortUnmatchedPosts(
  posts: UnmatchedPost[],
  option: PanelSortOption,
): UnmatchedPost[] {
  const copy = [...posts];
  switch (option) {
    case "most-views":
      return copy.sort((a, b) => b.viewCount - a.viewCount);
    case "least-views":
      return copy.sort((a, b) => a.viewCount - b.viewCount);
    case "oldest":
      return copy.sort(
        (a, b) =>
          new Date(a.postedAt).getTime() - new Date(b.postedAt).getTime(),
      );
    case "most-recent":
    default:
      return copy.sort(
        (a, b) =>
          new Date(b.postedAt).getTime() - new Date(a.postedAt).getTime(),
      );
  }
}

/** The shared sort control — one per tab, both wired to the SAME state. */
function SortSelect({
  value,
  onChange,
  ariaLabel,
  className = "",
}: {
  value: PanelSortOption;
  onChange: (opt: PanelSortOption) => void;
  ariaLabel: string;
  className?: string;
}) {
  return (
    <select
      value={value}
      onChange={(e) => onChange(e.target.value as PanelSortOption)}
      className={`${className} shrink-0 text-xs bg-[var(--surface)] border border-themed rounded-lg px-3 py-1.5 text-themed font-medium focus:outline-none focus:border-[var(--color-primary)] cursor-pointer`}
      aria-label={ariaLabel}
    >
      {PANEL_SORT_OPTIONS.map((opt) => (
        <option key={opt.value} value={opt.value}>
          {opt.label}
        </option>
      ))}
    </select>
  );
}

// ─── Main Component ─────────────────────────────────────────────────────────

type Tab = "matched" | "unmatched";

export function ManualMatchPanel({
  open,
  endpoints,
  variant = "slideout",
  readOnly = false,
  payoutAttributionLens = "brand",
  irrelevantUrl,
  creatorIrrelevantUrl,
  onClose,
  onMatched,
  onChanged,
  refreshToken,
  viewFreezeDays,
}: ManualMatchPanelProps) {
  const toast = useToast();
  const [tab, setTab] = useState<Tab>("matched");
  // The panel opens on Matched, but a deal with nothing matched yet opens on
  // Unmatched — where its videos actually are. That auto-pick happens ONCE per
  // open, on the first load that returns any video, and never after the user
  // has clicked a tab: a later refetch (refreshToken / onChanged) must not
  // yank the tab out from under them.
  const userPickedTab = useRef(false);
  const autoTabPending = useRef(true);
  function pickTab(next: Tab) {
    userPickedTab.current = true;
    setTab(next);
  }
  const [loading, setLoading] = useState(false);
  // The last load could not read both lists: with nothing on screen the panel
  // must say so (with a retry), never "No videos yet" (review V1).
  const [loadFailed, setLoadFailed] = useState(false);

  // ── Matched tab state ──
  const [matchedGroups, setMatchedGroups] = useState<MatchedGroup[]>([]);
  const [sortOption, setSortOption] = useState<PanelSortOption>("most-recent");
  // 5-per-page client-side slice of the matched groups list (mirrors the
  // Scheduled Posts pager on the campaign page). Re-sorting re-derives the
  // list from scratch — stay on a stale page number instead of resetting
  // would show an empty page, so reset on every sort change.
  const [matchedPage, setMatchedPage] = useState(1);
  useEffect(() => {
    setMatchedPage(1);
  }, [sortOption]);
  // The link currently being removed (per-post unmatch), keyed by linkId so
  // only the clicked post's control shows a spinner.
  const [unlinkingLinkId, setUnlinkingLinkId] = useState<string | null>(null);
  // The placeholder slot whose picker is open: `${groupId}:${platform}`.
  const [pickerSlot, setPickerSlot] = useState<string | null>(null);

  // ── Unmatched tab state ──
  const [unmatchedPosts, setUnmatchedPosts] = useState<UnmatchedPost[]>([]);
  // The whole manual-selection state machine lives in `selection` — a draft
  // (one post per platform) plus the matches committed so far. Each match
  // becomes ONE UnifiedVideo group of 2 TO 4 posts (never pairwise links).
  const [selection, setSelection] = useState<MatchSelection>(emptySelection);
  const [matching, setMatching] = useState(false);

  // ── Earnings state (payout chips + header total) ──
  // The canonical per-video money for this scope, refetched together with the
  // matched/unmatched lists so payout attribution always reflects the latest
  // grouping. null = endpoint absent, failed, or unexpected shape → the panel
  // renders no money at all (matching never depends on it).
  const [earnings, setEarnings] = useState<PanelEarnings | null>(null);

  // ── Pay-pill click-to-edit state ──
  // The payout row being edited (by earningId) + its input text. The ref
  // suppresses the input's blur-save after Enter/Escape already settled the
  // edit (blur fires when the input unmounts).
  const [editingPayoutId, setEditingPayoutId] = useState<string | null>(null);
  const [editValue, setEditValue] = useState("");
  const editSettled = useRef(false);
  const [overrideBusyId, setOverrideBusyId] = useState<string | null>(null);

  // Race guards (the standard trio):
  //  - While an optimistic mutation's request is in flight, a silent reload
  //    would replace state with PRE-mutation server rows. Defer it; it runs
  //    once the mutation settles.
  //  - `loadSeq` drops out-of-order responses so a slow earlier fetch can
  //    never overwrite a newer one.
  const inFlightMutation = useRef(0);
  const reloadDeferred = useRef(false);
  const loadSeq = useRef(0);

  // ── Fetch data ──
  // Returns the freshly-fetched unmatched posts (or null on failure) so a
  // caller can reconcile selection state against server truth without
  // racing the async `setUnmatchedPosts`.
  //
  // Depend on the URL STRINGS, not the `endpoints` object — call sites build
  // the endpoints object inline, so its identity changes every render; the
  // strings stay stable and keep the open-effect from refetch-looping.
  //
  // `silent` keeps the rendered lists on screen during reconcile refetches —
  // flipping `loading` would collapse the panel into the spinner and lose
  // optimistic state mid-flight.
  const matchedUrl = endpoints.matchedUrl;
  const unmatchedAllUrl = endpoints.unmatchedUrl();
  const earningsUrl = endpoints.earningsUrl;
  const fetchAll = useCallback(
    async ({
      silent = false,
    }: { silent?: boolean } = {}): Promise<UnmatchedPost[] | null> => {
      if (silent && inFlightMutation.current > 0) {
        reloadDeferred.current = true;
        return null;
      }
      const seq = ++loadSeq.current;
      if (!silent) setLoading(true);
      try {
        const [matchedRes, unmatchedRes, earningsRes] = await Promise.all([
          fetch(matchedUrl),
          fetch(unmatchedAllUrl),
          // Money is an enhancement: a failed earnings fetch must never break
          // matching, so its rejection is swallowed to null right here.
          earningsUrl ? fetch(earningsUrl).catch(() => null) : null,
        ]);
        let freshMatched: MatchedGroup[] | null = null;
        if (matchedRes.ok) {
          const data = await matchedRes.json();
          freshMatched = (data.items ?? []) as MatchedGroup[];
        }
        let freshUnmatched: UnmatchedPost[] | null = null;
        if (unmatchedRes.ok) {
          const data = await unmatchedRes.json();
          freshUnmatched = (data.items ?? []) as UnmatchedPost[];
        }
        // Validate the earnings shape before trusting it — an error body or a
        // non-canonical payload silently hides the money UI instead of crashing.
        let freshEarnings: PanelEarnings | null = null;
        if (earningsRes?.ok) {
          const data = await earningsRes.json().catch(() => null);
          if (
            data &&
            Array.isArray(data.videos) &&
            typeof data.totalEarnings === "number"
          ) {
            freshEarnings = {
              videos: data.videos as PanelPayoutVideo[],
              totalEarnings: data.totalEarnings as number,
            };
          }
        }
        // Monotonic guard: a newer fetch started while this one was in
        // flight — drop this (stale) response wholesale.
        if (seq !== loadSeq.current) return null;
        setLoadFailed(!freshMatched || !freshUnmatched);
        if (freshMatched) setMatchedGroups(freshMatched);
        if (freshUnmatched) setUnmatchedPosts(freshUnmatched);
        if (
          autoTabPending.current &&
          freshMatched &&
          freshUnmatched &&
          freshMatched.length + freshUnmatched.length > 0
        ) {
          autoTabPending.current = false;
          if (
            !userPickedTab.current &&
            freshMatched.length === 0 &&
            freshUnmatched.length > 0
          ) {
            setTab("unmatched");
          }
        }
        // A failed/invalid earnings response during a SILENT reload (e.g.
        // Sync & Refresh) must not wipe payout chips the user is looking at
        // — keep the stale money until a load actually succeeds (Bugbot,
        // PR #343 round 2). Non-silent loads keep the original semantics:
        // null hides the money UI (also correct for families with no
        // earnings endpoint).
        if (freshEarnings !== null || !silent || !earningsUrl) {
          setEarnings(freshEarnings);
        }
        return freshUnmatched;
      } catch {
        if (seq === loadSeq.current) setLoadFailed(true);
        if (!silent) toast.error("Failed to load videos");
        return null;
      } finally {
        if (!silent && seq === loadSeq.current) setLoading(false);
      }
    },
    [toast, matchedUrl, unmatchedAllUrl, earningsUrl],
  );

  useEffect(() => {
    if (open) {
      setSelection(emptySelection());
      setTab("matched");
      userPickedTab.current = false;
      autoTabPending.current = true;
      fetchAll();
    }
  }, [open, fetchAll]);

  // External refresh signal (Sync & Refresh on the host page): reload the
  // data SILENTLY — no spinner, no tab/selection reset, the monotonic
  // loadSeq guard drops any slower in-flight response. Skipped on mount
  // (the open effect above owns the initial load).
  const lastRefreshToken = useRef(refreshToken);
  useEffect(() => {
    if (refreshToken === lastRefreshToken.current) return;
    lastRefreshToken.current = refreshToken;
    if (open) void fetchAll({ silent: true });
  }, [refreshToken, open, fetchAll]);

  // ── Unmatch ONE post from a group ──
  // Removes a single post, not the whole group. The DELETE route writes a
  // MatchExclusion between the removed post and each remaining member, then
  // keeps the group alive if 2+ posts remain (a match needs ≥2). A 2-post
  // group therefore dissolves when either post is removed.
  async function handleRemovePost(group: MatchedGroup, post: MatchedPairPost) {
    const isLastPair = group.platformPosts.length <= 2;
    const message = isLastPair
      ? "Remove this post? Only one post would remain, so the whole match is dissolved. The videos won't be auto-matched again."
      : "Remove this post from the match? The rest stay matched and it won't be auto-matched back in.";
    if (!confirm(message)) return;

    setUnlinkingLinkId(post.linkId);
    try {
      const res = await fetch(endpoints.removeLinkUrl(group.id, post.linkId), {
        method: "DELETE",
      });
      if (!res.ok) {
        const body = await res.json().catch(() => null);
        throw new Error(body?.error ?? "Failed to remove post");
      }
      const body = await res.json().catch(() => null);
      toast.success(body?.groupRemoved ? "Match dissolved" : "Post removed");
      // Refresh the panel's own lists, then refresh the campaign WITHOUT
      // closing the panel so the user can keep editing matches.
      await fetchAll();
      (onChanged ?? onMatched)();
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : "Failed to remove post");
      // Re-sync after a failure so the UI reflects server truth.
      await fetchAll();
    } finally {
      setUnlinkingLinkId(null);
    }
  }

  // Which irrelevant family drives this panel: the brand's POST/DELETE
  // toggle, the creator's owner-authorized PATCH, or neither (no control).
  const irrelevantLens: "brand" | "creator" | null = irrelevantUrl
    ? "brand"
    : creatorIrrelevantUrl
      ? "creator"
      : null;

  // ── Mark / un-mark a post IRRELEVANT (both families) ──
  // The flag lands on the post's whole cross-platform group (the video is
  // disowned: $0 pay + dropped from every brand statistic); undo restores it.
  // The card stays visible either way — flagged cards just render muted with
  // an Irrelevant badge so the call is always visible and reversible. The
  // brand family toggles via POST/DELETE; the creator family via PATCH
  // { irrelevant } (and a creator undo of a BRAND mark 403s server-side —
  // its toast message lands here).
  async function handleToggleIrrelevant(postId: string, next: boolean) {
    try {
      let res: Response;
      if (irrelevantUrl) {
        res = await fetch(irrelevantUrl(postId), {
          method: next ? "POST" : "DELETE",
        });
      } else if (creatorIrrelevantUrl) {
        res = await fetch(creatorIrrelevantUrl(postId), {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ irrelevant: next }),
        });
      } else {
        return;
      }
      if (!res.ok) {
        const body = await res.json().catch(() => null);
        throw new Error(body?.error ?? "Failed to update post");
      }
      toast.success(
        next
          ? "Marked irrelevant. It no longer counts in payouts or stats"
          : "Restored. It counts in payouts and stats again",
      );
      await fetchAll();
      (onChanged ?? onMatched)();
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : "Failed to update post");
      await fetchAll();
    }
  }

  // ── Click-to-edit pay pill (both families) ──
  // Set / clear a per-video custom pay amount through the family's existing
  // override route (endpoints.overrideRequest) — both write the SAME
  // PlatformPost.manualEarningsOverride column the canonical engine reads,
  // so totals, cycles, and the other lens agree automatically. OPTIMISTIC
  // for sets (the target amount is known); a CLEAR is NOT optimistic — the
  // standard rate is only known server-side (bonus re-attribution), so the
  // chip just goes busy until the silent reconcile reload lands the
  // canonical numbers. Same in-flight/deferred-reload race guards as the
  // panel's other mutations.
  const overrideRequest = endpoints.overrideRequest;
  async function applyOverride(
    payout: PanelPayoutVideo,
    override: number | null,
  ) {
    if (!overrideRequest || !earnings) return;
    const reqSpec = overrideRequest(
      {
        earningId: payout.earningId,
        postId: payout.platforms[0]?.postId ?? null,
      },
      override,
    );
    if (!reqSpec) return;
    const snapshot = earnings;
    if (override !== null) {
      setEarnings((prev) => {
        if (!prev) return prev;
        const target = prev.videos.find(
          (v) => v.earningId === payout.earningId,
        );
        const delta = override - (target?.attributedTotal ?? 0);
        return {
          totalEarnings: Math.max(
            0,
            roundDisplayCents(prev.totalEarnings + delta),
          ),
          videos: prev.videos.map((v) =>
            v.earningId === payout.earningId
              ? {
                  ...v,
                  hasOverride: true,
                  // The actor is THIS lens: a creator-lens edit is a self
                  // override, a brand-lens edit is a brand override. Stamp it so
                  // a self-edit over a prior brand override drops the stale
                  // "Adjusted by your brand" line immediately (the canonical
                  // source/orig/reason land on the silent reconcile reload).
                  overrideSource:
                    payoutAttributionLens === "creator" ? "SELF" : "BRAND",
                  overrideOriginalCents: null,
                  overrideReason: null,
                  attributedTotal: override,
                  attributedBonus: 0,
                }
              : v,
          ),
        };
      });
    }
    setOverrideBusyId(payout.earningId);
    inFlightMutation.current += 1;
    try {
      let res: Response;
      try {
        res = await fetch(reqSpec.url, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(reqSpec.body),
        });
      } finally {
        inFlightMutation.current -= 1;
        if (inFlightMutation.current === 0 && reloadDeferred.current) {
          reloadDeferred.current = false;
          void fetchAll({ silent: true });
        }
      }
      if (!res.ok) {
        const body = await res.json().catch(() => null);
        throw new Error(body?.error ?? "Couldn't update the custom amount");
      }
      toast.success(
        override === null
          ? "Custom amount cleared. This video pays the standard rate again"
          : `Custom amount saved. This video now pays ${fmtMoney(override)}`,
      );
      // Reconcile with the canonical server numbers (bonus re-attribution).
      await fetchAll({ silent: true });
      // Pay changed beyond this panel (page totals, cycles) — let the host
      // refetch. Never falls back to onMatched: that closes slideout hosts.
      onChanged?.();
    } catch (err: unknown) {
      setEarnings(snapshot);
      toast.error(
        err instanceof Error ? err.message : "Couldn't update the custom amount",
      );
    } finally {
      setOverrideBusyId(null);
    }
  }

  // Open the inline editor, prefilled with the row's current display amount
  // (the override itself on overridden rows).
  function startEditingPayout(payout: PanelPayoutVideo) {
    if (readOnly) return;
    editSettled.current = false;
    setEditingPayoutId(payout.earningId);
    setEditValue(payout.attributedTotal.toFixed(2));
  }

  // Commit the inline edit (Enter or blur). Validation mirrors the server:
  // a finite, non-negative amount, kept to whole cents. An unchanged value
  // is a no-op — clicking in and away never silently pins an override.
  function commitPayoutEdit(payout: PanelPayoutVideo) {
    if (editSettled.current) return;
    editSettled.current = true;
    setEditingPayoutId(null);
    const raw = editValue.trim();
    const parsed = Number(raw);
    if (raw === "" || !Number.isFinite(parsed) || parsed < 0) {
      toast.error("Enter a valid amount of $0.00 or more");
      return;
    }
    const cents = roundDisplayCents(parsed);
    if (cents === roundDisplayCents(payout.attributedTotal)) return;
    void applyOverride(payout, cents);
  }

  function handlePayoutEditKeyDown(
    e: KeyboardEvent<HTMLInputElement>,
    payout: PanelPayoutVideo,
  ) {
    if (e.key === "Enter") {
      e.preventDefault();
      commitPayoutEdit(payout);
    } else if (e.key === "Escape") {
      e.preventDefault();
      editSettled.current = true;
      setEditingPayoutId(null);
    }
  }

  // The payout area for ONE group/post card: chip (click-to-edit when this
  // family can override), the inline editor, and the "Custom" badge with its
  // reset-to-standard control. Rendered OUTSIDE any selectable button by the
  // cards (nested buttons are invalid HTML).
  const renderPayout = (
    payout: PanelPayoutVideo | null,
    opts: { offCampaign: boolean },
  ): ReactNode => {
    if (!payout) return null;
    const zeroed = payout.excluded || payout.markedIrrelevant;
    // A brand-set override is READ-ONLY to the creator: the server 403s any
    // clear/overwrite of it, so the creator lens must not offer the edit or the
    // reset-✕ affordance. Folding it into `editable` disables the inline editor,
    // the click-to-edit chip, and the reset button in one place; the
    // attribution pill still renders (just without controls).
    const brandLocked =
      payoutAttributionLens === "creator" && payout.overrideSource === "BRAND";
    const editable =
      !!overrideRequest &&
      !readOnly &&
      !zeroed &&
      !opts.offCampaign &&
      !brandLocked;
    const busy = overrideBusyId === payout.earningId;
    if (editable && editingPayoutId === payout.earningId) {
      return (
        <span className="inline-flex items-center gap-1">
          <span className="text-[10px] text-themed-dim">$</span>
          <input
            // eslint-disable-next-line jsx-a11y/no-autofocus
            autoFocus
            type="number"
            min="0"
            step="0.01"
            inputMode="decimal"
            aria-label="Custom pay amount"
            value={editValue}
            onChange={(e) => setEditValue(e.target.value)}
            onKeyDown={(e) => handlePayoutEditKeyDown(e, payout)}
            onBlur={() => commitPayoutEdit(payout)}
            className="w-20 rounded-md border border-themed bg-transparent px-1.5 py-0.5 text-right text-[11px] text-themed focus:outline-none focus:ring-2 focus:ring-[var(--color-primary)]"
          />
        </span>
      );
    }
    // A brand-set override, seen on the CREATOR lens, gets an explicit
    // attribution pill ("Adjusted by your brand: $orig → $new") instead of the
    // bare "Custom" badge every other case shows. `$new` is the override amount
    // (an overridden non-excluded video's display total IS the override);
    // `$orig` is the standard pay it replaced (omitted for legacy overrides
    // with no captured original). The reset affordance is unchanged from the
    // "Custom" badge — same editable gate, same clear action.
    const showBrandAdjustment =
      payout.hasOverride === true &&
      !zeroed &&
      payout.overrideSource === "BRAND" &&
      payoutAttributionLens === "creator";
    const origLabel =
      payout.overrideOriginalCents != null
        ? fmtMoney(payout.overrideOriginalCents / 100)
        : null;
    const brandAdjustText = origLabel
      ? `Adjusted by your brand: ${origLabel} → ${fmtMoney(payout.attributedTotal)}`
      : "Adjusted by your brand";
    const resetButton = editable ? (
      <button
        type="button"
        disabled={busy}
        title="Reset to standard pay"
        aria-label="Reset to standard pay"
        onClick={(e) => {
          e.stopPropagation();
          void applyOverride(payout, null);
        }}
        className="rounded-full p-0.5 hover:bg-[color-mix(in_srgb,var(--color-warning)_14%,transparent)] disabled:opacity-50"
      >
        <X className="w-2.5 h-2.5" />
      </button>
    ) : null;
    return (
      <span className="inline-flex items-center gap-1">
        {payout.hasOverride === true &&
          !zeroed &&
          (showBrandAdjustment ? (
            <span
              title={
                payout.overrideReason
                  ? `${brandAdjustText}. ${payout.overrideReason}`
                  : brandAdjustText
              }
              className="inline-flex items-center gap-1 rounded-full bg-[color-mix(in_srgb,var(--color-warning)_14%,transparent)] px-1.5 py-0.5 text-[9px] font-medium text-[var(--color-warning)] shrink-0 max-w-[240px]"
            >
              <span className="truncate">
                {brandAdjustText}
                {payout.overrideReason
                  ? ` · ${truncate(payout.overrideReason, 40)}`
                  : ""}
              </span>
              {resetButton}
            </span>
          ) : (
            <span className="inline-flex items-center gap-1 rounded-full bg-[color-mix(in_srgb,var(--color-warning)_14%,transparent)] px-1.5 py-0.5 text-[9px] font-medium text-[var(--color-warning)] shrink-0">
              Custom
              {resetButton}
            </span>
          ))}
        <PayoutChip
          payout={payout}
          onEdit={editable ? () => startEditingPayout(payout) : undefined}
          busy={busy}
        />
      </span>
    );
  };

  // ── Add a post to an existing group (fills a missing-platform slot) ──
  async function handleAddToGroup(groupId: string, platformPostId: string) {
    try {
      const res = await fetch(endpoints.addLinkUrl(groupId), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ platformPostId }),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => null);
        throw new Error(body?.error ?? "Failed to add to match");
      }
      toast.success("Added to match");
      setPickerSlot(null);
      await fetchAll();
      (onChanged ?? onMatched)();
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : "Failed to add to match");
      await fetchAll();
    }
  }

  // ── Match selection logic ──
  // All the selection rules (empty-slot add, 2→3→4 completion, already-filled
  // platform → commit + new draft, one-per-platform) live in the pure
  // `selectPost` state machine — see lib/matching/match-draft.ts.
  const lockedIds = committedPostIds(selection.committed);
  const draftIds = new Set(draftPostIds(selection.draft));

  function handleSelect(postId: string) {
    const post = unmatchedPosts.find((p) => p.id === postId);
    if (!post) return;
    // A marked-irrelevant post can't join a NEW manual match (the brand just
    // disowned it; the create route rejects it server-side too). The card is
    // already disabled — this is the state-machine-level guard. An
    // off-campaign (personal-account) post is display-only the same way —
    // the brand create route 404s it.
    if (post.markedIrrelevant) return;
    if (post.onCampaign === false) return;
    setSelection((prev) => selectPost(prev, post));
  }

  function getPostStyle(postId: string): PostStyle | null {
    // A post locked into a committed match — color by its match index.
    const committedIndex = selection.committed.findIndex((m) =>
      m.postIds.includes(postId),
    );
    if (committedIndex !== -1) {
      const c = MATCH_COLORS[committedIndex % MATCH_COLORS.length];
      return {
        border: c.border,
        bg: c.bg,
        ring: c.ring,
        dotColor: c.dot,
        label: `Match ${committedIndex + 1}`,
      };
    }
    // A post in the in-progress draft — always the next free color.
    if (draftIds.has(postId)) {
      const draftColorIndex = selection.committed.length % MATCH_COLORS.length;
      const c = MATCH_COLORS[draftColorIndex];
      return {
        border: c.border,
        bg: c.bg,
        ring: c.ring,
        dotColor: c.dot,
        label: isDraftComplete(selection.draft) ? "Ready" : "Selecting...",
      };
    }
    return null;
  }

  async function handleMatchAll() {
    // Every committed match plus the in-progress draft (if it spans ≥2
    // platforms). Each entry becomes ONE UnifiedVideo group.
    const matches = finalizeMatches(selection);
    if (matches.length === 0) return;

    setMatching(true);
    let succeeded = 0;
    // Matches whose POST failed — kept selected so the user can retry them
    // instead of silently losing the selection on a 409 / 429 / network error.
    const failedMatches: typeof matches = [];

    for (const match of matches) {
      try {
        const res = await fetch(endpoints.createUrl, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          // Send ALL post ids for this match (2 to 4) so the backend
          // creates a single group — never separate pairwise links.
          body: JSON.stringify({ platformPostIds: match.postIds }),
        });
        if (!res.ok) throw new Error("Failed");
        succeeded++;
      } catch {
        failedMatches.push(match);
      }
    }

    setMatching(false);
    if (failedMatches.length === 0) {
      // Full success — clear the selection, refresh, and close the panel.
      toast.success(
        `Matched ${succeeded} group${succeeded !== 1 ? "s" : ""}!`,
      );
      setSelection(emptySelection());
      await fetchAll();
      onMatched();
      return;
    }
    // Partial failure — keep the failed matches selected so they aren't lost,
    // refresh the lists, and do NOT close the panel.
    toast.error(`${succeeded} matched, ${failedMatches.length} failed`);
    const freshUnmatched = await fetchAll();
    // Reconcile the failed matches against the refreshed unmatched set: a
    // "failure" may actually have committed server-side (ambiguous network
    // error) or had a post claimed by another tab. Drop any match whose
    // posts are no longer all unmatched — restoring those would leave
    // ghost "@?" rows the user can only ever 409 on. Only keep matches
    // whose every post is still genuinely unmatched.
    if (freshUnmatched) {
      const stillUnmatched = new Set(freshUnmatched.map((p) => p.id));
      const retryable = failedMatches.filter((m) =>
        m.postIds.every((id) => stillUnmatched.has(id)),
      );
      setSelection(selectionFromMatches(retryable));
    } else {
      // Refresh itself failed — keep the failed matches so nothing is lost.
      setSelection(selectionFromMatches(failedMatches));
    }
    // Mirror add/remove: fall back to onMatched so the campaign view still
    // refreshes when the optional onChanged handler isn't supplied.
    (onChanged ?? onMatched)();
  }

  // ── Render ──
  // Bucket unmatched posts by platform — one column each. A YouTube post
  // that lands here must show in its own column (previously YouTube posts
  // were counted but rendered nowhere → "all matched" while count > 0).
  const unmatchedByPlatform: Record<MatchPlatform, UnmatchedPost[]> = {
    INSTAGRAM: unmatchedPosts.filter((p) => p.platform === "INSTAGRAM"),
    TIKTOK: unmatchedPosts.filter((p) => p.platform === "TIKTOK"),
    YOUTUBE: unmatchedPosts.filter((p) => p.platform === "YOUTUBE"),
    FACEBOOK: unmatchedPosts.filter((p) => p.platform === "FACEBOOK"),
  };

  // Payout lookup for the chips: a group finds its money by UnifiedVideo id,
  // a standalone unmatched post by its own post id (the breakdown's earningId
  // for loners), and any member post by its post id. null when no earnings
  // loaded → no money UI anywhere.
  const getPayout: PayoutLookup | null = (() => {
    if (!earnings) return null;
    const byKey = new Map<string, PanelPayoutVideo>();
    for (const v of earnings.videos) {
      byKey.set(v.earningId, v);
      if (v.unifiedVideoId) byKey.set(v.unifiedVideoId, v);
      for (const p of v.platforms) byKey.set(p.postId, v);
    }
    return (key: string) => byKey.get(key) ?? null;
  })();

  // ONE PLATFORM = NOTHING TO MATCH. A match is the same video on 2+
  // platforms, so when every video in scope sits on a single platform there
  // is nothing to match against: no tabs, no builder — just the videos, as one
  // list. (Any matched group already spans 2+ platforms, so groups imply the
  // tabs.) The second platform's first video brings the tabs back.
  const singlePlatform =
    matchedGroups.length === 0 &&
    unmatchedPosts.length > 0 &&
    new Set(unmatchedPosts.map((p) => p.platform)).size === 1;
  // A selection made while a second platform was here would otherwise hide
  // and come back pointing at posts that may be gone.
  useEffect(() => {
    if (singlePlatform) setSelection(emptySelection());
  }, [singlePlatform]);
  // ZERO VIDEOS = NOTHING TO MATCH either: one empty line, no tabs, no sort,
  // no payout row. The tabs exist only when there is something to match: a
  // matched group, or unmatched videos on 2+ platforms. This also keeps the
  // spinner alone until the first load lands (no tab bar that then vanishes).
  const noVideos = matchedGroups.length === 0 && unmatchedPosts.length === 0;
  const showTabs =
    matchedGroups.length > 0 ||
    new Set(unmatchedPosts.map((p) => p.platform)).size > 1;

  // Payout summary — the creator's canonical total for this scope, the same
  // number on the brand and creator lenses (and the same number the pay cycle
  // pays). Rendered only when the earnings endpoint loaded.
  const payoutBar = earnings ? (
      <div className="flex items-center justify-between gap-3 rounded-xl border border-themed bg-[var(--surface-secondary)] px-4 py-3">
        <div className="flex items-center gap-2.5 min-w-0">
          <DollarSign className="w-4 h-4 text-themed-dim shrink-0" />
          {/* ⛔ THE EXPLANATION IS A HOVER, NOT A LINE (owner, 2026-08-31:
              *"move this subtext into an i icon"*). It states a rule people
              query when the number surprises them, so it has to stay
              reachable - it just does not need to sit under the label all
              the time. A real <button> trigger, so Radix opens it on focus
              as well as hover and a keyboard can reach it. */}
          <div className="min-w-0">
            <span className="inline-flex items-center gap-1.5">
              <p className="text-xs font-semibold text-themed whitespace-nowrap">Total payout</p>
              <TooltipProvider delayDuration={0}>
                <Tooltip>
                  <TooltipTrigger asChild>
                    <button
                      type="button"
                      aria-label="How total payout is worked out"
                      data-testid="total-payout-info"
                      className="inline-flex items-center justify-center rounded-sm text-themed-dim transition-colors hover:text-themed-muted focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--color-primary)]"
                    >
                      <Info className="h-3 w-3" aria-hidden="true" />
                    </button>
                  </TooltipTrigger>
                  <TooltipContent side="bottom" className="max-w-xs">
                    Each video pays once on its best platform, including its
                    share of any view bonus.
                  </TooltipContent>
                </Tooltip>
              </TooltipProvider>
            </span>
          </div>
        </div>
        <span className="text-base font-medium text-themed tabular-nums shrink-0">
          {fmtMoney(earnings.totalEarnings)}
        </span>
      </div>
  ) : null;

  // The panel body is identical for both variants — only the wrapper differs.
  const panelBody = (
    <>
      {payoutBar && showTabs && <div className="mb-4">{payoutBar}</div>}
      {/* One list: the sort shares the payout row (no row of its own); on a
          phone the bar needs the width, so the sort drops under it. */}
      {singlePlatform && (
        <div className="mb-4 flex flex-wrap items-center gap-2">
          {payoutBar && <div className="min-w-[16rem] flex-1">{payoutBar}</div>}
          <SortSelect
            value={sortOption}
            onChange={setSortOption}
            ariaLabel="Sort videos"
            className="ml-auto"
          />
        </div>
      )}

      {/* Tabs */}
      {showTabs && (
        <div className="flex border-b border-themed mb-4">
          <button
            type="button"
            onClick={() => pickTab("matched")}
            className={`flex-1 pb-2.5 text-xs font-medium transition-colors border-b-2 ${
              tab === "matched"
                ? "border-[var(--color-primary)] text-[var(--link)]"
                : "border-transparent text-themed-dim hover:text-themed"
            }`}
          >
            <Link2 className="w-3.5 h-3.5 inline mr-1.5" />
            Matched ({matchedGroups.length})
          </button>
          <button
            type="button"
            onClick={() => pickTab("unmatched")}
            className={`flex-1 pb-2.5 text-xs font-medium transition-colors border-b-2 ${
              tab === "unmatched"
                ? "border-[var(--color-primary)] text-[var(--link)]"
                : "border-transparent text-themed-dim hover:text-themed"
            }`}
          >
            <Link2Off className="w-3.5 h-3.5 inline mr-1.5" />
            Unmatched ({unmatchedPosts.length})
          </button>
        </div>
      )}

      {loading ? (
        <div className="flex items-center justify-center py-20">
          <RippleLoader variant="inline" />
        </div>
      ) : noVideos && loadFailed ? (
        <div className="py-10 text-center">
          <p className="text-sm text-themed-muted">Couldn&apos;t load videos</p>
          <button
            type="button"
            onClick={() => void fetchAll()}
            className="mt-1 text-xs text-[var(--link)] hover:text-[var(--color-primary)] transition-colors"
          >
            Try again
          </button>
        </div>
      ) : noVideos ? (
        <p className="py-10 text-center text-sm text-themed-muted">No videos yet</p>
      ) : singlePlatform ? (
        <SinglePlatformList
          posts={unmatchedPosts}
          sortOption={sortOption}
          getPayout={getPayout}
          healUrlFor={endpoints.thumbnailUrl}
          renderPayout={renderPayout}
          irrelevantLens={irrelevantLens}
          viewFreezeDays={viewFreezeDays}
          onToggleIrrelevant={
            irrelevantLens && !readOnly ? handleToggleIrrelevant : undefined
          }
        />
      ) : tab === "matched" ? (
        <MatchedTab
          groups={matchedGroups}
          endpoints={endpoints}
          readOnly={readOnly}
          unlinkingLinkId={unlinkingLinkId}
          pickerSlot={pickerSlot}
          sortOption={sortOption}
          onSortChange={setSortOption}
          page={matchedPage}
          onPageChange={setMatchedPage}
          getPayout={getPayout}
          renderPayout={renderPayout}
          irrelevantLens={irrelevantLens}
          viewFreezeDays={viewFreezeDays}
          onRemovePost={handleRemovePost}
          onOpenPicker={setPickerSlot}
          onAddToGroup={handleAddToGroup}
          onToggleIrrelevant={
            irrelevantLens && !readOnly ? handleToggleIrrelevant : undefined
          }
        />
      ) : (
        <UnmatchedTab
          unmatchedByPlatform={unmatchedByPlatform}
          unmatchedTotal={unmatchedPosts.length}
          selection={selection}
          lockedIds={lockedIds}
          matching={matching}
          readOnly={readOnly}
          unmatchedPosts={unmatchedPosts}
          sortOption={sortOption}
          onSortChange={setSortOption}
          getPostStyle={getPostStyle}
          getPayout={getPayout}
          healUrlFor={endpoints.thumbnailUrl}
          renderPayout={renderPayout}
          irrelevantLens={irrelevantLens}
          viewFreezeDays={viewFreezeDays}
          onSelect={handleSelect}
          onRemoveCommitted={(i) => setSelection((p) => removeCommitted(p, i))}
          onRemoveDraftSlot={(pl) => setSelection((p) => removeFromDraft(p, pl))}
          onMatchAll={handleMatchAll}
          onToggleIrrelevant={
            irrelevantLens && !readOnly ? handleToggleIrrelevant : undefined
          }
        />
      )}
    </>
  );

  // Inline hosts mount the panel only while their row is expanded — render
  // nothing when closed (the slideout variant leaves open/close transitions
  // to SlideoutPanel's AnimatePresence).
  if (variant === "inline") {
    return open ? <div>{panelBody}</div> : null;
  }

  // max-w-4xl (was 3xl): the unmatched tab now lays out FOUR platform
  // columns — the extra width keeps each column as wide as the old
  // 3-column layout.
  return (
    <SlideoutPanel
      open={open}
      onClose={onClose}
      title="Match Videos"
      width="max-w-4xl"
    >
      {panelBody}
    </SlideoutPanel>
  );
}

// ─── Matched Tab ────────────────────────────────────────────────────────────

function MatchedTab({
  groups,
  endpoints,
  readOnly,
  unlinkingLinkId,
  pickerSlot,
  sortOption,
  onSortChange,
  page,
  onPageChange,
  getPayout,
  renderPayout,
  irrelevantLens,
  viewFreezeDays,
  onRemovePost,
  onOpenPicker,
  onAddToGroup,
  onToggleIrrelevant,
}: {
  groups: MatchedGroup[];
  endpoints: MatchPanelEndpoints;
  readOnly: boolean;
  unlinkingLinkId: string | null;
  pickerSlot: string | null;
  sortOption: PanelSortOption;
  onSortChange: (opt: PanelSortOption) => void;
  /** Current 1-indexed matched-groups page (MATCHED_GROUPS_PAGE_SIZE per page). */
  page: number;
  onPageChange: (page: number) => void;
  /** Canonical payout lookup (group id → money); null hides all money UI. */
  getPayout: PayoutLookup | null;
  /** The payout area (chip / editor / Custom badge) for one payout row. */
  renderPayout: (
    payout: PanelPayoutVideo | null,
    opts: { offCampaign: boolean },
  ) => ReactNode;
  /** Which irrelevant family drives the toggle (styles the undo rules). */
  irrelevantLens: "brand" | "creator" | null;
  /** Resolved freeze window; undefined/null = no "Views final" tag. */
  viewFreezeDays?: number | null;
  onRemovePost: (group: MatchedGroup, post: MatchedPairPost) => void;
  onOpenPicker: (slot: string | null) => void;
  onAddToGroup: (groupId: string, platformPostId: string) => Promise<void>;
  /** Mark Irrelevant / Undo for one post; absent when neither family set. */
  onToggleIrrelevant?: (postId: string, next: boolean) => void;
}) {
  // Sort the groups according to the selected option. Pure — returns a new
  // array so the original `groups` state is never mutated.
  const sortedGroups: MatchedGroup[] = (() => {
    switch (sortOption) {
      case "most-views":   return sortMatchGroupsByMostViews(groups);
      case "least-views":  return sortMatchGroupsByLeastViews(groups);
      case "oldest":       return sortMatchGroupsByOldest(groups);
      case "most-recent":
      default:             return sortMatchGroupsByMostRecent(groups);
    }
  })();

  if (groups.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center py-20 text-themed/50">
        <Link2 className="w-10 h-10 mb-3 opacity-40" />
        <p className="text-sm font-medium">No matched videos yet</p>
      </div>
    );
  }

  // 5-per-page client-side slice — the "Matched (N)" tab label above still
  // reads groups.length (the TOTAL), never pagedGroups.length.
  const pageCount = Math.max(
    1,
    Math.ceil(sortedGroups.length / MATCHED_GROUPS_PAGE_SIZE),
  );
  const pagedGroups = sortedGroups.slice(
    (page - 1) * MATCHED_GROUPS_PAGE_SIZE,
    page * MATCHED_GROUPS_PAGE_SIZE,
  );

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between gap-2 mb-2">
        <p className="text-xs text-themed-dim">
          {readOnly
            ? "Read-only: exit the View-as session to manage matches."
            : "Remove a post to unmatch just that platform. The rest stay matched. Click an empty slot to add a missing platform."}
        </p>
        <SortSelect
          value={sortOption}
          onChange={onSortChange}
          ariaLabel="Sort matched videos"
        />
      </div>
      {pagedGroups.map((group, i) => {
        // GLOBAL index across pages (not the page-local slice index `i`) so
        // a group's color stays stable/continuous as the user pages through
        // — otherwise colors restart at page boundaries and two adjacent
        // groups straddling a page break can collide.
        const globalIndex = (page - 1) * MATCHED_GROUPS_PAGE_SIZE + i;
        const c = MATCH_COLORS[globalIndex % MATCH_COLORS.length];
        // Render every post in the group (1 IG + 1 TikTok + 1 YouTube +
        // 1 Facebook at most), ordered consistently. A 4-platform video
        // shows 4 cards.
        const posts = [...group.platformPosts].sort(
          (a, b) =>
            PLATFORM_ORDER.indexOf(a.platform.toUpperCase() as MatchPlatform) -
            PLATFORM_ORDER.indexOf(b.platform.toUpperCase() as MatchPlatform),
        );
        const presentPlatforms = new Set(
          posts.map((p) => p.platform.toUpperCase()),
        );
        // Platforms NOT yet in this group — each gets an empty placeholder
        // slot so the user can add the missing platform to the match.
        const missingPlatforms = PLATFORM_ORDER.filter(
          (pl) => !presentPlatforms.has(pl),
        );
        // While ANY post in this group is being removed, lock every
        // remove control in the group — concurrent DELETEs in one
        // group could race the exclusion writes / group dissolution.
        const groupBusy = posts.some((p) => unlinkingLinkId === p.linkId);
        // The whole group is flagged when any member carries an irrelevant
        // mark (the endpoints propagate the flag group-wide). The actor
        // (creator family only) labels the badge: "by you" vs "by your brand".
        const groupIrrelevant = posts.some((p) => p.markedIrrelevant);
        const groupIrrelevantBy =
          posts.find((p) => p.markedIrrelevant)?.markedIrrelevantBy ?? null;
        // A group touching the member's personal accounts is DISPLAY-ONLY
        // on the brand side: the brand link/unlink routes fail closed on it,
        // so no mutation controls (remove / placeholders) are offered.
        const groupOffCampaign = posts.some((p) => p.onCampaign === false);
        const payout = getPayout ? getPayout(group.id) : null;

        return (
          <Card key={group.id} className="p-3 sm:p-4">
            {/* Group header: color identity dot, per-platform version chips
                with each platform's own views, and the canonical payout chip
                for the whole group (paid once, on its best platform). */}
            <div className="flex items-center gap-2 flex-wrap mb-2.5">
              <div className={`w-2.5 h-2.5 rounded-full ${c.dot} shrink-0`} />
              <span className="text-xs font-semibold text-themed">
                Matched on {posts.length} platform
                {posts.length !== 1 ? "s" : ""}
              </span>
              {posts.map((post) => (
                <span
                  key={post.linkId}
                  title={
                    post.viewCount > 0
                      ? `${post.viewCount.toLocaleString("en-US")} views on ${post.platform}`
                      : `No view count has ever been reported for this ${post.platform} post`
                  }
                  className="inline-flex items-center gap-1 rounded-full bg-[var(--surface-secondary)] px-2 py-0.5 text-[10px] font-medium text-themed-muted tabular-nums"
                >
                  <PlatformIcon platform={post.platform} className="w-2.5 h-2.5" />
                  {formatViewCount(post.viewCount)}
                </span>
              ))}
              {groupIrrelevant && (
                <IrrelevantBadge
                  by={irrelevantLens === "creator" ? (groupIrrelevantBy ?? "BRAND") : null}
                />
              )}
              {groupOffCampaign && <OffCampaignBadge />}
              {payout && (
                <span className="ml-auto shrink-0">
                  {renderPayout(payout, { offCampaign: groupOffCampaign })}
                </span>
              )}
            </div>
            <div className="flex items-stretch gap-2 flex-wrap">
              {posts.map((post) => (
                <MatchedPostCard
                  key={post.linkId}
                  post={post}
                  healUrl={
                    endpoints.thumbnailUrl
                      ? endpoints.thumbnailUrl(post.platformPostId)
                      : null
                  }
                  removing={unlinkingLinkId === post.linkId}
                  disabled={groupBusy}
                  // Unmatch is hidden in read-only mode AND for any group
                  // touching an off-campaign post — the brand unlink route
                  // fails closed on such groups (404), so never offer it.
                  hideRemove={readOnly || groupOffCampaign}
                  irrelevantLens={irrelevantLens}
                  viewFreezeDays={viewFreezeDays}
                  onRemove={() => onRemovePost(group, post)}
                  onToggleIrrelevant={
                    onToggleIrrelevant && post.onCampaign !== false
                      ? () =>
                          onToggleIrrelevant(
                            post.platformPostId,
                            !post.markedIrrelevant,
                          )
                      : undefined
                  }
                />
              ))}
              {/* A group with flagged members can't take new posts —
                  the server 400s the link (a clean post joining a
                  disowned group would make a MIXED group whose unflagged
                  platforms still count in brand stats). Same for a group
                  touching the member's personal accounts — the brand link
                  route fails closed on it. Hide the placeholder slots
                  instead of offering a doomed pick. */}
              {!readOnly &&
                !groupIrrelevant &&
                !groupOffCampaign &&
                missingPlatforms.map((platform) => {
                  const slotKey = `${group.id}:${platform}`;
                  return (
                    <PlaceholderSlot
                      key={slotKey}
                      platform={platform}
                      open={pickerSlot === slotKey}
                      optionsUrl={endpoints.unmatchedUrl(platform)}
                      healUrlFor={endpoints.thumbnailUrl}
                      onOpen={() => onOpenPicker(slotKey)}
                      onClose={() => onOpenPicker(null)}
                      onPick={(postId) => onAddToGroup(group.id, postId)}
                    />
                  );
                })}
            </div>
          </Card>
        );
      })}
      <ScheduledPostsPagination
        page={page}
        pageCount={pageCount}
        onPageChange={onPageChange}
        ariaLabel="Matched videos pagination"
      />
    </div>
  );
}

// ─── Matched post card (one post in a group, with a remove control) ─────────

function MatchedPostCard({
  post,
  healUrl,
  removing,
  disabled,
  hideRemove,
  irrelevantLens,
  viewFreezeDays,
  onRemove,
  onToggleIrrelevant,
}: {
  post: MatchedPairPost;
  /** Self-heal thumbnail endpoint for this post (endpoints.thumbnailUrl). */
  healUrl?: string | null;
  removing: boolean;
  /** True while a sibling post in the same group is being removed. */
  disabled: boolean;
  /** Read-only mode — render the card without its remove control. */
  hideRemove: boolean;
  /** Which irrelevant family drives the toggle (creator: brand-mark lock). */
  irrelevantLens: "brand" | "creator" | null;
  /** Resolved freeze window; undefined/null = no "Views final" tag. */
  viewFreezeDays?: number | null;
  onRemove: () => void;
  /** Mark Irrelevant / Undo for this post; absent when neither family set. */
  onToggleIrrelevant?: () => void;
}) {
  const irrelevant = post.markedIrrelevant === true;
  const offCampaign = post.onCampaign === false;
  // Creator lens: an undo is only offered on the creator's OWN marks. A
  // brand mark (or an unknown actor — fail closed) keeps the control visible
  // but disabled, mirroring the server's 403 (money safety).
  const undoLocked =
    irrelevantLens === "creator" &&
    irrelevant &&
    post.markedIrrelevantBy !== "CREATOR";
  // Click-through to the live post (owner: "it should go to the video, not
  // just the platform") — null renders a plain, non-link thumbnail.
  const videoUrl = cardVideoUrl(post);
  const postedLabel = fmtPostedDate(post.postedAt);
  return (
    <div
      className={`flex items-start gap-2.5 min-w-[170px] flex-1 rounded-lg border border-themed bg-[var(--surface-secondary)] p-2.5 ${
        irrelevant ? "opacity-50" : ""
      }`}
    >
      <ThumbnailVideoLink videoUrl={videoUrl} platform={post.platform}>
        <Thumbnail url={post.mediaUrl} healUrl={healUrl} size={44} />
      </ThumbnailVideoLink>
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-1">
          <PlatformIcon platform={post.platform} />
          <span className="text-xs font-medium text-themed truncate">
            {formatHandle(post.username)}
          </span>
          {irrelevant && (
            <IrrelevantBadge
              by={
                irrelevantLens === "creator"
                  ? (post.markedIrrelevantBy ?? "BRAND")
                  : null
              }
            />
          )}
          {offCampaign && <OffCampaignBadge />}
        </div>
        {post.caption && (
          <p className="text-[10px] text-themed/50 truncate">
            {truncate(post.caption, 32)}
          </p>
        )}
        <span className="flex flex-wrap items-center gap-x-1.5 gap-y-1 text-[10px] text-themed/40 tabular-nums">
          <span className="flex items-center gap-0.5">
            <Eye className="w-2.5 h-2.5" /> {formatViewCount(post.viewCount)} views
          </span>
          {isRowViewsFrozen(post.postedAt, viewFreezeDays) && <ViewsFinalBadge />}
        </span>
        {postedLabel && (
          <span className="text-[10px] text-themed/40">Posted {postedLabel}</span>
        )}
        {/* Per-version actions: a clearly-labeled Unmatch (replaces the old
            corner X) and the irrelevant toggle. */}
        {(!hideRemove || onToggleIrrelevant) && (
          <div className="flex items-center gap-3 mt-1.5">
            {!hideRemove && (
              <button
                type="button"
                disabled={removing || disabled}
                onClick={onRemove}
                title="Remove this post from the match"
                aria-label={`Remove ${post.platform} post from match`}
                className="inline-flex items-center gap-1 text-[10px] font-medium text-themed-dim hover:text-[var(--color-danger)] disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
              >
                {removing ? (
                  <RippleLoader variant="inline" hideLabel color="current" label="Loading" size={10} />
                ) : (
                  <Link2Off className="w-2.5 h-2.5" />
                )}
                Unmatch
              </button>
            )}
            {onToggleIrrelevant && (
              <IrrelevantToggle
                irrelevant={irrelevant}
                disabled={undoLocked}
                onToggle={onToggleIrrelevant}
              />
            )}
          </div>
        )}
      </div>
    </div>
  );
}

// ─── Placeholder slot for a missing platform + its picker ───────────────────

function PlaceholderSlot({
  platform,
  open,
  optionsUrl,
  healUrlFor,
  onOpen,
  onClose,
  onPick,
}: {
  platform: MatchPlatform;
  open: boolean;
  /** GET url for this platform's unmatched posts (endpoints.unmatchedUrl). */
  optionsUrl: string;
  /** Self-heal thumbnail url builder (endpoints.thumbnailUrl). */
  healUrlFor?: (postId: string) => string;
  onOpen: () => void;
  onClose: () => void;
  onPick: (postId: string) => Promise<void>;
}) {
  const toast = useToast();
  const [loading, setLoading] = useState(false);
  const [options, setOptions] = useState<UnmatchedPost[]>([]);
  const [adding, setAdding] = useState<string | null>(null);

  // Load this platform's unmatched posts (scoped server-side) when the
  // picker opens. Every unmatched video on the platform is offered — a
  // deliberate manual add intentionally OVERRIDES any prior manual-unmatch
  // exclusion (the server clears the exclusion rows on the add request).
  // EXCEPT marked-irrelevant posts (brand family): they stay listed but
  // render muted/unselectable, exactly like the Unmatched-tab cards — the
  // add-link route 400s them server-side too.
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setLoading(true);
    fetch(optionsUrl)
      .then((res) => (res.ok ? res.json() : Promise.reject(res)))
      .then((data) => {
        if (!cancelled) setOptions(data.items ?? []);
      })
      .catch(() => {
        if (!cancelled) toast.error("Failed to load videos");
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open, optionsUrl, toast]);

  return (
    <div className="relative flex-1 min-w-[160px]">
      <button
        type="button"
        onClick={open ? onClose : onOpen}
        title={`Add a ${PLATFORM_LABEL[platform]} video to this match`}
        className="w-full flex items-center gap-2 rounded-lg border border-dashed border-themed/60 bg-[var(--surface-secondary)] p-2 hover:border-[color-mix(in_srgb,var(--color-primary)_52%,transparent)] hover:bg-[color-mix(in_srgb,var(--color-primary)_20%,transparent)] transition-colors"
      >
        <div className="w-10 h-10 rounded-md flex items-center justify-center bg-[var(--surface-hover)] shrink-0">
          <Plus className="w-4 h-4 text-themed/40" />
        </div>
        <div className="flex items-center gap-1 min-w-0">
          <PlatformIcon platform={platform} />
          <span className="text-[11px] text-themed/50 truncate">
            Add {PLATFORM_LABEL[platform]}
          </span>
        </div>
      </button>

      {open && (
        <div className="absolute z-20 mt-1 left-0 right-0 max-h-72 overflow-y-auto rounded-lg border border-themed bg-[var(--surface)] overlay-shadow p-2 space-y-1.5">
          <div className="flex items-center justify-between px-1 pb-1">
            <span className="text-[11px] font-medium text-themed-dim">
              Pick a {PLATFORM_LABEL[platform]} video
            </span>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close picker"
              className="p-0.5 rounded text-themed-dim hover:text-[var(--color-danger)] transition-colors"
            >
              <X className="w-3 h-3" />
            </button>
          </div>
          {loading ? (
            <div className="flex justify-center py-6">
              <RippleLoader variant="inline" />
            </div>
          ) : options.length === 0 ? (
            <p className="text-[11px] text-themed/40 text-center py-6">
              No unmatched {PLATFORM_LABEL[platform]} videos
            </p>
          ) : (
            options.map((opt) => {
              // A marked-irrelevant post can't join an EXISTING group either
              // (the add-link route 400s it) — mirror the Unmatched-tab cards:
              // muted, badged, unselectable. Same for an off-campaign
              // (personal-account) post — the brand link route 404s it.
              const irrelevant = opt.markedIrrelevant === true;
              const offCampaign = opt.onCampaign === false;
              return (
                <button
                  key={opt.id}
                  type="button"
                  disabled={adding !== null || irrelevant || offCampaign}
                  title={
                    irrelevant
                      ? "Marked irrelevant. Undo the flag before matching"
                      : offCampaign
                        ? "Not on your UGC deal, so it can't join your matches"
                        : undefined
                  }
                  onClick={async () => {
                    setAdding(opt.id);
                    // onPick refreshes the panel — on success it unmounts this
                    // component; on failure it stays mounted, so clear `adding`
                    // afterwards or every option stays permanently disabled.
                    try {
                      await onPick(opt.id);
                    } finally {
                      setAdding(null);
                    }
                  }}
                  className={`w-full flex items-center gap-2 rounded-md border border-themed p-1.5 text-left hover:border-[color-mix(in_srgb,var(--color-primary)_52%,transparent)] hover:bg-[color-mix(in_srgb,var(--color-primary)_20%,transparent)] disabled:opacity-50 transition-colors ${
                    irrelevant || offCampaign ? "opacity-50 cursor-not-allowed" : ""
                  }`}
                >
                  <Thumbnail
                    url={opt.mediaUrl}
                    healUrl={healUrlFor ? healUrlFor(opt.id) : null}
                    size={36}
                  />
                  <div className="min-w-0 flex-1">
                    <span className="flex items-center gap-1 min-w-0">
                      <span className="text-[11px] font-medium text-themed truncate">
                        {formatHandle(opt.username)}
                      </span>
                      {irrelevant && <IrrelevantBadge />}
                      {offCampaign && <OffCampaignBadge />}
                    </span>
                    {opt.caption && (
                      <p className="text-[10px] text-themed/50 truncate">
                        {truncate(opt.caption, 36)}
                      </p>
                    )}
                  </div>
                  {adding === opt.id && (
                    <RippleLoader variant="inline" hideLabel color="current" label="Loading" size={14} className="shrink-0" />
                  )}
                </button>
              );
            })
          )}
        </div>
      )}
    </div>
  );
}

// ─── Unmatched Tab ──────────────────────────────────────────────────────────

function UnmatchedTab({
  unmatchedByPlatform,
  unmatchedTotal,
  selection,
  lockedIds,
  matching,
  readOnly,
  unmatchedPosts,
  sortOption,
  onSortChange,
  getPostStyle,
  getPayout,
  healUrlFor,
  renderPayout,
  irrelevantLens,
  viewFreezeDays,
  onSelect,
  onRemoveCommitted,
  onRemoveDraftSlot,
  onMatchAll,
  onToggleIrrelevant,
}: {
  unmatchedByPlatform: Record<MatchPlatform, UnmatchedPost[]>;
  unmatchedTotal: number;
  selection: MatchSelection;
  lockedIds: Set<string>;
  matching: boolean;
  readOnly: boolean;
  unmatchedPosts: UnmatchedPost[];
  sortOption: PanelSortOption;
  onSortChange: (opt: PanelSortOption) => void;
  getPostStyle: (id: string) => PostStyle | null;
  /** Canonical payout lookup (post id → money); null hides all money UI. */
  getPayout: PayoutLookup | null;
  /** Self-heal thumbnail url builder (endpoints.thumbnailUrl). */
  healUrlFor?: (postId: string) => string;
  /** The payout area (chip / editor / Custom badge) for one payout row. */
  renderPayout: (
    payout: PanelPayoutVideo | null,
    opts: { offCampaign: boolean },
  ) => ReactNode;
  /** Which irrelevant family drives the toggle (styles the undo rules). */
  irrelevantLens: "brand" | "creator" | null;
  /** Resolved freeze window; undefined/null = no "Views final" tag. */
  viewFreezeDays?: number | null;
  onSelect: (id: string) => void;
  onRemoveCommitted: (index: number) => void;
  onRemoveDraftSlot: (platform: MatchPlatform) => void;
  onMatchAll: () => void;
  /** Mark Irrelevant / Undo for one post; absent when neither family set. */
  onToggleIrrelevant?: (postId: string, next: boolean) => void;
}) {
  // "All matched" only when there are genuinely zero unmatched posts — not
  // just zero IG/TikTok (a YouTube-only remainder must still show).
  if (unmatchedTotal === 0) {
    return (
      <div className="flex flex-col items-center justify-center py-20 text-themed/50">
        <Link2 className="w-10 h-10 mb-3 opacity-40" />
        <p className="text-sm font-medium">All videos are matched!</p>
      </div>
    );
  }

  const findPost = (id: string) => unmatchedPosts.find((p) => p.id === id);
  const draftPlatforms = PLATFORM_ORDER.filter(
    (pl) => selection.draft[pl] !== undefined,
  );
  const draftReady = isDraftComplete(selection.draft);
  const totalMatches = pendingMatchCount(selection);

  return (
    <div className="flex flex-col h-full">
      <div className="flex items-start justify-between gap-2 mb-4">
        <p className="text-xs text-themed-dim">
          {readOnly
            ? "Read-only: exit the View-as session to build matches."
            : "Click cards to build a match: one video per platform (2 to 4 platforms). Click another card on a platform you already picked to finish that match and start the next one."}
        </p>
        <SortSelect
          value={sortOption}
          onChange={onSortChange}
          ariaLabel="Sort unmatched videos"
        />
      </div>

      {/* Committed matches summary */}
      {selection.committed.length > 0 && (
        <div className="mb-3 space-y-1.5">
          <p className="text-xs font-medium text-themed-dim">
            {selection.committed.length} match
            {selection.committed.length !== 1 ? "es" : ""} ready
          </p>
          {selection.committed.map((match, i) => {
            const c = MATCH_COLORS[i % MATCH_COLORS.length];
            return (
              <div
                key={i}
                className={`flex items-center gap-2 px-3 py-1.5 rounded-lg border ${c.border} ${c.bg} text-xs`}
              >
                <div className={`w-2 h-2 rounded-full ${c.dot} shrink-0`} />
                {match.postIds.map((id, idx) => {
                  const post = findPost(id);
                  return (
                    <span key={id} className="flex items-center gap-1 min-w-0">
                      {idx > 0 && (
                        <span className="text-themed-dim mx-0.5">&harr;</span>
                      )}
                      {post && <PlatformIcon platform={post.platform} />}
                      <span className="text-themed truncate max-w-[80px]">
                        {formatHandle(post?.username ?? "?")}
                      </span>
                    </span>
                  );
                })}
                <button
                  type="button"
                  onClick={() => onRemoveCommitted(i)}
                  className="ml-auto p-0.5 rounded text-themed-dim hover:text-[var(--color-danger)] transition-colors shrink-0"
                  aria-label="Remove match"
                >
                  <X className="w-3 h-3" />
                </button>
              </div>
            );
          })}
        </div>
      )}

      {/* In-progress draft */}
      {draftPlatforms.length > 0 && (
        <div className="mb-4">
          <p className="text-xs font-medium text-themed-dim mb-1.5">
            Building match {selection.committed.length + 1}
            {draftReady ? ": ready" : ": pick one more platform"}
          </p>
          <div
            className={`flex items-center gap-2 px-3 py-1.5 rounded-lg border border-dashed text-xs ${
              draftReady
                ? `${MATCH_COLORS[selection.committed.length % MATCH_COLORS.length].border} ${MATCH_COLORS[selection.committed.length % MATCH_COLORS.length].bg}`
                : "border-themed bg-[var(--surface-secondary)]"
            }`}
          >
            {draftPlatforms.map((pl, idx) => {
              const id = selection.draft[pl];
              const post = id ? findPost(id) : undefined;
              return (
                <span key={pl} className="flex items-center gap-1 min-w-0">
                  {idx > 0 && (
                    <span className="text-themed-dim mx-0.5">&harr;</span>
                  )}
                  <PlatformIcon platform={pl} />
                  <span className="text-themed truncate max-w-[80px]">
                    {formatHandle(post?.username ?? "?")}
                  </span>
                  <button
                    type="button"
                    onClick={() => onRemoveDraftSlot(pl)}
                    className="p-0.5 rounded text-themed-dim hover:text-[var(--color-danger)] transition-colors shrink-0"
                    aria-label={`Remove ${PLATFORM_LABEL[pl]} from draft`}
                  >
                    <X className="w-3 h-3" />
                  </button>
                </span>
              );
            })}
          </div>
        </div>
      )}

      {/* One column per platform — each sorted by the shared panel sort.
          THE FOUR COLUMNS ARE THE FOUR PLATFORMS, so the grouping is the
          meaning and it survives every width; only the ARRANGEMENT changes.
          Below `lg` four columns put a card at ~80px, which clipped the
          handle, the caption, the view count and the "Views final" tag away
          entirely and overlapped the platform headers into each other — the
          whole surface was unreadable on a phone. So the buckets stack (one
          full-width section per platform, header included) and pair up at
          `sm`; the shipped 4-across returns at `lg`, where the slideout is
          its full max-w-4xl and each column is the ~205px it always was.
          The per-column scroller is `lg`-only for the same reason: stacked,
          four equal-height rows would each get a quarter of the panel, so
          below `lg` the sections size to their content and the panel body
          (SlideoutPanel's `flex-1 overflow-y-auto`) does the scrolling. */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 lg:flex-1 lg:min-h-0">
        {PLATFORM_ORDER.map((platform) => {
          const posts = sortUnmatchedPosts(
            unmatchedByPlatform[platform],
            sortOption,
          );
          return (
            <div key={platform} className="flex flex-col lg:min-h-0">
              <div className="flex items-center gap-1.5 mb-3 pb-2 border-b border-themed">
                <PlatformIcon platform={platform} className="w-4 h-4" />
                <h3 className="text-sm font-semibold text-themed">
                  {PLATFORM_LABEL[platform]}
                </h3>
                <span className="text-xs text-themed/50">({posts.length})</span>
              </div>
              {posts.length === 0 ? (
                <p className="text-xs text-themed/40 text-center py-8">
                  None unmatched
                </p>
              ) : (
                <div className="space-y-2 lg:overflow-y-auto lg:flex-1 pr-1">
                  {posts.map((post) => (
                    <PostCard
                      key={post.id}
                      post={post}
                      style={getPostStyle(post.id)}
                      payoutArea={renderPayout(
                        getPayout ? getPayout(post.id) : null,
                        { offCampaign: post.onCampaign === false },
                      )}
                      irrelevantLens={irrelevantLens}
                      viewFreezeDays={viewFreezeDays}
                      healUrl={healUrlFor ? healUrlFor(post.id) : null}
                      // Only committed posts are locked; draft posts stay
                      // clickable so the user can toggle them off. In
                      // read-only mode every card is inert. A marked-
                      // irrelevant post can't join a new match; neither can
                      // an off-campaign (personal-account) post.
                      disabled={
                        readOnly ||
                        lockedIds.has(post.id) ||
                        post.markedIrrelevant === true ||
                        post.onCampaign === false
                      }
                      onSelect={() => onSelect(post.id)}
                      onToggleIrrelevant={
                        onToggleIrrelevant && post.onCampaign !== false
                          ? () =>
                              onToggleIrrelevant(
                                post.id,
                                !post.markedIrrelevant,
                              )
                          : undefined
                      }
                    />
                  ))}
                </div>
              )}
            </div>
          );
        })}
      </div>

      {/* Match button — hidden entirely in read-only mode (no mutations). */}
      {readOnly ? null : (
      <div className="pt-4 mt-4 border-t border-themed shrink-0">
        <button
          type="button"
          onClick={onMatchAll}
          disabled={totalMatches === 0 || matching}
          className="w-full flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg bg-[var(--color-primary)] text-[var(--color-primary-foreground)] text-sm font-medium hover:bg-[var(--color-primary-hover)] disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
        >
          {matching ? (
            <>
              <RippleLoader variant="inline" hideLabel color="current" label="Loading" size={16} /> Matching{" "}
              {totalMatches} group{totalMatches !== 1 ? "s" : ""}...
            </>
          ) : (
            <>
              <Link2 className="w-4 h-4" /> Match {totalMatches} Group
              {totalMatches !== 1 ? "s" : ""}
            </>
          )}
        </button>
      </div>
      )}
    </div>
  );
}

// ─── Single-platform list ───────────────────────────────────────────────────

/**
 * Every video on one platform: the unmatched rows (same card, sort, payout
 * chip, irrelevant / off-campaign badges and Mark Irrelevant), as one list
 * with no selection — there is nothing to match them against. The section
 * heading on the host already carries the count.
 */
function SinglePlatformList({
  posts,
  sortOption,
  getPayout,
  healUrlFor,
  renderPayout,
  irrelevantLens,
  viewFreezeDays,
  onToggleIrrelevant,
}: {
  posts: UnmatchedPost[];
  sortOption: PanelSortOption;
  getPayout: PayoutLookup | null;
  healUrlFor?: (postId: string) => string;
  renderPayout: (
    payout: PanelPayoutVideo | null,
    opts: { offCampaign: boolean },
  ) => ReactNode;
  irrelevantLens: "brand" | "creator" | null;
  viewFreezeDays?: number | null;
  onToggleIrrelevant?: (postId: string, next: boolean) => void;
}) {
  return (
    <div data-testid="single-platform-list">
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
        {sortUnmatchedPosts(posts, sortOption).map((post) => (
          <PostCard
            key={post.id}
            post={post}
            style={null}
            payoutArea={renderPayout(getPayout ? getPayout(post.id) : null, {
              offCampaign: post.onCampaign === false,
            })}
            irrelevantLens={irrelevantLens}
            viewFreezeDays={viewFreezeDays}
            healUrl={healUrlFor ? healUrlFor(post.id) : null}
            // Same dimming as the unmatched list for a flagged or
            // off-campaign video. NOT for readOnly: the unmatched list dims
            // under View-as because its cards stop being selectable, and
            // nothing here is selectable in any mode.
            disabled={post.markedIrrelevant === true || post.onCampaign === false}
            onToggleIrrelevant={
              onToggleIrrelevant && post.onCampaign !== false
                ? () => onToggleIrrelevant(post.id, !post.markedIrrelevant)
                : undefined
            }
          />
        ))}
      </div>
    </div>
  );
}

// ─── Shared Components ──────────────────────────────────────────────────────

function Thumbnail({
  url,
  healUrl,
  size = 48,
}: {
  url: string | null;
  /** Self-heal endpoint for this post (endpoints.thumbnailUrl) — the <img>
   *  swaps here ONCE when the stored CDN URL errors (expired signature),
   *  then falls to the placeholder. Optional: omit to skip healing. */
  healUrl?: string | null;
  size?: number;
}) {
  return (
    <div
      className="rounded-md overflow-hidden bg-[var(--surface-hover)] shrink-0"
      style={{ width: size, height: size }}
    >
      <PostThumbnail
        src={url}
        healUrl={healUrl}
        imgClassName="w-full h-full object-cover"
        fallback={
          <div className="w-full h-full flex items-center justify-center text-themed/20">
            <Eye className="w-5 h-5" />
          </div>
        }
      />
    </div>
  );
}

/** Human label for any platform string (MatchedPairPost.platform is loose). */
function platformDisplayName(platform: string): string {
  return PLATFORM_LABEL[platform.toUpperCase() as MatchPlatform] ?? platform;
}

/**
 * The live-post URL for one panel card: stored permalink first, else the
 * per-platform construction from the EXTERNAL post id — and null whenever no
 * WORKING video URL resolves (numeric IG id without a permalink, missing
 * handle/external id…). Never a profile-page substitute, never a dead link.
 */
function cardVideoUrl(post: {
  platform: string;
  username: string;
  permalinkUrl?: string | null;
  externalPostId?: string;
}): string | null {
  return getPlatformVideoUrl(
    post.platform,
    post.externalPostId ?? "",
    post.username ?? "",
    post.permalinkUrl,
  );
}

/**
 * Wraps a card thumbnail in a new-tab link to the live post when a working
 * URL resolves ({@link cardVideoUrl}); otherwise renders the bare thumbnail
 * (a non-link — never a dead one). An ExternalLink affordance fades in on
 * hover/focus so the click-through is discoverable. stopPropagation pins the
 * selection-safety contract: opening the video must never toggle a
 * selectable host card.
 */
function ThumbnailVideoLink({
  videoUrl,
  platform,
  children,
}: {
  videoUrl: string | null;
  platform: string;
  children: ReactNode;
}) {
  if (!videoUrl) return <>{children}</>;
  return (
    <a
      href={videoUrl}
      target="_blank"
      rel="noopener noreferrer"
      title={`Open this post on ${platformDisplayName(platform)}`}
      aria-label={`Open this post on ${platformDisplayName(platform)}`}
      onClick={(e) => e.stopPropagation()}
      className="group/thumb relative block shrink-0 rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-primary)]"
    >
      {children}
      <span className="pointer-events-none absolute inset-0 flex items-center justify-center rounded-md bg-black/45 opacity-0 transition-opacity group-hover/thumb:opacity-100 group-focus-visible/thumb:opacity-100">
        <ExternalLink className="w-3.5 h-3.5 text-white" />
      </span>
    </a>
  );
}

// ─── Payout chip (canonical per-video money) ────────────────────────────────

/**
 * The canonical payout for ONE video group / standalone post: its own pay
 * plus its proportional share of the one aggregate view bonus (the numbers
 * come straight from lib/video-earnings — never computed client-side). A
 * disowned video (excluded or marked irrelevant) shows a dimmed $0.00.
 *
 * With `onEdit` the chip is a click-to-edit BUTTON (the pay-pill override
 * affordance) — without it, the read-only span it always was.
 */
function PayoutChip({
  payout,
  onEdit,
  busy = false,
}: {
  payout: PanelPayoutVideo;
  /** Opens the inline custom-amount editor; absent = read-only chip. */
  onEdit?: () => void;
  /** True while this row's override request is in flight. */
  busy?: boolean;
}) {
  const zeroed = payout.excluded || payout.markedIrrelevant;
  const className = `inline-flex items-center rounded-full px-2 py-0.5 text-[10px] font-semibold tabular-nums ${
    zeroed
      ? "bg-[var(--surface-secondary)] text-themed-dim"
      : "bg-[color-mix(in_srgb,var(--color-success)_14%,transparent)] text-[var(--color-success)]"
  }`;
  const label = fmtMoney(zeroed ? 0 : payout.attributedTotal);
  if (onEdit) {
    return (
      <button
        type="button"
        disabled={busy}
        title="Click to set a custom amount for this video"
        onClick={(e) => {
          e.stopPropagation();
          onEdit();
        }}
        className={`${className} underline decoration-dotted decoration-[color-mix(in_srgb,var(--color-success)_50%,transparent)] underline-offset-2 hover:ring-1 hover:ring-[color-mix(in_srgb,var(--color-success)_35%,transparent)] disabled:opacity-50 transition-shadow`}
      >
        {busy ? <RippleLoader variant="inline" hideLabel color="current" label="Loading" size={10} className="mr-1" /> : null}
        {label}
      </button>
    );
  }
  return (
    <span
      title={
        zeroed
          ? "Pays $0 while excluded from payouts"
          : payout.attributedBonus > 0
            ? `Payout including its ${fmtMoney(payout.attributedBonus)} view bonus share`
            : "This video's payout"
      }
      className={className}
    >
      {label}
    </span>
  );
}

// ─── "Mark Irrelevant" badge + toggle ───────────────────────────────────────

/**
 * Red "Irrelevant" pill — a flagged card stays visible but clearly disowned.
 * On the creator lens, `by` attributes the mark ("by you" vs "by your
 * brand") so the creator knows whose call it was; the brand lens passes null
 * and gets the plain pill it always had.
 */
function IrrelevantBadge({ by = null }: { by?: "BRAND" | "CREATOR" | null }) {
  const suffix =
    by === "CREATOR" ? " · by you" : by === "BRAND" ? " · by your brand" : "";
  return (
    <span
      title={
        by === "CREATOR"
          ? "Marked irrelevant by you"
          : by === "BRAND"
            ? "Marked irrelevant by your brand"
            : undefined
      }
      className="inline-flex items-center gap-1 rounded-full bg-[color-mix(in_srgb,var(--color-danger)_14%,transparent)] px-1.5 py-0.5 text-[9px] font-medium text-[var(--color-danger)] shrink-0"
    >
      <Ban className="w-2.5 h-2.5" /> Irrelevant{suffix}
    </span>
  );
}

/**
 * Neutral "Not on your campaign" pill (brand member-visibility lens): the
 * post lives on the member's personal account — visible, but display-only.
 */
function OffCampaignBadge() {
  // Personal / no-campaign posts are shown on the brand's creator profile for
  // context but are DISPLAY-ONLY ($0). The CEO saw these videos on a creator's
  // profile and expected them in the payout — so the badge names the reason
  // explicitly: not attached to the brand's campaign, so not counted for pay.
  return (
    <span
      className="inline-flex items-center rounded-full bg-[var(--surface-secondary)] px-1.5 py-0.5 text-[9px] font-medium text-themed-dim shrink-0"
      title="This video is on the creator's personal / unattached account, not one of your UGC deal's accounts, so it isn't counted toward their pay."
    >
      Not on your UGC deal, not counted for pay
    </span>
  );
}

/**
 * Quiet end-state pill: this video has left its UGC Deal's view-counting
 * window, so the number beside it stopped moving and is now final. It is a
 * NORMAL end state, not a warning, so it wears the neutral surface tokens
 * (same weight as OffCampaignBadge), never a danger or warning tone.
 *
 * The same predicate and the same resolved window drive the page-level
 * DealViewWindowBanner, so a row and the banner can never disagree.
 */
function ViewsFinalBadge() {
  return (
    <span
      data-testid="views-frozen-tag"
      title="The view counting window for this video has ended: this number is final and will not change."
      className="inline-flex items-center rounded-full border border-themed bg-[var(--surface-hover)] px-1.5 text-[9px] font-medium leading-[13px] text-themed-muted shrink-0"
    >
      Views final
    </span>
  );
}

/**
 * Red 🚫 "Mark Irrelevant" / "Undo" text control. Rendered OUTSIDE any
 * selectable button so the action never collides with card selection (nested
 * buttons are invalid HTML). `disabled` keeps the undo visible but inert on
 * the creator lens when the mark is the BRAND's — only the brand can undo
 * those (the server 403s it too).
 */
function IrrelevantToggle({
  irrelevant,
  disabled = false,
  onToggle,
}: {
  irrelevant: boolean;
  disabled?: boolean;
  onToggle: () => void;
}) {
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={(e) => {
        e.stopPropagation();
        onToggle();
      }}
      title={
        disabled
          ? "Your brand marked this video; ask them to undo it."
          : irrelevant
            ? "Undo: count this post in payouts and stats again"
            : "Mark irrelevant: exclude this post from payouts and every brand statistic"
      }
      className="inline-flex items-center gap-1 text-[10px] font-medium text-[var(--color-danger)] hover:text-[var(--color-danger)] disabled:opacity-50 disabled:cursor-not-allowed disabled:hover:text-[var(--color-danger)] transition-colors"
    >
      <Ban className="w-2.5 h-2.5" />
      {irrelevant ? "Undo irrelevant" : "Mark Irrelevant"}
    </button>
  );
}

interface PostCardProps {
  post: UnmatchedPost;
  style: PostStyle | null;
  /**
   * The payout area for this standalone post (chip / inline editor / Custom
   * badge) — pre-rendered by the panel so it lives OUTSIDE the select button
   * (the click-to-edit pill is itself a button; nesting would be invalid
   * HTML and fire selection). Null hides all money UI.
   */
  payoutArea: ReactNode;
  /** Which irrelevant family drives the toggle (creator: brand-mark lock). */
  irrelevantLens: "brand" | "creator" | null;
  /** Resolved freeze window; undefined/null = no "Views final" tag. */
  viewFreezeDays?: number | null;
  /** Self-heal thumbnail endpoint for this post (endpoints.thumbnailUrl). */
  healUrl?: string | null;
  disabled: boolean;
  /** Absent = a plain row (the single-platform list has nothing to select). */
  onSelect?: () => void;
  /** Mark Irrelevant / Undo for this post; absent when neither family set. */
  onToggleIrrelevant?: () => void;
}

function PostCard({
  post,
  style,
  payoutArea,
  irrelevantLens,
  viewFreezeDays,
  healUrl,
  disabled,
  onSelect,
  onToggleIrrelevant,
}: PostCardProps) {
  const irrelevant = post.markedIrrelevant === true;
  const offCampaign = post.onCampaign === false;
  // Creator lens: undo only the creator's OWN marks (see MatchedPostCard).
  const undoLocked =
    irrelevantLens === "creator" &&
    irrelevant &&
    post.markedIrrelevantBy !== "CREATOR";
  // Click-through to the live post. The thumbnail anchor renders OUTSIDE the
  // selection button (nested interactive elements are invalid HTML), so
  // opening the video never toggles selection — the REST of the card stays
  // the selection target. null → the thumbnail is a plain non-link.
  const videoUrl = cardVideoUrl(post);
  return (
    // A wrapper div (not the select button itself) hosts the thumbnail link,
    // the Mark Irrelevant control, and the payout area — nested buttons are
    // invalid HTML and would fire selection.
    <div className="relative">
      <div
        className={`w-full rounded-lg border transition-all duration-150 ${
          style
            ? `${style.border} ${style.bg} ring-1 ${style.ring}`
            : `border-themed bg-[var(--surface-secondary)] ${
                // Only a selectable card answers the pointer.
                onSelect ? "hover:border-[color-mix(in_srgb,var(--color-primary)_52%,transparent)]" : ""
              }`
        } ${disabled && !style ? "opacity-40" : ""} ${
          irrelevant ? "opacity-50" : ""
        }`}
      >
        <div className="flex gap-2.5 p-2.5">
          <div className="relative shrink-0">
            <ThumbnailVideoLink videoUrl={videoUrl} platform={post.platform}>
              <Thumbnail url={post.mediaUrl} healUrl={healUrl} size={56} />
            </ThumbnailVideoLink>
            {style && (
              <div className={`pointer-events-none absolute top-1 right-1 w-3 h-3 rounded-full ${style.dotColor} border border-white/50`} />
            )}
          </div>
          <PostCardBody
            onSelect={onSelect}
            disabled={disabled}
            className={`flex-1 min-w-0 text-left ${
              disabled && !style && onSelect ? "cursor-not-allowed" : ""
            }`}
          >
            <div className="flex items-center gap-1.5 mb-0.5">
              <PlatformIcon platform={post.platform} />
              <span className="text-xs font-medium text-themed truncate">{formatHandle(post.username)}</span>
              {irrelevant && (
                <IrrelevantBadge
                  by={
                    irrelevantLens === "creator"
                      ? (post.markedIrrelevantBy ?? "BRAND")
                      : null
                  }
                />
              )}
              {offCampaign && <OffCampaignBadge />}
              {style && <span className="text-[9px] font-semibold text-themed-dim ml-auto">{style.label}</span>}
            </div>
            {post.caption && (
              <p className="text-[11px] text-themed/60 line-clamp-2 leading-snug mb-1">{truncate(post.caption, 80)}</p>
            )}
            <div className="flex items-center gap-2 text-[10px] text-themed/40">
              {/* NOT formatViewCount (used at the two larger view readouts in
                  this file): the `> 0` guard already hides a never-measured
                  count in this compact chip, so no misleading "0" can render.
                  See lib/format-views.ts. */}
              {post.viewCount > 0 && (
                <span className="flex items-center gap-0.5">
                  <Eye className="w-2.5 h-2.5" /> {formatCompactCount(post.viewCount)}
                </span>
              )}
              {isRowViewsFrozen(post.postedAt, viewFreezeDays) && (
                <ViewsFinalBadge />
              )}
            </div>
          </PostCardBody>
        </div>
      </div>
      {(onToggleIrrelevant || payoutArea) && (
        <div className="flex items-center gap-2 px-2.5 pb-1.5 -mt-1">
          {onToggleIrrelevant && (
            <IrrelevantToggle
              irrelevant={irrelevant}
              disabled={undoLocked}
              onToggle={onToggleIrrelevant}
            />
          )}
          {payoutArea && <span className="ml-auto">{payoutArea}</span>}
        </div>
      )}
    </div>
  );
}

/** The card's text area: the selection button, or a plain block when the
 *  card has nothing to select. */
function PostCardBody({
  onSelect,
  disabled,
  className,
  children,
}: {
  onSelect?: () => void;
  disabled: boolean;
  className: string;
  children: ReactNode;
}) {
  if (!onSelect) return <div className={className}>{children}</div>;
  return (
    <button type="button" onClick={onSelect} disabled={disabled} className={className}>
      {children}
    </button>
  );
}
