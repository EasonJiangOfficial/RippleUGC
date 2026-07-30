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
  currentCycleKey: string | null;
  status: "ACTIVE" | "FROZEN";
  lifetimeGrantedCredits: bigint;
  lifetimeSpentCredits: bigint;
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
      currentCycleKey: null,
      status: "ACTIVE",
      lifetimeGrantedCredits: BigInt(0),
      lifetimeSpentCredits: BigInt(0),
    };
  }
  return {
    creditAccountId: row.id,
    userId: row.userId,
    balanceCredits: row.balanceCredits,
    currentCycleKey: row.currentCycleKey,
    status: row.status,
    lifetimeGrantedCredits: row.lifetimeGrantedCredits,
    lifetimeSpentCredits: row.lifetimeSpentCredits,
  };
}
