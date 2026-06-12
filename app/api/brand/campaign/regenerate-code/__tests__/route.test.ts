/**
 * Tests for POST /api/brand/campaign/regenerate-code — OWNER-ONLY.
 *
 * Rotating the invite code instantly invalidates every outstanding invite
 * link, so a team MANAGER must 403 via requireBrandOwner. Auth runs through
 * the REAL lib/brand-auth (getServerSession + BrandTeamMember resolution
 * mocked underneath).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const mocks = vi.hoisted(() => ({
  prisma: {
    user: { findUnique: vi.fn() },
    campaign: { findFirst: vi.fn(), create: vi.fn(), update: vi.fn() },
    brandTeamMember: { findMany: vi.fn() },
  },
  getServerSession: vi.fn(),
  createId: vi.fn(() => "newcode12345"),
}));

vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));
vi.mock("next-auth", () => ({ getServerSession: mocks.getServerSession }));
vi.mock("@/lib/auth", () => ({ authOptions: { providers: [] } }));
vi.mock("@paralleldrive/cuid2", () => ({ createId: mocks.createId }));

import { POST } from "@/app/api/brand/campaign/regenerate-code/route";

function req(): NextRequest {
  return new NextRequest(
    "http://localhost/api/brand/campaign/regenerate-code",
    { method: "POST" },
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.prisma.brandTeamMember.findMany.mockResolvedValue([]);
  mocks.prisma.campaign.findFirst.mockResolvedValue({
    id: "camp-1",
    brandId: "brand-1",
    userId: "brand-1",
  });
  mocks.prisma.campaign.update.mockResolvedValue({
    id: "camp-1",
    inviteCode: "NEWCODE1",
  });
});

describe("POST /api/brand/campaign/regenerate-code", () => {
  it("the owner can regenerate the invite code", async () => {
    mocks.getServerSession.mockResolvedValue({
      user: { id: "brand-1", role: "BRAND" },
    });

    const res = await POST(req());
    expect(res.status).toBe(200);
    expect((await res.json()).inviteCode).toBe("NEWCODE1");
    // The singleton campaign resolves by the BRAND id.
    expect(mocks.prisma.campaign.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { brandId: "brand-1", userId: "brand-1" },
      }),
    );
  });

  it("a team MANAGER gets 403 (owner-only) and the code is untouched", async () => {
    mocks.getServerSession.mockResolvedValue({
      user: { id: "coach-1", role: "CREATOR" },
    });
    mocks.prisma.brandTeamMember.findMany.mockResolvedValue([
      { brandId: "brand-1", role: "MANAGER", brand: { orgType: "BRAND" } },
    ]);

    const res = await POST(req());
    expect(res.status).toBe(403);
    expect((await res.json()).error).toMatch(/owner access required/i);
    expect(mocks.prisma.campaign.update).not.toHaveBeenCalled();
  });

  it("returns 403 for a user with no brand role and no team seat", async () => {
    mocks.getServerSession.mockResolvedValue({
      user: { id: "u1", role: "CREATOR" },
    });

    const res = await POST(req());
    expect(res.status).toBe(403);
    expect(mocks.prisma.campaign.update).not.toHaveBeenCalled();
  });
});
