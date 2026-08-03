/**
 * Tests for GET/PATCH /api/community/alerts/digest — the COMMUNITY-wide bulk
 * "Daily Discord digest" control, the community sibling of
 * /api/brand/alerts/digest.
 *
 * Auth runs through the REAL lib/community/auth (requireCommunityLeader ->
 * requireOrgSession("COMMUNITY")) — only getServerSession + prisma are mocked
 * underneath, so the genuine org-resolution logic is exercised. The
 * distinguishing property vs. the brand route: a DUAL brand+community leader
 * resolves their COMMUNITY org here (the brandTeamMember query is filtered by
 * orgType), never their brand-preferred org.
 *
 * NOTE (sim-vs-live gap): prisma is fully mocked, this repo's convention for
 * route tests (no real Postgres). These assertions prove the route CONSTRUCTS
 * a `where: { brandId: communityId }`-scoped query against the resolved
 * community id — not row-level isolation against a real multi-tenant DB.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const mocks = vi.hoisted(() => ({
  prisma: {
    brandMembership: { count: vi.fn(), updateMany: vi.fn() },
    brandTeamMember: { findMany: vi.fn() },
    user: { findUnique: vi.fn() },
  },
  getServerSession: vi.fn(),
}));

vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));
vi.mock("next-auth", () => ({ getServerSession: mocks.getServerSession }));
vi.mock("@/lib/auth", () => ({ authOptions: { providers: [] } }));

import { GET, PATCH } from "@/app/api/community/alerts/digest/route";

function patchReq(body: unknown): NextRequest {
  return new NextRequest("http://localhost/api/community/alerts/digest", {
    method: "PATCH",
    body: JSON.stringify(body),
    headers: { "Content-Type": "application/json" },
  });
}

/** A COMMUNITY org OWNER — BRAND role + COMMUNITY orgType; their own org. */
function seedCommunityOwner(communityId: string) {
  mocks.getServerSession.mockResolvedValue({
    user: { id: communityId, role: "BRAND", orgType: "COMMUNITY" },
  });
  mocks.prisma.user.findUnique.mockResolvedValue({
    role: "BRAND",
    orgType: "COMMUNITY",
    brandName: "Acme Community",
  });
}

/** A COMMUNITY-ONLY team manager (no brand membership). */
function seedCommunityManager(userId: string, communityId: string) {
  mocks.getServerSession.mockResolvedValue({
    user: { id: userId, role: "CREATOR" },
  });
  mocks.prisma.brandTeamMember.findMany.mockResolvedValue([
    { brandId: communityId, role: "MANAGER", brand: { orgType: "COMMUNITY" } },
  ]);
  mocks.prisma.user.findUnique.mockResolvedValue({
    role: "BRAND",
    orgType: "COMMUNITY",
    brandName: "Acme Community",
  });
}

/**
 * A DUAL brand+community manager. requireOrgSession("COMMUNITY") filters the
 * membership query to COMMUNITY orgs at the DB layer, so the mock returns only
 * the community row (as the real query would) — and we ALSO assert the query
 * carried the orgType filter, which is what keeps a dual-role user off their
 * brand org here.
 */
function seedDualManager(
  userId: string,
  communityId: string,
) {
  mocks.getServerSession.mockResolvedValue({
    user: { id: userId, role: "CREATOR" },
  });
  mocks.prisma.brandTeamMember.findMany.mockResolvedValue([
    { brandId: communityId, role: "MANAGER", brand: { orgType: "COMMUNITY" } },
  ]);
  mocks.prisma.user.findUnique.mockResolvedValue({
    role: "BRAND",
    orgType: "COMMUNITY",
    brandName: "Acme Community",
  });
}

function seedUnauthenticated() {
  mocks.getServerSession.mockResolvedValue(null);
}

/**
 * Authenticated, resolves as an org OWNER, but the DB org row is a real BRAND
 * org — role BRAND + orgType BRAND. requireCommunityLeader's fail-safe
 * (lib/community/auth.ts:97) must 403 on the orgType half (wrong orgType).
 */
function seedBrandOrgResolution(communityIdLikeButBrand: string) {
  mocks.getServerSession.mockResolvedValue({
    user: { id: communityIdLikeButBrand, role: "BRAND" },
  });
  mocks.prisma.user.findUnique.mockResolvedValue({
    role: "BRAND",
    orgType: "BRAND",
    brandName: "Acme Brand",
  });
}

/**
 * Authenticated, resolves as an org OWNER (BRAND-role token), but the DB org
 * row is INCONSISTENT: orgType COMMUNITY yet role is NOT BRAND (a stale/
 * corrupted row). requireCommunityLeader's fail-safe must 403 on the role half.
 */
function seedInconsistentRoleOrg(orgId: string) {
  mocks.getServerSession.mockResolvedValue({
    user: { id: orgId, role: "BRAND" },
  });
  mocks.prisma.user.findUnique.mockResolvedValue({
    role: "CREATOR",
    orgType: "COMMUNITY",
    brandName: "Acme Community",
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.prisma.brandTeamMember.findMany.mockResolvedValue([]);
  mocks.prisma.brandMembership.count.mockResolvedValue(0);
  mocks.prisma.brandMembership.updateMany.mockResolvedValue({ count: 0 });
  mocks.prisma.user.findUnique.mockResolvedValue(null);
});

describe("GET /api/community/alerts/digest — org resolution + scoping", () => {
  it("scopes counts to the community owner's own org id", async () => {
    seedCommunityOwner("comm-1");
    mocks.prisma.brandMembership.count
      .mockResolvedValueOnce(8) // totalCount
      .mockResolvedValueOnce(5); // enabledCount

    const res = await GET();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ enabledCount: 5, totalCount: 8 });
    expect(mocks.prisma.brandMembership.count).toHaveBeenNthCalledWith(1, {
      where: { brandId: "comm-1" },
    });
    expect(mocks.prisma.brandMembership.count).toHaveBeenNthCalledWith(2, {
      where: { brandId: "comm-1", discordDigestEnabled: true },
    });
  });

  it("resolves a community-only manager's community org", async () => {
    seedCommunityManager("mgr-1", "comm-1");
    mocks.prisma.brandMembership.count
      .mockResolvedValueOnce(3)
      .mockResolvedValueOnce(0);

    const res = await GET();
    expect(res.status).toBe(200);
    expect(mocks.prisma.brandMembership.count).toHaveBeenNthCalledWith(1, {
      where: { brandId: "comm-1" },
    });
  });

  it("resolves the COMMUNITY org (never the brand) for a DUAL brand+community manager", async () => {
    seedDualManager("dual-1", "comm-1");
    mocks.prisma.brandMembership.count
      .mockResolvedValueOnce(4)
      .mockResolvedValueOnce(4);

    const res = await GET();
    expect(res.status).toBe(200);
    // The org-resolution query is COMMUNITY-filtered — this is exactly what
    // keeps a dual-role user off their brand-preferred org.
    expect(mocks.prisma.brandTeamMember.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          userId: "dual-1",
          // C1: staff-only seats (EDITOR/HEAD_EDITOR/VA) never resolve an org
          // session — the allowlist is part of the query, not a post-filter.
          role: { in: ["OWNER", "MANAGER"] },
          brand: { orgType: "COMMUNITY" },
        },
      }),
    );
    // …and every downstream query is scoped to the resolved community id.
    expect(mocks.prisma.brandMembership.count).toHaveBeenNthCalledWith(1, {
      where: { brandId: "comm-1" },
    });
  });

  it("returns 401 for an unauthenticated caller and reads nothing", async () => {
    seedUnauthenticated();
    const res = await GET();
    expect(res.status).toBe(401);
    expect(mocks.prisma.brandMembership.count).not.toHaveBeenCalled();
  });

  it("returns 403 when the resolved org is a BRAND (community access required)", async () => {
    seedBrandOrgResolution("brand-1");
    const res = await GET();
    expect(res.status).toBe(403);
    expect(mocks.prisma.brandMembership.count).not.toHaveBeenCalled();
  });

  it("returns 403 when the DB org row's role is not BRAND (stale/inconsistent row) and reads nothing", async () => {
    seedInconsistentRoleOrg("comm-1");
    const res = await GET();
    expect(res.status).toBe(403);
    expect(mocks.prisma.brandMembership.count).not.toHaveBeenCalled();
  });
});

describe("PATCH /api/community/alerts/digest — bulk set + scoping", () => {
  it("sets discordDigestEnabled=true on ALL and ONLY the community's memberships", async () => {
    seedCommunityOwner("comm-1");
    mocks.prisma.brandMembership.updateMany.mockResolvedValue({ count: 6 });

    const res = await PATCH(patchReq({ discordDigestEnabled: true }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, updatedCount: 6 });
    expect(mocks.prisma.brandMembership.updateMany).toHaveBeenCalledWith({
      where: { brandId: "comm-1" },
      data: { discordDigestEnabled: true },
    });
  });

  it("sets discordDigestEnabled=false with the same community scope on the OFF path", async () => {
    seedCommunityOwner("comm-1");
    mocks.prisma.brandMembership.updateMany.mockResolvedValue({ count: 6 });

    const res = await PATCH(patchReq({ discordDigestEnabled: false }));
    expect(res.status).toBe(200);
    expect(mocks.prisma.brandMembership.updateMany).toHaveBeenCalledWith({
      where: { brandId: "comm-1" },
      data: { discordDigestEnabled: false },
    });
  });

  it("scopes the bulk update to the COMMUNITY org for a dual manager", async () => {
    seedDualManager("dual-1", "comm-1");
    mocks.prisma.brandMembership.updateMany.mockResolvedValue({ count: 2 });

    const res = await PATCH(patchReq({ discordDigestEnabled: true }));
    expect(res.status).toBe(200);
    expect(mocks.prisma.brandMembership.updateMany).toHaveBeenCalledWith({
      where: { brandId: "comm-1" },
      data: { discordDigestEnabled: true },
    });
  });

  it("returns 403 when the resolved org is a BRAND and writes nothing", async () => {
    seedBrandOrgResolution("brand-1");
    const res = await PATCH(patchReq({ discordDigestEnabled: true }));
    expect(res.status).toBe(403);
    expect(mocks.prisma.brandMembership.updateMany).not.toHaveBeenCalled();
  });

  it("returns 401 for an unauthenticated caller and writes nothing", async () => {
    seedUnauthenticated();
    const res = await PATCH(patchReq({ discordDigestEnabled: true }));
    expect(res.status).toBe(401);
    expect(mocks.prisma.brandMembership.updateMany).not.toHaveBeenCalled();
  });

  it("returns 400 and writes nothing for a non-boolean discordDigestEnabled", async () => {
    seedCommunityOwner("comm-1");
    const res = await PATCH(patchReq({ discordDigestEnabled: "yes" }));
    expect(res.status).toBe(400);
    expect(mocks.prisma.brandMembership.updateMany).not.toHaveBeenCalled();
  });
});
