/**
 * lib/plan/publish-routing.ts — DOES THIS PLAN AUTO-PUBLISH, OR HAND OFF?
 *
 * It exists so that the Sheet-destination unit CONSUMES a tier predicate rather
 * than re-deriving a plan check at each of the 14 interception points the
 * current-state map enumerated. Defining it once is the whole point: a routing
 * rule spelled out inline at fourteen call sites is a rule that will drift at
 * one of them, and the failure mode of drifting THIS rule is a PRO/MAX post that
 * was meant for staff handoff silently publishing itself to the platforms.
 *
 * ═══ SPEC Q4 (2026-07-31, verbatim) — SUPERSEDED, READ ON ══════════════════
 *   "sheet replaces autoposting for pro and max plan
 *    for lite it uses postforme still"
 *
 * Under Q4 this table was a TOTAL FUNCTION FROM TIER TO DESTINATION: being PRO
 * meant every post handed off, always.
 *
 * ═══ THE 2026-08-08 PRICING LADDER MADE IT AN ELIGIBILITY TABLE ════════════
 * Owner, verbatim: *"I keep the normal api posting for all plans and lite is
 * only limited to api posting without auto warmup or editing and then the other
 * ones api posting is limited to 70 on pro and 100 on max then have OPTION to
 * do the higher quality posting with warmup and thats on the credit system"*.
 *
 * "I keep the normal api posting for ALL PLANS" and "have the OPTION" contradict
 * Q4's per-tier reading directly. There are now TWO RAILS, and the choice
 * between them is PER POST, not per tier:
 *
 *   API RAIL      `AUTO_PUBLISH`. Post-for-Me. EVERY plan, including PRO and
 *                 MAX. Bounded by `PLAN_LIMITS[plan].postsPerDay` (40/60/100)
 *                 and NOT credit-metered at all (lib/credits/rates.ts v2 prices
 *                 no `POST` action). This is the DEFAULT for every post.
 *   PREMIUM RAIL  `EXTERNAL_HANDOFF`. The partner's phone farm — warm the
 *                 account up, then post — reached through the staff Sheet.
 *                 Costs 0.5 credits PER PLATFORM (`PREMIUM_POST`, rate table
 *                 v3, 2026-08-12 — was 2 credits flat). OPT-IN, and only
 *                 PRO/MAX may opt in.
 *
 * So {@link PLAN_PUBLISH_ROUTING} below keeps exactly the values it had, and
 * they now answer a DIFFERENT QUESTION: not "where does this plan's post go?"
 * but **"which rail may this plan reach beyond the API rail?"**. The per-POST
 * answer is {@link resolvePublishRouting}, which requires the opt-in as well.
 *
 * ⚠️ WHY THAT DISTINCTION IS THE WHOLE POINT OF THIS CHANGE. A premium post
 * costs the owner ~$0.53 at the partner ($0.20/platform). Under the Q4 reading every PRO/MAX post
 * was routed there automatically and — after this unit removed the 1-credit API
 * charge — would have been FREE to the customer. Coupling the rail to the
 * charge, in one predicate both `lib/scheduling/destination.ts` and
 * `lib/scheduling/hooks.ts` consume, is what makes "handed to the partner" and
 * "cost credits" the same decision instead of two that can drift apart.
 *
 * Both publish paths stay alive and must be maintained in parallel — the
 * publish pipeline is NOT retired.
 *
 * ═══ THE TIERS THE OWNER DID NOT NAME ══════════════════════════════════════
 * The owner names exactly three tiers. Two more exist and each needs an answer,
 * so each is decided explicitly below rather than left to a `default:` branch —
 * a default is how an unnamed tier silently inherits the wrong behaviour.
 *
 *   FREE  → AUTO_PUBLISH only. FREE is not in the V2 lineup; it is the
 *           lapsed-trial / coaching-account state. Letting it reach the partner
 *           rail would commit Ripple staff and a paid partner to posting for
 *           non-paying users — the one direction that is expensive and
 *           irreversible. Preserves today's behaviour.
 *
 *   ADMIN → AUTO_PUBLISH only. Staff accounts must keep an end-to-end testable
 *           publish path; routing operator posts into the staff handoff queue
 *           would obstruct support and pollute the queue with test rows.
 *
 *   LITE  → AUTO_PUBLISH only, and this one IS named: *"lite is only limited to
 *           api posting without auto warmup or editing"*. LITE also holds ZERO
 *           credits and is outside the credit system entirely
 *           (lib/credits/plans.ts), so admitting it to a 2-credit rail would be
 *           the one way a LITE user could ever meet an insufficient-credits
 *           block. Two independent reasons, both pointing the same way.
 *
 * ═══ CALLERS MUST PASS THE *EFFECTIVE* PLAN ════════════════════════════════
 * Pass `effectivePlan(user)` (lib/plan.ts), never the raw `User.plan` column.
 * 135 of production's 140 MAX rows are trial-created: a lapsed trial still
 * STORES `MAX` while resolving to `FREE`. Keying this predicate off the stored
 * column would route a lapsed free-rider's posts into the paid staff queue.
 *
 * The parameter type is the RAW Prisma plan and NOT `PlanTier`, which looks like
 * it contradicts the paragraph above but does not. It is deliberately the WIDER
 * type so that a caller holding an unnarrowed column value can still reach this
 * function without an unchecked cast — the ULTRA tombstone spec Q17 left in the
 * Postgres enum is translated by `planTierFromDb` on the way in. Widening the
 * accepted TYPE says nothing about which VALUE you should pass: pass the
 * effective plan.
 *
 * Pure and dependency-free (not even a Prisma type import at runtime), so the
 * Railway worker can import it — the worker is what observes publish outcomes,
 * and `lib/plan.ts` is unimportable there (it pulls next/server + next-auth).
 */
import type { Plan as PrismaPlan } from "@prisma/client";

import { PLAN_TIERS, planTierFromDb, type PlanTier } from "@/lib/plan-tiers";

/**
 * Where a scheduled post for this plan is destined.
 *
 * `AUTO_PUBLISH`     — THE API RAIL. The existing Post-for-Me / provider-adapter
 *                      pipeline publishes it automatically at its scheduled
 *                      time. Free; bounded only by the daily post cap.
 * `EXTERNAL_HANDOFF` — THE PREMIUM RAIL. The post is handed to an external,
 *                      staff-operated destination and the partner warms the
 *                      account up and publishes it by hand. Ripple's own
 *                      publish pipeline MUST NOT pick it up. Costs 0.5 credits
 *                      PER PLATFORM (`PREMIUM_POST`, lib/credits/rates.ts v3).
 *
 * Deliberately named for the BEHAVIOUR, not for the Google Sheet. The Sheet is
 * one implementation of the handoff destination (spec Q9) and the tier rule
 * must not have to change if that destination ever does.
 */
export type PublishRouting = "AUTO_PUBLISH" | "EXTERNAL_HANDOFF";

/**
 * The complete tier → **ELIGIBILITY** table: the highest rail this tier may
 * reach. A `Record<PlanTier, …>` on purpose: adding a tier to the Plan enum
 * without deciding its rail is a compile error, not a silent fall-through.
 *
 * ⚠️ `EXTERNAL_HANDOFF` HERE MEANS "MAY", NOT "WILL". Read the module header.
 * It used to mean "will, always"; since the 2026-08-08 ladder the premium rail
 * is a per-post OPT-IN and the API rail is the default for every plan. The
 * per-post answer is {@link resolvePublishRouting}. The VALUES are unchanged —
 * PRO and MAX are still the only tiers the partner serves — so every existing
 * consumer that asks "which tiers involve the partner at all?"
 * (`lib/creator/partner-call.ts` is the live one) keeps the answer it had.
 */
export const PLAN_PUBLISH_ROUTING: Readonly<Record<PlanTier, PublishRouting>> =
  Object.freeze({
    // Not a V2 tier — lapsed trials and coaching accounts. API rail only.
    FREE: "AUTO_PUBLISH",
    // Owner 2026-08-08: "lite is only limited to api posting". API rail only,
    // and LITE has no credits to pay for the other one anyway.
    LITE: "AUTO_PUBLISH",
    // Owner 2026-08-08: PRO/MAX "have option to do the higher quality posting
    // with warmup and thats on the credit system". ELIGIBLE, not automatic.
    PRO: "EXTERNAL_HANDOFF",
    MAX: "EXTERNAL_HANDOFF",
    // Operator accounts keep a testable end-to-end publish path.
    ADMIN: "AUTO_PUBLISH",
  });

/**
 * The highest rail this PLAN may reach. Pass an EFFECTIVE plan (see the header).
 *
 * ⚠️ NOT the routing decision for a POST — that is {@link resolvePublishRouting},
 * which also needs the per-post opt-in. Using this function alone to route a
 * post would send every PRO/MAX post to the partner at ~$0.53 a time, which is
 * precisely the behaviour the ladder replaced.
 */
export function publishRoutingForPlan(plan: PrismaPlan): PublishRouting {
  return PLAN_PUBLISH_ROUTING[planTierFromDb(plan)];
}

/**
 * MAY this plan use the premium (partner) rail at all?
 *
 * @example
 *   const plan = effectivePlan(user);
 *   if (isExternalHandoffPlan(plan)) {
 *     // offer the premium-rail option; a partner call is required first
 *   }
 *
 * ⚠️ A `true` here is NOT sufficient on its own, for TWO independent reasons.
 *   1. It is eligibility, not a choice. The post must also have OPTED IN —
 *      {@link resolvePublishRouting}.
 *   2. The scheduling refactor found that `resolvePublishDestination` is
 *      invisible to every recovery sweep: a post routed away from auto-publish
 *      will be dragged back onto the publish queue by
 *      `recoverOverdueScheduledPosts` within a minute unless its destination is
 *      PERSISTED and every sweep predicate excludes it. This predicate cannot
 *      answer "is it safe from the sweeps?"; that remains the Sheet unit's job.
 */
export function isExternalHandoffPlan(plan: PrismaPlan): boolean {
  return publishRoutingForPlan(plan) === "EXTERNAL_HANDOFF";
}

/**
 * ⛳ THE PER-POST RAIL DECISION. Both the DESTINATION
 * (`lib/scheduling/destination.ts`) and the CHARGE (`lib/scheduling/hooks.ts`)
 * must call THIS, and nothing else, so that "went to the partner" and "cost
 * credits" can never disagree.
 *
 * @param plan          the row owner's EFFECTIVE plan.
 * @param premiumRail   did this post OPT IN to the partner rail? Undefined and
 *                      `false` mean the same thing — see
 *                      {@link PREMIUM_RAIL_OPT_IN_DEFAULT}.
 * @param premiumRailAvailable
 *                      can this SERVICE actually deliver to the partner right
 *                      now? Defaults to `true`; the scheduling callers pass the
 *                      handoff-Sheet configuration check
 *                      (`missingHandoffSheetEnvVars()`).
 *
 * ⚠️ AVAILABILITY IS PART OF THE RAIL DECISION, NOT A LAYER ABOVE IT, AND THAT
 * IS LOAD-BEARING. The handoff Sheet is unconfigured in every environment that
 * exists, so an opted-in post falls back to the publish queue. If the CHARGE
 * were computed from the opt-in alone while the DESTINATION also consulted
 * availability, the customer would pay credits for a partner post that
 * auto-published instead — billed for a rail they did not get. One function
 * answers both questions from the same three inputs, so that cannot happen.
 *
 * A request for the premium rail from an INELIGIBLE plan is silently downgraded
 * to the API rail rather than throwing, for the same fail-safe reason: the post
 * still publishes (LITE's whole product is API posting), nobody is charged for a
 * rail they cannot use, and no free work reaches the partner. A throw here would
 * turn a stray flag into a failed schedule for a paying customer.
 */
export function resolvePublishRouting(args: {
  plan: PrismaPlan;
  /**
   * ⛳ THE CREATOR'S PER-POST RAIL CHOICE, ON A BOOSTED CAMPAIGN ONLY.
   *
   * ═══ THIS PARAMETER WAS DEAD FROM 2026-08-15 TO 2026-08-29 ════════════════
   * It read "STAMP ONLY … this flag is ignored for the decision. Do not restore
   * a per-post opt-in here." That was the owner's 2026-08-15 ruling ("a boosted
   * campaign only boost-posts") and the body genuinely did not read it.
   *
   * SUPERSEDED by the owner on 2026-08-29, stated four times, verbatim: *"also
   * allow boosted campagins to post normally aswell"*, *"for boosted camapigns
   * they should be able to post normally with api or boosted, with boosted
   * posting being defualt on toggle, nomral campagins can only post normally"*.
   * A boosted deal now carries BOTH rails and the creator picks per post.
   *
   * ⚠️ THREE STATES, AND THE THIRD IS THE WHOLE SAFETY PROPERTY. Same shape,
   * for the same reason, as `WatchFolder.premiumRail`:
   *   `undefined`/`null` — THE CREATOR NEVER CHOSE. Follows the campaign, so a
   *                        boosted deal boost-posts. **This is what every row
   *                        written before 2026-08-29 and every caller that has
   *                        not been taught the toggle passes**, which is
   *                        precisely why the default is `true` and not `false`:
   *                        a `?? false` here would silently move every queued
   *                        boosted post onto the free API rail and stop
   *                        charging for it. Pinned by
   *                        `campaign-rail.test.ts`'s null-row test.
   *   `false`            — the creator explicitly chose the normal API rail.
   *                        FREE. Nothing is charged and nothing reaches the
   *                        partner.
   *   `true`             — the creator explicitly chose the boosted rail.
   *
   * ⚠️ IT IS STILL NOT A GRANT. It can only ever turn the boosted rail OFF, or
   * confirm it. Every other condition below still has to pass, and a `true`
   * here on a NORMAL campaign is refused outright by `POST /api/posts`
   * (`PREMIUM_REQUIRES_BOOSTED_CAMPAIGN`) — see `campaignBoosted`.
   */
  premiumRail?: boolean | null;
  premiumRailAvailable?: boolean;
  /**
   * ⛳ IS THE POST'S CAMPAIGN A BOOSTED CAMPAIGN, RIGHT NOW?
   *
   * ⚠️ THE ASYMMETRY IS THE POINT, AND ONLY ONE HALF OF IT MOVED ON 2026-08-29.
   * This used to read "a boosted campaign only boost-posts; a normal campaign
   * only normal-posts. No crossover." The SECOND half still holds exactly as
   * written and is enforced twice — here (a falsy `campaignBoosted` returns
   * `AUTO_PUBLISH` before anything else is consulted) and, for a fresh creator
   * request, by `POST /api/posts`'s explicit `PREMIUM_REQUIRES_BOOSTED_CAMPAIGN`
   * 400. A NORMAL deal can never reach the partner rail, however the flag is
   * crafted. The FIRST half is gone: a boosted deal now posts EITHER way, per
   * post — see `premiumRail` above.
   *
   * Absent, `false`, or "no campaign at all" all mean NOT BOOSTED → API rail.
   * This function still NEVER THROWS — a promotion/approval read has no HTTP
   * response to reject with. An unconfigured Sheet still downgrades to the
   * API rail (`premiumRailAvailable: false`); do not grow a schedule refusal.
   *
   * ⚠️ NEVER derive this from the PLAN or from `isExternalHandoffPlan`. A
   * boosted campaign is a per-CAMPAIGN fact (`Campaign.fulfilment`,
   * lib/plan/boosted-campaigns.ts), orthogonal to which tiers may reach the
   * partner rail at all.
   */
  campaignBoosted?: boolean | null;
}): PublishRouting {
  // ⛔ BOOSTED POSTING HAS ENDED (owner 2026-10-21, verbatim): "turn off boosted
  // posting across the board for everyone, swello is disconinuiign services".
  // Every post is on the API rail, whatever the plan, the campaign or the
  // stored flag says. The parameters stay so no caller has to change shape.
  void args;
  return "AUTO_PUBLISH";
}

/**
 * The premium rail is OPT-IN, and the default is OFF.
 *
 * ⚠️ THIS CONSTANT IS THE PRODUCT, NOT A PLACEHOLDER. Owner, verbatim: *"I keep
 * the normal api posting for all plans … then have OPTION to do the higher
 * quality posting"*. A post that does not opt in is FREE, forever, on every
 * plan. Both composer surfaces IMPORT this value as their initial state rather
 * than typing `false`, so the default cannot be changed in one place and left
 * behind in another.
 *
 * ⚠️ WHAT THIS CONSTANT IS **NOT**, SINCE 2026-08-29: the initial state of the
 * toggle on a BOOSTED deal. It used to be safe to read it that way, because the
 * column was a pure stamp of `Campaign.fulfilment` and a per-post `false` could
 * not un-boost anything. Now it can. The rule per campaign is:
 *
 *   NORMAL deal   no toggle at all — the boosted rail is unreachable and a
 *                 `true` is refused. This constant (`false`) is the whole story.
 *   BOOSTED deal  the toggle exists and its initial state is **boosted**, i.e.
 *                 the composer sends nothing (or `true`), never this constant.
 *                 The server resolves an absent choice with `?? true`.
 *
 * So a surface that types `PREMIUM_RAIL_OPT_IN_DEFAULT` as the boosted deal's
 * initial toggle state would opt every post OUT of the rail the deal is billed
 * $25/month to provide. Send `undefined` and let the server decide.
 *
 * {@link resolvePublishRouting} still silently downgrades an ineligible tier
 * or an unconfigured handoff Sheet. That is right for a stray stamp.
 */
/**
 * ⛳ WHAT GOES IN `ScheduledPost.premiumRail` AT CREATE — THE ONE DERIVATION.
 *
 * Every writer of that column calls THIS, so the API path
 * (`POST /api/posts`) and the Drive-watch worker path (`worker/index.ts`)
 * cannot drift. That drift is not hypothetical arithmetic: the column decides
 * both the DESTINATION and the CHARGE, so a post stamped one way by the route
 * and the other way by the worker is a post that is billed on one path and
 * delivered free on the other. Two copies of `boosted && (requested ?? true)`
 * kept in step by a source-scanning regex is exactly the "one number derived
 * twice" shape this repo keeps paying for; one exported function is the fix.
 *
 * @param campaignBoosted `Campaign.fulfilment === BOOSTED`, read fresh.
 * @param requested       the creator's choice, THREE-STATE. `undefined`/`null`
 *                        means "never chose" and follows the campaign. Comes
 *                        from the request body on the API path and from
 *                        `WatchFolder.premiumRail` on the worker path.
 *
 * Returns false for every NORMAL campaign, whatever was requested — the
 * asymmetry in `resolvePublishRouting`'s `campaignBoosted` docblock, enforced
 * a second time here so a stray `true` cannot be stamped and then re-read as
 * history by the freeze.
 */
export function stampPremiumRail(
  campaignBoosted: boolean,
  requested?: boolean | null,
): boolean {
  // ⛔ BOOSTED POSTING HAS ENDED (owner 2026-10-21): no writer may stamp a new
  // post onto the boosted rail. The API route and the Drive worker both call
  // this, so one `false` here closes both. Signature kept for its importers.
  void campaignBoosted;
  void requested;
  return false;
}

export const PREMIUM_RAIL_OPT_IN_DEFAULT = false;

/**
 * The tiers ELIGIBLE for the premium rail, as a list — for admin/reporting
 * surfaces and for building a DB `plan: { in: … }` filter. Derived from the
 * table above so it can never disagree with the predicate.
 *
 * ⚠️ As a RAW DB predicate this is only correct for tiers where the stored
 * column equals the effective plan. It is NOT correct for MAX (a lapsed trial
 * stores MAX but resolves to FREE). Filter in SQL to narrow, then re-check with
 * {@link isExternalHandoffPlan} on the resolved effective plan.
 */
export const EXTERNAL_HANDOFF_PLANS: readonly PlanTier[] = Object.freeze(
  PLAN_TIERS.filter((plan) => PLAN_PUBLISH_ROUTING[plan] === "EXTERNAL_HANDOFF"),
);
