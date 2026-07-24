/**
 * Escrow epic (U1) — reservation lifecycle primitives (spec §2.3/§3.2).
 *
 * A reservation is a MUTABLE hold against EscrowAccount.availableCents,
 * created once per pay cycle at close (`payCycleId` is `@unique`). It is kept
 * as a separate table from EscrowLedgerEntry (not a ledger entry type)
 * because it resolves over TIME and in PARTS — the ledger stays strictly
 * append-only/immutable.
 *
 * Status transitions (see the schema.prisma doc comment for the
 * consumedCents/releasedCents fields — a deviation from the spec's literal
 * §2.3 field list, documented there and in the PR):
 *   OPEN -> CONSUMED   remaining hits 0 with releasedCents === 0 (every cent
 *                       of the reservation was paid out)
 *   OPEN -> RELEASED   remaining hits 0 with releasedCents > 0 (at least one
 *                       cent was freed back to available instead of paid)
 *
 * `consumeEscrowReservation` is the ONLY code path that ever decrements
 * EscrowAccount.reservedCents on a payout. `postLedgerEntry` (lib/escrow/
 * ledger.ts) calls it internally for PAYOUT/PAYOUT_FEE so there is exactly
 * ONE place that mutates reservedCents-on-consumption — never two competing
 * writers.
 */
import { prisma } from "@/lib/prisma";
import {
  EscrowAccountFrozenError,
  EscrowAccountNotFoundError,
  InsufficientEscrowError,
  InvalidLedgerEntryError,
  ReservationNotFoundError,
  ReservationNotOpenError,
  ReservationOverdrawError,
  StaleEscrowVersionError,
} from "@/lib/escrow/errors";
import { acquireEscrowAccountLock, isUniqueConstraintError, type PrismaTx } from "@/lib/escrow/tx";

export interface CreateEscrowReservationInput {
  escrowAccountId: string;
  brandId: string;
  payCycleId: string;
  /** Reserved out of availableCents; must be a positive integer. */
  amountCents: number;
}

type ReservationRow = Awaited<ReturnType<PrismaTx["escrowReservation"]["findUniqueOrThrow"]>>;
type AccountRow = Awaited<ReturnType<PrismaTx["escrowAccount"]["findUniqueOrThrow"]>>;

/**
 * Create-at-close (spec §3.3/D2). Idempotent on `payCycleId`: a retried close
 * for a cycle that already has a reservation returns the EXISTING row
 * unchanged (no double-reserve) — this is what makes "top up, retry close"
 * safe to call twice.
 */
export async function createEscrowReservationInTx(
  tx: PrismaTx,
  input: CreateEscrowReservationInput,
): Promise<ReservationRow> {
  if (!Number.isInteger(input.amountCents) || input.amountCents <= 0) {
    throw new InvalidLedgerEntryError(
      `reservation amountCents must be a positive integer, got ${input.amountCents}`,
    );
  }

  await acquireEscrowAccountLock(tx, input.escrowAccountId);

  const existing = await tx.escrowReservation.findUnique({
    where: { payCycleId: input.payCycleId },
  });
  if (existing) {
    if (existing.escrowAccountId !== input.escrowAccountId) {
      throw new InvalidLedgerEntryError(
        `PayCycle ${input.payCycleId} already has a reservation on a different EscrowAccount ` +
          `(${existing.escrowAccountId} != ${input.escrowAccountId})`,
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
    where: { id: account.id, version: account.version },
    data: {
      availableCents: newAvailable,
      reservedCents: account.reservedCents + input.amountCents,
      version: { increment: 1 },
    },
  });
  if (accountCas.count !== 1) throw new StaleEscrowVersionError(account.id);

  try {
    return await tx.escrowReservation.create({
      data: {
        escrowAccountId: input.escrowAccountId,
        brandId: input.brandId,
        payCycleId: input.payCycleId,
        amountCents: input.amountCents,
      },
    });
  } catch (err) {
    if (isUniqueConstraintError(err)) {
      // payCycleId race — unreachable under the account lock in production
      // (both racers would serialize on it), kept as a defense-in-depth
      // backstop for a `tx` mock that skips the lock.
      const raced = await tx.escrowReservation.findUnique({
        where: { payCycleId: input.payCycleId },
      });
      if (raced) return raced;
    }
    throw err;
  }
}

export async function createEscrowReservation(
  input: CreateEscrowReservationInput,
): Promise<ReservationRow> {
  return prisma.$transaction(async (tx) => createEscrowReservationInTx(tx, input));
}

export interface ConsumeEscrowReservationInput {
  reservationId: string;
  /** Positive integer — how much of the OPEN reservation this leg consumes. */
  amountCents: number;
}

export interface ConsumeEscrowReservationResult {
  reservation: ReservationRow;
  account: AccountRow;
}

/**
 * Consume (payout leg succeeded): moves `amountCents` from `reservedCents`
 * out of the account entirely (the money left — a PAYOUT/PAYOUT_FEE ledger
 * entry records WHY; see lib/escrow/ledger.ts) and marks that much of the
 * reservation consumed. Supports PARTIAL consumption — one reservation covers
 * a whole cycle, resolved leg-by-leg by the disbursement router (a later
 * unit).
 */
export async function consumeEscrowReservationInTx(
  tx: PrismaTx,
  input: ConsumeEscrowReservationInput,
): Promise<ConsumeEscrowReservationResult> {
  if (!Number.isInteger(input.amountCents) || input.amountCents <= 0) {
    throw new InvalidLedgerEntryError(
      `consume amountCents must be a positive integer, got ${input.amountCents}`,
    );
  }

  const probe = await tx.escrowReservation.findUnique({ where: { id: input.reservationId } });
  if (!probe) throw new ReservationNotFoundError(input.reservationId);

  await acquireEscrowAccountLock(tx, probe.escrowAccountId);

  // Re-read FRESH under the lock — `probe` above only located the account.
  const reservation = await tx.escrowReservation.findUniqueOrThrow({
    where: { id: input.reservationId },
  });
  if (reservation.status !== "OPEN") {
    throw new ReservationNotOpenError(reservation.id, reservation.status);
  }
  const remaining =
    reservation.amountCents - reservation.consumedCents - reservation.releasedCents;
  if (input.amountCents > remaining) {
    throw new ReservationOverdrawError(reservation.id, remaining, input.amountCents);
  }

  const account = await tx.escrowAccount.findUniqueOrThrow({
    where: { id: reservation.escrowAccountId },
  });
  const newReserved = account.reservedCents - input.amountCents;
  if (newReserved < 0) {
    throw new InsufficientEscrowError("reserved", account.reservedCents, input.amountCents);
  }

  const accountCas = await tx.escrowAccount.updateMany({
    where: { id: account.id, version: account.version },
    data: {
      reservedCents: newReserved,
      version: { increment: 1 },
      lifetimePaidOutCents: account.lifetimePaidOutCents + input.amountCents,
    },
  });
  if (accountCas.count !== 1) throw new StaleEscrowVersionError(account.id);

  const newConsumed = reservation.consumedCents + input.amountCents;
  const remainingAfter = reservation.amountCents - newConsumed - reservation.releasedCents;
  // See file-header note: CONSUMED only if nothing was ever released; a mix
  // (some released, all the rest consumed) still terminalizes RELEASED.
  const terminalStatus = reservation.releasedCents > 0 ? "RELEASED" : "CONSUMED";
  const reservationCas = await tx.escrowReservation.updateMany({
    where: { id: reservation.id, status: "OPEN" },
    data: {
      consumedCents: newConsumed,
      ...(remainingAfter === 0 ? { status: terminalStatus, resolvedAt: new Date() } : {}),
    },
  });
  if (reservationCas.count !== 1) throw new StaleEscrowVersionError(account.id);

  const updatedReservation = await tx.escrowReservation.findUniqueOrThrow({
    where: { id: reservation.id },
  });
  const updatedAccount = await tx.escrowAccount.findUniqueOrThrow({ where: { id: account.id } });
  return { reservation: updatedReservation, account: updatedAccount };
}

export async function consumeEscrowReservation(
  input: ConsumeEscrowReservationInput,
): Promise<ConsumeEscrowReservationResult> {
  return prisma.$transaction(async (tx) => consumeEscrowReservationInTx(tx, input));
}

export interface ReleaseEscrowReservationInput {
  reservationId: string;
  /** Positive integer; defaults to the reservation's full remaining balance
   * (a total release). */
  amountCents?: number;
}

export interface ReleaseEscrowReservationResult {
  reservation: ReservationRow;
  account: AccountRow;
}

/**
 * Release (leg unfundable/ineligible, or the whole cycle's hold is freed):
 * moves `amountCents` back from `reservedCents` to `availableCents` — no
 * ledger entry (spec §2.3: a release is "no ledger line", the money never
 * left the account). Supports PARTIAL release for the same leg-by-leg reason
 * as consume.
 */
export async function releaseEscrowReservationInTx(
  tx: PrismaTx,
  input: ReleaseEscrowReservationInput,
): Promise<ReleaseEscrowReservationResult> {
  const probe = await tx.escrowReservation.findUnique({ where: { id: input.reservationId } });
  if (!probe) throw new ReservationNotFoundError(input.reservationId);

  await acquireEscrowAccountLock(tx, probe.escrowAccountId);

  const reservation = await tx.escrowReservation.findUniqueOrThrow({
    where: { id: input.reservationId },
  });
  if (reservation.status !== "OPEN") {
    throw new ReservationNotOpenError(reservation.id, reservation.status);
  }
  const remaining =
    reservation.amountCents - reservation.consumedCents - reservation.releasedCents;
  const releaseCents = input.amountCents ?? remaining;
  if (!Number.isInteger(releaseCents) || releaseCents <= 0) {
    throw new InvalidLedgerEntryError(
      `release amountCents must be a positive integer, got ${releaseCents}`,
    );
  }
  if (releaseCents > remaining) {
    throw new ReservationOverdrawError(reservation.id, remaining, releaseCents);
  }

  const account = await tx.escrowAccount.findUniqueOrThrow({
    where: { id: reservation.escrowAccountId },
  });
  const newReserved = account.reservedCents - releaseCents;
  if (newReserved < 0) {
    throw new InsufficientEscrowError("reserved", account.reservedCents, releaseCents);
  }

  const accountCas = await tx.escrowAccount.updateMany({
    where: { id: account.id, version: account.version },
    data: {
      reservedCents: newReserved,
      availableCents: account.availableCents + releaseCents,
      version: { increment: 1 },
    },
  });
  if (accountCas.count !== 1) throw new StaleEscrowVersionError(account.id);

  const newReleased = reservation.releasedCents + releaseCents;
  const remainingAfter = reservation.amountCents - reservation.consumedCents - newReleased;
  const reservationCas = await tx.escrowReservation.updateMany({
    where: { id: reservation.id, status: "OPEN" },
    data: {
      releasedCents: newReleased,
      ...(remainingAfter === 0 ? { status: "RELEASED", resolvedAt: new Date() } : {}),
    },
  });
  if (reservationCas.count !== 1) throw new StaleEscrowVersionError(account.id);

  const updatedReservation = await tx.escrowReservation.findUniqueOrThrow({
    where: { id: reservation.id },
  });
  const updatedAccount = await tx.escrowAccount.findUniqueOrThrow({ where: { id: account.id } });
  return { reservation: updatedReservation, account: updatedAccount };
}

export async function releaseEscrowReservation(
  input: ReleaseEscrowReservationInput,
): Promise<ReleaseEscrowReservationResult> {
  return prisma.$transaction(async (tx) => releaseEscrowReservationInTx(tx, input));
}
