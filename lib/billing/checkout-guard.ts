/**
 * lib/billing/checkout-guard.ts — the single self-serve-checkout eligibility
 * gate (B1).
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
 * blocked ULTRA inline. This helper makes all self-serve checkout entrypoints
 * enforce the identical block.
 *
 * NOTE: the VA-warmup ADD-ON checkout (app/api/stripe/warmup-checkout) is
 * intentionally NOT gated here — the add-on is a SEPARATE subscription an Ultra
 * ORG is allowed to buy.
 */
import { NextResponse } from "next/server";

/**
 * Returns a 400 NextResponse to short-circuit the route when the user must NOT
 * reach self-serve checkout (currently: ULTRA), or null when checkout may
 * proceed. Callers still run their own tier/"already subscribed" checks.
 */
export function assertCheckoutAllowed(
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
