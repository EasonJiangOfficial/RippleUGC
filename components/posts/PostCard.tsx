"use client";

import { useRouter } from "next/navigation";
import { VideoThumbnail } from "./VideoThumbnail";
import { Badge } from "@/components/ui/Badge";
import { VideoLinks } from "@/components/ui/VideoLinks";
import {
  Video as VideoIcon,
  Eye,
  TrendingUp,
  CheckCircle2,
  Youtube,
  Facebook,
  Clock,
  AlertTriangle,
} from "lucide-react";
import {
  isPendingApproval,
  pendingApprovalPillClasses,
  PENDING_APPROVAL_LABEL,
} from "@/lib/approval/held-status";
import {
  isTargetlessIncomplete,
  targetlessIncompleteReason,
  targetlessIncompletePillClasses,
  TARGETLESS_INCOMPLETE_LABEL,
} from "@/lib/posts/targetless-status";
import { ReviewLinkShare } from "./ReviewLinkShare";
import type { ReviewLinkSurface } from "@/lib/review-link/types";

const TikTokIcon = ({ className }: { className?: string }) => (
  <svg className={className} viewBox="0 0 448 512" fill="currentColor">
    <path d="M448,209.91a210.06,210.06,0,0,1-122.77-39.25V349.38A162.55,162.55,0,1,1,185,188.31V278.2a74.62,74.62,0,1,0,52.23,71.18V0l88,0a121.18,121.18,0,0,0,1.86,22.17h0A122.18,122.18,0,0,0,381,102.39a121.43,121.43,0,0,0,67,20.14Z" />
  </svg>
);

const InstagramIcon = ({ className }: { className?: string }) => (
  <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2}>
    <rect x="2" y="2" width="20" height="20" rx="5" ry="5" />
    <path d="M16 11.37A4 4 0 1 1 12.63 8 4 4 0 0 1 16 11.37z" />
    <line x1="17.5" y1="6.5" x2="17.51" y2="6.5" />
  </svg>
);

function fmtViews(n: number) {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
  return n.toLocaleString();
}

export interface PostCardTarget {
  id: string;
  platformPostId?: string | null;
  connectedAccount: { platform: string; username: string };
  viewCount: number | null;
}

export interface PostCardProps {
  id: string;
  description: string | null;
  status: string;
  video?: { id?: string; filename: string; thumbnailUrl?: string } | null;
  targets: PostCardTarget[];
  /** Self-sourced context for not-yet-published posts: scheduled rows have no
   *  platform data yet, so the card shows its OWN campaign + date instead of
   *  rendering an empty void (owner report 2026-07-01). */
  campaign?: { name: string; color?: string | null } | null;
  scheduledAt?: string | null;
  /**
   * Server-derived share view for the anonymous brand-reviewer link
   * (`buildReviewLinkSurface`). `null`/absent = this post may not have a
   * public link, and the row renders nothing.
   *
   * This arrives ON THE POST PAYLOAD by design. The card must never fetch it:
   * a planner board mounts many cards at once, and a per-card request would be
   * an N+1 — while minting-on-render would arm a live capability URL for every
   * post nobody ever intended to share.
   */
  reviewLink?: ReviewLinkSurface | null;
  /**
   * Task #129 — fields lib/posts/targetless-status.ts's mid-pipeline
   * exception needs to tell a genuinely in-flight videoless row (a live
   * campaign, an Ultra script-drop, a written script, a linked reference
   * video, or a creativePhase moved off NOT_STARTED) from an abandoned or
   * stuck one. All optional and default to "no marker present" — a caller
   * that omits them gets the conservative, truthful answer: any SCHEDULED
   * row with zero targets reads as incomplete. Every GET /api/posts* route
   * already ships these as raw ScheduledPost columns.
   */
  campaignId?: string | null;
  creativePhase?: string;
  ultraScriptDroppedAt?: string | null;
  referenceVideoId?: string | null;
  script?: string | null;
  /**
   * Staff-sheet handoff marker (`ScheduledPost.publishHandoff`). A handed-off
   * row stays `status: SCHEDULED` until writeback settles it, so the card
   * must read THIS field — not status alone — or the creator sees a post
   * that is already in the staff queue as still "scheduled".
   *
   * Spec Q10: never say a human is involved. "In progress" is the same
   * promise the ordinary PUBLISHING badge makes.
   */
  publishHandoff?: string | null;
}

/** Creator-visible in-flight states of the staff-sheet rail. */
export const STAFF_HANDOFF_IN_PROGRESS_STATES = [
  "SHEET_PENDING",
  "SHEET_WRITTEN",
] as const;

export const STAFF_HANDOFF_IN_PROGRESS_LABEL = "In progress";

export function isStaffHandoffInProgress(
  publishHandoff: string | null | undefined,
): boolean {
  return (
    publishHandoff === "SHEET_PENDING" || publishHandoff === "SHEET_WRITTEN"
  );
}

export function PostCard({
  id,
  description,
  status,
  video,
  targets,
  campaign,
  scheduledAt,
  reviewLink,
  campaignId = null,
  creativePhase = "NOT_STARTED",
  ultraScriptDroppedAt = null,
  referenceVideoId = null,
  script = null,
  publishHandoff = null,
}: PostCardProps) {
  const router = useRouter();
  const igTarget = targets.find((t) => t.connectedAccount.platform.toLowerCase() === "instagram");
  const ttTarget = targets.find((t) => t.connectedAccount.platform.toLowerCase() === "tiktok");
  const ytTarget = targets.find((t) => t.connectedAccount.platform.toLowerCase() === "youtube");
  const fbTarget = targets.find((t) => t.connectedAccount.platform.toLowerCase() === "facebook");
  const totalViews = targets.reduce((s, t) => s + (t.viewCount ?? 0), 0);
  const targetlessStatusArgs = {
    status,
    videoId: video?.id ?? null,
    targetCount: targets.length,
    campaignId,
    creativePhase,
    ultraScriptDroppedAt,
    referenceVideoId,
    script,
  };
  const incomplete = isTargetlessIncomplete(targetlessStatusArgs);
  const handoffInProgress = isStaffHandoffInProgress(publishHandoff);

  return (
    <div
      onClick={(e) => {
        // Don't navigate if user clicked an inner link
        if ((e.target as HTMLElement).closest("a")) return;
        router.push(`/posts/${id}`);
      }}
      // `min-w-0`: the card now contains a nowrap review URL. A flex item
      // defaults to `min-width:auto`, i.e. it refuses to shrink below its
      // min-content width — so under a FLEX parent that unbreakable URL would
      // push the whole card past the viewport and shove the status badge
      // off-screen (seen at 390px). Inert under the block parent the campaign
      // page uses today; the guard is for any future flex container.
      className="flex-1 min-w-0 flex gap-4 p-4 rounded-xl surface-secondary border border-themed hover:border-[color-mix(in_srgb,var(--color-primary)_30%,transparent)] dark:hover:border-[color-mix(in_srgb,var(--color-primary)_30%,transparent)] transition-colors cursor-pointer"
    >
      {/* Video thumbnail */}
      {video?.id ? (
        <div className="shrink-0 w-16 h-28 rounded-lg overflow-hidden bg-black/10 dark:bg-white/5">
          <VideoThumbnail videoId={video.id} preloadedUrl={video.thumbnailUrl ?? undefined} />
        </div>
      ) : (
        <div className="shrink-0 w-16 h-28 rounded-lg surface-secondary border border-themed flex items-center justify-center">
          <VideoIcon className="w-5 h-5 text-[color-mix(in_srgb,var(--color-primary)_70%,transparent)]" />
        </div>
      )}

      <div className="flex-1 min-w-0">
        <div className="flex items-start justify-between gap-3 mb-3">
          <p className="text-themed text-sm leading-relaxed line-clamp-2">
            {description?.trim() ? (
              description
            ) : (
              <span className="text-themed-dim italic">
                {status === "SCHEDULED"
                  ? "Planned post: caption not written yet"
                  : "No description"}
              </span>
            )}
          </p>
          {isPendingApproval(status) ? (
            // Held for brand approval (Auto Feedback) — distinct, dark-mode-correct
            // pill with a clock glyph. Reads from the shared held-status helper so
            // the copy + themed classes match the planner row.
            <span
              className={`${pendingApprovalPillClasses("md")} shrink-0`}
              title="Held for brand approval. The brand will approve or reject this post before it publishes."
            >
              <Clock className="w-3 h-3" aria-hidden="true" />
              {PENDING_APPROVAL_LABEL}
            </span>
          ) : handoffInProgress ? (
            // Staff-sheet rail. Status stays SCHEDULED until writeback, so
            // this must win over the raw SCHEDULED badge. Same visual as
            // PUBLISHING — Q10 forbids naming the human on the other side.
            <Badge variant="warning">
              <span className="inline-block w-1.5 h-1.5 rounded-full bg-amber-400 animate-pulse mr-1.5" />
              {STAFF_HANDOFF_IN_PROGRESS_LABEL}
            </Badge>
          ) : incomplete ? (
            // Task #129 — a targetless SCHEDULED post can never publish (the
            // worker throws on zero targets), so it must not read as a
            // normal SCHEDULED promise. Reason is in the title AND visible
            // inline — the fix ("add a target") should never require a hover.
            <span
              className={`${targetlessIncompletePillClasses("md")} shrink-0`}
              title={targetlessIncompleteReason(targetlessStatusArgs)}
            >
              <AlertTriangle className="w-3 h-3" aria-hidden="true" />
              {TARGETLESS_INCOMPLETE_LABEL}
            </span>
          ) : (
            <Badge
              variant={
                status === "PUBLISHED" ? "success"
                  : status === "FAILED" ? "error"
                  : status === "REJECTED" ? "error"
                  : status === "PUBLISHING" ? "warning"
                  : status === "SCHEDULED" ? "default"
                  : "glass"
              }
            >
              {status === "PUBLISHING" && (
                <span className="inline-block w-1.5 h-1.5 rounded-full bg-amber-400 animate-pulse mr-1.5" />
              )}
              {status}
            </Badge>
          )}
        </div>

        <div className="flex items-center gap-4 flex-wrap">
          {/* Video filename + links — only when a video is actually attached
              (an empty icon+blank row read as broken; owner report). */}
          {video?.filename && (
            <div className="flex items-center gap-1.5 text-xs text-themed-dim">
              <VideoIcon className="w-3.5 h-3.5 text-[color-mix(in_srgb,var(--color-primary)_70%,transparent)]" />
              <span className="truncate max-w-[140px]">{video.filename}</span>
              <VideoLinks filename={video.filename} targets={targets} />
            </div>
          )}

          {/* Self-sourced context: campaign chip + scheduled date — the only
              real info a not-yet-published post has. */}
          {campaign && (
            <div className="flex items-center gap-1.5 text-xs text-themed-muted">
              <span
                className="w-2 h-2 rounded-full shrink-0"
                style={{ backgroundColor: campaign.color ?? "#6366f1" }}
              />
              <span className="truncate max-w-[140px]">{campaign.name}</span>
            </div>
          )}
          {scheduledAt && status === "SCHEDULED" && (
            <div className="flex items-center gap-1 text-xs text-themed-dim">
              <Clock className="w-3 h-3" />
              <span>
                {new Date(scheduledAt).toLocaleString(undefined, {
                  month: "short",
                  day: "numeric",
                  hour: "numeric",
                  minute: "2-digit",
                })}
              </span>
            </div>
          )}

          {/* Platform badges */}
          {igTarget && (
            <div className="flex items-center gap-1 text-xs text-themed-muted">
              <InstagramIcon className="w-3.5 h-3.5 text-[var(--color-primary)]" />
              <span>@{igTarget.connectedAccount.username}</span>
              {igTarget.viewCount != null && (
                <span className="text-themed-dim ml-1 flex items-center gap-0.5">
                  <Eye className="w-3 h-3" />{fmtViews(igTarget.viewCount)}
                </span>
              )}
            </div>
          )}
          {ttTarget && (
            <div className="flex items-center gap-1 text-xs text-themed-muted">
              <TikTokIcon className="w-3 h-3 text-themed-muted" />
              <span>@{ttTarget.connectedAccount.username}</span>
              {ttTarget.viewCount != null && (
                <span className="text-themed-dim ml-1 flex items-center gap-0.5">
                  <Eye className="w-3 h-3" />{fmtViews(ttTarget.viewCount)}
                </span>
              )}
            </div>
          )}
          {ytTarget && (
            <div className="flex items-center gap-1 text-xs text-themed-muted">
              <Youtube className="w-3.5 h-3.5 text-red-500" />
              {status === "PUBLISHED" && ytTarget.platformPostId ? (
                <a
                  href={`https://youtu.be/${ytTarget.platformPostId}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  onClick={(e) => e.stopPropagation()}
                  className="hover:underline"
                >
                  @{ytTarget.connectedAccount.username}
                </a>
              ) : (
                <span>@{ytTarget.connectedAccount.username}</span>
              )}
              {ytTarget.viewCount != null && (
                <span className="text-themed-dim ml-1 flex items-center gap-0.5">
                  <Eye className="w-3 h-3" />{fmtViews(ytTarget.viewCount)}
                </span>
              )}
            </div>
          )}
          {fbTarget && (
            <div className="flex items-center gap-1 text-xs text-themed-muted">
              <Facebook className="w-3.5 h-3.5 text-[#1877F2]" />
              <span>@{fbTarget.connectedAccount.username}</span>
              {fbTarget.viewCount != null && (
                <span className="text-themed-dim ml-1 flex items-center gap-0.5">
                  <Eye className="w-3 h-3" />{fmtViews(fbTarget.viewCount)}
                </span>
              )}
            </div>
          )}

          {/* Total views */}
          {totalViews > 0 && (
            <div className="flex items-center gap-1 text-xs text-[color-mix(in_srgb,var(--color-success)_80%,transparent)] ml-auto">
              <TrendingUp className="w-3.5 h-3.5" />
              <span>{fmtViews(totalViews)} total views</span>
            </div>
          )}

          {/* Published tick */}
          {status === "PUBLISHED" && totalViews === 0 && (
            <div className="flex items-center gap-1 text-xs text-[color-mix(in_srgb,var(--color-success)_60%,transparent)] ml-auto">
              <CheckCircle2 className="w-3.5 h-3.5" />
              <span>Published</span>
            </div>
          )}
        </div>

        {/* Brand-reviewer share link. Its own row, not part of the badge
            wrap: the URL is wide and would otherwise shove the platform
            handles onto a second line on narrow cards. Renders nothing at
            all unless the post is eligible. */}
        {reviewLink && (
          <div className="mt-3 border-t border-themed pt-3">
            <ReviewLinkShare link={reviewLink} variant="card" />
          </div>
        )}
      </div>
    </div>
  );
}
