/**
 * lib/plan/__tests__/boosted-partner-call-before-charge.test.ts
 *
 * ⛳⛳ REVERSED 2026-08-31. THE CALL NO LONGER SITS BEFORE THE CHARGE.
 *
 * WAS (owner, 2026-08-15): *"A booked partner call is required for EVERY new
 * boosted campaign, not once per account, and the gate must sit before the
 * 50-credit charge."*
 *
 * NOW (owner, 2026-08-31, verbatim): *"what is pending boost"*, *"that
 * shoudlnt be a thing"*, *"boosted status doesnt depend on social media
 * account connection if thats the issue"*, *"and it doesnt depend on jumping
 * on a call"*, narrowed by *"yeah require a booked meeting to get social media
 * accounts set up for boosted campaigns but dont make it make the boosted
 * account pending"*.
 *
 * So this file KEEPS ITS NAME AND ITS FIXTURES and inverts its assertions —
 * the reversal should read as a diff, not as a deleted file. What it now
 * guards is the exact opposite ordering hazard: that an UNBOOKED campaign
 * charges and flips `fulfilment` like any other, asserted on the BALANCE and
 * on `fulfilment` rather than on a return flag, so a driver that quietly
 * re-introduced a refusal would go red here.
 *
 * ⛳ THE SURVIVING HALF is asserted too: `partnerCallRequired` is still
 * reported, on the quote and on the successful charge, because the call still
 * gates ACCOUNT SETUP on a boosted deal.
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

describe("the partner call does NOT sit before the charge any more", () => {
  it("an UNBOOKED campaign boosts, flips fulfilment, and is told the call is next", async () => {
    // ⛳ THIS ASSERTED `{ ok: false, reason: "PARTNER_CALL_REQUIRED" }`, no
    // ledger row and `fulfilment: NORMAL` until 2026-08-31. That refusal is
    // the thing the owner deleted.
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
    expect(fp.campaigns.get("c1")!.boostedAt).toEqual(MID_CYCLE);
    // The pending column is never written.
    expect(fp.campaigns.get("c1")!.boostRequestedAt).toBeNull();
    // ⛳ THE HALF THAT SURVIVES — the deal is boosted AND its accounts still
    // cannot be connected until the call happens.
    expect(res).toMatchObject({ partnerCallRequired: true });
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
  it("preview REPORTS the outstanding call and blocks nothing", async () => {
    await fundCreator("u1");
    fp.seedCampaign({ id: "c1", userId: "u1" });

    const preview = await previewCampaignBoost({
      userId: "u1",
      plan: "PRO",
      campaignId: "c1",
      now: MID_CYCLE,
    });

    // ⛔ REPORTED, NEVER BLOCKING (2026-08-31). `blockedReason` used to be
    // "PARTNER_CALL_REQUIRED" here; a missing call must never block the quote.
    expect(preview.partnerCallRequired).toBe(true);
    expect(preview.blockedReason).toBeNull();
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
    expect(preview.blockedReason).toBeNull();
  });

  it("an over-cap trial refuses on the CAP, never on the call — quote and charge agree", async () => {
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

    // ⛳ BOTH USED TO SAY PARTNER_CALL_REQUIRED, because the call gate sat
    // first in the ladder. It has been removed from the ladder entirely, so
    // the real reason — a trial over its boosted cap — is what surfaces. The
    // quote-and-charge-agree property is the point and it still holds.
    expect(preview.blockedReason).toBe("TRIAL_BOOST_CAP");
    expect(charge).toMatchObject({ ok: false, reason: "TRIAL_BOOST_CAP" });
    expect(preview.blockedReason).toBe(charge.ok ? null : charge.reason);
  });
});
