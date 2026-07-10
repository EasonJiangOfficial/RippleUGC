/**
 * lib/stripe/checkout-guard.ts — the single SELF-SERVE PLAN checkout
 * eligibility gate (B1).
 *
 * Scope: this gate protects ONLY the self-serve PLAN (PRO/MAX) checkout
 * entrypoints. The repo has six `checkout.sessions.create` callers; exactly
 * three are self-serve plan checkouts and use this helper:
 *   - app/api/pricing/decision/pro/route.ts
 *   - app/api/pricing/decision/max/route.ts
 *   - app/api/stripe/checkout/route.ts
 * The other three are DELIBERATELY excluded because they sell a different
 * product to a different buyer/entitlement (an Ultra org/creator is allowed to
 * buy them): the VA-warmup add-on (app/api/stripe/warmup-checkout) and the two
 * one-time Portfolio Maker charges (app/api/portfolio/[id]/checkout and
 * app/api/portfolio/[id]/keep).
 *
 * ULTRA is operator-granted (apply-approved, above MAX) and is NEVER sold via
 * self-serve checkout. An Ultra user must never reach a PRO/MAX Checkout: a new
 * self-serve subscription (or an in-place upgrade of a legacy sub) would tangle
 * their managed billing and double-bill them on top of Ultra.
 *
 * Why centralize it: approval NULLS `stripeSubscriptionId`, so a per-route
 * "already subscribed" guard keyed on `stripeSubscriptionId?.startsWith("sub_")`
 * lets an Ultra user straight through (they have no `sub_` id). The
 * pricing-decision pro/max routes had exactly that hole; app/api/stripe/checkout
 * blocked ULTRA inline. This helper makes all three self-serve plan checkout
 * entrypoints enforce the identical block.
 */
import { NextResponse } from "next/server";

/**
 * Returns a 400 NextResponse to short-circuit the route when the user must NOT
 * reach self-serve PLAN checkout (currently: ULTRA), or null when checkout may
 * proceed. Callers still run their own tier/"already subscribed" checks.
 */
export function assertSelfServePlanCheckoutAllowed(
  user: Readonly<{ plan: string }>,
): NextResponse | null {
  if (user.plan === "ULTRA") {
    return NextResponse.json(
      { error: "Ultra is a managed plan — contact support to change billing." },
      { status: 400 },
    );
  }
  return null;
}
