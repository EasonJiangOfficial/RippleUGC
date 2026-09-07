/**
 * ⛳⛳ THE PARTNER CALL NO LONGER GATES THE 50-CREDIT DEBIT — REVERSED
 * 2026-08-31.
 *
 * WAS: a booked partner call is required for EVERY new boosted campaign, and
 * the gate sits BEFORE the 50-credit charge (owner, 2026-08-15).
 *
 * NOW (owner, verbatim): *"what is pending boost"*, *"that shoudlnt be a
 * thing"*, *"and it doesnt depend on jumping on a call"* — narrowed by *"yeah
 * require a booked meeting to get social media accounts set up for boosted
 * campaigns but dont make it make the boosted account pending"*. The call
 * gates ACCOUNT SETUP; it never gates the money.
 *
 * ⛳ WHAT THIS FILE NOW PROVES, and why it was worth inverting rather than
 * deleting: INCLUDED-VS-PAID ACCOUNTING WITH NO GATE IN BETWEEN. Under the old
 * rule an unbooked campaign never reached the debit, so the ordering was never
 * exercised at full speed. Now the first boost takes the free slot the instant
 * it commits and the second one pays 50 — asserted on the BALANCE and the
 * ledger, against the real `boostCampaign` / `previewCampaignBoost`.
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

describe("an unbooked campaign debits 50 exactly like a booked one", () => {
  it("the second campaign pays 50 after the included slot is taken — call or no call", async () => {
    // ⚠️ NEITHER CAMPAIGN HAS A BOOKED CALL. That used to make both refuse;
    // the point now is that the money ladder behaves identically without it.
    await fundCreator("u1");
    fp.seedCampaign({ id: "included", userId: "u1" });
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
    // ⛔ REPORTED, NOT BLOCKING. This was `"PARTNER_CALL_REQUIRED"`.
    expect(preview.blockedReason).toBeNull();
    expect(preview.partnerCallRequired).toBe(true);

    const second = await boostCampaign({
      userId: "u1",
      plan: "PRO",
      campaignId: "paid",
      now: MID_CYCLE,
    });

    expect(second).toMatchObject({
      ok: true,
      chargedCredits: BOOSTED_CAMPAIGN_CREDITS_PER_MONTH,
      withinInclusion: false,
    });
    expect(fp.campaigns.get("paid")!.fulfilment).toBe("BOOSTED");
    expect(await balanceOf("u1")).toBe(
      afterIncluded! - BOOSTED_CAMPAIGN_CREDITS_PER_MONTH,
    );
    expect(boostLedger()).toHaveLength(1);
  });

  it("attesting the call changes NOTHING about the money", async () => {
    // ⛳ THE CLEANEST STATEMENT OF THE RULING: the same two boosts, with the
    // call marked, produce the same quote, the same charge and the same
    // ledger. If a call gate ever creeps back in, these two tests disagree.
    await fundCreator("u1");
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

    expect(included).toMatchObject({ ok: true, chargedCredits: 0, withinInclusion: true });
    expect(paid).toMatchObject({
      ok: true,
      chargedCredits: BOOSTED_CAMPAIGN_CREDITS_PER_MONTH,
    });
    expect(boostLedger()).toHaveLength(1);
    // The only difference a booked call makes is this flag.
    expect(paid).toMatchObject({ partnerCallRequired: false });
  });

  it("preview REPORTS the outstanding call without blocking the quote", async () => {
    await fundCreator("u1");
    fp.seedCampaign({ id: "c1", userId: "u1" });
    const preview = await previewCampaignBoost({
      userId: "u1",
      plan: "PRO",
      campaignId: "c1",
      now: MID_CYCLE,
    });
    expect(preview.partnerCallRequired).toBe(true);
    expect(preview.blockedReason).toBeNull();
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

describe("⛔ a BOOSTED campaign with no booked call is a normal, reachable state", () => {
  it("it is boosted, billed, counted — and still told to book the setup call", async () => {
    // This state did not exist before 2026-08-31, because boosting implied
    // the call. It is the exact case the owner hit on "Voice Cursor".
    await fundCreator("u1");
    fp.seedCampaign({ id: "free", userId: "u1" });

    const res = await boostCampaign({
      userId: "u1",
      plan: "PRO",
      campaignId: "free",
      now: MID_CYCLE,
    });

    expect(res).toMatchObject({
      ok: true,
      withinInclusion: true,
      chargedCredits: 0,
      // ⛳ THE SURVIVING HALF OF THE 2026-08-15 DIRECTIVE. Boosted, and the
      // accounts still cannot be connected until the call happens.
      partnerCallRequired: true,
    });
    const row = fp.campaigns.get("free")!;
    expect(row.fulfilment).toBe("BOOSTED");
    expect(row.partnerCallBookedAt).toBeNull();
    expect(row.boostRequestedAt).toBeNull();
  });
});
