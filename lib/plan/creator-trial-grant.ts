/**
 * First-creator-enable MAX-trial grant decision (pure).
 *
 * WHY THIS EXISTS
 * ───────────────
 * A brand-side human who enables the creator facet (POST /api/user/enable-creator)
 * shares ONE User row with their brand identity. Before this, enabling the
 * creator account changed nothing about plan/trial — so a brand-first user whose
 * registration trial already lapsed (or who downgraded to FREE) landed on a
 * FREE-tier creator surface. Owner directive #77: their NEW creator account
 * should start on the MAX trial, exactly like a fresh creator registration.
 *
 * ⚠️ THE GRANT WRITES `trialEndsAt = now + TRIAL_DURATION_MS`, AND THAT IS NOT
 * A DEADLINE. Since the owner ruling of 2026-08-15 the trial is
 * `TRIAL_FREE_POSTS` posted videos with no clock, and `trialEndsAt` is only the
 * MARKER that an account HAS a trial. What actually makes this grant a FRESH
 * five is `creatorTrialGrantedAt`, which the same write stamps: the budget is a
 * count of settled posts created at or after that instant, so the grantee's
 * pre-grant history does not spend the new trial. See lib/trial-gate.ts.
 *
 * THE RULE (grant iff ALL hold)
 *   - `creatorTrialGrantedAt == null` — ONE-SHOT. The grant has never fired on
 *     this row, so toggling the facet off (DELETE) and back on (POST) can never
 *     re-arm it.
 *   - `effectivePlan(user) === "FREE"` — the user's CURRENT effective access is
 *     below every paid tier. Keying off EFFECTIVE plan (not the stored `plan`)
 *     is deliberate:
 *       · an ACTIVE trial resolves to MAX          → no-op (nothing to grant),
 *       · a stored `plan === "MAX"` still on trial  → MAX → no-op,
 *       · a lapsed-trial stored-MAX user whose trial expired + no decision
 *         resolves to FREE via needsTrialDecision   → GRANT (the gap case),
 *       · ADMIN                                     → no-op,
 *       · PRO (paying subscriber)                   → no-op (see below).
 *
 * PRO IS A DELIBERATE NO-OP (owner sign-off pending — see PR CONCERNS). A paying
 * PRO subscriber resolves to effectivePlan "PRO", so this helper returns
 * `grant: false` for them: we never disturb their paid state. (Granting MAX
 * would also let them create MAX-tier campaigns that, at trial end, exceed the
 * PRO cap and force a /reconcile — actively harming a paying customer.)
 *
 * WHAT THE CALLER WRITES ON A GRANT
 * ─────────────────────────────────
 * ONLY `trialEndsAt = now + TRIAL_DURATION_MS` and `creatorTrialGrantedAt = now`.
 * It must NOT write `plan` or `trialDecisionMade`:
 *   - Writing `plan = "MAX"` would strand a downgraded-FREE user (who has
 *     `trialDecisionMade = true`) on MAX FOREVER after the trial expires, because
 *     effectivePlan short-circuits the downgrade once a decision was made.
 *   - Setting only `trialEndsAt` makes effectivePlan resolve to MAX for the
 *     trial window and then cleanly revert (to FREE, or to the pricing-decision
 *     gate) when it expires — in every grant case.
 *
 * Pure + dependency-light so the not-yet-built #60 creator-signup-with-existing
 * -email bridge can reuse the SAME decision. Only `effectivePlan` (pure) and the
 * `TRIAL_DURATION_MS` constant are pulled in; no DB, no network, no clock beyond
 * the injectable `now`.
 */
import { effectivePlan, type EffectivePlanUser } from "@/lib/plan";
import { TRIAL_DURATION_MS } from "@/lib/stripe";

/** Everything the grant decision needs: the effective-plan inputs + the marker. */
export interface CreatorTrialGrantUser extends EffectivePlanUser {
  /** One-shot marker — non-null means the creator trial was already granted. */
  creatorTrialGrantedAt: Date | null;
}

export type CreatorTrialGrantDecision =
  | {
      readonly grant: true;
      /** The `trialEndsAt` the caller must write (now + TRIAL_DURATION_MS). */
      readonly trialEndsAt: Date;
      readonly reason: "granted-free-to-max-trial";
    }
  | {
      readonly grant: false;
      /**
       * Why no grant fired — for observability / tests. `already-granted` (the
       * one-shot marker was set) or `effective-plan-<PLAN>` (already MAX-or-
       * better, or a paying PRO).
       */
      readonly reason:
        | "already-granted"
        | "effective-plan-LITE"
        | "effective-plan-PRO"
        | "effective-plan-MAX"
        | "effective-plan-ADMIN";
    };

/**
 * Decide whether enabling the creator facet should grant a fresh 7-day MAX
 * trial. Pure: does not read the DB or the wall clock (inject `now` in tests).
 */
export function decideCreatorTrialGrant(
  user: CreatorTrialGrantUser,
  now: Date = new Date(),
): CreatorTrialGrantDecision {
  // ONE-SHOT: the grant has already fired on this row — never re-arm it.
  if (user.creatorTrialGrantedAt != null) {
    return { grant: false, reason: "already-granted" };
  }

  const plan = effectivePlan(user);
  // Already MAX-or-better (active trial, stored MAX, ADMIN) → nothing to
  // grant. PRO is a paying subscriber → deliberate no-op (do not disturb paid
  // state). Only a genuinely FREE effective plan gets the fresh trial.
  switch (plan) {
    case "MAX":
      return { grant: false, reason: "effective-plan-MAX" };
    case "ADMIN":
      return { grant: false, reason: "effective-plan-ADMIN" };
    case "PRO":
      return { grant: false, reason: "effective-plan-PRO" };
    // LITE (Ripple V2) is a PAID entry tier, so it behaves like PRO here: a
    // paying user must never be handed a fresh free MAX trial. Added to keep
    // this switch EXHAUSTIVE — without a case, adding LITE to the Plan union
    // silently turned this function into one that can fall through and return
    // undefined (TS2366), which would have read as "grant the trial".
    case "LITE":
      return { grant: false, reason: "effective-plan-LITE" };
    case "FREE":
      return {
        grant: true,
        trialEndsAt: new Date(now.getTime() + TRIAL_DURATION_MS),
        reason: "granted-free-to-max-trial",
      };
  }
}
