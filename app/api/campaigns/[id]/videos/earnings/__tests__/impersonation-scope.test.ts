/**
 * GET /api/campaigns/[id]/videos/earnings — impersonation cross-tenant scope
 * (LANE P1 hotfix).
 *
 * Threat model: leader L runs org A. Member M ALSO belongs to brand B. L uses
 * read-only "View as M". The `findFirst({ where: { id, userId: M } })` check
 * SUCCEEDS for M's brand-B campaign (M owns the row), so WITHOUT the session-
 * scope guard L reads brand-B's per-video payout breakdown. The guard rejects
 * (403) any campaign the SESSION user's org does not own/manage — mirroring the
 * blessed program-leaderboard idiom — before any PlatformPost is fetched.
 *
 * resolveActingUserId is mocked to force impersonation; the real resolver is
 * covered by acting-user.test.ts.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const resolveActingUserIdMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/community", () => ({
  resolveActingUserId: () => resolveActingUserIdMock(),
}));

const mockPrisma = vi.hoisted(() => ({
  campaign: { findFirst: vi.fn() },
  platformPost: { findMany: vi.fn() },
  brandTeamMember: { findFirst: vi.fn() },
}));
vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

import { GET } from "../route";

const LEADER = "leader-L";
const MEMBER = "member-M";
const BRAND_A = "brand-A";
const BRAND_B = "brand-B";
const CAMPAIGN_ID = "camp-1";

function req() {
  return new NextRequest(
    `http://localhost/api/campaigns/${CAMPAIGN_ID}/videos/earnings`,
  );
}
const params = { params: Promise.resolve({ id: CAMPAIGN_ID }) };

/** The campaign findFirst shape: owner + tenant columns + pay-rate fields. */
function campaignRow(brandId: string | null) {
  return {
    userId: MEMBER,
    brandId,
    paymentPerVideo: 25,
    basePayMinViews: 0,
    viewBonuses: null,
    viewBonusMode: "REPLACE",
    cpmRate: null,
    cpmViewUnit: 1000,
    cpmCapViews: null,
    cpmTiers: null,
    cpmMode: "ADD",
    cpmMinViews: null,
    tierEvaluationMode: "PER_VIDEO",
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mockPrisma.platformPost.findMany.mockResolvedValue([]);
  mockPrisma.brandTeamMember.findFirst.mockResolvedValue(null);
  // Default: leader L viewing-as member M.
  resolveActingUserIdMock.mockResolvedValue({
    actingUserId: MEMBER,
    sessionUserId: LEADER,
    impersonating: true,
    error: null,
  });
});

describe("GET /api/campaigns/[id]/videos/earnings — impersonation tenant scope", () => {
  it("rejects (403) a brand-B campaign the session leader does not control — no post read", async () => {
    mockPrisma.campaign.findFirst.mockResolvedValue(campaignRow(BRAND_B));
    mockPrisma.brandTeamMember.findFirst.mockResolvedValue(null); // L doesn't manage B

    const res = await GET(req(), params);
    expect(res.status).toBe(403);
    expect((await res.json()).error).toBe("Not authorized for this campaign");
    // No per-video earnings ever fetched for a foreign-tenant campaign.
    expect(mockPrisma.platformPost.findMany).not.toHaveBeenCalled();
    // The guard validated the SESSION user (leader L), NOT the acting member M —
    // mutation-smoke tripwire: keying on the acting id would query userId: M.
    expect(mockPrisma.brandTeamMember.findFirst).toHaveBeenCalledWith({
      where: { brandId: BRAND_B, userId: LEADER },
      select: { id: true },
    });
  });

  it("allows a campaign the session leader manages via a BrandTeamMember row (200)", async () => {
    mockPrisma.campaign.findFirst.mockResolvedValue(campaignRow(BRAND_A));
    mockPrisma.brandTeamMember.findFirst.mockResolvedValue({ id: "btm-A" });

    const res = await GET(req(), params);
    expect(res.status).toBe(200);
    // Guard passed → the breakdown read proceeds.
    expect(mockPrisma.platformPost.findMany).toHaveBeenCalled();
    expect(mockPrisma.brandTeamMember.findFirst).toHaveBeenCalledWith({
      where: { brandId: BRAND_A, userId: LEADER },
      select: { id: true },
    });
  });

  it("allows a campaign whose brand the session user OWNS (brandId === sessionUserId) with no team lookup", async () => {
    resolveActingUserIdMock.mockResolvedValue({
      actingUserId: MEMBER,
      sessionUserId: BRAND_A, // owner login: session id IS the brand id
      impersonating: true,
      error: null,
    });
    mockPrisma.campaign.findFirst.mockResolvedValue(campaignRow(BRAND_A));

    const res = await GET(req(), params);
    expect(res.status).toBe(200);
    // Owner-id short-circuit authorizes without a BrandTeamMember query.
    expect(mockPrisma.brandTeamMember.findFirst).not.toHaveBeenCalled();
  });

  it("NON-impersonation self-access is byte-identical — no guard, no team lookup, 200", async () => {
    resolveActingUserIdMock.mockResolvedValue({
      actingUserId: MEMBER,
      sessionUserId: MEMBER,
      impersonating: false,
      error: null,
    });
    // Even a brand-B campaign is the creator's OWN money off-impersonation.
    mockPrisma.campaign.findFirst.mockResolvedValue(campaignRow(BRAND_B));

    const res = await GET(req(), params);
    expect(res.status).toBe(200);
    expect(mockPrisma.brandTeamMember.findFirst).not.toHaveBeenCalled();
    expect(mockPrisma.platformPost.findMany).toHaveBeenCalled();
  });
});
