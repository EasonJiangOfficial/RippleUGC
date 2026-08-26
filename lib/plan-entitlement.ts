/**
 * lib/plan-entitlement.ts — THE PLAN-RESOLUTION PRIMITIVES, AS A LEAF MODULE.
 *
 * ═══ WHY THIS FILE EXISTS (and why it is not just part of lib/plan.ts) ══════
 * `effectivePlan` and the tier-policy sets used to live in `lib/plan.ts`. They
 * still do, as far as every existing caller is concerned — `lib/plan.ts`
 * re-exports every symbol below, so `import { effectivePlan } from "@/lib/plan"`
 * keeps working unchanged at ~40 call sites.
 *
 * They were extracted because `lib/plan.ts` imports `next/server`, `next-auth`,
 * `@/lib/auth` and `@/lib/session` (it also holds the session-based route
 * guards), which makes it POISON for two consumers:
 *
 *   · the Railway worker (`worker/` runs as a separate process and must never
 *     pull Next.js app code — see CLAUDE.md), and
 *   · `lib/va/managed-creator.ts`, which the worker-reachable managed chain
 *     imports and which `lib/scheduling/__tests__/import-boundary.test.ts`
 *     transitively asserts stays clean of `next/*` and `next-auth`.
 *
 * `lib/va/managed-creator.ts` needs `effectivePlan` + `isProTierPlan` to answer
 * "is this creator's managed fulfilment still paid for?" (see
 * {@link isVaManagedFulfilmentActive} there). Importing `@/lib/plan` to get them
 * would have turned that boundary test red and, in production, dragged
 * `next-auth` into the worker bundle. Hence this module.
 *
 * ═══ WHAT MAY LIVE HERE ════════════════════════════════════════════════════
 * ONLY things that are pure, synchronous, and free of Next.js / Prisma-client /
 * session dependencies. Its entire import list is `import type` (fully erased)
 * plus two pure leaves (`lib/plan-tiers`, `lib/trial-gate`). Anything needing
 * `prisma`, a session, or a `NextResponse` belongs in `lib/plan.ts`, not here.
 */
import type { Plan as PrismaPlan } from "@prisma/client";

import { type PlanTier, planTierFromDb } from "@/lib/plan-tiers";
import {
  isTrialFunded,
  needsTrialDecision,
  TRIAL_POSTS_SELECT,
  type TrialCountedPost,
} from "@/lib/trial-gate";

/** The app-level plan union. Aliased so this module reads standalone. */
export type Plan = PlanTier;

/**
 * The RAW database plan — the Prisma enum, which still carries the `ULTRA`
 * tombstone that spec Q17 removed from the product (see lib/plan-tiers.ts).
 */
export type DbPlan = PrismaPlan;

/**
 * Does this row still get the trial's MAX UPGRADE?
 *
 * ⚠️ THERE IS NO CLOCK (owner ruling, 2026-08-15 / leftover 2026-08-16).
 * `trialEndsAt` is the marker that a trial EXISTS. It is never compared to
 * `now`. A past date with videos left is still a trial — existing users keep
 * the rest of their five. A future date with the five spent is not (that
 * flip is `needsTrialDecision` two lines up, when a caller passes the count).
 *
 * A creator who takes the decide page's FREE option keeps `trialEndsAt`
 * (`POST /api/pricing/decision/free` does not clear it). `trialDecisionMade`
 * is what stops the MAX upgrade — not the calendar. A paid
 * `stripeSubscriptionId` is the same: they bought a plan, so the stored
 * column wins.
 *
 * `lib/credits/effective-plan.ts#resolveEffectivePlan` and
 * `lib/scheduling/destination.ts#effectivePlanForHandoff` carry the identical
 * rule and must move with this one.
 */
function isTrialActive(user: {
  trialEndsAt: Date | null;
  trialDecisionMade: boolean;
  stripeSubscriptionId: string | null;
}): boolean {
  if (!user.trialEndsAt) return false;
  if (user.trialDecisionMade) return false;
  if (user.stripeSubscriptionId) return false;
  return true;
}

/**
 * The fields `effectivePlan` needs to resolve a user's REAL access tier. The
 * subscription + decision fields are required so a lapsed trial can't keep MAX
 * (see effectivePlan). Always `select: EFFECTIVE_PLAN_SELECT` so no call site
 * silently omits one — an omitted `stripeSubscriptionId` would read as "no sub"
 * and could wrongly downgrade a PAYING user.
 */
export interface EffectivePlanUser {
  /**
   * The RAW column value, not a narrowed {@link Plan}. Typed as the Prisma enum
   * on purpose: every caller feeds this straight out of `prisma.user.findX`, and
   * the column can still legally hold the `ULTRA` tombstone (spec Q17). Making
   * callers pre-narrow would have pushed a `planTierFromDb` call to ~30 sites;
   * narrowing HERE, inside `effectivePlan`, keeps the tombstone contained to the
   * one function whose entire job is resolving a plan.
   */
  plan: DbPlan;
  trialEndsAt: Date | null;
  stripeSubscriptionId: string | null;
  trialDecisionMade: boolean;
  /**
   * Optional live count of settled trial posts. Absent reads as 0 inside
   * `needsTrialDecision` — same as {@link TrialGateUser}. Callers that already
   * counted (getPlanStatus, canCreatePost) MUST pass it so the 5th/6th video
   * flips this to FREE. A Prisma `select` cannot supply it.
   */
  trialPostsPublished?: number | null;
  /**
   * The trial window's start (production, 2026-08). Absent means "count the
   * whole lifetime", which is what a fresh signup wants — see
   * `countTrialPostsPublished` in lib/trial-gate.ts.
   */
  creatorTrialGrantedAt?: Date | null;
  /** The at-most-five settled posts from `TRIAL_POSTS_SELECT`. */
  scheduledPosts?: readonly TrialCountedPost[] | null;
}

export const EFFECTIVE_PLAN_SELECT = {
  plan: true,
  trialEndsAt: true,
  stripeSubscriptionId: true,
  trialDecisionMade: true,
  // The trial budget rides along INSIDE the plan select, because `effectivePlan`
  // is pure + synchronous and is called from ~30 places; making the budget a
  // second `await` would have been ~30 extra round trips. Bounded to 5 rows.
  creatorTrialGrantedAt: true,
  scheduledPosts: TRIAL_POSTS_SELECT,
} as const;

export function effectivePlan(user: EffectivePlanUser): Plan {
  // THE NARROWING BOUNDARY (spec Q17). `user.plan` is the raw column and may
  // still hold the ULTRA tombstone; `plan` is the app-level tier and cannot.
  // Everything below — and every caller — sees only the narrowed value, which
  // is what makes `=== "ULTRA"` a compile error across the rest of the tree.
  const plan = planTierFromDb(user.plan);
  // ADMIN is an operator-granted tier, never trial-downgraded — pass it through
  // as-is. (ULTRA used to be passed through here too, for the same reason; the
  // tier no longer exists and a residual ULTRA row now resolves to MAX above,
  // where the trial rules below apply to it exactly as they do to any MAX row.)
  if (plan === "ADMIN") return plan;
  // Registration sets plan="MAX" and it is NEVER auto-downgraded, so without
  // this a FINISHED trial would fall through to `user.plan` (= "MAX") and keep
  // free MAX access everywhere (every gate keys off effectivePlan). A user who
  // owes a trial decision is defaulted to FREE; paying restores MAX (Stripe
  // `activatePro` writes the plan + sets trialDecisionMade).
  //
  // ⚠️ "OWES A DECISION" IS NOW A POST COUNT, NOT A DATE (owner ruling,
  // 2026-08-15). This comment used to say "trial expired, not decided, no real
  // paid sub", which was true when `needsTrialDecision` had a TIME trigger. It
  // does not: it fires only on `trialPostsPublished >= TRIAL_FREE_POSTS`.
  // Pass the count when you have it (getPlanStatus, canCreatePost). Absent
  // reads as 0, so a date-only row stays on trial until someone counts.
  // A row whose `trialEndsAt` merely passed is NOT downgraded here any more, and
  // that is correct: an idle signup still has all five videos.
  if (needsTrialDecision(user)) return "FREE";
  return isTrialActive(user) ? "MAX" : plan;
}

/**
 * The tiers that are MAX-or-better. ADMIN counts (unlimited operator tier).
 *
 * ⚠️ THIS IS A TIER-MEMBERSHIP SET, NOT A FEATURE GATE (2026-08).
 *
 * It used to be described as "the tiers that unlock a marketed MAX-level
 * feature", and three gates keyed off it: AI Video Feedback
 * (lib/sapient/access.ts), the Discord/Slack auto-feedback setup route, and
 * that feature's sessionless send path. All three now key off
 * {@link PRO_TIER_PLANS} instead — the owner directed that PRO and MAX carry
 * the SAME feature access, and every subscriber on either tier currently bills
 * at the same legacy $49/mo (lib/pricing-legacy.ts). Same price, same access.
 *
 * So this set — and {@link isMaxTierPlan} — now have ZERO feature-gate callers,
 * and `lib/__tests__/plan-pro-max-feature-parity.test.ts` walks the tree to
 * keep it that way. They survive because "is this account on MAX or better?"
 * is still a real question for admin/revenue surfaces and for the portfolio
 * waiver that spec Q17 item 3 leaves open. Answering it is fine; gating a
 * FEATURE on it is what the guard refuses.
 *
 * ULTRA used to sit above MAX in this list. Spec Q17 deleted the tier, and a
 * residual ULTRA row now resolves to MAX through `effectivePlan`, so it is still
 * admitted here — by the MAX entry, which is the correct reason.
 */
export const MAX_TIER_PLANS: readonly Plan[] = ["MAX", "ADMIN"];

/**
 * True when an already-resolved effective plan is MAX or better.
 * ⚠️ Not a feature gate — see {@link MAX_TIER_PLANS}.
 */
export function isMaxTierPlan(plan: Plan): boolean {
  return MAX_TIER_PLANS.includes(plan);
}

/**
 * The tiers that unlock a marketed PRO-level (Pro or better) feature — the exact
 * set `requireProUser` enforces. Single source of truth so any SESSIONLESS gate
 * (e.g. the drive-watch worker poller, which re-checks the folder OWNER'S plan
 * every tick) tests membership against the same list the creation-time route
 * guard uses, and the two can never drift out of sync.
 *
 * ⚠️ 2026-08-15 — THIS SET SHRANK IN SCOPE. It no longer gates the SOFTWARE
 * feature set (inspiration/research agent, Drive batch import, AI Video
 * Feedback, Discord/Slack auto-feedback, daily view refreshes); those moved to
 * {@link SOFTWARE_FEATURE_PLANS}, which admits LITE. What is still keyed on
 * PRO+ is the set of things a LITE account genuinely cannot have:
 *   · the VA / managed-creator seats (a real human doing real work — the same
 *     basis on which the owner excluded boosted campaigns), and
 *   · anything credit-metered, which is enforced elsewhere entirely
 *     (lib/credits/plans.ts — LITE is outside the credit system).
 * Do NOT widen this set to "fix" a LITE denial: reach for
 * {@link SOFTWARE_FEATURE_PLANS} instead, or the denial is correct.
 */
export const PRO_TIER_PLANS: readonly Plan[] = ["PRO", "MAX", "ADMIN"];

/** True when an already-resolved effective plan may use a Pro-tier feature. */
export function isProTierPlan(plan: Plan): boolean {
  return PRO_TIER_PLANS.includes(plan);
}

/**
 * ═══ THE LINE IS SOFTWARE vs. CREDIT-METERED SERVICE (owner, 2026-08-15) ═══
 *
 * Verbatim: *"make sure the lite plan has the inspiration library and basically
 * all the features unlocked except the boosted campaigns and posting"*; asked
 * whether that includes the AI features that cost real money per use, *"Yes —
 * give LITE everything except boosted"*; asked whether LITE may request an edit
 * when editing costs 4 credits and LITE can never hold credits, *"No — credit-
 * metered things stay PRO+."*
 *
 * So the rule this set encodes is:
 *
 *   SOFTWARE FEATURE      available on every SOLD tier — LITE included.
 *                         The inspiration library + scraper, the research
 *                         agent, AI Video Feedback, Google Drive batch
 *                         auto-import, Discord/Slack auto-feedback and daily
 *                         view refreshes. Ripple's marginal cost per use is a
 *                         provider call, not a person and not a credit.
 *
 *   CREDIT-METERED        NOT here, and not because it is "locked": editing
 *                         (4 credits) and premium/phone-farm posting (0.5
 *                         credits per platform) REQUIRE a credit balance, and
 *                         LITE is outside the credit system entirely
 *                         (lib/credits/plans.ts). There is nothing to gate —
 *                         the account has no balance to spend and must never
 *                         have a credit check run against it.
 *
 *   HUMAN FULFILMENT      NOT here either. Boosted campaigns (the partner's
 *                         phone farm) and the VA / managed-creator seats are a
 *                         person doing work; the owner excluded boosted on
 *                         exactly that basis, so the VA seats keep
 *                         {@link PRO_TIER_PLANS}.
 *
 * FREE is deliberately absent — it is the terminal lapsed state (spec Q17), not
 * a purchasable tier. ADMIN is present for the same reason it is in every other
 * set here: the operator tier is unlimited.
 */
export const SOFTWARE_FEATURE_PLANS: readonly Plan[] = [
  "LITE",
  "PRO",
  "MAX",
  "ADMIN",
];

/**
 * True when an already-resolved effective plan may use a SOFTWARE feature.
 *
 * ⚠️ Plan-name only. On any path that has the user's trial columns, prefer
 * {@link isSoftwareFeatureEligible} — an active trial resolves to `"MAX"` and
 * would pass this check. See that function.
 */
export function isSoftwareFeaturePlan(plan: Plan): boolean {
  return SOFTWARE_FEATURE_PLANS.includes(plan);
}

/**
 * ═══ THE TRIAL'S ENTITLEMENT IS THREE CAPABILITIES, NOT A TIER (owner,
 * 2026-08-14) ════════════════════════════════════════════════════════════════
 * Verbatim: *"the trial shouldnt give the max capability for seven days...
 * the trial is changing to posting five videos... with auto-posting, auto-
 * warm up, and auto editing."*
 *
 * `effectivePlan` still resolves an active, undecided trial to `"MAX"` — that
 * is deliberately UNCHANGED, because auto-posting (every plan), auto-warmup
 * (the premium/partner rail, PRO+ via `isExternalHandoffPlan`) and auto-
 * editing (bounded separately by `TRIAL_FREE_EDITS`, not by plan tier at all)
 * all key off it and must keep working during the trial.
 *
 * What resolving to MAX ALSO grants, as a side effect nobody asked for: the
 * PRO/MAX FEATURE set — Google Drive batch import, the inspiration/research
 * agent, AI Video Feedback, Discord/Slack auto-feedback, and (added 2026-08-15,
 * see the incident below) a staff VA assignment. None of those is "auto-
 * posting, auto-warmup, or auto-editing", and none was part of the five-
 * video promise. THIS is the predicate that closes that gap: it answers "is
 * this account genuinely entitled to the PRO-TIER FEATURE SET", which for a
 * trial-funded account (see {@link isTrialFunded}) is NO even though
 * `effectivePlan` says MAX. A real paying PRO/MAX/ADMIN account is unaffected
 * — `isTrialFunded` is false the moment a real `stripeSubscriptionId` exists.
 *
 * ═══ THE VA INCIDENT (2026-08-15) ══════════════════════════════════════════
 * The four VA-request ADMISSION sites (app/api/ultra/va-invites/route.ts,
 * .../[token]/route.ts, .../[token]/accept/route.ts, and
 * app/api/admin/ultra/va-assignments/route.ts) all inlined
 * `isProTierPlan(effectivePlan(user))` — a raw plan-name check — instead of
 * this predicate, which the docblock above did NOT list the VA under at the
 * time. `effectivePlan` resolves any active, undecided trial to `"MAX"`, so
 * that check waved every FREE-TRIAL user straight through to a REAL human VA:
 * actual labour, given away, on a tier that was never supposed to include it.
 * Fixed by routing all four sites through `isProTierFeatureEligible`. The
 * FULFILMENT gate (lib/va/managed-creator.ts, `hasManagedFulfilmentEntitlement`
 * / `isVaManagedFulfilmentActive`) is DELIBERATELY untouched — see that file's
 * comment at the call site for why unifying it would be a different, larger
 * change (it would flip the worker from holding footage to auto-publishing it).
 *
 * ⚠️ DELIBERATELY NOT WIRED INTO `isExternalHandoffPlan` / the boosted-campaign
 * inclusion / the MAX-only benefit registry — those three ARE (or gate) the
 * "auto-warmup" promise itself, so narrowing them would break the trial's own
 * capability rather than the excess around it.
 */
export function isProTierFeatureEligible(user: EffectivePlanUser): boolean {
  if (isTrialFunded(user)) return false;
  return isProTierPlan(effectivePlan(user));
}

/**
 * Is this account genuinely entitled to the SOFTWARE feature set
 * ({@link SOFTWARE_FEATURE_PLANS})?
 *
 * ⚠️ THE TRIAL EXCLUSION IS UNCHANGED AND MUST STAY. `effectivePlan` resolves
 * an active, undecided trial to `"MAX"`, so a plan-name check waves every
 * free-trial account through. The trial's entitlement is THREE CAPABILITIES —
 * auto-posting, auto-warmup, auto-editing over five videos (owner, 2026-08-14)
 * — and the software feature set is not among them. Widening LITE's access does
 * NOT widen the trial's: a trial-funded account is refused here exactly as it is
 * by {@link isProTierFeatureEligible}, and for the same reason. A real paying
 * LITE/PRO/MAX/ADMIN account is unaffected — `isTrialFunded` is false the moment
 * a real `stripeSubscriptionId` exists.
 *
 * The two predicates therefore differ on exactly one cohort: a paying LITE
 * subscriber, who passes this and fails `isProTierFeatureEligible`. Everything
 * else answers identically.
 */
export function isSoftwareFeatureEligible(user: EffectivePlanUser): boolean {
  if (isTrialFunded(user)) return false;
  return isSoftwareFeaturePlan(effectivePlan(user));
}
