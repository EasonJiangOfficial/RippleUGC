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

/**
 * Round-2 hardening (M6/M7): explicit, non-default `$transaction` options for
 * every stand-alone escrow entrypoint (postLedgerEntry, createEscrowReservation,
 * etc.) — never rely on Prisma's library defaults (`maxWait` 2000ms / `timeout`
 * 5000ms) for money-path writes that take a Postgres advisory lock and can
 * genuinely queue behind another writer on the same account.
 *
 * Caller retry contract: a `P2028` (transaction API error — most commonly a
 * timeout) or a `StaleEscrowVersionError` means NOTHING was written (Prisma
 * rolls back the whole transaction on any thrown error) — the caller retries
 * the WHOLE operation from scratch (re-read any inputs it computed from a
 * pre-transaction read), never just re-issues the write in isolation.
 */
export const ESCROW_TX_OPTIONS = { maxWait: 5_000, timeout: 10_000 } as const;

/**
 * Round-3 hardening (P0 suite finding #10 / M8): a sane ceiling on any
 * SINGLE ledger-entry or reservation amount. The int4 bucket columns
 * (EscrowAccount.availableCents/reservedCents/pendingCents,
 * EscrowLedgerEntry.amountCents, EscrowReservation.amountCents) top out at
 * 2^31-1 (~$21.4M) — an absurd or malformed single value (a caller bug, a
 * unit-confusion, a fuzzed webhook payload) would otherwise reach Postgres
 * and fail as a raw, untyped `22003` ("integer out of range") mid-
 * transaction instead of a typed, pre-validated rejection. Enforced in
 * `lib/escrow/ledger.ts`'s `validateEntryShape` and
 * `lib/escrow/reservation.ts`'s `createEscrowReservationInTx`, BEFORE any
 * read or write. Lifetime accumulators (lifetimeDepositedCents/
 * lifetimePaidOutCents) are already BigInt (round 1) and unaffected — this
 * bounds the per-operation int4 columns specifically, not the lifetime
 * rollups.
 *
 * Env-overridable (`MAX_ESCROW_AMOUNT_CENTS`, read once at module load) for
 * environments that need a different ceiling; the override itself must be a
 * positive integer, checked at load time so a misconfigured value fails
 * immediately and loudly rather than silently disabling the guard.
 */
export const MAX_ESCROW_AMOUNT_CENTS = (() => {
  const raw = process.env.MAX_ESCROW_AMOUNT_CENTS;
  if (!raw) return 50_000_000; // $500,000 default ceiling
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed <= 0) {
    throw new Error(
      `MAX_ESCROW_AMOUNT_CENTS env override must be a positive integer, got ${JSON.stringify(raw)}`,
    );
  }
  return parsed;
})();

const warnedSkippedLockKeys = new Set<string>();

async function acquireNamedLock(tx: PrismaTx, key: string, logScope: string): Promise<void> {
  if (typeof (tx as { $executeRaw?: unknown }).$executeRaw !== "function") {
    // Best-effort by design: a `tx` without `$executeRaw` (light unit-test
    // mocks) can't take the advisory lock. On real Postgres this lock is the
    // PRIMARY guard against concurrent writers; each caller's `version` CAS
    // is the fallback/defense-in-depth layer. Warn once per key so a genuine
    // client missing `$executeRaw` never goes unseen.
    if (!warnedSkippedLockKeys.has(key)) {
      warnedSkippedLockKeys.add(key);
      console.warn(
        `[${logScope}] advisory lock SKIPPED for ${key}: tx has no $executeRaw. ` +
          `On real Postgres this is the primary guard against concurrent escrow writes; ` +
          `only unit-test mocks should ever reach this path.`,
      );
    }
    return;
  }
  await tx.$executeRaw(Prisma.sql`SELECT pg_advisory_xact_lock(hashtextextended(${key}, 0))`);
}

function escrowAccountLockKey(escrowAccountId: string): string {
  return `escrow-account:${escrowAccountId}`;
}

/**
 * Transaction-scoped Postgres advisory lock serializing every bucket-mutating
 * write against the SAME EscrowAccount (postLedgerEntry, reservation
 * create/consume/release). MUST be the first statement inside the tx, before
 * any read the writer will act on — mirrors
 * lib/pay-cycle-boundary-lock.ts's acquirePayCycleFundingLock exactly, with
 * its own key namespace (`escrow-account:*`) so it can never collide with the
 * pay-cycle funding/boundary locks. Reentrant-safe: multiple calls with the
 * SAME key inside one transaction are harmless — `pg_advisory_xact_lock`
 * stacks and releases everything together at COMMIT/ROLLBACK.
 */
export async function acquireEscrowAccountLock(
  tx: PrismaTx,
  escrowAccountId: string,
): Promise<void> {
  await acquireNamedLock(tx, escrowAccountLockKey(escrowAccountId), "escrow-tx");
}

function escrowAccountCreationLockKey(brandId: string): string {
  return `escrow-account-create:${brandId}`;
}

/**
 * Round-2 hardening (M5): a SEPARATE lock namespace keyed on `brandId` (not
 * an EscrowAccount id — none exists yet) for the get-or-create race.
 *
 * Without this, two concurrent `getOrCreateEscrowAccountInTx` calls for the
 * same brand can both pass the `findUnique` check, then both attempt
 * `.create()`; the loser hits a unique-constraint violation on `brandId`. On
 * SQLite/the in-memory test fake that's a normal catchable JS exception — but
 * on REAL Postgres inside a multi-statement transaction, a constraint
 * violation aborts the ENTIRE transaction (error 25P02, "current transaction
 * is aborted"), so the catch block's subsequent `findUnique` INSIDE THE SAME
 * transaction would itself fail. Taking this lock FIRST serializes the two
 * callers completely — the loser's `findUnique` (after the lock finally
 * grants) sees the winner's already-committed row, and the `.create()`
 * catch/re-fetch path becomes an unreachable defense-in-depth backstop
 * instead of the primary (broken) mechanism.
 */
export async function acquireEscrowAccountCreationLock(
  tx: PrismaTx,
  brandId: string,
): Promise<void> {
  await acquireNamedLock(tx, escrowAccountCreationLockKey(brandId), "escrow-tx-create");
}
