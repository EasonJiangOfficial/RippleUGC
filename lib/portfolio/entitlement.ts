/**
 * Portfolio plan-entitlement: who gets the Portfolio Maker for free.
 *
 * Free ONLY for a PAYING MAX subscriber (a real Stripe subscription) or an
 * ADMIN — NOT a MAX *trial*. Registration grants an immediate MAX trial, so
 * "effective MAX" would wrongly hand every trialing user a free portfolio; the
 * owner wants it free only AFTER the trial converts to a paid MAX sub.
 * Everyone else (trial-MAX, PRO, FREE, lapsed) gets the 3-day free preview and
 * then pays $50 to keep it — and can apply a Stripe coupon at that checkout
 * (allow_promotion_codes is on), which is the "unless they have a coupon" path.
 *
 * A portfolio is linked to its owner only by `email`, so we resolve the owning
 * User by email and check the persisted plan + subscription.
 */
import { prisma } from "@/lib/prisma";
import { isRealStripeSubscriptionId, type Plan } from "@/lib/plan";

/** The minimal owner shape the entitlement decision needs. */
export interface PortfolioOwnerPlan {
  readonly plan: Plan;
  /**
   * A real Stripe subscription id ("sub_…") iff the owner is a PAYING
   * subscriber. null (or a non-"sub_" placeholder) for trialing / free users —
   * which is exactly how we tell a paid MAX apart from a MAX trial.
   */
  readonly stripeSubscriptionId: string | null;
  /** UserRole — "ADMIN" is entitled regardless of plan. */
  readonly adminRole: string;
}

/**
 * Pure decision: is this owner entitled to a free portfolio?
 * True for an ADMIN (by role or the internal ADMIN plan tier), or a PAYING MAX
 * subscriber — i.e. plan MAX backed by a real Stripe subscription. A MAX trial
 * (no real sub yet) is intentionally NOT free.
 */
export function isFreePortfolioPlan(owner: PortfolioOwnerPlan): boolean {
  if (owner.adminRole === "ADMIN" || owner.plan === "ADMIN") return true;
  // ⚠️ DELIBERATELY NOT IMPLEMENTED — spec Q17 §3, blocked on the owner.
  //
  // An `if (owner.plan === "ULTRA") return true;` branch used to sit here: ULTRA
  // got a free portfolio (~$50 of real value) with no real-subscription
  // requirement, because the tier was operator-granted and often carried the
  // `admin-override` sentinel rather than a Stripe sub id. Q17 deleted the tier
  // and says its entitlements land in PRO and MAX — but it flags THIS ONE as
  // OPEN, because it is real money: extending the waiver to PRO+MAX would hand
  // free portfolios to the 83 non-subscribed MAX rows.
  //
  // So the branch is removed (the tier it tested no longer exists) and the
  // waiver is NOT re-granted anywhere. The rule below is unchanged and remains
  // the whole policy: paying MAX only. Do not "finish" this without an owner
  // decision on Q17 §3.
  return (
    owner.plan === "MAX" &&
    isRealStripeSubscriptionId(owner.stripeSubscriptionId)
  );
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
    select: { plan: true, stripeSubscriptionId: true, adminRole: true },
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
