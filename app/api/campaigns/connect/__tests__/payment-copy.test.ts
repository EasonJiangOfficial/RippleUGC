/**
 * Payment-field copy fidelity for POST /api/campaigns/connect.
 *
 * The creator's replicated campaign is what lib/sync/campaign-pay-snapshot.ts
 * snapshots from at sync time, so BOTH the create and the re-link paths must
 * copy the FULL payment field set from the brand master: paymentPerVideo,
 * basePayMinViews, viewBonuses, viewBonusMode, cpmRate, cpmViewUnit,
 * cpmCapViews, cpmTiers. The original code omitted basePayMinViews and
 * viewBonusMode, so new joiners snapshotted creator-copy DEFAULTS (no
 * min-views gate, REPLACE mode) instead of the brand's actual deal terms
 * (Codex HIGH, PR #280).
 *
 * Also pins the Decimal hygiene fix (Codex LOW): both response paths must
 * serialize cpmRate (a Decimal money column) to a plain number.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { Prisma } from "@prisma/client";

const requireSessionMock = vi.fn();
const canCreateCampaignMock = vi.fn();

const userFindUniqueMock = vi.fn();
const campaignFindUniqueMock = vi.fn();
const campaignFindFirstMock = vi.fn();
const campaignCreateMock = vi.fn();
const campaignUpdateMock = vi.fn();
const brandMembershipUpsertMock = vi.fn();

vi.mock("@/lib/session", () => ({
  requireSession: () => requireSessionMock(),
}));

vi.mock("@/lib/plan", () => ({
  canCreateCampaign: (...a: unknown[]) => canCreateCampaignMock(...a),
}));

vi.mock("@/lib/brand-inspiration", () => ({
  autoAddBrandCreatorsAsInspirationSources: vi.fn(async () => undefined),
  syncGroupInspirationForCreator: vi.fn(async () => undefined),
  syncBrandInspirationForCreator: vi.fn(async () => undefined),
}));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    user: { findUnique: (a: unknown) => userFindUniqueMock(a), updateMany: async () => ({ count: 1 }) },
    campaign: {
      findUnique: (a: unknown) => campaignFindUniqueMock(a),
      findFirst: (a: unknown) => campaignFindFirstMock(a),
      create: (a: unknown) => campaignCreateMock(a),
      update: (a: unknown) => campaignUpdateMock(a),
    },
    brandMembership: { upsert: (a: unknown) => brandMembershipUpsertMock(a) },
  },
}));

import { POST } from "../route";

const CREATOR_ID = "creator-1";
const BRAND_ID = "brand-1";

const VIEW_BONUSES = [{ views: 100_000, bonus: 150 }];
const CPM_TIERS = [{ views: 500_000, ratePerUnit: 1.5 }];

function connectReq(inviteCode = "ACME1234"): NextRequest {
  return new NextRequest("http://localhost/api/campaigns/connect", {
    method: "POST",
    body: JSON.stringify({ inviteCode }),
    headers: { "content-type": "application/json" },
  });
}

/** Brand master campaign with EVERY payment component configured. */

function mockJoinFindFirst(existing: Record<string, unknown> | null = null) {
  campaignFindFirstMock.mockImplementation((args: { where?: Record<string, unknown> }) => {
    if (args?.where?.id) return Promise.resolve(brandCampaign());
    return Promise.resolve(existing);
  });
}

function brandCampaign() {
  return {
    id: "brand-camp-1",
    brandId: BRAND_ID,
    name: "Acme UGC Program",
    description: "",
    color: "#fff",
    inviteCode: "ACME1234",
    paymentPerVideo: new Prisma.Decimal(50),
    basePayMinViews: 10_000,
    viewBonuses: VIEW_BONUSES,
    viewBonusMode: "ADD",
    cpmRate: new Prisma.Decimal("2.5"),
    cpmViewUnit: 1000,
    cpmCapViews: 500_000,
    cpmTiers: CPM_TIERS,
    brand: { id: BRAND_ID, brandName: "Acme" },
  };
}

/** Every payment field the creator copy must receive from the brand master. */
const FULL_PAYMENT_COPY = {
  paymentPerVideo: new Prisma.Decimal(50),
  basePayMinViews: 10_000,
  viewBonuses: VIEW_BONUSES,
  viewBonusMode: "ADD",
  cpmRate: new Prisma.Decimal("2.5"),
  cpmViewUnit: 1000,
  cpmCapViews: 500_000,
  cpmTiers: CPM_TIERS,
};

beforeEach(() => {
  vi.clearAllMocks();
  requireSessionMock.mockResolvedValue({ userId: CREATOR_ID, error: null });
  userFindUniqueMock.mockResolvedValue({ role: "CREATOR" });
  campaignFindUniqueMock.mockResolvedValue(brandCampaign());
  brandMembershipUpsertMock.mockResolvedValue({});
  canCreateCampaignMock.mockResolvedValue({ allowed: true });
});

describe("POST /api/campaigns/connect — full payment field copy", () => {
  it("create path copies ALL payment fields (incl. basePayMinViews + viewBonusMode)", async () => {
    mockJoinFindFirst(null);
    campaignCreateMock.mockResolvedValue({
      id: "new-camp-1",
      name: "Acme UGC Program",
      ...FULL_PAYMENT_COPY,
    });

    const res = await POST(connectReq());

    expect(res.status).toBe(201);
    expect(campaignCreateMock).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining(FULL_PAYMENT_COPY),
      }),
    );
  });

  it("re-link path copies ALL payment fields (incl. basePayMinViews + viewBonusMode)", async () => {
    mockJoinFindFirst({ id: "existing-1", brandId: null, masterCampaignId: null });
    campaignUpdateMock.mockResolvedValue({
      id: "existing-1",
      name: "Acme UGC Program",
      ...FULL_PAYMENT_COPY,
    });

    const res = await POST(connectReq());

    expect(res.status).toBe(200);
    expect(campaignUpdateMock).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining(FULL_PAYMENT_COPY),
      }),
    );
  });

  it("serializes cpmRate + paymentPerVideo as plain numbers in the create response", async () => {
    mockJoinFindFirst(null);
    campaignCreateMock.mockResolvedValue({
      id: "new-camp-1",
      name: "Acme UGC Program",
      ...FULL_PAYMENT_COPY,
    });

    const res = await POST(connectReq());
    const json = await res.json();

    expect(json.campaign.paymentPerVideo).toBe(50);
    expect(json.campaign.cpmRate).toBe(2.5);
  });

  it("serializes cpmRate + paymentPerVideo as plain numbers in the re-link response", async () => {
    mockJoinFindFirst({ id: "existing-1", brandId: null, masterCampaignId: null });
    campaignUpdateMock.mockResolvedValue({
      id: "existing-1",
      name: "Acme UGC Program",
      ...FULL_PAYMENT_COPY,
    });

    const res = await POST(connectReq());
    const json = await res.json();

    expect(json.campaign.paymentPerVideo).toBe(50);
    expect(json.campaign.cpmRate).toBe(2.5);
  });
});
