import { Prisma } from "@prisma/client";

/**
 * Serialize every LIFECYCLE writer of a single creator account — the two admin
 * paths that can move a creator between orgs or destroy the account — so they can
 * never interleave into a stale cross-org membership or deadlock each other.
 *
 * The parties that MUST take this lock (all keyed on the SAME creator user id):
 *  - the ultra brand-REASSIGN tx (app/api/admin/ultra/creators/[id]/brand/route.ts):
 *    detach every departing membership, flip User.brandId, upsert the new
 *    membership;
 *  - the account-DELETE tx (lib/user-delete.ts): force-decline the creator's open
 *    community apps, then delete the User (cascading its BrandMembership rows).
 *
 * WHY (J8-1) — two concurrent reassigns of the SAME creator under plain READ
 * COMMITTED both evaluate their departing-membership deleteMany against a snapshot
 * that predates the peer's committed membership upsert, so the loser upserts its
 * new membership WITHOUT re-running its delete → User.brandId=C while BOTH M_B and
 * M_C stay live. A stale BrandMembership is an impersonation AUTHORITY boundary
 * (lib/community/impersonation.ts), so the departed org keeps "View as" over the
 * moved creator. A transaction-scoped Postgres advisory lock (auto-released at
 * COMMIT/ROLLBACK) forces the reassigns to run one at a time per creator, so the
 * loser re-reads the winner's committed brandId, recomputes orgChanged=true, and
 * its deleteMany removes the now-stale membership before the upsert.
 *
 * WHY (J8-2) — a reassign holds the departing BrandMembership locks (from its
 * deleteMany) and wants the User(creator) lock (from user.update); a concurrent
 * account-delete of a creator with NO open applications reaches user.delete
 * holding no membership locks, then the ON DELETE CASCADE takes those same
 * membership locks → a {membership ↔ User} cycle that deadlocks. Taking this lock
 * as the FIRST statement of BOTH transactions makes them serialize on the advisory
 * lock instead: whoever wins runs to completion while the other waits holding no
 * row locks, so no cycle can form.
 *
 * MUST be the FIRST statement inside the transaction, BEFORE any read whose result
 * the writer will act on (the reassign re-reads User.brandId under this lock).
 *
 * Best-effort by design: a `tx` without `$executeRaw` (the lighter unit-test
 * mocks) skips the lock — on real Postgres the advisory lock is the primary guard
 * against the stale-membership race and the reassign↔delete deadlock. Warn once
 * per key so a genuine client that somehow lacks `$executeRaw` never runs the
 * lifecycle paths unserialized and silently.
 */
export function creatorLifecycleLockKey(creatorUserId: string): string {
  return `creator-lifecycle:${creatorUserId}`;
}

// Keys we've already warned about being skipped, so a mock-heavy test run (or a
// misconfigured client) doesn't flood the logs. The signal — "the lifecycle lock
// was SKIPPED for this creator" — only needs saying once per key per process.
const warnedSkippedKeys = new Set<string>();

export async function acquireCreatorLifecycleLock(
  tx: Prisma.TransactionClient,
  creatorUserId: string,
): Promise<void> {
  if (typeof (tx as { $executeRaw?: unknown }).$executeRaw !== "function") {
    // Best-effort by design (see the doc comment): a `tx` without `$executeRaw`
    // (the lighter unit-test mocks) can't take the advisory lock, so we skip it.
    // But on real Postgres this lock is the PRIMARY guard against the J8-1 stale
    // cross-org membership and the J8-2 reassign↔delete deadlock — a genuine
    // client that somehow lacks `$executeRaw` would run every lifecycle path
    // unserialized and silently. Warn once per key so that never passes unseen,
    // while keeping the skip (unit mocks depend on it).
    const key = creatorLifecycleLockKey(creatorUserId);
    if (!warnedSkippedKeys.has(key)) {
      warnedSkippedKeys.add(key);
      console.warn(
        `[creator-lifecycle-lock] advisory lock SKIPPED for ${key}: tx has no $executeRaw. ` +
          `On real Postgres this is the primary guard against stale cross-org memberships ` +
          `and reassign/delete deadlocks; only unit-test mocks should ever reach this path.`,
      );
    }
    return;
  }
  await tx.$executeRaw(
    Prisma.sql`SELECT pg_advisory_xact_lock(hashtextextended(${creatorLifecycleLockKey(
      creatorUserId,
    )}, 0))`,
  );
}
