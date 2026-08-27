/**
 * lib/editor/pool-eligibility.ts — WHO GETS INTO THE EDITOR POOL, AND HOW.
 *
 * THE SINGLE SOURCE OF TRUTH for the plan gate that used to be spelled
 * `plan: ULTRA` in five places. Owner spec Q12.1: "Stop getting it to only
 * Ultra and allow it for Pro and Max users."
 *
 * ═══ THE TRAP, AND WHY IT IS NOT WHAT IT LOOKS LIKE ════════════════════════
 * `pool-mint.ts` gates on the creator's plan, but it ALSO requires
 * `ultraScriptDroppedAt != null` — which is NULL on every non-ULTRA row (0 rows
 * in production have it set). So widening ONLY the plan gate ships a feature that
 * does absolutely nothing: the sweep still matches zero PRO/MAX rows.
 *
 * The obvious fix — drop the `ultraScriptDroppedAt` requirement for PRO/MAX so
 * their planner rows get swept — IS WRONG, for three independent reasons, and
 * this file exists to record them so nobody "fixes" it later:
 *
 *   1. ⛔ IT CONTRADICTS Q12.5. "Make this a separate page where creators have to
 *      drag in their videos like ingredients... It should not be a part of the
 *      post planner." A planner-row sweep is precisely the planner coupling the
 *      owner reversed his own earlier decision to avoid.
 *   2. ⛔ IT WOULD GIVE AWAY THE WORK FOR FREE. The billing rule is 4 credits
 *      charged AT REQUEST SUBMISSION. A cron that mints pool tasks from planner
 *      rows charges nobody — there is no submission to hang the debit on. Every
 *      swept row would be an uncharged edit.
 *   3. ⛔ ITS BLAST RADIUS IS ENORMOUS. The remaining predicates are only
 *      `videoId: null`, `creativePhase: NOT_STARTED`, `editTask: null`. Against
 *      production's 4,462 ScheduledPost rows and 140 PRO/MAX users, the first
 *      sweep after deploy would mint thousands of uncharged pool tasks and fan a
 *      notification out to every editor for each one.
 *
 * ═══ SO HOW DO PRO/MAX ACTUALLY GET IN? VIA `EditRequest`. ═════════════════
 * PRO/MAX enter the pool through an EXPLICIT, CHARGED, creator-initiated
 * `EditRequest` (lib/editor/requests.ts) — the entity Q12.5 requires, submitted
 * from the standalone page, charged 4 credits, and claimed with the same CAS.
 * Both halves of the trap therefore DO change together, just not in the shape the
 * predicate hints at:
 *
 *   - the PLAN gate widens: PRO + MAX + ULTRA may now reach the pool
 *     (`EDIT_REQUEST_ELIGIBLE_PLANS`), where before only ULTRA could; and
 *   - the PROVENANCE requirement generalises: pool entry now requires DELIBERATE
 *     provenance, of which `ultraScriptDroppedAt` is the ULTRA form and an
 *     `EditRequest` row is the PRO/MAX form.
 *
 * Widening the ULTRA sweep's own predicate is therefore deliberately NOT done.
 * `ultraPlannerMintWhere` below keeps the ULTRA planner path byte-for-byte
 * equivalent to its previous behaviour, and says so.
 *
 * ⚠️ FLAGGED FOR THE OWNER: if the intent really was "PRO/MAX planner rows should
 * auto-enter the pool too", that is a DIFFERENT feature from Q12.5's request page,
 * it needs a charge point, and it needs an explicit opt-in marker per row. It was
 * not built. See the unit report.
 */
import type { Prisma } from "@prisma/client";
import { MANAGED_CREATOR_WHERE } from "@/lib/va/managed-creator";
import { EDIT_REQUEST_ELIGIBLE_PLANS } from "@/lib/editor/requests";

export { EDIT_REQUEST_ELIGIBLE_PLANS };

/**
 * ═══ THE COMPLETE GATE-SITE MAP ════════════════════════════════════════════
 * Every site that decides pool entry or swallows pool output, and what this unit
 * did about each. Completeness matters here: the recon found that changing only
 * the first one produces a feature that compiles, ships, and does nothing.
 *
 * ── A. GATES THAT DECIDE WHETHER WORK ENTERS THE POOL ──────────────────────
 * A1 `pool-mint.ts` plan gate — `user: { plan: ULTRA_MANAGED_PLAN }`
 *    → NOW `ultraPlannerMintWhere()` (this file). ULTRA-only BY DESIGN; the
 *      widened population reaches the pool via EditRequest. Documented above.
 * A2 `pool-mint.ts` `ultraScriptDroppedAt: { not: null }` — THE HIDDEN GATE
 *    → NOW in `ultraPlannerMintWhere()` alongside A1, so the two can never be
 *      changed independently again (which is how the trap was set). Deliberately
 *      still required for the ULTRA planner path.
 * A3 `pool-mint.ts` `videoId: null` + `creativePhase: "NOT_STARTED"`
 *    → unchanged, and folded into the same predicate. EditRequest has no planner
 *      row so neither term applies to the PRO/MAX path.
 * A4 `pool.ts` brand-null fail-close (`reason: "no-brand"`)
 *    → NOT relaxed, and it did not need to be. Its concern was that most PRO/MAX
 *      creators post own content with a brand-null campaign and would be silently
 *      refused a task. `EditRequest.brandId` is nullable and a brand-null request
 *      is claimable by GLOBAL editors (lib/editor/scope.ts), so the marketplace
 *      serves brand-null creators WITHOUT weakening EditTask's org-phantom guard.
 * A5 `raw-footage-signal.ts` → inherits A1+A2+A3 via `mintOpenUltraRowsForCreator`.
 *    Now inherits the shared predicate; nothing separate to change.
 *
 * ── B. DOWNSTREAM SITES THAT WOULD SWALLOW A WIDENED POOL'S OUTPUT ─────────
 * B1 `lib/va/approval-queue.ts` ULTRA-only VA approval queue
 *    → CORRECTLY left ULTRA-only. `submitEditTask` drives an ULTRA post to
 *      FEEDBACK so it reaches the VA queue; a PRO/MAX request must NOT go to a VA
 *      at all, because Q12.6's return path is "the CREATOR clicks Add to Post
 *      Planner". `deliverEditRequest` therefore terminates at the creator, with a
 *      creator-facing notification (which did not previously exist anywhere).
 * B2 `lib/drive/ready-import.ts` `ultraScriptDroppedAt: { not: null }`
 *    → CORRECTLY left ULTRA-only. That is the ULTRA Drive READY-folder importer;
 *      a PRO/MAX edit is delivered via `EditRequest.deliveredAssetPath`, not by
 *      dropping a file in an ULTRA creator's Drive folder.
 * B3 `lib/drive/ready-attach.ts` → inherits B2's scope. Same reasoning.
 * B4 `pool-mint.ts` `if (brandId)` before `notifyPoolEditors` — a brand-null task
 *      notifies NOBODY.
 *    → the EditRequest fan-out (`editorsInScopeForRequest`) has NO such hole: a
 *      brand-null request notifies every GLOBAL editor. The EditTask hole is
 *      pre-existing and ULTRA-only; left alone rather than changed in a unit that
 *      does not own that flow.
 * B5 `lib/editor/stale-nudge.ts` `brandId: { not: null }` — brand-null tasks are
 *      excluded from the unclaimed-pool admin alert.
 *    → EditRequest is not monitored by that alert at all; it is governed by the
 *      Q14 sweep, which CANCELS AND REFUNDS a stale request rather than merely
 *      alerting. ⚠️ Gap flagged in the unit report: there is no admin alert for a
 *      marketplace pool that is silently draining to timeouts.
 *
 * ── C/D. ORG-ROLE AND ADMIN SITES ─────────────────────────────────────────
 * The C sites (requireEditor, middleware confinement, the editor layout guard)
 * are role gates, not plan gates, and keep working unchanged — a global editor
 * holds a real seat in the platform org, so every one of them resolves normally.
 * The D sites are ULTRA admin-provisioning surfaces for `EditorAssignment`, a
 * different subsystem this unit does not touch.
 */
export const POOL_GATE_SITES = Object.freeze({
  A1: "lib/editor/pool-eligibility.ts ultraPlannerMintWhere (was pool-mint.ts plan gate)",
  A2: "lib/editor/pool-eligibility.ts ultraPlannerMintWhere (was pool-mint.ts ultraScriptDroppedAt)",
  A3: "lib/editor/pool-eligibility.ts ultraPlannerMintWhere (videoId + creativePhase)",
  A4: "lib/editor/pool.ts mintEditTask brand-null fail-close (unchanged; EditRequest covers brand-null)",
  A5: "lib/editor/raw-footage-signal.ts (inherits the shared predicate)",
  B1: "lib/va/approval-queue.ts (roster-only by design; PRO/MAX terminate at the creator)",
  B2: "lib/drive/ready-import.ts (roster-only by design; PRO/MAX deliver via deliveredAssetPath)",
  B3: "lib/drive/ready-attach.ts (inherits B2)",
  B4: "lib/editor/pool-mint.ts notifyPoolEditors brand-null hole (pre-existing; EditRequest fan-out has none)",
  B5: "lib/editor/stale-nudge.ts brand-null alert exclusion (EditRequest uses the Q14 sweep instead)",
  // ── E. THE CREATOR-FACING DOORS INTO THE POOL (added 2026-08-27) ─────────
  // Owner: *"on v2 though it doesnt matter if you have an assigned editor vs
  // not, you as the creator should be able to submit videos to either your
  // assigned editor or to Ripple editors"*. Before this, the pool was reachable
  // only from the slideout's own request panel; these are the surfaces that now
  // also offer it, and every one of them resolves `isPoolEligiblePlan` through
  // `canUseEditing` rather than asking a plan question of its own.
  E1: "lib/editor/editing-access.ts canUseEditing — THE single eligibility predicate (assignment OR pool-eligible plan)",
  E2: "lib/editor/editing-page-access.ts resolveEditingPageAccess `visible` — the /editing page's pool arm",
  E3: "app/api/posts/[id]/route.ts HAND_OFF `RIPPLE_POOL_TARGET` — routes a pool send onto createEditRequest, where the 4 credits are charged",
  E4: "components/posts/SendClipsToEditorButton.tsx — 'Ripple editors' as a destination in the shared picker",
  // ⛔ AND THE ONE THAT DELIBERATELY DID NOT WIDEN.
  E5: "components/posts/composer/BatchSendToEditorPanel.tsx — org rail ONLY: batch HAND_OFF is free and has no pool charge point",
} as const);

/**
 * THE ULTRA PLANNER MINT PREDICATE — A1 + A2 + A3 in ONE place.
 *
 * Behaviourally IDENTICAL to the predicate that was inline in `pool-mint.ts`.
 * The change is structural: the plan gate and the `ultraScriptDroppedAt`
 * provenance requirement now live in the same function, so they cannot be changed
 * one without the other. That coupling is the actual fix for the trap — the two
 * halves were separated by five lines and a reader could plausibly widen one.
 *
 * `creatorUserId` narrows the sweep to one creator (the RAW-arrival path); omit it
 * for the global sweep.
 */
export function ultraPlannerMintWhere(
  creatorUserId?: string,
): Prisma.ScheduledPostWhereInput {
  return {
    // A2 — THE HIDDEN GATE. ULTRA script-drop provenance. Still REQUIRED, and
    // required TOGETHER with the plan gate below: this is the deliberate-intent
    // marker for the ULTRA planner path, and the PRO/MAX equivalent is an
    // EditRequest row, not a planner column. Read this file's header before
    // touching either line.
    ultraScriptDroppedAt: { not: null },
    // A3 — no finished video yet, and the creative work has not started.
    videoId: null,
    creativePhase: "NOT_STARTED",
    editTask: { is: null },
    // A1 — the MEMBERSHIP gate, formerly a plan gate (spec Q17 deleted ULTRA;
    // see lib/va/managed-creator.ts). This is a script row minted by the staff
    // script drop, so the creator it belongs to is by definition on the roster.
    //
    // ⚠️ DO NOT "WIDEN" THIS TO PRO/MAX. It is deliberately NOT the entitlement
    // question. And note that a plan predicate could not be written here safely
    // anyway: this is a RAW DB `where`, and the stored column is not the
    // effective plan — 135 of production's 140 MAX rows are trial-created, and a
    // lapsed trial still STORES `MAX` while resolving to FREE. Anything that
    // genuinely needs the plan must resolve it in JS; see
    // `poolEligibleCreatorPreFilter` in lib/editor/requests.ts.
    user: MANAGED_CREATOR_WHERE,
    ...(creatorUserId ? { userId: creatorUserId } : {}),
  };
}

/**
 * Does this EFFECTIVE plan get access to the editing marketplace at all?
 *
 * PRO + MAX + ULTRA; never LITE (owner: "Do not include LITE"), never FREE or
 * ADMIN. Re-exported from lib/editor/requests.ts so there is exactly ONE list.
 */
export function isPoolEligiblePlan(plan: string | null | undefined): boolean {
  if (!plan) return false;
  return (EDIT_REQUEST_ELIGIBLE_PLANS as readonly string[]).includes(plan);
}
