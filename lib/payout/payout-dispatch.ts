/**
 * App-safe transactional-outbox dispatcher for a closed pay cycle's payout intent
 * (spec 3.2, gap G6).
 *
 * `closePayCycle` writes exactly ONE `PayoutDispatch` row (state PENDING) in the SAME
 * tx as the CLOSED commit, so a committed close ALWAYS carries a durable dispatch
 * intent. This module idempotently CLAIMS that row and performs the rail dispatch
 * post-commit. An enqueue/prep failure therefore never leaves a committed close
 * answered by a generic 500 — the row stays PENDING/attempted with its `lastError`,
 * and the worker sweeper (unit d2, via {@link listPendingDispatchIds}) drains it later.
 *
 * NO `worker/**` imports: `enqueueWiseBatchPayout` (wise-batch-queue) and
 * `prepareStripeConnectPayoutsForCycle` (connect-payouts-worker) are BOTH already
 * imported by the Next.js app (pay-cycle-service), so both are app-safe leaves.
 */
import { prisma } from "@/lib/prisma";
import { enqueueWiseBatchPayout } from "@/lib/payout/wise-batch-queue";
import { prepareStripeConnectPayoutsForCycle } from "@/lib/stripe/connect-payouts-worker";

/** Outbox routes that actually dispatch. LEGACY_MANUAL never gets a row. */
export type PayoutDispatchRoute = "CONNECT" | "WISE_BATCH";

/** Mirrors the `PayoutDispatchState` enum (kept as a string union so this app-safe
 *  leaf never imports a Prisma enum runtime value). */
export type PayoutDispatchState = "PENDING" | "CLAIMED" | "DONE" | "FAILED";

export interface DispatchResult {
  /** true only when THIS call performed the rail dispatch and marked the row DONE. */
  dispatched: boolean;
  /**
   * The row's state as this call leaves it:
   *   - "NONE"    → no outbox row (a LEGACY_MANUAL close, or already swept away).
   *   - "DONE"    → dispatched now, or a no-op on an already-DONE row (idempotent).
   *   - "CLAIMED" → a concurrent caller/worker holds the claim; this call no-oped.
   */
  state: PayoutDispatchState | "NONE";
}

/**
 * States a claim may transition FROM: a fresh PENDING row, OR a CLAIMED row a prior
 * attempt left behind (a crash/reset window between claim and terminal write). The
 * sweeper reclaims both.
 */
const CLAIMABLE_STATES: readonly PayoutDispatchState[] = ["PENDING", "CLAIMED"];

/**
 * Idempotently claim + dispatch the outbox row for `payCycleId`.
 *
 *   - no row (LEGACY_MANUAL, or already terminal-and-swept) → no-op `{ state: "NONE" }`.
 *   - row already DONE → no-op `{ state: "DONE" }` (a second call after success does
 *     nothing — the dispatch is never repeated).
 *   - PENDING / stale-CLAIMED row → CAS-claim (state → CLAIMED, attempts++), then
 *     dispatch the rail and set state → DONE on success. On dispatch failure: record
 *     `lastError`, RESET state → PENDING (re-claimable by the sweeper) with the
 *     already-incremented `attempts`, and RE-THROW so the caller surfaces
 *     `dispatchPending: true`.
 *
 * The CAS (`updateMany` guarded on state) guarantees at most one caller wins the claim;
 * the loser sees `count: 0` and no-ops, so a manual retry racing the worker sweeper can
 * never double-enqueue.
 */
export async function dispatchPayoutIntent(
  payCycleId: string,
): Promise<DispatchResult> {
  const row = await prisma.payoutDispatch.findUnique({
    where: { payCycleId },
    select: { id: true, route: true, state: true },
  });
  if (!row) return { dispatched: false, state: "NONE" };
  if (row.state === "DONE") return { dispatched: false, state: "DONE" };

  // CAS claim: exactly one caller wins PENDING/stale-CLAIMED → CLAIMED, attempts++.
  const claim = await prisma.payoutDispatch.updateMany({
    where: { id: row.id, state: { in: CLAIMABLE_STATES as PayoutDispatchState[] } },
    data: { state: "CLAIMED", attempts: { increment: 1 } },
  });
  if (claim.count === 0) return { dispatched: false, state: "CLAIMED" };

  try {
    if (row.route === "WISE_BATCH") {
      // Deterministic jobId dedups a double-dispatch (BullMQ swallows the second add).
      await enqueueWiseBatchPayout(payCycleId);
    } else {
      // CONNECT — the existing prep entry point (unit d2 makes prep consume the frozen
      // immutable plan verbatim). skipEnabledCheck mirrors the close-tx capture-once
      // decision so a millisecond-window toggle flip can't strand the pre-stamped rows.
      await prepareStripeConnectPayoutsForCycle(payCycleId, {
        skipEnabledCheck: true,
      });
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    // Leave the row PENDING + attempted so the sweeper retries; record the cause.
    await prisma.payoutDispatch.update({
      where: { id: row.id },
      data: { state: "PENDING", lastError: message },
    });
    throw err;
  }

  await prisma.payoutDispatch.update({
    where: { id: row.id },
    data: { state: "DONE", lastError: null },
  });
  return { dispatched: true, state: "DONE" };
}

/**
 * Every outbox row still awaiting dispatch — PENDING, or a stale CLAIMED a crashed
 * attempt left behind — oldest-first for fair draining. Consumed by the worker sweeper
 * (unit d2), which re-runs {@link dispatchPayoutIntent} per id.
 */
export async function listPendingDispatchIds(): Promise<string[]> {
  const rows = await prisma.payoutDispatch.findMany({
    where: { state: { in: CLAIMABLE_STATES as PayoutDispatchState[] } },
    select: { payCycleId: true },
    orderBy: { createdAt: "asc" },
  });
  return rows.map((r) => r.payCycleId);
}
