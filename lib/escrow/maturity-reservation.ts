/**
 * Pay stack 3 (cycle payout maturity window) — maturity-settlement
 * reservation + ledger-posting primitives.
 *
 * PARALLEL to lib/escrow/reservation.ts + the reserved-bucket branch of
 * lib/escrow/ledger.ts's postLedgerEntryInTx — same CAS/lock PATTERN, but
 * NOT literal function reuse: those are hardcoded to `payCycleId` /
 * `tx.escrowReservation`, and EscrowLedgerEntry carries no `reservationId`
 * FK column to dispatch on polymorphically (only `refType`/`refId` free-text
 * provenance) — so a settlement-keyed reservation needs its own create +
 * posting functions, mirroring the money-safety invariants exactly:
 *   - CAS (`version` + `status`) on EscrowAccount for every bucket mutation
 *   - a per-account Postgres advisory lock taken first
 *   - idempotency-keyed ledger writes (never double-post a retried settle)
 *   - FROZEN accounts reject every write here (no ADJUSTMENT escape hatch —
 *     unlike postLedgerEntryInTx, a maturity payout is never itself an
 *     audited correction)
 *
 * Scope note (accepted simplification, flagged in the PR): this file only
 * ever posts MATURITY_PAYOUT (a single one-shot consume of the WHOLE
 * reservation per settlement, not leg-by-leg across multiple rail
 * dispatches/workers like the close-time disbursement router). There is
 * deliberately no release-in-tx counterpart yet — a HELD settlement never
 * creates a reservation in the first place (mirrors evaluateEscrowCloseGate:
 * HELD is returned BEFORE any reservation exists), so nothing needs
 * releasing on that path in this unit. MATURITY_PAYOUT_FEE and
 * MATURITY_PAYOUT_REVERSAL are reserved enum values for a future rail-fee /
 * bounce-reversal unit and are not written here.
 */
import { prisma } from "@/lib/prisma";
import {
  EscrowAccountFrozenError,
  EscrowAccountNotFoundError,
  EscrowAmountTooLargeError,
  EscrowError,
  InsufficientEscrowError,
  InvalidLedgerEntryError,
  StaleEscrowVersionError,
} from "@/lib/escrow/errors";
import {
  acquireEscrowAccountLock,
  ESCROW_TX_OPTIONS,
  isUniqueConstraintError,
  MAX_ESCROW_AMOUNT_CENTS,
  type PrismaTx,
} from "@/lib/escrow/tx";

/** settlementId referenced a row that does not exist. Mirrors
 * ReservationNotFoundError's shape with accurate wording for this table. */
export class MaturityReservationNotFoundError extends EscrowError {
  constructor(settlementId: string) {
    super(`EscrowMaturityReservation not found for settlement: ${settlementId}`);
  }
}

/** A consume targeted a maturity reservation that is not OPEN. */
export class MaturityReservationNotOpenError extends EscrowError {
  constructor(reservationId: string, status: string) {
    super(`EscrowMaturityReservation ${reservationId} is ${status}, not OPEN`);
  }
}

/** A consume amount exceeds the maturity reservation's remaining balance. */
export class MaturityReservationOverdrawError extends EscrowError {
  constructor(reservationId: string, remainingCents: number, requestedCents: number) {
    super(
      `EscrowMaturityReservation ${reservationId} has ${remainingCents}c remaining, requested ${requestedCents}c`,
    );
  }
}

/** Mirrors ReservationAmountMismatchError (H14) for the settlement-keyed
 * table: an existing OPEN row for this settlementId with a DIFFERENT
 * amountCents is not a safe idempotent replay. */
export class MaturityReservationAmountMismatchError extends EscrowError {
  constructor(settlementId: string, existingAmountCents: number, requestedAmountCents: number) {
    super(
      `Settlement ${settlementId} already has a maturity reservation for ${existingAmountCents}c, ` +
        `requested ${requestedAmountCents}c — not an idempotent replay`,
    );
  }
}

export interface CreateEscrowMaturityReservationInput {
  escrowAccountId: string;
  settlementId: string;
  /** Reserved out of availableCents; must be a positive integer — the
   * settlement's totalDeltaCents (never gross-plus-fee-estimated the way
   * the close-time reservation is; there is no codified rail-fee estimator
   * for maturity top-ups yet, matching the same gap the close-time gate's
   * doc comment flags for Wise/manual-lane creators). */
  amountCents: number;
}

type MaturityReservationRow = Awaited<
  ReturnType<PrismaTx["escrowMaturityReservation"]["findUniqueOrThrow"]>
>;
type AccountRow = Awaited<ReturnType<PrismaTx["escrowAccount"]["findUniqueOrThrow"]>>;

/**
 * Create-at-settle (mirrors createEscrowReservationInTx exactly, keyed by
 * settlementId against tx.escrowMaturityReservation instead of payCycleId
 * against tx.escrowReservation). Idempotent for a truly identical replay
 * (an existing OPEN row with the SAME amountCents returns unchanged — safe
 * to retry "top up escrow, retry confirm" any number of times); an existing
 * row that is NOT OPEN or whose amountCents differs throws.
 */
export async function createEscrowMaturityReservationInTx(
  tx: PrismaTx,
  input: CreateEscrowMaturityReservationInput,
): Promise<MaturityReservationRow> {
  if (!Number.isInteger(input.amountCents) || input.amountCents <= 0) {
    throw new InvalidLedgerEntryError(
      `maturity reservation amountCents must be a positive integer, got ${input.amountCents}`,
    );
  }
  if (input.amountCents > MAX_ESCROW_AMOUNT_CENTS) {
    throw new EscrowAmountTooLargeError(input.amountCents, MAX_ESCROW_AMOUNT_CENTS);
  }

  await acquireEscrowAccountLock(tx, input.escrowAccountId);

  const existing = await tx.escrowMaturityReservation.findUnique({
    where: { settlementId: input.settlementId },
  });
  if (existing) {
    if (existing.escrowAccountId !== input.escrowAccountId) {
      throw new InvalidLedgerEntryError(
        `Settlement ${input.settlementId} already has a maturity reservation on a different ` +
          `EscrowAccount (${existing.escrowAccountId} != ${input.escrowAccountId})`,
      );
    }
    if (existing.status !== "OPEN") {
      throw new MaturityReservationNotOpenError(existing.id, existing.status);
    }
    if (existing.amountCents !== input.amountCents) {
      throw new MaturityReservationAmountMismatchError(
        input.settlementId,
        existing.amountCents,
        input.amountCents,
      );
    }
    return existing;
  }

  const account = await tx.escrowAccount.findUnique({ where: { id: input.escrowAccountId } });
  if (!account) throw new EscrowAccountNotFoundError(input.escrowAccountId);
  if (account.status === "FROZEN") throw new EscrowAccountFrozenError(account.id);

  const newAvailable = account.availableCents - input.amountCents;
  if (newAvailable < 0) {
    throw new InsufficientEscrowError("available", account.availableCents, input.amountCents);
  }

  const accountCas = await tx.escrowAccount.updateMany({
    where: { id: account.id, version: account.version, status: "ACTIVE" },
    data: {
      availableCents: newAvailable,
      reservedCents: account.reservedCents + input.amountCents,
      version: { increment: 1 },
    },
  });
  if (accountCas.count !== 1) throw new StaleEscrowVersionError(account.id);

  try {
    return await tx.escrowMaturityReservation.create({
      data: {
        escrowAccountId: input.escrowAccountId,
        brandId: account.brandId,
        settlementId: input.settlementId,
        amountCents: input.amountCents,
      },
    });
  } catch (err) {
    if (isUniqueConstraintError(err)) {
      // settlementId race — unreachable under the account lock in
      // production (both racers serialize on it); defense-in-depth for a
      // `tx` mock that skips the lock.
      const raced = await tx.escrowMaturityReservation.findUnique({
        where: { settlementId: input.settlementId },
      });
      if (raced) return raced;
    }
    throw err;
  }
}

export interface PostMaturityPayoutLedgerEntryInput {
  escrowAccountId: string;
  settlementId: string;
  /** Positive integer — the amount to draw from the reservation (this
   * function negates it for the ledger's signed debit convention, mirroring
   * PAYOUT's `amountCents < 0` rule). */
  amountCents: number;
  idempotencyKey: string;
  refType?: string | null;
  refId?: string | null;
  memo?: string | null;
}

export interface PostMaturityPayoutLedgerEntryResult {
  entry: Awaited<ReturnType<PrismaTx["escrowLedgerEntry"]["findUniqueOrThrow"]>>;
  account: AccountRow;
  duplicate: boolean;
}

/**
 * Consume (parallel to postLedgerEntryInTx's PAYOUT branch, inlined here
 * because that function is hardcoded to tx.escrowReservation). Debits
 * reservedCents, marks the EscrowMaturityReservation CONSUMED once its
 * remaining balance hits 0 (this unit only ever consumes the reservation's
 * FULL amount in one call — a partial consume is legal here for API parity
 * with the reservation primitive's shape, but settleCycleMaturity always
 * draws the whole totalDeltaCents at once), and writes an immutable
 * EscrowLedgerEntry row (type MATURITY_PAYOUT) idempotency-keyed so a
 * retried settle never double-debits.
 */
export async function postMaturityPayoutLedgerEntryInTx(
  tx: PrismaTx,
  input: PostMaturityPayoutLedgerEntryInput,
): Promise<PostMaturityPayoutLedgerEntryResult> {
  if (!Number.isInteger(input.amountCents) || input.amountCents <= 0) {
    throw new InvalidLedgerEntryError(
      `maturity payout amountCents must be a positive integer, got ${input.amountCents}`,
    );
  }
  if (input.amountCents > MAX_ESCROW_AMOUNT_CENTS) {
    throw new EscrowAmountTooLargeError(input.amountCents, MAX_ESCROW_AMOUNT_CENTS);
  }

  await acquireEscrowAccountLock(tx, input.escrowAccountId);

  // Idempotency check FIRST, under the lock — mirrors postLedgerEntryInTx.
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
  if (account.status === "FROZEN") throw new EscrowAccountFrozenError(account.id);

  const reservation = await tx.escrowMaturityReservation.findUnique({
    where: { settlementId: input.settlementId },
  });
  if (!reservation) throw new MaturityReservationNotFoundError(input.settlementId);
  if (reservation.escrowAccountId !== account.id) {
    throw new InvalidLedgerEntryError(
      `EscrowMaturityReservation ${reservation.id} belongs to EscrowAccount ` +
        `${reservation.escrowAccountId}, not the requested ${account.id}`,
    );
  }
  if (reservation.status !== "OPEN") {
    throw new MaturityReservationNotOpenError(reservation.id, reservation.status);
  }

  const drawCents = input.amountCents;
  const remaining =
    reservation.amountCents - reservation.consumedCents - reservation.releasedCents;
  if (drawCents > remaining) {
    throw new MaturityReservationOverdrawError(reservation.id, remaining, drawCents);
  }

  const newReserved = account.reservedCents - drawCents;
  if (newReserved < 0) {
    throw new InsufficientEscrowError("reserved", account.reservedCents, drawCents);
  }

  const accountCas = await tx.escrowAccount.updateMany({
    where: { id: account.id, version: account.version, status: account.status },
    data: {
      reservedCents: newReserved,
      version: { increment: 1 },
      lifetimePaidOutCents: account.lifetimePaidOutCents + BigInt(drawCents),
    },
  });
  if (accountCas.count !== 1) throw new StaleEscrowVersionError(account.id);

  const newConsumed = reservation.consumedCents + drawCents;
  const remainingAfter = reservation.amountCents - newConsumed - reservation.releasedCents;
  const terminalStatus = reservation.releasedCents > 0 ? "RELEASED" : "CONSUMED";
  const reservationCas = await tx.escrowMaturityReservation.updateMany({
    where: {
      id: reservation.id,
      status: "OPEN",
      consumedCents: reservation.consumedCents,
      releasedCents: reservation.releasedCents,
    },
    data: {
      consumedCents: newConsumed,
      ...(remainingAfter === 0 ? { status: terminalStatus, resolvedAt: new Date() } : {}),
    },
  });
  if (reservationCas.count !== 1) throw new StaleEscrowVersionError(account.id);

  let entry: Awaited<ReturnType<PrismaTx["escrowLedgerEntry"]["findUniqueOrThrow"]>>;
  try {
    entry = await tx.escrowLedgerEntry.create({
      data: {
        escrowAccountId: input.escrowAccountId,
        brandId: account.brandId,
        type: "MATURITY_PAYOUT",
        amountCents: -drawCents,
        currency: account.currency,
        providerEnvironment: account.providerEnvironment,
        balanceAfterCents: newReserved,
        refType: input.refType ?? "PayCycleMaturitySettlement",
        refId: input.refId ?? input.settlementId,
        idempotencyKey: input.idempotencyKey,
        memo: input.memo ?? null,
        createdById: null,
      },
    });
  } catch (err) {
    if (isUniqueConstraintError(err)) {
      throw new InvalidLedgerEntryError(
        `idempotencyKey ${input.idempotencyKey} collided on insert (unique constraint)`,
      );
    }
    throw err;
  }

  const updatedAccount = await tx.escrowAccount.findUniqueOrThrow({ where: { id: account.id } });
  return { entry, account: updatedAccount, duplicate: false };
}

/** Stand-alone entrypoint (not used by settleCycleMaturity, which already
 * owns its boundary-locked tx — kept for parity/testability with
 * createEscrowReservation/postLedgerEntry's stand-alone wrappers). */
export async function createEscrowMaturityReservation(
  input: CreateEscrowMaturityReservationInput,
): Promise<MaturityReservationRow> {
  return prisma.$transaction(
    async (tx) => createEscrowMaturityReservationInTx(tx, input),
    ESCROW_TX_OPTIONS,
  );
}
