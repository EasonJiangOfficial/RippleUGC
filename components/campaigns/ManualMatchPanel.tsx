"use client";

import { useState, useEffect, useCallback } from "react";
import {
  Ban,
  DollarSign,
  Instagram,
  Eye,
  Loader2,
  Link2,
  Link2Off,
  X,
  Plus,
} from "lucide-react";
import {
  FacebookIcon,
  TikTokIcon,
  YouTubeIcon,
} from "@/components/ui/PlatformIcon";
import { GlassCard } from "@/components/ui/GlassCard";
import { SlideoutPanel } from "@/components/ui/SlideoutPanel";
import { Spinner } from "@/components/ui/Spinner";
import { PostThumbnail } from "@/components/posts/PostThumbnail";
import { useToast } from "@/lib/toast-context";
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
  };
}

// ─── Types ──────────────────────────────────────────────────────────────────

interface UnmatchedPost {
  id: string;
  platform: MatchPlatform;
  username: string;
  caption: string | null;
  mediaUrl: string | null;
  viewCount: number;
  likeCount: number;
  commentCount: number;
  postedAt: string;
  hashStatus: "pending" | "hashed" | "failed";
  /**
   * "Mark Irrelevant" (BRAND family only — absent on the creator-side
   * /api/unified-videos responses, treated as false). A flagged post renders
   * muted with a red Irrelevant badge and can't join a NEW manual match, but
   * it stays listed so the brand can undo the flag right on the card.
   */
  markedIrrelevant?: boolean;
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
  platformPostId: string;
  platform: string;
  username: string;
  caption: string | null;
  mediaUrl: string | null;
  viewCount: number;
  postedAt: string;
  /** See {@link UnmatchedPost.markedIrrelevant} — brand family only. */
  markedIrrelevant?: boolean;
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
   * BRAND-side "Mark Irrelevant" support: URL of the irrelevant toggle for a
   * post (POST marks, DELETE undoes — /api/brand/posts/[id]/irrelevant).
   * When provided, every panel card gets a red 🚫 Mark Irrelevant / Undo
   * control and flagged cards render muted with an "Irrelevant" badge.
   * Omit on the creator side — the flag is the brand's lens, not the
   * creator's.
   */
  irrelevantUrl?: (postId: string) => string;
  onClose: () => void;
  /** Fired after a batch match — closes the panel and refreshes the campaign. */
  onMatched: () => void;
  /**
   * Fired after a unmatch — refreshes the campaign's data WITHOUT closing the
   * panel, so the user can unmatch several groups in one sitting. Optional:
   * falls back to onMatched when not provided.
   */
  onChanged?: () => void;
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
    return <Instagram className={`${className} text-pink-500 shrink-0`} />;
  if (p === "YOUTUBE")
    return <YouTubeIcon className={`${className} text-red-500 shrink-0`} />;
  if (p === "FACEBOOK")
    // Facebook brand blue — matches the accounts page tint.
    return <FacebookIcon className={`${className} text-[#1877F2] shrink-0`} />;
  return <TikTokIcon className={`${className} shrink-0`} />;
}

// ─── Colors ─────────────────────────────────────────────────────────────────

const MATCH_COLORS = [
  { border: "border-blue-500", bg: "bg-blue-500/15", ring: "ring-blue-500/30", dot: "bg-blue-500" },
  { border: "border-emerald-500", bg: "bg-emerald-500/15", ring: "ring-emerald-500/30", dot: "bg-emerald-500" },
  { border: "border-amber-500", bg: "bg-amber-500/15", ring: "ring-amber-500/30", dot: "bg-amber-500" },
  { border: "border-purple-500", bg: "bg-purple-500/15", ring: "ring-purple-500/30", dot: "bg-purple-500" },
  { border: "border-rose-500", bg: "bg-rose-500/15", ring: "ring-rose-500/30", dot: "bg-rose-500" },
  { border: "border-cyan-500", bg: "bg-cyan-500/15", ring: "ring-cyan-500/30", dot: "bg-cyan-500" },
  { border: "border-orange-500", bg: "bg-orange-500/15", ring: "ring-orange-500/30", dot: "bg-orange-500" },
  { border: "border-indigo-500", bg: "bg-indigo-500/15", ring: "ring-indigo-500/30", dot: "bg-indigo-500" },
] as const;

// ─── Helpers ────────────────────────────────────────────────────────────────

function fmtCount(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
  return String(n);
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

// ─── Sort option ────────────────────────────────────────────────────────────

type MatchedSortOption = "most-recent" | "oldest" | "most-views" | "least-views";

const MATCHED_SORT_OPTIONS: { value: MatchedSortOption; label: string }[] = [
  { value: "most-recent", label: "Most recent" },
  { value: "oldest", label: "Oldest" },
  { value: "most-views", label: "Most views" },
  { value: "least-views", label: "Least views" },
];

// ─── Main Component ─────────────────────────────────────────────────────────

type Tab = "matched" | "unmatched";

export function ManualMatchPanel({
  open,
  endpoints,
  variant = "slideout",
  readOnly = false,
  irrelevantUrl,
  onClose,
  onMatched,
  onChanged,
}: ManualMatchPanelProps) {
  const toast = useToast();
  const [tab, setTab] = useState<Tab>("matched");
  const [loading, setLoading] = useState(false);

  // ── Matched tab state ──
  const [matchedGroups, setMatchedGroups] = useState<MatchedGroup[]>([]);
  const [matchedSort, setMatchedSort] = useState<MatchedSortOption>("most-recent");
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

  // ── Fetch data ──
  // Returns the freshly-fetched unmatched posts (or null on failure) so a
  // caller can reconcile selection state against server truth without
  // racing the async `setUnmatchedPosts`.
  //
  // Depend on the URL STRINGS, not the `endpoints` object — call sites build
  // the endpoints object inline, so its identity changes every render; the
  // strings stay stable and keep the open-effect from refetch-looping.
  const matchedUrl = endpoints.matchedUrl;
  const unmatchedAllUrl = endpoints.unmatchedUrl();
  const earningsUrl = endpoints.earningsUrl;
  const fetchAll = useCallback(async (): Promise<UnmatchedPost[] | null> => {
    setLoading(true);
    try {
      const [matchedRes, unmatchedRes, earningsRes] = await Promise.all([
        fetch(matchedUrl),
        fetch(unmatchedAllUrl),
        // Money is an enhancement: a failed earnings fetch must never break
        // matching, so its rejection is swallowed to null right here.
        earningsUrl ? fetch(earningsUrl).catch(() => null) : null,
      ]);
      if (matchedRes.ok) {
        const data = await matchedRes.json();
        setMatchedGroups(data.items ?? []);
      }
      let freshUnmatched: UnmatchedPost[] | null = null;
      if (unmatchedRes.ok) {
        const data = await unmatchedRes.json();
        freshUnmatched = (data.items ?? []) as UnmatchedPost[];
        setUnmatchedPosts(freshUnmatched);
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
      setEarnings(freshEarnings);
      return freshUnmatched;
    } catch {
      toast.error("Failed to load videos");
      return null;
    } finally {
      setLoading(false);
    }
  }, [toast, matchedUrl, unmatchedAllUrl, earningsUrl]);

  useEffect(() => {
    if (open) {
      setSelection(emptySelection());
      setTab("matched");
      fetchAll();
    }
  }, [open, fetchAll]);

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

  // ── Mark / un-mark a post IRRELEVANT (brand-side only) ──
  // POST flags the post's whole cross-platform group (the brand disowns the
  // video: $0 pay + dropped from every brand statistic); DELETE undoes it.
  // The card stays visible either way — flagged cards just render muted with
  // an Irrelevant badge so the brand can always see and reverse the call.
  async function handleToggleIrrelevant(postId: string, next: boolean) {
    if (!irrelevantUrl) return;
    try {
      const res = await fetch(irrelevantUrl(postId), {
        method: next ? "POST" : "DELETE",
      });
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

  // The panel body is identical for both variants — only the wrapper differs.
  const panelBody = (
    <>
      {/* Payout summary — the creator's canonical total for this scope, the
          same number on the brand and creator lenses (and the same number the
          pay cycle pays). Rendered only when the earnings endpoint loaded. */}
      {earnings && (
        <div className="mb-4 flex items-center justify-between gap-3 rounded-xl border border-emerald-500/20 bg-emerald-500/5 px-4 py-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <DollarSign className="w-4 h-4 text-emerald-500 shrink-0" />
            <div className="min-w-0">
              <p className="text-xs font-semibold text-themed">Total payout</p>
              <p className="text-[11px] text-themed-dim truncate">
                Each video pays once on its best platform, including its share
                of any view bonus
              </p>
            </div>
          </div>
          <span className="text-base font-bold text-emerald-500 tabular-nums shrink-0">
            {fmtMoney(earnings.totalEarnings)}
          </span>
        </div>
      )}

      {/* Tabs */}
      <div className="flex border-b border-themed mb-4">
        <button
          type="button"
          onClick={() => setTab("matched")}
          className={`flex-1 pb-2.5 text-xs font-medium transition-colors border-b-2 ${
            tab === "matched"
              ? "border-blue-500 text-blue-500"
              : "border-transparent text-themed-dim hover:text-themed"
          }`}
        >
          <Link2 className="w-3.5 h-3.5 inline mr-1.5" />
          Matched ({matchedGroups.length})
        </button>
        <button
          type="button"
          onClick={() => setTab("unmatched")}
          className={`flex-1 pb-2.5 text-xs font-medium transition-colors border-b-2 ${
            tab === "unmatched"
              ? "border-blue-500 text-blue-500"
              : "border-transparent text-themed-dim hover:text-themed"
          }`}
        >
          <Link2Off className="w-3.5 h-3.5 inline mr-1.5" />
          Unmatched ({unmatchedPosts.length})
        </button>
      </div>

      {loading ? (
        <div className="flex items-center justify-center py-20">
          <Spinner size="md" />
        </div>
      ) : tab === "matched" ? (
        <MatchedTab
          groups={matchedGroups}
          endpoints={endpoints}
          readOnly={readOnly}
          unlinkingLinkId={unlinkingLinkId}
          pickerSlot={pickerSlot}
          sortOption={matchedSort}
          onSortChange={setMatchedSort}
          getPayout={getPayout}
          onRemovePost={handleRemovePost}
          onOpenPicker={setPickerSlot}
          onAddToGroup={handleAddToGroup}
          onToggleIrrelevant={
            irrelevantUrl && !readOnly ? handleToggleIrrelevant : undefined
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
          getPostStyle={getPostStyle}
          getPayout={getPayout}
          healUrlFor={endpoints.thumbnailUrl}
          onSelect={handleSelect}
          onRemoveCommitted={(i) => setSelection((p) => removeCommitted(p, i))}
          onRemoveDraftSlot={(pl) => setSelection((p) => removeFromDraft(p, pl))}
          onMatchAll={handleMatchAll}
          onToggleIrrelevant={
            irrelevantUrl && !readOnly ? handleToggleIrrelevant : undefined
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
  getPayout,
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
  sortOption: MatchedSortOption;
  onSortChange: (opt: MatchedSortOption) => void;
  /** Canonical payout lookup (group id → money); null hides all money UI. */
  getPayout: PayoutLookup | null;
  onRemovePost: (group: MatchedGroup, post: MatchedPairPost) => void;
  onOpenPicker: (slot: string | null) => void;
  onAddToGroup: (groupId: string, platformPostId: string) => Promise<void>;
  /** Brand-side Mark Irrelevant / Undo; absent on the creator side. */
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
        <p className="text-xs mt-1">Switch to the Unmatched tab to create matches</p>
      </div>
    );
  }

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between gap-2 mb-2">
        <p className="text-xs text-themed-dim">
          {readOnly
            ? "Read-only: exit the View-as session to manage matches."
            : "Remove a post to unmatch just that platform. The rest stay matched. Click an empty slot to add a missing platform."}
        </p>
        <select
          value={sortOption}
          onChange={(e) => onSortChange(e.target.value as MatchedSortOption)}
          className="shrink-0 text-xs bg-white dark:bg-white/10 border border-themed rounded-lg px-3 py-1.5 text-themed font-medium focus:outline-none focus:border-blue-500/50 cursor-pointer"
          aria-label="Sort matched videos"
        >
          {MATCHED_SORT_OPTIONS.map((opt) => (
            <option key={opt.value} value={opt.value}>
              {opt.label}
            </option>
          ))}
        </select>
      </div>
      {sortedGroups.map((group, i) => {
        const c = MATCH_COLORS[i % MATCH_COLORS.length];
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
        // The whole group is flagged when any member carries the brand's
        // irrelevant mark (the endpoint propagates the flag group-wide).
        const groupIrrelevant = posts.some((p) => p.markedIrrelevant);
        // A group touching the member's personal accounts is DISPLAY-ONLY
        // on the brand side: the brand link/unlink routes fail closed on it,
        // so no mutation controls (remove / placeholders) are offered.
        const groupOffCampaign = posts.some((p) => p.onCampaign === false);
        const payout = getPayout ? getPayout(group.id) : null;

        return (
          <GlassCard key={group.id} className="p-3 sm:p-4">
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
                  title={`${post.viewCount.toLocaleString("en-US")} views on ${post.platform}`}
                  className="inline-flex items-center gap-1 rounded-full bg-[var(--surface-secondary)] px-2 py-0.5 text-[10px] font-medium text-themed-muted tabular-nums"
                >
                  <PlatformIcon platform={post.platform} className="w-2.5 h-2.5" />
                  {fmtCount(post.viewCount)}
                </span>
              ))}
              {groupIrrelevant && <IrrelevantBadge />}
              {groupOffCampaign && <OffCampaignBadge />}
              {payout && (
                <span className="ml-auto shrink-0">
                  <PayoutChip payout={payout} />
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
          </GlassCard>
        );
      })}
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
  onRemove: () => void;
  /** Brand-side Mark Irrelevant / Undo for this post; absent on creator side. */
  onToggleIrrelevant?: () => void;
}) {
  const irrelevant = post.markedIrrelevant === true;
  const offCampaign = post.onCampaign === false;
  return (
    <div
      className={`flex items-start gap-2.5 min-w-[170px] flex-1 rounded-lg border border-themed bg-white/60 dark:bg-white/5 p-2.5 ${
        irrelevant ? "opacity-50" : ""
      }`}
    >
      <Thumbnail url={post.mediaUrl} healUrl={healUrl} size={44} />
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-1">
          <PlatformIcon platform={post.platform} />
          <span className="text-xs font-medium text-themed truncate">
            @{post.username}
          </span>
          {irrelevant && <IrrelevantBadge />}
          {offCampaign && <OffCampaignBadge />}
        </div>
        {post.caption && (
          <p className="text-[10px] text-themed/50 truncate">
            {truncate(post.caption, 32)}
          </p>
        )}
        <span className="flex items-center gap-0.5 text-[10px] text-themed/40 tabular-nums">
          <Eye className="w-2.5 h-2.5" /> {fmtCount(post.viewCount)} views
        </span>
        {/* Per-version actions: a clearly-labeled Unmatch (replaces the old
            corner X) and the brand-only irrelevant toggle. */}
        {(!hideRemove || onToggleIrrelevant) && (
          <div className="flex items-center gap-3 mt-1.5">
            {!hideRemove && (
              <button
                type="button"
                disabled={removing || disabled}
                onClick={onRemove}
                title="Remove this post from the match"
                aria-label={`Remove ${post.platform} post from match`}
                className="inline-flex items-center gap-1 text-[10px] font-medium text-themed-dim hover:text-red-500 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
              >
                {removing ? (
                  <Loader2 className="w-2.5 h-2.5 animate-spin" />
                ) : (
                  <Link2Off className="w-2.5 h-2.5" />
                )}
                Unmatch
              </button>
            )}
            {onToggleIrrelevant && (
              <IrrelevantToggle
                irrelevant={irrelevant}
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
        className="w-full flex items-center gap-2 rounded-lg border border-dashed border-themed/60 bg-white/30 dark:bg-white/[0.03] p-2 hover:border-blue-500/50 hover:bg-blue-500/5 transition-colors"
      >
        <div className="w-10 h-10 rounded-md flex items-center justify-center bg-black/5 dark:bg-white/5 shrink-0">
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
        <div className="absolute z-20 mt-1 left-0 right-0 max-h-72 overflow-y-auto rounded-lg border border-themed bg-white dark:bg-zinc-900 shadow-lg p-2 space-y-1.5">
          <div className="flex items-center justify-between px-1 pb-1">
            <span className="text-[11px] font-medium text-themed-dim">
              Pick a {PLATFORM_LABEL[platform]} video
            </span>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close picker"
              className="p-0.5 rounded text-themed-dim hover:text-red-500 transition-colors"
            >
              <X className="w-3 h-3" />
            </button>
          </div>
          {loading ? (
            <div className="flex justify-center py-6">
              <Loader2 className="w-4 h-4 animate-spin text-themed/40" />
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
                        ? "Not on your campaign, so it can't join your matches"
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
                  className={`w-full flex items-center gap-2 rounded-md border border-themed p-1.5 text-left hover:border-blue-500/40 hover:bg-blue-500/5 disabled:opacity-50 transition-colors ${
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
                        @{opt.username}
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
                    <Loader2 className="w-3.5 h-3.5 animate-spin text-blue-500 shrink-0" />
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
  getPostStyle,
  getPayout,
  healUrlFor,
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
  getPostStyle: (id: string) => PostStyle | null;
  /** Canonical payout lookup (post id → money); null hides all money UI. */
  getPayout: PayoutLookup | null;
  /** Self-heal thumbnail url builder (endpoints.thumbnailUrl). */
  healUrlFor?: (postId: string) => string;
  onSelect: (id: string) => void;
  onRemoveCommitted: (index: number) => void;
  onRemoveDraftSlot: (platform: MatchPlatform) => void;
  onMatchAll: () => void;
  /** Brand-side Mark Irrelevant / Undo; absent on the creator side. */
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
      <p className="text-xs text-themed-dim mb-4">
        {readOnly
          ? "Read-only: exit the View-as session to build matches."
          : "Click cards to build a match: one video per platform (2 to 4 platforms). Click another card on a platform you already picked to finish that match and start the next one."}
      </p>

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
                        @{post?.username ?? "?"}
                      </span>
                    </span>
                  );
                })}
                <button
                  type="button"
                  onClick={() => onRemoveCommitted(i)}
                  className="ml-auto p-0.5 rounded text-themed-dim hover:text-red-500 transition-colors shrink-0"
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
                : "border-themed bg-white/40 dark:bg-white/5"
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
                    @{post?.username ?? "?"}
                  </span>
                  <button
                    type="button"
                    onClick={() => onRemoveDraftSlot(pl)}
                    className="p-0.5 rounded text-themed-dim hover:text-red-500 transition-colors shrink-0"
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

      {/* One column per platform */}
      <div className="grid grid-cols-4 gap-3 flex-1 min-h-0">
        {PLATFORM_ORDER.map((platform) => {
          const posts = unmatchedByPlatform[platform];
          return (
            <div key={platform} className="flex flex-col min-h-0">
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
                <div className="space-y-2 overflow-y-auto flex-1 pr-1">
                  {posts.map((post) => (
                    <PostCard
                      key={post.id}
                      post={post}
                      style={getPostStyle(post.id)}
                      payout={getPayout ? getPayout(post.id) : null}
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
          className="w-full flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg bg-blue-600 text-white text-sm font-medium hover:bg-blue-700 disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
        >
          {matching ? (
            <>
              <Loader2 className="w-4 h-4 animate-spin" /> Matching{" "}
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
      className="rounded-md overflow-hidden bg-black/5 dark:bg-white/5 shrink-0"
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

// ─── Payout chip (canonical per-video money) ────────────────────────────────

/**
 * The canonical payout for ONE video group / standalone post: its own pay
 * plus its proportional share of the one aggregate view bonus (the numbers
 * come straight from lib/video-earnings — never computed client-side). A
 * disowned video (excluded or marked irrelevant) shows a dimmed $0.00.
 */
function PayoutChip({ payout }: { payout: PanelPayoutVideo }) {
  const zeroed = payout.excluded || payout.markedIrrelevant;
  return (
    <span
      title={
        zeroed
          ? "Pays $0 while excluded from payouts"
          : payout.attributedBonus > 0
            ? `Payout including its ${fmtMoney(payout.attributedBonus)} view bonus share`
            : "This video's payout"
      }
      className={`inline-flex items-center rounded-full px-2 py-0.5 text-[10px] font-semibold tabular-nums ${
        zeroed
          ? "bg-[var(--surface-secondary)] text-themed-dim"
          : "bg-emerald-500/15 text-emerald-500"
      }`}
    >
      {fmtMoney(zeroed ? 0 : payout.attributedTotal)}
    </span>
  );
}

// ─── "Mark Irrelevant" (brand-side) badge + toggle ──────────────────────────

/** Red "Irrelevant" pill — a flagged card stays visible but clearly disowned. */
function IrrelevantBadge() {
  return (
    <span className="inline-flex items-center gap-1 rounded-full bg-red-500/15 px-1.5 py-0.5 text-[9px] font-medium text-red-500 shrink-0">
      <Ban className="w-2.5 h-2.5" /> Irrelevant
    </span>
  );
}

/**
 * Neutral "Not on your campaign" pill (brand member-visibility lens): the
 * post lives on the member's personal account — visible, but display-only.
 */
function OffCampaignBadge() {
  return (
    <span className="inline-flex items-center rounded-full bg-[var(--surface-secondary)] px-1.5 py-0.5 text-[9px] font-medium text-themed-dim shrink-0">
      Not on your campaign
    </span>
  );
}

/**
 * Red 🚫 "Mark Irrelevant" / "Undo" text control (brand panels only). Rendered
 * OUTSIDE any selectable button so the action never collides with card
 * selection (nested buttons are invalid HTML).
 */
function IrrelevantToggle({
  irrelevant,
  onToggle,
}: {
  irrelevant: boolean;
  onToggle: () => void;
}) {
  return (
    <button
      type="button"
      onClick={(e) => {
        e.stopPropagation();
        onToggle();
      }}
      title={
        irrelevant
          ? "Undo: count this post in payouts and stats again"
          : "Mark irrelevant: exclude this post from payouts and every brand statistic"
      }
      className="inline-flex items-center gap-1 text-[10px] font-medium text-red-500 hover:text-red-600 transition-colors"
    >
      <Ban className="w-2.5 h-2.5" />
      {irrelevant ? "Undo irrelevant" : "Mark Irrelevant"}
    </button>
  );
}

interface PostCardProps {
  post: UnmatchedPost;
  style: PostStyle | null;
  /** Canonical payout for this standalone post; null hides the chip. */
  payout: PanelPayoutVideo | null;
  /** Self-heal thumbnail endpoint for this post (endpoints.thumbnailUrl). */
  healUrl?: string | null;
  disabled: boolean;
  onSelect: () => void;
  /** Brand-side Mark Irrelevant / Undo for this post; absent on creator side. */
  onToggleIrrelevant?: () => void;
}

function PostCard({
  post,
  style,
  payout,
  healUrl,
  disabled,
  onSelect,
  onToggleIrrelevant,
}: PostCardProps) {
  const irrelevant = post.markedIrrelevant === true;
  const offCampaign = post.onCampaign === false;
  return (
    // A wrapper div (not the select button itself) hosts the Mark Irrelevant
    // control — nested buttons are invalid HTML and would fire selection.
    <div className="relative">
      <button
        type="button"
        onClick={onSelect}
        disabled={disabled}
        className={`w-full text-left rounded-lg border p-2.5 transition-all duration-150 ${
          style
            ? `${style.border} ${style.bg} ring-1 ${style.ring}`
            : "border-themed hover:border-blue-500/30 bg-white/50 dark:bg-white/5"
        } ${disabled && !style ? "opacity-40 cursor-not-allowed" : ""} ${
          irrelevant ? "opacity-50" : ""
        }`}
      >
        <div className="flex gap-2.5">
          <div className="relative">
            <Thumbnail url={post.mediaUrl} healUrl={healUrl} size={56} />
            {style && (
              <div className={`absolute top-1 right-1 w-3 h-3 rounded-full ${style.dotColor} border border-white/50`} />
            )}
          </div>
          <div className="flex-1 min-w-0">
            <div className="flex items-center gap-1.5 mb-0.5">
              <PlatformIcon platform={post.platform} />
              <span className="text-xs font-medium text-themed truncate">@{post.username}</span>
              {irrelevant && <IrrelevantBadge />}
              {offCampaign && <OffCampaignBadge />}
              {style && <span className="text-[9px] font-semibold text-themed-dim ml-auto">{style.label}</span>}
            </div>
            {post.caption && (
              <p className="text-[11px] text-themed/60 line-clamp-2 leading-snug mb-1">{truncate(post.caption, 80)}</p>
            )}
            <div className="flex items-center gap-2 text-[10px] text-themed/40">
              {post.viewCount > 0 && (
                <span className="flex items-center gap-0.5">
                  <Eye className="w-2.5 h-2.5" /> {fmtCount(post.viewCount)}
                </span>
              )}
              {payout && <PayoutChip payout={payout} />}
            </div>
          </div>
        </div>
      </button>
      {onToggleIrrelevant && (
        <div className="px-2.5 pb-1 -mt-1">
          <IrrelevantToggle
            irrelevant={irrelevant}
            onToggle={onToggleIrrelevant}
          />
        </div>
      )}
    </div>
  );
}
