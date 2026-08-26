/**
 * VA brand-decision mutations — the SENT / APPROVED / NEEDS_CHANGES transitions
 * for the VA brand-approval queue, double-scoped exactly like
 * lib/va/warmup-actions.ts.
 *
 * SECURITY / IDOR: every write is guarded by `userId ∈ creatorIds` (the acting
 * VA's assignment scope from requireVa) AND the expected status, so an
 * out-of-scope or already-decided post matches 0 rows — a VA can never act on a
 * creator they aren't assigned to (the loader returns null → the route 404s
 * without id enumeration).
 *
 * COMPOSITION NOTES:
 *  - APPROVED is NOT handled here: the route calls the existing
 *    `handleApprovalDecision(APPROVED)`. This module only STAMPS vaDecidedAt
 *    after that succeeds.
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
import { cancelPostReminderJob } from "@/lib/queue";
import {
  revisionEventCreateData,
  isDuplicateRevisionRound,
} from "@/lib/editor/revisions";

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
   * Denormalized Campaign.brandId (owner directive 2026-07-10: revision
   * iterations per brand). Null when the post has no campaign, or the
   * campaign has no sponsoring brand.
   */
  readonly campaignBrandId: string | null;
  /**
   * The editor's DELIVERED cut (`ScheduledPost.editedVideoId`) — the column the
   * next editor FINISH overwrites. Stamped onto the ledger row as
   * `supersededVideoId` so round N's cut is still identifiable after round N+1
   * replaces it. Null when no editor has delivered anything.
   */
  readonly editedVideoId: string | null;
}

export type BrandDecisionResult =
  | { ok: true }
  | { ok: false; status: 404 | 409 | 400; message: string };

/**
 * Control-flow sentinel for the revision `$transaction`: the guarded post write
 * matched 0 rows (a concurrent decision moved the post out of PENDING_APPROVAL).
 * Throwing it rolls the transaction back and maps to the existing 409 shape.
 */
class RevisionConflict extends Error {
  constructor() {
    super("revision-conflict");
    this.name = "RevisionConflict";
  }
}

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
      editedVideoId: true,
      campaign: { select: { brandId: true } },
    },
  });
  if (!post) return null;
  const { campaign, ...rest } = post;
  return {
    ...rest,
    creativePhase: rest.creativePhase as string,
    campaignBrandId: campaign?.brandId ?? null,
  };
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
 * REQUEST_REVISION patch + vaDecidedAt, AND records a durable PostRevisionEvent
 * (source VA_BRAND) — ALL in the same transaction — then fires best-effort
 * editor notify + reminder-job cancellation.
 */
export async function requestBrandRevision(
  post: ScopedApprovalPost,
  creatorIds: readonly string[],
  vaUserId: string,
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

  // The guarded post transition and the revision ledger entry commit in ONE
  // transaction: a 0-row guarded write rolls the WHOLE revision back and the VA
  // gets a retryable 409 so they can re-submit.
  try {
    await prisma.$transaction(async (tx) => {
      const res = await tx.scheduledPost.updateMany({
        where: {
          id: post.id,
          userId: { in: [...creatorIds] },
          status: "PENDING_APPROVAL",
          // A5: pin the snapshot's revision count so two concurrent NEEDS_CHANGES
          // can't both apply the revision patch. The footage REQUEST_REVISION
          // patch flips creativePhase FEEDBACK→EDITING but does NOT change
          // `status`, so a status-only guard leaves the row PENDING_APPROVAL and a
          // second (stale-snapshot) request would re-bump editRevisionCount and
          // re-reset the editor session the first revision may have already
          // restarted. Guarding on editRevisionCount makes the loser match 0 rows
          // → RevisionConflict → the existing retryable 409, so exactly one
          // revision bumps the count and re-opens the task.
          editRevisionCount: post.editRevisionCount,
        },
        data: {
          ...plan.patch,
          footageApprovedAt: null,
          vaDecidedAt: new Date(),
          // Inc 8 (codex-711 finding #2): a revision RESETS the "sent to brand"
          // accountability stamp. Without this, `vaSentToBrandAt` from the
          // PREVIOUS cut survives the revision, and when the editor's re-exported
          // READY cut re-attaches (creativePhase FEEDBACK / editorState DONE) the
          // row re-enters the VA approval queue still rendering a stale "Sent ✓
          // waiting Nh" chip (VaBrandApprovalCard) — the VA would think the NEW
          // cut was already sent. Clearing it here (the brand-decision write is
          // the owner; the READY re-attach in lib/drive is intentionally
          // untouched) makes the revised cut re-enter clean; a fresh SENT stamps
          // a new time. vaDecidedAt is NOT reset — it records THIS decision and is
          // never rendered in the queue card, so it can't mislead.
          vaSentToBrandAt: null,
        },
      });
      if (res.count === 0) {
        // Concurrent decision moved the post out of PENDING_APPROVAL — roll back.
        throw new RevisionConflict();
      }

      // Durable "iterations per brand" ledger (owner directive 2026-07-10):
      // ONE event per revision request, written in the SAME transaction as the
      // guarded post write above — a crash between the two can never orphan
      // the editRevisionCount bump without its event, or vice versa. brandId is
      // the denormalized Campaign.brandId resolved at load time (null for a
      // non-brand post — the "by creator" admin rollup still includes it; the
      // "by brand" rollup excludes it).
      //
      // The ROUND NUMBER and the SUPERSEDED CUT come from
      // `revisionEventCreateData` (lib/editor/revisions.ts), the single
      // authority both revision writers share, called INSIDE this transaction
      // so the row can never carry a number the guarded write above did not
      // commit.
      await tx.postRevisionEvent.create({
        data: revisionEventCreateData({
          scheduledPostId: post.id,
          source: "VA_BRAND",
          note,
          requestedByUserId: vaUserId,
          brandId: post.campaignBrandId,
          // PRE-bump count — the value the guarded write above pinned. The
          // module derives the round (count + 1) so the `+1` lives in one place.
          currentEditRevisionCount: post.editRevisionCount,
          supersededVideoId: post.editedVideoId,
        }),
      });
    });
  } catch (err) {
    // THE DOUBLE-SUBMIT, caught at the index. Two "Needs changes" clicks that
    // both read `editRevisionCount = n` both try to open round n + 1;
    // `@@unique([scheduledPostId, revisionNumber])` lets exactly one through and
    // the loser arrives here as a P2002. It is a conflict, not a crash — report
    // it as one rather than letting Prisma's error reach the route as a 500.
    if (isDuplicateRevisionRound(err)) {
      return { ok: false, status: 409, message: "This revision was already sent." };
    }
    // The guarded write missed (RevisionConflict) and rolled the whole revision
    // back (post STILL PENDING_APPROVAL). Surface the existing retryable conflict
    // shape so the VA retries — never a silent half-commit.
    return { ok: false, status: 409, message: "Post is no longer pending approval" };
  }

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
  await cancelPostReminderJob(post.id).catch(() => {});

  return { ok: true };
}
