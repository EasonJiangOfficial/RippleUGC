/**
 * POST /api/stripe/checkout
 * Body: { tier: "PRO" | "MAX", interval: "monthly" | "yearly" }
 * Creates a Stripe Checkout session and returns the URL.
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireSession } from "@/lib/session";
import { prisma } from "@/lib/prisma";
import { stripe, PLANS, planForPriceId } from "@/lib/stripe";
import { isRealStripeSubscriptionId } from "@/lib/plan";

const schema = z.object({
  tier: z.enum(["PRO", "MAX"]).default("PRO"),
  interval: z.enum(["monthly", "yearly"]),
});

export async function POST(req: NextRequest) {
  const { userId, error } = await requireSession();
  if (error) return error;

  const body = await req.json();
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid interval" }, { status: 400 });
  }

  const user = await prisma.user.findUnique({ where: { id: userId! } });
  if (!user) return NextResponse.json({ error: "User not found" }, { status: 404 });

  // Already at or above the requested paid tier. PRO can still upgrade to MAX.
  if (
    user.plan === "ADMIN" ||
    user.plan === parsed.data.tier
  ) {
    return NextResponse.json({ error: "Already subscribed" }, { status: 409 });
  }

  const priceId =
    parsed.data.interval === "yearly"
      ? PLANS[parsed.data.tier].yearlyPriceId
      : PLANS[parsed.data.tier].monthlyPriceId;

  // Get or create Stripe customer
  let customerId = user.stripeCustomerId ?? undefined;
  if (!customerId) {
    const customer = await stripe.customers.create({
      email: user.email,
      name: user.name ?? undefined,
      metadata: { userId: user.id },
    });
    customerId = customer.id;
    await prisma.user.update({
      where: { id: user.id },
      data: { stripeCustomerId: customerId },
    });
  }

  if (isRealStripeSubscriptionId(user.stripeSubscriptionId)) {
    const subscription = await stripe.subscriptions.retrieve(user.stripeSubscriptionId);
    const existingItem = subscription.items.data[0];
    if (!existingItem) {
      return NextResponse.json(
        { error: "Existing subscription has no billable item" },
        { status: 409 },
      );
    }

    const updatedSubscription = await stripe.subscriptions.update(
      user.stripeSubscriptionId,
      {
        items: [{ id: existingItem.id, price: priceId }],
        proration_behavior: "create_prorations",
        metadata: { userId: user.id },
      },
    );
    const updatedPriceId = updatedSubscription.items.data[0]?.price.id ?? priceId;
    const updatedPlan = planForPriceId(updatedPriceId) ?? parsed.data.tier;
    const planExpiresAt = updatedSubscription.cancel_at
      ? new Date(updatedSubscription.cancel_at * 1000)
      : null;

    await prisma.user.update({
      where: { id: user.id },
      data: {
        plan: updatedPlan,
        stripeSubscriptionId: updatedSubscription.id,
        stripePriceId: updatedPriceId,
        planExpiresAt,
        trialDecisionMade: true,
      },
    });

    return NextResponse.json({
      url: `${process.env.NEXTAUTH_URL}/dashboard?upgraded=true`,
    });
  }

  const session = await stripe.checkout.sessions.create({
    customer: customerId,
    mode: "subscription",
    allow_promotion_codes: parsed.data.interval === "monthly",
    line_items: [{ price: priceId, quantity: 1 }],
    success_url: `${process.env.NEXTAUTH_URL}/dashboard?upgraded=true`,
    cancel_url: `${process.env.NEXTAUTH_URL}/pricing`,
    subscription_data: {
      metadata: { userId: user.id },
    },
  });

  return NextResponse.json({ url: session.url });
}
