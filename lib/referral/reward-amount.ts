/**
 * Resolve referrer commission amount from program settings and subscribed plan.
 */
import type { ReferralProgramSettings } from "@prisma/client";
import { planForPriceId } from "@/lib/stripe";

export type ReferralRewardSettings = Pick<
  ReferralProgramSettings,
  | "referrerRewardCents"
  | "referrerRewardLiteCents"
  | "referrerRewardProCents"
  | "referrerRewardMaxCents"
>;

/**
 * Returns the referrer reward in cents for a conversion on the given Stripe price.
 * Falls back to `referrerRewardCents` when the price id is unknown.
 *
 * ⚠️ EVERY SELLABLE TIER NEEDS ITS OWN BRANCH. `planForPriceId` returns
 * LITE | PRO | MAX (see lib/stripe.ts `SellablePlan`). Until the V2 tier
 * restructure only PRO and MAX were mapped, so a LITE conversion fell through
 * to `referrerRewardCents` — the LEGACY single-plan fallback, $25 — and paid a
 * referrer MORE for a $49 Lite signup than for a $149 Pro one. The fallback is
 * for an UNMAPPED price id (a retired product, a misconfigured env), never for
 * a tier we actually sell. Adding a tier without adding its branch here
 * silently re-arms exactly that inversion; the ordering is pinned by
 * lib/referral/__tests__/reward-amount.test.ts.
 */
export function resolveReferrerRewardCents(
  settings: ReferralRewardSettings,
  priceId: string | null | undefined,
): number {
  const plan = priceId ? planForPriceId(priceId) : null;
  if (plan === "LITE") return settings.referrerRewardLiteCents;
  if (plan === "PRO") return settings.referrerRewardProCents;
  if (plan === "MAX") return settings.referrerRewardMaxCents;
  return settings.referrerRewardCents;
}
