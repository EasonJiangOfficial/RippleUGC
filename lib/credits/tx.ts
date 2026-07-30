/**
 * Hyper Credits — shared low-level transaction primitives.
 *
 * A leaf module (no dependency on ledger.ts / debit.ts / cycle.ts) so every
 * other file in lib/credits can import it without a cycle. Mirrors
 * lib/escrow/tx.ts, with its own advisory-lock key namespace so the two can
 * never collide.
 *
 * WORKER BOUNDARY: this file may import `@/lib/prisma` and `@prisma/client` and
 * NOTHING ELSE. See lib/credits/__tests__/boundary.test.ts.
 */
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";

/** The subset of the client available both stand-alone and inside `$transaction`
 *  — same idiom as lib/escrow/tx.ts. */
export type PrismaTx = Omit<
  typeof prisma,
  "$connect" | "$disconnect" | "$on" | "$transaction" | "$use" | "$extends"
>;

export function isUniqueConstraintError(err: unknown): boolean {
  return err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002";
}

/**
 * Explicit, non-default `$transaction` options for every stand-alone credit
 * entrypoint. Never rely on Prisma's library defaults (`maxWait` 2000ms /
 * `timeout` 5000ms) for a money-path write that takes a Postgres advisory lock
 * and can genuinely queue behind another writer on the same account.
 *
 * Caller retry contract: a `P2028` (transaction API error, usually a timeout) or
 * a `StaleCreditVersionError` means NOTHING was written — retry the WHOLE
 * operation, never just re-issue the write. See errors.ts.
 */
export const CREDIT_TX_OPTIONS = { maxWait: 5_000, timeout: 10_000 } as const;

/**
 * Sane ceiling on any SINGLE credit operation.
 *
 * `CreditAccount.balanceCredits` and `CreditLedgerEntry.amountCredits` are int4
 * (max 2^31-1). Without a pre-check, an absurd or malformed value (a caller bug,
 * a unit confusion, a fuzzed payload) reaches Postgres and fails as a raw,
 * untyped `22003` "integer out of range" MID-TRANSACTION instead of a typed,
 * pre-validated rejection. 10,000,000 credits is ~7 orders of magnitude above
 * any real monthly allotment, so this can only ever catch a bug.
 *
 * Deliberately a plain constant, NOT env-overridable (unlike escrow's
 * MAX_ESCROW_AMOUNT_CENTS): credits are an internal unit of account with no
 * currency or market to re-scale for, so an env override would be a footgun
 * with no legitimate use.
 */
export const MAX_CREDIT_AMOUNT = 10_000_000;

const warnedSkippedLockKeys = new Set<string>();

async function acquireNamedLock(tx: PrismaTx, key: string, logScope: string): Promise<void> {
  if (typeof (tx as { $executeRaw?: unknown }).$executeRaw !== "function") {
    // Best-effort by design: a `tx` without `$executeRaw` (a light unit-test
    // double) cannot take the advisory lock. On real Postgres this lock is the
    // PRIMARY guard against concurrent writers; the `version` CAS is the
    // defense-in-depth layer that a unit test exercises directly. Warn once per
    // key so a genuine client missing `$executeRaw` never goes unseen.
    if (!warnedSkippedLockKeys.has(key)) {
      warnedSkippedLockKeys.add(key);
      console.warn(
        `[${logScope}] advisory lock SKIPPED for ${key}: tx has no $executeRaw. ` +
          `On real Postgres this is the primary guard against concurrent credit writes; ` +
          `only unit-test doubles should ever reach this path.`,
      );
    }
    return;
  }
  await tx.$executeRaw(Prisma.sql`SELECT pg_advisory_xact_lock(hashtextextended(${key}, 0))`);
}

function creditAccountLockKey(creditAccountId: string): string {
  return `credit-account:${creditAccountId}`;
}

/**
 * Transaction-scoped Postgres advisory lock serializing every balance-mutating
 * write against the SAME CreditAccount. MUST be the first statement inside the
 * transaction, BEFORE any read the writer will act on — a lock taken after the
 * read it is meant to protect is as broken as no lock at all.
 *
 * Its own key namespace (`credit-account:*`) so it can never collide with
 * `escrow-account:*` (lib/escrow/tx.ts) or the pay-cycle locks. Reentrant-safe:
 * repeated calls with the same key inside one transaction are harmless —
 * `pg_advisory_xact_lock` stacks and releases everything at COMMIT/ROLLBACK.
 */
export async function acquireCreditAccountLock(
  tx: PrismaTx,
  creditAccountId: string,
): Promise<void> {
  await acquireNamedLock(tx, creditAccountLockKey(creditAccountId), "credit-tx");
}

function creditAccountCreationLockKey(userId: string): string {
  return `credit-account-create:${userId}`;
}

/**
 * A SEPARATE lock namespace keyed on `userId` (no CreditAccount id exists yet)
 * for the get-or-create race.
 *
 * Without it, two concurrent `getOrCreateCreditAccountInTx` calls for the same
 * user can both pass the `findUnique` check and both attempt `.create()`. On the
 * in-memory test fake the loser's unique-constraint violation is a normal
 * catchable exception — but on REAL Postgres a constraint violation inside a
 * multi-statement transaction aborts the ENTIRE transaction (25P02, "current
 * transaction is aborted"), so the catch block's follow-up `findUnique` in the
 * same transaction would itself fail. Taking this lock first serializes the two
 * callers completely and makes the catch/re-fetch path an unreachable backstop
 * rather than the primary (broken) mechanism.
 */
export async function acquireCreditAccountCreationLock(
  tx: PrismaTx,
  userId: string,
): Promise<void> {
  await acquireNamedLock(tx, creditAccountCreationLockKey(userId), "credit-tx-create");
}
