import { Prisma } from "@prisma/client";

/**
 * Per-brand Wise SPEND serialization (spec 3.3, gap G5).
 *
 * `concurrency:1` on the wise-batch queue is per-PROCESS, not a global guarantee:
 * the default `WORKER_ROLES` registers housekeeping on every full worker, so two
 * cycles for one brand — or a manual "Pay Now" racing an automatic batch — can each
 * pass ONE balance snapshot and both commit to spend, half-draining a cycle and
 * violating all-or-nothing. A transaction-scoped Postgres advisory lock keyed on the
 * brandId forces every Wise SPEND DECISION for a brand to run one at a time across
 * processes, so each writer's balance/`WiseSpendReservation` read reflects a state no
 * peer can mutate until it commits.
 *
 * This is the SAME idiom as `lib/pay-cycle-boundary-lock.ts` (pg_advisory_xact_lock
 * inside a txn, auto-released at COMMIT/ROLLBACK). Both the automatic batch worker
 * (`lib/payout/wise-batch.ts`) and the manual Pay-Now route take THIS lock — keyed on
 * the SAME brandId — around their reservation decision. Following the O-7d design
 * (`lib/pay-cycle-boundary-lock.ts:70-104`), the lock wraps only the SHORT reservation
 * critical section (preflight-vs-ledger compare + reservation write); it is NEVER held
 * across the per-row transfer sends, so no DB connection is pinned across the Wise HTTP
 * calls. Cross-process serialization of the actual spend is carried by the DURABLE
 * `WiseSpendReservation` ledger written under this lock, not by holding the lock.
 *
 * MUST be the FIRST statement inside the transaction, BEFORE the reservation read the
 * writer will act on.
 */
export function wiseBrandSpendLockKey(brandId: string): string {
  return `wise-brand-spend:${brandId}`;
}

// Keys we've already warned about being skipped, so a mock-heavy test run (or a
// misconfigured client) doesn't flood the logs — one line per key per process.
const warnedSkippedKeys = new Set<string>();

export async function acquireWiseBrandSpendLock(
  tx: Prisma.TransactionClient,
  brandId: string,
): Promise<void> {
  if (typeof (tx as { $executeRaw?: unknown }).$executeRaw !== "function") {
    // Best-effort by design (see `lib/pay-cycle-boundary-lock.ts`): a `tx` without
    // `$executeRaw` (the lighter unit-test mocks) can't take the advisory lock, so we
    // skip it. On real Postgres this lock is the PRIMARY cross-process guard against a
    // partial Wise spend, so warn once per key so a genuine client that somehow lacks
    // `$executeRaw` never runs unserialized and silently.
    const key = wiseBrandSpendLockKey(brandId);
    if (!warnedSkippedKeys.has(key)) {
      warnedSkippedKeys.add(key);
      console.warn(
        `[wise-brand-lock] advisory lock SKIPPED for ${key}: tx has no $executeRaw. ` +
          `On real Postgres this is the primary guard against a partial per-brand Wise ` +
          `spend; only unit-test mocks should ever reach this path.`,
      );
    }
    return;
  }
  await tx.$executeRaw(
    Prisma.sql`SELECT pg_advisory_xact_lock(hashtextextended(${wiseBrandSpendLockKey(
      brandId,
    )}, 0))`,
  );
}
