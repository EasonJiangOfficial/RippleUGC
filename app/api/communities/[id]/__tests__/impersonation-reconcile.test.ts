/**
 * J3-1 tenancy tests for the MEMBER-FACING route GET /api/communities/[id] — the
 * impersonation → community reconcile (CJ-7 / J2-3 binding).
 *
 * THREAT: a leader L of community A "viewing as" a member M who is ALSO shared
 * with community B must NOT read B's roster/leaderboard by opening a B-community
 * campaign id through the impersonation. The impersonation is bound to A
 * (`acting.leaderId === A`); the accessed community (derived from
 * `campaign.brandId`) is B ≠ A, so the shared reconcile guard must 404 BEFORE any
 * membership or roster read.
 *
 * The reconcile itself (lib/community/member-access.reconcileImpersonatedCommunity)
 * is REAL here — it is a pure predicate — so these assert the SEAM (404 body +
 * the roster aggregate NEVER reached), not the aggregation machinery. Only
 * resolveActingUserId, the `../aggregate` roster readers, and prisma are mocked.
 *
 * NOTE (sim-vs-live): `impersonating`/`leaderId` are injected via the
 * resolveActingUserId mock, NOT derived from a real cookie → requireBrandSession
 * → leaderId chain (that derivation is covered by lib/community/acting-user
 * tests). These tests prove the ROUTE reconciles what the resolver hands it.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

// ── resolveActingUserId (barrel import in the route). Configurable per test. ──
const mockResolveActingUserId = vi.hoisted(() => vi.fn());
vi.mock("@/lib/community", () => ({
  resolveActingUserId: () => mockResolveActingUserId(),
  COMMUNITY_ORG_TYPE: "COMMUNITY",
}));

// ── Spy on the `../aggregate` roster readers so a mismatch can be proven to
//    NEVER reach them (the leak would be them reading B's roster). ────────────
const mockAggregate = vi.hoisted(() => ({
  getCommunityMemberIds: vi.fn(),
  aggregateMembers: vi.fn(),
  buildLeaderboard: vi.fn(),
}));
vi.mock("@/app/api/communities/aggregate", () => ({
  getCommunityMemberIds: (...a: unknown[]) =>
    mockAggregate.getCommunityMemberIds(...a),
  aggregateMembers: (...a: unknown[]) => mockAggregate.aggregateMembers(...a),
  buildLeaderboard: (...a: unknown[]) => mockAggregate.buildLeaderboard(...a),
}));

const mockPrisma = vi.hoisted(() => ({
  campaign: { findUnique: vi.fn() },
  brandMembership: { findUnique: vi.fn() },
  user: { findMany: vi.fn() },
}));
vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

import { GET } from "@/app/api/communities/[id]/route";

const CAMPAIGN_ID = "campaign-b"; // a campaign owned by community B
const COMMUNITY_A = "community-a"; // the leader's OWN community (the cookie's leaderId)
const COMMUNITY_B = "community-b"; // the OTHER community the campaign belongs to
const MEMBER_M = "member-m"; // member shared across A and B

function req(window?: string): NextRequest {
  const qs = window ? `?window=${window}` : "";
  return new NextRequest(`http://localhost/api/communities/${CAMPAIGN_ID}${qs}`);
}
function ctx() {
  return { params: Promise.resolve({ id: CAMPAIGN_ID }) };
}

beforeEach(() => {
  vi.clearAllMocks();

  // The clicked campaign resolves to COMMUNITY B.
  mockPrisma.campaign.findUnique.mockResolvedValue({
    brandId: COMMUNITY_B,
    brand: {
      id: COMMUNITY_B,
      orgType: "COMMUNITY",
      brandName: "Community B",
      name: null,
    },
  });

  // Membership exists — so a MISSING reconcile would WRONGLY return 200 with B's
  // roster. This is what makes the mismatch test fail loudly if the guard is
  // absent (it does not pass by accident on a stubbed-empty membership).
  mockPrisma.brandMembership.findUnique.mockResolvedValue({ id: "mem-b" });

  // Roster aggregate returns minimal valid data for the SUCCESS paths.
  mockAggregate.getCommunityMemberIds.mockResolvedValue([MEMBER_M, "peer-b"]);
  mockPrisma.user.findMany.mockResolvedValue([
    { id: MEMBER_M, name: "M", image: null },
    { id: "peer-b", name: "Peer B", image: null },
  ]);
  mockAggregate.aggregateMembers.mockResolvedValue([
    {
      creatorId: MEMBER_M,
      name: "M",
      image: null,
      totalViews: 10,
      videoCount: 1,
      brandCount: 0,
      brands: [],
      campaigns: [],
      campaignCount: 0,
    },
    {
      creatorId: "peer-b",
      name: "Peer B",
      image: null,
      totalViews: 5,
      videoCount: 1,
      brandCount: 0,
      brands: [],
      campaigns: [],
      campaignCount: 0,
    },
  ]);
  mockAggregate.buildLeaderboard.mockReturnValue([]);
});

describe("GET /api/communities/[id] · impersonation→community reconcile (J3-1)", () => {
  it("404s (Community not found) when an impersonating leader of A opens a B-community campaign, and NEVER reads B's membership or aggregates B's roster", async () => {
    mockResolveActingUserId.mockResolvedValue({
      actingUserId: MEMBER_M, // acting as the shared member
      impersonating: true,
      leaderId: COMMUNITY_A, // bound to A, NOT the accessed B
      error: null,
    });

    const res = await GET(req(), ctx());
    const body = await res.json();

    expect(res.status).toBe(404);
    expect(body).toEqual({ error: "Community not found" });

    // The reconcile short-circuits BEFORE the membership read AND the roster
    // aggregate — B's roster is never touched.
    expect(mockPrisma.brandMembership.findUnique).not.toHaveBeenCalled();
    expect(mockAggregate.getCommunityMemberIds).not.toHaveBeenCalled();
    expect(mockAggregate.aggregateMembers).not.toHaveBeenCalled();
  });

  it("200s for an own-community view-as (leaderId === communityId) — no spurious 404", async () => {
    mockResolveActingUserId.mockResolvedValue({
      actingUserId: MEMBER_M,
      impersonating: true,
      leaderId: COMMUNITY_B, // leader is viewing THEIR OWN community's campaign
      error: null,
    });

    const res = await GET(req(), ctx());
    expect(res.status).toBe(200);
    expect(mockAggregate.getCommunityMemberIds).toHaveBeenCalledWith(COMMUNITY_B);
  });

  it("200s for a non-impersonating member (unchanged)", async () => {
    mockResolveActingUserId.mockResolvedValue({
      actingUserId: MEMBER_M,
      impersonating: false,
      leaderId: null,
      error: null,
    });

    const res = await GET(req(), ctx());
    expect(res.status).toBe(200);
    expect(mockAggregate.getCommunityMemberIds).toHaveBeenCalledWith(COMMUNITY_B);
  });

  it("403s a non-member (no impersonation) without aggregating the roster", async () => {
    mockResolveActingUserId.mockResolvedValue({
      actingUserId: "outsider",
      impersonating: false,
      leaderId: null,
      error: null,
    });
    mockPrisma.brandMembership.findUnique.mockResolvedValue(null);

    const res = await GET(req(), ctx());
    expect(res.status).toBe(403);
    expect(mockAggregate.getCommunityMemberIds).not.toHaveBeenCalled();
  });
});
