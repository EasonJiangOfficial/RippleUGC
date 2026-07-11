import { Prisma } from "@prisma/client";

/**
 * Serialize every writer that can move a campaign's pay-cycle BOUNDARIES or
 * settle one of its payments, so they can never interleave into a double-pay.
 *
 * The parties that MUST take this lock (all keyed on the SAME campaignId):
 *  - the capture-anchored snapshot (moves target.periodEnd + next.periodStart);
 *  - auto-create (autoCreatePayCycles / ensureBrandPayCycles — mints the next
 *    cycle from the campaign's latest periodEnd);
 *  - the payout settle claim (paypal / wise — flips PENDING -> SENT, the state
 *    the capture's settled-payment gate reads).
 *
 * Under plain READ COMMITTED these run on separate connections and interleave:
 * two captures move a boundary backward; a capture sees next=null while
 * auto-create is mid-insert (overlap); a payment settles between the capture's
 * settled-count and its boundary write (double-pay). A transaction-scoped
 * Postgres advisory lock (auto-released at COMMIT/ROLLBACK) forces them to run
 * one at a time per campaign, so each one's guards read a state no peer can
 * mutate until it commits. This is the same idiom as the VA grid-slot lock
 * (lib/ultra/schedule-context.ts:196).
 *
 * MUST be the FIRST statement inside the transaction, BEFORE any read whose
 * result the writer will act on.
 *
 * Best-effort by design: a `tx` without `$executeRaw` (the lighter unit-test
 * mocks) skips the lock — on real Postgres the advisory lock is the primary
 * guard; the (campaignId, periodStart) unique index + P2002 retry remain the
 * DB-level backstop for the auto-create race.
 */
export function payCycleBoundaryLockKey(campaignId: string): string {
  return `pay-cycle-boundary:${campaignId}`;
}

// Keys we've already warned about being skipped, so a mock-heavy test run (or a
// misconfigured client) doesn't flood the logs. The signal — "the boundary lock
// was SKIPPED for this campaign" — only needs saying once per key per process.
const warnedSkippedKeys = new Set<string>();

export async function acquirePayCycleBoundaryLock(
  tx: Prisma.TransactionClient,
  campaignId: string,
): Promise<void> {
  if (typeof (tx as { $executeRaw?: unknown }).$executeRaw !== "function") {
    // Best-effort by design (see the doc comment): a `tx` without `$executeRaw`
    // (the lighter unit-test mocks) can't take the advisory lock, so we skip it.
    // But on real Postgres this lock is the PRIMARY double-pay guard — a genuine
    // client that somehow lacks `$executeRaw` would run every boundary move
    // unserialized and silently. Warn once per key so that never passes unseen,
    // while keeping the skip (unit mocks depend on it).
    const key = payCycleBoundaryLockKey(campaignId);
    if (!warnedSkippedKeys.has(key)) {
      warnedSkippedKeys.add(key);
      console.warn(
        `[pay-cycle-boundary-lock] advisory lock SKIPPED for ${key}: tx has no $executeRaw. ` +
          `On real Postgres this is the primary guard against pay-cycle double-pays; ` +
          `only unit-test mocks should ever reach this path.`,
      );
    }
    return;
  }
  await tx.$executeRaw(
    Prisma.sql`SELECT pg_advisory_xact_lock(hashtextextended(${payCycleBoundaryLockKey(
      campaignId,
    )}, 0))`,
  );
}
