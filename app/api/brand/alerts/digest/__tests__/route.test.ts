/**
 * Tests for GET/PATCH /api/brand/alerts/digest — the brand/community-WIDE
 * bulk "Daily Discord digest" control.
 *
 * Auth runs through the REAL lib/brand-auth (requireBrandSession) the same
 * way app/api/brand/settings/__tests__/route.test.ts does — only
 * getServerSession + prisma are mocked underneath, so the real org-resolution
 * logic (brand OWNER seat vs. BrandTeamMember row) is genuinely exercised.
 *
 * NOTE (sim-vs-live gap, see CONCERNS in the final report): prisma is fully
 * mocked here, as is this repo's convention for route tests (no real
 * Postgres in the suite). The "cross-tenant" assertions below prove the
 * route CONSTRUCTS a `where: { brandId }`-scoped query and never touches a
 * foreign brandId — they do not prove row-level isolation against a real
 * multi-tenant database.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const mocks = vi.hoisted(() => ({
  prisma: {
    brandMembership: {
      count: vi.fn(),
      updateMany: vi.fn(),
    },
    brandTeamMember: { findMany: vi.fn() },
  },
  getServerSession: vi.fn(),
}));

vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));
vi.mock("next-auth", () => ({ getServerSession: mocks.getServerSession }));
vi.mock("@/lib/auth", () => ({ authOptions: { providers: [] } }));

import { GET, PATCH } from "@/app/api/brand/alerts/digest/route";

function patchReq(body: unknown): NextRequest {
  return new NextRequest("http://localhost/api/brand/alerts/digest", {
    method: "PATCH",
    body: JSON.stringify(body),
    headers: { "Content-Type": "application/json" },
  });
}

function rawPatchReq(rawBody: string): NextRequest {
  return new NextRequest("http://localhost/api/brand/alerts/digest", {
    method: "PATCH",
    body: rawBody,
    headers: { "Content-Type": "application/json" },
  });
}

/** A BRAND-role user is their own org (brandId === their own userId). */
function seedBrandOwner(brandId: string) {
  mocks.getServerSession.mockResolvedValue({
    user: { id: brandId, role: "BRAND" },
  });
}

/** A COMMUNITY org owner — same BRAND role path, different org kind, no
 * gating difference: requireBrandSession resolves brandId identically. */
function seedCommunityOwner(brandId: string) {
  mocks.getServerSession.mockResolvedValue({
    user: { id: brandId, role: "BRAND", orgType: "COMMUNITY" },
  });
}

function seedUnauthenticated() {
  mocks.getServerSession.mockResolvedValue(null);
}

function seedNoOrgSession() {
  // Authenticated, but no BRAND role and no team seat anywhere.
  mocks.getServerSession.mockResolvedValue({
    user: { id: "rando-1", role: "CREATOR" },
  });
  mocks.prisma.brandTeamMember.findMany.mockResolvedValue([]);
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.prisma.brandTeamMember.findMany.mockResolvedValue([]);
  mocks.prisma.brandMembership.updateMany.mockResolvedValue({ count: 0 });
  mocks.prisma.brandMembership.count.mockResolvedValue(0);
});

describe("GET /api/brand/alerts/digest", () => {
  it("returns enabledCount/totalCount scoped to the caller's own brand", async () => {
    seedBrandOwner("brand-1");
    mocks.prisma.brandMembership.count
      .mockResolvedValueOnce(10) // totalCount
      .mockResolvedValueOnce(6); // enabledCount

    const res = await GET();
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toEqual({ enabledCount: 6, totalCount: 10 });

    expect(mocks.prisma.brandMembership.count).toHaveBeenNthCalledWith(1, {
      where: { brandId: "brand-1" },
    });
    expect(mocks.prisma.brandMembership.count).toHaveBeenNthCalledWith(2, {
      where: { brandId: "brand-1", discordDigestEnabled: true },
    });
  });

  it("returns 401 for an unauthenticated caller", async () => {
    seedUnauthenticated();
    const res = await GET();
    expect(res.status).toBe(401);
    expect(mocks.prisma.brandMembership.count).not.toHaveBeenCalled();
  });

  it("returns 403 for an authenticated caller with no brand/community org", async () => {
    seedNoOrgSession();
    const res = await GET();
    expect(res.status).toBe(403);
    expect(mocks.prisma.brandMembership.count).not.toHaveBeenCalled();
  });

  it("works identically for a COMMUNITY org caller (org-kind-agnostic)", async () => {
    seedCommunityOwner("community-1");
    mocks.prisma.brandMembership.count
      .mockResolvedValueOnce(4)
      .mockResolvedValueOnce(4);

    const res = await GET();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ enabledCount: 4, totalCount: 4 });
    expect(mocks.prisma.brandMembership.count).toHaveBeenNthCalledWith(1, {
      where: { brandId: "community-1" },
    });
  });
});

describe("PATCH /api/brand/alerts/digest — ON path", () => {
  it("sets discordDigestEnabled=true on ALL and ONLY the caller's brand memberships (cross-tenant scoping)", async () => {
    seedBrandOwner("brand-1");
    mocks.prisma.brandMembership.updateMany.mockResolvedValue({ count: 7 });

    const res = await PATCH(patchReq({ discordDigestEnabled: true }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, updatedCount: 7 });

    expect(mocks.prisma.brandMembership.updateMany).toHaveBeenCalledTimes(1);
    expect(mocks.prisma.brandMembership.updateMany).toHaveBeenCalledWith({
      where: { brandId: "brand-1" },
      data: { discordDigestEnabled: true },
    });
  });

  it("never scopes the update to a DIFFERENT brand's id (cross-tenant negative)", async () => {
    seedBrandOwner("brand-1");
    await PATCH(patchReq({ discordDigestEnabled: true }));

    const [args] = mocks.prisma.brandMembership.updateMany.mock.calls[0];
    expect(args.where).toEqual({ brandId: "brand-1" });
    expect(args.where.brandId).not.toBe("brand-2");
  });
});

describe("PATCH /api/brand/alerts/digest — OFF path", () => {
  it("sets discordDigestEnabled=false on ALL of the caller's brand memberships, with the exact same brandId filter as the ON path", async () => {
    seedBrandOwner("brand-1");
    mocks.prisma.brandMembership.updateMany.mockResolvedValue({ count: 7 });

    const res = await PATCH(patchReq({ discordDigestEnabled: false }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, updatedCount: 7 });

    expect(mocks.prisma.brandMembership.updateMany).toHaveBeenCalledWith({
      where: { brandId: "brand-1" },
      data: { discordDigestEnabled: false },
    });
  });
});

describe("PATCH /api/brand/alerts/digest — auth", () => {
  it("returns 401 for an unauthenticated caller and writes nothing", async () => {
    seedUnauthenticated();
    const res = await PATCH(patchReq({ discordDigestEnabled: true }));
    expect(res.status).toBe(401);
    expect(mocks.prisma.brandMembership.updateMany).not.toHaveBeenCalled();
  });

  it("returns 403 for an authenticated caller with no brand/community org and writes nothing", async () => {
    seedNoOrgSession();
    const res = await PATCH(patchReq({ discordDigestEnabled: true }));
    expect(res.status).toBe(403);
    expect(mocks.prisma.brandMembership.updateMany).not.toHaveBeenCalled();
  });

  it("does NOT block a COMMUNITY org caller (no community gating — shared feature)", async () => {
    seedCommunityOwner("community-1");
    mocks.prisma.brandMembership.updateMany.mockResolvedValue({ count: 3 });

    const res = await PATCH(patchReq({ discordDigestEnabled: true }));
    expect(res.status).toBe(200);
    expect(mocks.prisma.brandMembership.updateMany).toHaveBeenCalledWith({
      where: { brandId: "community-1" },
      data: { discordDigestEnabled: true },
    });
  });
});

describe("PATCH /api/brand/alerts/digest — invalid body", () => {
  it("returns 400 and writes nothing for a non-boolean discordDigestEnabled", async () => {
    seedBrandOwner("brand-1");
    const res = await PATCH(patchReq({ discordDigestEnabled: "yes" }));
    expect(res.status).toBe(400);
    expect(mocks.prisma.brandMembership.updateMany).not.toHaveBeenCalled();
  });

  it("returns 400 and writes nothing for a missing field", async () => {
    seedBrandOwner("brand-1");
    const res = await PATCH(patchReq({}));
    expect(res.status).toBe(400);
    expect(mocks.prisma.brandMembership.updateMany).not.toHaveBeenCalled();
  });

  it("returns 400 and writes nothing for malformed JSON", async () => {
    seedBrandOwner("brand-1");
    const res = await PATCH(rawPatchReq("{not json"));
    expect(res.status).toBe(400);
    expect(mocks.prisma.brandMembership.updateMany).not.toHaveBeenCalled();
  });
});
