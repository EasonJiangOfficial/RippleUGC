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
 * deleting: INCLUSION-VS-CAP ACCOUNTING WITH NO GATE IN BETWEEN. Under the old
 * rule an unbooked campaign never reached the money at all, so the ordering was
 * never exercised at full speed. Now the boosts take the free slots the instant
 * they commit, and the one past the inclusion is REFUSED — asserted on the
 * BALANCE and the ledger, against the real `boostCampaign` /
 * `previewCampaignBoost`.
 *
 * ⬅️ RE-POINTED AGAIN, SAME DAY (2026-08-31). The cases below used to end in a
 * 30-credit DEBIT for the second campaign. Owner, verbatim: *"For Pro Yeah
 * limited to three boosted campaigns. Once they meet the three, then obviously
 * make them upgrade to max, which is unlimited boosted campaigns."* The paid
 * extra is gone; the file's actual claim — the call changes NOTHING about the
 * money ladder — is unchanged and is now proved against the CAP.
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

describe("an unbooked campaign runs the money ladder exactly like a booked one", () => {
  it("the fourth campaign is REFUSED after the three included slots are taken — call or no call", async () => {
    // ⚠️ NO CAMPAIGN HERE HAS A BOOKED CALL. That used to make every one of
    // them refuse; the point is that the money ladder behaves identically
    // without it.
    //
    // ⬅️ INVERTED 2026-08-31. This USED TO ASSERT that the SECOND boost was
    // quoted BOOSTED_CAMPAIGN_CREDITS_PER_MONTH by the preview, then DEBITED
    // that much (`withinInclusion: false`, balance down 30, one ledger row).
    // Owner, verbatim: *"For Pro Yeah limited to three boosted campaigns. Once
    // they meet the three, then obviously make them upgrade to max, which is
    // unlimited boosted campaigns."* So the boost past the inclusion is a
    // REFUSAL, and the money assertion is that NOTHING moved.
    await fundCreator("u1");
    for (const id of ["inc1", "inc2", "inc3", "capped"]) {
      fp.seedCampaign({ id, userId: "u1" });
    }

    for (const [i, id] of ["inc1", "inc2", "inc3"].entries()) {
      const res = await boostCampaign({
        userId: "u1",
        plan: "PRO",
        campaignId: id,
        now: new Date(MID_CYCLE.getTime() + i * 1000),
      });
      expect(res, id).toMatchObject({ ok: true, chargedCredits: 0, withinInclusion: true });
      expect(fp.campaigns.get(id)!.fulfilment, id).toBe("BOOSTED");
    }
    expect(boostLedger()).toHaveLength(0);
    const afterIncluded = await balanceOf("u1");

    const preview = await previewCampaignBoost({
      userId: "u1",
      plan: "PRO",
      campaignId: "capped",
      now: MID_CYCLE,
    });
    // ⛳ THE CAP IS A BLOCK, NOT A PRICE. `chargeCredits` was
    // BOOSTED_CAMPAIGN_CREDITS_PER_MONTH here until 2026-08-31.
    expect(preview.chargeCredits).toBe(0);
    expect(preview.recurringCredits).toBe(0);
    expect(preview.blockedReason).toBe("PLAN_BOOST_CAP");
    // ⛔ …and the call is STILL only reported, never the blocker. This was
    // `"PARTNER_CALL_REQUIRED"` before 2026-08-31, which is the thing this
    // whole file exists to keep out.
    expect(preview.partnerCallRequired).toBe(true);
    // No 402-shaped upsell on a refusal only a PLAN change can lift.
    expect(preview.shortfallCredits).toBe(0);

    const fourth = await boostCampaign({
      userId: "u1",
      plan: "PRO",
      campaignId: "capped",
      now: MID_CYCLE,
    });

    expect(fourth).toMatchObject({ ok: false, reason: "PLAN_BOOST_CAP" });
    expect(fourth.ok === false && fourth.message).toContain("Upgrade to Max");
    expect(fp.campaigns.get("capped")!.fulfilment).toBe("NORMAL");
    expect(await balanceOf("u1")).toBe(afterIncluded);
    expect(boostLedger()).toHaveLength(0);
    // Non-vacuity: the monthly price still exists for grandfathered rosters —
    // a boost is simply no longer a moment at which anything is charged.
    expect(BOOSTED_CAMPAIGN_CREDITS_PER_MONTH).toBeGreaterThan(0);
  });

  it("attesting the call changes NOTHING about the money", async () => {
    // ⛳ THE CLEANEST STATEMENT OF THE RULING: the same four boosts, with the
    // call marked, produce the same quotes, the same (absent) charges and the
    // same ledger. If a call gate ever creeps back in, these two tests
    // disagree.
    //
    // ⬅️ INVERTED 2026-08-31 alongside the case above: the fourth line used to
    // read `chargedCredits: BOOSTED_CAMPAIGN_CREDITS_PER_MONTH` on a second
    // campaign, and the ledger used to hold one row.
    await fundCreator("u1");
    const booked = new Date("2026-07-19T12:00:00.000Z");
    for (const id of ["inc1", "inc2", "inc3", "capped"]) {
      fp.seedCampaign({ id, userId: "u1", partnerCallBookedAt: booked });
    }

    const included: Awaited<ReturnType<typeof boostCampaign>>[] = [];
    for (const [i, id] of ["inc1", "inc2", "inc3"].entries()) {
      included.push(
        await boostCampaign({
          userId: "u1",
          plan: "PRO",
          campaignId: id,
          now: new Date(MID_CYCLE.getTime() + i * 1000),
        }),
      );
    }
    const capped = await boostCampaign({
      userId: "u1",
      plan: "PRO",
      campaignId: "capped",
      now: MID_CYCLE,
    });

    for (const res of included) {
      expect(res).toMatchObject({ ok: true, chargedCredits: 0, withinInclusion: true });
      // The only difference a booked call makes is this flag.
      expect(res).toMatchObject({ partnerCallRequired: false });
    }
    expect(capped).toMatchObject({ ok: false, reason: "PLAN_BOOST_CAP" });
    expect(boostLedger()).toHaveLength(0);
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
