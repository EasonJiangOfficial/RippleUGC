import { isCreatorCapable } from "@/lib/creator/capability";
import { isCreatorRolloutTrialActive, type CreatorTrialRolloutUser } from "@/lib/plan/creator-trial-rollout";

// Verified live Stripe catalogue, 2026-09-07. Legacy products share product IDs,
// so neither a product ID nor the old worker's PLANS env proves a new purchase.
export const NEW_CREATOR_EDITING_PRICES = {
  PRO: ["price_1U4ZLzFDeEerKtlLd6oFkqIb", "price_1U4ZMSFDeEerKtlLOFVkJjTG"],
  MAX: ["price_1U4ZMqFDeEerKtlLg05luAUT", "price_1U4ZNSFDeEerKtlL32ns7Fiq"],
} as const;
export interface CreatorEditingUser extends CreatorTrialRolloutUser {
  role?: string | null;
  isCreatorEnabled?: boolean | null;
  isCoachingAccount?: boolean;
  plan: string;
  stripePriceId?: string | null;
  stripeSubscriptionId?: string | null;
  planExpiresAt?: Date | null;
}
/** Paid state is the webhook-backed User row; completedAt is not required for
 * a legitimate new-price purchase made before this rollout existed. */
export function isCreatorEditingEntitled(user: CreatorEditingUser | null | undefined, now = new Date()): boolean {
  if (!user || !isCreatorCapable(user) || user.isCoachingAccount || user.plan === "ADMIN") return false;
  if (isCreatorRolloutTrialActive(user, now)) return true;
  if (user.plan !== "PRO" && user.plan !== "MAX") return false;
  return Boolean(user.stripeSubscriptionId?.startsWith("sub_") &&
    user.stripePriceId && NEW_CREATOR_EDITING_PRICES[user.plan].some(id => id === user.stripePriceId) &&
    (!user.planExpiresAt || user.planExpiresAt > now));
}
