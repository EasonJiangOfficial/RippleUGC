/**
 * Client-safe "can this row ever publish" presentation helpers (task #129).
 *
 * THE BUG: a SCHEDULED post with zero PostTarget rows is displayed to the
 * creator as "SCHEDULED" — a promise the system will never keep. The
 * enqueue/publish path (worker/index.ts's `targets.length > 0` precondition,
 * and this sweep's own `publishableWhere` in lib/posts/recover-scheduled.ts)
 * skips a targetless row outright, so it never fires. Production incident
 * 2026-07-30: four such rows sat "SCHEDULED" ~15h past due — three with a
 * finished video attached — and the creator reasonably expected them to go
 * out. PR #1184 added operator-side alerting for this exact class
 * (SCHEDULED_POSTS_TARGETLESS); this file is the creator-facing half — make
 * the PLANNER tell the same truth the alert already does.
 *
 * MID-PIPELINE EXCEPTION (do not remove): a videoless row that ALSO carries
 * an active-production marker (a live campaign, an Ultra script-drop, a
 * written script, a linked reference video, or a creativePhase moved off the
 * default NOT_STARTED) is legitimately being worked on — a planner grid slot
 * (lib/posts/ensure-daily-rows.ts) or an Ultra script-to-film row
 * (lib/ultra/script-drop.ts), not broken. `recover-scheduled.ts`'s own
 * "awaiting production" bucket treats this as INFO, never abandoned; this
 * predicate imports the SAME `hasActiveProductionMarker` so the planner's
 * "is this row broken" question can never drift from the sweep's. A row
 * with a FINISHED VIDEO but zero targets is treated as broken regardless of
 * any marker — the video is done, so there is nothing left to be "mid-
 * pipeline" about; only the destination accounts are missing. This mirrors
 * `recover-scheduled.ts`'s `skippedTargetlessWithVideo` bucket, which also
 * does not check for a marker.
 *
 * Pure values only — NO server imports (no Prisma, no next/server) — so
 * every planner-adjacent client component (PostPlannerTable, PostCard,
 * PostCalendar, the post-detail page) can import this without pulling
 * server-only code into the browser bundle. Mirrors the established
 * lib/approval/held-status.ts pattern for a shared "special status" pill.
 */
import {
  hasActiveProductionMarker,
  type ActiveProductionMarkerFields,
} from "./active-production-marker";

/** Human label for the "can't publish" pill. */
export const TARGETLESS_INCOMPLETE_LABEL = "Incomplete" as const;

/**
 * What the ordinary status badge should READ for a targetless row.
 *
 * The owner removed the "Incomplete" pill from the planner rows (twice asked,
 * 2026-08-03) because it was visual noise. Removing it, though, let the badge
 * fall back to printing `post.status` — i.e. "SCHEDULED" — on exactly the rows
 * where that word is false, which is the thing task #129 existed to stop.
 *
 * So the pill is gone and the lie is too: same neutral badge, same weight, no
 * icon and no alert colour — only an accurate word. "Removing the pill" and
 * "claiming a post will publish when it cannot" were never the same request.
 */
export const TARGETLESS_STATUS_LABEL = "NOT SCHEDULED" as const;

/**
 * The status text a row should display: the honest label for a targetless
 * SCHEDULED row, the raw status for everything else.
 */
export function displayStatusLabel(post: TargetlessStatusPost): string {
  return isTargetlessIncomplete(post) ? TARGETLESS_STATUS_LABEL : post.status;
}

/** The subset of ScheduledPost fields the predicate + copy need. */
export interface TargetlessStatusPost extends ActiveProductionMarkerFields {
  status: string;
  /** Present video id, or null for a videoless row. */
  videoId: string | null;
  /** `targets.length` — the wire payload never ships a bare count. */
  targetCount: number;
}

/**
 * True when a SCHEDULED row has zero publish targets AND is not legitimately
 * mid-pipeline (see the module docblock). False for every other status —
 * this is purely about whether the "SCHEDULED" claim is a lie, not a general
 * completeness check.
 */
export function isTargetlessIncomplete(post: TargetlessStatusPost): boolean {
  if (post.status !== "SCHEDULED") return false;
  if (post.targetCount > 0) return false;
  // Mid-pipeline exception: videoless + an active-production marker means
  // footage is still being made, not that the row is stuck. A finished video
  // (videoId set) is NEVER excused by a marker — see the module docblock.
  if (post.videoId === null && hasActiveProductionMarker(post)) return false;
  return true;
}

/**
 * Actionable "why" + "fix" copy for the incomplete pill's tooltip/subtext.
 * Only meaningful when {@link isTargetlessIncomplete} is true.
 */
export function targetlessIncompleteReason(post: TargetlessStatusPost): string {
  return post.videoId !== null
    ? "Video ready, but no accounts selected — add a target to publish."
    : "No video or accounts yet — add both before this can publish.";
}

/**
 * Themed pill classes for the incomplete badge. Red tone (distinct from the
 * amber "pending approval" pill in lib/approval/held-status.ts), dark-mode-
 * correct via explicit `dark:` variants — never a raw white panel or an
 * opacity-on-hex bug.
 */
export function targetlessIncompletePillClasses(
  size: "sm" | "md" = "sm",
): string {
  const sizing =
    size === "sm"
      ? "px-2 py-0.5 text-[10px] gap-1"
      : "px-2.5 py-0.5 text-xs gap-1.5";
  return `inline-flex items-center rounded-md font-medium ${sizing} bg-red-500/15 text-red-700 dark:bg-red-500/20 dark:text-red-300`;
}
