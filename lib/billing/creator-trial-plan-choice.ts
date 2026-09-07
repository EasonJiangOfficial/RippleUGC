import { prisma } from "@/lib/prisma";

/** A successful explicit paid-plan choice completes the rollout once.
 * User acceptance and subscription renewal use different markers: a legacy
 * renewal must never end the new trial. Parameterized SQL also lets this
 * helper be checked before rollout Prisma generation is integrated.
 */
export async function completeCreatorTrialPlanChoice(
  userId: string,
): Promise<void> {
  await prisma.$executeRaw`
    UPDATE "User" SET "creatorTrialCompletedAt" = NOW(), "updatedAt" = NOW()
    WHERE id = ${userId} AND "creatorTrialOfferAt" <= NOW()
      AND "creatorTrialCompletedAt" IS NULL
  `;
}
