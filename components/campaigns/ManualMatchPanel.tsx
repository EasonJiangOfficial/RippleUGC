"use client";

import { useState, useEffect, useCallback } from "react";
import { Instagram, Eye, Loader2, Link2, Link2Off, X } from "lucide-react";
import { TikTokIcon, YouTubeIcon } from "@/components/ui/PlatformIcon";
import { SlideoutPanel } from "@/components/ui/SlideoutPanel";
import { Spinner } from "@/components/ui/Spinner";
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
}

interface MatchedPairPost {
  linkId: string;
  platformPostId: string;
  platform: string;
  username: string;
  caption: string | null;
  mediaUrl: string | null;
  viewCount: number;
}

interface MatchedGroup {
  id: string;
  platformPosts: MatchedPairPost[];
}

interface ManualMatchPanelProps {
  open: boolean;
  /** Scopes the matched / unmatched lists to this campaign's accounts. */
  campaignId: string;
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

const PLATFORM_ORDER: MatchPlatform[] = ["INSTAGRAM", "TIKTOK", "YOUTUBE"];
const PLATFORM_LABEL: Record<MatchPlatform, string> = {
  INSTAGRAM: "Instagram",
  TIKTOK: "TikTok",
  YOUTUBE: "YouTube",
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

// ─── Main Component ─────────────────────────────────────────────────────────

type Tab = "matched" | "unmatched";

export function ManualMatchPanel({
  open,
  campaignId,
  onClose,
  onMatched,
  onChanged,
}: ManualMatchPanelProps) {
  const toast = useToast();
  const [tab, setTab] = useState<Tab>("matched");
  const [loading, setLoading] = useState(false);

  // ── Matched tab state ──
  const [matchedGroups, setMatchedGroups] = useState<MatchedGroup[]>([]);
  const [unlinkingGroupId, setUnlinkingGroupId] = useState<string | null>(null);

  // ── Unmatched tab state ──
  const [unmatchedPosts, setUnmatchedPosts] = useState<UnmatchedPost[]>([]);
  // The whole manual-selection state machine lives in `selection` — a draft
  // (one post per platform) plus the matches committed so far. Each match
  // becomes ONE UnifiedVideo group of 2 OR 3 posts (never pairwise links).
  const [selection, setSelection] = useState<MatchSelection>(emptySelection);
  const [matching, setMatching] = useState(false);

  // ── Fetch data ──
  const fetchAll = useCallback(async () => {
    setLoading(true);
    try {
      // Scope both lists to this campaign so an unattached account's
      // posts (campaignId=null) never leak into a campaign's panel.
      const cq = `campaignId=${encodeURIComponent(campaignId)}`;
      const [matchedRes, unmatchedRes] = await Promise.all([
        fetch(`/api/unified-videos?${cq}&limit=50`),
        fetch(`/api/unified-videos/unmatched?${cq}&limit=100`),
      ]);
      if (matchedRes.ok) {
        const data = await matchedRes.json();
        setMatchedGroups(data.items ?? []);
      }
      if (unmatchedRes.ok) {
        const data = await unmatchedRes.json();
        setUnmatchedPosts(data.items ?? []);
      }
    } catch {
      toast.error("Failed to load videos");
    } finally {
      setLoading(false);
    }
  }, [toast, campaignId]);

  useEffect(() => {
    if (open) {
      setSelection(emptySelection());
      setTab("matched");
      fetchAll();
    }
  }, [open, fetchAll]);

  // ── Unmatch a group ──
  async function handleUnmatch(group: MatchedGroup) {
    if (!confirm("Unmatch this group? The videos won't be auto-matched again."))
      return;

    setUnlinkingGroupId(group.id);
    try {
      // Dissolve the whole group. Each DELETE removes one link AND writes a
      // MatchExclusion between the removed post and every remaining post, so
      // the auto-matcher can never re-link them. The backend deletes the
      // UnifiedVideo once it drops below 2 links:
      //   • 2-post group → 1st DELETE dissolves it; the 2nd 404s (group gone).
      //   • 3-post group → 1st DELETE leaves a 2-post group; the 2nd
      //     dissolves it; the 3rd 404s.
      // A 404 means the group is already gone — stop, it's fully unmatched.
      // We must still iterate every link so EVERY pairwise exclusion is
      // recorded (a 3-post group needs all 3 pairs excluded).
      let dissolved = false;
      for (const post of group.platformPosts) {
        const res = await fetch(
          `/api/unified-videos/${group.id}/link/${post.linkId}`,
          { method: "DELETE" },
        );
        if (res.status === 404) {
          dissolved = true;
          break; // group already dissolved by an earlier DELETE
        }
        if (!res.ok) {
          const body = await res.json().catch(() => null);
          throw new Error(body?.error ?? "Failed to unmatch");
        }
        const body = await res.json().catch(() => null);
        if (body?.groupRemoved) {
          dissolved = true;
          break;
        }
      }
      if (!dissolved) {
        // Defensive: a >3-post group should be impossible, but never leave
        // a partially-unmatched group silently behind.
        throw new Error("Group could not be fully unmatched");
      }
      toast.success("Unmatched");
      // Refresh the panel's own lists, then refresh the campaign WITHOUT
      // closing the panel so the user can unmatch more groups.
      await fetchAll();
      (onChanged ?? onMatched)();
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : "Failed to unmatch");
      // Re-sync after a partial failure so the UI reflects server truth.
      await fetchAll();
    } finally {
      setUnlinkingGroupId(null);
    }
  }

  // ── Match selection logic ──
  // All the selection rules (empty-slot add, 2→3 completion, already-filled
  // platform → commit + new draft, one-per-platform) live in the pure
  // `selectPost` state machine — see lib/matching/match-draft.ts.
  const lockedIds = committedPostIds(selection.committed);
  const draftIds = new Set(draftPostIds(selection.draft));

  function handleSelect(postId: string) {
    const post = unmatchedPosts.find((p) => p.id === postId);
    if (!post) return;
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
        const res = await fetch("/api/unified-videos/create", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          // Send ALL post ids for this match (2 or 3) so the backend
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
    setSelection(selectionFromMatches(failedMatches));
    await fetchAll();
    onChanged?.();
  }

  // ── Render ──
  // Bucket unmatched posts by platform — one column each. A YouTube post
  // that lands here must show in its own column (previously YouTube posts
  // were counted but rendered nowhere → "all matched" while count > 0).
  const unmatchedByPlatform: Record<MatchPlatform, UnmatchedPost[]> = {
    INSTAGRAM: unmatchedPosts.filter((p) => p.platform === "INSTAGRAM"),
    TIKTOK: unmatchedPosts.filter((p) => p.platform === "TIKTOK"),
    YOUTUBE: unmatchedPosts.filter((p) => p.platform === "YOUTUBE"),
  };

  return (
    <SlideoutPanel open={open} onClose={onClose} title="Match Videos" width="max-w-3xl">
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
          unlinkingGroupId={unlinkingGroupId}
          onUnmatch={handleUnmatch}
        />
      ) : (
        <UnmatchedTab
          unmatchedByPlatform={unmatchedByPlatform}
          unmatchedTotal={unmatchedPosts.length}
          selection={selection}
          lockedIds={lockedIds}
          matching={matching}
          unmatchedPosts={unmatchedPosts}
          getPostStyle={getPostStyle}
          onSelect={handleSelect}
          onRemoveCommitted={(i) => setSelection((p) => removeCommitted(p, i))}
          onRemoveDraftSlot={(pl) => setSelection((p) => removeFromDraft(p, pl))}
          onMatchAll={handleMatchAll}
        />
      )}
    </SlideoutPanel>
  );
}

// ─── Matched Tab ────────────────────────────────────────────────────────────

function MatchedTab({
  groups,
  unlinkingGroupId,
  onUnmatch,
}: {
  groups: MatchedGroup[];
  unlinkingGroupId: string | null;
  onUnmatch: (group: MatchedGroup) => void;
}) {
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
      <p className="text-xs text-themed-dim mb-2">Click a group to unmatch it</p>
      {groups.map((group, i) => {
        const c = MATCH_COLORS[i % MATCH_COLORS.length];
        const isUnlinking = unlinkingGroupId === group.id;
        // Render every post in the group (1 IG + 1 TikTok + 1 YouTube at
        // most), ordered consistently. A 3-platform video shows 3 cards.
        const posts = [...group.platformPosts].sort(
          (a, b) =>
            PLATFORM_ORDER.indexOf(a.platform.toUpperCase() as MatchPlatform) -
            PLATFORM_ORDER.indexOf(b.platform.toUpperCase() as MatchPlatform),
        );

        return (
          <button
            key={group.id}
            type="button"
            disabled={isUnlinking}
            onClick={() => onUnmatch(group)}
            className={`w-full rounded-xl border-2 ${c.border} ${c.bg} p-3 transition-all hover:opacity-80 disabled:opacity-50 text-left`}
          >
            <div className="flex items-center gap-2">
              <div className={`w-3 h-3 rounded-full ${c.dot} shrink-0`} />
              {posts.map((post, idx) => (
                <div key={post.linkId} className="flex items-center gap-2 flex-1 min-w-0">
                  {idx > 0 && (
                    <span className="text-themed-dim text-xs shrink-0">&harr;</span>
                  )}
                  <Thumbnail url={post.mediaUrl} size={44} />
                  <div className="min-w-0">
                    <div className="flex items-center gap-1">
                      <PlatformIcon platform={post.platform} />
                      <span className="text-xs font-medium text-themed truncate">
                        @{post.username}
                      </span>
                    </div>
                    {post.caption && (
                      <p className="text-[10px] text-themed/50 truncate">
                        {truncate(post.caption, 38)}
                      </p>
                    )}
                    <span className="text-[10px] text-themed/40">
                      {fmtCount(post.viewCount)} views
                    </span>
                  </div>
                </div>
              ))}
              {isUnlinking ? (
                <Loader2 className="w-4 h-4 animate-spin text-red-400 shrink-0" />
              ) : (
                <Link2Off className="w-4 h-4 text-red-400/50 shrink-0" />
              )}
            </div>
          </button>
        );
      })}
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
  unmatchedPosts,
  getPostStyle,
  onSelect,
  onRemoveCommitted,
  onRemoveDraftSlot,
  onMatchAll,
}: {
  unmatchedByPlatform: Record<MatchPlatform, UnmatchedPost[]>;
  unmatchedTotal: number;
  selection: MatchSelection;
  lockedIds: Set<string>;
  matching: boolean;
  unmatchedPosts: UnmatchedPost[];
  getPostStyle: (id: string) => PostStyle | null;
  onSelect: (id: string) => void;
  onRemoveCommitted: (index: number) => void;
  onRemoveDraftSlot: (platform: MatchPlatform) => void;
  onMatchAll: () => void;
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
        Click cards to build a match — one video per platform (2 or 3
        platforms). Click another card on a platform you already picked to
        finish that match and start the next one.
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
            {draftReady ? " — ready" : " — pick one more platform"}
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
      <div className="grid grid-cols-3 gap-3 flex-1 min-h-0">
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
                      // Only committed posts are locked; draft posts stay
                      // clickable so the user can toggle them off.
                      disabled={lockedIds.has(post.id)}
                      onSelect={() => onSelect(post.id)}
                    />
                  ))}
                </div>
              )}
            </div>
          );
        })}
      </div>

      {/* Match button */}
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
    </div>
  );
}

// ─── Shared Components ──────────────────────────────────────────────────────

function Thumbnail({ url, size = 48 }: { url: string | null; size?: number }) {
  return (
    <div
      className="rounded-md overflow-hidden bg-black/5 dark:bg-white/5 shrink-0"
      style={{ width: size, height: size }}
    >
      {url ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={url} alt="" className="w-full h-full object-cover" />
      ) : (
        <div className="w-full h-full flex items-center justify-center text-themed/20">
          <Eye className="w-5 h-5" />
        </div>
      )}
    </div>
  );
}

interface PostCardProps {
  post: UnmatchedPost;
  style: PostStyle | null;
  disabled: boolean;
  onSelect: () => void;
}

function PostCard({ post, style, disabled, onSelect }: PostCardProps) {
  return (
    <button
      type="button"
      onClick={onSelect}
      disabled={disabled}
      className={`w-full text-left rounded-lg border p-2.5 transition-all duration-150 ${
        style
          ? `${style.border} ${style.bg} ring-1 ${style.ring}`
          : "border-themed hover:border-blue-500/30 bg-white/50 dark:bg-white/5"
      } ${disabled && !style ? "opacity-40 cursor-not-allowed" : ""}`}
    >
      <div className="flex gap-2.5">
        <div className="relative">
          <Thumbnail url={post.mediaUrl} size={56} />
          {style && (
            <div className={`absolute top-1 right-1 w-3 h-3 rounded-full ${style.dotColor} border border-white/50`} />
          )}
        </div>
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-1.5 mb-0.5">
            <PlatformIcon platform={post.platform} />
            <span className="text-xs font-medium text-themed truncate">@{post.username}</span>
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
          </div>
        </div>
      </div>
    </button>
  );
}
