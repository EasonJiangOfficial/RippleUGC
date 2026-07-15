/**
 * PATCH /api/admin/campaigns/[id] — pay-schedule input validation.
 *
 * Mirrors app/api/brand/campaign/__tests__/patch-validation.test.ts for the
 * ADMIN campaign editor. The route's header promises "same PATCH
 * /api/brand/campaign validation" — these tests pin the COMBINED_FLAT
 * monotonic-rate cliff guard (F5) on the admin path so a downward rate step
 * can never be written here either. A downward rate step under COMBINED_FLAT
 * reprices EVERY view at the lower crossed rate → a payout cliff that
 * underpays real creators; it must 400 BEFORE any DB write.
 *
 * PER_VIDEO / COMBINED_BRACKETED (marginal brackets never invert) must be
 * entirely unaffected.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";
import { Prisma } from "@prisma/client";

const mocks = vi.hoisted(() => ({
  requireAdmin: vi.fn(),
  prisma: {
    campaign: {
      findUnique: vi.fn(),
      findFirst: vi.fn(),
      findMany: vi.fn(),
      update: vi.fn(),
      updateMany: vi.fn(),
    },
    niche: { findUnique: vi.fn() },
  },
}));

vi.mock("@/lib/admin-auth", () => ({
  requireAdmin: () => mocks.requireAdmin(),
}));
vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));
// Side-effect-only collaborators (import prisma / email transports).
vi.mock("@/lib/notification-service", () => ({
  notifyCampaignPayUpdated: vi.fn().mockResolvedValue(undefined),
  notifyCampaignRetired: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("@/lib/drive/custom-times", () => ({
  syncDriveCustomTimesForCampaigns: vi.fn().mockResolvedValue(undefined),
}));

import { PATCH } from "@/app/api/admin/campaigns/[id]/route";

const CAMPAIGN_ID = "camp-1";
const OWNER_ID = "owner-1";

function params() {
  return { params: Promise.resolve({ id: CAMPAIGN_ID }) };
}

function patchReq(body: unknown) {
  return new NextRequest(`http://localhost/api/admin/campaigns/${CAMPAIGN_ID}`, {
    method: "PATCH",
    body: JSON.stringify(body),
    headers: { "Content-Type": "application/json" },
  });
}

// A non-master, creator-owned campaign (no VA fan-out, no propagation) so a
// pay-only PATCH exercises the guard and nothing else.
const CAMPAIGN = {
  id: CAMPAIGN_ID,
  userId: OWNER_ID,
  brandId: null,
  isMaster: false,
  name: "Admin Campaign",
  viewBonuses: null,
  cpmRate: null as Prisma.Decimal | null,
  cpmTiers: null as unknown,
  tierEvaluationMode: "PER_VIDEO",
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireAdmin.mockResolvedValue({ userId: "admin-1", error: null });
  mocks.prisma.campaign.findUnique.mockResolvedValue(CAMPAIGN);
  mocks.prisma.campaign.findFirst.mockResolvedValue(null);
  mocks.prisma.campaign.findMany.mockResolvedValue([]);
  mocks.prisma.campaign.update.mockResolvedValue({});
  mocks.prisma.campaign.updateMany.mockResolvedValue({ count: 0 });
  mocks.prisma.niche.findUnique.mockResolvedValue({ id: "niche-1" });
});

describe("PATCH /api/admin/campaigns/[id] — COMBINED_FLAT monotonic-rate guard (F5)", () => {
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

  it("rejects when the row is ALREADY FLAT and only the tiers are patched to decrease (merge check)", async () => {
    mocks.prisma.campaign.findUnique.mockResolvedValue({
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
    expect(mocks.prisma.campaign.update).toHaveBeenCalled();
  });
});
