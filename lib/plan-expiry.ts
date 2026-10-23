import { isCreatorRolloutTrialActive } from "@/lib/plan/creator-trial-rollout";
/**
 * ═══ THE PLAN EXPIRY WALL, AND THE CREATOR CATALYST WIND-DOWN ══════════════
 *
 * `User.planExpiresAt` has existed since the first Stripe integration and,
 * until this module, **nothing read it to decide anything**. Four writers set
 * it (`activatePro` and `deactivatePro` in app/api/stripe/webhook/route.ts,
 * app/api/stripe/checkout/route.ts, and `syncPlanFromStripe` in lib/plan.ts)
 * and exactly two readers consumed it, both of them PRESENTATION:
 * `app/billing/page.tsx` prints it, and `components/layout/Sidebar.tsx` renders
 * an "expiring" hint for PRO. `effectivePlan` / `EFFECTIVE_PLAN_SELECT`
 * (lib/plan-entitlement.ts) never selected it, so a past `planExpiresAt`
 * granted and denied precisely nothing.
 *
 * That mattered the moment a cohort had to be wound down on a DATE. Setting
 * `cancel_at` on a Stripe subscription does propagate here — `activatePro`
 * writes `cancel_at` into `planExpiresAt` — but on its own that write walled
 * nobody. The wall for a Stripe subscriber only arrived later and by a
 * different road: at `cancel_at` Stripe emits `customer.subscription.deleted`,
 * `deactivatePro` sets `plan: "FREE"`, and `needsFreePlanUpgrade` catches them.
 * For an account with NO subscription there is no such road at all, and the
 * Creator Catalyst cohort is mostly that shape.
 *
 * So this module adds the missing reader: a plan whose recorded access has
 * ENDED forces the /pricing/decide choice, whatever put the date there.
 *
 * ⚠️ BLAST RADIUS, MEASURED BEFORE THIS SHIPPED (production, 2026-08-28):
 * ZERO users held a `planExpiresAt` at or before now, and 2 held one in the
 * future. So this predicate changed nothing for anybody on the day it landed;
 * it only arms the date the wind-down script writes.
 */

/**
 * The Creator Catalyst community leader's `User.id` — `BrandMembership.brandId`
 * points at a User row (relation "BrandMembers"), not a separate Brand table.
 *
 * Creator Catalyst funded its members' Ripple subscriptions. That partnership
 * has ENDED, so the members are being wound down to a paid-or-leave decision on
 * {@link COMMUNITY_FUNDING_ENDS_AT}. Membership of this one brand is what earns
 * the "your community was covering this" wording on /pricing/decide instead of
 * the trial or retired-free-plan wording, both of which would be untrue to this
 * cohort's face on the one screen they must pay from.
 *
 * ═══ WHEN THIS CONSTANT CAN BE DELETED ═════════════════════════════════════
 * It is a wind-down of a finite, named list, not a product feature. Once every
 * member of this brand has either subscribed or lapsed — i.e. no user row both
 * holds a `BrandMembership` to this id AND is still walled by
 * {@link needsExpiredPlanDecision} — delete this constant, the
 * `communityFunded` field on the plan status payload, and
 * `COMMUNITY_FUNDING_ENDED_*` in app/trial-copy.ts. Expect that to be true a
 * month or two after the cutoff. {@link needsExpiredPlanDecision} itself is
 * general and STAYS: it is the missing `planExpiresAt` reader described above.
 */
export const COMMUNITY_FUNDED_BRAND_ID = "cmq2rfc8i0002la04nfghbk8v";

/**
 * When Creator Catalyst funding stops. Owner, verbatim: *"users in that
 * communtiy who used the discount code need to have thier subscription expire
 * on september 15"*.
 *
 * ═══ WHY THE FIRST INSTANT OF THE 15TH, NOT THE LAST ═══════════════════════
 * "Expire on September 15" reads both ways, and the difference is one billing
 * cycle. Fourteen of these subscriptions renew between Sept 7 and Sept 26 and
 * FIVE of them renew on the 15th itself. Cancelling at the START of the 15th
 * means Stripe ends those subscriptions before their renewal is reached, so no
 * further invoice is ever generated. Cancelling at the END would let the 15th's
 * renewals go through first — harmless in money terms (a 100% coupon makes
 * every one of them $0.00) but it creates a live subscription for a month
 * nobody intends to honour.
 *
 * Nobody is charged under either reading. This one is chosen because it leaves
 * no dangling cycle. It is a single constant so the other reading is a one-line
 * change: `2026-09-16T00:00:00.000Z`.
 */
export const COMMUNITY_FUNDING_ENDS_AT = new Date("2026-09-15T00:00:00.000Z");

/** The fields {@link needsExpiredPlanDecision} reads. */
export interface PlanExpiryUser {
  creatorTrialAcceptedAt?: Date | null;
  creatorTrialCompletedAt?: Date | null;
  /** The recorded end of this row's paid access. Null = no recorded end. */
  planExpiresAt: Date | null;
  /** Raw `User.plan`. Only `"ADMIN"` is read. */
  plan: string;
  /** `User.isCoachingAccount` — an org-side seat, never a creator subscription. */
  isCoachingAccount: boolean;
}

/**
 * True when this account's recorded paid access has ENDED and it must choose at
 * /pricing/decide before using the app again.
 *
 * ⚠️ IT DELIBERATELY DOES NOT READ `stripeSubscriptionId`, and that is what
 * makes it work at all. Two of the three cohorts this has to catch hold a
 * TRUTHY subscription id that is not a live Stripe subscription: five Creator
 * Catalyst rows store the literal `admin-override` sentinel, and one stores a
 * `sub_...` id that no longer exists in Stripe. Every predicate next door
 * (`needsTrialDecision`, `isTrialFunded`) treats any truthy id as "committed"
 * and exempts them, which is right for a TRIAL question and wrong for this one.
 *
 * Reading the date alone is safe because the date is kept honest by Stripe:
 * `syncPlanFromStripe` re-derives `planExpiresAt` from the live subscription on
 * every GET /api/user/plan, and `deactivatePro` nulls it on cancellation. So a
 * genuine paying subscriber never carries a past date — a cancel-at-period-end
 * subscriber carries a FUTURE one and is not walled, and if they resume before
 * that date the next sync nulls it.
 *
 * The two carve-outs mirror `needsFreePlanUpgrade` exactly, keyed on the same
 * columns:
 *   · ADMIN is operator-granted and never walled.
 *   · A coaching account is org staff, not a creator subscription — the seat is
 *     a role, so it must never be asked to buy a plan.
 *
 * PURE: `now` is injected, nothing is read from the environment.
 */
export function needsExpiredPlanDecision(
  user: PlanExpiryUser,
  now: Date = new Date(),
): boolean {
  if (isCreatorRolloutTrialActive(user, now)) return false;
  if (user.plan === "ADMIN") return false;
  if (user.isCoachingAccount) return false;
  if (!user.planExpiresAt) return false;
  return user.planExpiresAt.getTime() <= now.getTime();
}

/**
 * True when this account has a recorded end of paid access that is still in the
 * FUTURE. The advance-warning side of {@link needsExpiredPlanDecision}.
 *
 * ⚠️ THIS IS NOT A WALL AND MUST NEVER BECOME ONE. `needsExpiredPlanDecision`
 * answers "is this account locked out right now?" and is what routes a creator
 * to /pricing/decide. This one answers "is this account going to be locked out?"
 * and may only ever be used to TELL somebody something. The two are exact
 * complements on the same column — one is `<= now`, this one is `> now` — so a
 * single row can never satisfy both, and any caller that starts blocking on
 * this predicate has walled a cohort early, which is the one outcome the owner
 * ruled out (*"If they renew before the 15th they should get the warning before
 * the 15th"*, not "lock them out before the 15th").
 *
 * WHY IT IS SAFE TO READ `planExpiresAt` ALONE HERE, TOO: the four writers set
 * it from `subscription.cancel_at` and nothing else, and `cancel_at` is null on
 * a healthy ongoing subscription (app/api/stripe/webhook/route.ts:236,
 * lib/plan.ts:811). So a future date means an END IS SCHEDULED, never merely
 * "this subscriber has a next billing date". A creator who buys their own plan
 * on this screen gets `planExpiresAt: null` and stops matching.
 *
 * The same two carve-outs as the wall, for the same reason: an ADMIN and a
 * coaching seat are never asked to buy a plan, so they must not be warned about
 * losing one either.
 *
 * PURE: `now` is injected, nothing is read from the environment.
 */
export function hasPendingPlanExpiry(
  user: PlanExpiryUser,
  now: Date = new Date(),
): boolean {
  if (isCreatorRolloutTrialActive(user, now)) return false;
  if (user.plan === "ADMIN") return false;
  if (user.isCoachingAccount) return false;
  if (!user.planExpiresAt) return false;
  return user.planExpiresAt.getTime() > now.getTime();
}
