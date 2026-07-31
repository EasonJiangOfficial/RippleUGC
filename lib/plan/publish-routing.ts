/**
 * lib/plan/publish-routing.ts — DOES THIS PLAN AUTO-PUBLISH, OR HAND OFF?
 *
 * ⚠️ THIS MODULE IS CURRENTLY INERT. Nothing in production calls it. It exists
 * so that the Sheet-destination unit CONSUMES a tier predicate rather than
 * re-deriving a plan check at each of the 14 interception points the
 * current-state map enumerated. Defining it once, now, is the whole point: a
 * routing rule spelled out inline at fourteen call sites is a rule that will
 * drift at one of them, and the failure mode of drifting THIS rule is a PRO/MAX
 * post that was meant for staff handoff silently publishing itself to the
 * platforms.
 *
 * ═══ THE OWNER SPEC (Q4, verbatim) ═════════════════════════════════════════
 *   "sheet replaces autoposting for pro and max plan
 *    for lite it uses postforme still"
 *
 * So: PRO and MAX hand off; LITE keeps the existing Post-for-Me auto-publish
 * pipeline. Both paths stay alive and must be maintained in parallel — the
 * publish pipeline is NOT retired.
 *
 * ═══ THE TIERS THE OWNER DID NOT NAME ══════════════════════════════════════
 * Q4 names exactly three tiers. Two more exist and each needs an answer, so
 * each is decided explicitly below rather than left to a `default:` branch —
 * a default is how an unnamed tier silently inherits the wrong behaviour.
 *
 *   FREE  → AUTO_PUBLISH. FREE is not in the V2 lineup; it is the lapsed-trial /
 *           coaching-account state. Routing it to a STAFF fulfilment queue would
 *           commit Ripple staff to posting for non-paying users — the one
 *           direction that is expensive and irreversible. Preserves today's
 *           behaviour.
 *
 *   ADMIN → AUTO_PUBLISH. Staff accounts must keep an end-to-end testable
 *           publish path; routing operator posts into the staff handoff queue
 *           would obstruct support and pollute the queue with test rows.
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
 * `AUTO_PUBLISH`     — the existing Post-for-Me / provider-adapter pipeline
 *                      publishes it automatically at its scheduled time.
 * `EXTERNAL_HANDOFF` — the post is handed to an external, staff-operated
 *                      destination and a human publishes it. Ripple's own
 *                      publish pipeline MUST NOT pick it up.
 *
 * Deliberately named for the BEHAVIOUR, not for the Google Sheet. The Sheet is
 * one implementation of the handoff destination (spec Q9) and the tier rule
 * must not have to change if that destination ever does.
 */
export type PublishRouting = "AUTO_PUBLISH" | "EXTERNAL_HANDOFF";

/**
 * The complete tier → routing table. A `Record<PlanTier, …>` on purpose: adding
 * a tier to the Plan enum without deciding its routing is a compile error, not
 * a silent fall-through to auto-publish.
 */
export const PLAN_PUBLISH_ROUTING: Readonly<Record<PlanTier, PublishRouting>> =
  Object.freeze({
    // Not a V2 tier — lapsed trials and coaching accounts. Unchanged behaviour.
    FREE: "AUTO_PUBLISH",
    // Spec Q4, verbatim: "for lite it uses postforme still".
    LITE: "AUTO_PUBLISH",
    // Spec Q4: "sheet replaces autoposting for pro and max plan".
    PRO: "EXTERNAL_HANDOFF",
    MAX: "EXTERNAL_HANDOFF",
    // Operator accounts keep a testable end-to-end publish path.
    ADMIN: "AUTO_PUBLISH",
  });

/**
 * THE Q4 PREDICATE. Pass an EFFECTIVE plan (see the module header).
 *
 * @example
 *   const plan = effectivePlan(user);
 *   if (isExternalHandoffPlan(plan)) {
 *     // persist a sweep-excluded destination marker, then write the Sheet row
 *   }
 */
export function publishRoutingForPlan(plan: PrismaPlan): PublishRouting {
  return PLAN_PUBLISH_ROUTING[planTierFromDb(plan)];
}

/**
 * Convenience form of {@link publishRoutingForPlan} for the common branch.
 *
 * ⚠️ A `true` here is NOT sufficient on its own. The scheduling refactor found
 * that `resolvePublishDestination` is invisible to every recovery sweep: a post
 * routed away from auto-publish will be dragged back onto the publish queue by
 * `recoverOverdueScheduledPosts` within a minute unless its destination is
 * PERSISTED and every sweep predicate excludes it. This predicate answers
 * "should it hand off?"; it does not and cannot answer "is it safe from the
 * sweeps?". That remains the Sheet unit's responsibility.
 */
export function isExternalHandoffPlan(plan: PrismaPlan): boolean {
  return publishRoutingForPlan(plan) === "EXTERNAL_HANDOFF";
}

/**
 * The tiers that hand off, as a list — for admin/reporting surfaces and for
 * building a DB `plan: { in: … }` filter. Derived from the table above so it can
 * never disagree with the predicate.
 *
 * ⚠️ As a RAW DB predicate this is only correct for tiers where the stored
 * column equals the effective plan. It is NOT correct for MAX (a lapsed trial
 * stores MAX but resolves to FREE). Filter in SQL to narrow, then re-check with
 * {@link isExternalHandoffPlan} on the resolved effective plan.
 */
export const EXTERNAL_HANDOFF_PLANS: readonly PlanTier[] = Object.freeze(
  PLAN_TIERS.filter((plan) => PLAN_PUBLISH_ROUTING[plan] === "EXTERNAL_HANDOFF"),
);
