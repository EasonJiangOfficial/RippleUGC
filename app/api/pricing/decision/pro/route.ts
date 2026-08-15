/**
 * POST /api/pricing/decision/pro
 * Body: { interval: "monthly" | "yearly" }
 *
 * Trial-end pricing decision — "Continue with Pro".
 *
 * Starts a Stripe Checkout session for the Pro subscription. The trial
 * decision is only finalised once Stripe confirms payment: the
 * `checkout.session.completed` webhook sets plan = PRO AND
 * trialDecisionMade = true (see app/api/stripe/webhook). On success the
 * checkout redirects to /pricing/decide?status=success, where the page
 * polls /api/user/plan until the webhook has landed, then sends the user
 * back into the app.
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireSession } from "@/lib/session";
import { guardAdminImpersonation } from "@/lib/admin/impersonation";
import { isRealStripeSubscriptionId } from "@/lib/plan";
import { prisma } from "@/lib/prisma";
import { stripe, PLANS } from "@/lib/stripe";
import { getOrCreateStripeCustomer } from "@/lib/stripe-customer";
import { applyReferralDiscountToCheckoutSessionParams } from "@/lib/referral/checkout-discount";

const schema = z.object({
  interval: z.enum(["monthly", "yearly"]),
});

export async function POST(req: NextRequest) {
  const { userId, error } = await requireSession();
  if (error) return error;

  // GUARDRAIL: this opens a Stripe Checkout session — a billing mutation — so it
  // is blocked while an admin is logged in as this account (admin act-as).
  // `guardAdminImpersonation`'s own docblock already lists "Stripe billing
  // mutations (checkout / portal / trial-decision downgrade)" as covered;
  // /api/stripe/checkout and /api/pricing/decision/free called it and the three
  // trial-decision CHECKOUT routes silently did not.
  const guarded = await guardAdminImpersonation();
  if (guarded) return guarded;

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid request body" }, { status: 400 });
  }

  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid interval" }, { status: 400 });
  }

  const user = await prisma.user.findUnique({ where: { id: userId! } });
  if (!user) {
    return NextResponse.json({ error: "User not found" }, { status: 404 });
  }

  // (Q17) The ULTRA self-serve-checkout block used to run here
  // (`assertSelfServePlanCheckoutAllowed`). It existed because approval NULLed
  // `stripeSubscriptionId`, so the `sub_`-prefix "already subscribed" check
  // below could not see a managed creator and would have let them open a second
  // checkout on top of a tier they were already comped. With ULTRA deleted, a
  // managed creator PAYS through exactly this flow — PRO/MAX is what entitles
  // them now — so blocking them here would stop them subscribing at all.

  // Already a paying subscriber — nothing to check out. Clear any lingering
  // gate flag so the client can route them back into the app.
  // ONE authority for "already holds a real Stripe subscription" —
  // `isRealStripeSubscriptionId` (lib/plan.ts), shared with the max/free
  // routes. It was three hand-rolled `sub_` prefix checks, and the max copy
  // had drifted into also AND-ing a raw plan name, which double-billed a
  // paying PRO subscriber. One call site each, no room to drift again.
  if (isRealStripeSubscriptionId(user.stripeSubscriptionId)) {
    if (!user.trialDecisionMade) {
      await prisma.user.update({
        where: { id: userId! },
        data: { trialDecisionMade: true },
      });
    }
    return NextResponse.json({ error: "Already subscribed" }, { status: 409 });
  }

  const priceId =
    parsed.data.interval === "yearly"
      ? PLANS.PRO.yearlyPriceId
      : PLANS.PRO.monthlyPriceId;

  // Everything below talks to Stripe — a failure here is an infra/dependency
  // error, NOT user validation. Surface a 502 with a retry message (never an
  // unhandled 500 that the UI shows as a bare "Could not start checkout") and
  // log the cause so we can see it. getOrCreateStripeCustomer self-heals a
  // stale/deleted stripeCustomerId that would otherwise throw "No such
  // customer" and break checkout for that user.
  try {
    const customerId = await getOrCreateStripeCustomer(user);

    const sessionParams = await applyReferralDiscountToCheckoutSessionParams(
      user.id,
      {
        customer: customerId,
        mode: "subscription",
        allow_promotion_codes: true,
        line_items: [{ price: priceId, quantity: 1 }],
        success_url: `${process.env.NEXTAUTH_URL}/pricing/decide?status=success`,
        cancel_url: `${process.env.NEXTAUTH_URL}/pricing/decide`,
        subscription_data: {
          metadata: { userId: user.id },
        },
      },
    );

    const session = await stripe.checkout.sessions.create(sessionParams);

    return NextResponse.json({ url: session.url });
  } catch (err) {
    console.error("[pricing/decision/pro] checkout failed:", err);
    return NextResponse.json(
      { error: "Could not start checkout. Please try again." },
      { status: 502 },
    );
  }
}
