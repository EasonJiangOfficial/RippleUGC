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
import { guardAdminImpersonation } from "@/lib/admin/impersonation";
import { isRealStripeSubscriptionId } from "@/lib/plan";
import { PLANS, stripe } from "@/lib/stripe";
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

  // ⚠️ THE PLAN NAME IS NOT PART OF THIS QUESTION. This read
  // `user.plan === "MAX" && …startsWith("sub_")`, so a user already paying for
  // PRO failed the first conjunct, passed the guard, and got a SECOND Stripe
  // subscription — $149 + $349 a month, billed at the same time. Nothing could
  // clean it up either: `deactivatePro` keys off the single
  // `stripeSubscriptionId` on the row, so the orphan is invisible to every
  // automated path and only a human digging through Stripe would find it.
  //
  // The only question a checkout route may ask is "does this user ALREADY hold
  // a real Stripe subscription", and `isRealStripeSubscriptionId` (lib/plan.ts)
  // is the one authority for it — the same helper /decision/free uses, and now
  // the same call in all three checkout routes. Its `sub_` prefix is what keeps
  // the `admin-override` / `dual-account-max` sentinels out of the way, so a
  // comped account can still buy a plan.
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
