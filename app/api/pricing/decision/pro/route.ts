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
import { prisma } from "@/lib/prisma";
import { stripe, PLANS } from "@/lib/stripe";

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

  // Already a paying subscriber — nothing to check out. Clear any lingering
  // gate flag so the client can route them back into the app.
  if (user.stripeSubscriptionId && user.stripeSubscriptionId.startsWith("sub_")) {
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

  // Get or create the Stripe customer.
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

  const session = await stripe.checkout.sessions.create({
    customer: customerId,
    mode: "subscription",
    allow_promotion_codes: parsed.data.interval === "monthly",
    line_items: [{ price: priceId, quantity: 1 }],
    success_url: `${process.env.NEXTAUTH_URL}/pricing/decide?status=success`,
    cancel_url: `${process.env.NEXTAUTH_URL}/pricing/decide`,
    subscription_data: {
      metadata: { userId: user.id },
    },
  });

  return NextResponse.json({ url: session.url });
}
