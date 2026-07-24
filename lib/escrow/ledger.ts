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
 *   - DEPOSIT, DEPOSIT_FEE, REFUND_TO_BRAND, ADJUSTMENT       -> availableCents
 *   - PAYOUT, PAYOUT_FEE, PAYOUT_REVERSAL (REQUIRE reservationId) -> reservedCents,
 *     via reservation-consumption/un-consumption logic INLINED below
 *     (verification round 1, C1: previously delegated to a standalone,
 *     separately-exported `consumeEscrowReservationInTx` — that function was
 *     ALSO independently callable with no ledger entry, a silent
 *     money-movement bypass reconciliation couldn't see. Consumption has
 *     exactly ONE call site anywhere in the codebase: here.)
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
 * description for the worked algebra. `consumedCents` (the reservation's own
 * cache) nets PAYOUT_REVERSAL credits in automatically since a reversal
 * DECREASES it directly (round 2, H1) — the formula above is unchanged.
 *
 * That available/reserved check alone CANNOT catch a reservation-only
 * mutation with no matching ledger row (C1) — a reservation's consumedCents
 * and the account's reservedCents move together and stay internally
 * consistent even with zero ledger entries. `assertEscrowInvariant` therefore
 * runs a SECOND, independent cross-check: Σreservation.consumedCents must
 * equal the ledger's NET payout total (Σ|PAYOUT+PAYOUT_FEE| − ΣPAYOUT_REVERSAL).
 * In normal operation (consumption/un-consumption only ever happens inside
 * this file's reserved-bucket branch, which writes both in the same
 * transaction) these are always equal by construction; a mismatch means some
 * path bypassed postLedgerEntryInTx entirely.
 *
 * ─── H1 (round 2) — the reopen/un-consume call contract for U4 ─────────────
 * A leg that bounces AFTER its PAYOUT/PAYOUT_FEE already posted (ACH R01,
 * Wise/PayPal reversal, Stripe `transfer.reversed`) is un-done by posting a
 * PAYOUT_REVERSAL against the SAME reservationId:
 *
 *   postLedgerEntry({
 *     escrowAccountId, type: "PAYOUT_REVERSAL",
 *     amountCents: <positive — the amount to un-consume, up to what was
 *                    consumed for this leg; typically the ORIGINAL PAYOUT's
 *                    |amountCents|, or less for a partial reversal>,
 *     reservationId,
 *     idempotencyKey: `reversal:${originalPayoutEntryId}` (deterministic —
 *                    a redelivered webhook re-derives the SAME key and is a
 *                    no-op replay, never a double-reversal),
 *     refType: "PAYOUT_TRANSFER", refId: <the bounced leg's id>,
 *   })
 *
 * Effect: `reservedCents` credits back by `amountCents`; the reservation's
 * `consumedCents` decreases by the same amount and its `status` ALWAYS
 * returns to OPEN (a positive reversal strictly increases `remainingCents`
 * from whatever it was — see the worked proof in this file's git history /
 * PR description — so a CONSUMED or RELEASED reservation always reopens).
 * U4 can then retry the leg (a fresh PAYOUT against the now-reopened
 * reservation) or release the reopened remainder if it gives up on the leg.
 * A reversal can NEVER exceed the reservation's CURRENT `consumedCents`
 * (ReservationReversalExceedsConsumedError) — you cannot un-consume more
 * than was ever consumed.
 *
 * ─── Concurrency ─────────────────────────────────────────────────────────
 * Two guards, defense-in-depth:
 *   1. A per-account Postgres advisory lock (lib/escrow/tx.ts), taken as the
 *      FIRST statement inside the transaction — the PRIMARY guard on real
 *      Postgres. Best-effort-skipped for `$executeRaw`-less unit-test mocks.
 *   2. An optimistic-concurrency `version` column on EscrowAccount (PLUS
 *      `status` in the same CAS predicate — round 2, M1): every
 *      bucket-mutating write is a `WHERE id = ? AND version = ? AND status = ?`
 *      CAS `updateMany`; a 0-row result throws StaleEscrowVersionError. This
 *      is what a unit test without real Postgres locking exercises directly.
 * Every stand-alone entrypoint also sets explicit `{maxWait, timeout}`
 * (round 2, M6/M7 — see lib/escrow/tx.ts `ESCROW_TX_OPTIONS` for the caller
 * retry contract), and `assertEscrowInvariant` additionally runs its own
 * read under `RepeatableRead` isolation + the account's advisory lock when no
 * caller-owned transaction is supplied (M7) — a plain multi-query read under
 * the Postgres default READ COMMITTED could otherwise straddle a concurrent
 * commit and report drift that never actually existed at any single instant.
 */
import { Prisma, type EscrowEntryType } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import {
  EscrowAccountFrozenError,
  EscrowAccountNotFoundError,
  EscrowAmountTooLargeError,
  EscrowConsumptionMismatchError,
  EscrowInvariantViolationError,
  IdempotencyPayloadMismatchError,
  InsufficientEscrowError,
  InvalidLedgerEntryError,
  ReservationAccountMismatchError,
  ReservationNotFoundError,
  ReservationNotOpenError,
  ReservationOverdrawError,
  ReservationReversalExceedsConsumedError,
  StaleEscrowVersionError,
} from "@/lib/escrow/errors";
import {
  acquireEscrowAccountLock,
  ESCROW_TX_OPTIONS,
  isUniqueConstraintError,
  MAX_ESCROW_AMOUNT_CENTS,
  type PrismaTx,
} from "@/lib/escrow/tx";

export type { PrismaTx } from "@/lib/escrow/tx";

const AVAILABLE_BUCKET_TYPES: readonly EscrowEntryType[] = [
  "DEPOSIT",
  "DEPOSIT_FEE",
  "REFUND_TO_BRAND",
  "ADJUSTMENT",
];
// PAYOUT_REVERSAL is round 2 (H1) — it shares PAYOUT/PAYOUT_FEE's bucket
// (reservedCents) but is a CREDIT, not a debit.
const RESERVED_BUCKET_TYPES: readonly EscrowEntryType[] = [
  "PAYOUT",
  "PAYOUT_FEE",
  "PAYOUT_REVERSAL",
];
// Pay stack 3: the maturity-settlement counterparts of the 3 types above —
// SAME reservedCents bucket (an EscrowMaturityReservation holds against the
// same real escrowed money pool an EscrowReservation does), drawn against a
// DIFFERENT reservation table (EscrowMaturityReservation, keyed by
// settlementId). postLedgerEntryInTx below does NOT post these (they're
// written by lib/escrow/maturity-reservation.ts's own parallel posting
// function, mirroring the reservation-CREATE split for the same reason:
// EscrowLedgerEntry carries no reservationId FK column to dispatch on
// polymorphically) — but computeDerivedBalances MUST still replay them
// here, since they mutate the SAME EscrowAccount.reservedCents/
// availableCents cached columns this function reconstructs.
const MATURITY_RESERVED_BUCKET_TYPES: readonly EscrowEntryType[] = [
  "MATURITY_PAYOUT",
  "MATURITY_PAYOUT_FEE",
  "MATURITY_PAYOUT_REVERSAL",
];

export interface PostLedgerEntryInput {
  escrowAccountId: string;
  type: EscrowEntryType;
  /** SIGNED cents — see the per-type sign rules enforced below. */
  amountCents: number;
  /** Must equal the account's currency (round 2, M9); omit to use the
   * account's own currency (the common case — USD-only v1). */
  currency?: string;
  refType?: string | null;
  refId?: string | null;
  idempotencyKey: string;
  memo?: string | null;
  /** REQUIRED (audited) for ADJUSTMENT; ignored for every other type. */
  createdById?: string | null;
  /** REQUIRED for PAYOUT / PAYOUT_FEE / PAYOUT_REVERSAL (the reservation
   * this leg draws from / un-consumes); FORBIDDEN for every other type. */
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
  // Round 3 (P0 suite #10/M8): reject BEFORE any read/write — see
  // lib/escrow/tx.ts's MAX_ESCROW_AMOUNT_CENTS doc comment.
  if (Math.abs(input.amountCents) > MAX_ESCROW_AMOUNT_CENTS) {
    throw new EscrowAmountTooLargeError(input.amountCents, MAX_ESCROW_AMOUNT_CENTS);
  }
  switch (input.type) {
    case "DEPOSIT":
    case "PAYOUT_REVERSAL":
      if (input.amountCents <= 0) {
        throw new InvalidLedgerEntryError(`${input.type} must be posted as a positive credit`);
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
      `reservationId is only valid for PAYOUT/PAYOUT_FEE/PAYOUT_REVERSAL, not ${input.type}`,
    );
  }
}

/** Round 2 (M3): a replayed idempotencyKey must carry an IDENTICAL payload —
 * a mismatch on any of these fields means this is NOT a true retry. */
function assertIdempotencyPayloadMatches(
  existing: LedgerEntryRow,
  input: PostLedgerEntryInput,
): void {
  if (existing.type !== input.type) {
    throw new IdempotencyPayloadMismatchError(input.idempotencyKey, "type", existing.type, input.type);
  }
  if (existing.amountCents !== input.amountCents) {
    throw new IdempotencyPayloadMismatchError(
      input.idempotencyKey,
      "amountCents",
      existing.amountCents,
      input.amountCents,
    );
  }
  const existingRefType = existing.refType ?? null;
  const requestedRefType = input.refType ?? null;
  if (existingRefType !== requestedRefType) {
    throw new IdempotencyPayloadMismatchError(
      input.idempotencyKey,
      "refType",
      existingRefType,
      requestedRefType,
    );
  }
  const existingRefId = existing.refId ?? null;
  const requestedRefId = input.refId ?? null;
  if (existingRefId !== requestedRefId) {
    throw new IdempotencyPayloadMismatchError(
      input.idempotencyKey,
      "refId",
      existingRefId,
      requestedRefId,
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
    // Round 2 (M3): never silently return a duplicate for a DIFFERENT payload.
    assertIdempotencyPayloadMatches(existing, input);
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

  // Round 2 (M9): reject a currency mismatch BEFORE any write — keeps
  // deriveEscrowBalances's per-account SUM currency-safe by construction.
  const entryCurrency = input.currency ?? account.currency;
  if (entryCurrency !== account.currency) {
    throw new InvalidLedgerEntryError(
      `currency mismatch: entry ${entryCurrency} != account ${account.currency}`,
    );
  }

  const touchesReserved = RESERVED_BUCKET_TYPES.includes(input.type);
  let balanceAfterCents: number;

  if (touchesReserved) {
    // Inlined reservation-consumption/un-consumption (verification round 1
    // C1, round 2 H1) — the ONE and only place anywhere that ever moves
    // reservedCents on consumption or reversal.
    const reservation = await tx.escrowReservation.findUnique({
      where: { id: input.reservationId! },
    });
    if (!reservation) throw new ReservationNotFoundError(input.reservationId!);
    // C2 (verification round 1): the reservation MUST belong to the SAME
    // account this entry is being posted against.
    if (reservation.escrowAccountId !== account.id) {
      throw new ReservationAccountMismatchError(reservation.id, reservation.escrowAccountId, account.id);
    }

    if (input.type === "PAYOUT_REVERSAL") {
      const reverseCents = input.amountCents; // positive, validated above
      if (reverseCents > reservation.consumedCents) {
        throw new ReservationReversalExceedsConsumedError(
          reservation.id,
          reservation.consumedCents,
          reverseCents,
        );
      }
      const newReserved = account.reservedCents + reverseCents;
      const accountCas = await tx.escrowAccount.updateMany({
        // Round 2 (M1): `status` joins `version` in the CAS predicate.
        where: { id: account.id, version: account.version, status: account.status },
        data: {
          reservedCents: newReserved,
          version: { increment: 1 },
          // Net less has actually left the account — see file-header note.
          lifetimePaidOutCents: account.lifetimePaidOutCents - BigInt(reverseCents),
        },
      });
      if (accountCas.count !== 1) throw new StaleEscrowVersionError(account.id);

      const newConsumed = reservation.consumedCents - reverseCents;
      // A positive reversal STRICTLY increases remaining from whatever it
      // was (proof in the file-header H1 note), so the reservation ALWAYS
      // reopens OPEN — never stays CONSUMED/RELEASED after a reversal.
      const reservationCas = await tx.escrowReservation.updateMany({
        where: {
          id: reservation.id,
          // Round 2 (M1): exact-value guard on the running total this
          // write's math was based on (no `status` precondition here — a
          // reversal is valid from ANY status, unlike consume/release).
          consumedCents: reservation.consumedCents,
        },
        data: { consumedCents: newConsumed, status: "OPEN", resolvedAt: null },
      });
      if (reservationCas.count !== 1) throw new StaleEscrowVersionError(account.id);

      balanceAfterCents = newReserved;
    } else {
      // PAYOUT / PAYOUT_FEE — consume.
      if (reservation.status !== "OPEN") {
        throw new ReservationNotOpenError(reservation.id, reservation.status);
      }
      const drawCents = Math.abs(input.amountCents);
      const remaining =
        reservation.amountCents - reservation.consumedCents - reservation.releasedCents;
      if (drawCents > remaining) {
        throw new ReservationOverdrawError(reservation.id, remaining, drawCents);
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
          // GROSS payout total: includes BOTH PAYOUT (creator net) and
          // PAYOUT_FEE (rail fee) — see the schema.prisma doc comment (A2).
          lifetimePaidOutCents: account.lifetimePaidOutCents + BigInt(drawCents),
        },
      });
      if (accountCas.count !== 1) throw new StaleEscrowVersionError(account.id);

      const newConsumed = reservation.consumedCents + drawCents;
      const remainingAfter = reservation.amountCents - newConsumed - reservation.releasedCents;
      // See reservation status-transition note (schema + reservation.ts):
      // CONSUMED only if nothing was ever released; a mix (some released,
      // all the rest consumed) still terminalizes RELEASED.
      const terminalStatus = reservation.releasedCents > 0 ? "RELEASED" : "CONSUMED";
      const reservationCas = await tx.escrowReservation.updateMany({
        where: {
          id: reservation.id,
          status: "OPEN",
          // Round 2 (M1): exact-value guard alongside `status`.
          consumedCents: reservation.consumedCents,
          releasedCents: reservation.releasedCents,
        },
        data: {
          consumedCents: newConsumed,
          ...(remainingAfter === 0 ? { status: terminalStatus, resolvedAt: new Date() } : {}),
        },
      });
      if (reservationCas.count !== 1) throw new StaleEscrowVersionError(account.id);

      balanceAfterCents = newReserved;
    }
  } else {
    const newAvailable = account.availableCents + input.amountCents;
    if (newAvailable < 0) {
      throw new InsufficientEscrowError("available", account.availableCents, Math.abs(input.amountCents));
    }
    const accountCas = await tx.escrowAccount.updateMany({
      where: { id: account.id, version: account.version, status: account.status },
      data: {
        availableCents: newAvailable,
        version: { increment: 1 },
        ...(input.type === "DEPOSIT"
          ? { lifetimeDepositedCents: account.lifetimeDepositedCents + BigInt(input.amountCents) }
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
        // Round 2 (M4): server-derived from account.brandId, NEVER
        // caller-supplied.
        brandId: account.brandId,
        type: input.type,
        amountCents: input.amountCents,
        currency: entryCurrency,
        // Round 2 (H11): denormalized from the account at write time.
        providerEnvironment: account.providerEnvironment,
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
  return prisma.$transaction(async (tx) => postLedgerEntryInTx(tx, input), ESCROW_TX_OPTIONS);
}

export interface DerivedEscrowBalances {
  availableCents: number;
  reservedCents: number;
  /** Σ EscrowReservation.consumedCents for this account. Cross-checked
   * against `ledgerPayoutDebitCents` by assertEscrowInvariant (C1(a),
   * verification round 1) — see the file-header note on why the plain
   * available/reserved check alone can't catch a reservation-only mutation
   * with no matching ledger entry. */
  reservationConsumedCents: number;
  /** NET |PAYOUT + PAYOUT_FEE| − PAYOUT_REVERSAL ledger total for this
   * account, in cents (round 2, H1: reversals net out of this figure). */
  ledgerPayoutDebitCents: number;
}

async function computeDerivedBalances(
  client: PrismaTx,
  escrowAccountId: string,
  currency: string,
): Promise<DerivedEscrowBalances> {
  const [availableAgg, payoutAgg, reservations, maturityReservations] = await Promise.all([
    client.escrowLedgerEntry.aggregate({
      where: {
        escrowAccountId,
        currency, // round 2 (M9): defensive — never sum across currencies.
        type: { in: AVAILABLE_BUCKET_TYPES as EscrowEntryType[] },
      },
      _sum: { amountCents: true },
    }),
    // Pay stack 3: fold the maturity-payout ledger types into the SAME
    // aggregate as PAYOUT/PAYOUT_FEE/PAYOUT_REVERSAL — both kinds debit/
    // credit the ONE shared reservedCents bucket on EscrowAccount.
    client.escrowLedgerEntry.aggregate({
      where: {
        escrowAccountId,
        currency,
        type: {
          in: [...RESERVED_BUCKET_TYPES, ...MATURITY_RESERVED_BUCKET_TYPES] as EscrowEntryType[],
        },
      },
      _sum: { amountCents: true },
    }),
    client.escrowReservation.findMany({
      where: { escrowAccountId },
      select: { amountCents: true, consumedCents: true, releasedCents: true },
    }),
    // Pay stack 3: EscrowMaturityReservation holds against the SAME real
    // escrowed money pool (parallel table, keyed by settlementId instead of
    // payCycleId) — its gross/consumed/released must replay into the
    // IDENTICAL accumulators below, or every brand with an active maturity
    // reservation would false-alarm the nightly reconciliation sweep
    // (worker/escrow-reconcile.ts) the moment one exists.
    client.escrowMaturityReservation.findMany({
      where: { escrowAccountId },
      select: { amountCents: true, consumedCents: true, releasedCents: true },
    }),
  ]);

  const availableLedgerSum = availableAgg._sum.amountCents ?? 0;
  // PAYOUT/PAYOUT_FEE (and their maturity counterparts) are negative debits,
  // PAYOUT_REVERSAL (and MATURITY_PAYOUT_REVERSAL) is a positive credit —
  // the SIGNED sum is already net; negate for a plain "money that net left
  // the reserved bucket via the ledger" total.
  const netPayoutSigned = payoutAgg._sum.amountCents ?? 0;
  const ledgerPayoutDebitCents = -netPayoutSigned;

  let grossReserved = 0;
  let releasedSum = 0;
  let consumedSum = 0;
  for (const r of reservations) {
    grossReserved += r.amountCents;
    releasedSum += r.releasedCents;
    consumedSum += r.consumedCents;
  }
  for (const r of maturityReservations) {
    grossReserved += r.amountCents;
    releasedSum += r.releasedCents;
    consumedSum += r.consumedCents;
  }

  return {
    availableCents: availableLedgerSum - grossReserved + releasedSum,
    reservedCents: grossReserved - releasedSum - consumedSum,
    reservationConsumedCents: consumedSum,
    ledgerPayoutDebitCents,
  };
}

/**
 * Recompute-from-history: replays every EscrowLedgerEntry (available-bucket
 * types) plus every EscrowReservation's amount/consumed/released to
 * reconstruct both cached buckets from first principles. See the file-header
 * derivation — this is the algebraic inverse of the bucket-ownership rule
 * postLedgerEntryInTx applies on write.
 *
 * This is a best-effort snapshot when called directly against the bare
 * client (no surrounding transaction) — under Postgres's default READ
 * COMMITTED, a concurrent commit landing BETWEEN this function's queries can
 * make it observe an inconsistent point-in-time mix. For a guaranteed-
 * consistent reconciliation read, use `assertEscrowInvariant` (round 2, M7),
 * which wraps this in a `RepeatableRead` transaction + the account's
 * advisory lock when no caller-owned transaction is supplied.
 */
export async function deriveEscrowBalances(
  escrowAccountId: string,
  client: PrismaTx | typeof prisma = prisma,
): Promise<DerivedEscrowBalances> {
  const account = await client.escrowAccount.findUnique({
    where: { id: escrowAccountId },
    select: { currency: true },
  });
  if (!account) throw new EscrowAccountNotFoundError(escrowAccountId);
  return computeDerivedBalances(client, escrowAccountId, account.currency);
}

async function assertEscrowInvariantInTx(
  client: PrismaTx,
  escrowAccountId: string,
): Promise<DerivedEscrowBalances> {
  const account = await client.escrowAccount.findUnique({
    where: { id: escrowAccountId },
    select: { id: true, availableCents: true, reservedCents: true, currency: true },
  });
  if (!account) throw new EscrowAccountNotFoundError(escrowAccountId);

  const derived = await computeDerivedBalances(client, escrowAccountId, account.currency);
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
  if (derived.reservationConsumedCents !== derived.ledgerPayoutDebitCents) {
    throw new EscrowConsumptionMismatchError(
      escrowAccountId,
      derived.reservationConsumedCents,
      derived.ledgerPayoutDebitCents,
    );
  }
  return derived;
}

/**
 * Asserts the account's CACHED buckets equal the DERIVED (replayed-from-
 * history) buckets, AND (C1(a), verification round 1) that
 * Σreservation.consumedCents equals the ledger's net payout total — the
 * second check the plain bucket comparison cannot make on its own (see file
 * header). Throws EscrowInvariantViolationError / EscrowConsumptionMismatchError
 * on drift — the shape the daily reconciliation job (U7, out of this unit's
 * scope) is expected to call per-account.
 *
 * Round 2 (M7): when called WITHOUT a caller-owned transaction (the normal,
 * stand-alone case), this takes the account's advisory lock and runs its
 * OWN read under `RepeatableRead` isolation — guaranteeing every query below
 * sees the SAME snapshot, so a concurrent commit can never fake drift by
 * landing between two of this function's own reads. Pass an existing `tx`
 * (e.g. from within a caller's larger transaction) to skip the extra
 * wrapping and trust the caller's transaction instead.
 */
export async function assertEscrowInvariant(
  escrowAccountId: string,
  client: PrismaTx | typeof prisma = prisma,
): Promise<DerivedEscrowBalances> {
  if (client !== prisma) {
    return assertEscrowInvariantInTx(client, escrowAccountId);
  }
  return prisma.$transaction(
    async (tx) => {
      await acquireEscrowAccountLock(tx, escrowAccountId);
      return assertEscrowInvariantInTx(tx, escrowAccountId);
    },
    { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead, ...ESCROW_TX_OPTIONS },
  );
}
