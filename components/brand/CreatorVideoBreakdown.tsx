"use client";

/**
 * "Earnings by Video" — the brand creator-detail page's per-video payout
 * breakdown table (extracted from app/brand/creators/[id]/page.tsx so it can
 * be unit-tested; the page renders it keyed on matchVersion).
 *
 * Reads GET /api/brand/creators/[id]/videos (one row per cross-platform video
 * group, best-platform pay, one aggregate bonus line) and drives THREE
 * per-video verbs:
 *  - Match / Unmatch   → PATCH /api/brand/posts/[id]/match — payout INCLUSION
 *    only (PlatformPost.excludeFromEarnings).
 *  - Split (per post)  → PATCH /api/brand/posts/[id]/unmatch — cross-platform
 *    group membership.
 *  - Mark Irrelevant / Undo → POST/DELETE /api/brand/posts/[id]/irrelevant —
 *    the STRONGEST verb: the brand disowns the video, dropping it from
 *    payouts AND every brand statistic. The row does NOT vanish — it renders
 *    muted with a red 🚫 "Irrelevant" badge and an Undo action so the brand
 *    can always see and reverse the call.
 */
import { useCallback, useEffect, useState } from "react";
import {
  Ban,
  DollarSign,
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

function BreakdownHeader() {
  return (
    <div className="flex items-center gap-3 mb-6 pb-4 border-b border-themed">
      <DollarSign className="h-5 w-5 text-emerald-500 dark:text-emerald-400" />
      <h2 className="text-base font-semibold text-themed">Earnings by Video</h2>
    </div>
  );
}

export function CreatorVideoBreakdown({
  creatorId,
  onChanged,
}: {
  creatorId: string;
  /**
   * Fired after a successful Mark Irrelevant / Undo — the flag changes
   * page-LEVEL data (hero totals, charts, cadence all exclude flagged posts
   * server-side), not just this table, so the page must refetch everything.
   * The page wires this to the same matchVersion bump the matching panel
   * uses. Optional — the table still reloads itself either way.
   */
  onChanged?: () => void;
}) {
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

  // Mark Irrelevant / Undo — the brand disowns the video entirely: $0 pay AND
  // dropped from every brand statistic (stronger than Unmatch, which is
  // pay-only). POST flags / DELETE undoes via /api/brand/posts/[id]/irrelevant;
  // the endpoint propagates to the whole cross-platform group.
  const toggleIrrelevant = useCallback(
    async (video: BreakdownVideo) => {
      const postId = video.platforms[0]?.postId;
      if (!postId) return;
      const next = !video.markedIrrelevant;
      setBusyId(video.earningId);
      try {
        const res = await fetch(`/api/brand/posts/${postId}/irrelevant`, {
          method: next ? "POST" : "DELETE",
        });
        if (!res.ok) throw new Error("failed");
        toast.success(
          next
            ? "Marked irrelevant — it no longer counts in payouts or stats"
            : "Restored — it counts in payouts and stats again",
        );
        await load();
        // The flag is page-wide (hero totals, charts, cadence) — tell the
        // page so it refetches everything, not just this table.
        onChanged?.();
      } catch {
        toast.error("Couldn't update video");
      } finally {
        setBusyId(null);
      }
    },
    [load, toast, onChanged],
  );

  if (loading) {
    return (
      <GlassCard>
        <BreakdownHeader />
        <div className="flex items-center justify-center py-8">
          <Spinner size="md" />
        </div>
      </GlassCard>
    );
  }

  if (!data || data.videos.length === 0) {
    return (
      <GlassCard>
        <BreakdownHeader />
        <div className="flex flex-col items-center justify-center py-10 text-center">
          <Video className="h-10 w-10 text-themed-dim mb-3" />
          <p className="text-sm text-themed-muted">No videos in your program yet.</p>
        </div>
      </GlassCard>
    );
  }

  return (
    <GlassCard>
      <BreakdownHeader />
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
                    video.markedIrrelevant
                      ? "opacity-50"
                      : video.excluded
                        ? "opacity-60"
                        : ""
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
                        {formatMoney(video.totalPay)}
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
                            ? "Undo — count this video in payouts and stats again"
                            : "Mark irrelevant — exclude this video from payouts and every brand statistic"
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
