/**
 * PATCH /api/campaigns/[id] writes campaign pay config (paymentPerVideo,
 * cpmRate, budgetCap, etc.). An admin "viewing as" a creator must not be
 * able to move that creator's money, so this route must call
 * guardAdminImpersonation() — mirrors the pattern pinned in
 * app/api/pricing/decision/__tests__/decision-route-guards.test.ts and
 * app/api/pricing/decision/__tests__/lite.test.ts.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest, NextResponse } from "next/server";

const mocks = vi.hoisted(() => ({
  requireSession: vi.fn(),
  guardAdminImpersonation: vi.fn(),
  prisma: {
    campaign: { findFirst: vi.fn(), update: vi.fn() },
  },
  syncDrive: vi.fn(),
}));

vi.mock("@/lib/session", () => ({
  requireSession: () => mocks.requireSession(),
}));
vi.mock("@/lib/admin/impersonation", () => ({
  guardAdminImpersonation: () => mocks.guardAdminImpersonation(),
}));
vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));
vi.mock("@/lib/drive/custom-times", () => ({
  syncDriveCustomTimesForCampaigns: (...a: unknown[]) => mocks.syncDrive(...a),
}));

import { PATCH } from "@/app/api/campaigns/[id]/route";

const USER_ID = "creator-1";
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

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireSession.mockResolvedValue({ userId: USER_ID, error: null });
  mocks.guardAdminImpersonation.mockResolvedValue(null);
  mocks.syncDrive.mockResolvedValue(undefined);
  mocks.prisma.campaign.findFirst.mockResolvedValue({
    id: CAMPAIGN_ID,
    userId: USER_ID,
    brandId: null,
    brand: null,
    isMaster: false,
    tierEvaluationMode: "PER_VIDEO",
    cpmRate: null,
    cpmTiers: null,
  });
  mocks.prisma.campaign.update.mockImplementation((args: { data: Record<string, unknown> }) =>
    Promise.resolve({
      id: CAMPAIGN_ID,
      paymentPerVideo: null,
      cpmRate: null,
      budgetCap: null,
      connectedAccounts: [],
      ...args.data,
    }),
  );
});

describe("PATCH /api/campaigns/[id] — admin act-as guard", () => {
  it("refuses (403) while an admin is acting as this creator", async () => {
    mocks.guardAdminImpersonation.mockResolvedValue(
      NextResponse.json({ error: "impersonating" }, { status: 403 }),
    );

    const res = await PATCH(patchReq({ paymentPerVideo: 5 }), params());

    expect(res.status).toBe(403);
    expect(mocks.prisma.campaign.update).not.toHaveBeenCalled();
  });

  it("proceeds when not impersonating", async () => {
    const res = await PATCH(patchReq({ paymentPerVideo: 5 }), params());

    expect(res.status).toBe(200);
    expect(mocks.prisma.campaign.update).toHaveBeenCalledTimes(1);
  });
});
