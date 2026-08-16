/**
 * Partner-call gate before the 50-credit debit.
 *
 * Owner: a booked partner call is required for EVERY new boosted campaign,
 * and the gate must sit BEFORE the 50-credit charge.
 *
 * Calls real `boostCampaign` / `previewCampaignBoost`. An unsatisfied gate
 * writes no BOOSTED_CAMPAIGN ledger row.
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

const bookingUrl = vi.hoisted(() => ({
  current: "https://calendar.app.google/qxYquvptmbEYugkJA" as string | null,
}));
vi.mock("@/lib/site-settings", () => ({
  getPartnerCallBookingUrl: async () => bookingUrl.current,
}));

import { createBoostedFakePrisma } from "@/lib/plan/__tests__/fake-boosted-prisma";

const fp = createBoostedFakePrisma();
holder.current = fp.client;

import { boostCampaign, previewCampaignBoost } from "@/lib/plan/boosted-campaign-billing";
import { BOOSTED_CAMPAIGN_CREDITS_PER_MONTH } from "@/lib/plan/boosted-campaigns";
import { grantCycleCredits } from "@/lib/credits/cycle";
import { billingCycleKey } from "@/lib/credits/billing-cycle";

const ANCHOR_15 = new Date("2025-03-15T09:30:00.000Z");
const MID_CYCLE = new Date("2026-07-20T03:20:00.000Z");

const balanceOf = async (userId: string) => {
  const acct = await fp.client.creditAccount.findUnique({ where: { userId } });
  return acct ? acct.balanceCredits.toNumber() : null;
};

const boostLedger = () =>
  [...fp.ledgerEntries.values()].filter((e) => e.refType === "BOOSTED_CAMPAIGN");

async function fundCreator(id: string) {
  fp.seedUser({ id, plan: "PRO", createdAt: ANCHOR_15 });
  const user = fp.users.get(id)!;
  await grantCycleCredits({
    userId: id,
    plan: "PRO",
    cycleKey: billingCycleKey(user, MID_CYCLE),
  });
}

beforeEach(() => {
  fp.reset();
  bookingUrl.current = "https://calendar.app.google/qxYquvptmbEYugkJA";
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("unsatisfied partner call outranks a payable 50-credit quote", () => {
  it("an unbooked second campaign cannot debit 50 after the included slot is taken", async () => {
    await fundCreator("u1");
    const booked = new Date("2026-07-19T12:00:00.000Z");
    fp.seedCampaign({ id: "included", userId: "u1", partnerCallBookedAt: booked });
    fp.seedCampaign({ id: "paid", userId: "u1" });

    const first = await boostCampaign({
      userId: "u1",
      plan: "PRO",
      campaignId: "included",
      now: MID_CYCLE,
    });
    expect(first).toMatchObject({ ok: true, chargedCredits: 0, withinInclusion: true });
    expect(fp.campaigns.get("included")!.fulfilment).toBe("BOOSTED");
    expect(boostLedger()).toHaveLength(0);
    const afterIncluded = await balanceOf("u1");

    const preview = await previewCampaignBoost({
      userId: "u1",
      plan: "PRO",
      campaignId: "paid",
      now: MID_CYCLE,
    });
    expect(preview.chargeCredits).toBe(BOOSTED_CAMPAIGN_CREDITS_PER_MONTH);
    expect(preview.blockedReason).toBe("PARTNER_CALL_REQUIRED");

    const second = await boostCampaign({
      userId: "u1",
      plan: "PRO",
      campaignId: "paid",
      now: MID_CYCLE,
    });

    expect(second).toMatchObject({ ok: false, reason: "PARTNER_CALL_REQUIRED" });
    expect(fp.campaigns.get("paid")!.fulfilment).toBe("NORMAL");
    expect(await balanceOf("u1")).toBe(afterIncluded);
    expect(boostLedger()).toHaveLength(0);
  });

  it("self-attestation unlocks the debit; the quote is unchanged", async () => {
    await fundCreator("u1");
    fp.seedCampaign({ id: "blocked", userId: "u1" });
    const blocked = await boostCampaign({
      userId: "u1",
      plan: "PRO",
      campaignId: "blocked",
      now: MID_CYCLE,
    });
    expect(blocked).toMatchObject({ ok: false, reason: "PARTNER_CALL_REQUIRED" });
    expect(boostLedger()).toHaveLength(0);

    const booked = new Date("2026-07-19T12:00:00.000Z");
    fp.seedCampaign({ id: "included", userId: "u1", partnerCallBookedAt: booked });
    fp.seedCampaign({ id: "paid", userId: "u1", partnerCallBookedAt: booked });
    const included = await boostCampaign({
      userId: "u1",
      plan: "PRO",
      campaignId: "included",
      now: MID_CYCLE,
    });
    const paid = await boostCampaign({
      userId: "u1",
      plan: "PRO",
      campaignId: "paid",
      now: MID_CYCLE,
    });
    expect(included.ok).toBe(true);
    expect(paid).toMatchObject({ ok: true, chargedCredits: BOOSTED_CAMPAIGN_CREDITS_PER_MONTH });
    expect(boostLedger()).toHaveLength(1);
  });

  it("preview names PARTNER_CALL_REQUIRED before the creator confirms", async () => {
    await fundCreator("u1");
    fp.seedCampaign({ id: "c1", userId: "u1" });
    const preview = await previewCampaignBoost({
      userId: "u1",
      plan: "PRO",
      campaignId: "c1",
      now: MID_CYCLE,
    });
    expect(preview.partnerCallRequired).toBe(true);
    expect(preview.blockedReason).toBe("PARTNER_CALL_REQUIRED");
    expect(boostLedger()).toHaveLength(0);
  });
});

describe("the gate is absent when it cannot be completed", () => {
  it("no booking URL ⇒ not required ⇒ a payable quote may debit", async () => {
    bookingUrl.current = null;
    await fundCreator("u1");
    fp.seedCampaign({ id: "c1", userId: "u1" });

    const res = await boostCampaign({
      userId: "u1",
      plan: "PRO",
      campaignId: "c1",
      now: MID_CYCLE,
    });

    expect(res.ok).toBe(true);
    expect(fp.campaigns.get("c1")!.fulfilment).toBe("BOOSTED");
  });

  it("LITE is ineligible — the call gate must not be the thing that refuses them", async () => {
    await fundCreator("u1");
    fp.seedCampaign({ id: "c1", userId: "u1" });
    const res = await boostCampaign({
      userId: "u1",
      plan: "LITE",
      campaignId: "c1",
      now: MID_CYCLE,
    });
    expect(res).toMatchObject({ ok: false, reason: "PLAN_NOT_ELIGIBLE" });
    expect(boostLedger()).toHaveLength(0);
  });
});

describe("included vs paid slots — the call sits in front of BOTH", () => {
  it("an unsatisfied call blocks a FREE included boost as well as a paid extra", async () => {
    await fundCreator("u1");
    const booked = new Date("2026-07-19T12:00:00.000Z");
    fp.seedCampaign({ id: "free", userId: "u1" });
    fp.seedCampaign({ id: "paid", userId: "u1" });

    const blockedFree = await boostCampaign({
      userId: "u1",
      plan: "PRO",
      campaignId: "free",
      now: MID_CYCLE,
    });
    expect(blockedFree).toMatchObject({ ok: false, reason: "PARTNER_CALL_REQUIRED" });
    expect(fp.campaigns.get("free")!.fulfilment).toBe("NORMAL");
    expect(boostLedger()).toHaveLength(0);

    fp.seedCampaign({ id: "free", userId: "u1", partnerCallBookedAt: booked });
    const included = await boostCampaign({
      userId: "u1",
      plan: "PRO",
      campaignId: "free",
      now: MID_CYCLE,
    });
    expect(included).toMatchObject({ ok: true, chargedCredits: 0, withinInclusion: true });
    const afterIncluded = await balanceOf("u1");

    const paidPreview = await previewCampaignBoost({
      userId: "u1",
      plan: "PRO",
      campaignId: "paid",
      now: MID_CYCLE,
    });
    expect(paidPreview.chargeCredits).toBe(BOOSTED_CAMPAIGN_CREDITS_PER_MONTH);
    expect(paidPreview.blockedReason).toBe("PARTNER_CALL_REQUIRED");

    const blockedPaid = await boostCampaign({
      userId: "u1",
      plan: "PRO",
      campaignId: "paid",
      now: MID_CYCLE,
    });
    expect(blockedPaid).toMatchObject({ ok: false, reason: "PARTNER_CALL_REQUIRED" });
    expect(fp.campaigns.get("paid")!.fulfilment).toBe("NORMAL");
    expect(await balanceOf("u1")).toBe(afterIncluded);
    expect(boostLedger()).toHaveLength(0);
  });
});
