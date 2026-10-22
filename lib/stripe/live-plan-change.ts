import { persistCreatorTrialPlanChoice } from "@/lib/billing/creator-trial-plan-choice";
/**
 * ═══ ONE IN-PLACE SUBSCRIPTION CHANGE, FOR EVERY SURFACE THAT SELLS ═══════
 *
 * A user who already holds a LIVE Stripe subscription does not "check out".
 * Their plan change is an item swap on the subscription they already have,
 * with `create_prorations`, and it must clear BOTH pending-cancellation
 * fields. Getting any one of those three wrong is a money bug, and each one
 * has already cost a real bug (see the comments on the update call below).
 *
 * ⚠️ WHY IT LIVES HERE INSTEAD OF IN `app/api/stripe/checkout/route.ts`.
 * It used to be inline in that route, which meant only /pricing and /billing
 * could change a live subscriber's plan. `/pricing/decide` — the screen the
 * V2 merge-day sweep and the Creator Catalyst wind-down both send people to —
 * posts to `/api/pricing/decision/{lite,pro,max}` instead, and all three of
 * those routes answered a live subscriber with `409 "Already subscribed"`.
 * The decide page turned that into `router.replace("/dashboard")`, so the
 * entire still-subscribed cohort (38 users, plus 24 Creator Catalyst members
 * on live MAX subscriptions) was bounced off the screen, silently, still on
 * their old plan. Extracted 2026-08-31 so those four routes cannot drift.
 *
 * ⛔ DO NOT WRITE A SECOND UPDATE PATH. If a new surface needs to move a live
 * subscriber onto another price, it calls {@link applyLivePlanChange}.
 */
import { NextResponse } from "next/server";

import { prisma } from "@/lib/prisma";
import { stripe, PLANS, planForPriceId } from "@/lib/stripe";
import { subscriptionBilledAmount } from "@/lib/stripe-billed-amount";
import { grantCreditsOnPlanActivation } from "@/lib/credits/activation";
import { recordAlert } from "@/lib/alerts/record";
import { isRealStripeSubscriptionId } from "@/lib/plan";
import { ALERT_SOURCES, ALERT_CODES } from "@/lib/alerts/registry";
import { isRetiredV2Price } from "@/lib/stripe/subscription-price-restore";
// ⛔ THE PRE-V2 LOYALTY DISCOUNT REACHES *THIS* PATH TOO, and this is the path
// that matters most for it: the ~40 still-subscribed merge-day users are
// `status: "active"` (merely SCHEDULED to cancel), so they are changed in place
// here and never see a Checkout Session. A discount wired only into Checkout
// would give the cohort it was built for nothing. See lib/billing/v2-loyalty.ts.
import {
  CREATOR_TRIAL_CHOICE_METADATA_KEY,
  V2_LOYALTY_METADATA_KEY,
  V2_LOYALTY_METADATA_VALUE,
  v2LoyaltySubscriptionDiscounts,
  isCreatorTrialPlanChoice,
} from "@/lib/billing/v2-loyalty";

export type SoldTierName = "LITE" | "PRO" | "MAX";
export type BillingInterval = "monthly" | "yearly";

/**
 * ⛔ LITE IS OFF SALE (owner, 2026-10-21: "Old plans exactly" — Pro and Max).
 * One sentence for every route that refuses it, so they cannot drift.
 */
export const LITE_OFF_SALE_ERROR =
  "Lite is no longer available. Choose Pro or Max.";

/** The 400 every selling route answers a LITE request with. */
export function liteOffSaleRefusal(): NextResponse {
  return NextResponse.json(
    { error: LITE_OFF_SALE_ERROR, code: "LITE_OFF_SALE" },
    { status: 400 },
  );
}

/**
 * The COMMITMENT refusal — yearly → monthly. Still a refusal after the
 * 2026-08-31 ruling that unblocked the tier step down: swapping a yearly item
 * to monthly mid-year throws away months already paid for, and the Stripe
 * portal is the only screen that shows the new price, the effective date, and
 * takes a confirmation first.
 */
export function moneyDownRefusal(): NextResponse {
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
export function isKnownYearlyPriceId(
  priceId: string | null | undefined,
): boolean {
  if (!priceId) return false;
  // Optional chaining: route tests mock PLANS with a single tier. A missing
  // tier must not 500 a live upgrade.
  return [
    PLANS.LITE?.yearlyPriceId,
    PLANS.PRO?.yearlyPriceId,
    PLANS.MAX?.yearlyPriceId,
  ].includes(priceId);
}

/** Is this user's CURRENT commitment a yearly one, per the DB columns? */
export function isYearlyCommitment(user: {
  stripePriceInterval?: string | null;
  stripePriceId?: string | null;
}): boolean {
  return (
    user.stripePriceInterval === "year" ||
    isKnownYearlyPriceId(user.stripePriceId)
  );
}

function liveItemIsYearly(
  price:
    | { id?: string; recurring?: { interval?: string } | null }
    | string
    | null
    | undefined,
): boolean {
  if (!price || typeof price === "string") {
    return typeof price === "string" && isKnownYearlyPriceId(price);
  }
  return price.recurring?.interval === "year" || isKnownYearlyPriceId(price.id);
}

type LivePlanChangeUser = {
  id: string;
  /** The stored plan. ADMIN is kept through the swap (see `keepAdmin`). */
  plan?: string;
  stripeSubscriptionId: string | null;
  // ── Read-only inputs to the pre-V2 loyalty decision, straight off the User
  // row the caller already loaded. ⛔ NEVER from the request body.
  migratedFromV1At: Date | null;
  createdAt: Date;
  v2LoyaltyClaimedAt: Date | null;
  creatorMemberships?: readonly { brandId: string }[];
  creatorTrialOfferAt?: Date | null;
  creatorTrialCompletedAt?: Date | null;
};

/**
 * Move a LIVE subscription onto `priceId`, in place.
 *
 * Returns the response to send, or **`null`** when the subscription is not
 * live (cancelled / expired / deleted on Stripe) — the caller then falls
 * through to a fresh Stripe Checkout session, which is the only way such a
 * user can subscribe again.
 *
 * ⚠️ IT THROWS ON STRIPE FAILURE, on purpose. Each caller already wraps its
 * Stripe work in a try/catch that returns its own 502 and records its own
 * alert; swallowing here would hide a real outage behind a fall-through that
 * creates a DUPLICATE subscription.
 *
 * ⛔ IT NEVER MOVES ANYONE TO LITE. A LITE target is refused with a 400 before
 * Stripe is called, whichever route asked. An existing LITE subscriber keeps
 * LITE simply by not changing plan.
 */
export async function applyLivePlanChange(opts: {
  user: LivePlanChangeUser;
  priceId: string;
  interval: BillingInterval;
  /** Used only if Stripe hands back a price id we cannot map to a tier. */
  fallbackTier: SoldTierName;
  /** Where to send the buyer once the swap lands. */
  successUrl: string;
  /** Prefixes the console/alert lines, e.g. "stripe/checkout". */
  logLabel: string;
}): Promise<NextResponse | null> {
  const { user, priceId, interval, fallbackTier, successUrl, logLabel } = opts;
  // ⛔ ADMIN IS OPERATOR-GRANTED. A billing change never demotes it; the
  // subscription fields still update, only `plan` stays. Same rule as the
  // webhook's activatePro.
  const keepAdmin = <P extends SoldTierName>(priced: P): P | "ADMIN" =>
    user.plan === "ADMIN" ? "ADMIN" : priced;
  if (fallbackTier === "LITE" || planForPriceId(priceId) === "LITE") {
    return liteOffSaleRefusal();
  }
  // ⚠️ `sub_` PREFIX, NOT TRUTHINESS. `admin-override` / `dual-account-max`
  // are SENTINEL ids, not Stripe objects — handing one to
  // `subscriptions.retrieve` throws and would strand a comped account.
  if (!isRealStripeSubscriptionId(user.stripeSubscriptionId)) return null;

  // ONLY a genuinely-missing subscription (deleted on Stripe) may fall through
  // to a new checkout. A transient error (network / 5xx) must NOT silently
  // create a DUPLICATE sub for a customer whose existing sub is actually live.
  const subscription = await stripe.subscriptions
    .retrieve(user.stripeSubscriptionId)
    .catch((err: unknown) => {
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
  if (!subscription || !LIVE_STATUSES.has(subscription.status)) return null;

  // A live sub with no billable item is an abnormal Stripe state → 409, never
  // a silent fall-through to a second Checkout (that would double-bill).
  const existingItem = subscription.items.data[0];
  if (!existingItem) {
    return NextResponse.json(
      { error: "Existing subscription has no billable item" },
      { status: 409 },
    );
  }

  // Already on the requested price — a duplicate submit (or one that raced a
  // prior request to completion) must be a no-op, never a second
  // `create_prorations` update against the same item.
  const loyaltyDiscounts = v2LoyaltySubscriptionDiscounts(user, interval);
  if (existingItem.price.id === priceId && !loyaltyDiscounts && !subscription.cancel_at && !subscription.cancel_at_period_end) {
    // Already on this price. Do not ask Stripe to no-op-update it (that 502'd
    // Sue on /pricing/decide). Still close an outstanding creator-trial offer
    // so the decide wall lets them through.
    if (isCreatorTrialPlanChoice(user)) {
      await persistCreatorTrialPlanChoice(user.id, {
        plan: keepAdmin(planForPriceId(priceId) ?? fallbackTier),
        stripeSubscriptionId: subscription.id,
        stripePriceId: priceId,
        trialDecisionMade: true,
      });
    }
    return NextResponse.json({ url: successUrl });
  }

  // Live Stripe is the source of truth when the DB interval column is null or
  // stale (it was added later). A yearly item must not be swapped to monthly
  // here — that is the portal's job.
  if (interval === "monthly" && liveItemIsYearly(existingItem.price)) {
    return moneyDownRefusal();
  }

  // Idempotency: collapse a double-submit / network-retry of THIS SAME intent
  // (same subscription, same item, same target price) into a single Stripe
  // call so it can't double-prorate — without permanently blocking a later,
  // genuine re-change to that price. Same coarse-bucket trick as matchJobId
  // (lib/queue.ts): a 60s window collapses a burst of retries while
  // guaranteeing a trigger arriving after the window still goes through.
  const idempotencyKey = `stripe-checkout-upgrade:${user.stripeSubscriptionId}:${existingItem.id}:${priceId}:${Math.floor(Date.now() / 60_000)}`;

  // ═══ PRE-V2 LOYALTY — 10% OFF THE FIRST MONTH, ON THIS PATH TOO ═════════
  // `undefined` when they are not eligible (or the coupon env var is unset),
  // and `undefined` is deliberate: an EMPTY ARRAY tells Stripe to clear every
  // discount on the subscription and inherit the customer's, which would strip
  // a discount somebody else granted. Monthly only — `duration: "once"` means
  // one INVOICE, and on a yearly item that invoice is a whole year.
  //
  // Stripe calculates credits for the unused old price on the SAME subscription.
  // Existing discounts affect prorations; the new once coupon applies to the
  // first eligible invoice, not a cash refund. Never calculate a refund locally.

  // Stripe rejects an update that contains both cancellation parameters. Clear
  // the kind of cancellation the live subscription actually carries: the flag
  // for an at-period-end cancellation, or the timestamp for an explicit one.
  // If nothing is scheduled, omit both fields.
  // ⛔ A SUBSCRIBER STILL ON A RETIRED V2 PRO/MAX PRICE ($149/$1,428/$349/
  // $3,108). Owner, 2026-10-21: existing subscribers are "Lower at next
  // renewal" — no refunds, no credit notes. Every restored price of the same
  // interval is lower, so `create_prorations` would put the unused part of the
  // retired price on the customer's credit balance at once (up to ~$2,160 on
  // a $3,108 year). `none` swaps the plan now and bills the new price from the
  // next renewal, exactly as the restore job does. An interval step UP
  // (monthly to yearly) still prorates: the year's charge consumes the credit.
  const fromRetiredV2 = isRetiredV2Price(existingItem.price);
  const sameInterval = liveItemIsYearly(existingItem.price) === (interval === "yearly");
  const prorationBehavior = fromRetiredV2 && sameInterval ? "none" : "create_prorations";

  const cancellationReset = subscription.cancel_at_period_end
    ? { cancel_at_period_end: false as const }
    : subscription.cancel_at
      ? { cancel_at: null }
      : {};

  const updatedSubscription = await stripe.subscriptions.update(
    user.stripeSubscriptionId,
    {
      items: [{ id: existingItem.id, price: priceId }],
      // ⚠️ THE SWITCH HAPPENS ON THE EXISTING SUBSCRIPTION, so Stripe credits
      // the unused part of the old price against the new one. A fresh
      // subscription alongside the old one would double-bill the overlap.
      // ⛔ THAT CREDIT IS A CREDIT, NOT A REFUND — Stripe does not refund a
      // negative proration, it lands on the customer's credit balance and
      // eats the next invoices. Owner, 2026-08-31: *"On the downgrade credit
      // thing, yeah that's fine"*. Do not build a refund path. The buyer is
      // told, on /pricing/decide, before they click.
      proration_behavior: prorationBehavior,
      ...cancellationReset,
      ...(loyaltyDiscounts ? { discounts: loyaltyDiscounts } : {}),
      metadata: {
        userId: user.id,
        // Let the webhook finish the same atomic plan/claim write if Stripe
        // succeeds but the local transaction fails. Ordinary renewals omit it.
        ...(isCreatorTrialPlanChoice(user)
          ? { [CREATOR_TRIAL_CHOICE_METADATA_KEY]: "1" }
          : {}),
        // Records on the Stripe object itself that this subscription bought in
        // with the loyalty coupon — the webhook reads the same key.
        ...(loyaltyDiscounts
          ? { [V2_LOYALTY_METADATA_KEY]: V2_LOYALTY_METADATA_VALUE }
          : {}),
      },
    },
    { idempotencyKey },
  );

  const updatedPriceId = updatedSubscription.items.data[0]?.price.id ?? priceId;
  const updatedPlan = keepAdmin(planForPriceId(updatedPriceId) ?? fallbackTier);
  const planExpiresAt = updatedSubscription.cancel_at
    ? new Date(updatedSubscription.cancel_at * 1000)
    : null;

  const planData = {
      plan: updatedPlan,
      stripeSubscriptionId: updatedSubscription.id,
      stripePriceId: updatedPriceId,
      // Record WHAT IS BILLED after the in-place item swap — this path returns
      // the user to the app without waiting for the webhook, so it must leave
      // the amount as fresh as the price id it just wrote.
      ...(() => {
        const billed = subscriptionBilledAmount(updatedSubscription);
        return {
          stripePriceAmountCents: billed.amountCents,
          stripePriceInterval: billed.interval,
        };
      })(),
      planExpiresAt,
      // The buyer has now chosen a plan, so the /pricing/decide wall is done.
      trialDecisionMade: true,
      // ONCE, PER PERSON. Stamped here — where the money actually moved — and
      // only if it was not already stamped, so a later re-change can never
      // rewrite when the offer was spent. `v2LoyaltyOffer` refuses a non-null
      // stamp, so a second visit to this path gets no second discount.
      ...(loyaltyDiscounts && !user.v2LoyaltyClaimedAt
        ? { v2LoyaltyClaimedAt: new Date() }
        : {}),
    };
  if (updatedPlan === "LITE") {
    const { persistLitePlanChange } = await import("@/lib/credits/lite-reset");
    await persistLitePlanChange(user.id, planData, isCreatorTrialPlanChoice(user));
  } else if (isCreatorTrialPlanChoice(user)) {
    await persistCreatorTrialPlanChoice(user.id, planData);
  } else {
    await prisma.user.update({ where: { id: user.id }, data: planData });
  }

  // HYPER CREDITS — this path redirects straight into the app. The
  // `customer.subscription.updated` webhook grants too (activatePro), but it
  // lands asynchronously and this user is already looking at the product; the
  // grant is idempotent per (user, billing period), so calling it twice costs
  // nothing. Best-effort: the plan write is committed and the nightly cron
  // re-grants, so a failure must not 502 a change that already landed.
  try {
    await grantCreditsOnPlanActivation(user.id);
  } catch (creditErr) {
    console.error(
      `[${logLabel}] at-upgrade credit grant failed (non-fatal):`,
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
      // A failed ALERT must not 502 a change that already committed.
    }
  }

  return NextResponse.json({ url: successUrl });
}
