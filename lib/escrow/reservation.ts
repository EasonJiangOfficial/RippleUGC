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
 *   CONSUMED/RELEASED -> OPEN   a PAYOUT_REVERSAL un-consumes cents back
 *                       above 0 remaining (lib/escrow/ledger.ts; round 2, H1)
 *
 * ─── Consume is intentionally NOT exposed here (verification round 1, C1) ──
 * An earlier revision exported a standalone `consumeEscrowReservation` that
 * moved `reservedCents`/`consumedCents` with NO ledger entry — reconciliation
 * (the plain cached-vs-derived bucket check) stayed green because it never
 * looked at the ledger/reservation relationship, only at the bucket totals,
 * which a reservation-only mutation keeps internally consistent. That is a
 * silent money-movement bypass. Consumption (and its round-2 counterpart,
 * un-consumption via PAYOUT_REVERSAL) now lives ONLY inside
 * `postLedgerEntryInTx` (lib/escrow/ledger.ts) — there is no code path
 * anywhere that can move `reservedCents`/`consumedCents` without ALSO writing
 * the immutable ledger entry that explains why, in the SAME transaction.
 * `deriveEscrowBalances`/`assertEscrowInvariant` additionally cross-check
 * Σreservation.consumedCents against the ledger's net payout total as a
 * second, independent layer against the same bypass class.
 *
 * Release stays here and public: spec §2.3 explicitly models a release as
 * "no ledger line" (the money never left the account), so it has no
 * ledger-side invariant to violate the way consume did. Round 2 (M2) gives it
 * its OWN idempotency mechanism instead — see `EscrowReservationReleaseEvent`.
 */
import { prisma } from "@/lib/prisma";
import {
  EscrowAccountFrozenError,
  EscrowAccountNotFoundError,
  EscrowAmountTooLargeError,
  InsufficientEscrowError,
  InvalidLedgerEntryError,
  ReservationAmountMismatchError,
  ReservationNotFoundError,
  ReservationNotOpenError,
  ReservationOverdrawError,
  StaleEscrowVersionError,
} from "@/lib/escrow/errors";
import {
  acquireEscrowAccountLock,
  ESCROW_TX_OPTIONS,
  isUniqueConstraintError,
  MAX_ESCROW_AMOUNT_CENTS,
  type PrismaTx,
} from "@/lib/escrow/tx";

export interface CreateEscrowReservationInput {
  escrowAccountId: string;
  payCycleId: string;
  /** Reserved out of availableCents; must be a positive integer. Round 2
   * (coordinator decision): callers reserve GROSS + estimated rail fees, not
   * just the creator-net total — U3 computes the reserve amount, U7's
   * true-up reconciles the estimate against actuals. This primitive just
   * reserves whatever it's told. */
  amountCents: number;
}

type ReservationRow = Awaited<ReturnType<PrismaTx["escrowReservation"]["findUniqueOrThrow"]>>;
type AccountRow = Awaited<ReturnType<PrismaTx["escrowAccount"]["findUniqueOrThrow"]>>;

/**
 * Create-at-close (spec §3.3/D2). Idempotent on `payCycleId` — but ONLY for a
 * truly identical replay (round 2, H14): an existing OPEN row with the SAME
 * `amountCents` returns unchanged (safe to retry "top up, retry close" any
 * number of times); an existing row that is NOT OPEN (already resolved by a
 * prior close cycle) or whose `amountCents` differs from this request throws
 * — silently reusing a stale/terminal row would let a close proceed against
 * the WRONG reserved figure.
 *
 * `brandId` is NOT a caller input (round 2, M4) — always taken from the
 * fetched EscrowAccount, never trusted from the caller.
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
  // Round 3 (P0 suite #10/M8): reject BEFORE any read/write — see
  // lib/escrow/tx.ts's MAX_ESCROW_AMOUNT_CENTS doc comment.
  if (input.amountCents > MAX_ESCROW_AMOUNT_CENTS) {
    throw new EscrowAmountTooLargeError(input.amountCents, MAX_ESCROW_AMOUNT_CENTS);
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
    if (existing.status !== "OPEN") {
      throw new ReservationNotOpenError(existing.id, existing.status);
    }
    if (existing.amountCents !== input.amountCents) {
      throw new ReservationAmountMismatchError(
        input.payCycleId,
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
    // Round 2 (M1): `status` joins `version` in the CAS predicate — belt and
    // suspenders alongside the version bump every writer performs.
    where: { id: account.id, version: account.version, status: "ACTIVE" },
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
        // Round 2 (M4): server-derived, never caller-supplied.
        brandId: account.brandId,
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
  return prisma.$transaction(
    async (tx) => createEscrowReservationInTx(tx, input),
    ESCROW_TX_OPTIONS,
  );
}

export interface ReleaseEscrowReservationInput {
  reservationId: string;
  /** Positive integer; defaults to the reservation's full remaining balance
   * (a total release). */
  amountCents?: number;
  /**
   * Round 2 (M2): REQUIRED. A retried release call (a rail-switch, a job
   * re-run) with the SAME key is a no-op ack — release has no ledger entry
   * to dedupe against, so this is release's OWN idempotency mechanism (see
   * EscrowReservationReleaseEvent). Recommended shape:
   * `release:${reservationId}:${creatorId ?? "full"}:${attempt}`.
   */
  idempotencyKey: string;
  /** Per-leg provenance (M2), mirrors EscrowLedgerEntry.refType/refId. */
  refType?: string | null;
  refId?: string | null;
}

export interface ReleaseEscrowReservationResult {
  reservation: ReservationRow;
  account: AccountRow;
  /** true when an EscrowReservationReleaseEvent with this idempotencyKey
   * already existed — a pure replay ack, no bucket was mutated. */
  duplicate: boolean;
}

/**
 * Release (leg unfundable/ineligible, or the whole cycle's hold is freed):
 * moves `amountCents` back from `reservedCents` to `availableCents` — no
 * EscrowLedgerEntry (spec §2.3: a release is "no ledger line", the money
 * never left the account). Supports PARTIAL release for the same leg-by-leg
 * reason as consume. Round 2 (M2): idempotency-keyed via
 * EscrowReservationReleaseEvent, since there is no ledger row to dedupe
 * against otherwise — a retried release would otherwise double-credit
 * `availableCents`.
 */
export async function releaseEscrowReservationInTx(
  tx: PrismaTx,
  input: ReleaseEscrowReservationInput,
): Promise<ReleaseEscrowReservationResult> {
  const probe = await tx.escrowReservation.findUnique({ where: { id: input.reservationId } });
  if (!probe) throw new ReservationNotFoundError(input.reservationId);

  await acquireEscrowAccountLock(tx, probe.escrowAccountId);

  // Idempotency check FIRST, under the lock (mirrors postLedgerEntryInTx).
  const existingEvent = await tx.escrowReservationReleaseEvent.findUnique({
    where: { idempotencyKey: input.idempotencyKey },
  });
  if (existingEvent) {
    if (existingEvent.reservationId !== input.reservationId) {
      throw new InvalidLedgerEntryError(
        `idempotencyKey ${input.idempotencyKey} was already used for a different reservation ` +
          `(${existingEvent.reservationId} != ${input.reservationId})`,
      );
    }
    const reservation = await tx.escrowReservation.findUniqueOrThrow({
      where: { id: input.reservationId },
    });
    const account = await tx.escrowAccount.findUniqueOrThrow({
      where: { id: reservation.escrowAccountId },
    });
    return { reservation, account, duplicate: true };
  }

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
  // C3 (verification round 1): FROZEN blocks every bucket-mutating write
  // except an audited ADJUSTMENT (postLedgerEntryInTx's rule) — release had
  // no such guard, so a frozen account was still drainable back to
  // `availableCents` via release. Reject the same way create/postLedgerEntry
  // already do.
  if (account.status === "FROZEN") {
    throw new EscrowAccountFrozenError(account.id);
  }
  const newReserved = account.reservedCents - releaseCents;
  if (newReserved < 0) {
    throw new InsufficientEscrowError("reserved", account.reservedCents, releaseCents);
  }

  const accountCas = await tx.escrowAccount.updateMany({
    // Round 2 (M1): `status` joins `version` in the CAS predicate.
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
  const reservationCas = await tx.escrowReservation.updateMany({
    // Round 2 (M1): exact-value guard on BOTH running totals (not just
    // `status`) — re-validates the numbers this write's math was based on
    // haven't moved, the reservation-row analogue of the account's `version`.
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

  // The release event row is what makes this whole call idempotent — create
  // it in the SAME transaction as the bucket mutation above (atomic: either
  // both land or neither does).
  try {
    await tx.escrowReservationReleaseEvent.create({
      data: {
        reservationId: reservation.id,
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

  const updatedReservation = await tx.escrowReservation.findUniqueOrThrow({
    where: { id: reservation.id },
  });
  const updatedAccount = await tx.escrowAccount.findUniqueOrThrow({ where: { id: account.id } });
  return { reservation: updatedReservation, account: updatedAccount, duplicate: false };
}

export async function releaseEscrowReservation(
  input: ReleaseEscrowReservationInput,
): Promise<ReleaseEscrowReservationResult> {
  return prisma.$transaction(
    async (tx) => releaseEscrowReservationInTx(tx, input),
    ESCROW_TX_OPTIONS,
  );
}
