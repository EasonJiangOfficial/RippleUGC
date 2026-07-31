/**
 * POST /api/pricing/decision/max
 * Body: { interval: "monthly" | "yearly" }
 *
 * Trial-end pricing decision — continue with Max.
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";

import { prisma } from "@/lib/prisma";
import { requireSession } from "@/lib/session";
import { PLANS, stripe } from "@/lib/stripe";
import { getOrCreateStripeCustomer } from "@/lib/stripe-customer";
import { applyReferralDiscountToCheckoutSessionParams } from "@/lib/referral/checkout-discount";

const schema = z.object({
  interval: z.enum(["monthly", "yearly"]),
});

export async function POST(req: NextRequest) {
  const { userId, error } = await requireSession();
  if (error) return error;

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

  if (user.plan === "MAX" && user.stripeSubscriptionId?.startsWith("sub_")) {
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
      ? PLANS.MAX.yearlyPriceId
      : PLANS.MAX.monthlyPriceId;

  // Stripe calls below are an infra dependency — surface a 502 + log on
  // failure instead of an unhandled 500 that the UI shows as a bare "Could
  // not start checkout". getOrCreateStripeCustomer self-heals a stale/deleted
  // stripeCustomerId (the "No such customer" checkout breaker).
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
    console.error("[pricing/decision/max] checkout failed:", err);
    return NextResponse.json(
      { error: "Could not start checkout. Please try again." },
      { status: 502 },
    );
  }
}
