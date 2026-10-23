/**
 * Hyper Credits — typed errors.
 *
 * A leaf module: imports NOTHING (not even Prisma), so every other file in
 * lib/credits can import it without a cycle and without widening the module
 * closure the worker has to load.
 *
 * ─── WHAT THROWS vs WHAT RETURNS A TYPED RESULT ──────────────────────────
 * This distinction is a product requirement, not a style choice.
 *
 * An EXPECTED business outcome that the UI must RENDER is returned as a typed
 * result, never thrown — specifically an insufficient balance, which the spec
 * says must BLOCK the schedule while surfacing a buy-top-ups upsell. Throwing
 * there would force every call site into a try/catch that reconstructs the
 * upsell numbers from an error message. See `DebitCreditsResult` in
 * lib/credits/debit.ts.
 *
 * `InsufficientCreditsError` below therefore exists for the LOW-LEVEL ledger
 * writer (`postCreditEntry`), which is a primitive with no UI: a caller that
 * hand-posts a DEBIT bigger than the balance has made a programming error and
 * should get an exception. The high-level `debitCredits` checks the balance
 * first and returns the typed refusal instead.
 *
 * Everything else — bad input, a stale CAS, a corrupted cache, an over-refund —
 * is a bug or a race, and throws.
 */

/** Base class so a caller can catch every credit-domain error at once. */
export class CreditError extends Error {
  constructor(message: string) {
    super(message);
    this.name = new.target.name;
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

export class CreditAccountNotFoundError extends CreditError {
  constructor(readonly creditAccountId: string) {
    super(`CreditAccount ${creditAccountId} not found`);
  }
}

export class CreditAccountFrozenError extends CreditError {
  constructor(readonly creditAccountId: string) {
    super(
      `CreditAccount ${creditAccountId} is FROZEN — only an audited ADJUSTMENT may be posted`,
    );
  }
}

/** Malformed input: zero/fractional amount, wrong sign for the type, missing
 *  createdById on an ADJUSTMENT, unknown billable action, empty cycleKey. */
export class InvalidCreditEntryError extends CreditError {}

/**
 * A DEBIT/EXPIRY would take `balanceCredits` below zero. There is no overdraft
 * and no auto-purchase. Thrown by the low-level writer; `debitCredits` converts
 * the expected case into a typed `INSUFFICIENT_CREDITS` result instead — see
 * this file's header.
 */
export class InsufficientCreditsError extends CreditError {
  constructor(
    readonly balanceCredits: number,
    readonly requestedCredits: number,
  ) {
    super(
      `insufficient credits: balance ${balanceCredits}, requested ${requestedCredits} ` +
        `(shortfall ${requestedCredits - balanceCredits})`,
    );
  }
}

/**
 * A replayed `idempotencyKey` arrived with a DIFFERENT payload, so it is not a
 * true retry — acking it would silently apply the wrong charge. Mirrors escrow's
 * round-2 M3 hardening.
 */
export class IdempotencyPayloadMismatchError extends CreditError {
  constructor(
    readonly idempotencyKey: string,
    readonly field: string,
    readonly existing: unknown,
    readonly requested: unknown,
  ) {
    super(
      `idempotencyKey ${idempotencyKey} replayed with a different ${field}: ` +
        `existing ${String(existing)} != requested ${String(requested)}`,
    );
  }
}

/**
 * The account's `version` moved between this writer's read and its guarded
 * write — a concurrent writer won.
 *
 * RETRY CONTRACT: nothing was written (Prisma rolls the whole transaction back
 * on any thrown error), so the caller retries the WHOLE operation from scratch,
 * re-reading anything it computed from a pre-transaction read. Never re-issue
 * just the write.
 */
export class StaleCreditVersionError extends CreditError {
  constructor(readonly creditAccountId: string) {
    super(
      `CreditAccount ${creditAccountId}: optimistic-concurrency CAS matched 0 rows ` +
        `(a concurrent writer committed first). Nothing was written — retry the whole operation.`,
    );
  }
}

/** The cached balance (or a lifetime rollup) no longer equals the value derived
 *  by replaying the entries. Something bypassed the ledger writer. */
export class CreditInvariantViolationError extends CreditError {
  constructor(
    readonly creditAccountId: string,
    // ⚠️ `number`, NOT `bigint`, SINCE 2026-08-12 — both rollups can hold a
    // fractional value now (a per-platform PREMIUM_POST debit, or the
    // fractional trial grant), so a `bigint` can no longer represent them.
    readonly cached: { balanceCredits: number; lifetimeGrantedCredits: number; lifetimeSpentCredits: number },
    readonly derived: { balanceCredits: number; lifetimeGrantedCredits: number; lifetimeSpentCredits: number },
  ) {
    super(
      `CreditAccount ${creditAccountId} FAILED RECONCILIATION — cached values do not match a ` +
        `replay of the ledger. cached: balance=${cached.balanceCredits} ` +
        `granted=${cached.lifetimeGrantedCredits} spent=${cached.lifetimeSpentCredits}; ` +
        `derived: balance=${derived.balanceCredits} granted=${derived.lifetimeGrantedCredits} ` +
        `spent=${derived.lifetimeSpentCredits}`,
    );
  }
}

/** A refund would exceed what was ever DEBITED for that (refType, refId). */
export class RefundExceedsChargeError extends CreditError {
  constructor(
    readonly refType: string,
    readonly refId: string,
    readonly refundableCredits: number,
    readonly requestedCredits: number,
  ) {
    super(
      `refund of ${requestedCredits} exceeds the ${refundableCredits} still refundable for ` +
        `${refType}/${refId} — a refund can never return more than was charged for that reference`,
    );
  }
}

/** An entry references a rate-table version that is not registered, so its
 *  price can no longer be explained. */
export class UnknownRateVersionError extends CreditError {
  constructor(readonly version: number) {
    super(
      `unknown credit rate-table version ${version} — every historical version must stay ` +
        `registered in lib/credits/rates.ts so a past charge remains explainable`,
    );
  }
}

/** A single operation's magnitude exceeds the sane per-operation ceiling. */
export class CreditAmountTooLargeError extends CreditError {
  constructor(
    readonly amountCredits: number,
    readonly maxCredits: number,
  ) {
    super(
      `credit amount ${amountCredits} exceeds the per-operation ceiling of ${maxCredits} ` +
        `(see MAX_CREDIT_AMOUNT in lib/credits/tx.ts)`,
    );
  }
}

/**
 * A NEW debit for an action credits no longer pay for. Owner, 2026-10-21:
 * *"disable the credits system except for editing"*. `debitCreditsInTx`
 * throws this for anything other than `EDIT`, before any read or ledger
 * write. Past ledger rows for the retired actions stay and still render.
 */
export class CreditActionRetiredError extends CreditError {
  constructor(readonly action: string) {
    super(`Credits pay for editing only; "${action}" is no longer charged`);
  }
}
