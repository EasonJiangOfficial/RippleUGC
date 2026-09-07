/**
 * ═══ THE PRE-V2 LOYALTY DISCOUNT — 30% OFF THE FIRST MONTH ════════════════
 *
 * Owner, 2026-09-01, verbatim:
 *
 *   "also for current users of ripple when v2 merges give them discount on the
 *    plans like 30% off or something for the first month since they were with
 *    us before v2"
 *   "for the pre v2 loyalty yeah make sure 30% first month shows up on the
 *    decision screen for them"
 *
 * ⛔ ONE PREDICATE, ONE MODULE. Nothing anywhere else may re-derive "was this
 * person with us before V2" or re-read the coupon env var. Both purchase paths
 * and the decide screen read this file and nothing else.
 *
 * ═══ THE TWO PURCHASE PATHS, AND WHY BOTH MATTER ══════════════════════════
 * There are exactly two ways a person buys a V2 plan, and the merge-day cohort
 * takes the SECOND one:
 *
 *   1. A fresh Stripe Checkout Session — for someone with no live subscription.
 *      `app/api/stripe/checkout/route.ts` and the three
 *      `app/api/pricing/decision/{lite,pro,max}` routes.
 *      → {@link applyV2LoyaltyDiscountToCheckoutSessionParams}
 *
 *   2. An IN-PLACE subscription update — `lib/stripe/live-plan-change.ts`.
 *      A subscriber whose subscription is merely SCHEDULED to cancel (which is
 *      every one of the ~40 users `scripts/v2-merge-day-lite-migration.mts`
 *      touches) is still `status: "active"`, so they take THIS path and never
 *      see a Checkout Session at all.
 *      → {@link v2LoyaltySubscriptionDiscounts}
 *
 * A discount wired only into Checkout Sessions would give the cohort this was
 * built for exactly nothing. Stripe takes the coupon differently in each:
 * a session takes `discounts: [{ coupon }]`
 * (Stripe.Checkout.SessionCreateParams.Discount), a subscription update takes
 * its own `discounts: [{ coupon }]` on
 * `Stripe.SubscriptionUpdateParams` (verified against the pinned SDK,
 * stripe@20.4.1 / apiVersion 2026-02-25.clover — `SubscriptionsResource.d.ts`
 * line 1076). They are NOT the same field and one does not imply the other.
 *
 * ═══ ⚠️ MONTHLY ONLY, AND THAT IS A MONEY DECISION ════════════════════════
 * The coupon is `duration: "once"`, which means "one invoice", NOT "one month".
 * On a YEARLY subscription the first invoice is the whole year, so the same
 * coupon would take 30% off twelve months — on MAX that is ~$1250 given away
 * instead of ~$105. The owner asked for "the first month". So the discount is
 * attached on MONTHLY billing only, on both paths, and the decide screen only
 * shows it while the toggle is on Monthly.
 *
 * ═══ ⚠️ WHAT HAPPENS WHEN THE COUPON MEETS A PRORATION (PATH 2) ═══════════
 * Path 2 already runs `proration_behavior: "create_prorations"`, and for the
 * merge-day cohort the move is usually a DOWNGRADE (PRO/MAX → LITE), which
 * generates a NEGATIVE proration. Worked through:
 *
 *   · Prorations are computed from the PRICE, not from the discounted amount,
 *     so attaching a coupon never enlarges the credit Ripple owes.
 *   · The coupon rides on the SUBSCRIPTION, so it applies to the next invoice
 *     the subscription raises — the one carrying the proration lines.
 *   · An invoice total in Stripe is floored at zero. A percent-off coupon can
 *     only ever REDUCE what is charged; it can never turn into money paid out.
 *     There is no path here to a negative total, and none to a refund —
 *     Stripe does not refund negative prorations, it banks them as customer
 *     credit (already true today, already stated on the decide screen by
 *     `EXISTING_SUBSCRIBER_CREDIT_NOTE`).
 *   · WORST CASE FOR RIPPLE is therefore exactly "30% off one month" and
 *     never more. WORST CASE FOR THE CUSTOMER is that their downgrade credit
 *     had already taken that invoice to $0, so the 30% lands on nothing — they
 *     paid LESS than the discount promised, not more. That is why the on-screen
 *     copy says the discount applies to the first month "or your credit covers
 *     it, whichever comes first" rather than promising a specific dollar
 *     movement to a customer who may owe nothing.
 *
 * ═══ ⚠️ ELIGIBILITY IS SERVER-SIDE, ALWAYS ════════════════════════════════
 * ⛔ NO CLIENT INPUT REACHES THIS FILE. `isPreV2User` takes User columns read
 * from the database inside the request, never a request body. The decide
 * screen is told what the server already decided; it cannot ask for it. A
 * forged `{ loyalty: true }` in a POST body is not read by any caller.
 */
import type Stripe from "stripe";

/** The headline number. One place, so copy and Stripe cannot disagree. */
export const V2_LOYALTY_PERCENT_OFF = 30;

/**
 * ⚠️ SET THIS ON MERGE DAY. V2 has not merged at the time of writing, so the
 * date is not knowable — it is ONE named constant precisely so nobody has to
 * hunt for a hard-coded date inside a function later.
 *
 * `null` is SAFE, not broken: eligibility falls back to the `migratedFromV1At`
 * cohort marker alone, which is the authoritative signal anyway (below). The
 * constant only WIDENS the cohort; it can never be the sole reason someone is
 * refused.
 *
 * Format: an ISO-8601 instant, e.g. `new Date("2026-09-05T00:00:00.000Z")`.
 */
export const V2_MERGE_AT: Date | null = null;

/**
 * The Stripe coupon (`percent_off: 30`, `duration: "once"`), created BY HAND by
 * the owner — this codebase never creates, edits or deletes a Stripe coupon.
 *
 * ⚠️ UNSET MEANS "THE OFFER IS OFF", EVERYWHERE AND SILENTLY. No crash, and no
 * half state: with no coupon id there is nothing to attach at purchase, so the
 * decide screen must not advertise a discount it cannot deliver. Every reader
 * below funnels through {@link v2LoyaltyOffer}, so display and purchase can
 * never disagree about whether the offer exists.
 */
export function v2LoyaltyCouponId(): string | null {
  const id = process.env.STRIPE_V2_LOYALTY_COUPON_ID?.trim();
  return id ? id : null;
}

/** The only User columns this module reads. */
export interface V2LoyaltyUser {
  /**
   * THE COHORT MARKER, stamped by `scripts/migrate-pre-v2-users-to-trial.ts`
   * on EVERY pre-V2 candidate — granted, flagged AND paying (see that script's
   * write (3), "THE COHORT MARKER"). prisma/schema.prisma says it outright:
   * `createdAt` is a GUESS and "NOTHING ELSE ON THIS MODEL ANSWERS THE
   * QUESTION". So this is the signal, and the date below is only a widener.
   */
  migratedFromV1At: Date | null;
  /** Widens the cohort to pre-V2 rows the marker script never selected. */
  createdAt: Date;
  /** Write-once claim stamp. Non-null = the 30% has already been spent. */
  v2LoyaltyClaimedAt: Date | null;
}

/**
 * "Was a Ripple user before V2 merged."
 *
 * ⚠️ TWO SIGNALS, OR-ED, AND THE ORDER IS THE ARGUMENT.
 *
 *  1. `migratedFromV1At != null` — AUTHORITATIVE. It is written by the one
 *     script whose whole job is to name this population, it covers the paying
 *     legacy subscribers on purpose (the script's own "WHY THE MARKER IS
 *     DECOUPLED FROM THE GRANT"), and it is exactly the cohort
 *     `scripts/v2-merge-day-lite-migration.mts` routes to /pricing/decide. The
 *     discount therefore lines up with the merge-day sweep rather than
 *     inventing a second, differently-shaped definition.
 *
 *  2. `createdAt < V2_MERGE_AT` — the WIDENER, and only when the constant is
 *     set. The marker script selects `plan IN ('PRO','MAX')` only, so a pre-V2
 *     account that sat on FREE is a real Ripple user the marker never reaches,
 *     and the owner said "current users of ripple when v2 merges", not "current
 *     PAYING users". The known cost of the widener is the edge the schema
 *     warns about — someone who signs up hours before the merge deploy also
 *     qualifies. That is a handful of people getting 30% off one month, which
 *     is the generous side of an error we are choosing knowingly.
 */
export function isPreV2User(user: V2LoyaltyUser): boolean {
  // Truthiness, not `!== null`: a caller that hands us a partial row (a
  // `select` that omitted the column) must fall through to the date test, not
  // silently qualify. Fail closed.
  if (user.migratedFromV1At) return true;
  return V2_MERGE_AT !== null && user.createdAt < V2_MERGE_AT;
}

/** The whole offer, resolved once, for display AND for purchase. */
export interface V2LoyaltyOffer {
  couponId: string;
  percentOff: number;
}

/**
 * The single decision point. Returns the offer when this user may have it
 * RIGHT NOW, or null.
 *
 * ⚠️ ONCE, PER PERSON. `v2LoyaltyClaimedAt` is a write-once stamp set by the
 * two places the coupon is actually spent — `applyLivePlanChange` for the
 * in-place path, and `activatePro` in the Stripe webhook for the Checkout path
 * (keyed on our own `subscription.metadata.v2Loyalty`, so it stamps only when
 * the coupon really rode along). Stripe's `duration: "once"` already limits it
 * to one invoice per subscription; this stamp is what stops a second CLAIM —
 * cancel, re-subscribe, 30% off again.
 *
 * ⚠️ THE CHECKOUT PATH STAMPS AT THE WEBHOOK, NOT AT SESSION CREATION, on
 * purpose. Stamping when the session is created would burn the discount for
 * every person who opens Stripe Checkout and backs out, which is a lot of
 * people, and they would have been shown the offer first.
 *
 * @param interval Yearly never carries the coupon — see the MONTHLY ONLY note.
 */
export function v2LoyaltyOffer(
  user: V2LoyaltyUser,
  interval: "monthly" | "yearly",
): V2LoyaltyOffer | null {
  if (interval !== "monthly") return null;
  if (user.v2LoyaltyClaimedAt) return null;
  if (!isPreV2User(user)) return null;
  const couponId = v2LoyaltyCouponId();
  if (!couponId) return null;
  return { couponId, percentOff: V2_LOYALTY_PERCENT_OFF };
}

/** Marks a session/subscription as carrying the loyalty coupon. See above. */
export const V2_LOYALTY_METADATA_KEY = "v2Loyalty";
export const V2_LOYALTY_METADATA_VALUE = "1";

/** Did THIS Stripe subscription buy in with the loyalty coupon attached? */
export function subscriptionCarriedV2Loyalty(metadata: {
  [k: string]: string;
} | null | undefined): boolean {
  return metadata?.[V2_LOYALTY_METADATA_KEY] === V2_LOYALTY_METADATA_VALUE;
}

/**
 * PATH 1 — merge the coupon into Stripe Checkout Session params.
 *
 * ⚠️ REFERRAL WINS A TIE. Stripe accepts at most ONE entry in a session's
 * `discounts` array, and it cannot be combined with `allow_promotion_codes`.
 * The referral discount is a promise made to a THIRD party (the referrer earns
 * from it), so when `applyReferralDiscountToCheckoutSessionParams` has already
 * set `discounts`, this is a no-op and the loyalty stamp is never written —
 * meaning the loyalty discount stays UNSPENT and is still available on their
 * next purchase. Overlap is close to nil in practice: a pre-V2 account is not
 * a freshly referred signup.
 *
 * Call it AFTER the referral helper, always.
 */
export function applyV2LoyaltyDiscountToCheckoutSessionParams(
  user: V2LoyaltyUser,
  interval: "monthly" | "yearly",
  baseParams: Stripe.Checkout.SessionCreateParams,
): Stripe.Checkout.SessionCreateParams {
  if (baseParams.discounts?.length) return baseParams;
  const offer = v2LoyaltyOffer(user, interval);
  if (!offer) return baseParams;

  const { allow_promotion_codes: _omit, ...rest } = baseParams;
  return {
    ...rest,
    discounts: [{ coupon: offer.couponId }],
    subscription_data: {
      ...baseParams.subscription_data,
      metadata: {
        ...baseParams.subscription_data?.metadata,
        // Read back by `activatePro` in the webhook to stamp the claim once
        // the money has actually moved.
        [V2_LOYALTY_METADATA_KEY]: V2_LOYALTY_METADATA_VALUE,
      },
    },
  };
}

/**
 * PATH 2 — the `discounts` value for `stripe.subscriptions.update`, or
 * undefined to leave the subscription's discounts untouched.
 *
 * ⛔ `undefined`, NEVER `[]`. Stripe treats an empty array as "clear every
 * discount and inherit the customer's", so returning `[]` for an ineligible
 * user would silently strip a discount somebody else granted them.
 */
export function v2LoyaltySubscriptionDiscounts(
  user: V2LoyaltyUser,
  interval: "monthly" | "yearly",
): Stripe.SubscriptionUpdateParams.Discount[] | undefined {
  const offer = v2LoyaltyOffer(user, interval);
  return offer ? [{ coupon: offer.couponId }] : undefined;
}
