/**
 * Integration: boost ownership probe + double-submit race.
 *
 * Uses the existing boosted fake Prisma (no live DB). LITE must not learn
 * whether a campaign id exists. Two overlapping boosts of the same paid
 * extra must charge once. Another user's id is NOT_FOUND, same as missing.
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

describe("double-submit / race on a paid extra boost", () => {
  it("two overlapping boosts of the same extra campaign charge once", async () => {
    await fund("u1", "PRO");
    fp.seedCampaign({ id: "c-free", userId: "u1" });
    fp.seedCampaign({ id: "c-paid", userId: "u1" });
    await boostCampaign({ userId: "u1", plan: "PRO", campaignId: "c-free", now: NOW });

    const before = (await fp.client.creditAccount.findUnique({ where: { userId: "u1" } }))!
      .balanceCredits.toNumber();

    const settled = await Promise.allSettled([
      boostCampaign({ userId: "u1", plan: "PRO", campaignId: "c-paid", now: NOW }),
      boostCampaign({ userId: "u1", plan: "PRO", campaignId: "c-paid", now: NOW }),
    ]);

    const ok = settled.filter(
      (s): s is PromiseFulfilledResult<Awaited<ReturnType<typeof boostCampaign>>> =>
        s.status === "fulfilled" && s.value.ok,
    );
    expect(ok.length).toBeGreaterThanOrEqual(1);
    const after = (await fp.client.creditAccount.findUnique({ where: { userId: "u1" } }))!
      .balanceCredits.toNumber();
    expect(before - after).toBe(BOOSTED_CAMPAIGN_CREDITS_PER_MONTH);
    expect(fp.campaigns.get("c-paid")!.fulfilment).toBe("BOOSTED");

    const boostEntries = [...fp.ledgerEntries.values()].filter(
      (e) => e.refType === "BOOSTED_CAMPAIGN" && e.refId === "c-paid",
    );
    expect(boostEntries).toHaveLength(1);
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
