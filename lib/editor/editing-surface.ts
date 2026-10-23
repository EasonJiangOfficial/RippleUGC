/**
 * lib/editor/editing-surface.ts — IS THE EDITING UI EVEN *PRESENT* FOR THIS TIER?
 *
 * A LEAF module: no Prisma, no `next/*`, no imports at all beyond a type. It
 * exists because both a client component (the planner slideout's editing
 * section) and the composer's step machine need this answer, and neither can
 * import `lib/editor/requests.ts` — that module pulls the Prisma client. Same
 * shape and same reason as `lib/editor/windows.ts`. `requests.ts` re-exports it,
 * so the eligibility rules stay discoverable in one place.
 *
 * ═══ TWO DIFFERENT QUESTIONS, AND CONFLATING THEM IS THE BUG THIS PREVENTS ══
 *
 *   "MAY this creator raise an edit request?"   → `isEditRequestEligiblePlan`
 *                                                 (lib/editor/requests.ts).
 *                                                 THE AUTHORITY. PRO/MAX/ADMIN.
 *   "Is the editing UI ABSENT from this            → `isEditingSurfaceHiddenForPlan`
 *    creator's flow entirely?"                       (here). NO TIER, since
 *                                                    2026-08-15.
 *
 * Keeping the two questions apart is still the point of this file: the answers
 * are now different for EVERY ineligible tier — may-not-send is `true` for LITE,
 * FREE and a lapsed trial, while is-the-UI-gone is `false` for all of them.
 *
 * ═══ ⚠️ THE RULING THAT GOVERNS NOW (owner, 2026-08-15) ════════════════════
 *   *"make sure lite auto-editing in any of the flows is greyed out and shows
 *     that they need to upgrade and allows them to skip it"*
 *
 * PRESENT BUT DISABLED, with the reason on screen and an upgrade action — and
 * always skippable. `EDITING_SURFACE_HIDDEN_PLANS` is therefore EMPTY: no tier
 * is hidden, so LITE now falls through to the same `PLAN_NOT_ELIGIBLE` refusal
 * path FREE and a lapsed trial already got.
 *
 * ═══ SUPERSEDED: THE OWNER'S INSTRUCTION OF 2026-08-08 ═════════════════════
 * Kept, not deleted, because it is why the code looked the way it did — and
 * because the argument was coherent; it lost on product grounds, not on logic.
 *
 *   *"youre going to have to change the plan flow in auto posting to not include
 *     the auto editing part for lite plan user"*
 *
 *   > Before this, LITE walked onto the composer's `assets` step and the planner
 *   > slideout offered "Send this to an editor", and both rendered a
 *   > `PLAN_NOT_ELIGIBLE` refusal. A screen whose only possible action is
 *   > Continue is a dead step: it lengthens the progress indicator for the tier
 *   > least likely to tolerate it, and it advertises a feature by refusing it.
 *   >
 *   > LITE — a SOLD tier that structurally does not have editing… nothing a LITE
 *   > creator can do inside the product makes the feature appear… so there is
 *   > nothing to explain in place, and the honest presentation is ABSENCE.
 *   >
 *   > [on the rejected alternative] a mandatory upsell screen in the middle of a
 *   > flow a creator is already paying for is exactly the friction the
 *   > composer's "one decision per screen" rule exists to remove.
 *
 * The 2026-08-15 ruling reverses that conclusion: a control that vanishes tells
 * a creator nothing, and the upgrade path has to be reachable from the flow the
 * creator is actually in. What DID survive intact is the reasoning for FREE and
 * lapsed trials below — LITE simply joins them.
 *
 * ═══ WHAT EACH TIER SEES NOW ═══════════════════════════════════════════════
 *   LITE   — surface PRESENT, control DISABLED and unchecked, reason stated in
 *            plain words (editing costs credits; this plan holds none —
 *            lib/credits/plans.ts deliberately has no LITE allotment), upgrade
 *            action rendered, and every flow still completable by skipping it.
 *   FREE   — NOT a purchasable tier at all (spec Q17). It is the terminal state
 *   and a    a LAPSED TRIAL or a lapsed subscription resolves to. Such a creator
 *   lapsed   HAD editing yesterday, and their stored plan is still MAX. The
 *   trial    refusal panel is the only thing that tells them why it stopped and
 *            what restores it.
 *   ADMIN,  — eligible; the surface is present and live.
 *   PRO,
 *   MAX
 *
 * ⚠️ THE ENTITLEMENT DID NOT MOVE, ONLY THE PRESENTATION. LITE still may not
 * raise an edit request: `isEditRequestEligiblePlan` (PRO/MAX/ADMIN) is
 * untouched and `POST /api/editing/requests` still answers a LITE creator 403.
 *
 * ⚠️ THIS IS PRESENTATION, NEVER ENFORCEMENT. Hiding a surface is not a gate.
 * `POST /api/editing/requests` re-checks `isEditRequestEligiblePlan` against the
 * EFFECTIVE plan on every submit, so a stale client, a deep link or a
 * hand-crafted request still gets a 403. If this file ever became the only thing
 * standing between LITE and an edit request, that would be the bug.
 */

/**
 * The tiers whose editing UI is OMITTED rather than refused. **EMPTY since
 * 2026-08-15** — see the ruling in the module docblock. No tier is hidden; every
 * tier that cannot edit is REFUSED in place, with a reason and an upgrade action.
 *
 * ⚠️ EMPTIED RATHER THAN DELETED, DELIBERATELY. The predicate has three callers
 * and the concept is still real: if a future sold tier genuinely must not see
 * the editing surface at all, that is one string in this array next to the
 * reasoning, not a new guard invented in three components. Removing the module
 * would delete the reasoning with it.
 *
 * A `readonly string[]` comparison rather than a `Record<PlanTier, boolean>`
 * because the input is deliberately widened to `string` — see the predicate.
 */
export const EDITING_SURFACE_HIDDEN_PLANS = [] as const;

/**
 * `never` while the list above is empty, and that is correct: there is no such
 * plan today. It is only ever consumed as a re-export
 * (lib/editor/requests.ts), and the predicate compares against
 * `readonly string[]`, so nothing narrows to it.
 */
export type EditingSurfaceHiddenPlan =
  (typeof EDITING_SURFACE_HIDDEN_PLANS)[number];

/**
 * Should the editing UI be ABSENT for this plan? Pass an **EFFECTIVE** plan.
 *
 * Accepts a bare `string` (and null/undefined) because two of its three callers
 * are handed the plan off a JSON wire — `EditRequestGateDto.plan` is typed
 * `string`, and a client component cannot import the Prisma enum without
 * dragging the client into the bundle. An unknown or missing value answers
 * `false`, i.e. SHOW the surface: the fail-safe direction, since the surface
 * itself refuses politely and the server refuses authoritatively, whereas a
 * wrong `true` would silently delete a paying creator's feature.
 */
export function isEditingSurfaceHiddenForPlan(
  plan: string | null | undefined,
): boolean {
  if (!plan) return false;
  return (EDITING_SURFACE_HIDDEN_PLANS as readonly string[]).includes(plan);
}
