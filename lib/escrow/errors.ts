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

/** A consume/release amount exceeds the reservation's remaining (unconsumed,
 * unreleased) balance. */
export class ReservationOverdrawError extends EscrowError {
  constructor(reservationId: string, remainingCents: number, requestedCents: number) {
    super(
      `EscrowReservation ${reservationId} has ${remainingCents}c remaining, requested ${requestedCents}c`,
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
