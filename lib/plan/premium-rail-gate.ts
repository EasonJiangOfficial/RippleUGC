/**
 * lib/plan/premium-rail-gate.ts — RESOLVE THE PREMIUM-RAIL GATE, SERVER-SIDE.
 *
 * The Prisma/env half of `lib/plan/premium-rail.ts`. Split for one reason: this
 * file reads `CreditAccount` and `process.env`, and the composer imports the
 * PREDICATE into a browser bundle. Keeping the resolver in its own module is
 * what stops Prisma being dragged into that bundle — the same split
 * `lib/editor/creator-requests.ts` (resolver) / `lib/editor/ingredients.ts`
 * (predicate) already uses for the edit-request gate.
 *
 * ═══ THE THREE INPUTS ARE THE SERVER'S OWN, NOT A PARALLEL SET ═════════════
 * Every one is read from the module that the CHARGE and the DESTINATION read:
 *
 *   planEligible   `isExternalHandoffPlan`  — lib/plan/publish-routing.ts
 *   railAvailable  `isHandoffSheetConfigured()` — the same predicate
 *                  `lib/scheduling/destination.ts` and `lib/scheduling/hooks.ts`
 *                  pass as `premiumRailAvailable`
 *   requiredCredits `priceCredits("PREMIUM_POST", 1)` — the rate table
 *
 * If any of these were re-derived here, the composer could offer a rail the
 * server downgrades, or quote a price it does not charge. That is the entire
 * failure mode this module exists to make impossible.
 *
 * ═══ CALLERS MUST PASS THE *EFFECTIVE* PLAN ════════════════════════════════
 * 135 of production's 140 MAX rows are trial-created and a lapsed trial still
 * STORES `MAX`. Reading the raw column would offer a paid partner rail to
 * someone the product treats as FREE. The route resolves `effectivePlan(user)`
 * and passes it, exactly like `GET /api/credits/balance` does.
 *
 * ═══ THE CREDIT READ IS SKIPPED FOR A NON-METERED PLAN (spec Q8) ═══════════
 * "A credit check must never run for a LITE user." So the balance query sits
 * INSIDE the metered branch and a LITE / FREE / ADMIN creator's gate request
 * never touches `CreditAccount` at all. Same discipline as
 * `resolveCreatorEditRequestGate`. It never creates an account either —
 * `getCreditBalance` returns a zero-balance VIEW for a user who has none, so
 * opening a composer can never materialise a billing row.
 */
import type { Plan } from "@prisma/client";

import { getCreditBalance } from "@/lib/credits/account";
import { isCreditMeteredPlan } from "@/lib/credits/plans";
import { isHandoffSheetConfigured } from "@/lib/sheets/handoff-config";

import { isExternalHandoffPlan } from "./publish-routing";
import { PREMIUM_RAIL_CREDIT_COST, type PremiumRailGate } from "./premium-rail";

/**
 * Resolve everything the composer needs to render (or hide) the premium-rail
 * control for this creator, on this deployment, right now.
 *
 * @param plan the creator's EFFECTIVE plan — see the header.
 */
export async function resolvePremiumRailGate(
  userId: string,
  plan: Plan,
): Promise<PremiumRailGate> {
  const planEligible = isExternalHandoffPlan(plan);
  // Read even when the tier is ineligible: it is a pure env check with no I/O,
  // and reporting both downgrade conditions honestly keeps the client's two
  // hide-reasons distinguishable in a bug report.
  const railAvailable = isHandoffSheetConfigured();
  const creditMetered = isCreditMeteredPlan(plan);

  if (!creditMetered) {
    return {
      plan,
      planEligible,
      railAvailable,
      creditMetered: false,
      // Spec Q8: NOT a balance. A zero here is never rendered — the client's
      // non-metered branch emits no number at all — and no query produced it.
      balanceCredits: 0,
      requiredCredits: PREMIUM_RAIL_CREDIT_COST,
      accountStatus: null,
    };
  }

  const balance = await getCreditBalance(userId);
  return {
    plan,
    planEligible,
    railAvailable,
    creditMetered: true,
    balanceCredits: balance.balanceCredits,
    requiredCredits: PREMIUM_RAIL_CREDIT_COST,
    accountStatus: balance.status,
  };
}
