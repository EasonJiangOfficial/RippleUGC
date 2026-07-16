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

/**
 * Fix-round I (I-4): a per-FUNDING transaction-scoped advisory lock that serialises the
 * two operations that must never interleave on the SAME PayCycleFunding:
 *   - the Connect transfer send (reads funding FUNDS_AVAILABLE → claims a transfer
 *     PROCESSING → calls Stripe transfers.create), and
 *   - the refund halt (charge.refunded → flips funding REFUNDED + halts UNSENT transfers).
 *
 * Without it there is a TOCTOU: the transfer job re-reads the funding, claims a row
 * PROCESSING, then calls Stripe — and a refund committing in that window flips the funding
 * REFUNDED and halts only PENDING/INELIGIBLE rows (NOT the PROCESSING one), so the transfer
 * still pays the creator from clawed-back funds. Holding this lock from the transfer job's
 * FINAL funding read through transfers.create (and taking it as the FIRST statement of the
 * refund-halt tx) makes whichever operation acquires it first define "unsent" vs "already
 * initiated": a refund that wins flips REFUNDED before the transfer job re-reads the funding
 * (→ it skips); a transfer that wins sends under the lock while the refund waits.
 *
 * Both parties run against the SAME Postgres (the transfer job in the worker, the refund
 * webhook in Next.js), so a Postgres advisory lock serialises them across processes. Keyed
 * on the funding id (independent of campaign — a refund targets ONE funding). Same
 * best-effort skip for `$executeRaw`-less unit mocks as the boundary lock above.
 */
export function payCycleFundingLockKey(fundingId: string): string {
  return `pay-cycle-funding:${fundingId}`;
}

export async function acquirePayCycleFundingLock(
  tx: Prisma.TransactionClient,
  fundingId: string,
): Promise<void> {
  if (typeof (tx as { $executeRaw?: unknown }).$executeRaw !== "function") {
    const key = payCycleFundingLockKey(fundingId);
    if (!warnedSkippedKeys.has(key)) {
      warnedSkippedKeys.add(key);
      console.warn(
        `[pay-cycle-funding-lock] advisory lock SKIPPED for ${key}: tx has no $executeRaw. ` +
          `On real Postgres this is the guard against paying a creator from refunded funds; ` +
          `only unit-test mocks should ever reach this path.`,
      );
    }
    return;
  }
  await tx.$executeRaw(
    Prisma.sql`SELECT pg_advisory_xact_lock(hashtextextended(${payCycleFundingLockKey(
      fundingId,
    )}, 0))`,
  );
}
