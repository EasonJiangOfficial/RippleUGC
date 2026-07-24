/**
 * Escrow epic (U1) — shared low-level transaction primitives.
 *
 * A leaf module (no dependency on ledger.ts / reservation.ts / account.ts) so
 * every other file in lib/escrow can import it without a cycle.
 */
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";

/** Same idiom as lib/stripe/connect-payouts-worker.ts's PrismaTx alias — the
 * subset of the client available both stand-alone and inside `$transaction`. */
export type PrismaTx = Omit<
  typeof prisma,
  "$connect" | "$disconnect" | "$on" | "$transaction" | "$use" | "$extends"
>;

export function isUniqueConstraintError(err: unknown): boolean {
  return err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002";
}

function escrowAccountLockKey(escrowAccountId: string): string {
  return `escrow-account:${escrowAccountId}`;
}

const warnedSkippedLockKeys = new Set<string>();

/**
 * Transaction-scoped Postgres advisory lock serializing every bucket-mutating
 * write against the SAME EscrowAccount (postLedgerEntry, reservation
 * create/consume/release). MUST be the first statement inside the tx, before
 * any read the writer will act on — mirrors
 * lib/pay-cycle-boundary-lock.ts's acquirePayCycleFundingLock exactly, with
 * its own key namespace (`escrow-account:*`) so it can never collide with the
 * pay-cycle funding/boundary locks. Reentrant-safe: multiple calls with the
 * SAME key inside one transaction (e.g. postLedgerEntryInTx delegating to
 * consumeReservationInTx) are harmless — `pg_advisory_xact_lock` stacks and
 * releases everything together at COMMIT/ROLLBACK.
 */
export async function acquireEscrowAccountLock(
  tx: PrismaTx,
  escrowAccountId: string,
): Promise<void> {
  if (typeof (tx as { $executeRaw?: unknown }).$executeRaw !== "function") {
    // Best-effort by design: a `tx` without `$executeRaw` (light unit-test
    // mocks) can't take the advisory lock. On real Postgres this lock is the
    // PRIMARY guard against two concurrent writers on the same account; each
    // caller's `version` CAS is the fallback/defense-in-depth layer. Warn
    // once per key so a genuine client missing `$executeRaw` never goes
    // unseen.
    const key = escrowAccountLockKey(escrowAccountId);
    if (!warnedSkippedLockKeys.has(key)) {
      warnedSkippedLockKeys.add(key);
      console.warn(
        `[escrow-tx] advisory lock SKIPPED for ${key}: tx has no $executeRaw. ` +
          `On real Postgres this is the primary guard against concurrent escrow writes; ` +
          `only unit-test mocks should ever reach this path.`,
      );
    }
    return;
  }
  await tx.$executeRaw(
    Prisma.sql`SELECT pg_advisory_xact_lock(hashtextextended(${escrowAccountLockKey(escrowAccountId)}, 0))`,
  );
}
