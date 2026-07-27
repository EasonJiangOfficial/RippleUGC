/**
 * PATCH /api/brand/campaign — pay-schedule input validation (adversarial
 * review findings 4 + 5, PR #280; guards live in lib/pay-validation.ts).
 *
 *  - DUPLICATE views thresholds in cpmTiers / viewBonuses must 400: the pay
 *    math sorts by threshold and picks one entry per bracket, so duplicates
 *    pay ORDER-DEPENDENTLY.
 *  - Non-finite (JSON 1e999 → Infinity) and absurd magnitudes (1e300) must
 *    400 at the schema instead of 500ing at the Decimal(12,4) write.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";
import { Prisma } from "@prisma/client";

const mocks = vi.hoisted(() => ({
  requireBrandSession: vi.fn(),
  getOrCreateBrandCampaign: vi.fn(),
  prisma: {
    user: { findUnique: vi.fn() },
    campaign: {
      findUnique: vi.fn(),
      findFirst: vi.fn(),
      findMany: vi.fn(),
      update: vi.fn(),
      updateMany: vi.fn(),
    },
    brandMembership: { count: vi.fn() },
    scheduledPost: { count: vi.fn() },
    postTarget: { aggregate: vi.fn() },
    payment: { aggregate: vi.fn() },
  },
}));

vi.mock("@/lib/brand-auth", () => ({
  requireBrandSession: () => mocks.requireBrandSession(),
}));
vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));
vi.mock("@/lib/brand-campaign", () => ({
  getOrCreateBrandCampaign: (id: string) =>
    mocks.getOrCreateBrandCampaign(id),
}));

import { PATCH } from "@/app/api/brand/campaign/route";

const BRAND_ID = "brand-1";

function patchReq(body: unknown) {
  return new NextRequest("http://localhost/api/brand/campaign", {
    method: "PATCH",
    body: JSON.stringify(body),
    headers: { "Content-Type": "application/json" },
  });
}

function rawPatchReq(raw: string) {
  return new NextRequest("http://localhost/api/brand/campaign", {
    method: "PATCH",
    body: raw,
    headers: { "Content-Type": "application/json" },
  });
}

const CAMPAIGN = {
  id: "camp-1",
  userId: BRAND_ID,
  name: "UGC Program",
  paymentPerVideo: new Prisma.Decimal(25),
  basePayMinViews: 0,
  viewBonuses: null,
  viewBonusMode: "REPLACE",
  cpmRate: null,
  cpmViewUnit: 1000,
  cpmCapViews: null,
  cpmTiers: null,
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireBrandSession.mockResolvedValue({
    userId: BRAND_ID,
    brandId: BRAND_ID,
    teamRole: "OWNER",
    error: null,
  });
  mocks.prisma.user.findUnique.mockResolvedValue({
    role: "BRAND",
    orgType: "BRAND",
  });
  mocks.getOrCreateBrandCampaign.mockResolvedValue(CAMPAIGN);
  mocks.prisma.campaign.update.mockResolvedValue(CAMPAIGN);
  mocks.prisma.campaign.updateMany.mockResolvedValue({ count: 0 });
  mocks.prisma.campaign.findMany.mockResolvedValue([]);
  // buildCampaignResponse collaborators (valid-control test only).
  mocks.prisma.campaign.findUnique.mockResolvedValue(CAMPAIGN);
  mocks.prisma.brandMembership.count.mockResolvedValue(0);
  mocks.prisma.scheduledPost.count.mockResolvedValue(0);
  mocks.prisma.postTarget.aggregate.mockResolvedValue({
    _sum: { viewCount: 0 },
  });
  mocks.prisma.payment.aggregate.mockResolvedValue({ _sum: { amount: null } });
});

describe("PATCH /api/brand/campaign — duplicate views thresholds (finding 4)", () => {
  it("rejects duplicate cpmTiers thresholds with 400", async () => {
    const res = await PATCH(
      patchReq({
        cpmTiers: [
          { views: 500_000, ratePerUnit: 1.5 },
          { views: 500_000, ratePerUnit: 3 },
        ],
      }),
    );
    expect(res.status).toBe(400);
    expect(mocks.prisma.campaign.update).not.toHaveBeenCalled();
  });

  it("rejects duplicate viewBonuses thresholds with 400", async () => {
    const res = await PATCH(
      patchReq({
        viewBonuses: [
          { views: 100_000, bonus: 100 },
          { views: 100_000, bonus: 250 },
        ],
      }),
    );
    expect(res.status).toBe(400);
    expect(mocks.prisma.campaign.update).not.toHaveBeenCalled();
  });

  it("accepts DISTINCT thresholds (control)", async () => {
    const cpmRes = await PATCH(
      patchReq({
        cpmTiers: [
          { views: 500_000, ratePerUnit: 1.5 },
          { views: 1_000_000, ratePerUnit: 1 },
        ],
        viewBonuses: [],
      }),
    );
    expect(cpmRes.status).toBe(200);
    const bonusRes = await PATCH(
      patchReq({
        viewBonuses: [
          { views: 100_000, bonus: 100 },
          { views: 250_000, bonus: 250 },
        ],
        cpmRate: null,
        cpmTiers: [],
      }),
    );
    expect(bonusRes.status).toBe(200);
    expect(mocks.prisma.campaign.update).toHaveBeenCalledTimes(2);
  });
});

describe("PATCH /api/brand/campaign — bonus lanes freely combinable (owner 2026-07-22)", () => {
  // MUTATION PIN: re-adding the removed view-bonuses XOR CPM edit gate turns
  // these 200s back into 400s and fails this block.
  it("accepts a payload activating BOTH view bonuses and CPM tiers", async () => {
    const res = await PATCH(
      patchReq({
        cpmTiers: [{ views: 500_000, ratePerUnit: 1.5 }],
        viewBonuses: [{ views: 100_000, bonus: 100 }],
      }),
    );
    expect(res.status).toBe(200);
    const call = mocks.prisma.campaign.update.mock.calls[0][0];
    expect(call.data.cpmTiers).toEqual([{ views: 500_000, ratePerUnit: 1.5 }]);
    expect(call.data.viewBonuses).toEqual([{ views: 100_000, bonus: 100 }]);
  });

  it("accepts a payload activating BOTH view bonuses and a flat CPM rate", async () => {
    const res = await PATCH(
      patchReq({
        cpmRate: 2,
        viewBonuses: [{ views: 100_000, bonus: 100 }],
      }),
    );
    expect(res.status).toBe(200);
    expect(mocks.prisma.campaign.update).toHaveBeenCalled();
  });

  it("accepts activating CPM when the CURRENT row already has view bonuses (both stay active)", async () => {
    mocks.getOrCreateBrandCampaign.mockResolvedValue({
      ...CAMPAIGN,
      viewBonuses: [{ views: 100_000, bonus: 100 }],
    });
    const res = await PATCH(patchReq({ cpmRate: 2 }));
    expect(res.status).toBe(200);
    // The untouched bonus lane is NOT cleared by the save.
    const call = mocks.prisma.campaign.update.mock.calls[0][0];
    expect(call.data.viewBonuses).toBeUndefined();
    expect(call.data.cpmRate).toBe(2);
  });

  it("accepts switching lanes in one save (clears bonuses, activates CPM)", async () => {
    mocks.getOrCreateBrandCampaign.mockResolvedValue({
      ...CAMPAIGN,
      viewBonuses: [{ views: 100_000, bonus: 100 }],
    });
    const res = await PATCH(patchReq({ cpmRate: 2, viewBonuses: [] }));
    expect(res.status).toBe(200);
    expect(mocks.prisma.campaign.update).toHaveBeenCalled();
  });

  it("LEGACY both-active row: a save NOT touching the pay lanes still goes through", async () => {
    mocks.getOrCreateBrandCampaign.mockResolvedValue({
      ...CAMPAIGN,
      viewBonuses: [{ views: 100_000, bonus: 100 }],
      cpmRate: new Prisma.Decimal(2),
    });
    const res = await PATCH(patchReq({ name: "Renamed Program" }));
    expect(res.status).toBe(200);
    expect(mocks.prisma.campaign.update).toHaveBeenCalled();
  });

  it("accepts the new cpmMode + cpmMinViews fields and persists them", async () => {
    const res = await PATCH(
      patchReq({ cpmMode: "REPLACE", cpmMinViews: 10_000 }),
    );
    expect(res.status).toBe(200);
    const call = mocks.prisma.campaign.update.mock.calls[0][0];
    expect(call.data.cpmMode).toBe("REPLACE");
    expect(call.data.cpmMinViews).toBe(10_000);
  });

  it("rejects an invalid cpmMode and a negative / non-integer cpmMinViews", async () => {
    for (const bad of [
      { cpmMode: "MAYBE" },
      { cpmMinViews: -1 },
      { cpmMinViews: 10.5 },
    ]) {
      const res = await PATCH(patchReq(bad));
      expect(res.status).toBe(400);
    }
    expect(mocks.prisma.campaign.update).not.toHaveBeenCalled();
  });
});

describe("PATCH /api/brand/campaign — COMBINED_FLAT monotonic-rate guard (F5)", () => {
  it("rejects COMBINED_FLAT with a tier rate BELOW the base rate (payout cliff) with 400", async () => {
    const res = await PATCH(
      patchReq({
        tierEvaluationMode: "COMBINED_FLAT",
        cpmRate: 5,
        cpmTiers: [{ views: 500_000, ratePerUnit: 1 }], // $1 < $5 base → cliff
      }),
    );
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toMatch(/non-decreasing/i);
    expect(mocks.prisma.campaign.update).not.toHaveBeenCalled();
  });

  it("rejects a COMBINED_FLAT schedule whose tiers step DOWN between each other", async () => {
    const res = await PATCH(
      patchReq({
        tierEvaluationMode: "COMBINED_FLAT",
        cpmRate: 5,
        cpmTiers: [
          { views: 500_000, ratePerUnit: 8 },
          { views: 1_000_000, ratePerUnit: 6 }, // 6 < 8 → downward step
        ],
      }),
    );
    expect(res.status).toBe(400);
    expect(mocks.prisma.campaign.update).not.toHaveBeenCalled();
  });

  it("rejects when the campaign is ALREADY FLAT and only the tiers are patched to decrease (merge check)", async () => {
    mocks.getOrCreateBrandCampaign.mockResolvedValue({
      ...CAMPAIGN,
      tierEvaluationMode: "COMBINED_FLAT",
      cpmRate: new Prisma.Decimal(5),
    });
    const res = await PATCH(
      patchReq({ cpmTiers: [{ views: 500_000, ratePerUnit: 1 }] }),
    );
    expect(res.status).toBe(400);
    expect(mocks.prisma.campaign.update).not.toHaveBeenCalled();
  });

  it("ACCEPTS COMBINED_FLAT with non-decreasing rates (base $5 → tier $8)", async () => {
    const res = await PATCH(
      patchReq({
        tierEvaluationMode: "COMBINED_FLAT",
        cpmRate: 5,
        cpmTiers: [{ views: 500_000, ratePerUnit: 8 }],
      }),
    );
    expect(res.status).toBe(200);
    const call = mocks.prisma.campaign.update.mock.calls[0][0];
    expect(call.data.tierEvaluationMode).toBe("COMBINED_FLAT");
  });

  it("does NOT restrict COMBINED_BRACKETED — a decreasing (regressive) marginal schedule is coherent", async () => {
    const res = await PATCH(
      patchReq({
        tierEvaluationMode: "COMBINED_BRACKETED",
        cpmRate: 5,
        cpmTiers: [{ views: 500_000, ratePerUnit: 1 }],
      }),
    );
    expect(res.status).toBe(200);
  });

  it("does NOT restrict PER_VIDEO with a decreasing schedule", async () => {
    const res = await PATCH(
      patchReq({
        tierEvaluationMode: "PER_VIDEO",
        cpmRate: 5,
        cpmTiers: [{ views: 500_000, ratePerUnit: 1 }],
      }),
    );
    expect(res.status).toBe(200);
  });
});

describe("PATCH /api/brand/campaign — non-finite / absurd numbers (finding 5)", () => {
  it.each([
    ['{"paymentPerVideo":1e999}', "Infinity rate"],
    ['{"cpmRate":1e999}', "Infinity CPM rate"],
    ['{"paymentPerVideo":1e300}', "1e300 rate over MAX_PAY_RATE"],
    ['{"cpmTiers":[{"views":100000,"ratePerUnit":1e300}]}', "1e300 tier rate"],
    ['{"viewBonuses":[{"views":100000,"bonus":1e300}]}', "1e300 bonus"],
    ['{"basePayMinViews":1e15}', "views over MAX_PAY_VIEWS"],
    ['{"cpmCapViews":1e15}', "cap over MAX_PAY_VIEWS"],
    ['{"viewBonuses":[{"views":1e999,"bonus":10}]}', "Infinity views threshold"],
  ])("rejects %s (%s) with 400, never reaching the Decimal write", async (raw) => {
    const res = await PATCH(rawPatchReq(raw));
    expect(res.status).toBe(400);
    expect(mocks.prisma.campaign.update).not.toHaveBeenCalled();
  });
});

describe("PATCH /api/brand/campaign — stack 2: counting rules + retainer", () => {
  it("accepts viewAggregationMode COMBINED, persists it, and PROPAGATES it to replicas", async () => {
    const res = await PATCH(patchReq({ viewAggregationMode: "COMBINED" }));
    expect(res.status).toBe(200);
    expect(mocks.prisma.campaign.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ viewAggregationMode: "COMBINED" }),
      }),
    );
    // Replica propagation: the engine resolves the mode from the post's
    // account's campaign (the REPLICA row), so the mode must travel.
    expect(mocks.prisma.campaign.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ viewAggregationMode: "COMBINED" }),
      }),
    );
  });

  it("rejects an unknown viewAggregationMode with 400", async () => {
    const res = await PATCH(patchReq({ viewAggregationMode: "SUM" }));
    expect(res.status).toBe(400);
    expect(mocks.prisma.campaign.update).not.toHaveBeenCalled();
  });

  it("accepts viewFreezeDays 14 and null (inherit), and propagates to replicas", async () => {
    const set = await PATCH(patchReq({ viewFreezeDays: 14 }));
    expect(set.status).toBe(200);
    expect(mocks.prisma.campaign.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ viewFreezeDays: 14 }),
      }),
    );
    const inherit = await PATCH(patchReq({ viewFreezeDays: null }));
    expect(inherit.status).toBe(200);
    expect(mocks.prisma.campaign.update).toHaveBeenLastCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ viewFreezeDays: null }),
      }),
    );
  });

  it.each([
    [0, "below the 1-day floor"],
    [366, "above the 365-day admin bound"],
    [14.5, "non-integer"],
  ])("rejects viewFreezeDays %s (%s) with 400", async (days) => {
    const res = await PATCH(patchReq({ viewFreezeDays: days }));
    expect(res.status).toBe(400);
    expect(mocks.prisma.campaign.update).not.toHaveBeenCalled();
  });

  it("accepts enabling the retainer with an amount and persists both", async () => {
    const res = await PATCH(
      patchReq({ retainerEnabled: true, retainerAmount: 250 }),
    );
    expect(res.status).toBe(200);
    expect(mocks.prisma.campaign.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          retainerEnabled: true,
          retainerAmount: 250,
        }),
      }),
    );
  });

  it("rejects a negative and a non-finite retainerAmount with 400", async () => {
    const neg = await PATCH(patchReq({ retainerAmount: -5 }));
    expect(neg.status).toBe(400);
    const inf = await PATCH(rawPatchReq('{"retainerAmount":1e999}'));
    expect(inf.status).toBe(400);
    expect(mocks.prisma.campaign.update).not.toHaveBeenCalled();
  });

  it("a save NOT touching stack-2 fields never writes them (regression pin)", async () => {
    const res = await PATCH(patchReq({ paymentPerVideo: 30 }));
    expect(res.status).toBe(200);
    const data = mocks.prisma.campaign.update.mock.calls[0][0].data;
    expect("viewAggregationMode" in data).toBe(false);
    expect("viewFreezeDays" in data).toBe(false);
    expect("retainerEnabled" in data).toBe(false);
    expect("retainerAmount" in data).toBe(false);
  });
});

describe("PATCH /api/brand/campaign — stack 3: cycle payout maturity window", () => {
  it("accepts cyclePayoutMode MATURITY_WINDOW + maturityWindowDays 21, persists both, and PROPAGATES them to replicas", async () => {
    const res = await PATCH(
      patchReq({ cyclePayoutMode: "MATURITY_WINDOW", maturityWindowDays: 21 }),
    );
    expect(res.status).toBe(200);
    expect(mocks.prisma.campaign.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          cyclePayoutMode: "MATURITY_WINDOW",
          maturityWindowDays: 21,
        }),
      }),
    );
    // Replica propagation: the pay-cycle engine resolves these from the
    // brand's master campaign, but a stale replica would misinform any
    // future creator-side surface (same rationale as viewFreezeDays above).
    expect(mocks.prisma.campaign.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          cyclePayoutMode: "MATURITY_WINDOW",
          maturityWindowDays: 21,
        }),
      }),
    );
  });

  it("accepts cyclePayoutMode CYCLE_ONLY (brand turns the maturity window off, tracking window is only the cycle)", async () => {
    const res = await PATCH(patchReq({ cyclePayoutMode: "CYCLE_ONLY" }));
    expect(res.status).toBe(200);
    expect(mocks.prisma.campaign.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ cyclePayoutMode: "CYCLE_ONLY" }),
      }),
    );
  });

  it("accepts null for both fields (inherit the platform default) and persists null, not omission", async () => {
    const res = await PATCH(
      patchReq({ cyclePayoutMode: null, maturityWindowDays: null }),
    );
    expect(res.status).toBe(200);
    expect(mocks.prisma.campaign.update).toHaveBeenLastCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          cyclePayoutMode: null,
          maturityWindowDays: null,
        }),
      }),
    );
  });

  it("rejects an unrecognized cyclePayoutMode value with 400", async () => {
    const res = await PATCH(patchReq({ cyclePayoutMode: "SOMETHING_ELSE" }));
    expect(res.status).toBe(400);
    expect(mocks.prisma.campaign.update).not.toHaveBeenCalled();
  });

  it.each([
    [0, "below the 1-day floor"],
    [366, "above the 365-day admin bound"],
    [14.5, "non-integer"],
  ])("rejects maturityWindowDays %s (%s) with 400", async (days) => {
    const res = await PATCH(patchReq({ maturityWindowDays: days }));
    expect(res.status).toBe(400);
    expect(mocks.prisma.campaign.update).not.toHaveBeenCalled();
  });

  it("a save touching stack-3 fields fires the pay-change creator notification (PAY_KEYS membership)", async () => {
    mocks.prisma.campaign.findMany.mockResolvedValue([
      { userId: "creator-1", user: { emailOnCampaignUpdates: true } },
    ]);
    mocks.prisma.campaign.updateMany.mockResolvedValue({ count: 1 });
    const res = await PATCH(patchReq({ maturityWindowDays: 30 }));
    expect(res.status).toBe(200);
    // findMany is called twice when a pay-key changes: once for propagation
    // (no name change → updateMany path) and once for the notify-recipients
    // lookup — both reads use the same brandId/replica-scoped where clause.
    expect(mocks.prisma.campaign.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ brandId: BRAND_ID }),
      }),
    );
  });

  it("a save NOT touching stack-3 fields never writes them (regression pin)", async () => {
    const res = await PATCH(patchReq({ paymentPerVideo: 30 }));
    expect(res.status).toBe(200);
    const data = mocks.prisma.campaign.update.mock.calls[0][0].data;
    expect("cyclePayoutMode" in data).toBe(false);
    expect("maturityWindowDays" in data).toBe(false);
  });
});
