import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
// ⚠️ EXPLICIT TX BUDGET ON A MONEY PATH. This transaction runs AFTER Stripe has
// already swapped the subscription item, so a `P2028` here is not a harmless
// retry — it is the divergence class that lib/stripe/live-plan-change.ts files
// STRIPE_LIVE_PLAN_CHANGE_FAILED (stage "persist") for. Prisma's library
// defaults (maxWait 2000ms / timeout 5000ms) are exactly what this repo refuses
// to leave defaulted on money writes; `CREDIT_TX_OPTIONS` is that ruling's
// existing constant ("Never rely on Prisma's library defaults … for a money-path
// write", lib/credits/tx.ts) and is reused here rather than re-inlining 5s/10s
// as a fourth copy of the same two numbers.
import { CREDIT_TX_OPTIONS } from "@/lib/credits/tx";

/** Persist the purchased plan and complete the rollout in ONE transaction.
 * Stripe may have accepted payment while a local write fails. Such a failure
 * must leave the trial active until a retry persists the paid entitlement;
 * completed-trial plus stale FREE/LITE would revoke services already purchased.
 */
export async function persistCreatorTrialPlanChoice(userId: string, data: Prisma.UserUpdateInput): Promise<void> {
  await prisma.$transaction(async (tx) => {
    await tx.user.update({ where: { id: userId }, data });
    await tx.$executeRaw`
      UPDATE "User" SET "creatorTrialCompletedAt" = NOW(), "updatedAt" = NOW()
      WHERE id = ${userId} AND "creatorTrialOfferAt" <= NOW()
        AND "creatorTrialCompletedAt" IS NULL
    `;
  }, CREDIT_TX_OPTIONS);
}
