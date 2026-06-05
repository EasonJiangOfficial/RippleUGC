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
  // Match ALL case-insensitive variants (e.g. a stray `Alice@x.com` alongside
  // `alice@x.com`) and treat the owner as entitled if ANY matching account is
  // MAX/ADMIN. Erring toward "free" is the safe bias — email IS identity, so
  // variants are the same person, and we must never wrongly charge a Max user.
  const owners = await prisma.user.findMany({
    where: { email: { equals: email, mode: "insensitive" } },
    select: { plan: true, trialEndsAt: true, adminRole: true },
  });
  return owners.some((o) => isFreePortfolioPlan(o as PortfolioOwnerPlan));
}

/**
 * Entitlement by portfolio id — resolves the portfolio's owner email first.
 * Used at call sites (e.g. the worker's deploy path) that have the id but not
 * the email handy.
 */
export async function isPortfolioFreeForId(portfolioId: string): Promise<boolean> {
  const pf = await prisma.portfolio.findUnique({
    where: { id: portfolioId },
    select: { email: true },
  });
  if (!pf) return false;
  return isPortfolioFreeForEmail(pf.email);
}
