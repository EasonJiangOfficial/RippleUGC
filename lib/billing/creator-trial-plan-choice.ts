import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import type { PrismaTx } from "@/lib/credits/tx";

/** Persist the purchased plan and complete the rollout in ONE transaction.
 * Stripe may have accepted payment while a local write fails. Such a failure
 * must leave the trial active until a retry persists the paid entitlement;
 * completed-trial plus stale FREE/LITE would revoke services already purchased.
 */
/** `plan` optionally pins the stored plan the caller read; a row that moved
 * off it makes the update throw (P2025) instead of overwriting it. */
export async function persistCreatorTrialPlanChoice(
  userId: string,
  data: Prisma.UserUpdateInput,
  plan?: Prisma.UserWhereUniqueInput["plan"],
): Promise<void> {
  await prisma.$transaction(async (tx) => {
    await persistCreatorTrialPlanChoiceInTx(tx, userId, data, plan);
  });
}

export async function persistCreatorTrialPlanChoiceInTx(
  tx: PrismaTx,
  userId: string,
  data: Prisma.UserUpdateInput,
  plan?: Prisma.UserWhereUniqueInput["plan"],
): Promise<void> {
    await tx.user.update({ where: { id: userId, plan }, data });
    await tx.$executeRaw`
      UPDATE "User" SET "creatorTrialCompletedAt" = NOW(), "updatedAt" = NOW()
      WHERE id = ${userId} AND "creatorTrialOfferAt" <= NOW()
        AND "creatorTrialCompletedAt" IS NULL
    `;
}
