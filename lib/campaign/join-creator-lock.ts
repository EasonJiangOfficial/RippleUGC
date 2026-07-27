import { Prisma } from "@prisma/client";

/**
 * Per-CREATOR transaction-scoped advisory lock for the open-campaign
 * "commit at wizard FINISH" flow (lib/campaign/finish-join-campaign.ts).
 *
 * The finish-commit runs the own-campaigns plan-cap check and the replica
 * create as one atomic unit. Under plain READ COMMITTED two concurrent
 * finish-commits for the SAME creator each read the same stale own-campaign
 * count and could both pass a cap that only had room for one. Serialising per
 * creator with a Postgres transaction-scoped advisory lock (auto-released at
 * COMMIT/ROLLBACK) forces the second caller to see the first's committed state.
 *
 * This is the SAME idiom as lib/pay-cycle-boundary-lock.ts:63 and
 * lib/campaign-archive.ts:511-513 (`pg_advisory_xact_lock(hashtextextended(...))`).
 *
 * MUST be the FIRST statement inside the transaction, BEFORE any read the
 * writer will act on (the cap count).
 *
 * Best-effort by design: a `tx` without `$executeRaw` (the lighter unit-test
 * mocks) skips the lock — on real Postgres the advisory lock is the primary
 * guard against the cap-check TOCTOU; the partial unique
 * (userId, name) WHERE archivedAt IS NULL AND isMaster = false + P2002 recovery
 * remain the DB-level backstop for the duplicate-replica race.
 */
export function joinCreatorLockKey(creatorId: string): string {
  return `join-creator:${creatorId}`;
}

// Keys we've already warned about being skipped, so a mock-heavy test run (or a
// misconfigured client) doesn't flood the logs. The signal — "the creator lock
// was SKIPPED" — only needs saying once per key per process.
const warnedSkippedKeys = new Set<string>();

export async function acquireJoinCreatorLock(
  tx: Prisma.TransactionClient,
  creatorId: string,
): Promise<void> {
  if (typeof (tx as { $executeRaw?: unknown }).$executeRaw !== "function") {
    // Best-effort by design (see the doc comment): a `tx` without `$executeRaw`
    // (the lighter unit-test mocks) can't take the advisory lock, so we skip it.
    // On real Postgres this lock is the primary cap-check TOCTOU guard, so warn
    // once per key so a genuine client missing `$executeRaw` never passes unseen.
    const key = joinCreatorLockKey(creatorId);
    if (!warnedSkippedKeys.has(key)) {
      warnedSkippedKeys.add(key);
      console.warn(
        `[join-creator-lock] advisory lock SKIPPED for ${key}: tx has no $executeRaw. ` +
          `On real Postgres this serialises concurrent finish-commits for one creator; ` +
          `only unit-test mocks should ever reach this path.`,
      );
    }
    return;
  }
  await tx.$executeRaw(
    Prisma.sql`SELECT pg_advisory_xact_lock(hashtextextended(${joinCreatorLockKey(
      creatorId,
    )}, 0))`,
  );
}
