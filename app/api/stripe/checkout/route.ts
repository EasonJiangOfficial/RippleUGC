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

function moneyDownRefusal(): NextResponse {
  return NextResponse.json(
    {
      error:
        "Changing to a smaller plan happens in billing, so you can see the new price and when it starts.",
      nextHref: "/billing",
    },
    { status: 409 },
  );
}

/** Current yearly price ids. Empty env ids never match (see planForPriceId). */
function isKnownYearlyPriceId(priceId: string | null | undefined): boolean {
  if (!priceId) return false;
  // Optional: checkout-route tests mock PLANS without LITE. A missing tier
  // must not 500 a live PRO/MAX upgrade.
  const yearlyIds = [
    PLANS.LITE?.yearlyPriceId,
    PLANS.PRO?.yearlyPriceId,
    PLANS.MAX?.yearlyPriceId,
  ];
  return yearlyIds.includes(priceId);
}

function isYearlyCommitment(user: {
  stripePriceInterval: string | null;
  stripePriceId: string | null;
}): boolean {
  return user.stripePriceInterval === "year" || isKnownYearlyPriceId(user.stripePriceId);
}

function liveItemIsYearly(price: { id?: string; recurring?: { interval?: string } | null } | string | null | undefined): boolean {
  if (!price || typeof price === "string") {
    return typeof price === "string" && isKnownYearlyPriceId(price);
  }
  return price.recurring?.interval === "year" || isKnownYearlyPriceId(price.id);
}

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

  if (
    hasLiveSubscription &&
    user.plan === parsed.data.tier &&
    user.stripePriceId === priceId
  ) {
    return NextResponse.json({ error: "Already subscribed" }, { status: 409 });
  }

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

        // Live Stripe is the source of truth when the DB interval column is
        // null or stale (it was added later). A yearly item must not be
        // swapped to monthly here — that is the portal's job.
        if (
          parsed.data.interval === "monthly" &&
          liveItemIsYearly(existingItem.price)
        ) {
          return moneyDownRefusal();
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
            // ⚠️ BUYING A PLAN UN-SCHEDULES A PENDING CANCELLATION. Without
            // this, a customer whose subscription is already set to end —
            // every one of the ~40 the V2 merge-day sweep schedules
            // (scripts/v2-merge-day-lite-migration.mts), plus anyone who
            // cancelled themselves and changed their mind — would swap onto
            // the new price here and STILL lose the plan at period end. The
            // DB write below records `planExpiresAt` from the RESPONSE, so it
            // lands as null in the same breath and the pending-expiry warning
            // clears with it.
            //
            // It is also what makes proration work as the owner expects: the
            // switch happens ON THE EXISTING SUBSCRIPTION, so Stripe credits
            // the unused part of the old price against the new one. A fresh
            // subscription alongside the old one would double-bill the
            // overlap instead.
            cancel_at_period_end: false,
            // ⛔ AND `cancel_at` TOO — THEY ARE TWO SEPARATE FIELDS AND ONE
            // DOES NOT CLEAR THE OTHER. `cancel_at_period_end: false` above
            // only clears the "end at the period boundary" flag; an EXPLICIT
            // `cancel_at` timestamp survives it untouched
            // (node_modules/stripe/types/SubscriptionsResource.d.ts — the two
            // are independent `SubscriptionUpdateParams` keys, and `cancel_at`
            // is `Emptyable`, i.e. it has to be emptied on purpose).
            //
            // ⚠️ THAT IS NOT A HYPOTHETICAL. `scripts/creator-catalyst-
            // winddown.mts` sets `cancel_at` — never `cancel_at_period_end` —
            // on 24 live Creator Catalyst subscriptions, dated
            // COMMUNITY_FUNDING_ENDS_AT (2026-09-15, lib/plan-expiry.ts).
            // Without this line a member who BUYS A V2 PLAN on 1 September
            // swaps onto the new price here, gets `planExpiresAt` written back
            // as 2026-09-15 from the response below, is walled by
            // `needsExpiredPlanDecision` on the 15th, AND has Stripe delete the
            // subscription they just paid for on the same day. Owner ruling,
            // 2026-08-31: *"For September 15th only cancel the plan if they
            // have not already chosen one of the new plans"*.
            //
            // Pinned by app/api/stripe/__tests__/checkout-clears-pending-
            // cancellation.test.ts.
            cancel_at: null,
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
