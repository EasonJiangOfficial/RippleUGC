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
 * Scope note: this file's consume posts MATURITY_PAYOUT (a one-shot consume of
 * the wave's owedCents per settle, not leg-by-leg across multiple rail
 * dispatches/workers like the close-time disbursement router).
 * MATURITY_PAYOUT_FEE remains a reserved enum value for a future rail-fee unit
 * and is not written here.
 *
 * ── THE RELEASE COUNTERPART (and the assumption that made it look unnecessary)
 * This header used to say: "There is deliberately no release-in-tx counterpart
 * yet — a HELD settlement never creates a reservation in the first place
 * (mirrors evaluateEscrowCloseGate: HELD is returned BEFORE any reservation
 * exists), so nothing needs releasing on that path in this unit."
 *
 * The premise is still true and is still NOT the leftover-producing path: a
 * HELD settlement really does fail before a reservation exists. The conclusion
 * was wrong anyway, because a leftover is produced by a DIFFERENT path nobody
 * was looking at — `reopenMaturityEscrowOnFailure`
 * (lib/escrow/maturity-dispatch.ts) posts a MATURITY_PAYOUT_REVERSAL when a
 * payout fails definitively, which credits that payment's cents back INTO the
 * reservation and reopens it OPEN. If the payment is then never retried and
 * the settlement has already gone terminal, those cents are stranded: no
 * future wave can consume them (settleCycleMaturity refuses a terminal
 * settlement) and, until `releaseEscrowMaturityReservationInTx` below, nothing
 * could hand them back.
 *
 * The release primitive is POLICY-FREE. Deciding whether a given leftover is
 * abandoned or merely in flight lives in lib/escrow/maturity-leftover.ts —
 * see its header for why that distinction cannot be made from the reservation
 * row alone.
 *
 * Maturity payments dispatch (this task) ADDS the reversal counterpart:
 * postMaturityPayoutReversalLedgerEntryInTx writes MATURITY_PAYOUT_REVERSAL
 * (a positive credit that reopens the reservation to OPEN and nets the
 * settle-time MATURITY_PAYOUT debit) when an ESCROW-BACKED maturity payout
 * fails definitively — mirroring lib/escrow/ledger.ts's PAYOUT_REVERSAL
 * branch. A retry after a reversal re-consumes via postMaturityPayoutLedgerEntryInTx
 * under a fresh idempotency key.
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

/** A reversal amount exceeds the maturity reservation's consumedCents (there
 * was never that much drawn to reverse). Mirrors
 * ReservationReversalExceedsConsumedError for the settlement-keyed table. */
export class MaturityReservationReversalExceedsConsumedError extends EscrowError {
  constructor(reservationId: string, consumedCents: number, reverseCents: number) {
    super(
      `EscrowMaturityReservation ${reservationId} has ${consumedCents}c consumed, ` +
        `cannot reverse ${reverseCents}c`,
    );
  }
}

/**
 * A maturity ledger post short-circuited on an ALREADY-SPENT idempotency key.
 *
 * Round 5 (FIX 4): `postMaturityPayoutLedgerEntryInTx` /
 * `postMaturityPayoutReversalLedgerEntryInTx` return `{ duplicate: true }` on an
 * existing key WITHOUT touching the account or the reservation. Every caller in
 * this repo derives its key from a live count of the very legs it is about to
 * write, so a collision is UNREACHABLE today — which is exactly why silently
 * discarding the flag was dangerous: the first time a key space and its counter
 * ever diverged, the caller would report success against a debit that never
 * happened and the payout would send unbacked. Callers now raise this instead,
 * which rolls their transaction back and fails the dispatch closed.
 *
 * If you ever see this in production, the bug is in the KEY DERIVATION, not
 * here — do not "handle" it by treating a duplicate as success.
 */
export class DuplicateMaturityLedgerEntryError extends EscrowError {
  constructor(idempotencyKey: string, context: string) {
    super(
      `Maturity ledger entry for idempotencyKey ${idempotencyKey} already exists (${context}) — ` +
        `the caller's key derivation has diverged from the ledger. Refusing to report a ` +
        `draw/credit that this call did not make.`,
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

export interface GrowEscrowMaturityReservationInput {
  escrowAccountId: string;
  settlementId: string;
  /** Positive integer — reserved out of availableCents ON TOP of whatever this
   * settlement's reservation already holds. */
  additionalCents: number;
}

/**
 * Rolling settlement — grow an EXISTING settlement reservation in place so a
 * SUBSEQUENT wave can be funded against the same single (settlementId-unique)
 * row. Reserves `additionalCents` more out of availableCents (same CAS/lock
 * invariants as create), bumps the reservation's amountCents, and reopens it
 * to OPEN (a prior wave's full consume may have flipped it CONSUMED). Chosen
 * over relaxing the settlementId uniqueness so every existing
 * `findUnique({ settlementId })` caller — the consume, the reversal, the
 * dispatch probe — keeps working unchanged, and the one-to-one relation and
 * its additive migration stay intact. Idempotency of the WAVE itself lives in
 * the ledger key on the consume, not here: this only moves available→reserved.
 */
export async function growEscrowMaturityReservationInTx(
  tx: PrismaTx,
  input: GrowEscrowMaturityReservationInput,
): Promise<MaturityReservationRow> {
  if (!Number.isInteger(input.additionalCents) || input.additionalCents <= 0) {
    throw new InvalidLedgerEntryError(
      `maturity reservation additionalCents must be a positive integer, got ${input.additionalCents}`,
    );
  }
  if (input.additionalCents > MAX_ESCROW_AMOUNT_CENTS) {
    throw new EscrowAmountTooLargeError(input.additionalCents, MAX_ESCROW_AMOUNT_CENTS);
  }

  await acquireEscrowAccountLock(tx, input.escrowAccountId);

  const reservation = await tx.escrowMaturityReservation.findUnique({
    where: { settlementId: input.settlementId },
  });
  if (!reservation) throw new MaturityReservationNotFoundError(input.settlementId);
  if (reservation.escrowAccountId !== input.escrowAccountId) {
    throw new InvalidLedgerEntryError(
      `EscrowMaturityReservation ${reservation.id} belongs to EscrowAccount ` +
        `${reservation.escrowAccountId}, not the requested ${input.escrowAccountId}`,
    );
  }

  const account = await tx.escrowAccount.findUnique({ where: { id: input.escrowAccountId } });
  if (!account) throw new EscrowAccountNotFoundError(input.escrowAccountId);
  if (account.status === "FROZEN") throw new EscrowAccountFrozenError(account.id);

  const newAvailable = account.availableCents - input.additionalCents;
  if (newAvailable < 0) {
    throw new InsufficientEscrowError("available", account.availableCents, input.additionalCents);
  }

  const accountCas = await tx.escrowAccount.updateMany({
    where: { id: account.id, version: account.version, status: "ACTIVE" },
    data: {
      availableCents: newAvailable,
      reservedCents: account.reservedCents + input.additionalCents,
      version: { increment: 1 },
    },
  });
  if (accountCas.count !== 1) throw new StaleEscrowVersionError(account.id);

  // Exact-value guard on amountCents (the running total this write's math was
  // based on); reopen to OPEN and clear any resolvedAt a prior full consume set.
  const reservationCas = await tx.escrowMaturityReservation.updateMany({
    where: { id: reservation.id, amountCents: reservation.amountCents },
    data: {
      amountCents: reservation.amountCents + input.additionalCents,
      status: "OPEN",
      resolvedAt: null,
    },
  });
  if (reservationCas.count !== 1) throw new StaleEscrowVersionError(account.id);

  const updated = await tx.escrowMaturityReservation.findUnique({
    where: { settlementId: input.settlementId },
  });
  if (!updated) throw new MaturityReservationNotFoundError(input.settlementId);
  return updated;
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

export interface PostMaturityPayoutReversalLedgerEntryInput {
  escrowAccountId: string;
  settlementId: string;
  /** Positive integer — the amount to reverse back INTO the reservation (this
   * function keeps it positive for the ledger's signed-credit convention,
   * mirroring PAYOUT_REVERSAL's `amountCents > 0` rule). */
  amountCents: number;
  idempotencyKey: string;
  refType?: string | null;
  refId?: string | null;
  memo?: string | null;
}

/**
 * Reverse a maturity consume (parallel to postLedgerEntryInTx's
 * PAYOUT_REVERSAL branch, inlined here for tx.escrowMaturityReservation).
 * Credits reservedCents back, DECREMENTS lifetimePaidOutCents, and reopens
 * the EscrowMaturityReservation to OPEN UNCONDITIONALLY (a positive reversal
 * strictly increases remaining, so the row is always reopenable — valid from
 * ANY status, matching the close-time reversal's no-status-precondition CAS),
 * writing an immutable EscrowLedgerEntry (type MATURITY_PAYOUT_REVERSAL,
 * positive signed amount) idempotency-keyed so a retried reversal never
 * double-credits. Called on the ESCROW-BACKED dispatch path only when a
 * maturity payout fails definitively; a subsequent retry re-consumes via
 * postMaturityPayoutLedgerEntryInTx under a fresh key.
 */
export async function postMaturityPayoutReversalLedgerEntryInTx(
  tx: PrismaTx,
  input: PostMaturityPayoutReversalLedgerEntryInput,
): Promise<PostMaturityPayoutLedgerEntryResult> {
  if (!Number.isInteger(input.amountCents) || input.amountCents <= 0) {
    throw new InvalidLedgerEntryError(
      `maturity reversal amountCents must be a positive integer, got ${input.amountCents}`,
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

  const reverseCents = input.amountCents;
  if (reverseCents > reservation.consumedCents) {
    throw new MaturityReservationReversalExceedsConsumedError(
      reservation.id,
      reservation.consumedCents,
      reverseCents,
    );
  }

  const newReserved = account.reservedCents + reverseCents;
  const accountCas = await tx.escrowAccount.updateMany({
    where: { id: account.id, version: account.version, status: account.status },
    data: {
      reservedCents: newReserved,
      version: { increment: 1 },
      // Net less has actually left the account — mirror ledger.ts's H1 note.
      lifetimePaidOutCents: account.lifetimePaidOutCents - BigInt(reverseCents),
    },
  });
  if (accountCas.count !== 1) throw new StaleEscrowVersionError(account.id);

  const newConsumed = reservation.consumedCents - reverseCents;
  // A positive reversal STRICTLY increases remaining, so the reservation
  // ALWAYS reopens OPEN — never stays CONSUMED/RELEASED. No status
  // precondition (a reversal is valid from ANY status), exact-value guard on
  // the running total this write's math was based on.
  const reservationCas = await tx.escrowMaturityReservation.updateMany({
    where: { id: reservation.id, consumedCents: reservation.consumedCents },
    data: { consumedCents: newConsumed, status: "OPEN", resolvedAt: null },
  });
  if (reservationCas.count !== 1) throw new StaleEscrowVersionError(account.id);

  let entry: Awaited<ReturnType<PrismaTx["escrowLedgerEntry"]["findUniqueOrThrow"]>>;
  try {
    entry = await tx.escrowLedgerEntry.create({
      data: {
        escrowAccountId: input.escrowAccountId,
        brandId: account.brandId,
        type: "MATURITY_PAYOUT_REVERSAL",
        amountCents: reverseCents,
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

export interface ReleaseEscrowMaturityReservationInput {
  /** Keyed by settlement, like every other primitive in this file. */
  settlementId: string;
  /** Positive integer; defaults to the reservation's full remaining balance
   * (a total release). */
  amountCents?: number;
  /**
   * REQUIRED, mirroring `ReleaseEscrowReservationInput.idempotencyKey`. A
   * release writes NO ledger entry (spec §2.3 — the money never left the
   * account), so there is no ledger row to dedupe against; this key and
   * EscrowMaturityReservationReleaseEvent are release's OWN idempotency
   * mechanism. Without it a retried release double-credits `availableCents`.
   * Recommended shape: `maturity-release:${settlementId}:${attempt}`.
   */
  idempotencyKey: string;
  /** Per-leg provenance, mirrors EscrowLedgerEntry.refType/refId. */
  refType?: string | null;
  refId?: string | null;
}

export interface ReleaseEscrowMaturityReservationResult {
  reservation: MaturityReservationRow;
  account: AccountRow;
  /** true when an EscrowMaturityReservationReleaseEvent with this
   * idempotencyKey already existed — a pure replay ack, no bucket was
   * mutated. A double release is therefore a NO-OP, not a second credit. */
  duplicate: boolean;
}

/**
 * Release un-consumed cents from a maturity reservation back to
 * `availableCents` — the counterpart this table shipped without, and the
 * reason a leftover reservation could hold brand money that nothing would
 * ever consume. Byte-for-byte the same money-safety invariants as
 * `releaseEscrowReservationInTx` (lib/escrow/reservation.ts): advisory lock
 * first, idempotency check under that lock, FROZEN rejected, CAS on the
 * account's `version`+`status`, exact-value CAS on the reservation's running
 * totals, release-event row written in the SAME transaction as the bucket
 * move.
 *
 * NO LEDGER ENTRY, deliberately — and that is what keeps the reconciler
 * correct rather than what breaks it. `computeDerivedBalances`
 * (lib/escrow/ledger.ts) already replays THIS table's `releasedCents` into
 * `availableCents = ledgerSum - grossReserved + releasedSum` and
 * `reservedCents = grossReserved - releasedSum - consumedSum`. Moving
 * `releasedCents` up by X while moving the account's reserved down by X and
 * available up by X is therefore EXACTLY the derived replay, so
 * `assertEscrowInvariant` stays green with no ledger row. It also leaves
 * `reservationConsumedCents` untouched, so the consumed-vs-ledger-payout
 * cross-check is unaffected.
 *
 * ⚠️ THIS FUNCTION IS A PRIMITIVE AND ENFORCES NO CLAIMABILITY POLICY. It will
 * happily release cents that an in-flight payout is about to need. It must
 * NOT be called directly on a leftover — call
 * `releaseMaturityReservationLeftover` (lib/escrow/maturity-leftover.ts),
 * which re-derives claimability UNDER THIS SAME LOCK and refuses anything that
 * is not provably abandoned.
 */
export async function releaseEscrowMaturityReservationInTx(
  tx: PrismaTx,
  input: ReleaseEscrowMaturityReservationInput,
): Promise<ReleaseEscrowMaturityReservationResult> {
  const probe = await tx.escrowMaturityReservation.findUnique({
    where: { settlementId: input.settlementId },
  });
  if (!probe) throw new MaturityReservationNotFoundError(input.settlementId);

  await acquireEscrowAccountLock(tx, probe.escrowAccountId);

  // Idempotency FIRST, under the lock (mirrors postMaturityPayoutLedgerEntryInTx).
  const existingEvent = await tx.escrowMaturityReservationReleaseEvent.findUnique({
    where: { idempotencyKey: input.idempotencyKey },
  });
  if (existingEvent) {
    if (existingEvent.maturityReservationId !== probe.id) {
      throw new InvalidLedgerEntryError(
        `idempotencyKey ${input.idempotencyKey} was already used for a different maturity ` +
          `reservation (${existingEvent.maturityReservationId} != ${probe.id})`,
      );
    }
    const reservation = await tx.escrowMaturityReservation.findUniqueOrThrow({
      where: { id: probe.id },
    });
    const account = await tx.escrowAccount.findUniqueOrThrow({
      where: { id: reservation.escrowAccountId },
    });
    return { reservation, account, duplicate: true };
  }

  // Re-read under the lock — the probe above was taken before we held it.
  const reservation = await tx.escrowMaturityReservation.findUniqueOrThrow({
    where: { id: probe.id },
  });
  if (reservation.status !== "OPEN") {
    throw new MaturityReservationNotOpenError(reservation.id, reservation.status);
  }

  const remaining =
    reservation.amountCents - reservation.consumedCents - reservation.releasedCents;
  const releaseCents = input.amountCents ?? remaining;
  if (!Number.isInteger(releaseCents) || releaseCents <= 0) {
    throw new InvalidLedgerEntryError(
      `maturity release amountCents must be a positive integer, got ${releaseCents}`,
    );
  }
  if (releaseCents > remaining) {
    throw new MaturityReservationOverdrawError(reservation.id, remaining, releaseCents);
  }

  const account = await tx.escrowAccount.findUniqueOrThrow({
    where: { id: reservation.escrowAccountId },
  });
  // Same C3 rule the close-time release enforces: FROZEN blocks every
  // bucket-mutating write here (this file has no ADJUSTMENT escape hatch at
  // all — see the file header), so a frozen account is not drainable back to
  // `availableCents` via release either.
  if (account.status === "FROZEN") {
    throw new EscrowAccountFrozenError(account.id);
  }

  const newReserved = account.reservedCents - releaseCents;
  if (newReserved < 0) {
    throw new InsufficientEscrowError("reserved", account.reservedCents, releaseCents);
  }

  const accountCas = await tx.escrowAccount.updateMany({
    where: { id: account.id, version: account.version, status: "ACTIVE" },
    data: {
      reservedCents: newReserved,
      availableCents: account.availableCents + releaseCents,
      version: { increment: 1 },
    },
  });
  if (accountCas.count !== 1) throw new StaleEscrowVersionError(account.id);

  const newReleased = reservation.releasedCents + releaseCents;
  const remainingAfter = reservation.amountCents - reservation.consumedCents - newReleased;
  const reservationCas = await tx.escrowMaturityReservation.updateMany({
    // Exact-value guard on BOTH running totals, not just `status` — the
    // reservation-row analogue of the account's `version`, mirroring the
    // close-time release.
    where: {
      id: reservation.id,
      status: "OPEN",
      consumedCents: reservation.consumedCents,
      releasedCents: reservation.releasedCents,
    },
    data: {
      releasedCents: newReleased,
      ...(remainingAfter === 0 ? { status: "RELEASED", resolvedAt: new Date() } : {}),
    },
  });
  if (reservationCas.count !== 1) throw new StaleEscrowVersionError(account.id);

  // The event row is what makes this call idempotent — written in the SAME
  // transaction as the bucket mutation (atomic: both land or neither does).
  try {
    await tx.escrowMaturityReservationReleaseEvent.create({
      data: {
        maturityReservationId: reservation.id,
        idempotencyKey: input.idempotencyKey,
        amountCents: releaseCents,
        refType: input.refType ?? null,
        refId: input.refId ?? null,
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

  const updatedReservation = await tx.escrowMaturityReservation.findUniqueOrThrow({
    where: { id: reservation.id },
  });
  const updatedAccount = await tx.escrowAccount.findUniqueOrThrow({ where: { id: account.id } });
  return { reservation: updatedReservation, account: updatedAccount, duplicate: false };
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
