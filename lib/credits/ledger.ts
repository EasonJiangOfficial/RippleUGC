/**
 * Hyper Credits — ledger core.
 *
 * `postCreditEntry` is the ONLY way any code should ever change
 * `CreditAccount.balanceCredits`. It is transactional, idempotency-keyed, and
 * atomically updates the cached balance + appends the immutable
 * CreditLedgerEntry row with its `balanceAfterCredits` snapshot. Nothing here
 * touches Stripe or any provider — pure ledger.
 *
 * ─── The single-bucket simplification vs escrow ───────────────────────────
 * lib/escrow/ledger.ts has to reconstruct TWO interleaved buckets
 * (availableCents / reservedCents) plus a reservation table, because escrow money
 * is HELD and resolves over time. Credits are not: the owner's spec debits at
 * schedule time and refunds on permanent failure (Q3), so there is no hold and
 * no reservation layer at all. Every entry therefore moves the ONE bucket, and:
 *
 *     balanceCredits = Σ CreditLedgerEntry.amountCredits   (signed, all types)
 *
 * That is the whole invariant, with no cycle-scoping of the SUM. Two things
 * keep it true:
 *
 *   - ⚠️ 2026-09-18 Q2 SPLIT. Unused PLAN credits expire at cycle end;
 *     purchased packs stay. `planBalanceCredits` is a second cache of the
 *     leftover plan pile (spend plan-first). The total still sums every
 *     signed entry. Existing rows stay at planBalance=0 so promised rollover
 *     is treated as purchased.
 *   - EXPIRY is posted as a real negative EXPIRY entry rather than by
 *     resetting the column. Automatic expiry zeros ONLY the plan pile
 *     (`expireUnusedPlanCreditsInTx`). `expireCycleCredits` still zeros the
 *     ENTIRE balance and is operator-only. Neither MUST ever be a direct
 *     write to `balanceCredits`.
 *
 * Two further rollups are cached and independently cross-checked, giving
 * `assertCreditInvariant` three chances to notice drift instead of one:
 *     lifetimeGrantedCredits =  Σ (GRANT + TOPUP)
 *     lifetimeSpentCredits   = −Σ (DEBIT + REFUND)     ← net of refunds
 *
 * ─── Concurrency: two guards, defense in depth ────────────────────────────
 *   1. A per-account Postgres advisory lock (lib/credits/tx.ts), taken as the
 *      FIRST statement inside the transaction — the PRIMARY guard on real
 *      Postgres. Best-effort-skipped for `$executeRaw`-less unit doubles.
 *   2. An optimistic-concurrency `version` column, PLUS `status`, in the CAS
 *      predicate: every balance-mutating write is a
 *      `WHERE id = ? AND version = ? AND status = ?` `updateMany`, and a 0-row
 *      result throws StaleCreditVersionError. This is what a unit test without
 *      real Postgres locking exercises directly, and it is what makes
 *      "concurrent debits cannot oversell the balance" true rather than hoped.
 *
 * ─── Append-only ──────────────────────────────────────────────────────────
 * No `update` or `delete` against CreditLedgerEntry exists anywhere in
 * lib/credits. A correction is always a NEW compensating entry (ADJUSTMENT).
 * The schema has no `updatedAt` on the entry for this reason.
 */
import { Prisma, type CreditEntryType } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import {
  CreditAccountFrozenError,
  CreditAccountNotFoundError,
  CreditAmountTooLargeError,
  CreditInvariantViolationError,
  IdempotencyPayloadMismatchError,
  InsufficientCreditsError,
  InvalidCreditEntryError,
  StaleCreditVersionError,
} from "./errors";
import { CREDIT_RATE_VERSION, isHalfCreditMultiple } from "./rates";
import {
  acquireCreditAccountLock,
  CREDIT_TX_OPTIONS,
  isUniqueConstraintError,
  MAX_CREDIT_AMOUNT,
  type PrismaTx,
} from "./tx";
import { nextPlanBalanceCredits, resolvePlanAmountCredits } from "./plan-balance";

export type { PrismaTx } from "./tx";

/** Types that must be posted as a POSITIVE credit. */
const CREDIT_TYPES: readonly CreditEntryType[] = ["GRANT", "TOPUP", "REFUND"];
/** Types that must be posted as a NEGATIVE debit. */
const DEBIT_TYPES: readonly CreditEntryType[] = ["DEBIT", "EXPIRY"];
/** Types feeding lifetimeGrantedCredits. */
const GRANTED_ROLLUP_TYPES: readonly CreditEntryType[] = ["GRANT", "TOPUP"];
/** Types feeding lifetimeSpentCredits (a REFUND reduces net spend). */
const SPENT_ROLLUP_TYPES: readonly CreditEntryType[] = ["DEBIT", "REFUND"];

export interface PostCreditEntryInput {
  creditAccountId: string;
  type: CreditEntryType;
  /** SIGNED whole credits — see the per-type sign rules enforced below. */
  amountCredits: number;
  /** Defaults to the CURRENT rate-table version. Pass explicitly only when
   *  back-posting a historical charge. */
  rateVersion?: number;
  action?: string | null;
  unitCount?: number | null;
  cycleKey?: string | null;
  refType?: string | null;
  refId?: string | null;
  idempotencyKey: string;
  memo?: string | null;
  /** REQUIRED (audited) for ADJUSTMENT; ignored for every other type. */
  createdById?: string | null;
  /** Set `CreditAccount.currentCycleKey` in the same CAS write. Used by
   *  grantCycleCredits so the account records which cycle it is on. */
  setCurrentCycleKey?: string | null;
  /**
   * REFUND only: how many of this refund restore the plan pile. Computed by
   * `refundCreditsInTx` from the original DEBIT split. Other types ignore this
   * and derive the slice from type + refType.
   */
  planAmountCredits?: number | null;
}

type LedgerEntryRow = Awaited<ReturnType<PrismaTx["creditLedgerEntry"]["findUniqueOrThrow"]>>;
type AccountRow = Awaited<ReturnType<PrismaTx["creditAccount"]["findUniqueOrThrow"]>>;

export interface PostCreditEntryResult {
  entry: LedgerEntryRow;
  account: AccountRow;
  /** true when an entry with this idempotencyKey already existed — a pure
   *  replay ack; no balance was mutated by this call. */
  duplicate: boolean;
}

function validateEntryShape(input: PostCreditEntryInput): void {
  // ⚠️ HALF-CREDIT MULTIPLE, NOT INTEGER-ONLY, SINCE RATE TABLE V3
  // (2026-08-12). `PREMIUM_POST` prices per platform at 0.5 credits/platform,
  // so a DEBIT for an odd platform count is genuinely fractional (e.g. one
  // platform = -0.5). `isHalfCreditMultiple` is the same guard `priceCredits`
  // uses to validate a RATE — here it validates a signed AMOUNT.
  if (!isHalfCreditMultiple(input.amountCredits) || input.amountCredits === 0) {
    throw new InvalidCreditEntryError(
      `amountCredits must be a non-zero multiple of 0.5 (credits are half-credit units), got ${input.amountCredits}`,
    );
  }
  // Reject BEFORE any read/write — see MAX_CREDIT_AMOUNT in tx.ts.
  if (Math.abs(input.amountCredits) > MAX_CREDIT_AMOUNT) {
    throw new CreditAmountTooLargeError(input.amountCredits, MAX_CREDIT_AMOUNT);
  }
  if (CREDIT_TYPES.includes(input.type)) {
    if (input.amountCredits <= 0) {
      throw new InvalidCreditEntryError(`${input.type} must be posted as a positive credit`);
    }
  } else if (DEBIT_TYPES.includes(input.type)) {
    if (input.amountCredits >= 0) {
      throw new InvalidCreditEntryError(`${input.type} must be posted as a negative debit`);
    }
  } else if (input.type === "ADJUSTMENT") {
    if (!input.createdById) {
      throw new InvalidCreditEntryError(
        "ADJUSTMENT requires createdById (an audited correction must name its author)",
      );
    }
  } else {
    throw new InvalidCreditEntryError(`Unknown CreditEntryType: ${String(input.type)}`);
  }
  if (input.unitCount != null && (!Number.isInteger(input.unitCount) || input.unitCount <= 0)) {
    throw new InvalidCreditEntryError(
      `unitCount must be a positive integer when supplied, got ${input.unitCount}`,
    );
  }
}

/** A replayed idempotencyKey must carry an IDENTICAL payload — a mismatch on any
 *  of these fields means this is NOT a true retry and must never be acked. */
function assertIdempotencyPayloadMatches(
  existing: LedgerEntryRow,
  input: PostCreditEntryInput,
): void {
  const checks: [string, unknown, unknown][] = [
    ["type", existing.type, input.type],
    // ⚠️ `.toNumber()` IS LOAD-BEARING. `existing.amountCredits` is a
    // `Prisma.Decimal` instance (the column is `Decimal` since 2026-08-12);
    // `input.amountCredits` is a plain `number`. Comparing them with `!==`
    // below would ALWAYS be true — a Decimal is never `===` a number, even
    // when numerically identical — which would turn every legitimate replay
    // into a false `IdempotencyPayloadMismatchError`.
    ["amountCredits", existing.amountCredits.toNumber(), input.amountCredits],
    ["refType", existing.refType ?? null, input.refType ?? null],
    ["refId", existing.refId ?? null, input.refId ?? null],
    ["action", existing.action ?? null, input.action ?? null],
  ];
  for (const [field, was, now] of checks) {
    if (was !== now) {
      throw new IdempotencyPayloadMismatchError(input.idempotencyKey, field, was, now);
    }
  }
}

/**
 * Core logic, callable from inside a caller-owned transaction (e.g. the
 * scheduling layer debiting in the SAME transaction that creates the
 * ScheduledPost rows — which is what makes "debit at schedule time" atomic with
 * the schedule itself).
 *
 * Use `postCreditEntry` below for a stand-alone call.
 */
export async function postCreditEntryInTx(
  tx: PrismaTx,
  input: PostCreditEntryInput,
): Promise<PostCreditEntryResult> {
  validateEntryShape(input);

  await acquireCreditAccountLock(tx, input.creditAccountId);

  // Idempotency check FIRST, under the lock: a retried caller on the SAME
  // account serializes behind whichever call wins the lock, so the second call's
  // check reliably sees the first call's committed row.
  const existing = await tx.creditLedgerEntry.findUnique({
    where: { idempotencyKey: input.idempotencyKey },
  });
  if (existing) {
    if (existing.creditAccountId !== input.creditAccountId) {
      throw new InvalidCreditEntryError(
        `idempotencyKey ${input.idempotencyKey} was already used for a different CreditAccount ` +
          `(${existing.creditAccountId} != ${input.creditAccountId})`,
      );
    }
    assertIdempotencyPayloadMatches(existing, input);
    const account = await tx.creditAccount.findUniqueOrThrow({
      where: { id: input.creditAccountId },
    });
    return { entry: existing, account, duplicate: true };
  }

  const account = await tx.creditAccount.findUnique({ where: { id: input.creditAccountId } });
  if (!account) throw new CreditAccountNotFoundError(input.creditAccountId);

  // A FROZEN account accepts ONLY an audited ADJUSTMENT — mirrors escrow's
  // carve-out, so an operator can always make a wedged account whole.
  if (account.status === "FROZEN" && input.type !== "ADJUSTMENT") {
    throw new CreditAccountFrozenError(account.id);
  }

  // ⚠️ `Prisma.Decimal` ARITHMETIC, NEVER RAW `+`/`-` ON A BALANCE. `account.
  // balanceCredits` etc. come back from Postgres as `Prisma.Decimal` instances
  // (the columns are `Decimal` since 2026-08-12's per-platform pricing —
  // `Int` could not hold a 0.5-credit platform debit). `.plus()` is exact;
  // JS `+` on a Decimal would coerce it through `.toString()`/`.valueOf()`
  // in a way that is easy to get subtly wrong, so every balance-mutating
  // operation in this function goes through the Decimal API explicitly.
  const newBalance = account.balanceCredits.plus(input.amountCredits);
  // NO OVERDRAFT, EVER. Also backstopped by the DB CHECK constraint
  // CreditAccount_balance_nonneg.
  if (newBalance.isNegative()) {
    throw new InsufficientCreditsError(
      account.balanceCredits.toNumber(),
      Math.abs(input.amountCredits),
    );
  }

  const grantedDelta = GRANTED_ROLLUP_TYPES.includes(input.type) ? input.amountCredits : 0;
  // lifetimeSpent is a POSITIVE accumulator of net spend: a DEBIT (negative
  // amount) increases it, a REFUND (positive amount) decreases it.
  const spentDelta = SPENT_ROLLUP_TYPES.includes(input.type) ? -input.amountCredits : 0;

  const planAmountCredits = resolvePlanAmountCredits({
    type: input.type,
    signedAmountCredits: input.amountCredits,
    planBalanceCredits: account.planBalanceCredits.toNumber(),
    refType: input.refType ?? null,
    explicitPlanAmountCredits: input.planAmountCredits,
  });
  const nextPlan = nextPlanBalanceCredits(
    account.planBalanceCredits.toNumber(),
    planAmountCredits,
    newBalance.toNumber(),
  );

  const accountCas = await tx.creditAccount.updateMany({
    // THE CAS. `version` AND `status` both in the predicate: two concurrent
    // writers that read the same pre-image can never both commit, and a
    // concurrent freeze cannot be raced past. A 0-row result means we lost.
    where: { id: account.id, version: account.version, status: account.status },
    data: {
      balanceCredits: newBalance,
      planBalanceCredits: new Prisma.Decimal(nextPlan),
      version: { increment: 1 },
      // `lifetimeGrantedCredits` / `lifetimeSpentCredits` are ALSO `Decimal`
      // (not `BigInt`) since 2026-08-12: the trial grant sums a per-platform
      // PREMIUM_POST subsidy (0.5/platform) with a whole EDIT subsidy into a
      // genuinely fractional GRANT (22.5), so a `BigInt` accumulator would
      // throw converting it. `.plus()` on the Decimal read handles both whole
      // and fractional deltas identically.
      ...(grantedDelta !== 0
        ? { lifetimeGrantedCredits: account.lifetimeGrantedCredits.plus(grantedDelta) }
        : {}),
      ...(spentDelta !== 0
        ? { lifetimeSpentCredits: account.lifetimeSpentCredits.plus(spentDelta) }
        : {}),
      ...(input.setCurrentCycleKey !== undefined
        ? { currentCycleKey: input.setCurrentCycleKey }
        : {}),
    },
  });
  if (accountCas.count !== 1) throw new StaleCreditVersionError(account.id);

  let entry: LedgerEntryRow;
  try {
    entry = await tx.creditLedgerEntry.create({
      data: {
        creditAccountId: input.creditAccountId,
        // SERVER-DERIVED from the account, NEVER caller-supplied.
        userId: account.userId,
        type: input.type,
        amountCredits: input.amountCredits,
        balanceAfterCredits: newBalance,
        planAmountCredits,
        rateVersion: input.rateVersion ?? CREDIT_RATE_VERSION,
        action: input.action ?? null,
        unitCount: input.unitCount ?? null,
        cycleKey: input.cycleKey ?? null,
        refType: input.refType ?? null,
        refId: input.refId ?? null,
        idempotencyKey: input.idempotencyKey,
        memo: input.memo ?? null,
        createdById: input.createdById ?? null,
      },
    });
  } catch (err) {
    if (isUniqueConstraintError(err)) {
      // The pre-check above (under the SAME account's lock) should make this
      // unreachable for same-account replays. A live collision here means the
      // caller reused a key across TWO accounts — a caller bug, not a race to
      // swallow.
      throw new InvalidCreditEntryError(
        `idempotencyKey ${input.idempotencyKey} collided on insert (unique constraint)`,
      );
    }
    throw err;
  }

  const updatedAccount = await tx.creditAccount.findUniqueOrThrow({ where: { id: account.id } });
  return { entry, account: updatedAccount, duplicate: false };
}

/** Stand-alone entrypoint: opens its own interactive transaction. */
export async function postCreditEntry(
  input: PostCreditEntryInput,
): Promise<PostCreditEntryResult> {
  return prisma.$transaction(async (tx) => postCreditEntryInTx(tx, input), CREDIT_TX_OPTIONS);
}

export interface DerivedCreditBalance {
  /** Σ amountCredits over EVERY entry, signed. */
  balanceCredits: number;
  /**
   * ⚠️ `number`, NOT `bigint`, SINCE 2026-08-12. The trial grant (a GRANT
   * entry) is genuinely fractional — 22.5 credits, a per-platform PREMIUM_POST
   * subsidy summed with a whole EDIT subsidy — so a `bigint` rollup can no
   * longer represent every value that legitimately reaches it.
   */
  lifetimeGrantedCredits: number;
  /** Same reason: a fractional DEBIT (an odd-platform-count premium post)
   *  reaches this rollup directly. */
  lifetimeSpentCredits: number;
  entryCount: number;
}

async function computeDerivedBalance(
  client: PrismaTx,
  creditAccountId: string,
): Promise<DerivedCreditBalance> {
  const [allAgg, grantedAgg, spentAgg] = await Promise.all([
    client.creditLedgerEntry.aggregate({
      where: { creditAccountId },
      _sum: { amountCredits: true },
    }),
    client.creditLedgerEntry.aggregate({
      where: { creditAccountId, type: { in: GRANTED_ROLLUP_TYPES as CreditEntryType[] } },
      _sum: { amountCredits: true },
    }),
    client.creditLedgerEntry.aggregate({
      where: { creditAccountId, type: { in: SPENT_ROLLUP_TYPES as CreditEntryType[] } },
      _sum: { amountCredits: true },
    }),
  ]);

  // Prisma returns `null` (not 0) when nothing matched — an account with no
  // entries must derive to 0, not NaN. `_sum.amountCredits` is a
  // `Prisma.Decimal | null` (the column is `Decimal`), so `.toNumber()` runs
  // BEFORE the `??` fallback rather than after — a Decimal is truthy even
  // when its value is 0, but `?? 0` still needs a plain number on the left.
  const balance = allAgg._sum.amountCredits?.toNumber() ?? 0;
  const granted = grantedAgg._sum.amountCredits?.toNumber() ?? 0;
  const spentSigned = spentAgg._sum.amountCredits?.toNumber() ?? 0;

  const count = await client.creditLedgerEntry.aggregate({
    where: { creditAccountId },
    _count: true,
  });

  return {
    balanceCredits: balance,
    lifetimeGrantedCredits: granted,
    // DEBIT amounts are negative and REFUND positive, so the signed sum is
    // already net; negate for a positive "credits net spent" figure.
    lifetimeSpentCredits: -spentSigned,
    entryCount: typeof count._count === "number" ? count._count : 0,
  };
}

/**
 * Recompute-from-history: replays every CreditLedgerEntry to reconstruct the
 * cached balance and both lifetime rollups from first principles. The algebraic
 * inverse of what postCreditEntryInTx applies on write.
 *
 * Best-effort snapshot when called against the bare client: under Postgres's
 * default READ COMMITTED, a concurrent commit landing between these queries can
 * make it observe an inconsistent mix. For a guaranteed-consistent read use
 * `assertCreditInvariant`, which wraps this in a transaction holding the
 * account's advisory lock.
 */
export async function deriveCreditBalance(
  creditAccountId: string,
  client: PrismaTx | typeof prisma = prisma,
): Promise<DerivedCreditBalance> {
  const account = await client.creditAccount.findUnique({
    where: { id: creditAccountId },
    select: { id: true },
  });
  if (!account) throw new CreditAccountNotFoundError(creditAccountId);
  return computeDerivedBalance(client, creditAccountId);
}

async function assertCreditInvariantInTx(
  client: PrismaTx,
  creditAccountId: string,
): Promise<DerivedCreditBalance> {
  const account = await client.creditAccount.findUnique({
    where: { id: creditAccountId },
    select: {
      id: true,
      balanceCredits: true,
      lifetimeGrantedCredits: true,
      lifetimeSpentCredits: true,
    },
  });
  if (!account) throw new CreditAccountNotFoundError(creditAccountId);

  const derived = await computeDerivedBalance(client, creditAccountId);

  // `.toNumber()` on every cached field: they are `Prisma.Decimal` reads,
  // `derived.*` are plain numbers (see `computeDerivedBalance`), and a
  // Decimal is never `===`/`!==`-comparable to a number by value — comparing
  // them directly would report drift on every perfectly healthy account.
  const cachedBalance = account.balanceCredits.toNumber();
  const cachedGranted = account.lifetimeGrantedCredits.toNumber();
  const cachedSpent = account.lifetimeSpentCredits.toNumber();

  // THREE independent comparisons, not one. The balance alone can agree while a
  // rollup has drifted (e.g. a path that posted an entry but skipped the rollup
  // delta), and that is exactly the sort of partial bypass reconciliation exists
  // to notice.
  if (
    derived.balanceCredits !== cachedBalance ||
    derived.lifetimeGrantedCredits !== cachedGranted ||
    derived.lifetimeSpentCredits !== cachedSpent
  ) {
    throw new CreditInvariantViolationError(
      creditAccountId,
      {
        balanceCredits: cachedBalance,
        lifetimeGrantedCredits: cachedGranted,
        lifetimeSpentCredits: cachedSpent,
      },
      derived,
    );
  }
  return derived;
}

/**
 * Asserts the account's CACHED values equal the DERIVED (replayed-from-history)
 * values. Throws CreditInvariantViolationError on drift — the shape a nightly
 * reconciliation sweep calls per account.
 *
 * When called WITHOUT a caller-owned transaction (the normal stand-alone case)
 * it takes the account's advisory lock inside its own transaction, so a
 * concurrent commit cannot land between its reads and fake drift that never
 * existed at any single instant. Pass an existing `tx` to trust the caller's
 * transaction instead.
 *
 * NOTE ON ISOLATION: escrow's equivalent additionally requests
 * `RepeatableRead`. Here the advisory lock alone is sufficient, because the lock
 * excludes every WRITER of this account (postCreditEntryInTx takes the same lock
 * as its first statement) rather than merely stabilising this reader's snapshot.
 */
export async function assertCreditInvariant(
  creditAccountId: string,
  client: PrismaTx | typeof prisma = prisma,
): Promise<DerivedCreditBalance> {
  if (client !== prisma) {
    return assertCreditInvariantInTx(client as PrismaTx, creditAccountId);
  }
  return prisma.$transaction(async (tx) => {
    await acquireCreditAccountLock(tx, creditAccountId);
    return assertCreditInvariantInTx(tx, creditAccountId);
  }, CREDIT_TX_OPTIONS);
}
