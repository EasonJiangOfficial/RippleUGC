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
import { createHash } from "crypto";

import { NextResponse } from "next/server";
import type Stripe from "stripe";

import { prisma } from "@/lib/prisma";
import { stripe, PLANS, planForPriceId } from "@/lib/stripe";
import { subscriptionBilledAmount } from "@/lib/stripe-billed-amount";
import { grantCreditsOnPlanActivation } from "@/lib/credits/activation";
import { recordAlert } from "@/lib/alerts/record";
import { isRealStripeSubscriptionId } from "@/lib/plan";
import { ALERT_SOURCES, ALERT_CODES } from "@/lib/alerts/registry";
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
  subscriptionCarriedV2Loyalty,
} from "@/lib/billing/v2-loyalty";

export type SoldTierName = "LITE" | "PRO" | "MAX";
export type BillingInterval = "monthly" | "yearly";

/**
 * ═══ THE THREE THINGS THAT CAN FAIL, AND WHY THEY ARE NOT THE SAME ════════
 *
 * Every caller used to collapse all of them into ONE 502 reading "Could not
 * change your plan. Please try again." That message is correct for two of the
 * three and a LIE for the third:
 *
 *   "retrieve" — `subscriptions.retrieve` threw with anything other than
 *                `resource_missing`. Nothing was attempted. The user is on the
 *                plan they started on and a retry is free.
 *   "update"   — `subscriptions.update` threw. Stripe refused; the item was
 *                not swapped. Same story: old plan, retry is free.
 *   "persist"  — ⚠️ STRIPE ALREADY SWAPPED THE ITEM and the LOCAL write threw.
 *                The plan HAS changed, the proration HAS been calculated, and
 *                the only thing behind is our own row — which the
 *                `customer.subscription.updated` webhook finishes on its own
 *                from the `creatorTrialChoice` metadata this path writes
 *                (app/api/stripe/webhook/route.ts:278). Telling that user
 *                "could not change your plan" contradicts their bank.
 */
export type LivePlanChangeStage = "retrieve" | "update" | "persist";

/**
 * What the buyer is told when the swap LANDED on Stripe and only the local
 * write is behind. Deliberately not "could not change your plan": it did.
 *
 * ⚠️ IT RIDES THE `error` KEY ON PURPOSE. app/pricing/decide/page.tsx:531-554
 * navigates on `data.url` and otherwise renders `data.error`; a body with
 * neither would show the generic "Could not start checkout. Please try again."
 * — the exact lie this replaces. `pending: true` is the machine-readable half.
 *
 * ⛔ AND IT DOES NOT SEND THEM TO THE DASHBOARD. `trialDecisionMade` is part of
 * the local write that just failed, and lib/trial-gate.ts:414 reads it
 * (`if (user.trialDecisionMade) return false`) — so a redirect here would be
 * walled straight back onto /pricing/decide, i.e. a loop that looks exactly
 * like the bug being fixed. The webhook lands in seconds; a refresh is honest
 * and terminates.
 */
export const LIVE_PLAN_CHANGE_PENDING_MESSAGE =
  "Your plan has changed — we're still saving the last step. Refresh in a moment and you'll be on the new plan.";

/** Thrown for the two stages where NOTHING moved, so callers keep their 502. */
export class LivePlanChangeError extends Error {
  readonly stage: LivePlanChangeStage;
  readonly cause: unknown;
  constructor(stage: LivePlanChangeStage, cause: unknown) {
    super(
      `live plan change failed at stage "${stage}": ${cause instanceof Error ? cause.message : String(cause)}`,
    );
    this.name = "LivePlanChangeError";
    this.stage = stage;
    this.cause = cause;
  }
}

/**
 * Coupon / promotion-code ids currently attached to a live subscription.
 *
 * Reads BOTH shapes: the modern `discounts` array (ids or expanded Discount
 * objects) and the legacy singular `discount`. Unknown shapes yield nothing —
 * this feeds an ALERT, and a mis-parse must never be the thing that decides a
 * money write.
 */
export function existingSubscriptionDiscountIds(sub: unknown): string[] {
  const idOf = (entry: unknown): string | null => {
    if (typeof entry === "string") return entry;
    if (!entry || typeof entry !== "object") return null;
    const rec = entry as { id?: unknown; coupon?: unknown };
    const coupon = rec.coupon as { id?: unknown } | undefined;
    if (coupon && typeof coupon === "object" && typeof coupon.id === "string") {
      return coupon.id;
    }
    return typeof rec.id === "string" ? rec.id : null;
  };
  const rec = (sub ?? {}) as { discounts?: unknown; discount?: unknown };
  const fromArray = Array.isArray(rec.discounts)
    ? rec.discounts.map(idOf).filter((id): id is string => !!id)
    : [];
  if (fromArray.length) return fromArray;
  const legacy = idOf(rec.discount);
  return legacy ? [legacy] : [];
}

/**
 * ═══ IS THIS EXACT CHANGE ALREADY ON THE SUBSCRIPTION? ════════════════════
 *
 * The retry-safety guard, and it exists because of a REPEATABLE 502.
 *
 * The no-op short-circuit below carries `&& !isCreatorTrialPlanChoice(user)`,
 * so for the 7-day MAX trial cohort it never fires while
 * `creatorTrialCompletedAt` is null — and `creatorTrialCompletedAt` is written
 * by the very transaction that failed. So every retry re-issued
 * `subscriptions.update` against a subscription Stripe had ALREADY moved and
 * re-hit the same DB failure: a user pressing the button four times prorated
 * four times over.
 *
 * The markers are the ones this path itself writes, which is why they are
 * trustworthy evidence that OUR update landed rather than someone else's.
 */
export function livePlanChangeAlreadyLanded(
  subscription: {
    cancel_at?: number | null;
    cancel_at_period_end?: boolean | null;
    items: { data: { price: { id: string } }[] };
    metadata?: { [k: string]: string } | null;
  },
  opts: {
    priceId: string;
    wantsTrialChoiceMetadata: boolean;
    wantsLoyaltyMetadata: boolean;
  },
): boolean {
  if (subscription.items.data[0]?.price.id !== opts.priceId) return false;
  if (subscription.cancel_at || subscription.cancel_at_period_end) return false;
  if (
    opts.wantsTrialChoiceMetadata &&
    subscription.metadata?.[CREATOR_TRIAL_CHOICE_METADATA_KEY] !== "1"
  ) {
    return false;
  }
  if (
    opts.wantsLoyaltyMetadata &&
    !subscriptionCarriedV2Loyalty(subscription.metadata)
  ) {
    return false;
  }
  return true;
}

/**
 * The idempotency key for one subscription update.
 *
 * ⚠️ IT HASHES THE ACTUAL PARAMS, and that is the whole point. The old key was
 * `sub:item:price:minute-bucket` — it named nothing about `discounts` or
 * `metadata`, and BOTH of those flip mid-minute for exactly the cohort that
 * retries: `v2LoyaltyClaimedAt` and `creatorTrialCompletedAt` are stamped by
 * the local write, so attempt #2 inside the same 60s bucket sends the SAME key
 * with DIFFERENT params — which Stripe rejects outright as an
 * `idempotency_error`, turning a recoverable retry into a hard failure.
 *
 * The minute bucket stays: same intent + same params inside 60s collapses to
 * one `create_prorations` call, while a genuine later re-change still goes
 * through. Same coarse-bucket trick as matchJobId (lib/queue.ts).
 */
export function livePlanChangeIdempotencyKey(
  subscriptionId: string,
  itemId: string,
  priceId: string,
  params: Stripe.SubscriptionUpdateParams,
  now: number = Date.now(),
): string {
  const fingerprint = createHash("sha256")
    .update(JSON.stringify(params))
    .digest("hex")
    .slice(0, 32);
  return `stripe-checkout-upgrade:${subscriptionId}:${itemId}:${priceId}:${Math.floor(now / 60_000)}:${fingerprint}`;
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
 * ═══ THE ONE PLACE A FAILED LIVE PLAN CHANGE BECOMES AN ARTIFACT ══════════
 *
 * Before this existed, `grep -c recordAlert app/api/pricing/decision/` was
 * ZERO across all three routes (unlike app/api/stripe/checkout/route.ts:227,
 * which has always filed STRIPE_CHECKOUT_FAILED), so a production "Could not
 * change your plan" left nothing behind but a console line in a log nobody
 * greps by user. Filed HERE, once, rather than three times in the routes — the
 * same reason `applyLivePlanChange` itself is shared: three copies drift.
 *
 * Entity-scoped per user (recordAlert folds entityType+entityId into the
 * fingerprint) so one user's repeatable failure does not dedupe on top of a
 * different user's, and `context.stage` carries which call threw.
 *
 * NEVER THROWS — `recordAlert` swallows its own failures by contract, and this
 * wrapper adds a second belt so a dead alerts table can never be the reason a
 * plan change reports differently from what Stripe actually did.
 */
async function recordLivePlanChangeFailure(input: {
  stage: LivePlanChangeStage;
  user: { id: string };
  subscriptionId: string;
  priceId: string;
  interval: BillingInterval;
  logLabel: string;
  error: unknown;
}): Promise<void> {
  try {
    await recordAlert({
      // "persist" is a DIVERGENCE, not a refusal: money moved and the local
      // row disagrees with Stripe until the webhook lands. The other two
      // stages left the world exactly as they found it.
      severity: input.stage === "persist" ? "CRITICAL" : "ERROR",
      source: ALERT_SOURCES.API_STRIPE_CHECKOUT,
      code: ALERT_CODES.STRIPE_LIVE_PLAN_CHANGE_FAILED,
      message: `Live plan change failed at "${input.stage}" for user ${input.user.id}: ${input.error instanceof Error ? input.error.message : String(input.error)}`,
      error: input.error,
      entityType: "user",
      entityId: input.user.id,
      context: {
        stage: input.stage,
        logLabel: input.logLabel,
        subscriptionId: input.subscriptionId,
        priceId: input.priceId,
        interval: input.interval,
        // The operator's first question on a "persist" row.
        stripeCommitted: input.stage === "persist",
      },
    });
  } catch {
    // An alert failure must never change what the caller reports.
  }
}

/**
 * Move a LIVE subscription onto `priceId`, in place.
 *
 * Returns the response to send, or **`null`** when the subscription is not
 * live (cancelled / expired / deleted on Stripe) — the caller then falls
 * through to a fresh Stripe Checkout session, which is the only way such a
 * user can subscribe again.
 *
 * ⚠️ IT THROWS ON A STRIPE FAILURE, on purpose — but ONLY on the two stages
 * where nothing moved ("retrieve", "update"). Each caller already wraps its
 * Stripe work in a try/catch that returns its own 502; swallowing there would
 * hide a real outage behind a fall-through that creates a DUPLICATE
 * subscription. The alert is filed HERE, once, for all four callers — the
 * three /api/pricing/decision routes never recorded one at all.
 *
 * ⛔ THE THIRD STAGE DOES NOT THROW. Once `subscriptions.update` returns,
 * Stripe has committed and the plan HAS changed; a failed local write is a
 * divergence the webhook repairs, not a refusal. It comes back as a 202
 * carrying {@link LIVE_PLAN_CHANGE_PENDING_MESSAGE}, because the 502 the
 * callers would otherwise send says the opposite of what the buyer's own
 * subscription now says.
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
  // ⚠️ `sub_` PREFIX, NOT TRUTHINESS. `admin-override` / `dual-account-max`
  // are SENTINEL ids, not Stripe objects — handing one to
  // `subscriptions.retrieve` throws and would strand a comped account.
  if (!isRealStripeSubscriptionId(user.stripeSubscriptionId)) return null;

  // ONLY a genuinely-missing subscription (deleted on Stripe) may fall through
  // to a new checkout. A transient error (network / 5xx) must NOT silently
  // create a DUPLICATE sub for a customer whose existing sub is actually live.
  const subscriptionId = user.stripeSubscriptionId;
  const subscription = await stripe.subscriptions
    .retrieve(subscriptionId)
    .catch(async (err: unknown) => {
      if (
        err &&
        typeof err === "object" &&
        "code" in err &&
        (err as { code?: string }).code === "resource_missing"
      ) {
        return null;
      }
      // STAGE "retrieve": nothing was attempted, the user is still on the plan
      // they started on, and the caller's 502 + "please try again" is true.
      await recordLivePlanChangeFailure({
        stage: "retrieve",
        user,
        subscriptionId,
        priceId,
        interval,
        logLabel,
        error: err,
      });
      throw new LivePlanChangeError("retrieve", err);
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
  if (existingItem.price.id === priceId && !loyaltyDiscounts && !subscription.cancel_at && !subscription.cancel_at_period_end && !isCreatorTrialPlanChoice(user)) {
    return NextResponse.json({ url: successUrl });
  }

  // Live Stripe is the source of truth when the DB interval column is null or
  // stale (it was added later). A yearly item must not be swapped to monthly
  // here — that is the portal's job.
  if (interval === "monthly" && liveItemIsYearly(existingItem.price)) {
    return moneyDownRefusal();
  }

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

  const wantsTrialChoiceMetadata = isCreatorTrialPlanChoice(user);
  const wantsLoyaltyMetadata = !!loyaltyDiscounts;

  const updateParams: Stripe.SubscriptionUpdateParams = {
    items: [{ id: existingItem.id, price: priceId }],
    // ⚠️ THE SWITCH HAPPENS ON THE EXISTING SUBSCRIPTION, so Stripe credits
    // the unused part of the old price against the new one. A fresh
    // subscription alongside the old one would double-bill the overlap.
    // ⛔ THAT CREDIT IS A CREDIT, NOT A REFUND — Stripe does not refund a
    // negative proration, it lands on the customer's credit balance and
    // eats the next invoices. Owner, 2026-08-31: *"On the downgrade credit
    // thing, yeah that's fine"*. Do not build a refund path. The buyer is
    // told, on /pricing/decide, before they click.
    proration_behavior: "create_prorations",
    // ⚠️ BUYING A PLAN UN-SCHEDULES A PENDING CANCELLATION. Without this, a
    // customer whose subscription is already set to end — every one of the
    // ~40 the V2 merge-day sweep schedules
    // (scripts/v2-merge-day-lite-migration.mts), plus anyone who cancelled
    // themselves and changed their mind — would swap onto the new price
    // here and STILL lose the plan at period end.
    cancel_at_period_end: false,
    // ⛔ AND `cancel_at` TOO — THEY ARE TWO SEPARATE FIELDS AND ONE DOES NOT
    // CLEAR THE OTHER. `cancel_at_period_end: false` above only clears the
    // "end at the period boundary" flag; an EXPLICIT `cancel_at` timestamp
    // survives it untouched (they are independent, `Emptyable`
    // `SubscriptionUpdateParams` keys).
    //
    // ⚠️ NOT HYPOTHETICAL. `scripts/creator-catalyst-winddown.mts` sets
    // `cancel_at` — never `cancel_at_period_end` — on 24 live Creator
    // Catalyst subscriptions, dated COMMUNITY_FUNDING_ENDS_AT (2026-09-15,
    // lib/plan-expiry.ts). Without this line a member who buys a V2 plan on
    // 1 September swaps onto the new price, gets `planExpiresAt` written
    // back as 2026-09-15 from the response below, is walled by
    // `needsExpiredPlanDecision` on the 15th, AND has Stripe delete the
    // subscription they just paid for on the same day. Owner ruling,
    // 2026-08-31: *"For September 15th only cancel the plan if they have
    // not already chosen one of the new plans"*.
    cancel_at: null,
    // ⛔ `discounts` REPLACES. IT DOES NOT MERGE. ═══════════════════════════
    // Stripe treats this key as the complete new discount set for the
    // subscription, so sending the 10% loyalty coupon DELETES whatever was
    // there. And the people who reach this line are not a random slice: the
    // ONLY users `v2LoyaltyOffer` says yes to are members of
    // CATALYST_LOYALTY_BRAND_ID (lib/billing/v2-loyalty.ts:51-56) — i.e.
    // EXACTLY the cohort whose $0.00 renewals exist because of a 100%-off
    // comp coupon, the one scripts/creator-catalyst-winddown.mts refuses to
    // go near: *"A 100% off coupon is the ONLY reason these renewals cost
    // $0.00 … DELETING THE COUPON WOULD CHARGE THEM $49 EACH, AUTOMATICALLY.
    // This script never reads, writes, or removes a coupon or a discount."*
    //
    // ⚠️ THE REPLACEMENT STANDS — AND IS RECORDED. Merging would be worse,
    // not better: keeping a 100%-off comp on a subscription the member just
    // chose to PAY for carries the ended Catalyst funding straight past the
    // 2026-09-15 cutoff, which is the thing the wind-down exists to stop.
    // What was wrong was doing it as a silent side effect of a spread. The
    // displacement is now filed as STRIPE_LIVE_PLAN_CHANGE_DISCOUNT_REPLACED
    // below, naming every coupon id it removes, BEFORE the call is made.
    ...(loyaltyDiscounts ? { discounts: loyaltyDiscounts } : {}),
    metadata: {
      userId: user.id,
      // Let the webhook finish the same atomic plan/claim write if Stripe
      // succeeds but the local transaction fails. Ordinary renewals omit it.
      ...(wantsTrialChoiceMetadata
        ? { [CREATOR_TRIAL_CHOICE_METADATA_KEY]: "1" }
        : {}),
      // Records on the Stripe object itself that this subscription bought in
      // with the loyalty coupon — the webhook reads the same key.
      ...(loyaltyDiscounts
        ? { [V2_LOYALTY_METADATA_KEY]: V2_LOYALTY_METADATA_VALUE }
        : {}),
    },
  };

  // ═══ RETRY SAFETY — DO NOT RE-ISSUE AN UPDATE STRIPE ALREADY TOOK ════════
  // See {@link livePlanChangeAlreadyLanded}. When the live subscription
  // already carries this exact change, the first attempt's Stripe half
  // succeeded and only the local write below is owed; re-sending it would
  // prorate a second time against the same item for no reason.
  const alreadyLanded = livePlanChangeAlreadyLanded(subscription, {
    priceId,
    wantsTrialChoiceMetadata,
    wantsLoyaltyMetadata,
  });

  if (!alreadyLanded && loyaltyDiscounts) {
    const displaced = existingSubscriptionDiscountIds(subscription);
    if (displaced.length) {
      try {
        await recordAlert({
          severity: "WARN",
          source: ALERT_SOURCES.API_STRIPE_CHECKOUT,
          code: ALERT_CODES.STRIPE_LIVE_PLAN_CHANGE_DISCOUNT_REPLACED,
          message: `Live plan change replaced ${displaced.length} existing subscription discount(s) for user ${user.id}: ${displaced.join(", ")}`,
          entityType: "user",
          entityId: user.id,
          context: {
            logLabel,
            subscriptionId,
            priceId,
            displacedDiscountIds: displaced,
            replacementCouponIds: loyaltyDiscounts.map((d) => d.coupon),
          },
        });
      } catch {
        // The record is evidence, never a gate on the money write.
      }
    }
  }

  const updatedSubscription = alreadyLanded
    ? subscription
    : await stripe.subscriptions
        .update(subscriptionId, updateParams, {
          idempotencyKey: livePlanChangeIdempotencyKey(
            subscriptionId,
            existingItem.id,
            priceId,
            updateParams,
          ),
        })
        .catch(async (err: unknown) => {
          // STAGE "update": Stripe refused, the item was NOT swapped, the user
          // is on their old plan. The caller's 502 is honest here.
          await recordLivePlanChangeFailure({
            stage: "update",
            user,
            subscriptionId,
            priceId,
            interval,
            logLabel,
            error: err,
          });
          throw new LivePlanChangeError("update", err);
        });

  const updatedPriceId = updatedSubscription.items.data[0]?.price.id ?? priceId;
  const updatedPlan = planForPriceId(updatedPriceId) ?? fallbackTier;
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

  // ═══ STAGE "persist" — THE ONE THAT MUST NOT SAY "COULD NOT CHANGE" ══════
  // Everything above has COMMITTED ON STRIPE. The item is swapped, the
  // proration is calculated, the pending cancellation is cleared. If the local
  // write throws now, the only thing wrong with the world is our own row — and
  // the `customer.subscription.updated` webhook repairs it from the
  // `creatorTrialChoice` metadata written above (app/api/stripe/webhook/
  // route.ts:278 → the SAME persistCreatorTrialPlanChoice).
  //
  // So this no longer re-throws into the caller's
  // `502 "Could not change your plan. Please try again."`. That message was
  // false — the plan HAD changed — and it was also a trap: with
  // `creatorTrialCompletedAt` still null the no-op short-circuit above could
  // not fire, so "try again" re-issued the Stripe update every single time.
  try {
    if (wantsTrialChoiceMetadata) {
      await persistCreatorTrialPlanChoice(user.id, planData);
    } else {
      await prisma.user.update({ where: { id: user.id }, data: planData });
    }
  } catch (persistErr) {
    console.error(
      `[${logLabel}] plan change committed on Stripe but the local write failed:`,
      persistErr,
    );
    await recordLivePlanChangeFailure({
      stage: "persist",
      user,
      subscriptionId,
      priceId,
      interval,
      logLabel,
      error: persistErr,
    });
    return NextResponse.json(
      {
        error: LIVE_PLAN_CHANGE_PENDING_MESSAGE,
        pending: true,
        stage: "persist",
      },
      { status: 202 },
    );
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
