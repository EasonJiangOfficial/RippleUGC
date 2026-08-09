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
 *   "Is the editing UI in this creator's flow?" → `isEditingSurfaceHiddenForPlan`
 *                                                 (here). LITE only.
 *
 * They give DIFFERENT answers for FREE and for a lapsed trial, and that
 * difference is the whole point of this file.
 *
 * ═══ THE OWNER'S INSTRUCTION (2026-08-08) ══════════════════════════════════
 *   *"youre going to have to change the plan flow in auto posting to not include
 *     the auto editing part for lite plan user"*
 *
 * Before this, LITE walked onto the composer's `assets` step and the planner
 * slideout offered "Send this to an editor", and both rendered a
 * `PLAN_NOT_ELIGIBLE` refusal. A screen whose only possible action is Continue
 * is a dead step: it lengthens the progress indicator for the tier least likely
 * to tolerate it, and it advertises a feature by refusing it.
 *
 * ═══ WHY ONLY LITE, AND WHY FREE KEEPS THE REFUSAL ═════════════════════════
 * This is the question the next reader will ask, so it is answered here:
 *
 *   LITE   — a SOLD tier that structurally does not have editing. It holds zero
 *            credits and is outside the credit system entirely
 *            (lib/credits/plans.ts). Nothing a LITE creator can do inside the
 *            product makes the feature appear; the only path is a plan change,
 *            which happens on the pricing surfaces, not mid-flow. So there is
 *            nothing to explain in place, and the honest presentation is
 *            ABSENCE.
 *   FREE   — NOT a purchasable tier at all (spec Q17). It is the terminal state
 *   and a    a LAPSED TRIAL or a lapsed subscription resolves to. Such a creator
 *   lapsed   HAD editing yesterday, and their stored plan is still MAX. The
 *   trial    refusal panel is the only thing that tells them why it stopped and
 *            what restores it — omitting the surface would make a feature they
 *            were using vanish with no explanation, which is a support ticket.
 *   ADMIN,  — eligible; the surface is present and live.
 *   PRO,
 *   MAX
 *
 * ═══ WHY NOT AN UPSELL FOR LITE ════════════════════════════════════════════
 * A considered alternative was to keep the step and make it an upgrade pitch.
 * Rejected: the owner's instruction is omission, verbatim ("not include"), and a
 * mandatory upsell screen in the middle of a flow a creator is already paying
 * for is exactly the friction the composer's "one decision per screen" rule
 * exists to remove. The upgrade path belongs on the pricing surfaces.
 *
 * ⚠️ THIS IS PRESENTATION, NEVER ENFORCEMENT. Hiding a surface is not a gate.
 * `POST /api/editing/requests` re-checks `isEditRequestEligiblePlan` against the
 * EFFECTIVE plan on every submit, so a stale client, a deep link or a
 * hand-crafted request still gets a 403. If this file ever became the only thing
 * standing between LITE and an edit request, that would be the bug.
 */

/**
 * The tiers whose editing UI is OMITTED rather than refused.
 *
 * A list, not `plan === "LITE"`, so the decision is greppable and so a second
 * sold-but-editing-free tier is a one-line change next to the reasoning. A
 * `readonly string[]` comparison rather than a `Record<PlanTier, boolean>`
 * because the input is deliberately widened to `string` — see the predicate.
 */
export const EDITING_SURFACE_HIDDEN_PLANS = ["LITE"] as const;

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
