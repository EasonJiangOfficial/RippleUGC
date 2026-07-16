/**
 * Tests for GET/PATCH /api/brand/creators/[id]/digest — the per-creator
 * DAILY DISCORD DIGEST toggle. Previously untested (this route only backed
 * the now-removed CreatorDigestToggleCard); it is now REUSED, unchanged, by
 * the Alerts page's per-creator digest list
 * (components/alerts/AlertsDigestCreatorList.tsx), so this coverage was
 * added to derisk that reuse.
 *
 * Auth runs through the REAL lib/brand-auth (requireBrandSession), matching
 * the sibling bulk-endpoint test's pattern.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const mocks = vi.hoisted(() => ({
  prisma: {
    brandMembership: { findUnique: vi.fn(), update: vi.fn() },
    brandTeamMember: { findMany: vi.fn() },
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

import { GET, PATCH } from "@/app/api/brand/creators/[id]/digest/route";

function params(id: string) {
  return { params: Promise.resolve({ id }) };
}

function patchReq(body: unknown): NextRequest {
  return new NextRequest("http://localhost/api/brand/creators/c1/digest", {
    method: "PATCH",
    body: JSON.stringify(body),
    headers: { "Content-Type": "application/json" },
  });
}

function seedBrandOwner(brandId: string) {
  mocks.getServerSession.mockResolvedValue({
    user: { id: brandId, role: "BRAND" },
  });
}

function seedUnauthenticated() {
  mocks.getServerSession.mockResolvedValue(null);
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.prisma.brandTeamMember.findMany.mockResolvedValue([]);
  mocks.resolveDigestDiscordStatus.mockResolvedValue({
    connected: true,
    channelMapped: true,
  });
});

describe("GET /api/brand/creators/[id]/digest", () => {
  it("returns the creator's stored digest flag + discord readiness for a real member", async () => {
    seedBrandOwner("brand-1");
    mocks.prisma.brandMembership.findUnique
      .mockResolvedValueOnce({ id: "m1" }) // isMember check
      .mockResolvedValueOnce({ discordDigestEnabled: true }); // GET select

    const res = await GET(new NextRequest("http://localhost"), params("c1"));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      discordDigestEnabled: true,
      discord: { connected: true, channelMapped: true },
    });
    expect(mocks.resolveDigestDiscordStatus).toHaveBeenCalledWith("brand-1", "c1");
  });

  it("returns 404 (IDOR-safe) when [id] is not a member of the caller's org", async () => {
    seedBrandOwner("brand-1");
    mocks.prisma.brandMembership.findUnique.mockResolvedValueOnce(null);

    const res = await GET(new NextRequest("http://localhost"), params("not-a-member"));
    expect(res.status).toBe(404);
    expect(mocks.resolveDigestDiscordStatus).not.toHaveBeenCalled();
  });

  it("returns 401 for an unauthenticated caller", async () => {
    seedUnauthenticated();
    const res = await GET(new NextRequest("http://localhost"), params("c1"));
    expect(res.status).toBe(401);
    expect(mocks.prisma.brandMembership.findUnique).not.toHaveBeenCalled();
  });
});

describe("PATCH /api/brand/creators/[id]/digest", () => {
  it("updates ONLY this creator's membership row, scoped by the resolved brandId + creatorId", async () => {
    seedBrandOwner("brand-1");
    mocks.prisma.brandMembership.findUnique.mockResolvedValueOnce({ id: "m1" });
    mocks.prisma.brandMembership.update.mockResolvedValueOnce({});

    const res = await PATCH(patchReq({ discordDigestEnabled: true }), params("c1"));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    expect(mocks.prisma.brandMembership.update).toHaveBeenCalledWith({
      where: { brandId_creatorId: { brandId: "brand-1", creatorId: "c1" } },
      data: { discordDigestEnabled: true },
    });
  });

  it("never scopes the update to a DIFFERENT creator's id (cross-row negative)", async () => {
    seedBrandOwner("brand-1");
    mocks.prisma.brandMembership.findUnique.mockResolvedValueOnce({ id: "m1" });
    await PATCH(patchReq({ discordDigestEnabled: true }), params("c1"));

    const [args] = mocks.prisma.brandMembership.update.mock.calls[0];
    expect(args.where.brandId_creatorId.creatorId).toBe("c1");
    expect(args.where.brandId_creatorId.creatorId).not.toBe("c2");
  });

  it("returns 404 and writes nothing when [id] is not a member of the caller's org", async () => {
    seedBrandOwner("brand-1");
    mocks.prisma.brandMembership.findUnique.mockResolvedValueOnce(null);

    const res = await PATCH(patchReq({ discordDigestEnabled: true }), params("not-a-member"));
    expect(res.status).toBe(404);
    expect(mocks.prisma.brandMembership.update).not.toHaveBeenCalled();
  });

  it("returns 401 and writes nothing for an unauthenticated caller", async () => {
    seedUnauthenticated();
    const res = await PATCH(patchReq({ discordDigestEnabled: true }), params("c1"));
    expect(res.status).toBe(401);
    expect(mocks.prisma.brandMembership.update).not.toHaveBeenCalled();
  });

  it("returns 400 and writes nothing for a non-boolean discordDigestEnabled", async () => {
    seedBrandOwner("brand-1");
    mocks.prisma.brandMembership.findUnique.mockResolvedValueOnce({ id: "m1" });

    const res = await PATCH(patchReq({ discordDigestEnabled: "yes" }), params("c1"));
    expect(res.status).toBe(400);
    expect(mocks.prisma.brandMembership.update).not.toHaveBeenCalled();
  });
});
