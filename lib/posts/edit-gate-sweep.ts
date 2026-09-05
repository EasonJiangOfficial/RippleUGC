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
  hasOpenPaidEditRequest,
  OPEN_PAID_EDIT_REQUEST_WHERE,
} from "@/lib/posts/editor-hold";
import { NOT_HANDED_OFF_WHERE } from "@/lib/scheduling/destination";
import {
  EDIT_GATED_WHERE,
  EDIT_GATE_POST_SELECT,
  EDIT_GATE_REQUEST_SELECT,
  EDIT_GATE_STALE_GRACE_MS,
  evaluateEditGates,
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
      plannedEditRequests: { select: EDIT_GATE_REQUEST_SELECT },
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
    const verdict = evaluateEditGates(row, row.plannedEditRequests ?? [], {
      now,
    });
    // Not an auto-edit row — but the OR arm above also selects POOL rows,
    // whose hold lives in lib/posts/editor-hold.ts (reason 3), not here. And a
    // row whose last live request was cancelled between the read and here is
    // simply not our business any more, on either arm.
    if (!verdict.applies) {
      if (hasOpenPaidEditRequest(row)) {
        heldByOpenEditRequest += 1;
        if (await notifyCreatorPostHeldByOpenEditRequest(row.id, row.userId)) {
          notified += 1;
        }
      }
      continue;
    }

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

  // A row carrying BOTH an autoEdit request and an open pool request took the
  // GATE branch above and got G1's message. That is correct: one hold, one
  // message, and "Waiting on the editor" is true of both rails.
  const heldTotal =
    heldByGate.EDIT_DELIVERED +
    heldByGate.EDIT_ATTACHED +
    heldByGate.BRAND_APPROVAL +
    heldByOpenEditRequest;
  if (heldTotal > 0 || needingReschedule > 0) {
    console.log(
      `[edit-gate-sweep] ${rows.length} overdue auto-edit post(s): ` +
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
