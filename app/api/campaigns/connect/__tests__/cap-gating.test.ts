/**
 * Plan-cap gating for POST /api/campaigns/connect.
 *
 * Same regression as the invite-accept route: the active-only same-name lookup
 * (`findFirst({ archivedAt: null })`) ignores a SOFT-ARCHIVED same-name campaign
 * and creates a fresh ACTIVE one. That create path must enforce the SAME cap
 * POST /api/campaigns enforces (canCreateCampaign) so joining a brand campaign
 * via invite code can't push the creator over their plan's active-campaign cap.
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
  it("rejects with 403 when the creator is over their active-campaign cap", async () => {
    // No active same-name campaign → would create a new one. Creator is at cap.
    mockJoinFindFirst(null);
    canCreateCampaignMock.mockResolvedValue({
      allowed: false,
      reason: "Campaign limit reached (1 max). Delete a campaign to create a new one.",
    });

    const res = await POST(connectReq());
    const json = await res.json();

    expect(res.status).toBe(403);
    expect(json.upgradeRequired).toBe(true);
    expect(json.error).toMatch(/limit reached/i);
    expect(campaignCreateMock).not.toHaveBeenCalled();
    expect(brandMembershipUpsertMock).not.toHaveBeenCalled();
    expect(canCreateCampaignMock).toHaveBeenCalledWith(CREATOR_ID);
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
