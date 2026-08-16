/**
 * lib/plan/__tests__/boosted-partner-call-before-charge.test.ts
 *
 * Owner, verbatim (2026-08-15): *"A booked partner call is required for EVERY
 * new boosted campaign, not once per account, and the gate must sit before
 * the 50-credit charge."*
 *
 * The previous in-flight pass put the call in the QUOTE and then charged
 * anyway. That is the one ordering this file exists to refuse: taking the
 * money and then telling them about a condition.
 *
 * Against a driver that still charges first these cases go RED on the
 * BALANCE and on `fulfilment`, not on a return flag — a driver that charged
 * and then reported `PARTNER_CALL_REQUIRED` would pass a flag-only test.
 */
import { describe, it, expect, beforeEach, vi, afterEach } from "vitest";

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
import { grantCycleCredits } from "@/lib/credits/cycle";
import { billingCycleKey } from "@/lib/credits/billing-cycle";

const ANCHOR_15 = new Date("2025-03-15T09:30:00.000Z");
const MID_CYCLE = new Date("2026-07-20T03:20:00.000Z");

const balanceOf = async (userId: string) => {
  const acct = await fp.client.creditAccount.findUnique({ where: { userId } });
  return acct ? acct.balanceCredits.toNumber() : null;
};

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

describe("the partner call sits BEFORE the 50-credit charge", () => {
  it("refuses an unbooked campaign, writes no ledger row, and leaves fulfilment NORMAL", async () => {
    await fundCreator("u1");
    fp.seedCampaign({ id: "c1", userId: "u1" });
    const before = await balanceOf("u1");

    const res = await boostCampaign({
      userId: "u1",
      plan: "PRO",
      campaignId: "c1",
      now: MID_CYCLE,
    });

    expect(res).toMatchObject({ ok: false, reason: "PARTNER_CALL_REQUIRED" });
    expect(fp.campaigns.get("c1")!.fulfilment).toBe("NORMAL");
    expect(await balanceOf("u1")).toBe(before);
    expect([...fp.ledgerEntries.values()].filter((e) => e.refType === "BOOSTED_CAMPAIGN")).toHaveLength(
      0,
    );
  });

  it("an attested campaign proceeds and charges", async () => {
    await fundCreator("u1");
    fp.seedCampaign({
      id: "c1",
      userId: "u1",
      partnerCallBookedAt: new Date("2026-07-19T12:00:00.000Z"),
    });

    const res = await boostCampaign({
      userId: "u1",
      plan: "PRO",
      campaignId: "c1",
      now: MID_CYCLE,
    });

    expect(res.ok).toBe(true);
    expect(fp.campaigns.get("c1")!.fulfilment).toBe("BOOSTED");
  });

  it("no booking URL configured ⇒ the gate is ABSENT, not a stuck charge", async () => {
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

  it("an already-boosted campaign is still idempotent — the call is not re-required", async () => {
    bookingUrl.current = null;
    await fundCreator("u1");
    fp.seedCampaign({ id: "c1", userId: "u1" });
    await boostCampaign({ userId: "u1", plan: "PRO", campaignId: "c1", now: MID_CYCLE });

    bookingUrl.current = "https://calendar.app.google/qxYquvptmbEYugkJA";
    const before = await balanceOf("u1");
    const res = await boostCampaign({
      userId: "u1",
      plan: "PRO",
      campaignId: "c1",
      now: MID_CYCLE,
    });

    expect(res).toMatchObject({ ok: true, alreadyBoosted: true, chargedCredits: 0 });
    expect(await balanceOf("u1")).toBe(before);
  });
});

describe("the quote blocks the same way, before the creator confirms", () => {
  it("preview.blockedReason is PARTNER_CALL_REQUIRED when the campaign is unbooked", async () => {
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
    expect(preview.partnerCallBookingUrl).toBe(
      "https://calendar.app.google/qxYquvptmbEYugkJA",
    );
  });

  it("preview does not block once this campaign is attested", async () => {
    await fundCreator("u1");
    fp.seedCampaign({
      id: "c1",
      userId: "u1",
      partnerCallBookedAt: new Date("2026-07-19T12:00:00.000Z"),
    });

    const preview = await previewCampaignBoost({
      userId: "u1",
      plan: "PRO",
      campaignId: "c1",
      now: MID_CYCLE,
    });

    expect(preview.partnerCallRequired).toBe(false);
    expect(preview.blockedReason).not.toBe("PARTNER_CALL_REQUIRED");
  });

  it("quote and charge refuse the same way when a trial is over cap AND unbooked", async () => {
    fp.seedUser({
      id: "u1",
      plan: "MAX",
      createdAt: ANCHOR_15,
      trialEndsAt: new Date(MID_CYCLE.getTime() + 5 * 24 * 60 * 60 * 1000),
      stripeSubscriptionId: null,
    });
    fp.seedCampaign({
      id: "c1",
      userId: "u1",
      fulfilment: "BOOSTED",
      boostedAt: MID_CYCLE,
      partnerCallBookedAt: new Date("2026-07-19T12:00:00.000Z"),
    });
    fp.seedCampaign({ id: "c2", userId: "u1" });

    const preview = await previewCampaignBoost({
      userId: "u1",
      plan: "MAX",
      campaignId: "c2",
      now: MID_CYCLE,
      creditMetered: false,
    });
    const charge = await boostCampaign({
      userId: "u1",
      plan: "MAX",
      campaignId: "c2",
      now: MID_CYCLE,
      creditMetered: false,
    });

    expect(preview.blockedReason).toBe("PARTNER_CALL_REQUIRED");
    expect(charge).toMatchObject({ ok: false, reason: "PARTNER_CALL_REQUIRED" });
    expect(preview.blockedReason).toBe(charge.ok ? null : charge.reason);
  });
});
