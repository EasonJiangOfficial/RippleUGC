/**
 * Escrow epic (U1) — ledger core.
 *
 * `postLedgerEntry` is the ONLY way any code should ever change
 * EscrowAccount.availableCents / .reservedCents. It is transactional,
 * idempotency-keyed, and atomically updates the affected cached bucket +
 * writes the immutable EscrowLedgerEntry row with its balanceAfterCents
 * snapshot. Nothing in this file calls Stripe/Wise/PayPal — pure ledger.
 *
 * ─── Bucket-ownership design (see also the schema.prisma file-header note) ──
 * Every EscrowLedgerEntry touches EXACTLY ONE cached bucket, decided by type:
 *   - DEPOSIT, DEPOSIT_FEE, REFUND_TO_BRAND, ADJUSTMENT  -> availableCents
 *   - PAYOUT, PAYOUT_FEE (REQUIRE a reservationId)         -> reservedCents,
 *     via `consumeEscrowReservationInTx` (lib/escrow/reservation.ts) — the
 *     ONE place that ever decrements reservedCents on consumption.
 * A payout debits `reservedCents` (not `availableCents`) because that money
 * was already carved out of available at reservation-create time — debiting
 * available a second time would double-count. `deriveEscrowBalances` below
 * replays this exact rule from history (ledger + reservations) and is the
 * counterpart the invariant assertion checks the cache against:
 *
 *   availableCents  = Σ(DEPOSIT + ADJUSTMENT + DEPOSIT_FEE + REFUND_TO_BRAND
 *                       ledger amounts, signed)
 *                      − Σ(every reservation's amountCents, i.e. gross ever
 *                       reserved)
 *                      + Σ(every reservation's releasedCents)
 *   reservedCents   = Σ(gross ever reserved) − Σ(releasedCents) − Σ(consumedCents)
 *
 * Substituting reservedCents into the availableCents line reproduces spec
 * §2.1's stated invariant formula exactly (PAYOUT/PAYOUT_FEE ledger amounts,
 * which are negative, cancel with the consumedCents term) — see the PR
 * description for the worked algebra.
 *
 * ─── Concurrency ─────────────────────────────────────────────────────────
 * Two guards, defense-in-depth:
 *   1. A per-account Postgres advisory lock (lib/escrow/tx.ts), taken as the
 *      FIRST statement inside the transaction — the PRIMARY guard on real
 *      Postgres. Best-effort-skipped for `$executeRaw`-less unit-test mocks.
 *   2. An optimistic-concurrency `version` column on EscrowAccount: every
 *      bucket-mutating write is a `WHERE id = ? AND version = ?` CAS
 *      `updateMany`; a 0-row result throws StaleEscrowVersionError. This is
 *      what a unit test without real Postgres locking exercises directly.
 */
import type { EscrowEntryType } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import {
  EscrowAccountFrozenError,
  EscrowAccountNotFoundError,
  EscrowInvariantViolationError,
  InsufficientEscrowError,
  InvalidLedgerEntryError,
  StaleEscrowVersionError,
} from "@/lib/escrow/errors";
import { acquireEscrowAccountLock, isUniqueConstraintError, type PrismaTx } from "@/lib/escrow/tx";
import { consumeEscrowReservationInTx } from "@/lib/escrow/reservation";

export type { PrismaTx } from "@/lib/escrow/tx";

const AVAILABLE_BUCKET_TYPES: readonly EscrowEntryType[] = [
  "DEPOSIT",
  "DEPOSIT_FEE",
  "REFUND_TO_BRAND",
  "ADJUSTMENT",
];
const RESERVED_BUCKET_TYPES: readonly EscrowEntryType[] = ["PAYOUT", "PAYOUT_FEE"];

export interface PostLedgerEntryInput {
  escrowAccountId: string;
  /** Denormalized onto the ledger row (see schema doc comment). */
  brandId: string;
  type: EscrowEntryType;
  /** SIGNED cents — see the per-type sign rules enforced below. */
  amountCents: number;
  currency?: string;
  refType?: string | null;
  refId?: string | null;
  idempotencyKey: string;
  memo?: string | null;
  /** REQUIRED (audited) for ADJUSTMENT; ignored for every other type. */
  createdById?: string | null;
  /** REQUIRED for PAYOUT / PAYOUT_FEE (the OPEN reservation this leg draws
   * from); FORBIDDEN for every other type. */
  reservationId?: string;
}

type LedgerEntryRow = Awaited<ReturnType<PrismaTx["escrowLedgerEntry"]["findUniqueOrThrow"]>>;
type AccountRow = Awaited<ReturnType<PrismaTx["escrowAccount"]["findUniqueOrThrow"]>>;

export interface PostLedgerEntryResult {
  entry: LedgerEntryRow;
  account: AccountRow;
  /** true when an entry with this idempotencyKey already existed — a pure
   * replay ack, no bucket was mutated by this call. */
  duplicate: boolean;
}

function validateEntryShape(input: PostLedgerEntryInput): void {
  if (!Number.isInteger(input.amountCents) || input.amountCents === 0) {
    throw new InvalidLedgerEntryError(
      `amountCents must be a non-zero integer, got ${input.amountCents}`,
    );
  }
  switch (input.type) {
    case "DEPOSIT":
      if (input.amountCents <= 0) {
        throw new InvalidLedgerEntryError("DEPOSIT must be posted as a positive credit");
      }
      break;
    case "DEPOSIT_FEE":
    case "REFUND_TO_BRAND":
    case "PAYOUT":
    case "PAYOUT_FEE":
      if (input.amountCents >= 0) {
        throw new InvalidLedgerEntryError(`${input.type} must be posted as a negative debit`);
      }
      break;
    case "ADJUSTMENT":
      if (!input.createdById) {
        throw new InvalidLedgerEntryError("ADJUSTMENT requires createdById (audited correction)");
      }
      break;
    default:
      throw new InvalidLedgerEntryError(`Unknown EscrowEntryType: ${String(input.type)}`);
  }
  const isReservedType = RESERVED_BUCKET_TYPES.includes(input.type);
  if (isReservedType && !input.reservationId) {
    throw new InvalidLedgerEntryError(`${input.type} requires reservationId`);
  }
  if (!isReservedType && input.reservationId) {
    throw new InvalidLedgerEntryError(
      `reservationId is only valid for PAYOUT/PAYOUT_FEE, not ${input.type}`,
    );
  }
}

/**
 * Core logic, callable from inside a caller-owned transaction (future units —
 * e.g. the disbursement router posting a PAYOUT in the SAME tx as its
 * PayoutTransfer update). Use `postLedgerEntry` below for a stand-alone call.
 */
export async function postLedgerEntryInTx(
  tx: PrismaTx,
  input: PostLedgerEntryInput,
): Promise<PostLedgerEntryResult> {
  validateEntryShape(input);

  await acquireEscrowAccountLock(tx, input.escrowAccountId);

  // Idempotency check FIRST, under the lock: a retried caller on the SAME
  // account serializes behind whichever call wins the lock, so the second
  // call's check reliably sees the first call's committed row.
  const existing = await tx.escrowLedgerEntry.findUnique({
    where: { idempotencyKey: input.idempotencyKey },
  });
  if (existing) {
    if (existing.escrowAccountId !== input.escrowAccountId) {
      throw new InvalidLedgerEntryError(
        `idempotencyKey ${input.idempotencyKey} was already used for a different EscrowAccount ` +
          `(${existing.escrowAccountId} != ${input.escrowAccountId})`,
      );
    }
    const account = await tx.escrowAccount.findUniqueOrThrow({
      where: { id: input.escrowAccountId },
    });
    return { entry: existing, account, duplicate: true };
  }

  const account = await tx.escrowAccount.findUnique({ where: { id: input.escrowAccountId } });
  if (!account) throw new EscrowAccountNotFoundError(input.escrowAccountId);

  if (account.status === "FROZEN" && input.type !== "ADJUSTMENT") {
    throw new EscrowAccountFrozenError(account.id);
  }

  const touchesReserved = RESERVED_BUCKET_TYPES.includes(input.type);
  let balanceAfterCents: number;

  if (touchesReserved) {
    // Delegate the reservation-side bucket mutation to the shared primitive —
    // the SAME function reservation.ts exports standalone — so there is
    // exactly ONE place that ever decrements reservedCents on consumption.
    const { account: afterConsume } = await consumeEscrowReservationInTx(tx, {
      reservationId: input.reservationId!,
      amountCents: Math.abs(input.amountCents),
    });
    balanceAfterCents = afterConsume.reservedCents;
  } else {
    const newAvailable = account.availableCents + input.amountCents;
    if (newAvailable < 0) {
      throw new InsufficientEscrowError("available", account.availableCents, Math.abs(input.amountCents));
    }
    const accountCas = await tx.escrowAccount.updateMany({
      where: { id: account.id, version: account.version },
      data: {
        availableCents: newAvailable,
        version: { increment: 1 },
        ...(input.type === "DEPOSIT"
          ? { lifetimeDepositedCents: account.lifetimeDepositedCents + input.amountCents }
          : {}),
      },
    });
    if (accountCas.count !== 1) throw new StaleEscrowVersionError(account.id);
    balanceAfterCents = newAvailable;
  }

  let entry: LedgerEntryRow;
  try {
    entry = await tx.escrowLedgerEntry.create({
      data: {
        escrowAccountId: input.escrowAccountId,
        brandId: input.brandId,
        type: input.type,
        amountCents: input.amountCents,
        currency: input.currency ?? "USD",
        balanceAfterCents,
        refType: input.refType ?? null,
        refId: input.refId ?? null,
        idempotencyKey: input.idempotencyKey,
        memo: input.memo ?? null,
        createdById: input.createdById ?? null,
      },
    });
  } catch (err) {
    if (isUniqueConstraintError(err)) {
      // The pre-check above (taken under the SAME account's lock) should make
      // this unreachable for same-account replays. A live collision here means
      // the caller reused an idempotencyKey across TWO different accounts —
      // a caller bug, not a race to gracefully swallow.
      throw new InvalidLedgerEntryError(
        `idempotencyKey ${input.idempotencyKey} collided on insert (unique constraint)`,
      );
    }
    throw err;
  }

  const updatedAccount = await tx.escrowAccount.findUniqueOrThrow({ where: { id: account.id } });
  return { entry, account: updatedAccount, duplicate: false };
}

/** Stand-alone entrypoint: opens its own interactive transaction. */
export async function postLedgerEntry(
  input: PostLedgerEntryInput,
): Promise<PostLedgerEntryResult> {
  return prisma.$transaction(async (tx) => postLedgerEntryInTx(tx, input));
}

export interface DerivedEscrowBalances {
  availableCents: number;
  reservedCents: number;
}

/**
 * Recompute-from-history: replays every EscrowLedgerEntry (available-bucket
 * types) plus every EscrowReservation's amount/consumed/released to
 * reconstruct both cached buckets from first principles. See the file-header
 * derivation — this is the algebraic inverse of the bucket-ownership rule
 * postLedgerEntryInTx applies on write.
 */
export async function deriveEscrowBalances(
  escrowAccountId: string,
  client: PrismaTx | typeof prisma = prisma,
): Promise<DerivedEscrowBalances> {
  const ledgerAgg = await client.escrowLedgerEntry.aggregate({
    where: { escrowAccountId, type: { in: AVAILABLE_BUCKET_TYPES as EscrowEntryType[] } },
    _sum: { amountCents: true },
  });
  const reservations = await client.escrowReservation.findMany({
    where: { escrowAccountId },
    select: { amountCents: true, consumedCents: true, releasedCents: true },
  });

  const availableLedgerSum = ledgerAgg._sum.amountCents ?? 0;
  let grossReserved = 0;
  let releasedSum = 0;
  let consumedSum = 0;
  for (const r of reservations) {
    grossReserved += r.amountCents;
    releasedSum += r.releasedCents;
    consumedSum += r.consumedCents;
  }

  return {
    availableCents: availableLedgerSum - grossReserved + releasedSum,
    reservedCents: grossReserved - releasedSum - consumedSum,
  };
}

/**
 * Asserts the account's CACHED buckets equal the DERIVED (replayed-from-
 * history) buckets. Throws EscrowInvariantViolationError on any drift — the
 * shape the daily reconciliation job (U7, out of this unit's scope) is
 * expected to call per-account.
 */
export async function assertEscrowInvariant(
  escrowAccountId: string,
  client: PrismaTx | typeof prisma = prisma,
): Promise<DerivedEscrowBalances> {
  const account = await client.escrowAccount.findUnique({
    where: { id: escrowAccountId },
    select: { id: true, availableCents: true, reservedCents: true },
  });
  if (!account) throw new EscrowAccountNotFoundError(escrowAccountId);

  const derived = await deriveEscrowBalances(escrowAccountId, client);
  if (
    derived.availableCents !== account.availableCents ||
    derived.reservedCents !== account.reservedCents
  ) {
    throw new EscrowInvariantViolationError(
      escrowAccountId,
      { availableCents: account.availableCents, reservedCents: account.reservedCents },
      derived,
    );
  }
  return derived;
}
