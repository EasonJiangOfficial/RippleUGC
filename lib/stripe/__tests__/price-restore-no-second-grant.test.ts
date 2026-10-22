/**
 * The price restore's `customer.subscription.updated` reaches
 * `grantCreditsOnPlanActivation` inside a billing period that has ALREADY been
 * granted. It must post nothing: same tier, same cycle, no second allotment.
 * Credits roll over, so a double grant would be permanent free money.
 *
 * Real activation code over the in-memory ledger (same fake as
 * lib/credits/__tests__/activation.test.ts); assertions are on the BALANCE and
 * the ENTRY COUNT, not on a returned flag.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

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
import { MONTHLY_CREDIT_ALLOTMENT } from "@/lib/credits/plans";

const SUBSCRIBED = new Date("2026-10-03T17:00:00.000Z");
const SWAP_DAY = new Date("2026-10-22T15:00:00.000Z");
const ANCHOR_15 = new Date("2025-01-15T09:00:00.000Z");

const entriesFor = (userId: string) =>
  [...fp.ledgerEntries.values()].filter((e) => e.userId === userId);

async function balanceOf(userId: string): Promise<number> {
  const acct = await fp.client.creditAccount.findUnique({ where: { userId } });
  return acct?.balanceCredits.toNumber() ?? 0;
}

beforeEach(() => fp.reset());

describe("the restore swap does not grant twice in the same cycle", () => {
  it.each(["PRO", "MAX"] as const)("%s: one allotment for the period, before and after the swap", async (plan) => {
    fp.seedUser({ id: "u1", plan, createdAt: ANCHOR_15 });

    const first = await grantCreditsOnPlanActivation("u1", SUBSCRIBED);
    expect(first.creditedNow).toBe(MONTHLY_CREDIT_ALLOTMENT[plan]);
    const balanceBefore = await balanceOf("u1");
    const entriesBefore = entriesFor("u1").length;

    // The webhook the swap triggers, later in the SAME billing period.
    const replay = await grantCreditsOnPlanActivation("u1", SWAP_DAY);

    expect(replay.creditedNow).toBe(0);
    expect(replay.kind).toBe("NONE");
    expect(replay.cycleKey).toBe(first.cycleKey);
    expect(await balanceOf("u1")).toBe(balanceBefore);
    expect(entriesFor("u1")).toHaveLength(entriesBefore);
  });
});
