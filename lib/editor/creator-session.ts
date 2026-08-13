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
import { EFFECTIVE_PLAN_SELECT, effectivePlan } from "@/lib/plan";
import { isCreditMeteredUser } from "@/lib/credits/plans";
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
      error: null;
    }
  | { userId: null; plan: null; creditMetered: false; error: NextResponse };

/** Resolve the acting creator and their EFFECTIVE plan, or an error response. */
export async function requireCreatorWithPlan(): Promise<CreatorPlanSession> {
  const { userId, error } = await requireSession();
  if (error) return { userId: null, plan: null, creditMetered: false, error };

  const user = await prisma.user.findUnique({
    where: { id: userId! },
    select: EFFECTIVE_PLAN_SELECT,
  });
  if (!user) {
    return {
      userId: null,
      plan: null,
      creditMetered: false,
      error: NextResponse.json({ error: "Unauthorized" }, { status: 401 }),
    };
  }

  const plan = effectivePlan(user);
  return {
    userId: userId!,
    plan,
    creditMetered: isCreditMeteredUser({ ...user, plan }),
    error: null,
  };
}
