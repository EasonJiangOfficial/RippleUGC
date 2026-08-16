/**
 * POST /api/stripe/checkout
 * Body: { tier: "LITE" | "PRO" | "MAX", interval: "monthly" | "yearly" }
 * Creates a Stripe Checkout session and returns the URL.
 *
 * LITE joined the enum on 2026-07-31 with the V2 tier restructure. The default
 * stays "PRO" — it is the historical default for callers that omit `tier`, and
 * defaulting to the CHEAPEST tier instead would silently under-bill any such
 * caller.
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireSession } from "@/lib/session";
import { guardAdminImpersonation } from "@/lib/admin/impersonation";
import { prisma } from "@/lib/prisma";
import { stripe, PLANS, planForPriceId } from "@/lib/stripe";
import { subscriptionBilledAmount } from "@/lib/stripe-billed-amount";
import { getOrCreateStripeCustomer } from "@/lib/stripe-customer";
import { isRealStripeSubscriptionId } from "@/lib/plan";
import { recordAlert } from "@/lib/alerts/record";
import { grantCreditsOnPlanActivation } from "@/lib/credits/activation";
import { applyReferralDiscountToCheckoutSessionParams } from "@/lib/referral/checkout-discount";
import { ALERT_SOURCES, ALERT_CODES } from "@/lib/alerts/registry";

const schema = z.object({
  tier: z.enum(["LITE", "PRO", "MAX"]).default("PRO"),
  interval: z.enum(["monthly", "yearly"]),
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
    user = await prisma.user.findUnique({ where: { id: userId! } });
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
  if (!user) return NextResponse.json({ error: "User not found" }, { status: 404 });

  // (Q17) The ULTRA self-serve-checkout block used to run here
  // (`assertSelfServePlanCheckoutAllowed`). It existed because approval NULLed
  // `stripeSubscriptionId`, so the `sub_`-prefix "already subscribed" check
  // below could not see a managed creator and would have let them open a second
  // checkout on top of a tier they were already comped. With ULTRA deleted, a
  // managed creator PAYS through exactly this flow — PRO/MAX is what entitles
  // them now — so blocking them here would stop them subscribing at all.

  // ⚠️ THE PRICE IS RESOLVED BEFORE ANY "already subscribed" TEST, and that
  // ordering is the whole fix for the interval dead end. This block used to sit
  // BELOW the guards, so `user.plan === tier` refused with 409 "Already
  // subscribed" before the route ever looked at WHICH price was asked for — a
  // PRO-monthly customer who flipped the toggle to Yearly and pressed buy was
  // bounced to /dashboard with no explanation, because the only thing that
  // changed about their request was the half the guard never read. Same-tier
  // interval changes were not merely broken, they were unreachable.
  const priceId =
    parsed.data.interval === "yearly"
      ? PLANS[parsed.data.tier].yearlyPriceId
      : PLANS[parsed.data.tier].monthlyPriceId;

  const hasLiveSubscription = isRealStripeSubscriptionId(
    user.stripeSubscriptionId,
  );

  // ADMIN is operator-granted and never billed — it has nothing to buy.
  if (user.plan === "ADMIN") {
    return NextResponse.json({ error: "Already subscribed" }, { status: 409 });
  }

  // The ONLY genuine no-op: a real paying subscriber asking for the exact price
  // they are already on. Narrowed from `user.plan === tier`, which also caught
  // (a) every same-tier interval change and (b) every TRIAL signup — registration
  // stores plan="MAX", so a trial user pressing "Get Max" was told they were
  // already subscribed to a subscription they had never bought.
  if (
    hasLiveSubscription &&
    user.plan === parsed.data.tier &&
    user.stripePriceId === priceId
  ) {
    return NextResponse.json({ error: "Already subscribed" }, { status: 409 });
  }

  // ═══ MONEY DOWN IS NOT CHECKOUT'S JOB ══════════════════════════════════════
  // Two shapes count as down: a lower TIER (MAX→PRO, PRO→LITE, MAX→LITE) and a
  // shorter COMMITMENT at the same tier (yearly→monthly). Both are refused here
  // rather than run through the in-place `subscriptions.update` below, because
  // neither proration mode is honest on a step down: `create_prorations` credits
  // money against a cheaper price the customer never agreed to, and `none` strips
  // entitlement they have already paid for through the end of the period. The
  // Stripe portal shows the price AND the effective date and takes the
  // confirmation, which is what a downgrade actually needs.
  //
  // Blocked ONLY for a real paying subscriber. A trial or admin user who is
  // effectively-MAX but has NO Stripe subscription must still be able to buy a
  // lower tier — keying off `user.plan` alone would wrongly block them.
  //
  // Rank comparison, not an enumeration of pairs: this was once
  // `user.plan === "MAX" && tier === "PRO"`, which was exhaustive with two
  // sellable tiers and silently stopped being so when LITE arrived. A fourth
  // tier cannot reopen the same hole.
  const SELF_SERVE_TIER_RANK: Record<"LITE" | "PRO" | "MAX", number> = {
    LITE: 1,
    PRO: 2,
    MAX: 3,
  };
  const currentRank =
    user.plan === "LITE" || user.plan === "PRO" || user.plan === "MAX"
      ? SELF_SERVE_TIER_RANK[user.plan]
      : 0;
  const targetRank = SELF_SERVE_TIER_RANK[parsed.data.tier];
  const steppingDownTier = currentRank > targetRank;
  // `stripePriceInterval` is Stripe's own recurring interval ("month" | "year"),
  // written by `subscriptionBilledAmount`. It has existed on the User row all
  // along and was read only by admin code.
  const shorteningCommitment =
    currentRank === targetRank &&
    user.stripePriceInterval === "year" &&
    parsed.data.interval === "monthly";

  if (hasLiveSubscription && (steppingDownTier || shorteningCommitment)) {
    return NextResponse.json(
      {
        error:
          "Changing to a smaller plan happens in billing, so you can see the new price and when it starts.",
        // ⚠️ THE FIELD THAT MAKES THE REFUSAL REACHABLE. Without it
        // `planRefusalAction` returns null and the refusal renders as prose
        // pointing at a "billing" the creator has no way to open. See
        // lib/plan/refusal-action.ts — `nextHref` outranks the generic upgrade
        // guess precisely so a route can say "not a sale, go here instead".
        nextHref: "/billing",
      },
      { status: 409 },
    );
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

    if (isRealStripeSubscriptionId(user.stripeSubscriptionId)) {
      // Only upgrade IN PLACE when the subscription is still LIVE. A trial that
      // ended (canceled / incomplete_expired / unpaid) can no longer be updated
      // by Stripe — attempting `subscriptions.update` throws, which is exactly
      // why a trial-expired user got "Couldn't start checkout" and could never
      // re-subscribe. For any non-live (or vanished) subscription, fall through
      // to a fresh Checkout session below.
      const subscription = await stripe.subscriptions
        .retrieve(user.stripeSubscriptionId)
        .catch((err: unknown) => {
          // ONLY a genuinely-missing subscription (deleted on Stripe) should
          // fall through to a new checkout. A transient error (network / 5xx)
          // must NOT silently create a DUPLICATE sub for a customer whose
          // existing sub is actually live — rethrow so it surfaces as a 502.
          if (
            err &&
            typeof err === "object" &&
            "code" in err &&
            (err as { code?: string }).code === "resource_missing"
          ) {
            return null;
          }
          throw err;
        });
      const LIVE_STATUSES = new Set(["active", "trialing", "past_due"]);
      // A LIVE subscription must be upgraded IN PLACE — it must never fall
      // through to a second Checkout (that would double-bill). Only a non-live
      // or missing sub falls through. A live sub with no billable item is an
      // abnormal Stripe state → 409, not a silent duplicate.
      if (subscription && LIVE_STATUSES.has(subscription.status)) {
        const existingItem = subscription.items.data[0];
        if (!existingItem) {
          return NextResponse.json(
            { error: "Existing subscription has no billable item" },
            { status: 409 },
          );
        }

        // Already on the requested price — a duplicate submit (or one that
        // raced a prior request to completion) landing here must be a no-op,
        // never a second `create_prorations` update against the same item.
        if (existingItem.price.id === priceId) {
          return NextResponse.json({
            url: `${process.env.NEXTAUTH_URL}/dashboard?upgraded=true`,
          });
        }

        // Idempotency: collapse a double-submit / network-retry of THIS SAME
        // upgrade intent (same subscription, same item, same target price)
        // into a single Stripe call so it can't double-prorate — without
        // permanently blocking a later, genuine re-upgrade to that price.
        // Same coarse-bucket trick as matchJobId (lib/queue.ts): a 60s window
        // collapses a burst of retries while guaranteeing a trigger that
        // arrives after the window still goes through. Stripe itself also
        // expires an idempotency key after 24h.
        const idempotencyKey = `stripe-checkout-upgrade:${user.stripeSubscriptionId}:${existingItem.id}:${priceId}:${Math.floor(Date.now() / 60_000)}`;

        const updatedSubscription = await stripe.subscriptions.update(
          user.stripeSubscriptionId,
          {
            items: [{ id: existingItem.id, price: priceId }],
            proration_behavior: "create_prorations",
            metadata: { userId: user.id },
          },
          { idempotencyKey },
        );
        const updatedPriceId =
          updatedSubscription.items.data[0]?.price.id ?? priceId;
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
            // Record WHAT IS BILLED after the in-place item swap — this path
            // returns to /dashboard without waiting for the webhook, so it must
            // leave the amount as fresh as the price id it just wrote.
            ...(() => {
              const billed = subscriptionBilledAmount(updatedSubscription);
              return {
                stripePriceAmountCents: billed.amountCents,
                stripePriceInterval: billed.interval,
              };
            })(),
            planExpiresAt,
            trialDecisionMade: true,
          },
        });

        // HYPER CREDITS — this is the IN-PLACE upgrade path, and it redirects
        // straight to /dashboard. The `customer.subscription.updated` webhook
        // grants too (activatePro), but it lands asynchronously and this user
        // is already looking at the app; the grant is idempotent per
        // (user, billing period), so calling it twice costs nothing. A PRO→MAX
        // upgrade inside a cycle is topped up to MAX's allotment here — see
        // lib/credits/activation.ts. Best-effort: the plan write is committed
        // and the nightly cron re-grants, so a failure must not 502 an upgrade.
        try {
          await grantCreditsOnPlanActivation(user.id);
        } catch (creditErr) {
          console.error(
            "[stripe/checkout] at-upgrade credit grant failed (non-fatal):",
            creditErr,
          );
          try {
            await recordAlert({
              severity: "ERROR",
              source: ALERT_SOURCES.API_STRIPE_CHECKOUT,
              code: ALERT_CODES.CREDIT_ACTIVATION_GRANT_FAILED,
              message: `At-upgrade credit grant failed for user ${user.id}: ${creditErr instanceof Error ? creditErr.message : String(creditErr)}`,
              error: creditErr,
              entityType: "user",
              entityId: user.id,
              context: { plan: updatedPlan, priceId: updatedPriceId },
            });
          } catch {
            // A failed ALERT must not 502 an upgrade that already committed.
          }
        }

        return NextResponse.json({
          url: `${process.env.NEXTAUTH_URL}/dashboard?upgraded=true`,
        });
      }
      // Non-live subscription → fall through to a new Checkout session.
    }

    const sessionParams = await applyReferralDiscountToCheckoutSessionParams(
      user.id,
      {
        customer: customerId,
        mode: "subscription",
        allow_promotion_codes: true,
        line_items: [{ price: priceId, quantity: 1 }],
        success_url: `${process.env.NEXTAUTH_URL}/dashboard?upgraded=true`,
        cancel_url: `${process.env.NEXTAUTH_URL}/pricing`,
        subscription_data: {
          metadata: { userId: user.id },
        },
      },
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
