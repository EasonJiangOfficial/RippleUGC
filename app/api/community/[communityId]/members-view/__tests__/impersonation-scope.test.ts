/**
 * GET /api/community/[communityId]/members-view — impersonation cross-community
 * scope (VIEW-AS wave B / B4).
 *
 * Threat model: leader L runs community A (scopeOrgId). Member M ALSO belongs to
 * community B. L "views as" M, then requests community B's members-view. The
 * acting id is M, so the BrandMembership(brandId=B, creatorId=M) guard ALONE
 * would authorize it. The wave-B guard binds access to the CLAIM ORG: the target
 * community must BE scopeOrgId, else 403 — and the membership lookup for a
 * foreign community must never run.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const mocks = vi.hoisted(() => ({
  requireSession: vi.fn(),
  resolveActingUserId: vi.fn(),
  prisma: {
    user: { findUnique: vi.fn() },
    brandMembership: { findUnique: vi.fn() },
  },
  getCommunityMemberIds: vi.fn(),
  aggregateMemberLeaderboard: vi.fn(),
  buildMemberDashboard: vi.fn(),
}));

vi.mock("@/lib/session", () => ({ requireSession: () => mocks.requireSession() }));
vi.mock("@/lib/community/acting-user", () => ({
  resolveActingUserId: (id?: string) => mocks.resolveActingUserId(id),
}));
vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));
vi.mock("@/lib/community/gating", () => ({ COMMUNITY_ORG_TYPE: "COMMUNITY" }));
vi.mock("@/lib/community/member-view/aggregate", () => ({
  getCommunityMemberIds: (...a: unknown[]) => mocks.getCommunityMemberIds(...a),
  aggregateMemberLeaderboard: (...a: unknown[]) => mocks.aggregateMemberLeaderboard(...a),
}));
vi.mock("@/lib/community/member-view/dashboard", () => ({
  buildMemberDashboard: (...a: unknown[]) => mocks.buildMemberDashboard(...a),
}));
vi.mock("@/lib/brand-theme", () => ({ parseBrandThemeColors: () => null }));
vi.mock("@/lib/resolve-image", () => ({ resolveDisplayImage: () => Promise.resolve(null) }));

import { GET } from "@/app/api/community/[communityId]/members-view/route";

const LEADER = "leader-L";
const MEMBER = "member-M";
const COMMUNITY_A = "community-A";
const COMMUNITY_B = "community-B";

function ctx(communityId: string) {
  return { params: Promise.resolve({ communityId }) };
}
function call(communityId: string) {
  return GET(new NextRequest(`http://localhost/api/community/${communityId}/members-view`), ctx(communityId));
}

function viewingAs(boundOrg: string) {
  // Production resolveActingUserId sets scopeOrgId === leaderId === the bound
  // org; the route reconciles on leaderId, so seed both to the same value.
  mocks.resolveActingUserId.mockResolvedValue({
    actingUserId: MEMBER,
    sessionUserId: LEADER,
    scopeOrgId: boundOrg,
    leaderId: boundOrg,
    impersonating: true,
    error: null,
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireSession.mockResolvedValue({ userId: LEADER, error: null });
  // The requested community always exists + is a COMMUNITY, and M is a member.
  mocks.prisma.user.findUnique.mockImplementation((args: { where?: { id?: string } }) =>
    Promise.resolve({
      id: args?.where?.id,
      orgType: "COMMUNITY",
      brandName: "Pod",
      name: "Pod",
      brandColors: null,
      brandLogo: null,
    }),
  );
  mocks.prisma.brandMembership.findUnique.mockResolvedValue({ id: "mem-1" });
  mocks.getCommunityMemberIds.mockResolvedValue([MEMBER]);
  mocks.aggregateMemberLeaderboard.mockResolvedValue([
    { creatorId: MEMBER, rank: 1, totalViews: 0, videoCount: 0, isViewer: true, name: "M", image: null },
  ]);
  mocks.buildMemberDashboard.mockResolvedValue(null);
});

describe("GET members-view — impersonation cross-community scope", () => {
  it("404s a leader (bound to community A) viewing M for community B — membership never checked", async () => {
    viewingAs(COMMUNITY_A);

    const res = await call(COMMUNITY_B);
    // 404 (not 403) so a foreign community is indistinguishable from a missing one
    // — the impersonation guard must not be an existence oracle (P1-GATE2 F6).
    expect(res.status).toBe(404);
    const body = await res.json();
    expect(body.error).toMatch(/not found/i);
    expect(mocks.prisma.brandMembership.findUnique).not.toHaveBeenCalled();
    expect(mocks.aggregateMemberLeaderboard).not.toHaveBeenCalled();
  });

  it("200s when the viewed community IS the bound org (scopeOrgId === communityId)", async () => {
    viewingAs(COMMUNITY_A);

    const res = await call(COMMUNITY_A);
    expect(res.status).toBe(200);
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
    // Session user IS the member here.
    mocks.requireSession.mockResolvedValue({ userId: MEMBER, error: null });

    const res = await call(COMMUNITY_B);
    expect(res.status).toBe(200);
    expect(mocks.prisma.brandMembership.findUnique).toHaveBeenCalled();
  });
});
