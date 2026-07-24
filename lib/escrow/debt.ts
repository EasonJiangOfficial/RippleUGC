/**
 * Escrow epic (U1) — round 2 hardening (H4): brand-debt representation.
 *
 * A post-payout clawback (a leg reversed AFTER escrow already sent the
 * money — see PAYOUT_REVERSAL in lib/escrow/ledger.ts) can exceed what the
 * account currently holds. The compensating debit that would fully cover it
 * would drive `availableCents` negative, which `postLedgerEntry` rejects
 * outright (correctly — a bucket must never go negative). `recordBrandDebt`
 * is the escape hatch for the UNCOVERED remainder:
 *
 *   1. Debit whatever IS in `availableCents` down to zero, via the EXISTING,
 *      already-tested ADJUSTMENT ledger path (`postLedgerEntryInTx`) — a
 *      real, audited ledger entry, not a raw column write.
 *   2. Record the uncovered remainder as an `EscrowBrandDebt` receivable
 *      (and bump `EscrowAccount.outstandingDebtCents`, the cache).
 *   3. FREEZE the account (via the shared freeze primitive) — nothing else
 *      moves until the debt is addressed. Matches every other bucket-write's
 *      "FROZEN blocks everything except ADJUSTMENT" rule.
 *
 * `repayBrandDebt` is the reverse: the brand's repayment is real money
 * arriving, so it credits `availableCents` — posted as an ADJUSTMENT (NOT a
 * DEPOSIT; see the doc comment on `repayBrandDebtInTx` for why) — then
 * reduces the debt's outstanding balance (and the account's cache) by the
 * applied amount, resolving the debt at zero. Repayment does NOT
 * auto-unfreeze — unfreezing stays a deliberate, separate
 * `unfreezeEscrowAccount` call (lib/escrow/account.ts).
 *
 * ─── Idempotency (round 3 hardening — 2 reproduced blockers) ───────────────
 * Both entrypoints are replay-safe end to end, not just at the ledger layer:
 *   - `recordBrandDebtInTx`: the debit-to-zero ADJUSTMENT's own ledger
 *     `idempotencyKey` only protects the LEDGER half of the call. Debt-row
 *     creation had NO guard of its own — when `availableCents` was already
 *     0 (or only partially covered the clawback), the ledger post was
 *     skipped or already-idempotent, but the debt-creation code ran
 *     UNCONDITIONALLY on every call, silently doubling the recorded
 *     shortfall (and `outstandingDebtCents`) on any replay. Recomputing
 *     `debitCents`/`shortfallCents` from the CURRENT account state on a
 *     replay is *also* unsound on its own (the first call already mutated
 *     `availableCents`), so this function checks idempotency FIRST — before
 *     any computation — via `EscrowBrandDebt.sourceIdempotencyKey` (unique)
 *     and the ledger's own key, and short-circuits to the EXACT prior result
 *     on either match. Neither `assertEscrowInvariant` nor the plain ledger
 *     dedup check could ever catch this class: `outstandingDebtCents` isn't
 *     part of the invariant, and a skipped-ledger-post replay never touches
 *     the ledger idempotency table at all.
 *   - `repayBrandDebtInTx`: previously ignored `postLedgerEntryInTx`'s
 *     `duplicate` flag — the ledger credit was correctly a no-op on replay,
 *     but the debt-row decrement below it recomputed and RE-APPLIED
 *     `appliedCents` unconditionally, resolving the debt without the
 *     matching second credit ever landing. Now short-circuits to the
 *     current debt/account state the moment `posted.duplicate` is true,
 *     before touching the debt row at all.
 */
import { prisma } from "@/lib/prisma";
import { postLedgerEntryInTx } from "@/lib/escrow/ledger";
import { freezeEscrowAccountInTx } from "@/lib/escrow/account";
import {
  EscrowAccountNotFoundError,
  InvalidLedgerEntryError,
  StaleEscrowVersionError,
} from "@/lib/escrow/errors";
import { acquireEscrowAccountLock, ESCROW_TX_OPTIONS, type PrismaTx } from "@/lib/escrow/tx";

type DebtRow = Awaited<ReturnType<PrismaTx["escrowBrandDebt"]["findUniqueOrThrow"]>>;
type AccountRow = Awaited<ReturnType<PrismaTx["escrowAccount"]["findUniqueOrThrow"]>>;
type LedgerEntryRow = Awaited<ReturnType<PrismaTx["escrowLedgerEntry"]["findUniqueOrThrow"]>>;

export interface RecordBrandDebtInput {
  escrowAccountId: string;
  /** Total amount owed by the clawback, positive cents. */
  totalOwedCents: number;
  /** Idempotency key for the debit-to-zero ADJUSTMENT ledger entry (only
   * posted when availableCents > 0 at call time). */
  idempotencyKey: string;
  refType?: string | null;
  refId?: string | null;
  reason?: string;
  /** Audited — required, mirrors ADJUSTMENT's own rule. */
  createdById: string;
}

export interface RecordBrandDebtResult {
  /** The ADJUSTMENT ledger entry debiting whatever was available; null when
   * availableCents was already 0 (the ENTIRE totalOwedCents became debt). */
  ledgerEntry: LedgerEntryRow | null;
  /** The new EscrowBrandDebt row for the uncovered remainder; null when the
   * account fully covered totalOwedCents — no debt was created. */
  debt: DebtRow | null;
  account: AccountRow;
}

export async function recordBrandDebtInTx(
  tx: PrismaTx,
  input: RecordBrandDebtInput,
): Promise<RecordBrandDebtResult> {
  if (!Number.isInteger(input.totalOwedCents) || input.totalOwedCents <= 0) {
    throw new InvalidLedgerEntryError(
      `totalOwedCents must be a positive integer, got ${input.totalOwedCents}`,
    );
  }

  await acquireEscrowAccountLock(tx, input.escrowAccountId);

  // Round 3 (B2): idempotency FIRST, before ANY computation — check both
  // possible artifacts of a prior call with this key (the debit-to-zero
  // ledger entry, and the debt row). See the file-header note for why this
  // must happen before recomputing debitCents/shortfallCents: the first
  // call already mutated availableCents, so a naive replay recomputes
  // different numbers from the current (already-mutated) state. A prior
  // call's outcome is fully reconstructible from what it left behind, so a
  // replay short-circuits on EITHER artifact existing — no new computation,
  // no new writes.
  const [existingLedgerEntry, existingDebt] = await Promise.all([
    tx.escrowLedgerEntry.findUnique({ where: { idempotencyKey: input.idempotencyKey } }),
    tx.escrowBrandDebt.findUnique({ where: { sourceIdempotencyKey: input.idempotencyKey } }),
  ]);
  if (existingLedgerEntry || existingDebt) {
    if (existingLedgerEntry && existingLedgerEntry.escrowAccountId !== input.escrowAccountId) {
      throw new InvalidLedgerEntryError(
        `idempotencyKey ${input.idempotencyKey} was already used for a different EscrowAccount ` +
          `(${existingLedgerEntry.escrowAccountId} != ${input.escrowAccountId})`,
      );
    }
    if (existingDebt && existingDebt.escrowAccountId !== input.escrowAccountId) {
      throw new InvalidLedgerEntryError(
        `idempotencyKey ${input.idempotencyKey} was already used for a different EscrowAccount ` +
          `(${existingDebt.escrowAccountId} != ${input.escrowAccountId})`,
      );
    }
    const account = await tx.escrowAccount.findUniqueOrThrow({
      where: { id: input.escrowAccountId },
    });
    return { ledgerEntry: existingLedgerEntry, debt: existingDebt, account };
  }

  const account = await tx.escrowAccount.findUnique({ where: { id: input.escrowAccountId } });
  if (!account) throw new EscrowAccountNotFoundError(input.escrowAccountId);

  const debitCents = Math.min(account.availableCents, input.totalOwedCents);
  const shortfallCents = input.totalOwedCents - debitCents;

  let ledgerEntry: LedgerEntryRow | null = null;
  if (debitCents > 0) {
    const posted = await postLedgerEntryInTx(tx, {
      escrowAccountId: input.escrowAccountId,
      type: "ADJUSTMENT",
      amountCents: -debitCents,
      idempotencyKey: input.idempotencyKey,
      refType: input.refType ?? null,
      refId: input.refId ?? null,
      memo: input.reason ?? "Brand debt: debit-to-zero for post-payout clawback",
      createdById: input.createdById,
    });
    ledgerEntry = posted.entry;
  }

  let debt: DebtRow | null = null;
  if (shortfallCents > 0) {
    // Re-read fresh — postLedgerEntryInTx (if it ran above) already bumped
    // version via its own CAS inside this SAME transaction.
    const freshAccount = await tx.escrowAccount.findUniqueOrThrow({
      where: { id: input.escrowAccountId },
    });
    debt = await tx.escrowBrandDebt.create({
      data: {
        escrowAccountId: input.escrowAccountId,
        brandId: freshAccount.brandId, // server-derived (M4)
        sourceIdempotencyKey: input.idempotencyKey,
        amountCents: shortfallCents,
        reason: input.reason ?? null,
        refType: input.refType ?? null,
        refId: input.refId ?? null,
      },
    });
    const debtCas = await tx.escrowAccount.updateMany({
      where: { id: freshAccount.id, version: freshAccount.version, status: freshAccount.status },
      data: {
        outstandingDebtCents: freshAccount.outstandingDebtCents + shortfallCents,
        version: { increment: 1 },
      },
    });
    if (debtCas.count !== 1) throw new StaleEscrowVersionError(freshAccount.id);

    // Freeze — halts all further non-ADJUSTMENT activity until resolved.
    await freezeEscrowAccountInTx(tx, {
      escrowAccountId: input.escrowAccountId,
      reason: input.reason,
      createdById: input.createdById,
    });
  }

  const updatedAccount = await tx.escrowAccount.findUniqueOrThrow({
    where: { id: input.escrowAccountId },
  });
  return { ledgerEntry, debt, account: updatedAccount };
}

export async function recordBrandDebt(
  input: RecordBrandDebtInput,
): Promise<RecordBrandDebtResult> {
  return prisma.$transaction(async (tx) => recordBrandDebtInTx(tx, input), ESCROW_TX_OPTIONS);
}

export interface RepayBrandDebtInput {
  debtId: string;
  /** Positive cents. May exceed the debt's outstanding balance — the excess
   * still credits availableCents as a normal deposit-equivalent, only the
   * amount up to the outstanding balance is applied to the debt. */
  amountCents: number;
  /** Idempotency key for the crediting ADJUSTMENT ledger entry (see the
   * file-header note for why this posts as ADJUSTMENT, not DEPOSIT). */
  idempotencyKey: string;
  createdById: string;
}

export interface RepayBrandDebtResult {
  debt: DebtRow;
  ledgerEntry: LedgerEntryRow;
  account: AccountRow;
}

export async function repayBrandDebtInTx(
  tx: PrismaTx,
  input: RepayBrandDebtInput,
): Promise<RepayBrandDebtResult> {
  if (!Number.isInteger(input.amountCents) || input.amountCents <= 0) {
    throw new InvalidLedgerEntryError(
      `amountCents must be a positive integer, got ${input.amountCents}`,
    );
  }
  const probe = await tx.escrowBrandDebt.findUnique({ where: { id: input.debtId } });
  if (!probe) {
    throw new InvalidLedgerEntryError(`EscrowBrandDebt not found: ${input.debtId}`);
  }

  await acquireEscrowAccountLock(tx, probe.escrowAccountId);
  const debt = await tx.escrowBrandDebt.findUniqueOrThrow({ where: { id: input.debtId } });

  // Repayment is real money arriving — credits availableCents. Posted as an
  // ADJUSTMENT, NOT a DEPOSIT: `recordBrandDebtInTx` ALWAYS freezes the
  // account when it creates debt, and `postLedgerEntryInTx` blocks every
  // type except ADJUSTMENT on a FROZEN account — a DEPOSIT here would make
  // repayment impossible in EXACTLY the state it exists to recover from.
  // ADJUSTMENT is the established "audited, works-while-frozen" type
  // (mirrors every other recovery-shaped write in this unit), and
  // `createdById` is already required/audited on this input. The one
  // observable difference: `lifetimeDepositedCents` does NOT count a debt
  // repayment (only true DEPOSIT does) — a defensible distinction, since a
  // repayment is recovering money escrow already once paid out, not a fresh
  // brand top-up.
  const posted = await postLedgerEntryInTx(tx, {
    escrowAccountId: debt.escrowAccountId,
    type: "ADJUSTMENT",
    amountCents: input.amountCents,
    idempotencyKey: input.idempotencyKey,
    refType: "BRAND_DEBT",
    refId: debt.id,
    memo: "Brand debt repayment",
    createdById: input.createdById,
  });

  // Round 3 (B1): short-circuit on replay BEFORE touching the debt row. The
  // ledger post above is correctly a no-op on replay (postLedgerEntryInTx
  // returns the SAME entry, no bucket mutation) — but this function used to
  // ignore `posted.duplicate` and recompute+apply `appliedCents`
  // unconditionally below, decrementing the debt's outstanding balance a
  // SECOND time with no matching second credit ever landing. Nothing here
  // is invariant-checkable (debt fields aren't part of
  // assertEscrowInvariant), so the bug was silent — it only resolves the
  // debt "without the money."
  if (posted.duplicate) {
    const currentDebt = await tx.escrowBrandDebt.findUniqueOrThrow({ where: { id: debt.id } });
    const currentAccount = await tx.escrowAccount.findUniqueOrThrow({
      where: { id: debt.escrowAccountId },
    });
    return { debt: currentDebt, ledgerEntry: posted.entry, account: currentAccount };
  }

  const appliedCents = Math.min(input.amountCents, debt.amountCents);
  const newOutstanding = debt.amountCents - appliedCents;
  const debtCas = await tx.escrowBrandDebt.updateMany({
    where: { id: debt.id, amountCents: debt.amountCents, status: debt.status },
    data: {
      amountCents: newOutstanding,
      repaidCents: debt.repaidCents + appliedCents,
      ...(newOutstanding === 0 ? { status: "RESOLVED", resolvedAt: new Date() } : {}),
    },
  });
  if (debtCas.count !== 1) throw new StaleEscrowVersionError(debt.escrowAccountId);

  const freshAccount = await tx.escrowAccount.findUniqueOrThrow({
    where: { id: debt.escrowAccountId },
  });
  const accountCas = await tx.escrowAccount.updateMany({
    where: { id: freshAccount.id, version: freshAccount.version, status: freshAccount.status },
    data: {
      outstandingDebtCents: Math.max(0, freshAccount.outstandingDebtCents - appliedCents),
      version: { increment: 1 },
    },
  });
  if (accountCas.count !== 1) throw new StaleEscrowVersionError(freshAccount.id);

  const updatedDebt = await tx.escrowBrandDebt.findUniqueOrThrow({ where: { id: debt.id } });
  const updatedAccount = await tx.escrowAccount.findUniqueOrThrow({
    where: { id: debt.escrowAccountId },
  });
  return { debt: updatedDebt, ledgerEntry: posted.entry, account: updatedAccount };
}

export async function repayBrandDebt(input: RepayBrandDebtInput): Promise<RepayBrandDebtResult> {
  return prisma.$transaction(async (tx) => repayBrandDebtInTx(tx, input), ESCROW_TX_OPTIONS);
}
