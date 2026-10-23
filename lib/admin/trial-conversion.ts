/**
 * Trial → paid conversion for the admin Stats tab.
 *
 * Counts people who started a creator trial and later paid for their own
 * Ripple plan. Leaves out:
 *   - Creator Catalyst covering the seat
 *   - another org paying (coaching seat, brand Stripe customer, $0 coupon)
 *   - a manual admin plan write (`admin-override` / `dual-account-max`)
 *
 * PURE. The admin route loads the rows; this file only classifies them.
 */
import {
  ADMIN_OVERRIDE_SUBSCRIPTION_ID,
  DUAL_ACCOUNT_SUBSCRIPTION_ID,
  isRealStripeSubscriptionId,
} from "@/lib/plan";

export const MANUAL_PLAN_SENTINELS = [
  ADMIN_OVERRIDE_SUBSCRIPTION_ID,
  DUAL_ACCOUNT_SUBSCRIPTION_ID,
] as const;

export type TrialConversionKind =
  | "never_trialed"
  | "still_trial"
  | "converted_organic"
  | "not_converted"
  | "excluded_catalyst"
  | "excluded_org_paid"
  | "excluded_manual";

export interface TrialConversionUser {
  trialEndsAt: Date | null;
  creatorTrialGrantedAt: Date | null;
  creatorTrialAcceptedAt: Date | null;
  stripeSubscriptionId: string | null;
  stripePriceAmountCents: number | null;
  role: string;
  isCoachingAccount: boolean;
  catalystMember: boolean;
  /** Their Stripe customer id is an org's customer, not their own. */
  billedOnOrgCustomer: boolean;
}

export interface TrialConversionSummary {
  /** Trial starters after the three exclusions. The rate denominator. */
  started: number;
  /** Organic self-pay conversions. The rate numerator. */
  converted: number;
  /** 0–100, one decimal. 0 when nobody started. */
  ratePercent: number;
  stillTrial: number;
  notConverted: number;
  excludedCatalyst: number;
  excludedOrgPaid: number;
  excludedManual: number;
}

export function hadCreatorTrial(user: TrialConversionUser): boolean {
  return Boolean(
    user.trialEndsAt || user.creatorTrialGrantedAt || user.creatorTrialAcceptedAt,
  );
}

export function isManualPlanSentinel(subscriptionId: string | null): boolean {
  return (
    subscriptionId === ADMIN_OVERRIDE_SUBSCRIPTION_ID ||
    subscriptionId === DUAL_ACCOUNT_SUBSCRIPTION_ID
  );
}

export function classifyTrialConversion(
  user: TrialConversionUser,
  now: Date = new Date(),
): TrialConversionKind {
  if (user.role === "BRAND" || !hadCreatorTrial(user)) return "never_trialed";

  if (isManualPlanSentinel(user.stripeSubscriptionId)) return "excluded_manual";
  if (user.isCoachingAccount || user.billedOnOrgCustomer) return "excluded_org_paid";

  const paidSelf =
    isRealStripeSubscriptionId(user.stripeSubscriptionId) &&
    (user.stripePriceAmountCents == null || user.stripePriceAmountCents > 0);

  // Catalyst still covering them (they have not bought a plan themselves).
  if (user.catalystMember && !user.creatorTrialAcceptedAt && !paidSelf) {
    return "excluded_catalyst";
  }

  if (isRealStripeSubscriptionId(user.stripeSubscriptionId)) {
    if (user.stripePriceAmountCents === 0) {
      return user.catalystMember ? "excluded_catalyst" : "excluded_org_paid";
    }
    return "converted_organic";
  }

  if (user.trialEndsAt && user.trialEndsAt.getTime() > now.getTime()) {
    return "still_trial";
  }
  return "not_converted";
}

export function summarizeTrialConversion(
  users: readonly TrialConversionUser[],
  now: Date = new Date(),
): TrialConversionSummary {
  let converted = 0;
  let stillTrial = 0;
  let notConverted = 0;
  let excludedCatalyst = 0;
  let excludedOrgPaid = 0;
  let excludedManual = 0;

  for (const user of users) {
    const kind = classifyTrialConversion(user, now);
    switch (kind) {
      case "converted_organic":
        converted += 1;
        break;
      case "still_trial":
        stillTrial += 1;
        break;
      case "not_converted":
        notConverted += 1;
        break;
      case "excluded_catalyst":
        excludedCatalyst += 1;
        break;
      case "excluded_org_paid":
        excludedOrgPaid += 1;
        break;
      case "excluded_manual":
        excludedManual += 1;
        break;
      case "never_trialed":
        break;
      default: {
        const _never: never = kind;
        void _never;
      }
    }
  }

  const started = converted + stillTrial + notConverted;
  const ratePercent =
    started === 0 ? 0 : Math.round((converted / started) * 1000) / 10;

  return {
    started,
    converted,
    ratePercent,
    stillTrial,
    notConverted,
    excludedCatalyst,
    excludedOrgPaid,
    excludedManual,
  };
}

export const EMPTY_TRIAL_CONVERSION: TrialConversionSummary = {
  started: 0,
  converted: 0,
  ratePercent: 0,
  stillTrial: 0,
  notConverted: 0,
  excludedCatalyst: 0,
  excludedOrgPaid: 0,
  excludedManual: 0,
};
