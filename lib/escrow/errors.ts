/**
 * Escrow epic (U1) — typed errors for the ledger core.
 *
 * Every failure mode below is a REJECT, never a silent clamp: `lib/escrow`
 * never writes a partial or corrective row on its own initiative. Callers
 * (future units — deposits, close-time reservation, the disbursement router)
 * decide how to react (retry, alert, hold).
 */

export class EscrowError extends Error {
  constructor(message: string) {
    super(message);
    this.name = new.target.name;
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

/** No EscrowAccount row exists for the given id/brandId. */
export class EscrowAccountNotFoundError extends EscrowError {
  constructor(identifier: string) {
    super(`EscrowAccount not found: ${identifier}`);
  }
}

/**
 * A bucket-mutating write would drive availableCents or reservedCents below
 * zero. Thrown BEFORE any row is touched — the caller's transaction rolls
 * back with nothing written. Covers both "reservation would overdraw
 * available" and "ledger debit would overdraw the affected bucket".
 */
export class InsufficientEscrowError extends EscrowError {
  constructor(
    public readonly bucket: "available" | "reserved",
    public readonly haveCents: number,
    public readonly requestedCents: number,
  ) {
    super(
      `Insufficient escrow ${bucket} balance: have ${haveCents}c, requested ${requestedCents}c`,
    );
  }
}

/** A write targeted a FROZEN account with an entry type other than ADJUSTMENT. */
export class EscrowAccountFrozenError extends EscrowError {
  constructor(escrowAccountId: string) {
    super(`EscrowAccount ${escrowAccountId} is FROZEN — only ADJUSTMENT entries are allowed`);
  }
}

/**
 * Optimistic-concurrency guard tripped: the account's `version` moved between
 * this call's read and its guarded `updateMany`, so the write matched 0 rows.
 * On real Postgres this should be exceedingly rare (the per-account advisory
 * lock already serializes same-account writers) — this is the defense-in-depth
 * layer, and the primary layer whenever the lock is skipped (light unit-test
 * mocks with no `$executeRaw`). Callers should retry the whole operation.
 */
export class StaleEscrowVersionError extends EscrowError {
  constructor(escrowAccountId: string) {
    super(`EscrowAccount ${escrowAccountId} version changed concurrently — retry`);
  }
}

/** amountCents violates the sign/zero rule for its EscrowEntryType, or a
 * required field for the type (createdById for ADJUSTMENT, reservationId for
 * PAYOUT/PAYOUT_FEE) is missing. */
export class InvalidLedgerEntryError extends EscrowError {}

/**
 * Round-3 hardening (P0 suite #10/M8): a single ledger-entry or reservation
 * amount exceeded `MAX_ESCROW_AMOUNT_CENTS` (lib/escrow/tx.ts). Rejected
 * BEFORE any read or write — catches an absurd/malformed amount with a
 * typed, readable error instead of letting it reach an int4 bucket column
 * and fail as a raw Postgres `22003` ("integer out of range") mid-transaction.
 */
export class EscrowAmountTooLargeError extends EscrowError {
  constructor(
    public readonly amountCents: number,
    public readonly maxAmountCents: number,
  ) {
    super(
      `amountCents ${amountCents} exceeds the maximum single-entry amount of ` +
        `${maxAmountCents}c ($${(maxAmountCents / 100).toLocaleString()})`,
    );
  }
}

/** reservationId referenced a row that does not exist (or belongs to a
 * different EscrowAccount than the entry's escrowAccountId). */
export class ReservationNotFoundError extends EscrowError {
  constructor(reservationId: string) {
    super(`EscrowReservation not found: ${reservationId}`);
  }
}

/** A consume/release targeted a reservation that is not OPEN. */
export class ReservationNotOpenError extends EscrowError {
  constructor(reservationId: string, status: string) {
    super(`EscrowReservation ${reservationId} is ${status}, not OPEN`);
  }
}

/**
 * C2 (verification round 1): a PAYOUT/PAYOUT_FEE ledger entry named
 * `escrowAccountId` X but its `reservationId` actually belongs to a
 * DIFFERENT account Y. Without this check, postLedgerEntryInTx would happily
 * discover Y from the reservation row and debit Y's reservedCents while
 * writing a ledger row that CLAIMS to be against X — a cross-account
 * misattribution. Thrown before any bucket is touched.
 */
export class ReservationAccountMismatchError extends EscrowError {
  constructor(reservationId: string, reservationAccountId: string, requestedAccountId: string) {
    super(
      `EscrowReservation ${reservationId} belongs to EscrowAccount ${reservationAccountId}, ` +
        `not the requested ${requestedAccountId}`,
    );
  }
}

/** A consume/release amount exceeds the reservation's remaining (unconsumed,
 * unreleased) balance. */
export class ReservationOverdrawError extends EscrowError {
  constructor(reservationId: string, remainingCents: number, requestedCents: number) {
    super(
      `EscrowReservation ${reservationId} has ${remainingCents}c remaining, requested ${requestedCents}c`,
    );
  }
}

/**
 * Round-2 hardening (H1): a PAYOUT_REVERSAL tried to un-consume more than the
 * reservation's CURRENT `consumedCents` — you cannot reverse money that was
 * never marked consumed in the first place.
 */
export class ReservationReversalExceedsConsumedError extends EscrowError {
  constructor(reservationId: string, consumedCents: number, requestedCents: number) {
    super(
      `EscrowReservation ${reservationId} has only ${consumedCents}c consumed, ` +
        `cannot reverse ${requestedCents}c`,
    );
  }
}

/**
 * Round-2 hardening (H14): `createEscrowReservationInTx` found an EXISTING
 * row for this `payCycleId`, but it is either not OPEN (a terminal
 * CONSUMED/RELEASED reservation from a prior, already-resolved close — a NEW
 * reservation attempt for the same cycle after resolution is a bug, not a
 * retry) or its `amountCents` differs from the request (the recomputed owed
 * total changed since the last close attempt — silently returning the STALE
 * amount would let a close proceed against a wrong reserved figure). Only an
 * identical-amount OPEN row is a true idempotent replay.
 */
export class ReservationAmountMismatchError extends EscrowError {
  constructor(payCycleId: string, existingAmountCents: number, requestedAmountCents: number) {
    super(
      `PayCycle ${payCycleId} already has a reservation for ${existingAmountCents}c, ` +
        `requested ${requestedAmountCents}c — not an idempotent replay`,
    );
  }
}

/**
 * Round-2 hardening (M3): an idempotencyKey hit an EXISTING ledger row whose
 * (type, amountCents, refType, refId) diverges from the current request. A
 * true retry re-derives an IDENTICAL payload from the same key — a mismatch
 * means either a key collision bug (two different operations computed the
 * same key) or a caller retrying with different data under the same key.
 * Either way, silently returning the stale row as `{duplicate: true}` would
 * hide a real operation that never happened; this throws instead.
 */
export class IdempotencyPayloadMismatchError extends EscrowError {
  constructor(idempotencyKey: string, field: string, existing: unknown, requested: unknown) {
    super(
      `idempotencyKey ${idempotencyKey} already used with a different payload: ` +
        `${field} was ${JSON.stringify(existing)}, requested ${JSON.stringify(requested)}`,
    );
  }
}

/** deriveEscrowBalances(accountId) disagrees with the cached buckets. */
export class EscrowInvariantViolationError extends EscrowError {
  constructor(
    public readonly escrowAccountId: string,
    public readonly cached: { availableCents: number; reservedCents: number },
    public readonly derived: { availableCents: number; reservedCents: number },
  ) {
    super(
      `EscrowAccount ${escrowAccountId} cached/derived mismatch: ` +
        `cached available=${cached.availableCents} reserved=${cached.reservedCents}, ` +
        `derived available=${derived.availableCents} reserved=${derived.reservedCents}`,
    );
  }
}

/**
 * C1(a) (verification round 1): Σ(EscrowReservation.consumedCents) across the
 * account disagrees with the ledger's NET payout debits — Σ|PAYOUT +
 * PAYOUT_FEE| minus Σ(PAYOUT_REVERSAL) (round 2, H1: a reversal un-consumes,
 * so it must net out of this check too). In normal operation these are
 * always equal — postLedgerEntryInTx's reserved-bucket branch is the ONLY
 * path that ever moves either, and it moves both together in the SAME
 * transaction. A mismatch here means some code path moved a reservation's
 * consumedCents without a matching ledger entry (or vice versa) — the exact
 * bypass class the reservedCents/availableCents cache check alone cannot
 * detect, since a reservation-only mutation never touches a ledger row and
 * can leave the plain cached-vs-derived bucket check green.
 */
export class EscrowConsumptionMismatchError extends EscrowError {
  constructor(
    public readonly escrowAccountId: string,
    public readonly reservationConsumedCents: number,
    public readonly ledgerPayoutDebitCents: number,
  ) {
    super(
      `EscrowAccount ${escrowAccountId} consumption mismatch: ` +
        `Σreservation.consumedCents=${reservationConsumedCents} != ` +
        `net Σ|PAYOUT+PAYOUT_FEE| - ΣPAYOUT_REVERSAL ledger=${ledgerPayoutDebitCents}`,
    );
  }
}
