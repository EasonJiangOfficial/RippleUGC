import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import type { PrismaTx } from "@/lib/credits/tx";

/** Persist the purchased plan and complete the rollout in ONE transaction.
 * Stripe may have accepted payment while a local write fails. Such a failure
 * must leave the trial active until a retry persists the paid entitlement;
 * completed-trial plus stale FREE/LITE would revoke services already purchased.
 */
export async function persistCreatorTrialPlanChoice(userId: string, data: Prisma.UserUpdateInput): Promise<void> {
  await prisma.$transaction(async (tx) => {
    await persistCreatorTrialPlanChoiceInTx(tx, userId, data);
  });
}

export async function persistCreatorTrialPlanChoiceInTx(tx: PrismaTx, userId: string, data: Prisma.UserUpdateInput): Promise<void> {
    await tx.user.update({ where: { id: userId }, data });
    await tx.$executeRaw`
      UPDATE "User" SET "creatorTrialCompletedAt" = NOW(), "updatedAt" = NOW()
      WHERE id = ${userId} AND "creatorTrialOfferAt" <= NOW()
        AND "creatorTrialCompletedAt" IS NULL
    `;
}
