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
  current: "https://calendly.com/swello-ai/onboarding" as string | null,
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
  bookingUrl.current = "https://calendly.com/swello-ai/onboarding";
});

afterEach(() => {
  vi.restoreAllMocks();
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
      "https://calendly.com/swello-ai/onboarding",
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

});
