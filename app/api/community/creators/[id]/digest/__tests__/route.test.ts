/**
 * Tests for GET/PATCH /api/community/creators/[id]/digest — the per-creator
 * COMMUNITY digest toggle, the community sibling of
 * /api/brand/creators/[id]/digest.
 *
 * Auth runs through the REAL lib/community/auth (requireCommunityLeader). The
 * key IDOR property under test: a member of the caller's BRAND team who is NOT
 * a member of the caller's COMMUNITY org gets a 404 here (the community
 * resolution + membership check reject them), where the brand endpoint —
 * resolving the brand-preferred org — would have written to the brand row.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const mocks = vi.hoisted(() => ({
  prisma: {
    brandMembership: { findUnique: vi.fn(), update: vi.fn() },
    brandTeamMember: { findMany: vi.fn() },
    user: { findUnique: vi.fn() },
  },
  getServerSession: vi.fn(),
  resolveDigestDiscordStatus: vi.fn(),
}));

vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));
vi.mock("next-auth", () => ({ getServerSession: mocks.getServerSession }));
vi.mock("@/lib/auth", () => ({ authOptions: { providers: [] } }));
vi.mock("@/lib/community/discord-digest", () => ({
  resolveDigestDiscordStatus: mocks.resolveDigestDiscordStatus,
}));

import { GET, PATCH } from "@/app/api/community/creators/[id]/digest/route";

function params(id: string) {
  return { params: Promise.resolve({ id }) };
}

function patchReq(body: unknown): NextRequest {
  return new NextRequest("http://localhost/api/community/creators/c1/digest", {
    method: "PATCH",
    body: JSON.stringify(body),
    headers: { "Content-Type": "application/json" },
  });
}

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

function seedDualManager(userId: string, communityId: string) {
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

function seedBrandOrgResolution(id: string) {
  mocks.getServerSession.mockResolvedValue({ user: { id, role: "BRAND" } });
  mocks.prisma.user.findUnique.mockResolvedValue({
    role: "BRAND",
    orgType: "BRAND",
    brandName: "Acme Brand",
  });
}

/**
 * Resolves as an org OWNER (BRAND-role token) but the DB org row is
 * INCONSISTENT: orgType COMMUNITY yet role is NOT BRAND. requireCommunityLeader
 * must 403 on the role half of its fail-safe (lib/community/auth.ts:97).
 */
function seedInconsistentRoleOrg(orgId: string) {
  mocks.getServerSession.mockResolvedValue({ user: { id: orgId, role: "BRAND" } });
  mocks.prisma.user.findUnique.mockResolvedValue({
    role: "CREATOR",
    orgType: "COMMUNITY",
    brandName: "Acme Community",
  });
}

function seedUnauthenticated() {
  mocks.getServerSession.mockResolvedValue(null);
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.prisma.brandTeamMember.findMany.mockResolvedValue([]);
  mocks.prisma.user.findUnique.mockResolvedValue(null);
  mocks.resolveDigestDiscordStatus.mockResolvedValue({
    connected: true,
    channelMapped: true,
  });
});

describe("GET /api/community/creators/[id]/digest", () => {
  it("returns the member's digest flag + discord readiness, scoped to the community", async () => {
    seedCommunityOwner("comm-1");
    mocks.prisma.brandMembership.findUnique
      .mockResolvedValueOnce({ id: "m1" }) // isMember
      .mockResolvedValueOnce({ discordDigestEnabled: true }); // status read

    const res = await GET(new NextRequest("http://localhost"), params("c1"));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      discordDigestEnabled: true,
      discord: { connected: true, channelMapped: true },
    });
    expect(mocks.resolveDigestDiscordStatus).toHaveBeenCalledWith("comm-1", "c1");
  });

  it("returns 404 (IDOR-safe) when [id] is not a member of the caller's community", async () => {
    seedCommunityOwner("comm-1");
    mocks.prisma.brandMembership.findUnique.mockResolvedValueOnce(null);

    const res = await GET(
      new NextRequest("http://localhost"),
      params("brand-only-creator"),
    );
    expect(res.status).toBe(404);
    expect(mocks.resolveDigestDiscordStatus).not.toHaveBeenCalled();
  });

  it("returns 401 for an unauthenticated caller", async () => {
    seedUnauthenticated();
    const res = await GET(new NextRequest("http://localhost"), params("c1"));
    expect(res.status).toBe(401);
    expect(mocks.prisma.brandMembership.findUnique).not.toHaveBeenCalled();
  });

  it("returns 403 when the resolved org is a BRAND", async () => {
    seedBrandOrgResolution("brand-1");
    const res = await GET(new NextRequest("http://localhost"), params("c1"));
    expect(res.status).toBe(403);
    expect(mocks.prisma.brandMembership.findUnique).not.toHaveBeenCalled();
  });

  it("returns 403 when the DB org row's role is not BRAND (stale/inconsistent row) and reads nothing", async () => {
    seedInconsistentRoleOrg("comm-1");
    const res = await GET(new NextRequest("http://localhost"), params("c1"));
    expect(res.status).toBe(403);
    expect(mocks.prisma.brandMembership.findUnique).not.toHaveBeenCalled();
  });
});

describe("PATCH /api/community/creators/[id]/digest", () => {
  it("updates ONLY this creator's community membership row (scoped by resolved communityId + creatorId)", async () => {
    seedCommunityOwner("comm-1");
    mocks.prisma.brandMembership.findUnique.mockResolvedValueOnce({ id: "m1" });
    mocks.prisma.brandMembership.update.mockResolvedValueOnce({});

    const res = await PATCH(patchReq({ discordDigestEnabled: true }), params("c1"));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    expect(mocks.prisma.brandMembership.update).toHaveBeenCalledWith({
      where: { brandId_creatorId: { brandId: "comm-1", creatorId: "c1" } },
      data: { discordDigestEnabled: true },
    });
  });

  it("scopes the write to the COMMUNITY org for a dual brand+community manager", async () => {
    seedDualManager("dual-1", "comm-1");
    mocks.prisma.brandMembership.findUnique.mockResolvedValueOnce({ id: "m1" });
    mocks.prisma.brandMembership.update.mockResolvedValueOnce({});

    const res = await PATCH(patchReq({ discordDigestEnabled: false }), params("c1"));
    expect(res.status).toBe(200);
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
    expect(mocks.prisma.brandMembership.update).toHaveBeenCalledWith({
      where: { brandId_creatorId: { brandId: "comm-1", creatorId: "c1" } },
      data: { discordDigestEnabled: false },
    });
  });

  it("returns 404 and writes nothing when [id] is a BRAND-only creator (not a community member)", async () => {
    seedCommunityOwner("comm-1");
    mocks.prisma.brandMembership.findUnique.mockResolvedValueOnce(null);

    const res = await PATCH(
      patchReq({ discordDigestEnabled: true }),
      params("brand-only-creator"),
    );
    expect(res.status).toBe(404);
    expect(mocks.prisma.brandMembership.update).not.toHaveBeenCalled();
  });

  it("returns 403 and writes nothing when the resolved org is a BRAND", async () => {
    seedBrandOrgResolution("brand-1");
    const res = await PATCH(patchReq({ discordDigestEnabled: true }), params("c1"));
    expect(res.status).toBe(403);
    expect(mocks.prisma.brandMembership.update).not.toHaveBeenCalled();
  });

  it("returns 401 and writes nothing for an unauthenticated caller", async () => {
    seedUnauthenticated();
    const res = await PATCH(patchReq({ discordDigestEnabled: true }), params("c1"));
    expect(res.status).toBe(401);
    expect(mocks.prisma.brandMembership.update).not.toHaveBeenCalled();
  });

  it("returns 400 and writes nothing for a non-boolean discordDigestEnabled", async () => {
    seedCommunityOwner("comm-1");
    mocks.prisma.brandMembership.findUnique.mockResolvedValueOnce({ id: "m1" });

    const res = await PATCH(patchReq({ discordDigestEnabled: "yes" }), params("c1"));
    expect(res.status).toBe(400);
    expect(mocks.prisma.brandMembership.update).not.toHaveBeenCalled();
  });
});
