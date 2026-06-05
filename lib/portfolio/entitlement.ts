/**
 * Portfolio plan-entitlement: who gets the Portfolio Maker for free.
 *
 * MAX-plan and ADMIN users get a portfolio at no cost (no 3-day-trial expiry,
 * no $50 one-time fee). Everyone else gets the 3-day free preview and then pays
 * $50 to keep it. A portfolio is linked to its owner only by `email`, so we
 * resolve the owning User by email and check the effective plan.
 */
import { prisma } from "@/lib/prisma";
import { effectivePlan, type Plan } from "@/lib/plan";

/** The minimal owner shape the entitlement decision needs. */
export interface PortfolioOwnerPlan {
  readonly plan: Plan;
  readonly trialEndsAt: Date | null;
  /** UserRole — "ADMIN" is entitled regardless of plan. */
  readonly adminRole: string;
}

/**
 * Pure decision: is this owner entitled to a free portfolio?
 * True for ADMIN role, or an effective plan of MAX/ADMIN (the registration
 * free-trial resolves to MAX, so trialing users are entitled too).
 */
export function isFreePortfolioPlan(owner: PortfolioOwnerPlan): boolean {
  if (owner.adminRole === "ADMIN") return true;
  const plan = effectivePlan(owner);
  return plan === "MAX" || plan === "ADMIN";
}

/**
 * Resolve a portfolio's owner (by email) and decide entitlement. Returns false
 * when there is no matching User (e.g. a portfolio created by a logged-out
 * visitor) — those go through the normal trial → $50 flow.
 *
 * Matched case-INSENSITIVELY: Portfolio.email is stored lowercased but we do
 * NOT assume User.email is, so an exact-case lookup could silently miss and
 * wrongly charge a Max user. `findFirst` with `mode: "insensitive"` is correct
 * regardless of how either side is cased.
 */
export async function isPortfolioFreeForEmail(email: string): Promise<boolean> {
  const owner = await prisma.user.findFirst({
    where: { email: { equals: email, mode: "insensitive" } },
    select: { plan: true, trialEndsAt: true, adminRole: true },
  });
  if (!owner) return false;
  return isFreePortfolioPlan(owner as PortfolioOwnerPlan);
}
