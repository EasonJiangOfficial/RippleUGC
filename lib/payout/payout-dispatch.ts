/**
 * App-safe transactional-outbox dispatcher for a closed pay cycle's payout intents
 * (spec 3.2, gap G6; extended for per-creator payout rails).
 *
 * `closePayCycle` writes ONE `PayoutDispatch` row (state PENDING) PER ACTIVE LANE in
 * the SAME tx as the CLOSED commit — a single-rail close writes exactly one row
 * (unchanged), a MIXED close writes one CONNECT and one WISE_BATCH row (unique on
 * payCycleId+route) — so a committed close ALWAYS carries a durable dispatch intent
 * per lane. This module idempotently CLAIMS each row and performs its rail dispatch
 * post-commit, attempting EVERY row before reporting failure so one lane's
 * enqueue/prep failure never blocks the other lane's money. A failed row stays
 * PENDING/attempted with its `lastError`, and the worker sweeper (unit d2, via
 * {@link listPendingDispatchIds}) drains it later.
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
  /** true only when THIS call performed ≥1 rail dispatch and NO row failed. */
  dispatched: boolean;
  /**
   * The cycle's outbox state as this call leaves it:
   *   - "NONE"    → no outbox rows (a LEGACY_MANUAL close, or already swept away).
   *   - "DONE"    → every row DONE (dispatched now and/or previously — idempotent).
   *   - "CLAIMED" → ≥1 row is held by a concurrent caller/worker; none failed here.
   */
  state: PayoutDispatchState | "NONE";
}

/**
 * Thrown when ≥1 outbox row's rail dispatch failed. Carries WHICH lanes failed so
 * the caller (closePayCycle) can alert per failed lane — a lane that dispatched
 * cleanly before/despite the failure is never re-alerted or re-attempted. Thrown
 * only AFTER every row was attempted (failure isolation between lanes).
 */
export class PayoutDispatchError extends Error {
  readonly failures: ReadonlyArray<{ route: PayoutDispatchRoute; error: unknown }>;

  constructor(failures: ReadonlyArray<{ route: PayoutDispatchRoute; error: unknown }>) {
    const first = failures[0]?.error;
    super(
      `Payout dispatch failed for ${failures.map((f) => f.route).join(", ")}: ${
        first instanceof Error ? first.message : String(first)
      }`,
    );
    this.name = "PayoutDispatchError";
    this.failures = failures;
    Object.setPrototypeOf(this, PayoutDispatchError.prototype);
  }
}

/**
 * States a claim may transition FROM: a fresh PENDING row, OR a CLAIMED row a prior
 * attempt left behind (a crash/reset window between claim and terminal write). The
 * sweeper reclaims both.
 */
const CLAIMABLE_STATES: readonly PayoutDispatchState[] = ["PENDING", "CLAIMED"];

/**
 * Idempotently claim + dispatch every outbox row for `payCycleId`.
 *
 * Per row (deterministic order — CONNECT before WISE_BATCH):
 *   - already DONE → no-op (the dispatch is never repeated);
 *   - PENDING / stale-CLAIMED → CAS-claim (state → CLAIMED, attempts++), then
 *     dispatch the rail and set state → DONE on success. On dispatch failure:
 *     record `lastError`, RESET state → PENDING (re-claimable by the sweeper) with
 *     the already-incremented `attempts`, and CONTINUE to the next row — one
 *     lane's failure never blocks the other lane's dispatch.
 *
 * After every row was attempted: if any failed, throw {@link PayoutDispatchError}
 * (the caller surfaces `dispatchPending: true` + per-lane alerts); otherwise
 * return the aggregate result.
 *
 * The CAS (`updateMany` guarded on state) guarantees at most one caller wins each
 * claim; the loser sees `count: 0` and no-ops that row, so a manual retry racing
 * the worker sweeper can never double-enqueue a lane.
 */
export async function dispatchPayoutIntent(
  payCycleId: string,
): Promise<DispatchResult> {
  const rows = await prisma.payoutDispatch.findMany({
    where: { payCycleId },
    select: { id: true, route: true, state: true },
    orderBy: { route: "asc" }, // CONNECT < WISE_BATCH — deterministic lane order
  });
  if (rows.length === 0) return { dispatched: false, state: "NONE" };

  const failures: Array<{ route: PayoutDispatchRoute; error: unknown }> = [];
  let dispatchedCount = 0;
  let claimedElsewhere = false;

  for (const row of rows) {
    if (row.state === "DONE") continue;

    // CAS claim: exactly one caller wins PENDING/stale-CLAIMED → CLAIMED, attempts++.
    const claim = await prisma.payoutDispatch.updateMany({
      where: {
        id: row.id,
        state: { in: CLAIMABLE_STATES as PayoutDispatchState[] },
      },
      data: { state: "CLAIMED", attempts: { increment: 1 } },
    });
    if (claim.count === 0) {
      claimedElsewhere = true;
      continue;
    }

    try {
      if (row.route === "WISE_BATCH") {
        // Deterministic jobId dedups a double-dispatch (BullMQ swallows the second add).
        await enqueueWiseBatchPayout(payCycleId);
      } else {
        // CONNECT — the existing prep entry point (consumes the frozen close-time
        // plan scope: on a MIXED cycle prep reads railAtClose=CONNECT rows).
        // skipEnabledCheck mirrors the close-tx capture-once decision so a
        // millisecond-window toggle flip can't strand the pre-stamped rows.
        await prepareStripeConnectPayoutsForCycle(payCycleId, {
          skipEnabledCheck: true,
        });
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      // Leave the row PENDING + attempted so the sweeper retries; record the cause.
      // CONTINUE — the other lane's row must still be attempted (lane isolation).
      await prisma.payoutDispatch.update({
        where: { id: row.id },
        data: { state: "PENDING", lastError: message },
      });
      failures.push({
        route: row.route === "WISE_BATCH" ? "WISE_BATCH" : "CONNECT",
        error: err,
      });
      continue;
    }

    await prisma.payoutDispatch.update({
      where: { id: row.id },
      data: { state: "DONE", lastError: null },
    });
    dispatchedCount += 1;
  }

  if (failures.length > 0) throw new PayoutDispatchError(failures);
  if (claimedElsewhere) return { dispatched: false, state: "CLAIMED" };
  return { dispatched: dispatchedCount > 0, state: "DONE" };
}

/**
 * Every outbox row still awaiting dispatch — PENDING, or a stale CLAIMED a crashed
 * attempt left behind — oldest-first for fair draining. Consumed by the worker sweeper
 * (unit d2), which re-runs {@link dispatchPayoutIntent} per id. A cycle with two lane
 * rows both pending is returned once (the dispatcher drains every row per call).
 */
export async function listPendingDispatchIds(): Promise<string[]> {
  const rows = await prisma.payoutDispatch.findMany({
    where: { state: { in: CLAIMABLE_STATES as PayoutDispatchState[] } },
    select: { payCycleId: true },
    orderBy: { createdAt: "asc" },
  });
  return [...new Set(rows.map((r) => r.payCycleId))];
}
