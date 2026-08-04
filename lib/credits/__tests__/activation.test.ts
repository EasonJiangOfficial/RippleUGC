/**
 * `grantCreditsOnPlanActivation` (lib/credits/activation.ts) — the day-one grant.
 *
 * The property this suite exists for is IDEMPOTENCY, and specifically the
 * REPLAY case: Stripe redelivers a failed delivery for up to 3 days, fires
 * `customer.subscription.updated` for reasons that are not plan changes at all,
 * and the nightly cron grants the same (user, period) too. Credits ROLL OVER
 * (2026-07-31), so there is no end-of-cycle sweep to wash a double-grant away —
 * an over-grant is permanent free money.
 *
 * Every assertion below is therefore on the BALANCE and the ENTRY COUNT, not on
 * "it returned duplicate: true". A function can report a duplicate and still
 * have posted a second entry.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";

// Same hoisted-holder + Proxy shape as cycle.test.ts — see its header.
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
import { debitCredits } from "@/lib/credits/debit";
import { assertCreditInvariant } from "@/lib/credits/ledger";
import { runCreditCycle } from "@/lib/credits/cycle-driver";

/** 2026-08-03, inside the period that opened on the 15th of July. */
const NOW = new Date("2026-08-03T17:00:00.000Z");
/** Billing anchor day 15 → the period containing NOW started 2026-07-15. */
const ANCHOR_15 = new Date("2025-01-15T09:00:00.000Z");

function entriesFor(userId: string) {
  return [...fp.ledgerEntries.values()].filter((e) => e.userId === userId);
}

async function balanceOf(userId: string): Promise<number> {
  const acct = await fp.client.creditAccount.findUnique({ where: { userId } });
  return acct?.balanceCredits ?? 0;
}

beforeEach(() => {
  fp.reset();
});

describe("first activation — the day-one grant", () => {
  it("grants the PRO allotment immediately instead of waiting for the 03:00 cron", async () => {
    fp.seedUser({ id: "u1", plan: "PRO", createdAt: ANCHOR_15 });

    const res = await grantCreditsOnPlanActivation("u1", NOW);

    expect(res.skipped).toBe(false);
    expect(res.kind).toBe("CYCLE_GRANT");
    expect(res.creditedNow).toBe(100);
    expect(res.balanceCredits).toBe(100);
    // The key is ANNIVERSARY-anchored, not the calendar month — a "2026-08" key
    // here would mint a second allotment on the 15th.
    expect(res.cycleKey).toBe("2026-07-15");
  });

  it("grants MAX's 500 to a MAX subscriber", async () => {
    fp.seedUser({ id: "u1", plan: "MAX", createdAt: ANCHOR_15 });
    const res = await grantCreditsOnPlanActivation("u1", NOW);
    expect(res.creditedNow).toBe(500);
  });

  it("grants MAX to a user whose TRIAL is active, whatever the stored column says", async () => {
    fp.seedUser({
      id: "u1",
      plan: "FREE",
      createdAt: ANCHOR_15,
      trialEndsAt: new Date("2026-08-10T00:00:00.000Z"),
      stripeSubscriptionId: null,
      trialDecisionMade: false,
    });
    const res = await grantCreditsOnPlanActivation("u1", NOW);
    expect(res.creditedNow).toBe(500);
  });

  it("grants NOTHING to a LITE plan — Q8, LITE is outside the credit system", async () => {
    fp.seedUser({ id: "u1", plan: "LITE", createdAt: ANCHOR_15 });

    const res = await grantCreditsOnPlanActivation("u1", NOW);

    expect(res.skipped).toBe(true);
    expect(res.reason).toBe("NOT_CREDIT_METERED");
    // Not even an empty account row: a 0-balance CreditAccount on a LITE user
    // is the trap lib/credits/plans.ts exists to prevent.
    expect(fp.accounts.size).toBe(0);
    expect(fp.ledgerEntries.size).toBe(0);
  });

  it("refuses a user that does not exist rather than granting", async () => {
    const res = await grantCreditsOnPlanActivation("ghost", NOW);
    expect(res.skipped).toBe(true);
    expect(res.reason).toBe("USER_NOT_FOUND");
    expect(fp.accounts.size).toBe(0);
  });
});

describe("REPLAY — the property that matters", () => {
  it("a redelivered webhook credits NOTHING the second time", async () => {
    fp.seedUser({ id: "u1", plan: "PRO", createdAt: ANCHOR_15 });

    const first = await grantCreditsOnPlanActivation("u1", NOW);
    const replay = await grantCreditsOnPlanActivation("u1", NOW);

    expect(first.creditedNow).toBe(100);
    expect(replay.creditedNow).toBe(0);
    // THE assertion: the balance, not the flag.
    expect(await balanceOf("u1")).toBe(100);
    expect(entriesFor("u1")).toHaveLength(1);
    expect(fp.cycleEvents.size).toBe(1);
  });

  it("ten deliveries spread across the SAME billing period still grant once", async () => {
    fp.seedUser({ id: "u1", plan: "MAX", createdAt: ANCHOR_15 });

    // Different wall-clock instants, one billing period. A key derived from
    // `new Date()` month would split these and grant twice.
    for (const day of [15, 16, 20, 31, 1, 2, 3, 5, 9, 14]) {
      const month = day >= 15 ? 6 : 7; // July 15-31, then August 1-14
      await grantCreditsOnPlanActivation(
        "u1",
        new Date(Date.UTC(2026, month, day, 12, 0, 0)),
      );
    }

    expect(await balanceOf("u1")).toBe(500);
    expect(entriesFor("u1")).toHaveLength(1);
  });

  it("does not re-grant what the nightly cron already granted", async () => {
    fp.seedUser({ id: "u1", plan: "PRO", createdAt: ANCHOR_15 });

    await runCreditCycle({ now: NOW });
    expect(await balanceOf("u1")).toBe(100);

    const res = await grantCreditsOnPlanActivation("u1", NOW);

    expect(res.creditedNow).toBe(0);
    expect(await balanceOf("u1")).toBe(100);
    expect(entriesFor("u1")).toHaveLength(1);
  });

  it("does not break the cron: a later cron tick in the same period is still a no-op", async () => {
    fp.seedUser({ id: "u1", plan: "PRO", createdAt: ANCHOR_15 });

    await grantCreditsOnPlanActivation("u1", NOW);
    const summary = await runCreditCycle({ now: new Date("2026-08-04T03:00:00.000Z") });

    expect(summary.granted).toBe(0);
    expect(summary.grantDuplicates).toBe(1);
    expect(await balanceOf("u1")).toBe(100);
  });

  it("grants again in the NEXT billing period (idempotency is per period, not forever)", async () => {
    fp.seedUser({ id: "u1", plan: "PRO", createdAt: ANCHOR_15 });

    await grantCreditsOnPlanActivation("u1", NOW);
    const next = await grantCreditsOnPlanActivation(
      "u1",
      new Date("2026-08-15T04:00:00.000Z"),
    );

    expect(next.creditedNow).toBe(100);
    expect(await balanceOf("u1")).toBe(200); // credits roll over
  });
});

describe("mid-cycle plan change", () => {
  it("tops a PRO cycle up to MAX's allotment when the creator upgrades", async () => {
    fp.seedUser({ id: "u1", plan: "PRO", createdAt: ANCHOR_15 });
    await grantCreditsOnPlanActivation("u1", NOW);

    // Stripe activates MAX inside the same period.
    fp.seedUser({ id: "u1", plan: "MAX", createdAt: ANCHOR_15 });
    const upgrade = await grantCreditsOnPlanActivation("u1", NOW);

    expect(upgrade.kind).toBe("UPGRADE_TOPUP");
    expect(upgrade.creditedNow).toBe(400);
    expect(await balanceOf("u1")).toBe(500);
  });

  it("REPLAY of the upgrade credits nothing", async () => {
    fp.seedUser({ id: "u1", plan: "PRO", createdAt: ANCHOR_15 });
    await grantCreditsOnPlanActivation("u1", NOW);
    fp.seedUser({ id: "u1", plan: "MAX", createdAt: ANCHOR_15 });

    await grantCreditsOnPlanActivation("u1", NOW);
    const replay = await grantCreditsOnPlanActivation("u1", NOW);

    expect(replay.creditedNow).toBe(0);
    expect(await balanceOf("u1")).toBe(500);
    expect(entriesFor("u1")).toHaveLength(2); // the grant + one top-up, no more
  });

  it("CANNOT BE FARMED: spending the top-up and re-triggering grants nothing", async () => {
    fp.seedUser({ id: "u1", plan: "PRO", createdAt: ANCHOR_15 });
    await grantCreditsOnPlanActivation("u1", NOW);
    fp.seedUser({ id: "u1", plan: "MAX", createdAt: ANCHOR_15 });
    await grantCreditsOnPlanActivation("u1", NOW);

    // Burn the whole balance, then replay the activation.
    await debitCredits({
      userId: "u1",
      plan: "MAX",
      action: "POST",
      unitCount: 500,
      refType: "SCHEDULED_POST_GROUP",
      refId: "g1",
      idempotencyKey: "debit-1",
    });
    expect(await balanceOf("u1")).toBe(0);

    const refarm = await grantCreditsOnPlanActivation("u1", NOW);

    expect(refarm.creditedNow).toBe(0);
    expect(await balanceOf("u1")).toBe(0);
  });

  it("MAX→PRO→MAX inside one period tops up exactly once", async () => {
    fp.seedUser({ id: "u1", plan: "PRO", createdAt: ANCHOR_15 });
    await grantCreditsOnPlanActivation("u1", NOW);

    for (const plan of ["MAX", "PRO", "MAX", "PRO", "MAX"] as const) {
      fp.seedUser({ id: "u1", plan, createdAt: ANCHOR_15 });
      await grantCreditsOnPlanActivation("u1", NOW);
    }

    expect(await balanceOf("u1")).toBe(500);
    expect(entriesFor("u1")).toHaveLength(2);
  });

  it("a DOWNGRADE claws nothing back — credits roll over", async () => {
    fp.seedUser({ id: "u1", plan: "MAX", createdAt: ANCHOR_15 });
    await grantCreditsOnPlanActivation("u1", NOW);

    fp.seedUser({ id: "u1", plan: "PRO", createdAt: ANCHOR_15 });
    const down = await grantCreditsOnPlanActivation("u1", NOW);

    expect(down.creditedNow).toBe(0);
    expect(await balanceOf("u1")).toBe(500);
  });
});

describe("ledger integrity", () => {
  it("leaves the cached balance and both lifetime rollups derivable", async () => {
    fp.seedUser({ id: "u1", plan: "PRO", createdAt: ANCHOR_15 });
    await grantCreditsOnPlanActivation("u1", NOW);
    fp.seedUser({ id: "u1", plan: "MAX", createdAt: ANCHOR_15 });
    const res = await grantCreditsOnPlanActivation("u1", NOW);

    const derived = await assertCreditInvariant(res.creditAccountId!);
    expect(derived.balanceCredits).toBe(500);
    // GRANT feeds lifetimeGranted; both legs are GRANTs.
    expect(derived.lifetimeGrantedCredits).toBe(BigInt(500));
  });

  it("takes the account advisory lock on every balance-mutating write", async () => {
    fp.setLockEnforcement(true);
    fp.seedUser({ id: "u1", plan: "PRO", createdAt: ANCHOR_15 });
    await grantCreditsOnPlanActivation("u1", NOW);
    fp.seedUser({ id: "u1", plan: "MAX", createdAt: ANCHOR_15 });
    // Would throw UnlockedCreditWriteError if the top-up leg wrote unlocked.
    await expect(grantCreditsOnPlanActivation("u1", NOW)).resolves.toMatchObject({
      creditedNow: 400,
    });
  });
});
