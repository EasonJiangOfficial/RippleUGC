import { prisma } from "@/lib/prisma";
import { TRIAL_DURATION_MS } from "@/lib/trial-duration";
import type { Prisma } from "@prisma/client";

/** Persist the FREE state already enforced by the entitlement and decision gates. */
export async function downgradeExpiredUnpaidMax(
  userId: string,
  now = new Date(),
  verifiedUnpaidCustomerId: string | null = null,
  updateMany: (args: Prisma.UserUpdateManyArgs) => Promise<{ count: number }> =
    (args) => prisma.user.updateMany(args),
): Promise<boolean> {
  const rolloutCutoff = new Date(now.getTime() - TRIAL_DURATION_MS);
  const { count } = await updateMany({
    where: {
      id: userId,
      plan: "MAX",
      OR: [{ role: "CREATOR" }, { role: "BRAND", isCreatorEnabled: true }],
      adminRole: { not: "ADMIN" },
      isCoachingAccount: false,
      stripeSubscriptionId: null,
      // A Stripe customer is eligible only after this request verified that
      // customer's subscriptions. Pin the exact ID against a concurrent swap.
      stripeCustomerId: verifiedUnpaidCustomerId,
      AND: [{ OR: [
        { creatorTrialAcceptedAt: { lte: rolloutCutoff } },
        { creatorTrialAcceptedAt: null, trialEndsAt: { lte: now } },
        {
          creatorTrialAcceptedAt: null,
          creatorTrialCompletedAt: null,
          creatorTrialOfferAt: { lte: now },
        },
      ] }],
    },
    // The person has not made a decision. Keep that fact intact; the FREE
    // plan wall still shows /pricing/decide until Stripe confirms a purchase.
    data: { plan: "FREE" },
  });
  return count === 1;
}
