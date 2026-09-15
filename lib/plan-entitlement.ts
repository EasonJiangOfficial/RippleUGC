import { isCreatorRolloutTrialActive } from "@/lib/plan/creator-trial-rollout";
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
  needsTrialDecision,
  TRIAL_POSTS_SELECT,
  type TrialCountedPost,
} from "@/lib/trial-gate";

/** The app-level plan union. Aliased so this module reads standalone. */
export type Plan = PlanTier;

/**
 * The RAW database plan — the Prisma enum, which still carries the ULTRA
 * tombstone that spec Q17 removed from the product (see lib/plan-tiers.ts).
 */
export type DbPlan = PrismaPlan;

/**
 * Does this row still get the trial's MAX UPGRADE?
 *
 * ⚠️ SUPERSEDED 2026-08-31 — THE CLOCK IS BACK. This said *"THERE IS NO CLOCK
 * (owner ruling, 2026-08-15 / leftover 2026-08-16). `trialEndsAt` is the
 * marker that a trial EXISTS. It is never compared to `now`. A past date with
 * videos left is still a trial."* Owner, 2026-08-31, verbatim: *"When I said
 * there was no clock, I didn't think about the system enough back then.
 * Override that and implement the seven-day trial thing again."*
 *
 * A trial now ends at SEVEN DAYS OR FIVE PUBLISHED VIDEOS, whichever lands
 * first (`isTrialOver`, lib/trial-gate.ts).
 *
 * THE CODE IN THIS FUNCTION IS UNCHANGED AND STILL CORRECT, which is exactly
 * why the old comment was dangerous: `isTrialActive` only reads the three
 * MARKER columns and never compares a date, because the ending is not its job.
 * `needsTrialDecision` two lines up owns it, and `effectivePlan` calls that
 * FIRST — so a trial past either limit resolves to `"FREE"` before this
 * function's answer can matter.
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
  creatorTrialAcceptedAt?: Date | null;
  creatorTrialCompletedAt?: Date | null;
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
   * the column can still legally hold the ULTRA tombstone (spec Q17). Making
   * callers pre-narrow would have pushed a `planTierFromDb` call to ~30 sites;
   * narrowing HERE, inside `effectivePlan`, keeps the tombstone contained to the
   * one function whose entire job is resolving a plan.
   */
  plan: DbPlan;
  creatorTrialAcceptedAt?: Date | null;
  creatorTrialCompletedAt?: Date | null;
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
  creatorTrialAcceptedAt: true,
  creatorTrialCompletedAt: true,
  trialEndsAt: true,
  stripeSubscriptionId: true,
  trialDecisionMade: true,
  // The trial budget rides along INSIDE the plan select, because `effectivePlan`
  // is pure + synchronous and is called from ~30 places; making the budget a
  // second `await` would have been ~30 extra round trips. Bounded to 5 rows.
  creatorTrialGrantedAt: true,
  scheduledPosts: TRIAL_POSTS_SELECT,
} as const;

/**
 * Resolve the creator-facing plan for a real full admin.
 *
 * `User.adminRole` is the authorization source for admin access; `User.plan`
 * remains the creator subscription. Full admins need to exercise Boosted and
 * its normal credit ledger even when that subscription would otherwise resolve
 * to FREE/LITE. Mapping the role to MAX (rather than the legacy ADMIN plan)
 * deliberately keeps the ordinary quote, balance, debit, freeze, and
 * insufficient-credit paths in force.
 *
 * This is intentionally opt-in at creator credit/Boosted entry points. General
 * plan limits keep using {@link effectivePlan}, and a plan-only ADMIN row keeps
 * its existing unmetered behavior unless it also has the real ADMIN role.
 */
export function effectiveCreatorPlan(
  user: EffectivePlanUser & { adminRole?: string | null },
  options?: EffectivePlanOptions,
): Plan {
  return user.adminRole === "ADMIN" ? "MAX" : effectivePlan(user, options);
}

/**
 * ═══ THE CREATOR CATALYST WIND-DOWN OVERRIDE (owner, 2026-09-06) ═══════════
 *
 * Owner, verbatim, after being shown the objection that this strips editing,
 * boosted posting and the VA seats and cuts posting 100/60 → 40:
 * *"Force LITE anyway — I want the cost off my books"*.
 *
 * ⛔ IT IS AN OVERRIDE, NOT A WRITE, AND THAT IS THE WHOLE DESIGN. `LITE` is
 * not in production's `Plan` enum (the `ALTER TYPE` lives in the UNAPPLIED
 * `20260730000000_hyper_credits` migration), and `syncPlanFromStripe`
 * (lib/plan.ts) rewrites `User.plan` from the Stripe price on every
 * `GET /api/user/plan`. Writing `plan = 'LITE'` would fail on the first and be
 * erased by the second. Resolving it here dodges both, and it un-applies with
 * one boolean when the cohort is gone.
 *
 * ⛔ AND IT IS AN OPTIONAL ARGUMENT, NOT A COLUMN IN
 * {@link EFFECTIVE_PLAN_SELECT}. The gate needs a `BrandMembership` existence
 * check, which no synchronous resolver can perform; and the select is shared by
 * ~30 call sites on the hottest endpoints in the app, two of which
 * (`lib/credits/effective-plan.ts`, `lib/scheduling/destination.ts`) mirror it
 * key-for-key under a drift sentinel. An argument costs those call sites
 * nothing and leaves both sentinels green, because they call the arity-1 form.
 *
 * ⛳ PRO AND MAX ONLY. FREE is the terminal lapsed state and must keep losing
 * everything; ADMIN and a live trial are not the cohort. Anything already at or
 * below LITE is returned untouched, so this can only ever move a tier DOWN.
 */
export interface EffectivePlanOptions {
  /**
   * True when this row is a Creator Catalyst member whose comped access is
   * scheduled to end at or before {@link COMMUNITY_FUNDING_ENDS_AT} and has not
   * ended yet — i.e. `communityWindDownPending && a Catalyst BrandMembership`.
   * Resolve it with `isCommunityWoundDown` (lib/credits/effective-plan.ts);
   * never re-derive the date comparison at a call site.
   */
  communityWoundDown?: boolean;
}

/**
 * The ONE expression of the override, shared verbatim by all three mirrors
 * (`effectivePlan` here, `resolveEffectivePlan` in lib/credits/effective-plan.ts,
 * `effectivePlanForHandoff` in lib/scheduling/destination.ts) so the rule cannot
 * drift between them the way the trial rule has had to be guarded against.
 */
export function applyCommunityWindDown(
  plan: Plan,
  opts?: EffectivePlanOptions,
): Plan {
  if (!opts?.communityWoundDown) return plan;
  return plan === "PRO" || plan === "MAX" ? "LITE" : plan;
}

export function effectivePlan(
  user: EffectivePlanUser,
  opts?: EffectivePlanOptions,
): Plan {
  if (user.plan !== "ADMIN" && isCreatorRolloutTrialActive(user)) return "MAX";
  return applyCommunityWindDown(resolveStoredEffectivePlan(user), opts);
}

function resolveStoredEffectivePlan(user: EffectivePlanUser): Plan {
  // THE NARROWING BOUNDARY (spec Q17). `user.plan` is the raw column and may
  // still hold the ULTRA tombstone; `plan` is the app-level tier and cannot.
  // Everything below — and every caller — sees only the narrowed value, which
  // is what makes `=== ULTRA` a compile error across the rest of the tree.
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
 * ═══ SUPERSEDED 2026-08-31 — THE TRIAL NOW GETS THE FULL MAX FEATURE SET ═══
 * Owner, 2026-08-31, verbatim: *"Trial gets max feature set"*. Reported
 * against the live app: signed in as the trial account, the Inspiration nav
 * row was HIDDEN and the owner expected to see it.
 *
 * ═══ WHAT THIS SUPERSEDES (recorded, not deleted) ══════════════════════════
 * Owner, 2026-08-14, verbatim: *"the trial shouldnt give the max capability
 * for seven days... the trial is changing to posting five videos... with
 * auto-posting, auto-warm up, and auto editing."*
 *
 * On that reading the trial's entitlement was THREE CAPABILITIES rather than a
 * tier, so both predicates below opened with
 * `if (isTrialFunded(user)) return false;`, and `requirePlanAccess` /
 * `redirectIfMissingAccess` (lib/plan.ts) carried the same denial at the route
 * and page level. Together those three denials are what hid the Inspiration
 * row from a trialling account. All three are removed by the 2026-08-31
 * ruling; `isTrialFunded` (lib/trial-gate.ts) survives for the surfaces that
 * ask "is this account paying?" for a non-feature reason.
 *
 * ⚠️ THE TRIAL'S END IS UNTOUCHED. It was never a feature gate:
 * `needsTrialDecision` -> `isTrialOver` (clock OR five videos, lib/trial-gate.ts)
 * still flips a FINISHED trial to `"FREE"` inside `effectivePlan` above, and
 * FREE is in none of the sets in this file, so a finished trial still loses
 * everything at once. What the supersession changes is only what an account
 * gets WHILE its trial is live — now everything MAX gets, which is what "max
 * feature set" says.
 *
 * ⛔ AND IT IS FEATURES, NOT PARTNER-FUNDED SLOTS. Boosted campaigns stay
 * capped at `TRIAL_BOOSTED_CAMPAIGN_CAP` (1) for a trial
 * (lib/plan/boosted-campaigns.ts, owner 2026-08-14: *"cap it to 1 boosted for
 * trial"*). That cap keys off `creditMetered` — a trial is outside the credit
 * system — so nothing in this file can widen it, and nothing here should try:
 * a boosted campaign is $25/month of real partner spend.
 *
 * ⚠️ AND THE COST IS REAL, SO IT IS STATED HERE RATHER THAN DISCOVERED LATER.
 * The inspiration corpus is refreshed through RapidAPI, billed per call, and
 * there is NO per-account cap on that path — only the GLOBAL daily provider
 * budgets (lib/scrape/looter2-budget.ts, lib/scrape/tiktok-api23-budget.ts)
 * and the per-plan `refreshesPerDay` counter, which a trial now draws at MAX's
 * 5/day. A trial reaching the scrapers is unpaid spend by design of this
 * ruling, not by oversight.
 */
export function isProTierFeatureEligible(user: EffectivePlanUser): boolean {
  return isProTierPlan(effectivePlan(user));
}

/**
 * Is this account genuinely entitled to the SOFTWARE feature set
 * ({@link SOFTWARE_FEATURE_PLANS})? The inspiration library and scraper, Drive
 * batch import, AI Video Feedback, Discord/Slack auto-feedback, daily view
 * refreshes.
 *
 * ⚠️ Its trial exclusion is GONE — see the supersession note on
 * {@link isProTierFeatureEligible}. An active trial resolves to `"MAX"` in
 * `effectivePlan` and now passes here, which is the owner ruling, not a drift.
 *
 * The two predicates therefore differ on exactly one cohort: a LITE
 * subscriber, who passes this and fails {@link isProTierFeatureEligible}.
 * Everything else answers identically.
 */
export function isSoftwareFeatureEligible(user: EffectivePlanUser): boolean {
  return isSoftwareFeaturePlan(effectivePlan(user));
}

/**
 * ═══ THE RIPPLE RESEARCH AGENT IS A MAX FEATURE (owner, 2026-08-31) ════════
 * Verbatim: *"Allow the new pro plan to have the inspiration page but don't
 * allow them to have the ripple agent"*, and for what PRO gets instead:
 * *"For submitting help and asking for help, they should just be like a
 * general. They just do it on the support page and also have the help or help
 * agent or whatever help support bot in the corner"*.
 *
 * So the corpus is NOT the line — the AGENT is. PRO (and LITE) keep the whole
 * inspiration library: browsing, semantic search, trending, formats, the
 * scraper. What they lose is `POST /api/inspiration/ask` — pgvector retrieval,
 * citations, and an up-to-18-minute queued worker job
 * (lib/inspiration/ask-budgets.ts). Their agent is the HELP path
 * (`POST /api/help/chat`, one Groq call, about a second), reached from the
 * corner trigger `components/help/HelpWidget.tsx` on every authenticated page,
 * with `/support` beside it.
 *
 * ⚠️ LITE IS HERE TOO, DELIBERATELY. The owner named Trial, Pro and Max and
 * not LITE. LITE previously had a CAPPED research agent
 * ({@link LIMITED_ASK_CITATION_CAP} in lib/agent/ripple-agent-route.ts), and
 * leaving that in place would have sold the cheaper tier a feature the tier
 * above it is explicitly denied. Two adjacent tiers cannot contradict each
 * other on the same feature, so the agent stops at MAX for both.
 *
 * ⛔ THIS IS NOT `MAX_TIER_PLANS`, AND NOT `requireMaxUser`. That guard is a
 * documented tombstone with zero non-test callers and `MAX_TIER_PLANS` is a
 * TIER-MEMBERSHIP set that `lib/__tests__/plan-pro-max-feature-parity.test.ts`
 * keeps free of feature gates. A new rule gets a new, properly named set; it
 * does not resurrect a tombstone that happens to hold the same two strings.
 *
 * A trial resolves to `"MAX"` in `effectivePlan` and therefore HAS the research
 * agent — that is ruling 1 ("Trial gets max feature set") landing here.
 */
export const RESEARCH_AGENT_PLANS: readonly Plan[] = ["MAX", "ADMIN"];

/** True when an already-resolved effective plan may use the research agent. */
export function isResearchAgentPlan(plan: Plan): boolean {
  return RESEARCH_AGENT_PLANS.includes(plan);
}

/**
 * Is this account entitled to the Ripple RESEARCH agent (the inspiration Ask
 * path)? MAX, ADMIN, and an active trial (which resolves to MAX).
 *
 * Shipped to the client as `researchAgentAvailable` on `GET /api/user/plan`
 * (lib/plan.ts `getPlanStatus`) and read there by `rippleAgentAccess`
 * (lib/agent/ripple-agent-route.ts). The client MIRRORS this boolean rather
 * than re-deriving a plan name, which is the property that stopped the client
 * and server drifting apart on 2026-08-29 and must be preserved.
 */
export function isResearchAgentEligible(user: EffectivePlanUser): boolean {
  return isResearchAgentPlan(effectivePlan(user));
}

/**
 * ═══ THE INSPIRATION LIBRARY IS A PRO FEATURE (owner, 2026-09-03) ══════════
 * Verbatim: *"limit the inspiration page to pro and max plan no lite, adjust
 * the pricing cards throughout the interface to reflect this"*, and *"also
 * adjust the gating"*.
 *
 * ⚠️ THIS CARVES INSPIRATION OUT OF {@link SOFTWARE_FEATURE_PLANS}, WHICH IS
 * OTHERWISE UNCHANGED. The 2026-08-15 ruling (*"give LITE everything except
 * boosted"*) named the inspiration library FIRST — *"make sure the lite plan
 * has the inspiration library"* — and today's ruling reverses that ONE row.
 * Everything else LITE gained in that pass (Drive batch import, AI Video
 * Feedback, Discord/Slack auto-feedback, daily view refreshes) stays on LITE,
 * so `SOFTWARE_FEATURE_PLANS` keeps LITE and keeps its other callers.
 *
 * ⛔ IT IS NOT `PRO_TIER_PLANS`, EVEN THOUGH IT HOLDS THE SAME THREE STRINGS.
 * That set answers "is this a human-fulfilment or credit-metered PRO+ thing?"
 * and its own docblock forbids widening it to fix a LITE denial. This one
 * answers "may this account open the inspiration library?". Two different
 * questions, two named sets — the same discipline `RESEARCH_AGENT_PLANS`
 * follows one block up, and the reason a future re-widening of either cannot
 * silently move the other.
 *
 * ⚠️ THE AGENT IS STILL STRICTER, AND BOTH RULINGS ARE LIVE.
 * `RESEARCH_AGENT_PLANS` (MAX / ADMIN) is a strict SUBSET of this set: PRO may
 * browse the library but may not run the Ask agent (owner, 2026-08-31). They
 * compose in `rippleAgentAccess` (lib/agent/ripple-agent-route.ts), which
 * refuses "full" unless BOTH booleans are true.
 *
 * A trial resolves to `"MAX"` in `effectivePlan` and therefore keeps the
 * library — ruling 1 of 2026-08-31 (*"Trial gets max feature set"*) landing
 * here unchanged. FREE, the terminal lapsed state, is absent, so a spent trial
 * loses the library along with everything else.
 */
export const INSPIRATION_PLANS: readonly Plan[] = ["PRO", "MAX", "ADMIN"];

/** True when an already-resolved effective plan may open the inspiration library. */
export function isInspirationPlan(plan: Plan): boolean {
  return INSPIRATION_PLANS.includes(plan);
}

/**
 * Is this account entitled to the inspiration library — the page, the corpus,
 * search, trending, formats, niches, popular creators, video playback and
 * insights, and the transcript replays that serve them?
 *
 * Shipped to the client as `inspirationAvailable` on `GET /api/user/plan` and
 * `GET /api/user/profile`. The client MIRRORS that boolean rather than
 * re-deriving a plan name — the same property that stopped the client and
 * server drifting apart on 2026-08-29, and the reason `researchAgentAvailable`
 * is shaped this way too.
 */
export function isInspirationEligible(user: EffectivePlanUser): boolean {
  return isInspirationPlan(effectivePlan(user));
}
