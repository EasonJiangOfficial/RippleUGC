/**
 * lib/editor/request-sweep.ts — THE Q14 TIMEOUT SWEEP.
 *
 * Owner spec Q14, verbatim: "Auto-refund on timeout, both cases".
 *   - Nobody claims within the window          ⇒ cancel + refund 4 credits.
 *   - Claimed and not delivered by the deadline ⇒ ⚠️ THE **CREATOR** DECIDES
 *     (owner, 2026-08-15). This sweep waits out a grace period and only then
 *     cancels + refunds on their behalf — it no longer re-pools, and
 *     `returnedToPool` is now permanently 0. See `sweepAbandonedClaims`.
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
  EDIT_REQUEST_LATE_DECISION_GRACE_MS,
  EDIT_REQUEST_STATUS,
  refundEditRequestCredits,
} from "@/lib/editor/requests";
import {
  EDITOR_FORFEIT_REASON,
  forfeitEditorEarningInTx,
} from "@/lib/editor/earnings";
// ⚠️ `notifyCreatorRequestReturnedToPool` and `notifyEditorsRequestAvailable`
// are deliberately NOT imported any more: this sweep no longer returns a job to
// the pool, so it has nothing to announce to the pool. Both moved to
// `repoolLateEditRequest`, which is where re-pooling now happens.
import {
  notifyCreatorRequestCancelled,
  notifyEditorClaimReturned,
} from "@/lib/editor/notifications";

/** Bound each tick so a backlog cannot produce an unbounded transaction. */
export const EDIT_REQUEST_SWEEP_BATCH = 200;

export interface EditRequestSweepSummary {
  /** AVAILABLE past its claim deadline → CANCELLED + refunded. */
  readonly cancelledUnclaimed: number;
  /**
   * ⚠️ PERMANENTLY 0 SINCE 2026-08-15. Re-pooling a late job is the CREATOR's
   * choice now (`repoolLateEditRequest`), not this sweep's. The key is retained
   * so the worker's log line keeps its shape — a vanished key reads as a crash,
   * a steady 0 reads as the behaviour change it is.
   */
  readonly returnedToPool: number;
  /** CLAIMED, late, and the creator's grace expired → CANCELLED + refunded. */
  readonly cancelledAbandoned: number;
  /** Total credits actually given back this tick. */
  readonly refundedCredits: number;
  /**
   * Rows that were CANCELLED with their refund STRANDED (the cancel committed,
   * the refund did not) and that this tick gave the credits back for. Steady
   * state is 0; a non-zero value means a cancel/refund split actually broke.
   */
  readonly reclaimedRefunds: number;
  /** Rows that threw. Counted, never fatal. */
  readonly failed: number;
}

/**
 * How long a CANCELLED row must sit unrefunded before the reclaim pass touches
 * it. Every cancel path refunds within milliseconds of the flip, so anything
 * shorter would race an in-flight refund for no benefit — and while that race
 * is harmless (the ledger bound makes a double-refund impossible), losing it
 * wastes a credit-account advisory lock on every single cancellation.
 */
export const EDIT_REQUEST_REFUND_RECLAIM_DELAY_MS = 5 * 60_000;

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
  // LAST, so it can also catch a row this very tick cancelled-then-failed on
  // the next tick rather than fighting the two passes above for the same row.
  const stranded = await sweepStrandedRefunds(now);

  return {
    cancelledUnclaimed: unclaimed.cancelled,
    returnedToPool: abandoned.returned,
    cancelledAbandoned: abandoned.cancelled,
    refundedCredits:
      unclaimed.refundedCredits + abandoned.refundedCredits + stranded.refundedCredits,
    reclaimedRefunds: stranded.reclaimed,
    failed: unclaimed.failed + abandoned.failed + stranded.failed,
  };
}

/**
 * ═══ THE RECLAIM PASS — STRANDED REFUNDS ═══════════════════════════════════
 *
 * ⚠️ WHY IT EXISTS. Every cancel in this feature is TWO writes, not one: the
 * compare-and-set that flips the row to CANCELLED commits, and only THEN does
 * `refundEditRequestCredits` run. That is true in all FOUR places —
 * `sweepUnclaimedRequests` and `sweepAbandonedClaims` here, and
 * `refundLateEditRequest` / `cancelEditRequest` in lib/editor/requests.ts.
 * If the refund throws (a worker SIGTERM mid-deploy is enough), the row is
 * already CANCELLED, so NOTHING revisits it: the unclaimed pass only reads
 * `AVAILABLE`, the abandoned pass only reads `CLAIMED`, and the two HTTP paths
 * are one-shot. The creator was silently charged 4 credits for a job that never
 * happened, with no self-serve retry and no signal.
 *
 * ═══ WHY NOT JUST PUT THE REFUND IN THE CANCEL TRANSACTION ═════════════════
 * Considered and rejected. `refundCredits` takes a per-account Postgres
 * ADVISORY LOCK (`acquireCreditAccountLock`) and runs with its own
 * `CREDIT_TX_OPTIONS`; folding it in would hold that lock across the forfeit
 * write and the request-row write on every cancellation, and `cancelEditRequest`
 * has no transaction to fold it into at all. It would also close the window in
 * only the paths that were rewritten, which is cause #5 — one thing done in two
 * places with different rules. This pass covers all four with one rule, and is
 * the ONLY thing that can rescue rows already stranded in production.
 *
 * ═══ IT CANNOT DOUBLE-REFUND ═══════════════════════════════════════════════
 *   1. The predicate is `refundedAt IS NULL`, and a successful refund stamps it.
 *   2. `refundEditRequestCredits` is idempotent three ways regardless — the
 *      per-reference LEDGER bound means a re-run of an already-refunded row
 *      returns 0, whatever this predicate believes.
 *   3. `creditsCharged > 0` excludes non-metered creators, who are never
 *      stamped (there was no charge) and would otherwise be re-read forever.
 * A second run over the same row is therefore a no-op, twice over.
 */
/**
 * `EditRequest.cancelReason` is a plain `String?` column, so it is narrowed
 * here rather than trusted. An unrecognised value falls back to the notify's
 * own default instead of widening the notification's cause type.
 */
function cancelledCause(
  raw: string | null,
): (typeof EDIT_REQUEST_CANCEL_REASON)[keyof typeof EDIT_REQUEST_CANCEL_REASON] {
  return raw === EDIT_REQUEST_CANCEL_REASON.CREATOR ||
    raw === EDIT_REQUEST_CANCEL_REASON.DELIVERY_TIMEOUT
    ? raw
    : EDIT_REQUEST_CANCEL_REASON.CLAIM_TIMEOUT;
}

async function sweepStrandedRefunds(
  now: Date,
): Promise<{ reclaimed: number; refundedCredits: number; failed: number }> {
  const cutoff = new Date(now.getTime() - EDIT_REQUEST_REFUND_RECLAIM_DELAY_MS);

  const stranded = await prisma.editRequest.findMany({
    where: {
      status: EDIT_REQUEST_STATUS.CANCELLED,
      // AUDIT MIRROR, but the RIGHT one to filter on: 0 means the creator was
      // never credit-metered, so there is nothing to give back and nothing to
      // stamp. Without this the pass would re-read those rows every tick.
      creditsCharged: { gt: 0 },
      refundedAt: null,
      cancelledAt: { lte: cutoff },
      // ⚠️ LOAD-BEARING, AND THE ONLY ONE OF THE THREE SWEEPS THAT NEEDS IT.
      // CANCELLED is a TERMINAL status, so it does NOT block an account delete
      // (lib/user-delete.ts) — a detached row (creator gone, `onDelete:
      // SetNull`) can legitimately sit here with credits still unsettled. There
      // is nobody to refund: the creator's CreditAccount cascaded away with
      // them. Excluding it in SQL rather than skipping it in the loop matters,
      // because `take: EDIT_REQUEST_SWEEP_BATCH` bounds this read — a row that
      // can never settle would otherwise occupy a slot in every tick forever
      // and crowd out refunds that CAN be paid.
      creatorUserId: { not: null },
    },
    select: { id: true, creatorUserId: true, cancelReason: true },
    orderBy: { cancelledAt: "asc" },
    take: EDIT_REQUEST_SWEEP_BATCH,
  });

  let reclaimed = 0;
  let refundedCredits = 0;
  let failed = 0;

  for (const row of stranded) {
    // Excluded in SQL above; this is the type narrowing, not a second policy.
    if (!row.creatorUserId) continue;
    try {
      const credits = await refundEditRequestCredits(row.id, row.creatorUserId);
      // 0 ⇒ the ledger says this was already settled and the call has just
      // stamped `refundedAt` to say so. Nothing was reclaimed and — crucially —
      // the creator must NOT be told about a refund a second time.
      if (credits <= 0) continue;
      reclaimed += 1;
      refundedCredits += credits;
      // The original cancel path threw BEFORE its notify, so this is the first
      // and only time the creator hears about it. The cause is read off the row
      // rather than re-derived, so the copy matches the badge they can see.
      await notifyCreatorRequestCancelled(
        row.id,
        row.creatorUserId,
        credits,
        cancelledCause(row.cancelReason),
      ).catch(() => undefined);
    } catch {
      failed += 1;
    }
  }

  return { reclaimed, refundedCredits, failed };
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
    // UNREACHABLE: AVAILABLE is an OUTSTANDING status, so lib/user-delete.ts
    // refuses the account delete that would detach this row. Narrowing rather
    // than asserting, so that if the delete guard is ever relaxed this sweep
    // skips the row instead of refunding a null user.
    if (!row.creatorUserId) continue;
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
 * Q14 TIMER 2 — claimed, then not delivered by the deadline.
 *
 * ═══ ⚠️ THIS PASS NO LONGER RE-POOLS, AND THAT IS THE 2026-08-15 REVERSAL ══
 * It used to decide for the creator: re-pool once (`reclaimCount <
 * EDIT_REQUEST_MAX_RECLAIMS`, now a retired constant), then cancel + refund on
 * the second miss. The
 * owner has taken that decision away from it — *past the deadline the CREATOR
 * chooses*, refund or re-pool (`repoolLateEditRequest` /
 * `refundLateEditRequest` in lib/editor/requests.ts).
 *
 * So this pass is now the BACKSTOP for the one case that decision leaves open:
 * a creator who never chooses at all. Without it a late job would sit CLAIMED
 * forever — paying nobody (the work is not coming), blocking the request behind
 * a decision no one is going to make, and holding one of the editor's six
 * concurrency slots against a job they have already abandoned.
 *
 * ═══ IT WAITS. IT DOES NOT ACT AT THE DEADLINE ═════════════════════════════
 * Nothing happens until `deliveryDeadlineAt + EDIT_REQUEST_LATE_DECISION_GRACE_MS`.
 * Acting the instant the clock ticks over would take the creator's choice away
 * in the same breath as granting it. Inside the grace this sweep sees the row
 * and deliberately leaves it alone.
 *
 * ═══ AND IT PICKS THE SAFE HALF ════════════════════════════════════════════
 * On expiry it does what `refundLateEditRequest` does — CANCEL + REFUND, and
 * forfeit the editor with `LATE_AUTO_REFUND`. Refund rather than re-pool because
 * it is the only outcome that cannot leave a creator paying for a job they may
 * no longer want: a silent re-pool keeps their credits spent and starts another
 * clock they also did not ask for.
 *
 * ⚠️ `forfeitedByUserId` IS NULL HERE. Nobody acted. Recording the creator as
 * the actor would be a lie about the one case defined by their inaction, and
 * "the platform did this" is exactly what an editor querying the loss needs to
 * be told.
 */
async function sweepAbandonedClaims(
  now: Date,
): Promise<{ returned: number; cancelled: number; refundedCredits: number; failed: number }> {
  // The grace, expressed as a deadline cutoff so the database does the filtering
  // and the sweep never loads a row it is not going to act on.
  const graceCutoff = new Date(now.getTime() - EDIT_REQUEST_LATE_DECISION_GRACE_MS);

  const due = await prisma.editRequest.findMany({
    where: {
      status: EDIT_REQUEST_STATUS.CLAIMED,
      // ⚠️ NOT `lte: now`. A job whose deadline passed within the grace belongs
      // to the CREATOR to decide about, and this pass must not touch it.
      deliveryDeadlineAt: { lte: graceCutoff },
    },
    select: {
      id: true,
      creatorUserId: true,
      title: true,
      caption: true,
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

  // Retained in the summary and always 0 now. Kept rather than removed from the
  // shape because worker/index.ts logs this object and an absent key reads as a
  // crash; a permanent 0 reads as "this sweep stopped re-pooling", which is the
  // truth. `sweepEditRequestTimeouts`'s docblock says the same.
  const returned = 0;
  let cancelled = 0;
  let refundedCredits = 0;
  let failed = 0;

  for (const row of due) {
    // UNREACHABLE for the same reason as the unclaimed sweep above: CLAIMED is
    // an OUTSTANDING status and blocks the account delete. Narrowed, not asserted.
    if (!row.creatorUserId) continue;
    try {
      // ⚠️ THE FLIP AND THE FORFEIT COMMIT TOGETHER. A crash between them would
      // leave a CANCELLED job whose editor still holds live, withdrawable pay
      // for work that was never delivered — and the sweep, being idempotent by
      // CAS, would never revisit the row to finish the job.
      const outcome = await prisma.$transaction(async (tx) => {
        const flip = await tx.editRequest.updateMany({
          where: {
            id: row.id,
            status: EDIT_REQUEST_STATUS.CLAIMED,
            editorUserId: row.editorUserId,
            deliveryDeadlineAt: { lte: graceCutoff },
          },
          data: {
            status: EDIT_REQUEST_STATUS.CANCELLED,
            cancelledAt: now,
            cancelReason: EDIT_REQUEST_CANCEL_REASON.DELIVERY_TIMEOUT,
            deliveryDeadlineAt: null,
            // editorUserId is deliberately RETAINED: it records who abandoned
            // the job. The DB CHECK permits an editor on a CANCELLED row for
            // exactly this reason.
          },
        });
        // Another tick, a delivery, or the creator's own choice got there first.
        if (flip.count === 0) return { flipped: false };

        await forfeitEditorEarningInTx(tx, {
          editRequestId: row.id,
          reason: EDITOR_FORFEIT_REASON.LATE_AUTO_REFUND,
          // NOBODY acted. See the docblock.
          actorUserId: null,
          now,
        });
        return { flipped: true };
      });
      if (!outcome.flipped) continue;

      cancelled += 1;
      const credits = await refundEditRequestCredits(row.id, row.creatorUserId);
      refundedCredits += credits;
      // Q14 OUTCOME 2 — "an editor claimed it and never delivered". Different
      // cause, different copy, different creator-facing badge. The creator sees
      // the SAME state whether they pressed the button or let the grace run out,
      // because `refundLateEditRequest` writes the same `cancelReason`.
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
