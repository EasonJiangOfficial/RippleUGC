/**
 * Plan-cap gating for POST /api/campaigns/connect.
 *
 * ⬅️ RULING MOVED 2026-10-25. This file used to pin a 403 for a creator AT
 * their cap joining a brand UGC deal by invite code. The row that join writes is
 * a replica (`masterCampaignId` = the brand's campaign), which the cap count
 * (`ownActiveCampaignWhere`) has always left out, so it could never push the
 * creator over the cap. The cap refuses only a row the cap counts
 * (lib/campaign/deal-cap-scope.ts; handoff: "Brand (non-community) program
 * joins still run the UGC deal cap although replicas never count"), so a brand
 * join at the cap now succeeds without running the cap, like a community join
 * (#1851). The creator's OWN deal stays capped (app/api/campaigns/__tests__).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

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

function connectReq(inviteCode = "ACME1234"): NextRequest {
  return new NextRequest("http://localhost/api/campaigns/connect", {
    method: "POST",
    body: JSON.stringify({ inviteCode }),
    headers: { "content-type": "application/json" },
  });
}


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
    paymentPerVideo: 50,
    viewBonuses: null,
    brand: { id: BRAND_ID, brandName: "Acme" },
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  requireSessionMock.mockResolvedValue({ userId: CREATOR_ID, error: null });
  userFindUniqueMock.mockResolvedValue({ role: "CREATOR" });
  campaignFindUniqueMock.mockResolvedValue(brandCampaign());
  brandMembershipUpsertMock.mockResolvedValue({});
  canCreateCampaignMock.mockResolvedValue({ allowed: true });
});

describe("POST /api/campaigns/connect — plan-cap gating on new campaign", () => {
  it("joins a creator who is AT their UGC deal cap, without running the cap (the replica never counts)", async () => {
    // ⬅️ Moved 2026-10-25 from "rejects with 403 when the creator is over
    // their active-campaign cap". No active same-name campaign → a new replica.
    mockJoinFindFirst(null);
    canCreateCampaignMock.mockResolvedValue({
      allowed: false,
      reason: "Lite includes 3 UGC Deals, and you have 3.",
    });
    campaignCreateMock.mockResolvedValue({
      id: "replica-1",
      name: "Acme UGC Program",
      paymentPerVideo: 50,
    });

    const res = await POST(connectReq());
    const json = await res.json();

    expect(res.status).toBe(201);
    expect(json.upgradeRequired).toBeUndefined();
    expect(canCreateCampaignMock).not.toHaveBeenCalled();
    expect(campaignCreateMock).toHaveBeenCalledTimes(1);
    // The row it wrote is a replica of the brand's campaign: the shape the cap
    // count leaves out.
    const written = campaignCreateMock.mock.calls[0][0] as {
      data: { masterCampaignId?: unknown; brandId?: unknown };
    };
    expect(written.data.masterCampaignId).toBe("brand-camp-1");
    expect(written.data.brandId).toBe(BRAND_ID);
    expect(brandMembershipUpsertMock).toHaveBeenCalledTimes(1);
  });

  it("creates + joins when under the cap (gate passes)", async () => {
    mockJoinFindFirst(null);
    canCreateCampaignMock.mockResolvedValue({ allowed: true });
    campaignCreateMock.mockResolvedValue({
      id: "new-camp-1",
      name: "Acme UGC Program",
      paymentPerVideo: 50,
    });

    const res = await POST(connectReq());
    const json = await res.json();

    expect(res.status).toBe(201);
    expect(json.message).toMatch(/joined/i);
    expect(campaignCreateMock).toHaveBeenCalledTimes(1);
    expect(brandMembershipUpsertMock).toHaveBeenCalledTimes(1);
  });

  it("does NOT cap-check when re-linking an existing active same-name campaign", async () => {
    // Re-link adds no new active row → no cap check.
    mockJoinFindFirst({ id: "existing-1", brandId: null, masterCampaignId: null });
    campaignUpdateMock.mockResolvedValue({
      id: "existing-1",
      name: "Acme UGC Program",
      paymentPerVideo: 50,
    });

    const res = await POST(connectReq());

    expect(res.status).toBe(200);
    expect(canCreateCampaignMock).not.toHaveBeenCalled();
    expect(campaignCreateMock).not.toHaveBeenCalled();
    expect(campaignUpdateMock).toHaveBeenCalledTimes(1);
  });
});

describe("POST /api/campaigns/connect — a COMMUNITY join is not a UGC deal", () => {
  // Owner, 2026-10-23: "why is it giving me this error for joining a community,
  // it's not a ugc deal theyre differnet". A community program replica never
  // counts toward the deal cap (ownActiveCampaignWhere), so the cap must never
  // refuse the join either.
  function communityCampaign() {
    return {
      ...brandCampaign(),
      brand: { id: BRAND_ID, brandName: "User Generated Motion", orgType: "COMMUNITY" },
    };
  }

  it("joins a creator who is AT their UGC deal cap, without running the cap", async () => {
    campaignFindUniqueMock.mockResolvedValue(communityCampaign());
    campaignFindFirstMock.mockImplementation((args: { where?: Record<string, unknown> }) =>
      Promise.resolve(args?.where?.id ? communityCampaign() : null),
    );
    canCreateCampaignMock.mockResolvedValue({
      allowed: false,
      reason: "Free includes 1 UGC Deal, and you have 1.",
    });
    campaignCreateMock.mockResolvedValue({ id: "replica-1", name: "Acme UGC Program", paymentPerVideo: 50 });

    const res = await POST(connectReq());
    const json = await res.json();

    expect(res.status).toBe(201);
    expect(json.redirectTo).toBe(`/community-view/${BRAND_ID}`);
    expect(canCreateCampaignMock).not.toHaveBeenCalled();
    expect(campaignCreateMock).toHaveBeenCalledTimes(1);
  });
});
