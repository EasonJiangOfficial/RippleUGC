/**
 * Resolve referrer commission amount from program settings and subscribed plan.
 */
import type { ReferralProgramSettings } from "@prisma/client";
import { planForPriceId } from "@/lib/stripe";

export type ReferralRewardSettings = Pick<
  ReferralProgramSettings,
  "referrerRewardCents" | "referrerRewardProCents" | "referrerRewardMaxCents"
>;

/**
 * Returns the referrer reward in cents for a conversion on the given Stripe price.
 * Falls back to `referrerRewardCents` when the price id is unknown.
 */
export function resolveReferrerRewardCents(
  settings: ReferralRewardSettings,
  priceId: string | null | undefined,
): number {
  const plan = priceId ? planForPriceId(priceId) : null;
  if (plan === "PRO") return settings.referrerRewardProCents;
  if (plan === "MAX") return settings.referrerRewardMaxCents;
  return settings.referrerRewardCents;
}
