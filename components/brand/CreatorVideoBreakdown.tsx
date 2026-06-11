"use client";

/**
 * "Videos" — the brand creator-detail page's combined video card: the
 * per-video ledger table (primary view) plus the cross-platform Video
 * Matching segment, passed in by the page as `matchingSlot` and rendered
 * inside the SAME card (the owner asked for the two stacked cards to be one).
 *
 * Lists EVERY video on the creator's connected accounts attached to this
 * brand's campaign (the canonical brand lens — all synced posts, not just
 * Ripple-published ones), newest first with show-more paging. Cross-platform
 * matched posts collapse into ONE row whose platform chips carry per-platform
 * views; marked-irrelevant rows stay listed, dimmed, with Undo.
 *
 * Empty states are INFORMATIVE (the lens itself is working as designed when
 * a creator's accounts sit on their own personal campaigns — those must stay
 * invisible to the brand):
 *  - campaignAccountCount === 0 → the creator has not attached any account
 *    to THIS brand's campaign yet; say so instead of a bare "No videos".
 *  - accounts attached but zero synced posts → history sync is pending.
 *  - a failed load → an explicit error line, never a misleading empty state.
 *
 * Money is CANONICAL: each row shows its attributedTotal from
 * GET /api/brand/creators/[id]/videos (base + CPM + its view-share of the ONE
 * aggregate bonus, via the shared alignRevenueWithAggregate helper), and the
 * footer total is the same number the pay cycle pays.
 *
 * Per-video verbs:
 *  - Match / Unmatch   → PATCH /api/brand/posts/[id]/match — payout INCLUSION
 *    only (PlatformPost.excludeFromEarnings).
 *  - Split (per post)  → PATCH /api/brand/posts/[id]/unmatch — cross-platform
 *    group membership.
 *  - Mark Irrelevant / Undo → POST/DELETE /api/brand/posts/[id]/irrelevant —
 *    the STRONGEST verb: the brand disowns the video, dropping it from
 *    payouts AND every brand statistic. OPTIMISTIC: the row dims and its
 *    money leaves the total immediately; a silent refetch reconciles the
 *    canonical numbers, and a failed request reverts the row + toasts.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import {
  Ban,
  Eye,
  EyeOff,
  Instagram,
  Layers,
  Unlink,
  Video,
} from "lucide-react";
import {
  FacebookIcon,
  TikTokIcon,
  YouTubeIcon,
} from "@/components/ui/PlatformIcon";
import { GlassCard } from "@/components/ui/GlassCard";
import { Button } from "@/components/ui/Button";
import { Spinner } from "@/components/ui/Spinner";
import { useToast } from "@/lib/toast-context";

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
  // "Mark Irrelevant" (brand lens): $0 pay AND dropped from every brand
  // statistic. The row stays visible (muted + badge) so the brand can undo.
  markedIrrelevant: boolean;
  hasOverride: boolean;
  basePay: number;
  bonusPay: number;
  totalPay: number;
  // Canonical per-video display money: this video's view-share of the ONE
  // aggregate bonus, and its display total (own pay + that share).
  attributedBonus: number;
  attributedTotal: number;
}
interface BreakdownResponse {
  videos: BreakdownVideo[];
  totalEarnings: number;
  // The view bonus is ONE aggregate line (matched on the creator's summed
  // non-excluded views). Each row's attributedTotal already folds in its
  // share, so rows reconcile to totalEarnings.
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
  // Number of the creator's currently-connected accounts attached to THIS
  // brand's campaign — the empty-state discriminator. 0 means they have not
  // connected anything to this campaign (accounts on their personal or
  // other-brand campaigns are invisible by design: the cross-brand privacy
  // guard); >0 with zero videos means the history sync just hasn't landed.
  campaignAccountCount?: number;
}

/** Rows shown before the first "Show more". */
const PAGE_SIZE = 10;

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

/** Display-only cent rounding for the optimistic total adjustments. */
function roundDisplayCents(n: number): number {
  return Math.round(n * 100) / 100;
}

function PlatformGlyph({ platform }: { platform: string }) {
  if (platform === "INSTAGRAM")
    return <Instagram className="h-4 w-4 text-[var(--color-instagram)]" />;
  if (platform === "TIKTOK") return <TikTokIcon className="h-4 w-4 text-themed" />;
  if (platform === "YOUTUBE")
    // YouTube rows previously fell through to the generic Video glyph —
    // render the real brand mark like every other platform.
    return <YouTubeIcon className="h-4 w-4" />;
  if (platform === "FACEBOOK")
    // Facebook posts join cross-platform groups too — brand-blue glyph,
    // matching the accounts page tint.
    return <FacebookIcon className="h-4 w-4 text-[#1877F2]" />;
  return <Video className="h-4 w-4 text-themed-dim" />;
}

function VideosCardHeader() {
  return (
    <div className="flex items-center gap-3 mb-6 pb-4 border-b border-themed">
      <Video className="h-5 w-5 text-emerald-500 dark:text-emerald-400" />
      <h2 className="text-base font-semibold text-themed">Videos</h2>
    </div>
  );
}

/**
 * The Video Matching segment's seat inside the combined card: a top-bordered
 * footer strip under whatever the body renders (table, empty state, even the
 * loading spinner) so matching stays reachable in every state.
 */
function MatchingFooter({ slot }: { slot?: ReactNode }) {
  if (!slot) return null;
  return <div className="mt-6 border-t border-themed pt-5">{slot}</div>;
}

export function CreatorVideoBreakdown({
  creatorId,
  creatorName,
  refreshToken,
  onChanged,
  matchingSlot,
}: {
  creatorId: string;
  /** Display name for the informative empty states ("[Name] has not…"). */
  creatorName?: string | null;
  /**
   * Bumped by the page when grouping-relevant data changed elsewhere (the
   * Video Matching panel, panel-side irrelevant toggles) — triggers a SILENT
   * reload so in-table optimistic state is never wiped by a remount.
   */
  refreshToken?: number;
  /**
   * Fired after a successful Mark Irrelevant / Undo — the flag changes
   * page-LEVEL data (hero totals, charts, cadence all exclude flagged posts
   * server-side), not just this table, so the page must refetch everything.
   * The page wires this to the same matchVersion bump the matching panel
   * uses. Optional — the table still reloads itself either way.
   */
  onChanged?: () => void;
  /**
   * The Video Matching segment (BrandVideoMatchingSection), rendered inside
   * THIS card as a footer strip — one combined "Videos" card instead of two
   * stacked ones. The page keeps wiring both sides to the same matchVersion,
   * so the table ↔ panel cross-refresh contract is unchanged.
   */
  matchingSlot?: ReactNode;
}) {
  const toast = useToast();
  const [data, setData] = useState<BreakdownResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [visibleCount, setVisibleCount] = useState(PAGE_SIZE);
  // "Top earning" keeps the server's canonical order (attributed pay desc);
  // "Most viewed" re-sorts client-side, replacing the old standalone
  // Top Videos table this ledger absorbed.
  const [sortBy, setSortBy] = useState<"earnings" | "views">("earnings");

  // `silent` keeps the mounted table on screen during reconcile refetches —
  // flipping `loading` would collapse it into the spinner and lose the
  // optimistic state mid-flight.
  //
  // Two race guards:
  //  - While an optimistic mutation's request is in flight, a silent reload
  //    (e.g. the matching panel bumping refreshToken) would replace state
  //    with PRE-mutation server rows. Defer it; it runs once the mutation
  //    settles.
  //  - `loadSeq` drops out-of-order responses so a slow earlier fetch can
  //    never overwrite a newer one.
  const inFlightMutation = useRef(0);
  const reloadDeferred = useRef(false);
  const loadSeq = useRef(0);
  const load = useCallback(
    async ({ silent = false }: { silent?: boolean } = {}) => {
      if (silent && inFlightMutation.current > 0) {
        reloadDeferred.current = true;
        return;
      }
      const seq = ++loadSeq.current;
      if (!silent) setLoading(true);
      try {
        const res = await fetch(`/api/brand/creators/${creatorId}/videos`);
        if (!res.ok) throw new Error("load-failed");
        const json = await res.json();
        if (seq === loadSeq.current) setData(json);
      } catch {
        if (!silent && seq === loadSeq.current) setData(null);
      } finally {
        if (!silent && seq === loadSeq.current) setLoading(false);
      }
    },
    [creatorId],
  );

  useEffect(() => {
    load();
  }, [load]);

  // External grouping changes (matching panel) — reload silently, never
  // remount. Skipped on first render: the mount effect above already loads.
  const lastToken = useRef(refreshToken);
  useEffect(() => {
    if (lastToken.current === refreshToken) return;
    lastToken.current = refreshToken;
    load({ silent: true });
  }, [refreshToken, load]);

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
            ? "Video matched. It now counts toward this campaign"
            : "Video unmatched. It no longer counts toward this campaign",
        );
        await load({ silent: true });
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
        toast.success("Split from group. This platform now pays on its own");
        await load({ silent: true });
      } catch {
        toast.error("Couldn't split video");
      } finally {
        setBusyId(null);
      }
    },
    [load, toast],
  );

  // Mark Irrelevant / Undo — the brand disowns the video entirely: $0 pay AND
  // dropped from every brand statistic (stronger than Unmatch, which is
  // pay-only). POST flags / DELETE undoes via /api/brand/posts/[id]/irrelevant;
  // the endpoint propagates to the whole cross-platform group.
  //
  // OPTIMISTIC: the row flips and its attributed money leaves the visible
  // total immediately (marking direction; an Undo's restored amount depends on
  // the server's bonus re-attribution, so it lands with the reconcile fetch).
  // A failed request restores the pre-toggle snapshot.
  const toggleIrrelevant = useCallback(
    async (video: BreakdownVideo) => {
      const postId = video.platforms[0]?.postId;
      if (!postId || !data) return;
      const next = !video.markedIrrelevant;
      const snapshot = data;
      setData((prev) => {
        if (!prev) return prev;
        return {
          ...prev,
          totalEarnings: next
            ? Math.max(
                0,
                roundDisplayCents(prev.totalEarnings - video.attributedTotal),
              )
            : prev.totalEarnings,
          videos: prev.videos.map((v) =>
            v.earningId === video.earningId
              ? { ...v, markedIrrelevant: next }
              : v,
          ),
        };
      });
      setBusyId(video.earningId);
      inFlightMutation.current += 1;
      try {
        let res: Response;
        try {
          res = await fetch(`/api/brand/posts/${postId}/irrelevant`, {
            method: next ? "POST" : "DELETE",
          });
        } finally {
          inFlightMutation.current -= 1;
          if (inFlightMutation.current === 0 && reloadDeferred.current) {
            reloadDeferred.current = false;
            void load({ silent: true });
          }
        }
        if (!res.ok) throw new Error("failed");
        toast.success(
          next
            ? "Marked irrelevant. It no longer counts in payouts or stats"
            : "Restored. It counts in payouts and stats again",
        );
        // Reconcile with the canonical server numbers (bonus re-attribution).
        await load({ silent: true });
        // The flag is page-wide (hero totals, charts, cadence) — tell the
        // page so it refetches everything, not just this table.
        onChanged?.();
      } catch {
        setData(snapshot);
        toast.error("Couldn't update video");
      } finally {
        setBusyId(null);
      }
    },
    [data, load, toast, onChanged],
  );

  if (loading) {
    return (
      <GlassCard>
        <VideosCardHeader />
        <div className="flex items-center justify-center py-8">
          <Spinner size="md" />
        </div>
        <MatchingFooter slot={matchingSlot} />
      </GlassCard>
    );
  }

  if (!data) {
    // A failed load is NOT an empty ledger — say so instead of implying the
    // creator has no videos.
    return (
      <GlassCard>
        <VideosCardHeader />
        <div className="flex flex-col items-center justify-center py-10 text-center">
          <Video className="h-10 w-10 text-themed-dim mb-3" />
          <p className="text-sm text-themed-muted">
            Could not load this creator&apos;s videos. Refresh the page to try
            again.
          </p>
        </div>
        <MatchingFooter slot={matchingSlot} />
      </GlassCard>
    );
  }

  if (data.videos.length === 0) {
    // Informative empty states — the cross-brand privacy guard is working as
    // designed when a creator's accounts live on their own personal (or
    // another brand's) campaigns: those are invisible here, so the brand
    // sees zero videos. Explain WHY instead of a bare "No videos".
    const displayName = creatorName?.trim() ? creatorName.trim() : "This creator";
    const hasCampaignAccounts = (data.campaignAccountCount ?? 0) > 0;
    return (
      <GlassCard>
        <VideosCardHeader />
        <div className="flex flex-col items-center justify-center py-10 text-center">
          <Video className="h-10 w-10 text-themed-dim mb-3" />
          <p className="max-w-md text-sm text-themed-muted">
            {hasCampaignAccounts
              ? "No videos synced yet. New accounts sync their history automatically; check back shortly."
              : `${displayName} has not connected any accounts to your campaign yet. Videos appear once they connect an account on your campaign.`}
          </p>
        </div>
        <MatchingFooter slot={matchingSlot} />
      </GlassCard>
    );
  }

  const orderedVideos =
    sortBy === "views"
      ? [...data.videos].sort((a, b) => b.views - a.views)
      : data.videos;
  const visibleVideos = orderedVideos.slice(0, visibleCount);
  const hiddenCount = orderedVideos.length - visibleVideos.length;

  return (
    <GlassCard>
      <VideosCardHeader />
      <p className="-mt-3 mb-4 text-xs text-themed-dim">
        Every video on this creator&apos;s connected accounts in your program,
        including posts not published through Ripple. Cross-platform matches
        collapse into one row paid on the best platform; each amount includes
        that video&apos;s share of any view bonus. Pay computed at the
        campaign&apos;s current rate
        {data.rate.paymentPerVideo > 0
          ? ` (${formatMoney(data.rate.paymentPerVideo)}/video over ${formatNumber(
              data.rate.basePayMinViews,
            )} views)`
          : ""}
        . Manual overrides are respected. Total:{" "}
        <span className="font-semibold text-themed">{formatMoney(data.totalEarnings)}</span>
      </p>
      <div
        role="group"
        aria-label="Sort videos"
        className="mb-3 inline-flex items-center gap-0.5 rounded-lg border border-themed p-0.5"
      >
        {(
          [
            { value: "earnings", label: "Top earning" },
            { value: "views", label: "Most viewed" },
          ] as const
        ).map((o) => (
          <button
            key={o.value}
            type="button"
            aria-pressed={sortBy === o.value}
            onClick={() => setSortBy(o.value)}
            className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors focus:outline-none focus:ring-2 focus:ring-blue-500/20 ${
              sortBy === o.value
                ? "bg-[var(--surface-secondary)] text-themed"
                : "text-themed-muted hover:text-themed"
            }`}
          >
            {o.label}
          </button>
        ))}
      </div>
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
            {visibleVideos.map((video) => {
              const busy = busyId === video.earningId;
              const isGroup = video.platforms.length > 1;
              return (
                <tr
                  key={video.earningId}
                  className={`border-b border-themed last:border-b-0 hover:bg-[var(--surface-hover)] transition-colors ${
                    video.markedIrrelevant
                      ? "opacity-50"
                      : video.excluded
                        ? "opacity-60"
                        : ""
                  }`}
                >
                  <td className="px-4 py-3">
                    <div className="flex items-center gap-2 flex-wrap">
                      {/* One chip per platform copy: brand glyph + that
                          platform's own views, so a cross-platform group
                          shows its full footprint on a single row. */}
                      {video.platforms.map((p) => (
                        <span
                          key={p.postId}
                          title={p.platform}
                          className="inline-flex items-center gap-1.5 rounded-full bg-[var(--surface-secondary)] px-2 py-0.5"
                        >
                          <PlatformGlyph platform={p.platform} />
                          <span className="text-[11px] font-medium text-themed-muted tabular-nums">
                            {formatNumber(p.views)}
                          </span>
                        </span>
                      ))}
                      {isGroup && (
                        <span className="inline-flex items-center gap-1 rounded-full bg-[var(--surface-secondary)] px-2 py-0.5 text-[10px] font-medium text-themed-muted">
                          <Layers className="h-3 w-3" /> Matched
                        </span>
                      )}
                      {/* "Irrelevant" supersedes the Match state visually —
                          the row is disowned (muted, $0, out of every stat)
                          but stays listed so the brand can undo it. */}
                      {video.markedIrrelevant ? (
                        <span className="inline-flex items-center gap-1 rounded-full bg-red-500/15 px-2 py-0.5 text-[10px] font-medium text-red-500">
                          <Ban className="h-3 w-3" /> Irrelevant
                        </span>
                      ) : video.excluded ? (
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
                    {video.excluded || video.markedIrrelevant ? (
                      <span className="text-themed-dim">{formatMoney(0)}</span>
                    ) : (
                      <span className="font-medium text-themed">
                        {formatMoney(video.attributedTotal)}
                        {video.attributedBonus > 0 && (
                          <span className="block text-[10px] font-normal text-emerald-500">
                            incl. {formatMoney(video.attributedBonus)} bonus
                          </span>
                        )}
                      </span>
                    )}
                  </td>
                  <td className="px-4 py-3">
                    <div className="flex items-center justify-end gap-2">
                      {/* While irrelevant, Undo is the ONLY action — the
                          match/split toggles are pay-level controls on a
                          video the brand has disowned entirely. */}
                      {!video.markedIrrelevant && (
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
                      )}
                      {!video.markedIrrelevant &&
                        isGroup &&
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
                      <Button
                        size="sm"
                        variant="ghost"
                        disabled={busy}
                        className="text-red-500 hover:text-red-600"
                        title={
                          video.markedIrrelevant
                            ? "Undo: count this video in payouts and stats again"
                            : "Mark irrelevant: exclude this video from payouts and every brand statistic"
                        }
                        onClick={() => toggleIrrelevant(video)}
                      >
                        <Ban className="h-3.5 w-3.5" />{" "}
                        {video.markedIrrelevant ? "Undo" : "Mark Irrelevant"}
                      </Button>
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
          <tfoot>
            <tr className="border-t border-themed">
              <td colSpan={3} className="px-4 py-3 text-left text-sm text-themed">
                <span className="font-medium">Total</span>
                {data.bonus.amount > 0 && (
                  <span className="ml-2 text-xs text-themed-dim">
                    includes a {formatMoney(data.bonus.amount)} view bonus
                    {data.bonus.mode === "REPLACE"
                      ? " (replaces base pay if higher)"
                      : ""}{" "}
                    split across videos by view share ·{" "}
                    {formatNumber(data.bonus.totalViews)} total views
                  </span>
                )}
              </td>
              <td className="px-4 py-3 text-right text-sm font-semibold text-themed tabular-nums">
                {formatMoney(data.totalEarnings)}
              </td>
              <td />
            </tr>
          </tfoot>
        </table>
      </div>
      {hiddenCount > 0 && (
        <div className="mt-4 flex items-center justify-center gap-3">
          <span className="text-xs text-themed-dim">
            Showing {visibleVideos.length} of {data.videos.length} videos
          </span>
          <Button
            size="sm"
            variant="secondary"
            onClick={() => setVisibleCount((c) => c + PAGE_SIZE)}
          >
            Show more
          </Button>
        </div>
      )}
      <MatchingFooter slot={matchingSlot} />
    </GlassCard>
  );
}
