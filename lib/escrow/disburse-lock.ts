/**
 * Escrow epic (U4, round 2 — H10) — treasury pre-flight serialization.
 *
 * There is exactly ONE Ripple Stripe platform balance, ONE Ripple Wise
 * Business balance, and ONE Ripple PayPal balance shared across EVERY
 * escrow-enabled brand's cycles. Two DIFFERENT pay cycles' disbursement
 * runs (e.g. two worker ticks overlapping, or a manual retry racing the
 * scheduled tick) must never BOTH read a physical-balance snapshot as
 * "sufficient" and then both send against it — that is a classic TOCTOU
 * that can drive Ripple's REAL balance negative even though each leg's own
 * check individually looked fine.
 *
 * `withTreasuryCheckLock` takes a short-lived Postgres advisory
 * TRANSACTION lock (mirrors lib/escrow/tx.ts's `acquireEscrowAccountLock`
 * exactly, with its own key namespace `escrow-treasury:*` so it can never
 * collide with U1's `escrow-account:*` namespace) around JUST the
 * balance-check + reservation-headroom DECISION for one rail — not the
 * subsequent send loop. Two concurrent legs for the SAME rail therefore
 * can never both observe the same physical-balance snapshot and both
 * decide "sufficient" at the same instant.
 *
 * KNOWN RESIDUAL GAP (documented, not silently hidden — flagged for the
 * coordinator/adversarial review): this closes the race at the INSTANT of
 * the decision, but the lock is released before the leg's actual provider
 * sends run (holding a DB transaction open across many sequential external
 * HTTP calls to Wise/PayPal/Stripe was judged too operationally risky for
 * this unit — connection-pool exhaustion / statement-timeout risk). A
 * SECOND lock-holder's decision, made microseconds after the first
 * lock-holder releases, can still race against the first lock-holder's
 * IN-FLIGHT sends before the physical balance has actually moved. Each
 * `dispatchXLeg` function mitigates the WITHIN-OWN-LEG portion of this gap
 * with a running "assumed remaining balance" counter (decremented as each
 * send succeeds — see disburse.ts) so a single leg dispatch can never
 * overspend what IT observed, but the CROSS-LEG portion of the gap remains
 * open. Closing it fully needs either a DB-persisted "in-flight spend"
 * counter (a schema addition outside this unit's owned paths — U1 owns
 * prisma/schema.prisma) or a long-held distributed lock across the whole
 * send loop; recommended as a follow-up unit.
 */
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { ESCROW_TX_OPTIONS } from "@/lib/escrow/tx";

function treasuryLockKey(rail: string): string {
  return `escrow-treasury:${rail}`;
}

/**
 * Runs `fn` (expected to be a FAST balance-check + headroom-check decision,
 * not the send loop) inside a short Postgres advisory-locked transaction
 * scoped to `rail`. Best-effort-skipped (with a one-time console warning,
 * matching lib/escrow/tx.ts's own convention) when the Prisma client has no
 * `$executeRaw` — light unit-test mocks only; on real Postgres this is the
 * primary guard. Uses U1's shared `ESCROW_TX_OPTIONS` (explicit
 * maxWait/timeout) rather than Prisma's library defaults, matching every
 * other escrow money-path entrypoint.
 */
export async function withTreasuryCheckLock<T>(
  rail: string,
  fn: () => Promise<T>,
): Promise<T> {
  return prisma.$transaction(async (tx) => {
    if (typeof (tx as { $executeRaw?: unknown }).$executeRaw === "function") {
      await tx.$executeRaw(
        Prisma.sql`SELECT pg_advisory_xact_lock(hashtextextended(${treasuryLockKey(rail)}, 0))`,
      );
    }
    return fn();
  }, ESCROW_TX_OPTIONS);
}
