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
// ⛔ PRE-V2 LOYALTY — 30% OFF THE FIRST MONTH, applied AFTER the referral
// helper because a Stripe session takes at most ONE discount and the referral
// promise belongs to a third party. See lib/billing/v2-loyalty.ts.
import {
  applyV2LoyaltyDiscountToCheckoutSessionParams,
  V2_LOYALTY_MEMBERSHIP_INCLUDE,
} from "@/lib/billing/v2-loyalty";
import {
  applyLivePlanChange,
  isYearlyCommitment,
  moneyDownRefusal,
} from "@/lib/stripe/live-plan-change";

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
    return NextResponse.json(
      { error: "Invalid request body" },
      { status: 400 },
    );
  }

  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid interval" }, { status: 400 });
  }

  const user = await prisma.user.findUnique({
    where: { id: userId! },
    include: V2_LOYALTY_MEMBERSHIP_INCLUDE,
  });
  if (!user) {
    return NextResponse.json({ error: "User not found" }, { status: 404 });
  }

  const priceId =
    parsed.data.interval === "yearly"
      ? PLANS.LITE.yearlyPriceId
      : PLANS.LITE.monthlyPriceId;

  // Price ids come from env. An unset id would otherwise reach Stripe as an
  // empty string and 400 with an opaque message — fail with a clear 503.
  if (!priceId?.trim()) {
    return NextResponse.json(
      { error: "Billing isn't configured yet. Please contact support." },
      { status: 503 },
    );
  }

  // ═══ AN EXISTING SUBSCRIBER IS NOT A REFUSAL — FIXED 2026-08-31 ══════════
  //
  // This read `if (isRealStripeSubscriptionId(...)) return 409 "Already
  // subscribed"`, and app/pricing/decide/page.tsx turned that 409 into
  // `router.replace("/dashboard")`. So every live subscriber sent to the
  // decide screen — the 38 still-subscribed users the V2 merge-day sweep
  // routes there, and the 24 Creator Catalyst members on live MAX
  // subscriptions who reach it at their 2026-09-15 cutoff — clicked a plan,
  // was bounced back to the dashboard with no message, and stayed on their
  // old plan. The screen could not do the one thing it exists for.
  //
  // ⛔ THIS IS NOT A SECOND UPDATE PATH. It is the SAME
  // `applyLivePlanChange` /api/stripe/checkout calls
  // (lib/stripe/live-plan-change.ts), so `create_prorations`,
  // `cancel_at_period_end: false` and `cancel_at: null` cannot drift between
  // the two surfaces. The guard it replaces is still doing its real job in
  // there: a live sub is changed IN PLACE and never gets a second Checkout.
  //
  // ⚠️ A SHORTENED COMMITMENT IS STILL REFUSED. Only the TIER step down was
  // unblocked; yearly → monthly still belongs to the Stripe portal, which is
  // the only screen that shows the new price and the effective date first.
  if (isRealStripeSubscriptionId(user.stripeSubscriptionId)) {
    if (isYearlyCommitment(user) && parsed.data.interval === "monthly") {
      return moneyDownRefusal();
    }
    try {
      const changed = await applyLivePlanChange({
        user,
        priceId,
        interval: parsed.data.interval,
        fallbackTier: "LITE",
        successUrl: `${process.env.NEXTAUTH_URL}/dashboard?upgraded=true`,
        logLabel: "pricing/decision/lite",
      });
      if (changed) return changed;
      // Subscription is dead on Stripe (cancelled / expired / deleted) — the
      // only case that legitimately needs a fresh Checkout below.
    } catch (err) {
      console.error("[pricing/decision/lite] plan change failed:", err);
      return NextResponse.json(
        { error: "Could not change your plan. Please try again." },
        { status: 502 },
      );
    }
  }

  // Everything below talks to Stripe — a failure here is an infra/dependency
  // error, NOT user validation. Surface a 502 with a retry message (never an
  // unhandled 500 that the UI shows as a bare "Could not start checkout") and
  // log the cause. getOrCreateStripeCustomer self-heals a stale/deleted
  // stripeCustomerId that would otherwise throw "No such customer".
  try {
    const customerId = await getOrCreateStripeCustomer(user);

    const sessionParams = applyV2LoyaltyDiscountToCheckoutSessionParams(
      user,
      parsed.data.interval,
      await applyReferralDiscountToCheckoutSessionParams(user.id, {
        customer: customerId,
        mode: "subscription",
        allow_promotion_codes: true,
        line_items: [{ price: priceId, quantity: 1 }],
        success_url: `${process.env.NEXTAUTH_URL}/pricing/decide?status=success`,
        cancel_url: `${process.env.NEXTAUTH_URL}/pricing/decide`,
        subscription_data: {
          metadata: { userId: user.id },
        },
      }),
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
