/**
 * lib/plan/__tests__/pending-boost-activation.test.ts — THE PENDING BOOST, AND
 * THE MONEY RULE THAT MAKES IT SAFE.
 *
 * Owner, 2026-08-27, on creating a UGC Deal through the Boosted path: *"the red
 * text shouldnt show up at all and the finish wihtout boosting shouldnt show
 * up"*, *"it should continue as boosted"*.
 *
 * The refusal was real and stays real — `boostCampaign` will not debit before a
 * PARTNER has marked the call. What changed is that the creator's CHOICE is now
 * recorded (`Campaign.boostRequestedAt`) instead of being silently discarded,
 * and marking the call is what turns it into a charge.
 *
 * ⛔ THE TWO WAYS THIS FEATURE COULD HAVE BEEN A REAL DEFECT, both asserted
 * here on the BALANCE and on `fulfilment` rather than on a return flag:
 *   1. COUNTING IT TOO EARLY — a pending deal eating a plan-included boosted
 *      slot would hand out a free partner-run campaign. `BOOSTED_CAMPAIGN_WHERE`
 *      must not see it.
 *   2. WRITING `fulfilment: BOOSTED` WITHOUT A CHARGE — the monthly sweep would
 *      then bill the owner $25/month for a rail nobody set up.
 */
import { describe, it, expect, beforeEach, vi, afterEach } from "vitest";

const holder = vi.hoisted(() => ({ current: null as unknown }));
vi.mock("@/lib/prisma", () => ({
  prisma: new Proxy(
    {},
    { get: (_t, prop) => (holder.current as Record<string, unknown>)[prop as string] },
  ),
}));

const notify = vi.hoisted(() => ({ calls: [] as Array<Record<string, unknown>> }));
vi.mock("@/lib/notification-service", () => ({
  createNotification: vi.fn(async (input: Record<string, unknown>) => {
    notify.calls.push(input);
    return { ok: true, notificationId: "n1" };
  }),
}));

vi.mock("@/lib/alerts/record", () => ({
  recordAlert: vi.fn(async () => undefined),
}));

vi.mock("@/lib/site-settings", () => ({
  getPartnerCallBookingUrl: async () => "https://calendar.app.google/qxYquvptmbEYugkJA",
}));

import { createBoostedFakePrisma } from "@/lib/plan/__tests__/fake-boosted-prisma";

const fp = createBoostedFakePrisma();
holder.current = fp.client;

import {
  activatePendingBoost,
  boostCampaign,
} from "@/lib/plan/boosted-campaign-billing";
import {
  BOOSTED_CAMPAIGN_WHERE,
  isBoostPending,
  isPartnerRailCampaign,
} from "@/lib/plan/boosted-campaigns";
import { grantCycleCredits } from "@/lib/credits/cycle";
import { billingCycleKey } from "@/lib/credits/billing-cycle";

const ANCHOR_15 = new Date("2025-03-15T09:30:00.000Z");
const MID_CYCLE = new Date("2026-07-20T03:20:00.000Z");
const LATER = new Date("2026-07-22T11:00:00.000Z");

const balanceOf = async (userId: string) => {
  const acct = await fp.client.creditAccount.findUnique({ where: { userId } });
  return acct ? acct.balanceCredits.toNumber() : null;
};

/** A PRO creator with a funded cycle. */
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
  notify.calls.length = 0;
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("the refusal RECORDS the intent instead of discarding it", () => {
  it("PARTNER_CALL_REQUIRED stamps boostRequestedAt and still charges nothing", async () => {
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
    const row = fp.campaigns.get("c1")!;
    // The INTENT is recorded…
    expect(row.boostRequestedAt).toEqual(MID_CYCLE);
    // …and NOTHING ELSE is. Not the flip, not the money.
    expect(row.fulfilment).toBe("NORMAL");
    expect(await balanceOf("u1")).toBe(before);
    expect(
      [...fp.ledgerEntries.values()].filter((e) => e.refType === "BOOSTED_CAMPAIGN"),
    ).toHaveLength(0);
  });

  it("is FIRST-WINS — re-clicking boost does not move the date", async () => {
    await fundCreator("u1");
    fp.seedCampaign({ id: "c1", userId: "u1" });

    await boostCampaign({ userId: "u1", plan: "PRO", campaignId: "c1", now: MID_CYCLE });
    await boostCampaign({ userId: "u1", plan: "PRO", campaignId: "c1", now: LATER });

    expect(fp.campaigns.get("c1")!.boostRequestedAt).toEqual(MID_CYCLE);
  });
});

describe("⛔ THE MONEY RULE — a pending boost is NOT a live boosted deal", () => {
  it("BOOSTED_CAMPAIGN_WHERE cannot see a pending row, so no included slot is spent", async () => {
    await fundCreator("u1");
    fp.seedCampaign({ id: "c1", userId: "u1" });
    await boostCampaign({ userId: "u1", plan: "PRO", campaignId: "c1", now: MID_CYCLE });

    // The one frozen predicate every biller, counter and roll-up reads.
    expect(
      await fp.client.campaign.count({ where: { userId: "u1", ...BOOSTED_CAMPAIGN_WHERE } }),
    ).toBe(0);
    // And it is still frozen on `fulfilment` alone — the pending column was
    // deliberately never folded in.
    expect(Object.keys(BOOSTED_CAMPAIGN_WHERE).sort()).toEqual(["archivedAt", "fulfilment"]);
  });

  it("a PRO creator's ONE included slot is still free after a pending boost", async () => {
    await fundCreator("u1");
    // c1 goes pending (no call marked), c2 has its call marked.
    fp.seedCampaign({ id: "c1", userId: "u1" });
    fp.seedCampaign({ id: "c2", userId: "u1", partnerCallBookedAt: MID_CYCLE });
    await boostCampaign({ userId: "u1", plan: "PRO", campaignId: "c1", now: MID_CYCLE });

    const before = await balanceOf("u1");
    const res = await boostCampaign({
      userId: "u1",
      plan: "PRO",
      campaignId: "c2",
      now: MID_CYCLE,
    });

    // If the pending c1 had been counted, c2 would have fallen OUTSIDE the
    // PRO inclusion and been charged. It is inside, and it is free.
    expect(res).toMatchObject({ ok: true, withinInclusion: true, chargedCredits: 0 });
    expect(await balanceOf("u1")).toBe(before);
  });

  it("the pending marker is cleared the moment the charge lands", async () => {
    await fundCreator("u1");
    fp.seedCampaign({ id: "c1", userId: "u1" });
    await boostCampaign({ userId: "u1", plan: "PRO", campaignId: "c1", now: MID_CYCLE });
    expect(fp.campaigns.get("c1")!.boostRequestedAt).not.toBeNull();

    // The partner marks the call, and the loop closes.
    fp.campaigns.get("c1")!.partnerCallBookedAt = LATER;
    const res = await activatePendingBoost({ campaignId: "c1", now: LATER });

    expect(res.status).toBe("ACTIVATED");
    const row = fp.campaigns.get("c1")!;
    expect(row.fulfilment).toBe("BOOSTED");
    expect(row.boostRequestedAt).toBeNull();
    // NOW it is billable, and only now.
    expect(
      await fp.client.campaign.count({ where: { userId: "u1", ...BOOSTED_CAMPAIGN_WHERE } }),
    ).toBe(1);
  });
});

describe("activatePendingBoost", () => {
  it("does nothing to a deal with no pending boost", async () => {
    await fundCreator("u1");
    fp.seedCampaign({ id: "c1", userId: "u1", partnerCallBookedAt: LATER });

    const res = await activatePendingBoost({ campaignId: "c1", now: LATER });

    expect(res).toEqual({ status: "NOT_PENDING" });
    expect(fp.campaigns.get("c1")!.fulfilment).toBe("NORMAL");
  });

  it("a refused activation is REPORTED, notifies the creator, and keeps the marker", async () => {
    // LITE has no premium rail, so the charge is refused for a reason no
    // partner action fixes — the loudest available failure through the real
    // `boostCampaign` gate rather than a stubbed one.
    fp.seedUser({ id: "u2", plan: "LITE", createdAt: ANCHOR_15 });
    fp.seedCampaign({
      id: "c9",
      userId: "u2",
      partnerCallBookedAt: LATER,
      boostRequestedAt: MID_CYCLE,
    });

    const res = await activatePendingBoost({ campaignId: "c9", now: LATER });

    expect(res).toMatchObject({ status: "FAILED", reason: "PLAN_NOT_ELIGIBLE" });
    // Not swallowed: the creator is told.
    expect(notify.calls).toHaveLength(1);
    expect(notify.calls[0].userId).toBe("u2");
    // And the intent survives, so a retry lands on the same deal.
    expect(fp.campaigns.get("c9")!.boostRequestedAt).toEqual(MID_CYCLE);
    expect(fp.campaigns.get("c9")!.fulfilment).toBe("NORMAL");
  });
});

describe("the pending predicates are PURE and presentational", () => {
  it("isBoostPending is true only for NORMAL + requested", () => {
    expect(isBoostPending({ fulfilment: "NORMAL", boostRequestedAt: MID_CYCLE })).toBe(true);
    expect(isBoostPending({ fulfilment: "NORMAL", boostRequestedAt: null })).toBe(false);
    // A LIVE boosted deal is never "pending" — it has been charged.
    expect(isBoostPending({ fulfilment: "BOOSTED", boostRequestedAt: MID_CYCLE })).toBe(false);
  });

  it("isPartnerRailCampaign covers both the live and the pending case", () => {
    expect(isPartnerRailCampaign({ fulfilment: "BOOSTED", boostRequestedAt: null })).toBe(true);
    expect(isPartnerRailCampaign({ fulfilment: "NORMAL", boostRequestedAt: MID_CYCLE })).toBe(
      true,
    );
    expect(isPartnerRailCampaign({ fulfilment: "NORMAL", boostRequestedAt: null })).toBe(false);
  });
});
