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
      params(),
    );
    expect(res.status).toBe(200);
    expect(mocks.prisma.campaign.update).toHaveBeenCalled();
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
