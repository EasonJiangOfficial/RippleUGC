/**
 * lib/editor/creator-session.ts — ONE session→plan resolution for every
 * creator-facing edit-request route.
 *
 * Imports `lib/plan.ts` (next-auth, next/server), so this module is
 * ROUTE-ONLY. Nothing under `lib/editor/` that the worker touches may import
 * it — that is exactly why `lib/editor/requests.ts` takes an already-resolved
 * plan as an argument instead of reading `User.plan` itself.
 *
 * ⚠️ IT RESOLVES THE **EFFECTIVE** PLAN, NEVER THE STORED COLUMN.
 * lib/editor/requests.ts spells out why this is the whole ballgame: 135 of 139
 * production MAX users are trial-created, and a lapsed trial keeps a stored
 * plan of `MAX` while `effectivePlan` collapses it to `FREE`. A route that
 * gated on `user.plan` would hand the marketplace — and a 4-credit debit path —
 * to every expired trial.
 */
import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireSession } from "@/lib/session";
import { EFFECTIVE_PLAN_SELECT, effectiveCreatorPlan } from "@/lib/plan";
import { isCreditMeteredUser } from "@/lib/credits/plans";
import { isCommunityWoundDown } from "@/lib/credits/effective-plan";
import { isTrialFunded } from "@/lib/trial-gate";
import type { Plan } from "@prisma/client";

export type CreatorPlanSession =
  | {
      userId: string;
      plan: Plan;
      /**
       * Is this ACCOUNT credit-metered right now? See `isCreditMeteredUser`
       * (lib/credits/plans.ts).
       *
       * ⚠️ RESOLVED HERE, NOT BY EACH ROUTE, and the reason is the free trial.
       * A trialing creator resolves to MAX — a metered tier — but is outside
       * the credit system entirely (owner, 2026-08-13). Every route that used
       * to ask `isCreditMeteredPlan(plan)` would therefore have had to
       * re-select the trial columns and re-derive the rule, and the credit
       * balance/packs/top-up routes are exactly the surfaces where getting it
       * wrong shows a trialing creator a balance, a pack list, or a "your plan
       * doesn't use credits" 403 that contradicts what they can actually do.
       * This function already loads `EFFECTIVE_PLAN_SELECT`, which carries
       * `trialEndsAt` and `stripeSubscriptionId`, so the answer is free here
       * and derived once.
       */
      creditMetered: boolean;
      /**
       * Is Ripple's free trial paying for this account right now?
       * `isTrialFunded` (lib/trial-gate.ts).
       *
       * ⚠️ DELIBERATELY SEPARATE FROM `creditMetered`, NOT DERIVABLE FROM IT.
       * `creditMetered` is false for a trial AND for LITE/FREE, so it cannot
       * tell those two apart — and they must not receive the same answer. The
       * owner ruled on 2026-08-31: *"don't allow them to buy credits on trial.
       * If they try to, tell them to upgrade to one of the plans"*. That is a
       * TRIAL-specific message, and a LITE user is not on a trial.
       *
       * ⚠️ AND IT SURVIVES THE TRIAL GAINING CREDITS. The same 2026-08-31
       * ruling funds the trial with {@link TRIAL_CREDIT_GRANT}
       * (lib/credits/trial-grant.ts). If that ever makes a trialing account
       * read as metered, `creditMetered` flips to true and the top-up route
       * would START SELLING to the exact cohort the owner just excluded. This
       * flag does not move with it.
       */
      trialFunded: boolean;
      error: null;
    }
  | {
      userId: null;
      plan: null;
      creditMetered: false;
      trialFunded: false;
      error: NextResponse;
    };

/** Resolve the acting creator and their EFFECTIVE plan, or an error response. */
export async function requireCreatorWithPlan(): Promise<CreatorPlanSession> {
  const { userId, error } = await requireSession();
  if (error)
    return { userId: null, plan: null, creditMetered: false, trialFunded: false, error };

  const user = await prisma.user.findUnique({
    where: { id: userId! },
    select: { ...EFFECTIVE_PLAN_SELECT, adminRole: true },
  });
  if (!user) {
    return {
      userId: null,
      plan: null,
      creditMetered: false,
      trialFunded: false,
      error: NextResponse.json({ error: "Unauthorized" }, { status: 401 }),
    };
  }

  /**
   * ⛳ THE CATALYST WIND-DOWN REACHES EDITING TOO (2026-09-06).
   *
   * This is the SINGLE chokepoint every editing entrypoint resolves through —
   * `POST /api/editing/requests`, `.../upload-url`, `.../posts/[id]/edit-request`
   * all arrive here via `requireCreatorWithPlan`. It called the arity-1
   * `effectivePlan`, so a wound-down Creator Catalyst member still resolved as
   * MAX and `isEditRequestEligiblePlan` still granted them editing.
   *
   * ⛔ AND EDITING IS THE EXPENSIVE ONE. Owner, on being shown that LITE strips
   * editing, boosted and VA seats: *"Force LITE anyway — I want the cost off my
   * books"*. An edit is 4 credits against `EDITOR_PAY_RATE_CENTS_V3` (350c) —
   * the single largest per-use cost Ripple carries. The rest of the wind-down
   * (boosted posting, the partner rail, the 100/60 -> 40 posting cap) landed in
   * `lib/plan-entitlement.ts` / `lib/credits/effective-plan.ts` /
   * `lib/scheduling/destination.ts`; without this line the headline cost stayed
   * exactly where it was while everything else moved, which reads as shipped
   * and is not.
   *
   * The refusal is the EXISTING lapsed-trial one — `isEditRequestEligiblePlan`
   * (lib/editor/requests.ts:180) returns the 403 + upsell already covered by
   * `lib/editor/__tests__/lite-editing-403-upsell.test.ts`. No new copy, and
   * the composer's `assets` step deliberately still renders (`editingAvailable`
   * stays on the STORED tier) so the creator sees why rather than finding a
   * surface silently missing.
   *
   * One extra query, on the editing path only, and only for a user whose plan
   * is PRO/MAX with a pending expiry — `isCommunityWoundDown` short-circuits on
   * the clock before it touches the database once the cutoff passes.
   */
  const woundDown = await isCommunityWoundDown(userId!);
  const plan = effectiveCreatorPlan(user, { communityWoundDown: woundDown });
  return {
    userId: userId!,
    plan,
    creditMetered: isCreditMeteredUser({ ...user, plan }),
    // A full admin is never debited (`creditMetered` is false; the debit's
    // check 0a waives the charge). An old trial marker must still not put
    // the boost paths on the trial branch (the trial cap: one included
    // boosted campaign). The admin's waiver is the debit's job, not this flag.
    trialFunded: user.adminRole === "ADMIN" ? false : isTrialFunded({ ...user, plan }),
    error: null,
  };
}
