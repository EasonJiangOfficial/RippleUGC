/**
 * lib/editor/request-sweep.ts — THE Q14 TIMEOUT SWEEP.
 *
 * Owner spec Q14, verbatim: "Auto-refund on timeout, both cases".
 *   - Nobody claims within the window          ⇒ cancel + refund 4 credits.
 *   - Claimed then abandoned past the deadline ⇒ RETURN TO THE POOL FIRST, and
 *     only if it goes stale AGAIN ⇒ cancel + refund.
 *
 * ═══ WHY THIS IS NEW BEHAVIOUR AND NOT A CONFIG CHANGE ═════════════════════
 * The pre-existing EditTask pool has **NO editor-initiated unclaim or release
 * path at all** — the only exits from CLAIMED are submit, void, the editor losing
 * their seat, or the editor's account being deleted. The 6h stale sweep
 * (lib/editor/stale-nudge.ts) only NOTIFIES; it never reclaims. So the
 * abandoned-job hole Q14 closes is real, not hypothetical, and every transition
 * here had to be built.
 *
 * ═══ EVERY TRANSITION IS A CAS, BECAUSE THE SWEEP CAN OVERLAP ITSELF ═══════
 * A cron tick can start while the previous one is still running (a slow refund, a
 * redeployed worker, two workers). So the sweep NEVER reads-then-writes: each
 * row is transitioned by an `updateMany` guarded on the full expected prior
 * state, and only the tick that matches 1 row proceeds to refund. A second tick
 * matches 0 rows and skips — the same discipline as the claim itself.
 *
 * ═══ REFUNDS ARE IDEMPOTENT THREE WAYS ═════════════════════════════════════
 * The sweep WILL retry, so `refundEditRequestCredits` (lib/editor/requests.ts)
 * is used rather than any hand-rolled give-back:
 *   1. a stable `idempotencyKey` (@unique on the ledger) catches an exact replay;
 *   2. `refundCredits`' PER-REFERENCE BOUND (Σ REFUND ≤ Σ |DEBIT| for the same
 *      reference, computed from the ledger) holds even against a re-derived key —
 *      which is the realistic worker failure, not the exact replay;
 *   3. a creator who was never charged yields the typed `NOTHING_TO_REFUND`,
 *      which is a normal outcome and never throws.
 * The CAS above adds a fourth layer: only one tick ever reaches the refund at all.
 *
 * ═══ FAIL-SOFT PER ROW ═════════════════════════════════════════════════════
 * One poisoned row must never stall the whole sweep (that pattern has bitten this
 * repo before). Each row is handled independently and its failure is counted and
 * reported, not thrown.
 *
 * lib-only + WORKER-SAFE: Prisma only (via lib/editor/requests.ts and
 * lib/credits, both worker-safe). Registered from worker/index.ts's cron.
 */
import { prisma } from "@/lib/prisma";
import {
  EDIT_REQUEST_CANCEL_REASON,
  EDIT_REQUEST_CLAIM_WINDOW_MS,
  EDIT_REQUEST_MAX_RECLAIMS,
  EDIT_REQUEST_STATUS,
  refundEditRequestCredits,
} from "@/lib/editor/requests";
import {
  notifyCreatorRequestCancelled,
  notifyCreatorRequestReturnedToPool,
  notifyEditorClaimReturned,
  notifyEditorsRequestAvailable,
} from "@/lib/editor/notifications";

/** Bound each tick so a backlog cannot produce an unbounded transaction. */
export const EDIT_REQUEST_SWEEP_BATCH = 200;

export interface EditRequestSweepSummary {
  /** AVAILABLE past its claim deadline → CANCELLED + refunded. */
  readonly cancelledUnclaimed: number;
  /** CLAIMED past its delivery deadline → returned to the pool (2nd chance). */
  readonly returnedToPool: number;
  /** CLAIMED past its deadline with no chances left → CANCELLED + refunded. */
  readonly cancelledAbandoned: number;
  /** Total credits actually given back this tick. */
  readonly refundedCredits: number;
  /** Rows that threw. Counted, never fatal. */
  readonly failed: number;
}

/**
 * Run one sweep tick. Safe to call concurrently with itself.
 *
 * ORDER MATTERS: the abandoned-job pass runs BEFORE the unclaimed pass, so a
 * request returned to the pool in this very tick gets its full fresh claim window
 * rather than being cancelled microseconds later by the unclaimed pass (its new
 * `claimDeadlineAt` is now + the window, so it would not match anyway — but
 * depending on that ordering accident would be fragile).
 */
export async function sweepEditRequestTimeouts(
  now: Date = new Date(),
): Promise<EditRequestSweepSummary> {
  const abandoned = await sweepAbandonedClaims(now);
  const unclaimed = await sweepUnclaimedRequests(now);

  return {
    cancelledUnclaimed: unclaimed.cancelled,
    returnedToPool: abandoned.returned,
    cancelledAbandoned: abandoned.cancelled,
    refundedCredits: unclaimed.refundedCredits + abandoned.refundedCredits,
    failed: unclaimed.failed + abandoned.failed,
  };
}

/**
 * Q14 TIMER 1 — nobody claimed it inside the window ⇒ cancel + auto-refund.
 */
async function sweepUnclaimedRequests(
  now: Date,
): Promise<{ cancelled: number; refundedCredits: number; failed: number }> {
  const due = await prisma.editRequest.findMany({
    where: {
      status: EDIT_REQUEST_STATUS.AVAILABLE,
      claimDeadlineAt: { lte: now },
    },
    select: { id: true, creatorUserId: true },
    orderBy: { claimDeadlineAt: "asc" },
    take: EDIT_REQUEST_SWEEP_BATCH,
  });

  let cancelled = 0;
  let refundedCredits = 0;
  let failed = 0;

  for (const row of due) {
    try {
      // CAS: only the tick that actually flips the row proceeds to refund.
      const flip = await prisma.editRequest.updateMany({
        where: {
          id: row.id,
          status: EDIT_REQUEST_STATUS.AVAILABLE,
          editorUserId: null,
          claimDeadlineAt: { lte: now },
        },
        data: {
          status: EDIT_REQUEST_STATUS.CANCELLED,
          cancelledAt: now,
          cancelReason: EDIT_REQUEST_CANCEL_REASON.CLAIM_TIMEOUT,
          deliveryDeadlineAt: null,
        },
      });
      if (flip.count === 0) continue; // another tick got it.

      cancelled += 1;
      const credits = await refundEditRequestCredits(row.id, row.creatorUserId);
      refundedCredits += credits;
      // Q14 OUTCOME 1 — "nobody claimed it". The cause is passed explicitly so
      // the creator's inbox message names WHICH timeout happened; the two
      // outcomes are different stories and must not collapse into one.
      await notifyCreatorRequestCancelled(
        row.id,
        row.creatorUserId,
        credits,
        EDIT_REQUEST_CANCEL_REASON.CLAIM_TIMEOUT,
      ).catch(() => undefined);
    } catch {
      failed += 1;
    }
  }

  return { cancelled, refundedCredits, failed };
}

/**
 * Q14 TIMER 2 — claimed, then abandoned past the delivery deadline.
 *
 * ⚠️ RETURN TO THE POOL **FIRST**. Q14 is explicit about the order, and it is the
 * right order: another editor may still deliver the work the creator already paid
 * for, so cancelling immediately would destroy recoverable value. Only a request
 * that has already had its second chance (`reclaimCount >= MAX`) is cancelled.
 *
 * On return-to-pool the claim timer is RESET (`claimDeadlineAt = now + window`)
 * so timer 1 governs the re-offered request. That is what makes "if it STILL
 * goes stale, cancel + refund" happen automatically: nobody re-claims it, timer 1
 * fires, and the unclaimed pass cancels and refunds it.
 */
async function sweepAbandonedClaims(
  now: Date,
): Promise<{ returned: number; cancelled: number; refundedCredits: number; failed: number }> {
  const due = await prisma.editRequest.findMany({
    where: {
      status: EDIT_REQUEST_STATUS.CLAIMED,
      deliveryDeadlineAt: { lte: now },
    },
    select: {
      id: true,
      creatorUserId: true,
      brandId: true,
      title: true,
      caption: true,
      reclaimCount: true,
      editorUserId: true,
      // The deadline we are about to spend. It is the ONLY value that makes the
      // editor-facing "your claim expired" message unique per claim-and-lose
      // cycle — the same editor can claim, lose, re-claim and lose the same
      // request, and both events must be delivered rather than deduped into one.
      deliveryDeadlineAt: true,
    },
    orderBy: { deliveryDeadlineAt: "asc" },
    take: EDIT_REQUEST_SWEEP_BATCH,
  });

  let returned = 0;
  let cancelled = 0;
  let refundedCredits = 0;
  let failed = 0;

  for (const row of due) {
    try {
      const outOfChances = row.reclaimCount >= EDIT_REQUEST_MAX_RECLAIMS;

      if (!outOfChances) {
        // ── RETURN TO THE POOL (Q14: "returns to the pool first"). ──────────
        // CAS includes reclaimCount so two concurrent ticks cannot both
        // increment it, and includes editorUserId so the row we release is the
        // one we read.
        const release = await prisma.editRequest.updateMany({
          where: {
            id: row.id,
            status: EDIT_REQUEST_STATUS.CLAIMED,
            editorUserId: row.editorUserId,
            reclaimCount: row.reclaimCount,
            deliveryDeadlineAt: { lte: now },
          },
          data: {
            status: EDIT_REQUEST_STATUS.AVAILABLE,
            editorUserId: null,
            claimedAt: null,
            deliveryDeadlineAt: null,
            reclaimCount: row.reclaimCount + 1,
            // Fresh claim window — timer 1 now governs the re-offered request,
            // and is what will eventually cancel + refund it if it stays unclaimed.
            claimDeadlineAt: new Date(now.getTime() + EDIT_REQUEST_CLAIM_WINDOW_MS),
          },
        });
        if (release.count === 0) continue;

        returned += 1;
        // Re-offer it to the pool (Q12.4 fan-out).
        await notifyEditorsRequestAvailable(
          row.id,
          row.brandId,
          row.title || row.caption || "Edit request re-opened",
        ).catch(() => {});
        // Owner decision 2026-08-03: the CREATOR must also be told their job
        // went back to the pool — the editor-only notify above tells the
        // marketplace it's re-open, but says nothing to the person who paid
        // for it. Best-effort, same as every notification in this sweep: a
        // failed notify must never re-run (or undo) the state transition above.
        await notifyCreatorRequestReturnedToPool(row.id, row.creatorUserId).catch(
          () => {},
        );
        // ⚠️ AND THE EDITOR WHOSE JOB IT WAS. Until this, the sweep told the
        // creator and re-offered the work to the whole pool, and the person who
        // actually lost the claim was told NOTHING — the row simply vanished
        // from "Your active jobs" between two page loads. With the 6-job cap in
        // force that silence is worse still: losing a claim CHANGES their
        // capacity, and an unexplained slot opening is what makes a limit feel
        // arbitrary. Best-effort like every notify in this sweep.
        if (row.editorUserId) {
          await notifyEditorClaimReturned(
            row.id,
            row.editorUserId,
            row.title || row.caption || "an edit request",
            {
              cancelled: false,
              reclaimStamp: row.deliveryDeadlineAt?.getTime() ?? 0,
            },
          ).catch(() => {});
        }
        continue;
      }

      // ── OUT OF CHANCES ⇒ cancel + auto-refund. ─────────────────────────
      const flip = await prisma.editRequest.updateMany({
        where: {
          id: row.id,
          status: EDIT_REQUEST_STATUS.CLAIMED,
          editorUserId: row.editorUserId,
          deliveryDeadlineAt: { lte: now },
        },
        data: {
          status: EDIT_REQUEST_STATUS.CANCELLED,
          cancelledAt: now,
          cancelReason: EDIT_REQUEST_CANCEL_REASON.DELIVERY_TIMEOUT,
          deliveryDeadlineAt: null,
          // editorUserId is deliberately RETAINED: it records who abandoned the
          // job. The DB CHECK permits an editor on a CANCELLED row for exactly
          // this reason.
        },
      });
      if (flip.count === 0) continue;

      cancelled += 1;
      const credits = await refundEditRequestCredits(row.id, row.creatorUserId);
      refundedCredits += credits;
      // Q14 OUTCOME 2 — "an editor claimed it and never delivered". Different
      // cause, different copy, different creator-facing badge.
      await notifyCreatorRequestCancelled(
        row.id,
        row.creatorUserId,
        credits,
        EDIT_REQUEST_CANCEL_REASON.DELIVERY_TIMEOUT,
      ).catch(() => undefined);
      // The editor half of the SAME event, with the `cancelled` copy: this one
      // is not coming back, so "you can claim it again" would be false.
      if (row.editorUserId) {
        await notifyEditorClaimReturned(
          row.id,
          row.editorUserId,
          row.title || row.caption || "an edit request",
          {
            cancelled: true,
            reclaimStamp: row.deliveryDeadlineAt?.getTime() ?? 0,
          },
        ).catch(() => {});
      }
    } catch {
      failed += 1;
    }
  }

  return { returned, cancelled, refundedCredits, failed };
}
