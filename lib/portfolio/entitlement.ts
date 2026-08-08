/**
 * Portfolio plan-entitlement: who gets the Portfolio Maker for free.
 *
 * EVERYONE. Since 2026-08-08 the creator portfolio is included, free, on every
 * plan — FREE, LITE, PRO, MAX, ADMIN — and for a logged-out visitor who has no
 * Ripple account at all (the Portfolio Maker is a no-login funnel, so "no
 * account" is the largest cohort and charging it would be exactly the payment
 * the owner asked us to remove).
 *
 * ── SPEC Q17 §3 — RESOLVED 2026-08-08 (was: OPEN, blocked on the owner) ──────
 * Q17 deleted the ULTRA tier and said its entitlements land in PRO and MAX, but
 * flagged the portfolio waiver as OPEN because it was real money (~$50 of value
 * per row) and widening it would have handed free portfolios to the ~83
 * non-subscribed MAX rows. The owner answered it, verbatim:
 *
 *   "For the free portfolio just include that in the plans. It shouldn't cost
 *    anything. Remove the $50 or payment thing."
 *
 * So the answer is NOT "widen the waiver to PRO+MAX". It is stronger: THE
 * CHARGE IS GONE. There is no paid tier of portfolio left to be entitled to,
 * which is why this module no longer reads the owner's plan or subscription at
 * all — a plan-conditional answer would be a gate, and there is no gate left.
 * The $50 Stripe Checkout that used to sit behind a `false` here has been
 * removed from the tree (app/api/portfolio/[id]/checkout and .../keep now grant
 * the portfolio permanently for free and never touch Stripe), and this function
 * returning an unconditional `true` is what keeps it gone.
 *
 * ── ALREADY-PAID ROWS ───────────────────────────────────────────────────────
 * Portfolios bought before this change keep `paidAt` + `stripePaymentIntentId`
 * set and stay `PAID`. Nothing here reads or clears them; they are permanent
 * exactly like a newly-granted free one, so a customer who paid is never left
 * worse off than a customer who did not. We deliberately do NOT auto-refund
 * (see app/api/stripe/webhook/route.ts) — a refund is an owner decision.
 */
import { prisma } from "@/lib/prisma";
import type { Plan } from "@/lib/plan";

/**
 * The owner shape the entitlement decision used to need. Retained because the
 * exported decision is still a named, testable contract and callers/tests type
 * against it — every field is now informational: NONE of them can change the
 * answer.
 */
export interface PortfolioOwnerPlan {
  readonly plan: Plan;
  /** A real Stripe subscription id ("sub_…") for a paying subscriber. Unused. */
  readonly stripeSubscriptionId: string | null;
  /** UserRole. Unused — an ADMIN is entitled, but so is everyone else. */
  readonly adminRole: string;
}

/**
 * Pure decision: is this owner entitled to a free portfolio? Always true.
 *
 * Kept as a function (rather than deleted) on purpose: it is the single place a
 * future plan gate would have to be re-introduced, and its guard test asserts
 * `true` for every tier — so re-gating the portfolio on MAX, on a real Stripe
 * subscription, or on anything else fails loudly instead of quietly re-charging
 * creators. `owner` is accepted and ignored.
 */
export function isFreePortfolioPlan(owner?: PortfolioOwnerPlan): boolean {
  void owner;
  return true;
}

/**
 * Entitlement by owner email. Always true — including for an email with no
 * matching User row, which is the ordinary case for a portfolio created by a
 * logged-out visitor. No DB read: there is nothing left to look up.
 *
 * Still `async` because every call site awaits it and the shape is the seam a
 * future gate would use.
 */
export async function isPortfolioFreeForEmail(email?: string): Promise<boolean> {
  void email;
  return true;
}

/**
 * Entitlement by portfolio id. True for any portfolio that actually exists.
 *
 * The existence check is NOT a gate — it is a precondition. The worker calls
 * this immediately before `markPortfolioPaidFree`, which updates by id and
 * throws on a missing row; answering `true` for an id that is not in the table
 * would turn a deleted-mid-build portfolio into a crashed job.
 */
export async function isPortfolioFreeForId(portfolioId: string): Promise<boolean> {
  const pf = await prisma.portfolio.findUnique({
    where: { id: portfolioId },
    select: { id: true },
  });
  return pf !== null;
}
