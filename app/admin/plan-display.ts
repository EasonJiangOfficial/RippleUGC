import { isCreatorRolloutTrialActive } from "@/lib/plan/creator-trial-rollout";

/** Admin-only account label. The stored plan remains the tier used for writes. */
export function adminPlanDisplay(input: {
  plan: string;
  adminRole: string;
  trialEndsAt: Date | null;
  trialDecisionMade: boolean;
  stripeSubscriptionId: string | null;
  creatorTrialAcceptedAt?: Date | null;
  creatorTrialCompletedAt?: Date | null;
}, now = new Date()): string {
  const { plan, adminRole, trialEndsAt, trialDecisionMade, stripeSubscriptionId } = input;
  if (stripeSubscriptionId?.startsWith("sub_")) return `${plan} · subscription`;
  if (stripeSubscriptionId) return `${plan} · grant`;
  if (adminRole !== "ADMIN" && plan !== "ADMIN" && input.creatorTrialAcceptedAt && !input.creatorTrialCompletedAt) {
    return isCreatorRolloutTrialActive(input, now) ? "Trial" : "Trial over";
  }
  if (adminRole !== "ADMIN" && plan !== "ADMIN" && !input.creatorTrialAcceptedAt && (plan === "PRO" || plan === "MAX") && trialEndsAt) {
    if (trialEndsAt > now) return "Trial";
    if (!trialDecisionMade) return "Trial over";
  }
  if (plan === "PRO" || plan === "MAX" || plan === "LITE") {
    return `${plan} · no subscription`;
  }
  return plan;
}
