/**
 * POST /api/pricing/decision/lite
 * Body: { interval: "monthly" | "yearly" }
 *
 * Trial-end pricing decision — "Continue with Lite".
 *
 * Added 2026-07-31 with the V2 tier restructure. Before it, /pricing/decide
 * offered Free / Pro / Max and the ENTRY option was a $0 downgrade. FREE is no
 * longer sold (it is now a computed terminal state — spec Q17), so the entry
 * option on that page is LITE, and it needs a checkout route of its own.
 *
 * Mirrors the pro route exactly: it starts a Stripe Checkout session, and the
 * trial decision is only finalised once Stripe confirms payment — the
 * `checkout.session.completed` webhook sets plan = LITE AND
 * trialDecisionMade = true (see app/api/stripe/webhook). `planForPriceId`
 * resolves the LITE price ids, which is what makes that webhook write LITE
 * rather than alerting "unmapped price id".
 *
 * ⚠️ NOT the same thing as /api/pricing/decision/free. That route is the
 * DECLINE path (no subscription → the internal FREE state → no access) and
 * mutates the user directly. This one takes money and grants a real tier.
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

  // Already a paying subscriber — nothing to check out. Clear any lingering
  // gate flag so the client can route them back into the app. Same shape as the
  // pro route: keyed on a REAL `sub_` id, so an admin-override or dual-account
  // sentinel subscription id does not block a genuine checkout.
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
      ? PLANS.LITE.yearlyPriceId
      : PLANS.LITE.monthlyPriceId;

  // Price ids come from env. An unset LITE price would otherwise reach Stripe as
  // an empty string and 400 with an opaque message — fail with a clear 503
  // instead. (The pro/max routes predate this check; the checkout route at
  // app/api/stripe/checkout has the same guard.)
  if (!priceId?.trim()) {
    return NextResponse.json(
      { error: "Billing isn't configured yet. Please contact support." },
      { status: 503 },
    );
  }

  // Everything below talks to Stripe — a failure here is an infra/dependency
  // error, NOT user validation. Surface a 502 with a retry message (never an
  // unhandled 500 that the UI shows as a bare "Could not start checkout") and
  // log the cause. getOrCreateStripeCustomer self-heals a stale/deleted
  // stripeCustomerId that would otherwise throw "No such customer".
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
    console.error("[pricing/decision/lite] checkout failed:", err);
    return NextResponse.json(
      { error: "Could not start checkout. Please try again." },
      { status: 502 },
    );
  }
}
