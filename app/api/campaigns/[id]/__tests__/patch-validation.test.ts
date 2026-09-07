/**
 * PATCH /api/campaigns/[id] — pay-schedule input validation (adversarial
 * review findings 4 + 5, PR #280; guards live in lib/pay-validation.ts).
 *
 * Mirrors app/api/brand/campaign/__tests__/patch-validation.test.ts for the
 * creator-side campaign editor:
 *  - duplicate cpmTiers / viewBonuses thresholds → 400 (order-dependent pay);
 *  - Infinity (JSON 1e999) / 1e300 money rates and oversized view
 *    thresholds → 400 instead of a 500 at the Decimal(12,4) write.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";
import { Prisma } from "@prisma/client";

const mocks = vi.hoisted(() => ({
  requireSession: vi.fn(),
  resolveActingUserId: vi.fn(),
  prisma: {
    campaign: { findFirst: vi.fn(), update: vi.fn() },
  },
}));

vi.mock("@/lib/session", () => ({
  requireSession: () => mocks.requireSession(),
}));
vi.mock("@/lib/community", () => ({
  resolveActingUserId: () => mocks.resolveActingUserId(),
}));
vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));
vi.mock("@/lib/storage", () => ({
  getPublicUrl: (k: string) => `https://public/${k}`,
}));
vi.mock("@/lib/campaign-delete", () => ({
  dissolveCampaign: vi.fn(),
  CampaignDeleteBlockedError: class extends Error {},
}));

import { PATCH } from "@/app/api/campaigns/[id]/route";

const USER_ID = "user-1";
const CAMPAIGN_ID = "camp-1";

function params() {
  return { params: Promise.resolve({ id: CAMPAIGN_ID }) };
}

function patchReq(body: unknown) {
  return new NextRequest(`http://localhost/api/campaigns/${CAMPAIGN_ID}`, {
    method: "PATCH",
    body: JSON.stringify(body),
    headers: { "Content-Type": "application/json" },
  });
}

function rawPatchReq(raw: string) {
  return new NextRequest(`http://localhost/api/campaigns/${CAMPAIGN_ID}`, {
    method: "PATCH",
    body: raw,
    headers: { "Content-Type": "application/json" },
  });
}

const CAMPAIGN = {
  id: CAMPAIGN_ID,
  userId: USER_ID,
  brandId: null, // creator-owned — pay fields are editable
  name: "My campaign",
  paymentPerVideo: new Prisma.Decimal(25),
  cpmRate: null,
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireSession.mockResolvedValue({ userId: USER_ID, error: null });
  mocks.prisma.campaign.findFirst.mockResolvedValue(CAMPAIGN);
  mocks.prisma.campaign.update.mockResolvedValue({
    ...CAMPAIGN,
    connectedAccounts: [],
  });
});

describe("PATCH /api/campaigns/[id] — duplicate views thresholds (finding 4)", () => {
  it("rejects duplicate cpmTiers thresholds with 400", async () => {
    const res = await PATCH(
      patchReq({
        cpmTiers: [
          { views: 500_000, ratePerUnit: 1.5 },
          { views: 500_000, ratePerUnit: 3 },
        ],
      }),
      params(),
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
      params(),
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
      params(),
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
      params(),
    );
    expect(bonusRes.status).toBe(200);
    expect(mocks.prisma.campaign.update).toHaveBeenCalledTimes(2);
  });
});

describe("PATCH /api/campaigns/[id] — bonus lanes freely combinable (owner 2026-07-22)", () => {
  // MUTATION PIN: re-adding the removed view-bonuses XOR CPM edit gate turns
  // these 200s back into 400s and fails this block.
  it("accepts a payload activating BOTH view bonuses and CPM", async () => {
    const res = await PATCH(
      patchReq({
        cpmRate: 2,
        viewBonuses: [{ views: 100_000, bonus: 100 }],
      }),
      params(),
    );
    expect(res.status).toBe(200);
    const call = mocks.prisma.campaign.update.mock.calls[0][0];
    expect(call.data.cpmRate).toBe(2);
    expect(call.data.viewBonuses).toEqual([{ views: 100_000, bonus: 100 }]);
  });

  it("accepts activating bonuses when the CURRENT row already has CPM (both stay active)", async () => {
    mocks.prisma.campaign.findFirst.mockResolvedValue({
      ...CAMPAIGN,
      cpmRate: new Prisma.Decimal(2),
    });
    const res = await PATCH(
      patchReq({ viewBonuses: [{ views: 100_000, bonus: 100 }] }),
      params(),
    );
    expect(res.status).toBe(200);
    // The untouched CPM lane is NOT cleared by the save.
    const call = mocks.prisma.campaign.update.mock.calls[0][0];
    expect(call.data.cpmRate).toBeUndefined();
    expect(call.data.viewBonuses).toEqual([{ views: 100_000, bonus: 100 }]);
  });

  it("accepts switching lanes in one save (clears CPM, activates bonuses)", async () => {
    mocks.prisma.campaign.findFirst.mockResolvedValue({
      ...CAMPAIGN,
      cpmRate: new Prisma.Decimal(2),
    });
    const res = await PATCH(
      patchReq({
        viewBonuses: [{ views: 100_000, bonus: 100 }],
        cpmRate: null,
        cpmTiers: [],
      }),
      params(),
    );
    expect(res.status).toBe(200);
    expect(mocks.prisma.campaign.update).toHaveBeenCalled();
  });

  it("LEGACY both-active row: a notes-only save still goes through", async () => {
    mocks.prisma.campaign.findFirst.mockResolvedValue({
      ...CAMPAIGN,
      cpmRate: new Prisma.Decimal(2),
      viewBonuses: [{ views: 100_000, bonus: 100 }],
    });
    const res = await PATCH(patchReq({ notes: "hello" }), params());
    expect(res.status).toBe(200);
    expect(mocks.prisma.campaign.update).toHaveBeenCalled();
  });

  it("BRAND campaign: pay fields are stripped, so a both-lanes payload is a no-op (no 400)", async () => {
    mocks.prisma.campaign.findFirst.mockResolvedValue({
      ...CAMPAIGN,
      brandId: "brand-1",
    });
    const res = await PATCH(
      patchReq({
        cpmRate: 2,
        viewBonuses: [{ views: 100_000, bonus: 100 }],
      }),
      params(),
    );
    expect(res.status).toBe(200);
    const call = mocks.prisma.campaign.update.mock.calls[0][0];
    expect(call.data.cpmRate).toBeUndefined();
    expect(call.data.viewBonuses).toBeUndefined();
  });

  it("accepts the new cpmMode + cpmMinViews fields; rejects junk values", async () => {
    const ok = await PATCH(
      patchReq({ cpmMode: "REPLACE", cpmMinViews: 10_000 }),
      params(),
    );
    expect(ok.status).toBe(200);
    const call = mocks.prisma.campaign.update.mock.calls[0][0];
    expect(call.data.cpmMode).toBe("REPLACE");
    expect(call.data.cpmMinViews).toBe(10_000);
    for (const bad of [{ cpmMode: "NOPE" }, { cpmMinViews: -10 }]) {
      const res = await PATCH(patchReq(bad), params());
      expect(res.status).toBe(400);
    }
  });

  it("creator-OWN campaign: accepts tierEvaluationMode; rejects junk values", async () => {
    const ok = await PATCH(
      patchReq({ tierEvaluationMode: "COMBINED_BRACKETED" }),
      params(),
    );
    expect(ok.status).toBe(200);
    const call = mocks.prisma.campaign.update.mock.calls[0][0];
    expect(call.data.tierEvaluationMode).toBe("COMBINED_BRACKETED");
    for (const bad of [
      { tierEvaluationMode: "NOPE" },
      { tierEvaluationMode: "per_video" },
    ]) {
      const res = await PATCH(patchReq(bad), params());
      expect(res.status).toBe(400);
    }
  });

  it("BRAND campaign: tierEvaluationMode is STRIPPED (brand-only — creator can't change it)", async () => {
    mocks.prisma.campaign.findFirst.mockResolvedValue({
      ...CAMPAIGN,
      brandId: "brand-1",
    });
    const res = await PATCH(
      patchReq({ tierEvaluationMode: "COMBINED_FLAT" }),
      params(),
    );
    expect(res.status).toBe(200);
    const call = mocks.prisma.campaign.update.mock.calls[0][0];
    // Stripped before the DB write — a creator PATCH can never set it on a
    // brand campaign (mirrors cpmMode / cpmRate).
    expect(call.data.tierEvaluationMode).toBeUndefined();
  });
});

describe("PATCH /api/campaigns/[id] — COMBINED_FLAT monotonic-rate guard (F5)", () => {
  it("rejects COMBINED_FLAT with a tier rate BELOW the base rate (payout cliff) with 400 and no write", async () => {
    const res = await PATCH(
      patchReq({
        tierEvaluationMode: "COMBINED_FLAT",
        cpmRate: 5,
        cpmTiers: [{ views: 500_000, ratePerUnit: 1 }], // $1 < $5 base → cliff
      }),
      params(),
    );
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toMatch(/non-decreasing/i);
    expect(mocks.prisma.campaign.update).not.toHaveBeenCalled();
  });

  it("rejects a COMBINED_FLAT schedule whose tiers step DOWN between each other (400, no write)", async () => {
    const res = await PATCH(
      patchReq({
        tierEvaluationMode: "COMBINED_FLAT",
        cpmRate: 5,
        cpmTiers: [
          { views: 500_000, ratePerUnit: 8 },
          { views: 1_000_000, ratePerUnit: 6 }, // 6 < 8 → downward step
        ],
      }),
      params(),
    );
    expect(res.status).toBe(400);
    expect(mocks.prisma.campaign.update).not.toHaveBeenCalled();
  });

  it("rejects when the creator's row is ALREADY FLAT and only the tiers are patched to decrease (merge check)", async () => {
    mocks.prisma.campaign.findFirst.mockResolvedValue({
      ...CAMPAIGN,
      tierEvaluationMode: "COMBINED_FLAT",
      cpmRate: new Prisma.Decimal(5),
    });
    const res = await PATCH(
      patchReq({ cpmTiers: [{ views: 500_000, ratePerUnit: 1 }] }),
      params(),
    );
    expect(res.status).toBe(400);
    expect(mocks.prisma.campaign.update).not.toHaveBeenCalled();
  });

  it("ACCEPTS COMBINED_FLAT with non-decreasing rates (base $5 → tier $8) and writes", async () => {
    const res = await PATCH(
      patchReq({
        tierEvaluationMode: "COMBINED_FLAT",
        cpmRate: 5,
        cpmTiers: [{ views: 500_000, ratePerUnit: 8 }],
      }),
      params(),
    );
    expect(res.status).toBe(200);
    const call = mocks.prisma.campaign.update.mock.calls[0][0];
    expect(call.data.tierEvaluationMode).toBe("COMBINED_FLAT");
  });

  it("does NOT restrict COMBINED_BRACKETED — a decreasing marginal schedule stays 200 and writes", async () => {
    const res = await PATCH(
      patchReq({
        tierEvaluationMode: "COMBINED_BRACKETED",
        cpmRate: 5,
        cpmTiers: [{ views: 500_000, ratePerUnit: 1 }],
      }),
      params(),
    );
    expect(res.status).toBe(200);
    expect(mocks.prisma.campaign.update).toHaveBeenCalled();
  });

  it("does NOT restrict PER_VIDEO with a decreasing schedule (200)", async () => {
    const res = await PATCH(
      patchReq({
        tierEvaluationMode: "PER_VIDEO",
        cpmRate: 5,
        cpmTiers: [{ views: 500_000, ratePerUnit: 1 }],
      }),
      params(),
    );
    expect(res.status).toBe(200);
  });

  it("BRAND campaign: tier fields are STRIPPED, so a decreasing COMBINED_FLAT payload is a no-op (200, guard never fires)", async () => {
    mocks.prisma.campaign.findFirst.mockResolvedValue({
      ...CAMPAIGN,
      brandId: "brand-1",
    });
    const res = await PATCH(
      patchReq({
        tierEvaluationMode: "COMBINED_FLAT",
        cpmRate: 5,
        cpmTiers: [{ views: 500_000, ratePerUnit: 1 }],
      }),
      params(),
    );
    expect(res.status).toBe(200);
    const call = mocks.prisma.campaign.update.mock.calls[0][0];
    expect(call.data.tierEvaluationMode).toBeUndefined();
    expect(call.data.cpmTiers).toBeUndefined();
    expect(call.data.cpmRate).toBeUndefined();
  });
});

describe("PATCH /api/campaigns/[id] — stack 2: counting rules + retainer (creator side)", () => {
  // The pay-structure unification opened these four fields on the creator
  // route so a self-serve campaign's PayStructureForm can save view-counting
  // rules + a retainer — the SAME lanes the brand payments page has. They stay
  // brand-controlled on a brand-SPONSORED replica (stripped here), but a
  // creator's OWN campaign and a COMMUNITY-org replica own them.
  it("accepts viewAggregationMode COMBINED on a creator-OWN campaign and persists it", async () => {
    const res = await PATCH(
      patchReq({ viewAggregationMode: "COMBINED" }),
      params(),
    );
    expect(res.status).toBe(200);
    const call = mocks.prisma.campaign.update.mock.calls[0][0];
    expect(call.data.viewAggregationMode).toBe("COMBINED");
  });

  it("rejects an unknown viewAggregationMode with 400", async () => {
    const res = await PATCH(patchReq({ viewAggregationMode: "SUM" }), params());
    expect(res.status).toBe(400);
    expect(mocks.prisma.campaign.update).not.toHaveBeenCalled();
  });

  it("accepts viewFreezeDays 14 and null (inherit) on a creator-OWN campaign", async () => {
    const set = await PATCH(patchReq({ viewFreezeDays: 14 }), params());
    expect(set.status).toBe(200);
    expect(mocks.prisma.campaign.update.mock.calls[0][0].data.viewFreezeDays).toBe(14);
    const inherit = await PATCH(patchReq({ viewFreezeDays: null }), params());
    expect(inherit.status).toBe(200);
    expect(mocks.prisma.campaign.update.mock.calls[1][0].data.viewFreezeDays).toBeNull();
  });

  it.each([
    [0, "below the 1-day floor"],
    [366, "above the 365-day admin bound"],
    [14.5, "non-integer"],
  ])("rejects viewFreezeDays %s (%s) with 400", async (days) => {
    const res = await PATCH(patchReq({ viewFreezeDays: days }), params());
    expect(res.status).toBe(400);
    expect(mocks.prisma.campaign.update).not.toHaveBeenCalled();
  });

  it("accepts enabling the retainer with an amount on a creator-OWN campaign and persists both", async () => {
    const res = await PATCH(
      patchReq({ retainerEnabled: true, retainerAmount: 250 }),
      params(),
    );
    expect(res.status).toBe(200);
    const call = mocks.prisma.campaign.update.mock.calls[0][0];
    expect(call.data.retainerEnabled).toBe(true);
    expect(call.data.retainerAmount).toBe(250);
  });

  it("rejects a negative and a non-finite retainerAmount with 400", async () => {
    const neg = await PATCH(patchReq({ retainerAmount: -5 }), params());
    expect(neg.status).toBe(400);
    const inf = await PATCH(rawPatchReq('{"retainerAmount":1e999}'), params());
    expect(inf.status).toBe(400);
    expect(mocks.prisma.campaign.update).not.toHaveBeenCalled();
  });

  // THE BACKSTOP, widened to all SIX fields (2026-08). These are exactly the
  // fields the JOIN finish-commit now accepts for a NOT-sponsored master, so
  // this route is the belt to that suspenders: whatever the join wizard lets a
  // community joiner set, the brand-sponsored replica must still refuse here.
  // The flat rate is included on purpose — it is a ONE-TIME payment, so a
  // sponsored replica leaking a flatRateAmount write would be the worst of the
  // six. (The strip already deleted all six; the assertion only covered four.)
  const ALL_SIX_LANES = {
    viewAggregationMode: "COMBINED",
    viewFreezeDays: 14,
    retainerEnabled: true,
    retainerAmount: 250,
    flatRateEnabled: true,
    flatRateAmount: 400,
  } as const;

  it("BRAND-sponsored replica: all SIX fields are STRIPPED (brand-controlled) — 200, none written", async () => {
    // brandId set with no brand.orgType loaded → isBrandSponsoredReplica
    // FAIL-CLOSES to sponsored, so the strip fires (mirrors pay/hashtags).
    mocks.prisma.campaign.findFirst.mockResolvedValue({
      ...CAMPAIGN,
      brandId: "brand-1",
    });
    const res = await PATCH(patchReq({ ...ALL_SIX_LANES }), params());
    expect(res.status).toBe(200);
    const data = mocks.prisma.campaign.update.mock.calls[0][0].data;
    for (const key of Object.keys(ALL_SIX_LANES)) {
      expect(key in data).toBe(false);
    }
  });

  it("COMMUNITY-org replica: all SIX fields are KEPT (creator-owned replica)", async () => {
    // brandId set BUT brand.orgType COMMUNITY → NOT a brand-sponsored replica,
    // so the joiner owns these lanes (mirrors finish-join's gate).
    mocks.prisma.campaign.findFirst.mockResolvedValue({
      ...CAMPAIGN,
      brandId: "brand-1",
      brand: { orgType: "COMMUNITY" },
    });
    const res = await PATCH(patchReq({ ...ALL_SIX_LANES }), params());
    expect(res.status).toBe(200);
    const data = mocks.prisma.campaign.update.mock.calls[0][0].data;
    expect(data.viewAggregationMode).toBe("COMBINED");
    expect(data.viewFreezeDays).toBe(14);
    expect(data.retainerEnabled).toBe(true);
    expect(data.retainerAmount).toBe(250);
    expect(data.flatRateEnabled).toBe(true);
    expect(data.flatRateAmount).toBe(400);
  });

  it("a save writes EXACTLY the keys it was sent — no schema default may leak in", async () => {
    // Strengthened from a 4-key absence check. Naming the four fields could
    // only ever catch a regression someone introduced in those four; the real
    // hazard is generic — a `.default()` on ANY optional field in the PATCH
    // schema turns every unrelated save into a silent rewrite of a field the
    // user never touched (viewAggregationMode back to HIGHEST, tier evaluation
    // back to PER_VIDEO, the retainer off). Pinning the exact key set catches
    // that class wherever it appears, which matters more now that the shared
    // form is the single editor feeding this route from four call sites.
    const res = await PATCH(patchReq({ paymentPerVideo: 30 }), params());
    expect(res.status).toBe(200);
    const data = mocks.prisma.campaign.update.mock.calls[0][0].data;
    expect(Object.keys(data).sort()).toEqual(["paymentPerVideo"]);
  });

  it("an explicit clear PERSISTS as null/false — it is not treated as 'absent'", async () => {
    // The other half of the same seam (finding M1's server side). The shared
    // form emits all four fields in EVERY body, so turning the retainer off or
    // re-inheriting the freeze window arrives as an explicit null/false and
    // must reach the row. A schema that stripped nullish values, or a route
    // that spread only truthy keys, would make the lane un-clearable — leaving
    // (retainerEnabled: true, retainerAmount: <stale>) live in the ledger.
    const res = await PATCH(
      patchReq({
        viewFreezeDays: null,
        retainerEnabled: false,
        retainerAmount: null,
      }),
      params(),
    );
    expect(res.status).toBe(200);
    const data = mocks.prisma.campaign.update.mock.calls[0][0].data;
    expect(data.viewFreezeDays).toBeNull();
    expect(data.retainerEnabled).toBe(false);
    expect(data.retainerAmount).toBeNull();
    expect(Object.keys(data).sort()).toEqual([
      "retainerAmount",
      "retainerEnabled",
      "viewFreezeDays",
    ]);
  });
});

describe("PATCH /api/campaigns/[id] — non-finite / absurd numbers (finding 5)", () => {
  it.each([
    ['{"paymentPerVideo":1e999}', "Infinity rate"],
    ['{"cpmRate":1e999}', "Infinity CPM rate"],
    ['{"paymentPerVideo":1e300}', "1e300 rate over MAX_PAY_RATE"],
    ['{"cpmTiers":[{"views":100000,"ratePerUnit":1e300}]}', "1e300 tier rate"],
    ['{"viewBonuses":[{"views":100000,"bonus":1e300}]}', "1e300 bonus"],
    ['{"basePayMinViews":1e15}', "views over MAX_PAY_VIEWS"],
    ['{"cpmCapViews":1e15}', "cap over MAX_PAY_VIEWS"],
  ])("rejects %s (%s) with 400, never reaching the Decimal write", async (raw) => {
    const res = await PATCH(rawPatchReq(raw), params());
    expect(res.status).toBe(400);
    expect(mocks.prisma.campaign.update).not.toHaveBeenCalled();
  });
});

// Server-side dailyVideos cap (DoS hardening): the wizard clamps client-side
// (MAX_DAILY_VIDEOS, components/onboarding/wizard-core.ts — unified at 30 as
// of the 2026-07-24 small-UI batch, was 10) and the campaign detail page
// clamps to 30, but this route previously accepted ANY int >= 1 — a hostile
// dailyVideos:1e9 reaches lib/drive/custom-times.ts's
// `for (let i = 0; i < dailyVideos; i++)`, which allocates a ~1e9-element
// array (OOM). 30 mirrors the (now unified) UI clamp so no legitimate
// current behavior changes.
describe("PATCH /api/campaigns/[id] — dailyVideos server-side cap", () => {
  it("rejects dailyVideos: 1_000_000_000 with 400, no write", async () => {
    const res = await PATCH(
      patchReq({ dailyVideos: 1_000_000_000 }),
      params(),
    );
    expect(res.status).toBe(400);
    expect(mocks.prisma.campaign.update).not.toHaveBeenCalled();
  });

  it("accepts dailyVideos: 30 (the cap)", async () => {
    const res = await PATCH(patchReq({ dailyVideos: 30 }), params());
    expect(res.status).toBe(200);
    const call = mocks.prisma.campaign.update.mock.calls[0][0];
    expect(call.data.dailyVideos).toBe(30);
  });

  it("accepts dailyVideos: 10 (regression — the wizard's client-side default cap)", async () => {
    const res = await PATCH(patchReq({ dailyVideos: 10 }), params());
    expect(res.status).toBe(200);
    const call = mocks.prisma.campaign.update.mock.calls[0][0];
    expect(call.data.dailyVideos).toBe(10);
  });
});
