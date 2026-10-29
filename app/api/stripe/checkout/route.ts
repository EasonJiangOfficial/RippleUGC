/**
 * POST /api/stripe/checkout
 * Body: { tier: "LITE" | "PRO" | "MAX", interval: "monthly" | "yearly" }
 * Creates a Stripe Checkout session and returns the URL.
 *
 * LITE is sold again (owner, 2026-10-23: "make sure lite plan is still a
 * thing"). The default stays "PRO" — it is the historical default for callers
 * that omit `tier`, and defaulting to the CHEAPEST tier instead would silently
 * under-bill any such caller.
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireSession } from "@/lib/session";
import { guardAdminImpersonation } from "@/lib/admin/impersonation";
import { prisma } from "@/lib/prisma";
import { stripe, PLANS } from "@/lib/stripe";
import { getOrCreateStripeCustomer } from "@/lib/stripe-customer";
import { isRealStripeSubscriptionId } from "@/lib/plan";
import { recordAlert } from "@/lib/alerts/record";
import { applyReferralDiscountToCheckoutSessionParams } from "@/lib/referral/checkout-discount";
// ⛔ PRE-V2 LOYALTY — 30% OFF THE FIRST MONTH, applied AFTER the referral
// helper because a Stripe session takes at most ONE discount and the referral
// promise belongs to a third party. See lib/billing/v2-loyalty.ts.
import {
  applyV2LoyaltyDiscountToCheckoutSessionParams,
  V2_LOYALTY_MEMBERSHIP_INCLUDE,
} from "@/lib/billing/v2-loyalty";
// ⛔ ONE in-place update path for every surface that sells to a LIVE
// subscriber — /pricing, /billing AND /pricing/decide. See its header: the
// decide screen's three routes each answered a live subscriber with a 409 and
// the page bounced them to /dashboard, silently, still on their old plan.
import {
  applyLivePlanChange,
  isYearlyCommitment,
  moneyDownRefusal,
} from "@/lib/stripe/live-plan-change";
import { ALERT_SOURCES, ALERT_CODES } from "@/lib/alerts/registry";
import { legacyLitePriceIds } from "@/lib/stripe/lite-legacy";
import { LEGACY_LITE_LIMITS, PLAN_LIMITS } from "@/lib/plan-features";

const schema = z.object({
  tier: z.enum(["LITE", "PRO", "MAX"]).default("PRO"),
  interval: z.enum(["monthly", "yearly"]),
  /** The legacy Lite subscriber saw LEGACY_LITE_CONFIRM and chose the new Lite. */
  confirmLegacyLite: z.boolean().optional(),
});

export async function POST(req: NextRequest) {
  const { userId, error } = await requireSession();
  if (error) return error;

  // GUARDRAIL: Stripe billing mutations are blocked while an admin is
  // logged in as this account (admin act-as) — see lib/admin/impersonation.ts.
  const guarded = await guardAdminImpersonation();
  if (guarded) return guarded;

  // A malformed JSON body throws inside req.json(). Treat an unparseable
  // body as a validation failure (400), not a Stripe failure.
  const body = await req.json().catch(() => null);
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid interval" }, { status: 400 });
  }

  let user;
  try {
    user = await prisma.user.findUnique({
      where: { id: userId! },
      include: V2_LOYALTY_MEMBERSHIP_INCLUDE,
    });
  } catch (err) {
    console.error("[stripe/checkout] user lookup failed:", err);
    await recordAlert({
      severity: "ERROR",
      source: ALERT_SOURCES.API_STRIPE_CHECKOUT,
      code: ALERT_CODES.STRIPE_CHECKOUT_FAILED,
      message: `Checkout user lookup failed: ${err instanceof Error ? err.message : String(err)}`,
      error: err,
    }).catch(() => {});
    return NextResponse.json(
      { error: "Couldn't start checkout. Please try again." },
      { status: 502 },
    );
  }
  if (!user)
    return NextResponse.json({ error: "User not found" }, { status: 404 });

  // ⛔ TOMBSTONE. This guard read
  //   `user.plan === "ADMIN" || user.plan === parsed.data.tier`
  // and the merge left it stacked ON TOP of the guard that replaced it. It is
  // the exact bug the comment further down names: a same-tier monthly↔yearly
  // switch 409'd as "Already subscribed" because it keyed only on the TIER,
  // never on the price. The ADMIN half now sits with the live-subscription
  // checks below, and same-tier is decided by `stripePriceId === priceId`, so
  // an interval change reaches Checkout.

  // ⛔ TOMBSTONE. A hard-coded MAX → PRO refusal ran here and returned bare
  // prose with no `nextHref`, so the client had nothing to turn into a button —
  // and it shadowed `moneyDownRefusal()` below, which is the general rule and
  // carries the route. Do not reinstate a per-pair guard. (That rule is now a
  // COMMITMENT shrink only — a tier step down on a live subscription is
  // allowed in place. See the block below for the owner ruling.)

  // Price first — same-tier monthly↔yearly used to 409 as "Already subscribed"
  // because the old guard keyed only on `user.plan === tier`.
  const priceId =
    parsed.data.interval === "yearly"
      ? PLANS[parsed.data.tier].yearlyPriceId
      : PLANS[parsed.data.tier].monthlyPriceId;

  const hasLiveSubscription = isRealStripeSubscriptionId(
    user.stripeSubscriptionId,
  );

  // ADMIN is operator-granted and never self-serve. Same-tier monthly ↔ yearly
  // must NOT 409 here — a live subscriber switches interval in place below, and
  // a trial with no real Stripe sub (no portal) must still reach Checkout.
  if (user.plan === "ADMIN") {
    return NextResponse.json({ error: "Already subscribed" }, { status: 409 });
  }

  // ═══ A LEGACY LITE SUBSCRIBER CONFIRMS BEFORE LEAVING THE OLD PRICE ═══════
  // Owner, 2026-10-23, "1. A": the Lite subscribers from before keep their
  // price and 3 UGC deals / 40 posts a day. Moving onto the new Lite price
  // ends that (liteLegacyLimitsWrite clears the flag), so it is never one
  // click: the first request is refused with the sentence, and the client
  // resends with `confirmLegacyLite` once the creator has chosen it.
  if (
    hasLiveSubscription &&
    user.plan === "LITE" &&
    user.liteLegacyLimits === true &&
    parsed.data.tier === "LITE" &&
    !legacyLitePriceIds().includes(priceId) &&
    parsed.data.confirmLegacyLite !== true
  ) {
    return NextResponse.json(
      {
        code: "LEGACY_LITE_CONFIRM",
        error:
          `Your current Lite plan keeps ${LEGACY_LITE_LIMITS.campaigns} UGC deals and ` +
          `${LEGACY_LITE_LIMITS.postsPerDay} posts a day. The new Lite is ` +
          `${PLAN_LIMITS.lite.campaigns} UGC deal and ${PLAN_LIMITS.lite.postsPerDay} posts a day.`,
      },
      { status: 409 },
    );
  }

  // The DB's price cannot tell whether Stripe has a pending cancellation.
  // Even a same-price choice must reach applyLivePlanChange: it clears a
  // scheduled cancellation, or returns a no-op for an unchanged live sub.

  // ═══ MONEY DOWN, NARROWED TO THE COMMITMENT — OWNER RULING 2026-08-31 ═══
  //
  // This guard used to refuse EVERY step down on a live subscription: a lower
  // TIER or a shorter INTERVAL. The tier half was wrong, and it was wrong on
  // the one day it mattered most. On merge day still-subscribed users are
  // routed to /pricing/decide and told to pick Lite, Pro or Max; the 24
  // Creator Catalyst members with live MAX subscriptions
  // (scripts/creator-catalyst-winddown.mts) reach the same screen at their
  // 2026-09-15 cutoff. A MAX subscriber choosing Lite IS a tier step down, so
  // the product 409'd the cheapest option it had just told them to choose.
  //
  // ⚠️ WHAT THE GUARD WAS PROTECTING, so it is not lost by accident. Its
  // rationale (header of app/api/stripe/__tests__/plan-transitions.test.ts,
  // and commit 15a3d026b before it) was that an in-place item swap downward
  // "either bills the wrong price or strips entitlement the customer has
  // already paid for". That is TRUE of a COMMITMENT SHRINK: swapping a YEARLY
  // item to monthly mid-year throws away months already paid for, and the
  // Stripe portal is the only screen that shows the new price and the
  // effective date and takes a confirmation first. It is NOT true of a tier
  // step down at the SAME interval — `create_prorations` on the EXISTING
  // subscription credits the unused part of the old price instead.
  //
  // ⛔ THAT CREDIT IS A CREDIT, NOT A REFUND. Stripe does not refund a
  // negative proration; it lands as a customer credit balance that eats the
  // next invoices. Owner, 2026-08-31, asked about exactly that: *"On the
  // downgrade credit thing, yeah that's fine"*. Do not build a refund path.
  //
  // So the rule is now: a live subscriber may move to a lower TIER in place,
  // but never onto a SHORTER interval. The second `moneyDownRefusal()` below
  // enforces the same interval rule against LIVE Stripe rather than the DB
  // columns, and both keep refusing.
  const shorteningCommitment =
    isYearlyCommitment(user) && parsed.data.interval === "monthly";

  if (hasLiveSubscription && shorteningCommitment) {
    return moneyDownRefusal();
  }

  // Price IDs come from env. A missing/empty id means this runtime isn't
  // configured for billing — never hand an empty price to Stripe (it 400s
  // with an opaque message). Fail loud with a support-facing 503 + alert.
  if (!priceId?.trim()) {
    await recordAlert({
      severity: "CRITICAL",
      source: ALERT_SOURCES.API_STRIPE_CHECKOUT,
      code: ALERT_CODES.STRIPE_CHECKOUT_PRICE_NOT_CONFIGURED,
      message: `Missing Stripe price id for ${parsed.data.tier}/${parsed.data.interval}`,
      context: { tier: parsed.data.tier, interval: parsed.data.interval },
    });
    return NextResponse.json(
      { error: "Billing isn't configured yet. Please contact support." },
      { status: 503 },
    );
  }

  // Everything below talks to Stripe / persists billing state. Any failure
  // here is an infra/dependency failure (not user validation) — surface a
  // 502 with a friendly retry message and an alert, never an unhandled 500.
  try {
    // Get or create Stripe customer — self-heals a stale/deleted
    // stripeCustomerId (the "No such customer" checkout breaker).
    const customerId = await getOrCreateStripeCustomer(user);

    // A LIVE subscription is changed IN PLACE — it must never fall through to
    // a second Checkout (that would double-bill). `applyLivePlanChange`
    // returns null only for a non-live or vanished subscription, which is the
    // one case that legitimately needs a fresh session.
    const inPlace = await applyLivePlanChange({
      user,
      priceId,
      interval: parsed.data.interval,
      fallbackTier: parsed.data.tier,
      successUrl: `${process.env.NEXTAUTH_URL}/dashboard?upgraded=true`,
      logLabel: "stripe/checkout",
    });
    if (inPlace) return inPlace;

    const sessionParams = applyV2LoyaltyDiscountToCheckoutSessionParams(
      user,
      parsed.data.interval,
      await applyReferralDiscountToCheckoutSessionParams(user.id, {
        customer: customerId,
        mode: "subscription",
        allow_promotion_codes: true,
        line_items: [{ price: priceId, quantity: 1 }],
        success_url: `${process.env.NEXTAUTH_URL}/dashboard?upgraded=true`,
        cancel_url: `${process.env.NEXTAUTH_URL}/pricing`,
        subscription_data: {
          metadata: { userId: user.id },
        },
      }),
    );

    const session = await stripe.checkout.sessions.create(sessionParams);

    return NextResponse.json({ url: session.url });
  } catch (err) {
    console.error("[stripe/checkout] Failed to start checkout:", err);
    await recordAlert({
      severity: "ERROR",
      source: ALERT_SOURCES.API_STRIPE_CHECKOUT,
      code: ALERT_CODES.STRIPE_CHECKOUT_FAILED,
      message: err instanceof Error ? err.message : String(err),
      error: err,
      context: {
        userId: user.id,
        tier: parsed.data.tier,
        interval: parsed.data.interval,
      },
    });
    return NextResponse.json(
      { error: "Couldn't start checkout. Please try again." },
      { status: 502 },
    );
  }
}
