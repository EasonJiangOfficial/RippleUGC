/**
 * VA brand-decision mutations — the SENT / APPROVED / NEEDS_CHANGES transitions
 * for the Ultra brand-approval queue (Inc 4, plan §3), double-scoped exactly
 * like lib/va/warmup-actions.ts.
 *
 * SECURITY / IDOR: every write is guarded by `userId ∈ creatorIds` (the acting
 * VA's assignment scope from requireVa) AND the expected status, so an
 * out-of-scope or already-decided post matches 0 rows — a VA can never act on a
 * creator they aren't assigned to (the loader returns null → the route 404s
 * without id enumeration).
 *
 * COMPOSITION NOTES:
 *  - APPROVED is NOT handled here: the route calls the existing
 *    `handleApprovalDecision(APPROVED)` (which routes Ultra approvals through
 *    dispatchUltraPost internally). This module only STAMPS vaDecidedAt after
 *    that succeeds.
 *  - NEEDS_CHANGES = the footage REQUEST_REVISION path (back to the editor) via
 *    planFootageTransition — NOT handleApprovalDecision("REJECTED"), which is
 *    terminal + emails the creator. It resets creativePhase FEEDBACK→EDITING,
 *    editor sub-state, bumps editRevisionCount, clears footageApproved, stamps
 *    vaDecidedAt, then notifies editors + cancels any reminder jobs.
 *
 * MONEY-FREE by construction: only status / footage-workflow / accountability
 * columns are ever written.
 */
import { prisma } from "@/lib/prisma";
import { planFootageTransition } from "@/lib/footage/workflow";
import { notifyEditorsRevisionRequested } from "@/lib/notification-service";
import { cancelVaWarmupReminderJobs } from "@/lib/va/warmup-reminder";
import { cancelPostReminderJob } from "@/lib/queue";
import { reopenEditTaskForRevision } from "@/lib/editor/pool";

/** A held post loaded within the acting VA's assignment scope. */
export interface ScopedApprovalPost {
  readonly id: string;
  readonly userId: string;
  readonly status: string;
  readonly creativePhase: string;
  readonly editorState: string;
  readonly editRevisionCount: number;
  readonly footageApprovedAt: Date | null;
  readonly description: string | null;
  readonly script: string | null;
  readonly scheduledAt: Date;
  /**
   * Ultra script-drop provenance (null on every manually-created / non-Ultra
   * row). Gates the Inc-8 revision video-clear: only an Ultra SCRIPT row has a
   * Drive READY re-import path, so only it may safely drop its video.
   */
  readonly ultraScriptDroppedAt: Date | null;
}

export type BrandDecisionResult =
  | { ok: true }
  | { ok: false; status: 404 | 409 | 400; message: string };

/**
 * Load a post scoped to the VA's assigned creators, regardless of status. Null
 * when out of scope OR nonexistent — the route maps both to 404 (no id
 * enumeration). An empty scope can never match.
 */
export async function loadScopedApprovalPost(
  postId: string,
  creatorIds: readonly string[],
): Promise<ScopedApprovalPost | null> {
  if (creatorIds.length === 0) return null;
  const post = await prisma.scheduledPost.findFirst({
    where: { id: postId, userId: { in: [...creatorIds] } },
    select: {
      id: true,
      userId: true,
      status: true,
      creativePhase: true,
      editorState: true,
      editRevisionCount: true,
      footageApprovedAt: true,
      description: true,
      script: true,
      scheduledAt: true,
      ultraScriptDroppedAt: true,
    },
  });
  if (!post) return null;
  return { ...post, creativePhase: post.creativePhase as string };
}

/**
 * Stamp `vaSentToBrandAt` when the VA marks the day's cut sent out-of-band.
 * Accountability only — no state transition. Guarded on status + scope so a
 * concurrent decision can't strand the stamp on a decided post.
 */
export async function stampSentToBrand(
  postId: string,
  creatorIds: readonly string[],
): Promise<BrandDecisionResult> {
  if (creatorIds.length === 0) {
    return { ok: false, status: 404, message: "Post not found" };
  }
  const res = await prisma.scheduledPost.updateMany({
    where: {
      id: postId,
      userId: { in: [...creatorIds] },
      status: "PENDING_APPROVAL",
    },
    data: { vaSentToBrandAt: new Date() },
  });
  if (res.count === 0) {
    return { ok: false, status: 409, message: "Post is no longer pending approval" };
  }
  return { ok: true };
}

/**
 * Stamp `vaDecidedAt` after a successful `handleApprovalDecision(APPROVED)`.
 * The post is now SCHEDULED (dispatch flipped it), so this write does not guard
 * on status; the id was already verified in-scope by the route's loader.
 */
export async function stampBrandApproved(
  postId: string,
  creatorIds: readonly string[],
): Promise<void> {
  if (creatorIds.length === 0) return;
  await prisma.scheduledPost.updateMany({
    where: { id: postId, userId: { in: [...creatorIds] } },
    data: { vaDecidedAt: new Date() },
  });
}

/**
 * NEEDS_CHANGES → REQUEST_REVISION back to the editor. Atomically releases the
 * approval hold (guarded on PENDING_APPROVAL + scope), applies the footage
 * REQUEST_REVISION patch + vaDecidedAt, then fires best-effort editor notify +
 * reminder-job cancellation.
 */
export async function requestBrandRevision(
  post: ScopedApprovalPost,
  creatorIds: readonly string[],
  note?: string,
): Promise<BrandDecisionResult> {
  const plan = planFootageTransition(
    {
      creativePhase: post.creativePhase,
      editorState: post.editorState,
      hasVideo: true,
      footageApprovedAt: post.footageApprovedAt,
      editRevisionCount: post.editRevisionCount,
    },
    "REQUEST_REVISION",
  );
  if (!plan.ok) {
    return { ok: false, status: plan.status, message: plan.message };
  }

  // Inc 8 (plan §1): a revision CLEARS an ULTRA SCRIPT row's video so the
  // editor's re-exported READY file (same RUGC code) can re-fill it via the
  // drive-watch importer — without this the code-matched re-import would fail
  // closed forever on the "already-filled" hold.
  //
  // SCOPED to Ultra script rows ONLY (ultraScriptDroppedAt != null). This route
  // is reachable for ANY VA-assigned creator (no ULTRA plan gate here or on the
  // approval queue), and a non-Ultra / manually-created post has NO READY
  // re-import path — clearing its videoId on a revision would strand the video
  // forever. Non-script posts therefore keep today's behavior: the video stays
  // attached through the revision. Clearing the FK never deletes the Video row
  // itself (deleting the Video would cascade away the post).
  const clearVideoOnRevision =
    post.ultraScriptDroppedAt != null
      ? { videoId: null, filledFromDriveAt: null }
      : {};

  const res = await prisma.scheduledPost.updateMany({
    where: {
      id: post.id,
      userId: { in: [...creatorIds] },
      status: "PENDING_APPROVAL",
    },
    data: {
      ...plan.patch,
      footageApprovedAt: null,
      vaDecidedAt: new Date(),
      // Inc 8 (codex-711 finding #2): a revision RESETS the "sent to brand"
      // accountability stamp. Without this, `vaSentToBrandAt` from the PREVIOUS
      // cut survives the revision, and when the editor's re-exported READY cut
      // re-attaches (creativePhase FEEDBACK / editorState DONE) the row re-enters
      // the VA approval queue still rendering a stale "Sent ✓ waiting Nh" chip
      // (VaBrandApprovalCard) — the VA would think the NEW cut was already sent.
      // Clearing it here (the brand-decision write is the owner; the READY
      // re-attach in lib/drive is intentionally untouched) makes the revised cut
      // re-enter clean; a fresh SENT stamps a new time. vaDecidedAt is NOT reset
      // — it is set above to record THIS decision and is never rendered in the
      // queue card, so it can't mislead.
      vaSentToBrandAt: null,
      ...clearVideoOnRevision,
    },
  });
  if (res.count === 0) {
    return { ok: false, status: 409, message: "Post is no longer pending approval" };
  }

  // ULTRA shared editor POOL (Inc 6b): re-open the durable pool task carrying
  // the VA's note + the post's NEW editRevisionCount so the editor sees WHY on
  // /editor/queue (closes the Inc-4 ephemeral-note gap — the note was previously
  // only in a transient notification). Best-effort: a pool failure (or a
  // non-Ultra post with no task) never fails the VA decision. No-op when the
  // post has no pool task (non-Ultra keeps its per-creator EditorAssignment flow).
  await reopenEditTaskForRevision(
    post.id,
    note?.trim() || null,
    plan.patch.editRevisionCount ?? post.editRevisionCount + 1,
  ).catch(() => {});

  // Best-effort side effects — a notify/cancel failure never fails the decision.
  // The VA's "Needs changes" note (already trimmed + length-capped at the route)
  // is surfaced in the editor notification body so the editor knows WHAT to fix.
  const videoLabel = post.description?.trim() || post.script?.trim() || "";
  await notifyEditorsRevisionRequested({
    creatorUserId: post.userId,
    postId: post.id,
    videoLabel,
    note,
    // NEW count for this cycle (planFootageTransition returns it as a literal) so a
    // 2nd revision of the same post isn't deduped away — the note must reach the editor.
    revisionCount: plan.patch.editRevisionCount,
  }).catch(() => {});
  await cancelVaWarmupReminderJobs(post.id).catch(() => {});
  await cancelPostReminderJob(post.id).catch(() => {});

  return { ok: true };
}
