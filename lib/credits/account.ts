/**
 * Hyper Credits — account lifecycle and balance reads.
 *
 * A CreditAccount is created lazily, on the first GRANT (or explicitly by an
 * admin/provisioning path). Creating one is NOT a grant: a fresh account starts
 * at ZERO. Nothing here ever gives a user credits — that is `grantCycleCredits`
 * and only `grantCycleCredits`, so "does this user have an account" can never be
 * confused with "has this user been paid for this cycle".
 */
import { prisma } from "@/lib/prisma";
import {
  acquireCreditAccountCreationLock,
  CREDIT_TX_OPTIONS,
  isUniqueConstraintError,
  type PrismaTx,
} from "./tx";

type AccountRow = Awaited<ReturnType<PrismaTx["creditAccount"]["findUniqueOrThrow"]>>;

/**
 * Get-or-create, inside a caller-owned transaction.
 *
 * Takes the `credit-account-create:<userId>` advisory lock FIRST. On real
 * Postgres, a unique-constraint violation inside a multi-statement transaction
 * aborts the WHOLE transaction (25P02), which would make the catch block's
 * follow-up read fail too — so the lock is the real mechanism and the catch is a
 * backstop. See lib/credits/tx.ts.
 */
export async function getOrCreateCreditAccountInTx(
  tx: PrismaTx,
  userId: string,
): Promise<AccountRow> {
  await acquireCreditAccountCreationLock(tx, userId);

  const existing = await tx.creditAccount.findUnique({ where: { userId } });
  if (existing) return existing;

  try {
    return await tx.creditAccount.create({ data: { userId } });
  } catch (err) {
    if (isUniqueConstraintError(err)) {
      // Unreachable while the lock above is held; kept as defense in depth.
      return tx.creditAccount.findUniqueOrThrow({ where: { userId } });
    }
    throw err;
  }
}

/** Stand-alone get-or-create. */
export async function getOrCreateCreditAccount(userId: string): Promise<AccountRow> {
  return prisma.$transaction(
    async (tx) => getOrCreateCreditAccountInTx(tx, userId),
    CREDIT_TX_OPTIONS,
  );
}

export interface CreditBalance {
  creditAccountId: string;
  userId: string;
  balanceCredits: number;
  /** Leftover PLAN pile. Purchased leftover is balanceCredits - this. */
  planBalanceCredits: number;
  currentCycleKey: string | null;
  status: "ACTIVE" | "FROZEN";
  /**
   * ⚠️ `number`, NOT `bigint`, SINCE 2026-08-12. Both rollups can hold a
   * fractional value now (a per-platform PREMIUM_POST debit, or the
   * fractional trial grant), so a `bigint` can no longer represent them —
   * see lib/credits/ledger.ts's `DerivedCreditBalance`.
   */
  lifetimeGrantedCredits: number;
  lifetimeSpentCredits: number;
}

/**
 * Read a user's balance WITHOUT creating an account.
 *
 * Returns a zero-balance view for a user who has no account, so a caller
 * rendering a balance never has to special-case null and never accidentally
 * provisions an account as a side effect of a GET.
 */
export async function getCreditBalance(
  userId: string,
  client: PrismaTx | typeof prisma = prisma,
): Promise<CreditBalance> {
  const row = await client.creditAccount.findUnique({ where: { userId } });
  if (!row) {
    return {
      creditAccountId: "",
      userId,
      balanceCredits: 0,
      planBalanceCredits: 0,
      currentCycleKey: null,
      status: "ACTIVE",
      lifetimeGrantedCredits: 0,
      lifetimeSpentCredits: 0,
    };
  }
  return {
    creditAccountId: row.id,
    userId: row.userId,
    // `.toNumber()`: these four columns are `Prisma.Decimal` (2026-08-12),
    // and every consumer of `CreditBalance` expects a plain `number`.
    balanceCredits: row.balanceCredits.toNumber(),
    planBalanceCredits: row.planBalanceCredits.toNumber(),
    currentCycleKey: row.currentCycleKey,
    status: row.status,
    lifetimeGrantedCredits: row.lifetimeGrantedCredits.toNumber(),
    lifetimeSpentCredits: row.lifetimeSpentCredits.toNumber(),
  };
}
