/**
 * GET /api/communities/[id] — impersonation cross-community scope
 * (VIEW-AS wave B / B4).
 *
 * Threat model: leader L runs community A (scopeOrgId). Member M ALSO belongs to
 * community B. L "views as" M. The acting id is M, so a BrandMembership(brandId=B,
 * creatorId=M) check ALONE would unlock community B for L. The wave-B guard
 * authorizes the community against the CLAIM ORG (scopeOrgId), NOT M's
 * memberships: the community must BE the org the session controls, else 403.
 * The membership lookup must never even run for a foreign community.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const mocks = vi.hoisted(() => ({
  resolveActingUserId: vi.fn(),
  prisma: {
    campaign: { findUnique: vi.fn() },
    brandMembership: { findUnique: vi.fn(), findMany: vi.fn() },
    user: { findMany: vi.fn() },
  },
  aggregateMembers: vi.fn(),
  buildLeaderboard: vi.fn(),
  getCommunityMemberIds: vi.fn(),
}));

vi.mock("@/lib/community", () => ({
  resolveActingUserId: () => mocks.resolveActingUserId(),
  COMMUNITY_ORG_TYPE: "COMMUNITY",
}));
vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));
vi.mock("@/app/api/communities/aggregate", () => ({
  aggregateMembers: (...a: unknown[]) => mocks.aggregateMembers(...a),
  buildLeaderboard: (...a: unknown[]) => mocks.buildLeaderboard(...a),
  getCommunityMemberIds: (...a: unknown[]) => mocks.getCommunityMemberIds(...a),
}));

import { GET } from "@/app/api/communities/[id]/route";

const MEMBER = "member-M";
const COMMUNITY_A = "community-A";
const COMMUNITY_B = "community-B";
const CAMPAIGN_ID = "camp-1";

function ctx() {
  return { params: Promise.resolve({ id: CAMPAIGN_ID }) };
}
function req() {
  return new NextRequest(`http://localhost/api/communities/${CAMPAIGN_ID}`);
}

/** The clicked campaign belongs to the given community org. */
function stubCommunityCampaign(communityId: string) {
  mocks.prisma.campaign.findUnique.mockResolvedValue({
    brandId: communityId,
    brand: { id: communityId, orgType: "COMMUNITY", brandName: "Pod", name: "Pod" },
  });
}

function viewingAs(boundOrg: string) {
  // Production resolveActingUserId sets scopeOrgId === leaderId === the bound
  // org; the route reconciles on leaderId, so seed both to the same value.
  mocks.resolveActingUserId.mockResolvedValue({
    actingUserId: MEMBER,
    sessionUserId: "leader-L",
    scopeOrgId: boundOrg,
    leaderId: boundOrg,
    impersonating: true,
    error: null,
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  // M IS a member of whatever community is queried (the leak this guard closes).
  mocks.prisma.brandMembership.findUnique.mockResolvedValue({ id: "mem-1" });
  mocks.getCommunityMemberIds.mockResolvedValue([MEMBER, "peer-1"]);
  mocks.prisma.user.findMany.mockResolvedValue([
    { id: MEMBER, name: "M", image: null },
    { id: "peer-1", name: "P", image: null },
  ]);
  mocks.aggregateMembers.mockResolvedValue([
    { creatorId: "peer-1", name: "P", image: null, totalViews: 10, videoCount: 1 },
  ]);
  mocks.buildLeaderboard.mockReturnValue([
    { creatorId: "peer-1", rank: 1, totalViews: 10 },
  ]);
});

describe("GET /api/communities/[id] — impersonation cross-community scope", () => {
  it("404s a leader (bound to community A) viewing M for community B — membership never checked", async () => {
    viewingAs(COMMUNITY_A);
    stubCommunityCampaign(COMMUNITY_B); // M belongs here too, but L doesn't control it

    const res = await GET(req(), ctx());
    // 404 (not 403) so a foreign community is indistinguishable from a missing one
    // — the impersonation guard must not be an existence oracle (P1-GATE2 F6).
    expect(res.status).toBe(404);
    const body = await res.json();
    expect(body.error).toMatch(/not found/i);
    // Authorization is against the claim org, NOT M's membership row.
    expect(mocks.prisma.brandMembership.findUnique).not.toHaveBeenCalled();
    expect(mocks.getCommunityMemberIds).not.toHaveBeenCalled();
  });

  it("200s when the viewed community IS the bound org (scopeOrgId === communityId)", async () => {
    viewingAs(COMMUNITY_A);
    stubCommunityCampaign(COMMUNITY_A);

    const res = await GET(req(), ctx());
    expect(res.status).toBe(200);
    // Membership was still verified for the impersonated member in THIS org.
    expect(mocks.prisma.brandMembership.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { brandId_creatorId: { brandId: COMMUNITY_A, creatorId: MEMBER } },
      }),
    );
  });

  it("self-session (not impersonating) is byte-identical: community B still authorizes via membership", async () => {
    mocks.resolveActingUserId.mockResolvedValue({
      actingUserId: MEMBER,
      sessionUserId: MEMBER,
      scopeOrgId: null,
      impersonating: false,
      error: null,
    });
    stubCommunityCampaign(COMMUNITY_B);

    const res = await GET(req(), ctx());
    expect(res.status).toBe(200);
    expect(mocks.prisma.brandMembership.findUnique).toHaveBeenCalled();
  });
});
