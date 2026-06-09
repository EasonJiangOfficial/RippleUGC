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
  requireSession: vi.fn(),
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

vi.mock("@/lib/session", () => ({
  requireSession: () => mocks.requireSession(),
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
  mocks.requireSession.mockResolvedValue({ userId: BRAND_ID, error: null });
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
    const res = await PATCH(
      patchReq({
        cpmTiers: [
          { views: 500_000, ratePerUnit: 1.5 },
          { views: 1_000_000, ratePerUnit: 1 },
        ],
        viewBonuses: [
          { views: 100_000, bonus: 100 },
          { views: 250_000, bonus: 250 },
        ],
      }),
    );
    expect(res.status).toBe(200);
    expect(mocks.prisma.campaign.update).toHaveBeenCalled();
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
