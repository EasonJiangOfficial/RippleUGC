"use client";

import type React from "react";
import { useRouter } from "next/navigation";
import { VideoThumbnail } from "./VideoThumbnail";
import { Badge } from "@/components/ui/Badge";
import { VideoLinks } from "@/components/ui/VideoLinks";
import {
  Video as VideoIcon,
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
import { formatHandle } from "@/lib/platform-display";
import { SnapchatIcon } from "@/components/ui/PlatformIcon";
import { formatCompactCount } from "@/lib/format-views";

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
  if (n < 1_000) return n.toLocaleString();
  // Unit ladder, carry rule and B tier live in formatCompactCount
  // (lib/format-views.ts). A private ladder here printed "1000.0K" for 999,950.
  return formatCompactCount(n);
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
  const scTarget = targets.find((t) => t.connectedAccount.platform.toLowerCase() === "snapchat");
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
  // ⛔ THE MARKER ALONE IS NOT "IN FLIGHT" — THE POST HAS TO STILL BE GOING OUT
  // (2026-09-05, boosted-writeback-04.) Nothing in the repo ever writes
  // `publishHandoff` back to null (lib/sheets/handoff-recovery.ts says so in as
  // many words), so a post the creator CANCELLED keeps SHEET_WRITTEN forever
  // and wore the same in-flight badge as a live handoff. SCHEDULED is the only
  // status a handed-off post sits at while a human still owes it a publish:
  // PENDING_APPROVAL is handled by the branch above, PUBLISHED /
  // PARTIALLY_PUBLISHED are the settle's own crash window and must read as
  // published, and CANCELLED / REJECTED / FAILED must read as themselves.
  const handoffInProgress =
    isStaffHandoffInProgress(publishHandoff) && status === "SCHEDULED";

  // Platform handles, collapsed into ONE muted line in the right-hand cell.
  // Previously four separate stacked blocks — each an icon + @handle + view
  // count — which is most of what made the old card 154px tall.
  const handles: ReadonlyArray<{
    key: string;
    Icon: React.ComponentType<{ className?: string }>;
    iconClass: string;
    label: string;
    href: string | null;
  }> = [
    igTarget && {
      key: "instagram",
      Icon: InstagramIcon,
      iconClass: "text-[var(--link)]",
      label: formatHandle(igTarget.connectedAccount.username),
      href: null,
    },
    ttTarget && {
      key: "tiktok",
      Icon: TikTokIcon,
      iconClass: "text-themed-muted",
      label: formatHandle(ttTarget.connectedAccount.username),
      href: null,
    },
    ytTarget && {
      key: "youtube",
      Icon: Youtube,
      iconClass: "text-[var(--color-danger)]",
      label: formatHandle(ytTarget.connectedAccount.username),
      // Same rule as before: only a PUBLISHED YouTube target with a real
      // platform post id gets a link out.
      href:
        status === "PUBLISHED" && ytTarget.platformPostId
          ? `https://youtu.be/${ytTarget.platformPostId}`
          : null,
    },
    fbTarget && {
      key: "facebook",
      Icon: Facebook,
      iconClass: "text-[var(--chart-facebook)]",
      label: formatHandle(fbTarget.connectedAccount.username),
      href: null,
    },
    scTarget && {
      key: "snapchat",
      Icon: SnapchatIcon,
      iconClass: "text-themed",
      label: formatHandle(scTarget.connectedAccount.username),
      href: null,
    },
  ].filter(Boolean) as ReadonlyArray<{
    key: string;
    Icon: React.ComponentType<{ className?: string }>;
    iconClass: string;
    label: string;
    href: string | null;
  }>;

  return (
    <div
      role="row"
      data-testid="campaign-post-row"
      onClick={(e) => {
        // Don't navigate if user clicked an inner link
        if ((e.target as HTMLElement).closest("a")) return;
        router.push(`/posts/${id}`);
      }}
      // ── PLANNER-IDIOM ROW, NOT A CARD ────────────────────────────────────
      // This used to be a 154px rounded bordered card with a 112px thumbnail,
      // stacked with a 12px gap under `space-y-2`, so five posts ate a 900px
      // viewport and thirteen paginated across three pages. It is now the
      // SAME row treatment the planner list uses (PostPlannerTable's `Row`):
      // one hairline divider (the list container's `divide-y`) inside its
      // single outer border, the
      // planner's exact 28px thumbnail tile, its `px-2.5 py-2 text-xs` pitch
      // and its `[28px][name][status][date]` grid. Matched rather than
      // imported: the planner's `Row` is unexported and welded to dnd-kit
      // (`useSortable` needs a `SortableContext` ancestor) plus five mutation
      // callbacks — phase change, inline reschedule, footage patch, delete,
      // drag order — that the campaign page has neither handlers nor
      // permission for. The VISUAL result is the contract; keep it in step.
      className="group grid min-w-0 grid-cols-[28px_minmax(0,1fr)_auto] items-center gap-x-2.5 gap-y-1 bg-[var(--surface)] px-2.5 py-2 text-xs transition-colors hover:bg-[var(--surface-hover)] cursor-pointer sm:grid-cols-[28px_minmax(0,3fr)_minmax(110px,1fr)_minmax(130px,175px)] sm:gap-3"
    >
      {/* Video thumbnail — the planner's 28px tile, not a 112px poster. */}
      <div className="row-span-2 sm:row-span-1 flex h-7 w-7 shrink-0 items-center justify-center overflow-hidden rounded bg-[var(--surface-hover)]">
        {video?.id ? (
          <VideoThumbnail videoId={video.id} preloadedUrl={video.thumbnailUrl ?? undefined} />
        ) : (
          <VideoIcon className="h-3.5 w-3.5 text-themed-dim" />
        )}
      </div>

      {/* Caption + the markers that hang under it, exactly as on the planner. */}
      <div role="cell" className="col-span-2 min-w-0 sm:col-span-1">
        <p className="truncate text-themed">
          {description?.trim() ? (
            description
          ) : (
            <span className="italic text-themed-dim">
              {status === "SCHEDULED"
                ? "Planned post — caption not written yet"
                : "No description"}
            </span>
          )}
        </p>

        {video?.filename && (
          <span className="mt-0.5 flex min-w-0 items-center gap-1.5 text-[10px] text-themed-dim">
            <VideoIcon className="h-3 w-3 shrink-0" aria-hidden="true" />
            <span className="truncate">{video.filename}</span>
            <VideoLinks filename={video.filename} targets={targets} />
          </span>
        )}

        {campaign && (
          <span className="mt-0.5 flex min-w-0 items-center gap-1.5 text-[10px] text-themed-muted">
            <span
              className="h-1.5 w-1.5 shrink-0 rounded-full"
              style={{ backgroundColor: campaign.color ?? "var(--color-primary)" }}
            />
            <span className="truncate">{campaign.name}</span>
          </span>
        )}

        {/* Brand-reviewer share link. Renders nothing at all unless the post
            is eligible, so it costs a clean row no height. */}
        {reviewLink && (
          <ReviewLinkShare link={reviewLink} variant="card" className="mt-0.5 max-w-full" />
        )}
      </div>

      {/* Status — a small chip, never a filled row. */}
      <div role="cell" className="col-start-2 min-w-0 sm:col-start-3">
        {isPendingApproval(status) ? (
          // Held for brand approval (Auto Feedback) — distinct, dark-mode-correct
          // pill with a clock glyph. Reads from the shared held-status helper so
          // the copy + themed classes match the planner row.
          <span
            className={`${pendingApprovalPillClasses("sm")} max-w-full`}
            title="Held for brand approval. The brand will approve or reject this post before it publishes."
          >
            <Clock className="h-3 w-3 shrink-0" aria-hidden="true" />
            <span className="truncate">{PENDING_APPROVAL_LABEL}</span>
          </span>
        ) : handoffInProgress ? (
          // Staff-sheet rail. The row stays `status: SCHEDULED` until
          // writeback settles it, so this must win over the raw SCHEDULED
          // badge AND over the targetless pill (staff already own the row).
          // Same visual as PUBLISHING — Q10 forbids naming the human on the
          // other side, so the label is only "In progress".
          <Badge
            variant="warning"
            className="max-w-full gap-1 rounded-md px-2 py-0.5 text-[10px] font-medium"
          >
            <span className="inline-block h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--color-warning)]" />
            <span className="truncate">{STAFF_HANDOFF_IN_PROGRESS_LABEL}</span>
          </Badge>
        ) : incomplete ? (
          // Task #129 — a targetless SCHEDULED post can never publish (the
          // worker throws on zero targets), so it must not read as a
          // normal SCHEDULED promise. Reason is in the title AND visible
          // inline — the fix ("add a target") should never require a hover.
          <span
            className={`${targetlessIncompletePillClasses("sm")} max-w-full`}
            title={targetlessIncompleteReason(targetlessStatusArgs)}
          >
            <AlertTriangle className="h-3 w-3 shrink-0" aria-hidden="true" />
            <span className="truncate">{TARGETLESS_INCOMPLETE_LABEL}</span>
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
            // Same variant mapping as before, shrunk to the planner's chip
            // scale. `cn` lets these win over the Badge defaults.
            className="max-w-full gap-1 rounded-md px-2 py-0.5 text-[10px] font-medium"
          >
            {status === "PUBLISHING" && (
              <span className="inline-block h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--color-warning)]" />
            )}
            <span className="truncate">{status}</span>
          </Badge>
        )}
      </div>

      {/* Where / when — muted, small, one line, tabular. */}
      <div
        role="cell"
        className="col-start-3 row-start-1 min-w-0 justify-self-end text-right text-[11px] text-themed-dim sm:col-start-4 sm:row-start-auto"
      >
        <span className="flex min-w-0 items-center justify-end gap-2">
          {handles.length > 0 && (
            <span className="flex min-w-0 items-center gap-1.5">
              {handles.map((h) => (
                <span key={h.key} className="flex min-w-0 items-center gap-1">
                  <h.Icon className={`h-3 w-3 shrink-0 ${h.iconClass}`} />
                  {h.href ? (
                    <a
                      href={h.href}
                      target="_blank"
                      rel="noopener noreferrer"
                      onClick={(e) => e.stopPropagation()}
                      className="truncate hover:underline"
                    >
                      {h.label}
                    </a>
                  ) : (
                    <span className="truncate">{h.label}</span>
                  )}
                </span>
              ))}
            </span>
          )}

          {totalViews > 0 ? (
            <span className="flex shrink-0 items-center gap-1 tabular-nums text-themed-muted">
              <TrendingUp className="h-3 w-3" aria-hidden="true" />
              {fmtViews(totalViews)}
            </span>
          ) : status === "PUBLISHED" ? (
            <CheckCircle2
              className="h-3 w-3 shrink-0 text-[color-mix(in_srgb,var(--color-success)_70%,transparent)]"
              aria-label="Published"
            />
          ) : null}

          {scheduledAt && (
            <span className="shrink-0 tabular-nums text-themed-muted">
              {new Date(scheduledAt).toLocaleString(undefined, {
                month: "short",
                day: "numeric",
                hour: "numeric",
                minute: "2-digit",
              })}
            </span>
          )}
        </span>
      </div>
    </div>
  );
}
