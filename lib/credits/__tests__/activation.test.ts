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
import { MONTHLY_CREDIT_ALLOTMENT } from "@/lib/credits/plans";
import { priceCredits } from "@/lib/credits/rates";

/**
 * ⬅️ 2026-08-08: the allotments MOVED (PRO 100→75, MAX 500→210, re-derived from
 * the partner's and the editor's real costs — lib/credits/plans.ts). Every
 * figure below is now READ FROM THE POLICY MODULE rather than re-typed.
 *
 * That is deliberate and it is not a weakening: this suite exists to pin the
 * IDEMPOTENCY of the grant, not the size of it. Thirty hard-coded `100`s made a
 * price change look like thirty broken tests, which is exactly the pressure that
 * gets a real assertion "fixed" by editing the number. The ALLOTMENT VALUES have
 * their own dedicated ratchets, with the owner's quote attached, in
 * lib/credits/__tests__/lite-not-metered.test.ts and
 * lib/__tests__/plan-pro-max-feature-parity.test.ts.
 */
const PRO_CREDITS = MONTHLY_CREDIT_ALLOTMENT.PRO;
const MAX_CREDITS = MONTHLY_CREDIT_ALLOTMENT.MAX;

/** 2026-08-03, inside the period that opened on the 15th of July. */
const NOW = new Date("2026-08-03T17:00:00.000Z");
/** Billing anchor day 15 → the period containing NOW started 2026-07-15. */
const ANCHOR_15 = new Date("2025-01-15T09:00:00.000Z");

function entriesFor(userId: string) {
  return [...fp.ledgerEntries.values()].filter((e) => e.userId === userId);
}

async function balanceOf(userId: string): Promise<number> {
  const acct = await fp.client.creditAccount.findUnique({ where: { userId } });
  // `.toNumber()`: `balanceCredits` is a `Prisma.Decimal` (the column moved
  // from `Int` on 2026-08-12 for per-platform PREMIUM_POST pricing).
  return acct?.balanceCredits.toNumber() ?? 0;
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
    expect(res.creditedNow).toBe(PRO_CREDITS);
    expect(res.balanceCredits).toBe(PRO_CREDITS);
    // The key is ANNIVERSARY-anchored and a DATE, not a calendar month — a
    // "2026-08" key could not name a period that straddles two months.
    //
    // ⬅️ 2026-08-13 (U06): the FIRST grant of a subscription is now keyed to the
    // period that is about to OPEN, not the one the payer is standing in. This
    // user pays on 08-03 inside a period that opened 07-15 — 19 days before a
    // cent changed hands — so keying 07-15 handed them that period free AND let
    // the 08-15 cron open the next one: two allotments, one charge, permanent
    // (credits roll over). The credits still land NOW; only the key moved. See
    // lib/credits/activation.ts#activationCycleKey and
    // __tests__/u06-credit-allotment.test.ts.
    expect(res.cycleKey).toBe("2026-08-15");
  });

  it("grants MAX's full allotment to a MAX subscriber", async () => {
    fp.seedUser({ id: "u1", plan: "MAX", createdAt: ANCHOR_15 });
    const res = await grantCreditsOnPlanActivation("u1", NOW);
    expect(res.creditedNow).toBe(MAX_CREDITS);
  });

  it("grants MAX's allotment to a real full admin even when the stored creator plan is LITE", async () => {
    fp.seedUser({
      id: "u_admin",
      plan: "LITE",
      adminRole: "ADMIN",
      createdAt: ANCHOR_15,
    });

    const res = await grantCreditsOnPlanActivation("u_admin", NOW);

    expect(res.skipped).toBe(false);
    expect(res.creditedNow).toBe(MAX_CREDITS);
    expect(await balanceOf("u_admin")).toBe(MAX_CREDITS);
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
    expect(res.creditedNow).toBe(MAX_CREDITS);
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

    expect(first.creditedNow).toBe(PRO_CREDITS);
    expect(replay.creditedNow).toBe(0);
    // THE assertion: the balance, not the flag.
    expect(await balanceOf("u1")).toBe(PRO_CREDITS);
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

    expect(await balanceOf("u1")).toBe(MAX_CREDITS);
    expect(entriesFor("u1")).toHaveLength(1);
  });

  it("does not re-grant what the nightly cron already granted", async () => {
    fp.seedUser({ id: "u1", plan: "PRO", createdAt: ANCHOR_15 });

    await runCreditCycle({ now: NOW });
    expect(await balanceOf("u1")).toBe(PRO_CREDITS);

    const res = await grantCreditsOnPlanActivation("u1", NOW);

    expect(res.creditedNow).toBe(0);
    expect(await balanceOf("u1")).toBe(PRO_CREDITS);
    expect(entriesFor("u1")).toHaveLength(1);
  });

  it("does not break the cron: a later cron tick in the same period is still a no-op", async () => {
    fp.seedUser({ id: "u1", plan: "PRO", createdAt: ANCHOR_15 });

    await grantCreditsOnPlanActivation("u1", NOW);
    const summary = await runCreditCycle({ now: new Date("2026-08-04T03:00:00.000Z") });

    expect(summary.granted).toBe(0);
    expect(summary.grantDuplicates).toBe(1);
    expect(await balanceOf("u1")).toBe(PRO_CREDITS);
  });

  it("grants again in the NEXT billing period (idempotency is per period, not forever)", async () => {
    fp.seedUser({ id: "u1", plan: "PRO", createdAt: ANCHOR_15 });

    await grantCreditsOnPlanActivation("u1", NOW);
    // ⬅️ 2026-08-13 (U06): 09-15, not 08-15. The first grant is keyed to the
    // period about to open (08-15) rather than to the unpaid stub the payer was
    // standing in, so 08-15 is the period they ALREADY HOLD — granting it again
    // is precisely the double allotment U06 removed. The property this test
    // names is unchanged and still genuine: a LATER period grants again.
    const next = await grantCreditsOnPlanActivation(
      "u1",
      new Date("2026-09-15T04:00:00.000Z"),
    );

    expect(next.creditedNow).toBe(PRO_CREDITS);
    expect(await balanceOf("u1")).toBe(2 * PRO_CREDITS); // credits roll over
  });

  it("the period ALREADY PAID FOR at activation is not re-granted on its anniversary", async () => {
    // The same rule stated as money: the 08-15 allotment was delivered on 08-03
    // when they paid. Neither a webhook nor the cron may hand it over again when
    // 08-15 actually arrives.
    fp.seedUser({ id: "u1", plan: "PRO", createdAt: ANCHOR_15 });

    await grantCreditsOnPlanActivation("u1", NOW);
    const anniversary = await grantCreditsOnPlanActivation(
      "u1",
      new Date("2026-08-15T04:00:00.000Z"),
    );
    await runCreditCycle({ now: new Date("2026-08-15T03:00:00.000Z") });

    expect(anniversary.creditedNow).toBe(0);
    expect(await balanceOf("u1")).toBe(PRO_CREDITS);
    expect(entriesFor("u1")).toHaveLength(1);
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
    // The DIFFERENCE, derived — a top-up must never re-grant the whole MAX
    // allotment on top of the PRO one, and the gap moved with the 2026-08-08
    // re-derivation (was 500-100=400, now 110-55=55).
    expect(upgrade.creditedNow).toBe(MAX_CREDITS - PRO_CREDITS);
    expect(await balanceOf("u1")).toBe(MAX_CREDITS);
  });

  it("REPLAY of the upgrade credits nothing", async () => {
    fp.seedUser({ id: "u1", plan: "PRO", createdAt: ANCHOR_15 });
    await grantCreditsOnPlanActivation("u1", NOW);
    fp.seedUser({ id: "u1", plan: "MAX", createdAt: ANCHOR_15 });

    await grantCreditsOnPlanActivation("u1", NOW);
    const replay = await grantCreditsOnPlanActivation("u1", NOW);

    expect(replay.creditedNow).toBe(0);
    expect(await balanceOf("u1")).toBe(MAX_CREDITS);
    expect(entriesFor("u1")).toHaveLength(2); // the grant + one top-up, no more
  });

  it("CANNOT BE FARMED: spending the top-up and re-triggering grants nothing", async () => {
    fp.seedUser({ id: "u1", plan: "PRO", createdAt: ANCHOR_15 });
    await grantCreditsOnPlanActivation("u1", NOW);
    fp.seedUser({ id: "u1", plan: "MAX", createdAt: ANCHOR_15 });
    await grantCreditsOnPlanActivation("u1", NOW);

    // Burn the whole balance, then replay the activation. `unitCount` is
    // DERIVED from the allotment and the premium-post price rather than typed:
    // both moved on 2026-08-08 (500→210 credits, 1→2 credits per post), and a
    // literal here would have quietly become "burn twice the balance", which the
    // engine correctly refuses — turning an idempotency test into a
    // balance-arithmetic test.
    await debitCredits({
      userId: "u1",
      plan: "MAX",
      // EDIT since 2026-10-21, the only action a new debit may charge.
      action: "EDIT",
      unitCount: MAX_CREDITS / priceCredits("EDIT"),
      refType: "EDIT_REQUEST",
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

    expect(await balanceOf("u1")).toBe(MAX_CREDITS);
    expect(entriesFor("u1")).toHaveLength(2);
  });

  it("a DOWNGRADE claws nothing back — credits roll over", async () => {
    fp.seedUser({ id: "u1", plan: "MAX", createdAt: ANCHOR_15 });
    await grantCreditsOnPlanActivation("u1", NOW);

    fp.seedUser({ id: "u1", plan: "PRO", createdAt: ANCHOR_15 });
    const down = await grantCreditsOnPlanActivation("u1", NOW);

    expect(down.creditedNow).toBe(0);
    expect(await balanceOf("u1")).toBe(MAX_CREDITS);
  });
});

describe("ledger integrity", () => {
  it("leaves the cached balance and both lifetime rollups derivable", async () => {
    fp.seedUser({ id: "u1", plan: "PRO", createdAt: ANCHOR_15 });
    await grantCreditsOnPlanActivation("u1", NOW);
    fp.seedUser({ id: "u1", plan: "MAX", createdAt: ANCHOR_15 });
    const res = await grantCreditsOnPlanActivation("u1", NOW);

    const derived = await assertCreditInvariant(res.creditAccountId!);
    expect(derived.balanceCredits).toBe(MAX_CREDITS);
    // GRANT feeds lifetimeGranted; both legs are GRANTs.
    // ⚠️ `number`, NOT `bigint`, SINCE 2026-08-12 — see DerivedCreditBalance.
    expect(derived.lifetimeGrantedCredits).toBe(MAX_CREDITS);
  });

  it("takes the account advisory lock on every balance-mutating write", async () => {
    fp.setLockEnforcement(true);
    fp.seedUser({ id: "u1", plan: "PRO", createdAt: ANCHOR_15 });
    await grantCreditsOnPlanActivation("u1", NOW);
    fp.seedUser({ id: "u1", plan: "MAX", createdAt: ANCHOR_15 });
    // Would throw UnlockedCreditWriteError if the top-up leg wrote unlocked.
    await expect(grantCreditsOnPlanActivation("u1", NOW)).resolves.toMatchObject({
      creditedNow: MAX_CREDITS - PRO_CREDITS,
    });
  });
});
