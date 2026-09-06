/**
 * Un-boost from the creator's buttons: second request, no refund, rail
 * drops, partner handles detach exactly once (boosted-rail-02, 2026-09-06).
 *
 * DELETE /api/campaigns/[id]/boost is what they press. A second press after
 * the campaign is already NORMAL is a no-op. The leftover premium stamp on a
 * post is not a boosted post — routing and the composer both say so.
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
vi.mock("@/lib/site-settings", () => ({
  getPartnerCallBookingUrl: async () => null,
}));

const mockRequireCreatorWithPlan = vi.hoisted(() =>
  vi.fn(async () => ({
    userId: "u1",
    plan: "PRO",
    creditMetered: true,
    error: null,
  })),
);
vi.mock("@/lib/editor/creator-session", () => ({
  requireCreatorWithPlan: () => mockRequireCreatorWithPlan(),
}));
vi.mock("@/lib/admin/impersonation", () => ({
  guardAdminImpersonation: async () => null,
}));
// DELETE /boost moved behind the BOOSTED_CAMPAIGNS capability (owner
// 2026-08-26: *"you shouldnt be able to revert it to normal"*). These cases
// are about the un-boost DRIVER, not about who may call it, so the gate is
// stubbed open here. The refusal itself is pinned in
// __tests__/admin-capabilities/unboost-creator-refused.test.ts.
vi.mock("@/lib/admin-auth", () => ({
  requireAdmin: async () => ({ userId: "admin-1", error: null }),
}));

import { createBoostedFakePrisma } from "@/lib/plan/__tests__/fake-boosted-prisma";
import { DELETE, POST } from "@/app/api/campaigns/[id]/boost/route";
import {
  BOOSTED_CAMPAIGN_CREDITS_PER_MONTH,
  BOOSTED_CAMPAIGN_REF_TYPE,
} from "@/lib/plan/boosted-campaigns";
import { grantCycleCredits } from "@/lib/credits/cycle";
import { billingCycleKey } from "@/lib/credits/billing-cycle";
import {
  evaluatePremiumRailOffer,
  PREMIUM_RAIL_CREDIT_COST,
  type PremiumRailGate,
} from "@/lib/plan/premium-rail";
import { resolvePublishRouting } from "@/lib/plan/publish-routing";
import { hasApiRail } from "@/lib/connected-account/rails";

const fp = createBoostedFakePrisma();
holder.current = fp.client;

const ANCHOR = new Date("2025-03-15T09:30:00.000Z");
const NOW = new Date("2026-07-20T03:20:00.000Z");
const params = (id: string) => ({ params: Promise.resolve({ id }) });

const boostLedger = () =>
  [...fp.ledgerEntries.values()].filter((e) => e.refType === BOOSTED_CAMPAIGN_REF_TYPE);

async function fund(id: string) {
  fp.seedUser({ id, plan: "PRO", createdAt: ANCHOR });
  const user = fp.users.get(id)!;
  await grantCycleCredits({
    userId: id,
    plan: "PRO",
    cycleKey: billingCycleKey(user, NOW),
  });
}

function gate(over: Partial<PremiumRailGate> = {}): PremiumRailGate {
  return {
    plan: "PRO",
    planEligible: true,
    railAvailable: true,
    creditMetered: true,
    balanceCredits: 80,
    requiredCredits: PREMIUM_RAIL_CREDIT_COST,
    accountStatus: "ACTIVE",
    ...over,
  };
}

beforeEach(() => {
  fp.reset();
  mockRequireCreatorWithPlan.mockResolvedValue({
    userId: "u1",
    plan: "PRO",
    creditMetered: true,
    error: null,
  });
});

afterEach(() => {
  vi.clearAllMocks();
});

describe("DELETE /boost — second request, no refund, partner handles detach, rail drops", () => {
  it("first DELETE flips the paid extra; second is alreadyNormal; ledger has no REFUND", async () => {
    await fund("u1");
    fp.seedCampaign({ id: "included", userId: "u1" });
    fp.seedCampaign({ id: "paid", userId: "u1" });
    expect((await POST(new Request("http://localhost/x"), params("included"))).status).toBe(
      200,
    );
    expect((await POST(new Request("http://localhost/x"), params("paid"))).status).toBe(200);

    fp.connectedAccounts.push({
      id: "h-ig",
      campaignId: "paid",
      accessToken: "",
    });
    const afterCharge = (await fp.client.creditAccount.findUnique({ where: { userId: "u1" } }))!
      .balanceCredits.toNumber();
    expect(boostLedger().some((e) => e.type === "DEBIT")).toBe(true);

    const first = await DELETE(new Request("http://localhost/x"), params("paid"));
    expect(first.status).toBe(200);
    const firstBody = (await first.json()) as { alreadyNormal?: boolean; ok?: boolean };
    expect(firstBody).toMatchObject({ ok: true, alreadyNormal: false });
    expect(fp.campaigns.get("paid")!.fulfilment).toBe("NORMAL");
    // MOVED TO THE NEW RULING 2026-09-06 (boosted-rail-02): this expected the
    // token-less handle to keep `campaignId`, which was the no-op detach, not
    // the rule. The route docblock (owner 2026-08-15) says BOOSTED → NORMAL
    // detaches token-less partner rows, and now it does. NOTHING ELSE in this
    // case moves — the ledger still has no REFUND, which is what it is for.
    expect(fp.connectedAccounts[0]!.campaignId).toBeNull();
    expect(
      (await fp.client.creditAccount.findUnique({ where: { userId: "u1" } }))!
        .balanceCredits.toNumber(),
    ).toBe(afterCharge);
    expect(boostLedger().some((e) => e.type === "REFUND")).toBe(false);
    // ⛳ NOT a price pin — `lib/plan/__tests__/boosted-campaigns.test.ts` owns
    // the figure. This asserts the charge is NON-ZERO, which is what makes the
    // "no REFUND entry" assertion above mean anything: refunding nothing is
    // trivially true, so a 0 here would make this whole case pass vacuously.
    // Written as `toBe(50)` until 2026-08-26, when the owner moved the price to
    // 30 and three files broke on a number none of them was testing.
    expect(BOOSTED_CAMPAIGN_CREDITS_PER_MONTH).toBeGreaterThan(0);

    const second = await DELETE(new Request("http://localhost/x"), params("paid"));
    expect(second.status).toBe(200);
    const secondBody = (await second.json()) as { alreadyNormal?: boolean };
    expect(secondBody.alreadyNormal).toBe(true);
    // Re-attached by hand first: an `alreadyNormal` press must not reach the
    // detach at all, so a handle put back between the two presses survives.
    fp.connectedAccounts[0]!.campaignId = "paid";
    expect((await DELETE(new Request("http://localhost/x"), params("paid"))).status).toBe(200);
    expect(fp.connectedAccounts[0]!.campaignId).toBe("paid");
    expect(boostLedger().some((e) => e.type === "REFUND")).toBe(false);
    expect(hasApiRail({ accessToken: "", provider: "PARTNER", platform: "INSTAGRAM" })).toBe(
      false,
    );
  });

  it("after un-boost, leftover premium stamps ride the normal rail — not a silent boosted post", async () => {
    await fund("u1");
    fp.seedCampaign({
      id: "camp-1",
      userId: "u1",
      fulfilment: "BOOSTED",
      boostedAt: new Date("2026-07-01T00:00:00.000Z"),
    });

    const unboost = await DELETE(new Request("http://localhost/x"), params("camp-1"));
    expect(unboost.status).toBe(200);
    expect(fp.campaigns.get("camp-1")!.fulfilment).toBe("NORMAL");

    expect(
      resolvePublishRouting({
        plan: "PRO",
        premiumRail: true,
        premiumRailAvailable: true,
        campaignBoosted: false,
      }),
    ).toBe("AUTO_PUBLISH");

    const offer = evaluatePremiumRailOffer(gate(), 2, false);
    expect(offer.offered).toBe(true);
    if (!offer.offered) throw new Error("narrow");
    expect(offer.blocked?.reason).toBe("CAMPAIGN_NOT_BOOSTED");
  });
});
