/**
 * Integration: boost ownership probe + double-submit race.
 *
 * Uses the existing boosted fake Prisma (no live DB). LITE must not learn
 * whether a campaign id exists. Two overlapping boosts of the same campaign
 * must produce ONE effect. Another user's id is NOT_FOUND, same as missing.
 *
 * ⬅️ RE-POINTED 2026-08-31. The race case used to be "two overlapping boosts of
 * the same PAID EXTRA charge once", asserted on the balance moving by exactly
 * BOOSTED_CAMPAIGN_CREDITS_PER_MONTH and on ONE ledger row. Owner, verbatim:
 * *"For Pro Yeah limited to three boosted campaigns. Once they meet the three,
 * then obviously make them upgrade to max, which is unlimited boosted
 * campaigns."* — so there is no paid extra to race for any more. The property
 * the case existed for is UNCHANGED and is now asserted twice over: a race
 * cannot double-apply a boost, and a race cannot slip a campaign past the cap.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const holder = vi.hoisted(() => ({ current: null as unknown }));
vi.mock("@/lib/prisma", () => ({
  prisma: new Proxy(
    {},
    { get: (_t, prop) => (holder.current as Record<string, unknown>)[prop as string] },
  ),
}));

vi.mock("@/lib/notification-service", () => ({
  createNotification: vi.fn(async () => ({ ok: true, notificationId: "n1" })),
}));
vi.mock("@/lib/alerts/record", () => ({
  recordAlert: vi.fn(async () => undefined),
}));

import { createBoostedFakePrisma } from "@/lib/plan/__tests__/fake-boosted-prisma";
import { boostCampaign } from "@/lib/plan/boosted-campaign-billing";
import { BOOSTED_CAMPAIGN_CREDITS_PER_MONTH } from "@/lib/plan/boosted-campaigns";
import { grantCycleCredits } from "@/lib/credits/cycle";
import { billingCycleKey } from "@/lib/credits/billing-cycle";

const ANCHOR = new Date("2025-03-15T09:30:00.000Z");
const NOW = new Date("2026-07-20T03:20:00.000Z");

const fp = createBoostedFakePrisma();
holder.current = fp.client;

async function fund(id: string, plan: "PRO" | "MAX" | "LITE") {
  fp.seedUser({ id, plan, createdAt: ANCHOR });
  const user = fp.users.get(id)!;
  await grantCycleCredits({
    userId: id,
    plan,
    cycleKey: billingCycleKey(user, NOW),
  });
}

beforeEach(() => {
  fp.reset();
});

afterEach(() => {
  vi.clearAllMocks();
});

describe("campaign-id probe via boostCampaign", () => {
  it("LITE gets PLAN_NOT_ELIGIBLE for a real id AND a fake id — same reason, same message", async () => {
    await fund("lite-1", "LITE");
    fp.seedCampaign({ id: "real-camp", userId: "lite-1" });

    const real = await boostCampaign({
      userId: "lite-1",
      plan: "LITE",
      campaignId: "real-camp",
      now: NOW,
    });
    const fake = await boostCampaign({
      userId: "lite-1",
      plan: "LITE",
      campaignId: "no-such-camp",
      now: NOW,
    });

    expect(real.ok).toBe(false);
    expect(fake.ok).toBe(false);
    if (real.ok || fake.ok) throw new Error("narrow");
    expect(real.reason).toBe("PLAN_NOT_ELIGIBLE");
    expect(fake.reason).toBe("PLAN_NOT_ELIGIBLE");
    expect(real.message).toBe(fake.message);
    expect(fp.campaigns.get("real-camp")!.fulfilment).toBe("NORMAL");
  });

  it("a PRO creator probing someone else's campaign gets NOT_FOUND, same as a missing id", async () => {
    await fund("owner", "PRO");
    await fund("intruder", "PRO");
    fp.seedCampaign({ id: "owner-camp", userId: "owner" });

    const other = await boostCampaign({
      userId: "intruder",
      plan: "PRO",
      campaignId: "owner-camp",
      now: NOW,
    });
    const missing = await boostCampaign({
      userId: "intruder",
      plan: "PRO",
      campaignId: "ghost",
      now: NOW,
    });

    expect(other.ok).toBe(false);
    expect(missing.ok).toBe(false);
    if (other.ok || missing.ok) throw new Error("narrow");
    expect(other.reason).toBe("NOT_FOUND");
    expect(missing.reason).toBe("NOT_FOUND");
    expect(other.message).toBe(missing.message);
    expect(fp.campaigns.get("owner-camp")!.fulfilment).toBe("NORMAL");
  });
});

describe("double-submit / race on a boost", () => {
  it("two overlapping boosts of the same campaign apply once and move no money", async () => {
    // ⬅️ REWRITTEN 2026-08-31 (owner: *"Once they meet the three, then
    // obviously make them upgrade to max"*). USED TO ASSERT that the race
    // debited BOOSTED_CAMPAIGN_CREDITS_PER_MONTH exactly once and wrote ONE
    // BOOSTED_CAMPAIGN ledger row for `c-paid`. Boosting never charges now, so
    // the money half is "nothing moved and NO ledger row exists" — and the
    // once-only half, which is what the case was really for, is asserted on
    // the campaign row itself.
    await fund("u1", "PRO");
    fp.seedCampaign({ id: "c-free", userId: "u1" });
    fp.seedCampaign({ id: "c-second", userId: "u1" });
    await boostCampaign({ userId: "u1", plan: "PRO", campaignId: "c-free", now: NOW });

    const before = (await fp.client.creditAccount.findUnique({ where: { userId: "u1" } }))!
      .balanceCredits.toNumber();

    const settled = await Promise.allSettled([
      boostCampaign({ userId: "u1", plan: "PRO", campaignId: "c-second", now: NOW }),
      boostCampaign({ userId: "u1", plan: "PRO", campaignId: "c-second", now: NOW }),
    ]);

    const ok = settled.filter(
      (s): s is PromiseFulfilledResult<Awaited<ReturnType<typeof boostCampaign>>> =>
        s.status === "fulfilled" && s.value.ok,
    );
    expect(ok.length).toBeGreaterThanOrEqual(1);
    // ⛳ ONE SLOT, not two. The race must not leave the creator holding an extra
    // boosted campaign — that is the consequence a double-submit could actually
    // have now that no money moves.
    //
    // ⚠️ It is asserted on the ROSTER rather than on "exactly one caller
    // reported a fresh boost", because the fake Prisma runs `$transaction`
    // bodies concurrently and cannot model the SERIALIZABLE isolation that
    // decides the winner in production. The old version of this case got
    // once-only for free from the credit idempotency key; the boost path has no
    // debit to be idempotent about any more, so state is the thing to check.
    expect(
      [...fp.campaigns.values()].filter((c) => c.fulfilment === "BOOSTED"),
    ).toHaveLength(2);
    const after = (await fp.client.creditAccount.findUnique({ where: { userId: "u1" } }))!
      .balanceCredits.toNumber();
    expect(after).toBe(before);
    expect(fp.campaigns.get("c-second")!.fulfilment).toBe("BOOSTED");

    const boostEntries = [...fp.ledgerEntries.values()].filter(
      (e) => e.refType === "BOOSTED_CAMPAIGN" && e.refId === "c-second",
    );
    expect(boostEntries).toHaveLength(0);
    // Non-vacuity: the price still exists — it is the MONTHLY driver's, and a
    // boost simply is not a moment where it is charged.
    expect(BOOSTED_CAMPAIGN_CREDITS_PER_MONTH).toBeGreaterThan(0);
  });

  it("a race for the FOURTH slot cannot slip past PRO's cap", async () => {
    // ⛳ NEW 2026-08-31, and it is the case the old paid-extra race was really
    // protecting: the read of the roster and the write of `boostedAt` share one
    // serializable transaction, so two simultaneous presses on a full roster
    // must BOTH be refused rather than one of them reading a stale count.
    await fund("u1", "PRO");
    for (const id of ["c1", "c2", "c3"]) {
      fp.seedCampaign({ id, userId: "u1" });
      await boostCampaign({ userId: "u1", plan: "PRO", campaignId: id, now: NOW });
    }
    fp.seedCampaign({ id: "c4", userId: "u1" });
    const before = (await fp.client.creditAccount.findUnique({ where: { userId: "u1" } }))!
      .balanceCredits.toNumber();

    const settled = await Promise.all([
      boostCampaign({ userId: "u1", plan: "PRO", campaignId: "c4", now: NOW }),
      boostCampaign({ userId: "u1", plan: "PRO", campaignId: "c4", now: NOW }),
    ]);

    expect(settled.every((r) => !r.ok && r.reason === "PLAN_BOOST_CAP")).toBe(true);
    expect(fp.campaigns.get("c4")!.fulfilment).toBe("NORMAL");
    const after = (await fp.client.creditAccount.findUnique({ where: { userId: "u1" } }))!
      .balanceCredits.toNumber();
    expect(after).toBe(before);
    expect([...fp.ledgerEntries.values()].filter((e) => e.refType === "BOOSTED_CAMPAIGN")).toHaveLength(0);
  });

  it("a retried boost on an already-boosted campaign charges nothing", async () => {
    await fund("u1", "PRO");
    fp.seedCampaign({ id: "c1", userId: "u1" });
    await boostCampaign({ userId: "u1", plan: "PRO", campaignId: "c1", now: NOW });
    const before = (await fp.client.creditAccount.findUnique({ where: { userId: "u1" } }))!
      .balanceCredits.toNumber();

    const again = await Promise.all([
      boostCampaign({ userId: "u1", plan: "PRO", campaignId: "c1", now: NOW }),
      boostCampaign({ userId: "u1", plan: "PRO", campaignId: "c1", now: NOW }),
      boostCampaign({ userId: "u1", plan: "PRO", campaignId: "c1", now: NOW }),
    ]);

    expect(again.every((r) => r.ok && "alreadyBoosted" in r && r.alreadyBoosted)).toBe(true);
    const after = (await fp.client.creditAccount.findUnique({ where: { userId: "u1" } }))!
      .balanceCredits.toNumber();
    expect(after).toBe(before);
  });
});
