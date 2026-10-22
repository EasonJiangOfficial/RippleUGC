/** Remove the known unused plan pile when a creator reaches Lite.
 * The older unattributed balance and TOPUP/TRIAL/ADJUSTMENT entries are not
 * represented by this pile, so they are never inferred to be plan credits.
 */
import { prisma } from "@/lib/prisma";
import type { Prisma } from "@prisma/client";
import { persistCreatorTrialPlanChoiceInTx } from "@/lib/billing/creator-trial-plan-choice";
import { allotmentPlan, CREDIT_EFFECTIVE_PLAN_SELECT } from "./effective-plan";
import { postCreditEntryInTx } from "./ledger";
import { acquireCreditAccountLock, CREDIT_TX_OPTIONS, type PrismaTx } from "./tx";

export async function resetPlanCreditsForLiteInTx(tx: PrismaTx, userId: string): Promise<{
  expiredCredits: number;
  balanceCredits: number;
}> {
  const accountId = (await tx.creditAccount.findUnique({ where: { userId }, select: { id: true } }))?.id;
  if (!accountId) return { expiredCredits: 0, balanceCredits: 0 };

  // Serialize with spends, refunds and grants before inspecting the balance.
  await acquireCreditAccountLock(tx, accountId);
  const account = await tx.creditAccount.findUniqueOrThrow({ where: { id: accountId } });
  const user = await tx.user.findUnique({
    where: { id: userId },
    select: { ...CREDIT_EFFECTIVE_PLAN_SELECT, adminRole: true },
  });
  const balanceCredits = account.balanceCredits.toNumber();
  if (!user || allotmentPlan(user) !== "LITE" || account.planBalanceCredits.isZero()) {
    return { expiredCredits: 0, balanceCredits };
  }

  const expiredCredits = account.planBalanceCredits.toNumber();
  const posted = await postCreditEntryInTx(tx, {
    creditAccountId: accountId,
    type: "EXPIRY",
    amountCredits: -expiredCredits,
    refType: "PLAN_DOWNGRADE",
    refId: userId,
    idempotencyKey: `credit-lite-reset:${accountId}:${account.version}`,
    memo: "Unused plan credits reset on Lite downgrade",
  });
  return { expiredCredits, balanceCredits: posted.account.balanceCredits.toNumber() };
}

export async function resetPlanCreditsForLite(userId: string): Promise<{
  expiredCredits: number;
  balanceCredits: number;
}> {
  return prisma.$transaction((tx) => resetPlanCreditsForLiteInTx(tx, userId), CREDIT_TX_OPTIONS);
}

/** The Lite plan write and credit reset commit or roll back together. */
export async function persistLitePlanChange(
  userId: string,
  data: Prisma.UserUpdateInput,
  completeCreatorTrial = false,
  /** Optional stored-plan pin, as in persistCreatorTrialPlanChoice. */
  plan?: Prisma.UserWhereUniqueInput["plan"],
): Promise<void> {
  await prisma.$transaction(async (tx) => {
    if (completeCreatorTrial) {
      await persistCreatorTrialPlanChoiceInTx(tx, userId, data, plan);
    } else {
      await tx.user.update({ where: { id: userId, plan }, data });
    }
    await resetPlanCreditsForLiteInTx(tx, userId);
  }, CREDIT_TX_OPTIONS);
}

/** Stripe backstop's conditional heal, with the same atomic reset. */
export async function syncLitePlanChange(
  userId: string,
  write: Prisma.UserUpdateManyArgs,
): Promise<{ count: number }> {
  return prisma.$transaction(async (tx) => {
    const result = await tx.user.updateMany(write);
    if (result.count === 1) await resetPlanCreditsForLiteInTx(tx, userId);
    return result;
  }, CREDIT_TX_OPTIONS);
}
