import { isCreatorRolloutTrialActive } from "@/lib/plan/creator-trial-rollout";
/**
 * Hyper Credits — WORKER-SAFE effective-plan resolution.
 *
 * ═══ WHY THIS FILE EXISTS AT ALL ═══════════════════════════════════════════
 * Every credit entrypoint takes the user's **EFFECTIVE** plan as an argument
 * (see lib/credits/plans.ts) precisely so the engine never has to reimplement
 * plan resolution. That works when the caller is a Next.js route: it imports
 * `effectivePlan` from `lib/plan.ts` and passes the result down.
 *
 * It does NOT work for `lib/scheduling/`, which is the credit gate's real call
 * site and which the RAILWAY WORKER imports. `lib/plan.ts` pulls `next/server`
 * AND `next-auth` (lib/plan.ts:13-15), so importing it there would break the
 * worker — that is exactly the boundary
 * `lib/scheduling/__tests__/import-boundary.test.ts` and
 * `lib/credits/__tests__/boundary.test.ts` both enforce.
 *
 * So the scheduling layer needs a resolution it can call with no session and no
 * Next runtime: given a `userId` and a Prisma client, what plan does the credit
 * system meter this user on?
 *
 * ═══ THIS IS A MIRROR, AND MIRRORS DRIFT ═══════════════════════════════════
 * `resolveEffectivePlan` reproduces `lib/plan.ts:150 effectivePlan` exactly. It
 * is NOT allowed to develop its own opinion: `effectivePlan` is the product's
 * definition of a user's tier and this is only a re-expression of it that a
 * plain Node process can load.
 *
 * The drift risk is real and it is guarded, not hoped away:
 * `__tests__/effective-plan.test.ts` imports BOTH this function and the real
 * `effectivePlan` and asserts they agree across an exhaustive matrix of
 * (plan x trial state x subscription x decision). Change one without the other
 * and that suite goes red naming the disagreeing input.
 *
 * The one dependency, `@/lib/trial-gate`, is deliberate: it is a genuinely PURE
 * module (zero imports), so sharing it means `needsTrialDecision` — the subtle
 * half of the rule — is not duplicated at all. Only the four-line branch around
 * it is.
 *
 * ═══ WHY NOT PASS THE PLAN ON THE INTENT AND BE DONE ═══════════════════════
 * The intent DOES carry an optional plan, and every Vercel route supplies it
 * (they already load `EFFECTIVE_PLAN_SELECT` for other reasons). This is the
 * fallback for the call sites that cannot: `worker/index.ts`'s Drive
 * watch-folder poller has no session and no `lib/plan.ts` access, and a credit
 * gate that silently skipped those rows would hand out free posts. Resolving
 * from the database is the fail-CLOSED option; "no plan supplied ⇒ don't
 * charge" is the fail-open one.
 *
 * WORKER BOUNDARY: Prisma + PURE leaf modules only (`@/lib/trial-gate`,
 * `@/lib/plan-tiers`, `@/lib/plan-expiry`, `@/lib/plan-entitlement`). Nothing
 * that reaches `next/*`, `next-auth` or `lib/plan.ts` — see
 * `__tests__/boundary.test.ts`, which walks the whole closure.
 */
import type { Plan as DbPlan } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { planTierFromDb, type PlanTier as Plan } from "@/lib/plan-tiers";
import {
  applyCommunityWindDown,
  type EffectivePlanOptions,
} from "@/lib/plan-entitlement";
import {
  COMMUNITY_FUNDED_BRAND_ID,
  COMMUNITY_FUNDING_ENDS_AT,
  hasPendingPlanExpiry,
  type PlanExpiryUser,
} from "@/lib/plan-expiry";
import {
  needsTrialDecision,
  TRIAL_POSTS_SELECT,
  type TrialCountedPost,
} from "@/lib/trial-gate";
import type { PrismaTx } from "./tx";

/**
 * The exact fields the rule reads. Mirrors `EFFECTIVE_PLAN_SELECT`
 * (lib/plan.ts:143) field-for-field — an omitted `stripeSubscriptionId` would
 * read as "no subscription" and wrongly downgrade a PAYING user, which is why
 * the select is a named constant on both sides rather than an inline object.
 */
export const CREDIT_EFFECTIVE_PLAN_SELECT = {
  plan: true,
  creatorTrialAcceptedAt: true,
  creatorTrialCompletedAt: true,
  trialEndsAt: true,
  stripeSubscriptionId: true,
  trialDecisionMade: true,
  // ⬅️ The last two arrived with production's post-budget trial: the trial ends
  // on FIVE POSTED VIDEOS, so the budget rides inside this select or the mirror
  // answers a different question from the canonical one.
  creatorTrialGrantedAt: true,
  scheduledPosts: TRIAL_POSTS_SELECT,
} as const;

export interface CreditEffectivePlanUser {
  adminRole?: string | null;
  /** The RAW column, narrowed on the way out. */
  plan: DbPlan;
  creatorTrialAcceptedAt?: Date | null;
  creatorTrialCompletedAt?: Date | null;
  trialEndsAt: Date | null;
  stripeSubscriptionId: string | null;
  trialDecisionMade: boolean;
  /** Trial window start — see `countTrialPostsPublished` (lib/trial-gate.ts). */
  creatorTrialGrantedAt?: Date | null;
  /** The at-most-five settled posts from `TRIAL_POSTS_SELECT`. */
  scheduledPosts?: readonly TrialCountedPost[] | null;
  /** Optional. Same contract as `EffectivePlanUser.trialPostsPublished`. */
  trialPostsPublished?: number | null;
}

/**
 * The worker-safe mirror of `effectivePlan` (lib/plan.ts:150).
 *
 * Kept line-for-line comparable with the original on purpose — the comments
 * below are the original's reasoning, not a re-derivation:
 *   - ADMIN and ULTRA are operator-granted and never trial-downgraded.
 *   - Registration sets `plan = "MAX"` and NEVER auto-downgrades it, so a user
 *     who owes a trial decision must resolve to FREE or an expired trial keeps
 *     free MAX access everywhere.
 *   - An ACTIVE trial resolves to MAX regardless of the stored column.
 */
export function resolveEffectivePlan(
  user: CreditEffectivePlanUser,
  now: Date = new Date(),
  opts?: EffectivePlanOptions,
): Plan {
  if (user.plan !== "ADMIN" && isCreatorRolloutTrialActive(user, now)) return "MAX";
  return applyCommunityWindDown(resolveStoredEffectivePlan(user, now), opts);
}

function resolveStoredEffectivePlan(
  user: CreditEffectivePlanUser,
  now: Date = new Date(),
): Plan {
  // Mirrors `effectivePlan` (lib/plan.ts): narrow the raw column FIRST, so the
  // ULTRA tombstone spec Q17 left in the Postgres enum resolves to MAX and is
  // then subject to the trial rules like any other MAX row. ADMIN alone is the
  // operator tier that passes through untouched.
  const plan = planTierFromDb(user.plan);
  if (plan === "ADMIN") return plan;
  if (needsTrialDecision(user, now)) return "FREE";
  // ⚠️ TRUTHINESS, not `!== null` — this line is a MIRROR of `isTrialActive`
  // (lib/plan-entitlement.ts). `!== null` crashes on an ABSENT field where
  // the original returns false. `trialEndsAt` is a MARKER, never compared to
  // `now`. A decided or subscribed row must not keep the MAX upgrade.
  const trialActive =
    Boolean(user.trialEndsAt) &&
    !user.trialDecisionMade &&
    !user.stripeSubscriptionId;
  return trialActive ? "MAX" : plan;
}

/**
 * ═══ THE CREATOR CATALYST WIND-DOWN GATE — THE PURE HALF ═══════════════════
 *
 * ⛳ IT IS THE EXISTING `communityWindDownPending` (lib/plan.ts), LIFTED HERE
 * RATHER THAN RESTATED. `getPlanStatus` computed this inline to decide which
 * headline /pricing/decide shows; the override needs the identical question, in
 * a module the WORKER can load. Restating it would have been a fourth copy of a
 * date rule in a money path, so `getPlanStatus` now calls this one.
 *
 * Three conditions, and each is load-bearing:
 *   · the cutoff has NOT arrived — after it the row's access has genuinely
 *     ended and `needsExpiredPlanDecision` walls them, so an override on top
 *     would be both redundant and a second, unaudited reason for a refusal;
 *   · `hasPendingPlanExpiry` — an end is SCHEDULED. Every writer of
 *     `planExpiresAt` sources it from `subscription.cancel_at`, so THE MOMENT A
 *     MEMBER BUYS A V2 PLAN, `applyLivePlanChange` clears `cancel_at`, the
 *     webhook nulls the column, and this goes false ON THE SAME REQUEST. That
 *     is how "a paying member immediately gets what they paid for" is free
 *     rather than a second code path. It also carries the ADMIN and
 *     coaching-account carve-outs;
 *   · the date is at-or-before the cutoff — which separates "wound down with
 *     the cohort" (their date is written AT the constant) from "an ordinary
 *     subscriber who happens to have cancelled with a period end months out".
 *
 * PURE: `now` is injected, nothing is read from the environment or the database.
 */
export function communityWindDownPending(
  user: PlanExpiryUser,
  now: Date = new Date(),
): boolean {
  if (now.getTime() >= COMMUNITY_FUNDING_ENDS_AT.getTime()) return false;
  if (!hasPendingPlanExpiry(user, now)) return false;
  // Non-null by the guard above; `?? 0` only keeps the compiler happy.
  return (
    (user.planExpiresAt?.getTime() ?? 0) <= COMMUNITY_FUNDING_ENDS_AT.getTime()
  );
}

/**
 * Is this creator a member of the Creator Catalyst brand? An indexed existence
 * check, `take: 1` — the same read `getPlanStatus` has always done, extracted so
 * the override and the /pricing/decide copy can never disagree about who the
 * cohort is.
 */
export async function hasCatalystMembership(
  userId: string,
  client: Pick<PrismaTx, "brandMembership"> = prisma,
): Promise<boolean> {
  const count = await client.brandMembership.count({
    where: { creatorId: userId, brandId: COMMUNITY_FUNDED_BRAND_ID },
    take: 1,
  });
  return count > 0;
}

/** The Prisma surface {@link isCommunityWoundDown} needs. */
export type CommunityWindDownClient = Pick<PrismaTx, "user" | "brandMembership">;

/**
 * ⛳ THE FULL GATE, FROM A `userId` ALONE — for the call sites that hold no user
 * row (the destination resolver, the worker's fallback plan read).
 *
 * ⚠️ THE DATE IS CHECKED FIRST, BEFORE ANY QUERY. After
 * {@link COMMUNITY_FUNDING_ENDS_AT} this function is a clock comparison and
 * costs nothing at all, which is what makes it safe to call on the publish
 * path. Before it, a row with no scheduled expiry is answered by the FIRST
 * query and the membership check is never reached, so the second read is paid
 * for by essentially this cohort alone.
 */
export async function isCommunityWoundDown(
  userId: string,
  client: CommunityWindDownClient = prisma,
  now: Date = new Date(),
): Promise<boolean> {
  if (now.getTime() >= COMMUNITY_FUNDING_ENDS_AT.getTime()) return false;
  const user = await client.user.findUnique({
    where: { id: userId },
    select: { plan: true, planExpiresAt: true, isCoachingAccount: true },
  });
  if (!user) return false;
  if (!communityWindDownPending(user, now)) return false;
  return hasCatalystMembership(userId, client);
}

/** A REAL Stripe subscription id. `admin-override` and `dual-account-max` are
 *  sentinels, not invoices, and must not re-size an operator's decision. */
function hasPaidSubscription(user: CreditEffectivePlanUser): boolean {
  return Boolean(user.stripeSubscriptionId?.startsWith("sub_"));
}

/**
 * The plan a CREDIT ALLOTMENT is sized from — i.e. the one being PAID FOR.
 *
 * ═══ WHY THIS IS NOT `resolveEffectivePlan` ════════════════════════════════
 * `activatePro` (app/api/stripe/webhook/route.ts) writes `plan`,
 * `stripeSubscriptionId` and `trialDecisionMade`, and does NOT clear
 * `trialEndsAt` — the only write that nulls it on that file is `deactivatePro`.
 * So a creator who converts on day 3 of a 7-day trial carries a FUTURE
 * `trialEndsAt` alongside a live `sub_…` for the rest of the window, and
 * `resolveEffectivePlan` returns MAX for them regardless of the plan they
 * actually bought. Sizing the grant off that handed a $149 PRO subscriber
 * MAX's 190 credits — 100 of permanent excess (~$87.50 of real COGS at the
 * worst-case EDIT valuation, lib/credits/plans.ts) — on EVERY trial→PRO
 * conversion, on the primary conversion path, through BOTH grant sites.
 * ⚠️ Credits ROLL OVER with no cap and no expiry sweep, so it never washed out;
 * worse, the 190 BLOCKED the correct 90 for that period, because the top-up
 * delta (activation.ts) goes negative and posts nothing.
 *
 * ═══ ENTITLEMENT KEEPS RETURNING MAX. ONLY THE ALLOTMENT FOLLOWS THE MONEY ═
 * This is deliberately NOT a change to `resolveEffectivePlan`, and the split is
 * the whole design: a converted-mid-trial user SHOULD keep MAX **features** for
 * the rest of their trial window (that is what they were promised), and every
 * feature gate must go on reading `resolveEffectivePlan`. What must not be
 * generous is the COUNT OF CREDITS, because that is money leaving the business
 * permanently. Two questions, two functions.
 *
 * ⚠️ ONLY A REAL `sub_…` OVERRIDES. Any other truthy `stripeSubscriptionId` is
 * an operator sentinel (`admin-override`, `dual-account-max`) — a comped seat is
 * somebody's deliberate decision and falls back to the effective plan, exactly
 * as `isTrialFunded` treats it (lib/trial-gate.ts). An unpaid ACTIVE trial has
 * no subscription at all, so it falls back too and still resolves to MAX.
 *
 * ⚠️ USE IT AT EVERY GRANT SITE OR NOT AT ALL. There are exactly two —
 * `grantCreditsOnPlanActivation` (lib/credits/activation.ts) and `rollUserCycle`
 * (lib/credits/cycle-driver.ts). The nightly cron reproduces the bug on its own:
 * its trial exemption is `isTrialFunded`, which returns false for ANY truthy
 * subscription id, so a converted-but-still-trialing row sails straight past it.
 */
export function allotmentPlan(
  user: CreditEffectivePlanUser,
  now: Date = new Date(),
): Plan {
  if (user.adminRole === "ADMIN") return "MAX";
  // The STORED column is the tier Stripe just billed. `planTierFromDb` still
  // narrows the ULTRA tombstone, exactly as `resolveEffectivePlan` does.
  if (hasPaidSubscription(user)) return planTierFromDb(user.plan);
  return resolveEffectivePlan(user, now);
}

/**
 * Read a user's effective plan through an arbitrary Prisma client.
 *
 * @param client pass the CALLER'S transaction when one is open, so the plan is
 *   read in the same snapshot as the row being charged for. Defaults to the
 *   shared client for the (rare) untransacted caller.
 * @returns `null` ONLY when the user row does not exist. Callers on a billable
 *   path must treat that as fail-CLOSED (refuse), never as "not metered" — a
 *   missing user is a bug or a race, not a free tier.
 */
export async function loadEffectivePlan(
  userId: string,
  client: PrismaTx = prisma,
  now: Date = new Date(),
): Promise<Plan | null> {
  const user = await client.user.findUnique({
    where: { id: userId },
    // ⛳ TWO FIELDS BEYOND THE MIRRORED SELECT, spread at the CALL SITE exactly
    // as `canCreatePost` (lib/plan.ts) does it. `CREDIT_EFFECTIVE_PLAN_SELECT`
    // itself is unchanged, because the drift sentinel compares its keys to
    // `EFFECTIVE_PLAN_SELECT`'s and both are shared by ~30 other reads.
    select: {
      ...CREDIT_EFFECTIVE_PLAN_SELECT,
      adminRole: true,
      planExpiresAt: true,
      isCoachingAccount: true,
    },
  });
  if (!user) return null;
  // A real full admin exercises the same MAX creator rail as the request-time
  // resolver. Returning FREE/LITE would reject or downgrade after the UI had
  // already admitted the action. Their CHARGE is waived by `debitCreditsInTx`
  // check (0a) on `adminRole`, never by returning a non-metered plan here.
  if (user.adminRole === "ADMIN") return "MAX";
  const plan = resolveEffectivePlan(user, now);
  // ⛳⛳ THE CREDIT ENGINE IS WHERE THE WIND-DOWN HAS TO LAND, NOT THE UI.
  // `lib/scheduling/hooks.ts` (the three `intent.plan ?? loadEffectivePlan(…)`
  // sites) and `worker/index.ts` resolve the plan FROM THE DATABASE themselves,
  // deliberately fail-closed. If the override lived only in the presentation
  // layer, the editing UI would hide while the engine went on metering this
  // cohort at MAX — the cost unchanged and the work LOOKING shipped.
  //
  // Gated on PRO/MAX so the extra reads are never paid by the FREE/LITE/ADMIN
  // population, and `isCommunityWoundDown` is a clock comparison after the
  // cutoff, so this whole block costs nothing once the window closes.
  if (plan !== "PRO" && plan !== "MAX") return plan;
  if (!communityWindDownPending(user, now)) return plan;
  if (!(await hasCatalystMembership(userId, client))) return plan;
  return resolveEffectivePlan(user, now, { communityWoundDown: true });
}
