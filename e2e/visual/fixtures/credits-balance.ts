/**
 * Fixtures for the `/review/harness/credits-balance` visual harness.
 *
 * Each entry is a CLAIM about what a creator reads on screen, keyed by the
 * `?state=` param. They are shaped exactly like `GET /api/credits/balance`'s
 * response so the harness can feed them through a stubbed `window.fetch` and
 * exercise the REAL component's own parsing — a fixture that bypassed the
 * response shape would only prove the props render.
 *
 * ⚠️ THE `lite` FIXTURE IS THE IMPORTANT ONE. Owner spec Q8: LITE is outside
 * the credit system, so the payload carries `metered: false` and NO numeric
 * fields at all. It is here to be LOOKED AT and found empty — a screenshot
 * where a LITE creator sees a balance is the failure this whole harness case
 * exists to catch.
 */
import type { CreditBalanceView } from "@/components/credits/CreditBalanceCard";

export const CREDIT_BALANCE_FIXTURES: Readonly<Record<string, CreditBalanceView>> =
  Object.freeze({
    /** A MAX creator with room to spare — the ordinary, most-common render. */
    healthy: {
      metered: true,
      plan: "MAX",
      balanceCredits: 412,
      monthlyAllotmentCredits: 500,
      postCostCredits: 1,
      editCostCredits: 4,
      accountStatus: "ACTIVE",
      currentCycleKey: "2026-07",
      lowBalance: false,
    },

    /** A PRO creator inside the nudge window: still able to post, warned early
     *  (Q6 — the block must be visible BEFORE they compose). */
    low: {
      metered: true,
      plan: "PRO",
      balanceCredits: 3,
      monthlyAllotmentCredits: 100,
      postCostCredits: 1,
      editCostCredits: 4,
      accountStatus: "ACTIVE",
      currentCycleKey: "2026-07",
      lowBalance: true,
    },

    /** Spent. The next Schedule press is the 402 — the card must already say so. */
    empty: {
      metered: true,
      plan: "PRO",
      balanceCredits: 0,
      monthlyAllotmentCredits: 100,
      postCostCredits: 1,
      editCostCredits: 4,
      accountStatus: "ACTIVE",
      currentCycleKey: "2026-07",
      lowBalance: true,
    },

    /** Operator freeze. NOT a shortfall — offering a top-up here would take
     *  money for work that still could not be scheduled, so no buy button. */
    frozen: {
      metered: true,
      plan: "MAX",
      balanceCredits: 120,
      monthlyAllotmentCredits: 500,
      postCostCredits: 1,
      editCostCredits: 4,
      accountStatus: "FROZEN",
      currentCycleKey: "2026-07",
      lowBalance: false,
    },

    /** Four digits — the number must not shove the layout around. */
    large: {
      metered: true,
      plan: "MAX",
      balanceCredits: 1487,
      monthlyAllotmentCredits: 500,
      postCostCredits: 1,
      editCostCredits: 4,
      accountStatus: "ACTIVE",
      currentCycleKey: "2026-07",
      lowBalance: false,
    },

    /** Exactly one credit — the singular. "1 credits" reads as a bug. */
    singular: {
      metered: true,
      plan: "PRO",
      balanceCredits: 1,
      monthlyAllotmentCredits: 100,
      postCostCredits: 1,
      editCostCredits: 4,
      accountStatus: "ACTIVE",
      currentCycleKey: "2026-07",
      lowBalance: true,
    },

    /** ⚠️ OWNER SPEC Q8 — renders NOTHING. No balance, no price, no upsell. */
    lite: { metered: false, plan: "LITE" },
  });

export type CreditBalanceFixtureKey = keyof typeof CREDIT_BALANCE_FIXTURES;
