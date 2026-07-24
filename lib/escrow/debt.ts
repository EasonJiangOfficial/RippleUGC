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
 * arriving, so it credits `availableCents` via the SAME, already-tested
 * DEPOSIT ledger path, then reduces the debt's outstanding balance (and the
 * account's cache) by the applied amount, resolving the debt at zero.
 * Repayment does NOT auto-unfreeze — unfreezing stays a deliberate,
 * separate `unfreezeEscrowAccount` call (lib/escrow/account.ts).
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
  /** Idempotency key for the crediting DEPOSIT ledger entry. */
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
