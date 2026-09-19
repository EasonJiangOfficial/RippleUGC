/**
 * U06 — THE CREDIT ALLOTMENT MUST FOLLOW THE MONEY.
 *
 * Two grant-sizing defects on the primary conversion path. Unused PLAN leftover
 * dies at the cycle boundary; purchased packs stay (lib/credits/cycle-driver.ts).
 * Every assertion below is on the NET LEDGER POSITION (the balance, and the
 * credits actually stamped on the period's `CreditCycleEvent`), never on a
 * return flag or a status code.
 *
 * ═══ DEFECT 1 — THE ALLOTMENT WAS SIZED FROM THE TRIAL, NOT THE INVOICE ════
 * `activatePro` (app/api/stripe/webhook/route.ts) writes `plan: "PRO"` and the
 * subscription id but does NOT clear `trialEndsAt`. `resolveEffectivePlan`
 * returns MAX for ANY future `trialEndsAt`, so a $149 PRO subscriber was granted
 * MAX's 190 — 100 credits of permanent excess, ~$87.50 at the worst-case EDIT
 * valuation (lib/credits/plans.ts). The 190 also BLOCKS the correct 90 for that
 * period, because the top-up delta goes negative.
 *
 * ⚠️ ENTITLEMENT IS NOT THE ALLOTMENT. `resolveEffectivePlan` still returns MAX
 * for a converted-but-still-trialing user, and it should — the user keeps MAX
 * FEATURES for the rest of their trial window. Only the number of credits
 * follows the money. That is `allotmentPlan`.
 *
 * ═══ DEFECT 2 — THE GRANT COVERED A PERIOD THAT OPENED BEFORE PAYMENT ══════
 * `billingCycleKey` is anchored on `User.createdAt`, not on the subscription
 * start (billing-cycle.ts explains why: no period start is persisted). A user
 * who subscribes ONE DAY before their anniversary was granted the current
 * period in full and then granted the NEXT period in full by the cron ~24h
 * later: 2 x 190 credits for one charge.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";

// Same hoisted-holder + Proxy shape the credit suites use — see
// lib/credits/__tests__/activation.test.ts.
const holder = vi.hoisted(() => ({ current: null as unknown }));
vi.mock("@/lib/prisma", () => ({
  prisma: new Proxy(
    {},
    { get: (_t, prop) => (holder.current as Record<string, unknown>)[prop as string] },
  ),
}));

import { createFakePrisma } from "@/lib/credits/__tests__/fake-prisma";

const fp = createFakePrisma();
holder.current = fp.client;

import { grantCreditsOnPlanActivation } from "@/lib/credits/activation";
import { runCreditCycle } from "@/lib/credits/cycle-driver";
import { MONTHLY_CREDIT_ALLOTMENT } from "@/lib/credits/plans";

/** Read from the policy module — this suite pins the SIZING RULE, not the price. */
const PRO_CREDITS = MONTHLY_CREDIT_ALLOTMENT.PRO;
const MAX_CREDITS = MONTHLY_CREDIT_ALLOTMENT.MAX;

async function balanceOf(userId: string): Promise<number> {
  const acct = await fp.client.creditAccount.findUnique({ where: { userId } });
  return acct?.balanceCredits.toNumber() ?? 0;
}

/** THE NET LEDGER POSITION for the period(s): every credit stamped on a GRANT
 *  CreditCycleEvent for this user. A balance alone could hide a second event. */
function grantedByCycleEvents(userId: string): number {
  return [...fp.cycleEvents.values()]
    .filter((e) => e.userId === userId && e.kind === "GRANT")
    .reduce((sum, e) => sum + e.creditsApplied, 0);
}

function grantEventKeys(userId: string): string[] {
  return [...fp.cycleEvents.values()]
    .filter((e) => e.userId === userId && e.kind === "GRANT")
    .map((e) => e.cycleKey)
    .sort();
}

beforeEach(() => {
  fp.reset();
});

// ═══════════════════════════════════════════════════════════════════════════
describe("DEFECT 1 — a PRO subscriber is granted PRO, not the trial's MAX", () => {
  /** Registered 2026-08-01 (trial to 08-08), converted to PRO on 08-03. The
   *  webhook leaves `trialEndsAt` in the future. */
  const CONVERTED = {
    id: "u_conv",
    plan: "PRO" as const,
    createdAt: new Date("2026-08-01T09:00:00.000Z"),
    trialEndsAt: new Date("2026-08-08T00:00:00.000Z"),
    stripeSubscriptionId: "sub_live_conv",
    trialDecisionMade: true,
  };
  const CONVERSION_DAY = new Date("2026-08-03T17:00:00.000Z");

  it("at ACTIVATION: grants PRO's allotment to a PRO subscriber whose trial window is still open", async () => {
    fp.seedUser(CONVERTED);

    const res = await grantCreditsOnPlanActivation("u_conv", CONVERSION_DAY);

    expect(res.creditedNow).toBe(PRO_CREDITS);
    expect(await balanceOf("u_conv")).toBe(PRO_CREDITS);
    // The event is the permanent record — 190 here is 100 credits of free COGS
    // that nothing sweeps, AND it blocks the correct 90 for the same period.
    expect(grantedByCycleEvents("u_conv")).toBe(PRO_CREDITS);
  });

  it("in the NIGHTLY CRON: the same row is granted PRO, not MAX", async () => {
    // `isTrialFunded` returns false for ANY truthy stripeSubscriptionId, so a
    // converted-but-still-trialing row sails past the driver's trial exemption.
    fp.seedUser(CONVERTED);

    const summary = await runCreditCycle({ now: CONVERSION_DAY });

    expect(summary.grantedCredits).toBe(PRO_CREDITS);
    expect(await balanceOf("u_conv")).toBe(PRO_CREDITS);
    expect(grantedByCycleEvents("u_conv")).toBe(PRO_CREDITS);
  });

  it("a MAX subscriber mid-trial still gets MAX — the fix reads the PAID column, it does not clamp", async () => {
    fp.seedUser({ ...CONVERTED, id: "u_max", plan: "MAX" });

    await grantCreditsOnPlanActivation("u_max", CONVERSION_DAY);

    expect(await balanceOf("u_max")).toBe(MAX_CREDITS);
  });

  it("an UNPAID active trial still resolves to MAX — entitlement is untouched", async () => {
    // No `sub_`, so the allotment falls back to `resolveEffectivePlan`, which
    // returns MAX for an active trial whatever the stored column says. A fix
    // that simply read `user.plan` would grant FREE (nothing) here.
    fp.seedUser({
      id: "u_trial",
      plan: "FREE",
      createdAt: new Date("2026-08-01T09:00:00.000Z"),
      trialEndsAt: new Date("2026-08-08T00:00:00.000Z"),
      stripeSubscriptionId: null,
      trialDecisionMade: false,
    });

    const res = await grantCreditsOnPlanActivation("u_trial", CONVERSION_DAY);

    expect(res.creditedNow).toBe(MAX_CREDITS);
  });

  it("an operator-comped seat (admin-override sentinel) keeps its effective allotment", async () => {
    // Not a `sub_`, so the fallback applies — a comped MAX seat is somebody's
    // deliberate decision and must not be re-sized off a stored column.
    fp.seedUser({
      id: "u_comped",
      plan: "MAX",
      createdAt: new Date("2026-08-01T09:00:00.000Z"),
      trialEndsAt: new Date("2026-08-20T00:00:00.000Z"),
      stripeSubscriptionId: "admin-override",
      trialDecisionMade: true,
    });

    await runCreditCycle({ now: CONVERSION_DAY });

    expect(await balanceOf("u_comped")).toBe(MAX_CREDITS);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
describe("DEFECT 2 — one allotment per paid period, never a free partial one", () => {
  /** Anchor day 15. On LITE since 2025, so NO CreditCycleEvent exists for any
   *  period — the (account, cycleKey, GRANT) triple sees a genuinely new key. */
  const ANCHOR_15 = new Date("2025-01-15T09:00:00.000Z");

  it("subscribing ONE DAY before the anniversary does not buy TWO allotments in 24h", async () => {
    fp.seedUser({
      id: "u_late",
      plan: "PRO",
      createdAt: ANCHOR_15,
      stripeSubscriptionId: "sub_late",
      trialDecisionMade: true,
    });

    // Pays on 2026-08-14 — inside the period that opened 2026-07-15, 25 days
    // before a cent changed hands.
    await grantCreditsOnPlanActivation("u_late", new Date("2026-08-14T18:00:00.000Z"));
    // ...and the anniversary cron fires ~9 hours later.
    await runCreditCycle({ now: new Date("2026-08-15T03:00:00.000Z") });

    expect(await balanceOf("u_late")).toBe(PRO_CREDITS);
    expect(grantedByCycleEvents("u_late")).toBe(PRO_CREDITS);
    expect(grantEventKeys("u_late")).toEqual(["2026-08-15"]);
  });

  it("...and the NEXT period still grants — the fix defers the key, it does not delete the grant", async () => {
    fp.seedUser({
      id: "u_late",
      plan: "PRO",
      createdAt: ANCHOR_15,
      stripeSubscriptionId: "sub_late",
      trialDecisionMade: true,
    });

    await grantCreditsOnPlanActivation("u_late", new Date("2026-08-14T18:00:00.000Z"));
    await runCreditCycle({ now: new Date("2026-08-15T03:00:00.000Z") });
    await runCreditCycle({ now: new Date("2026-09-15T03:00:00.000Z") });

    // Pin moved 2026-09-18: unused PLAN leftover dies, then the new
    // allotment lands. Both GRANT keys still exist — the fix deferred
    // the key, it did not delete the grant.
    expect(await balanceOf("u_late")).toBe(PRO_CREDITS);
    expect(grantEventKeys("u_late")).toEqual(["2026-08-15", "2026-09-15"]);
  });

  it("the cron is not double-charged on the days BETWEEN payment and the anniversary", async () => {
    fp.seedUser({
      id: "u_mid",
      plan: "PRO",
      createdAt: ANCHOR_15,
      stripeSubscriptionId: "sub_mid",
      trialDecisionMade: true,
    });

    await grantCreditsOnPlanActivation("u_mid", new Date("2026-08-01T12:00:00.000Z"));
    // Every nightly tick from payment day up to the anniversary.
    for (const day of [2, 3, 4, 10, 14, 15, 16, 28]) {
      await runCreditCycle({ now: new Date(Date.UTC(2026, 7, day, 3, 0, 0)) });
    }

    expect(await balanceOf("u_mid")).toBe(PRO_CREDITS);
    expect(grantedByCycleEvents("u_mid")).toBe(PRO_CREDITS);
  });

  it("subscribing ON the anniversary keys the CURRENT period — there is no unpaid stub to skip", async () => {
    fp.seedUser({
      id: "u_exact",
      plan: "PRO",
      createdAt: ANCHOR_15,
      stripeSubscriptionId: "sub_exact",
      trialDecisionMade: true,
    });

    const res = await grantCreditsOnPlanActivation(
      "u_exact",
      new Date("2026-08-15T04:00:00.000Z"),
    );
    await runCreditCycle({ now: new Date("2026-08-16T03:00:00.000Z") });

    expect(res.cycleKey).toBe("2026-08-15");
    expect(await balanceOf("u_exact")).toBe(PRO_CREDITS);
    expect(grantEventKeys("u_exact")).toEqual(["2026-08-15"]);
  });

  it("the MID-CYCLE UPGRADE TOP-UP still works on a deferred key", async () => {
    // The refuted-finding path: PRO activates, then MAX activates in the same
    // period. The top-up must still pay the DIFFERENCE, not a second allotment.
    fp.seedUser({
      id: "u_up",
      plan: "PRO",
      createdAt: ANCHOR_15,
      stripeSubscriptionId: "sub_up",
      trialDecisionMade: true,
    });
    await grantCreditsOnPlanActivation("u_up", new Date("2026-08-14T18:00:00.000Z"));

    fp.seedUser({
      id: "u_up",
      plan: "MAX",
      createdAt: ANCHOR_15,
      stripeSubscriptionId: "sub_up",
      trialDecisionMade: true,
    });
    const up = await grantCreditsOnPlanActivation("u_up", new Date("2026-08-14T19:00:00.000Z"));

    expect(up.creditedNow).toBe(MAX_CREDITS - PRO_CREDITS);
    expect(await balanceOf("u_up")).toBe(MAX_CREDITS);
  });
});
