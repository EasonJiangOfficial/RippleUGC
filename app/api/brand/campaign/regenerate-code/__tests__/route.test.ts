/**
 * Tests for POST /api/brand/campaign/regenerate-code — TEAM-LEVEL.
 *
 * This route was OWNER-ONLY (`requireBrandOwner`) until the product owner
 * decided in 2026-08 that "only the team can generate an invite link, not the
 * student… community and brand should match". The community sibling
 * (/api/community/invites/regenerate-code → requireCommunityLeader) has always
 * admitted OWNER *or* MANAGER, so this side was WIDENED to `requireBrandManager`
 * rather than the community side narrowed.
 *
 * The assertions below are INVERTED from the previous "a team MANAGER gets 403"
 * pin, deliberately and with the reasoning recorded. What is NOT relaxed, and is
 * pinned harder here than before: a creator/student and a staff-only
 * EDITOR/HEAD_EDITOR/VA seat still 403. Auth runs through the REAL
 * lib/brand-auth (getServerSession + BrandTeamMember resolution mocked
 * underneath), so the widening is exercised end to end rather than asserted
 * against a mocked guard.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const mocks = vi.hoisted(() => ({
  prisma: {
    user: { findUnique: vi.fn() },
    campaign: { findFirst: vi.fn(), create: vi.fn(), update: vi.fn() },
    // `requireBrandManager` re-reads the acting seat INDEPENDENTLY via
    // findFirst (defence in depth against a loosened membership query), so
    // both readers must be present for the real guard to run end to end.
    brandTeamMember: { findMany: vi.fn(), findFirst: vi.fn() },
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
  mocks.prisma.brandTeamMember.findFirst.mockResolvedValue(null);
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

  it("a team MANAGER can regenerate too — the brand now matches the community", async () => {
    // INVERTED (2026-08 owner decision). This used to assert 403 /owner access
    // required/. Rotation is a day-to-day program operation the whole TEAM
    // runs, on both lenses.
    mocks.getServerSession.mockResolvedValue({
      user: { id: "coach-1", role: "CREATOR" },
    });
    mocks.prisma.brandTeamMember.findMany.mockResolvedValue([
      { brandId: "brand-1", role: "MANAGER", brand: { orgType: "BRAND" } },
    ]);
    mocks.prisma.brandTeamMember.findFirst.mockResolvedValue({
      role: "MANAGER",
    });

    const res = await POST(req());
    expect(res.status).toBe(200);
    expect((await res.json()).inviteCode).toBe("NEWCODE1");
    // Rotation is scoped to the BRAND's campaign, never the manager's own id.
    expect(mocks.prisma.campaign.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { brandId: "brand-1", userId: "brand-1" },
      }),
    );
  });

  it("returns 403 for a user with no brand role and no team seat", async () => {
    mocks.getServerSession.mockResolvedValue({
      user: { id: "u1", role: "CREATOR" },
    });

    const res = await POST(req());
    expect(res.status).toBe(403);
    expect(mocks.prisma.campaign.update).not.toHaveBeenCalled();
  });

  it("a CREATOR who is a MEMBER of the brand still cannot rotate the code", async () => {
    // "only the team can generate an invite link, not the student". A member
    // holds a BrandMembership, never a BrandTeamMember seat, so no org session
    // resolves for them at all.
    mocks.getServerSession.mockResolvedValue({
      user: { id: "student-1", role: "CREATOR" },
    });
    mocks.prisma.brandTeamMember.findMany.mockResolvedValue([]);

    const res = await POST(req());
    expect(res.status).toBe(403);
    expect(mocks.prisma.campaign.update).not.toHaveBeenCalled();
  });

  it.each(["EDITOR", "HEAD_EDITOR", "VA"])(
    "a staff-only %s seat still cannot rotate the code (the widening stops at the team)",
    async (staffRole) => {
      mocks.getServerSession.mockResolvedValue({
        user: { id: "staff-1", role: "CREATOR" },
      });
      mocks.prisma.brandTeamMember.findMany.mockResolvedValue([
        { brandId: "brand-1", role: staffRole, brand: { orgType: "BRAND" } },
      ]);
      mocks.prisma.brandTeamMember.findFirst.mockResolvedValue({
        role: staffRole,
      });

      const res = await POST(req());
      expect(res.status).toBe(403);
      expect(mocks.prisma.campaign.update).not.toHaveBeenCalled();
    },
  );

  it("returns 401 for an unauthenticated caller", async () => {
    mocks.getServerSession.mockResolvedValue(null);

    const res = await POST(req());
    expect(res.status).toBe(401);
    expect(mocks.prisma.campaign.update).not.toHaveBeenCalled();
  });
});
