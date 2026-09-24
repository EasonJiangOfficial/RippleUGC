/**
 * lib/posts/edit-gate-sweep.ts — TELLING THE CREATOR THEIR POST DID NOT GO OUT.
 *
 * ═══ WHY A SWEEP AND NOT A HOOK IN THE PUBLISH WORKER ══════════════════════
 * Because for the flow this feature exists to protect, THE PUBLISH WORKER NEVER
 * RUNS. Trace the composer's Plan path:
 *
 *   1. `NewVideoComposer` commits a planner row with targets, a scheduled time
 *      and NO video (the whole point of Plan mode is that the video does not
 *      exist yet), then raises the auto-edit `EditRequest` against that row.
 *   2. `PATCH /api/posts/[id]`'s `canEnqueue` requires `Boolean(updated.videoId)`
 *      — so NO publish job is minted. There is no BullMQ job for this post.
 *   3. When the editor delivers, `addDeliveredEditToPlanner` fills `videoId`
 *      with a bare `updateMany` and enqueues nothing either.
 *
 * So the row's ONLY route to publication is `recoverOverdueScheduledPosts`,
 * which now refuses it (`NOT_EDIT_GATED_WHERE`). Correct — and it means a
 * hook inside the publish processor would fire for approximately none of these
 * posts. The creator would be told nothing at all, which is failure mode (2):
 * the post is indistinguishable from vanished.
 *
 * This sweep is therefore the PRIMARY creator-facing half of the hold. The
 * worker's own refusal (worker/index.ts) is the BACKSTOP for the rows that do
 * have a job — a creator who re-saved the post after the edit landed, a stale
 * job from an earlier schedule.
 *
 * ═══ IT NOTIFIES. IT NEVER WRITES A POST, ENQUEUES, OR PUBLISHES ═══════════
 * The only writes it can cause are `Notification` rows, through
 * `createNotification`'s own deduped, best-effort path. It cannot change a
 * status, cannot mint a `publishJobId`, and cannot touch BullMQ. That is a
 * deliberate ceiling: this file runs on a timer against the exact set of posts
 * that must NOT publish, so the safest thing it can be is read-only about them.
 *
 * WORKER-SAFE: prisma + notification helpers only. No `next/*`, no `next-auth`,
 * no `lib/plan`.
 */
import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import {
  notifyCreatorPostHeldByEditGate,
  notifyCreatorPostHeldByOpenEditRequest,
  notifyCreatorPostNeedsReschedule,
} from "@/lib/editor/notifications";
import {
  EDIT_HOLD_REQUEST_SELECT,
  hasOpenPaidEditRequest,
  openPaidEditRequestId,
  OPEN_PAID_EDIT_REQUEST_WHERE,
} from "@/lib/posts/editor-hold";
import { NOT_HANDED_OFF_WHERE } from "@/lib/scheduling/destination";
import {
  EDIT_GATED_WHERE,
  EDIT_GATE_POST_SELECT,
  EDIT_GATE_REQUEST_SELECT,
  EDIT_GATE_STALE_GRACE_MS,
  evaluateEditGates,
  editGateRequestsForPost,
  type EditGateId,
} from "@/lib/posts/edit-gates";

/** Max rows one tick examines. Mirrors the recovery sweep's own batch cap. */
export const EDIT_GATE_SWEEP_BATCH = 100;

/**
 * How far back the sweep looks. A post older than this has already been
 * announced (the dedupe keys are permanent), so re-scanning it forever would
 * only cost reads. Matches `MAX_OVERDUE_MS`'s default 7 days in spirit; it is
 * declared here rather than imported because `recover-scheduled.ts` pulls in
 * BullMQ and this module deliberately does not.
 */
export const EDIT_GATE_SWEEP_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

export interface EditGateSweepResult {
  /** Overdue auto-edit rows examined this tick. */
  readonly scanned: number;
  /** Rows blocked by an unmet gate, keyed by which gate. */
  readonly heldByGate: Readonly<Record<EditGateId, number>>;
  /**
   * Rows held by reason 3 of `lib/posts/editor-hold.ts` — a paid Ripple-pool
   * edit is AVAILABLE or CLAIMED. These are NOT auto-edit rows and no gate
   * applies to them; the second `OR` arm of the `where` is what selects them.
   */
  readonly heldByOpenEditRequest: number;
  /** Rows whose gates are all clear but whose time has passed. */
  readonly needingReschedule: number;
  /** Notifications this tick reported as written (a dedupe counts as written). */
  readonly notified: number;
}

const EMPTY_RESULT: EditGateSweepResult = Object.freeze({
  scanned: 0,
  heldByGate: Object.freeze({
    EDIT_DELIVERED: 0,
    EDIT_ATTACHED: 0,
    BRAND_APPROVAL: 0,
  }),
  heldByOpenEditRequest: 0,
  needingReschedule: 0,
  notified: 0,
});

/**
 * The rows this sweep is allowed to look at.
 *
 * BOTH `SCHEDULED` and `PENDING_APPROVAL` are in scope, and leaving either out
 * would lose half the feature: a post waiting on G3 sits at PENDING_APPROVAL by
 * definition, and it is precisely the creator whose post is stuck behind an
 * un-clicked review link who most needs to hear about it.
 *
 * Handed-off (staff Sheet) rows are excluded for the usual reason — a human owns
 * those and Ripple's automation must not narrate their state.
 *
 * Exported so the test can assert the exact predicate rather than trusting a
 * comment; the `where` is the security-relevant artefact here, not the loop.
 */
export function buildEditGateSweepWhere(
  now: number,
): Prisma.ScheduledPostWhereInput {
  return {
    status: { in: ["SCHEDULED", "PENDING_APPROVAL"] },
    scheduledAt: {
      lte: new Date(now - EDIT_GATE_STALE_GRACE_MS),
      gte: new Date(now - EDIT_GATE_SWEEP_WINDOW_MS),
    },
    ...NOT_HANDED_OFF_WHERE,
    // ⛳ BOTH ARMS ARE DERIVED FROM THE MODULE THAT HOLDS THE ROW, NEVER
    // RESTATED, so "held" and "told about" describe the same set by
    // construction — the property this sweep exists to keep true:
    //   • `EDIT_GATED_WHERE` (lib/posts/edit-gates.ts) is the exact inverse of
    //     the fragment that keeps auto-edit rows off the publish queue;
    //   • `OPEN_PAID_EDIT_REQUEST_WHERE` (lib/posts/editor-hold.ts) is the
    //     exact inverse of the fragment the worker's publish claim re-asserts
    //     for a Ripple-pool row whose paid edit is still out.
    // ⚠️ `OR`, NOT A SPREAD: both fragments key `plannedEditRequests`, so
    // spreading the second would silently overwrite the first.
    // `NOT_HANDED_OFF_WHERE` carries no `OR` key, so this cannot collide.
    OR: [EDIT_GATED_WHERE, OPEN_PAID_EDIT_REQUEST_WHERE],
  };
}

/**
 * Find overdue auto-edit posts and tell their creators what is happening.
 *
 * Idempotent and safe to run on every worker tick: the notification layer
 * dedupes on (post, gate), so a hold that persists for a week produces at most
 * one message per distinct blocking step.
 */
export async function sweepEditGateHeldPosts(
  now: number = Date.now(),
): Promise<EditGateSweepResult> {
  const rows = await prisma.scheduledPost.findMany({
    where: buildEditGateSweepWhere(now),
    orderBy: { scheduledAt: "asc" },
    take: EDIT_GATE_SWEEP_BATCH,
    select: {
      id: true,
      userId: true,
      ...EDIT_GATE_POST_SELECT,
      // BOTH selects: the gate half needs `autoEdit`, reason 3's half needs
      // `status` (which they share) and the `id` its dedupe key is built from.
      plannedEditRequests: {
        select: { ...EDIT_GATE_REQUEST_SELECT, ...EDIT_HOLD_REQUEST_SELECT },
      },
      batchEditRequest: { select: { ...EDIT_HOLD_REQUEST_SELECT, ...EDIT_GATE_REQUEST_SELECT } },
    },
  });

  if (rows.length === 0) return EMPTY_RESULT;

  const heldByGate: Record<EditGateId, number> = {
    EDIT_DELIVERED: 0,
    EDIT_ATTACHED: 0,
    BRAND_APPROVAL: 0,
  };
  let heldByOpenEditRequest = 0;
  let needingReschedule = 0;
  let notified = 0;

  for (const row of rows) {
    const verdict = evaluateEditGates(row, editGateRequestsForPost(row), {
      now,
    });

    // ⛔ REASON 3 OUTRANKS EVERY NON-BLOCKING OUTCOME. It is checked BEFORE the
    // gate verdict is dispatched on, not inside one branch of it.
    //
    // WHY (2026-09-05 review, and the first draft of this file got it wrong):
    // reason 3 in lib/posts/editor-hold.ts is UNCONDITIONAL — it never consults
    // the gates — so it also holds a row whose auto-edit gates are ALL CLEAR
    // (a live request DELIVERED, the cut attached, the approval anchored) that
    // ALSO carries a SECOND live paid request. That row's verdict is
    // `applies: true, blocking: null, needsReschedule: true`, so it fell into
    // the reschedule branch below and the creator was told, verbatim:
    //   "The edit is done and approved, but the time you picked has passed.
    //    Choose a new time and this post will publish then."
    // It will not. `editorHoldReason` holds the same row at the new time and
    // `NO_OPEN_PAID_EDIT_REQUEST_WHERE` re-asserts it inside the worker's
    // publish claim — and `post-needs-reschedule:<postId>` is a permanent
    // per-post dedupe key, so the creator reschedules, nothing publishes, and
    // nothing ever corrects them. Two live requests on one post is a supported
    // shape (`EditRequest` has `@@index([scheduledPostId])` and no unique, and
    // `firstUnmetGate`'s own G1 docblock names the case).
    //
    // A BLOCKING gate still wins: its sentence is strictly more specific, it is
    // also true, and "one hold, one message" is the rule. Only the two outcomes
    // that would otherwise say NOTHING (`!applies`) or say something FALSE
    // (`needsReschedule`) are re-routed here.
    if (!verdict.blocking && hasOpenPaidEditRequest(row)) {
      heldByOpenEditRequest += 1;
      if (
        await notifyCreatorPostHeldByOpenEditRequest(
          row.id,
          row.userId,
          openPaidEditRequestId(row),
        )
      ) {
        notified += 1;
      }
      continue;
    }

    // Not an auto-edit row, and reason 3 does not hold it either — the row's
    // last live request was cancelled between the read and here, on either arm.
    if (!verdict.applies) continue;

    if (verdict.blocking) {
      heldByGate[verdict.blocking] += 1;
      const ok = await notifyCreatorPostHeldByEditGate(
        row.id,
        row.userId,
        verdict.blocking,
      );
      if (ok) notified += 1;
      continue;
    }

    if (verdict.needsReschedule) {
      needingReschedule += 1;
      const ok = await notifyCreatorPostNeedsReschedule(row.id, row.userId);
      if (ok) notified += 1;
    }
  }

  // A row carrying BOTH an autoEdit request and an open pool request gets ONE
  // message: G1's if a gate is BLOCKING (more specific, and true of both
  // rails), otherwise reason 3's, via the pre-emption above. The earlier claim
  // that the gate branch always covered it was wrong for a gate-CLEARED row.
  const heldTotal =
    heldByGate.EDIT_DELIVERED +
    heldByGate.EDIT_ATTACHED +
    heldByGate.BRAND_APPROVAL +
    heldByOpenEditRequest;
  if (heldTotal > 0 || needingReschedule > 0) {
    console.log(
      // "held post(s)", not "auto-edit post(s)": the second OR arm selects
      // Ripple-pool rows, which this file's own comments call NOT auto-edit.
      `[edit-gate-sweep] ${rows.length} overdue held post(s): ` +
        `${heldByGate.EDIT_DELIVERED} awaiting delivery, ` +
        `${heldByGate.EDIT_ATTACHED} delivered but not attached, ` +
        `${heldByGate.BRAND_APPROVAL} awaiting approval, ` +
        `${heldByOpenEditRequest} awaiting Ripple editors, ` +
        `${needingReschedule} cleared and awaiting a new time.`,
    );
  }

  return {
    scanned: rows.length,
    heldByGate,
    heldByOpenEditRequest,
    needingReschedule,
    notified,
  };
}
