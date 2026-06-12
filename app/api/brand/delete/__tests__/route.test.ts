/**
 * Tests for DELETE /api/brand/delete — OWNER-ONLY brand deletion.
 *
 * Deleting the brand destroys the entire org (cascades to campaigns, pay
 * cycles, payments, team seats), so a team MANAGER must 403 via
 * requireBrandOwner. Auth runs through the REAL lib/brand-auth
 * (getServerSession + BrandTeamMember resolution mocked underneath); the
 * admin-impersonation guard is mocked to its pass-through (its blocking
 * behavior is pinned in lib/admin/__tests__/impersonation-guardrails.test.ts).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const mocks = vi.hoisted(() => ({
  prisma: {
    user: { findUnique: vi.fn(), delete: vi.fn() },
    brandTeamMember: { findMany: vi.fn() },
  },
  getServerSession: vi.fn(),
  guard: vi.fn(),
}));

vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));
vi.mock("next-auth", () => ({ getServerSession: mocks.getServerSession }));
vi.mock("@/lib/auth", () => ({ authOptions: { providers: [] } }));
vi.mock("@/lib/admin/impersonation", () => ({
  guardAdminImpersonation: () => mocks.guard(),
  // Consumed by resolveEffectiveSession inside the real brand-auth path:
  // no act-as cookie → the original session is used untouched.
  readAdminImpersonationClaim: vi.fn(async () => null),
  validateAdminImpersonationClaimForSession: vi.fn(async () => null),
}));

import { DELETE } from "@/app/api/brand/delete/route";

function delReq(body: unknown): NextRequest {
  return new NextRequest("http://localhost/api/brand/delete", {
    method: "DELETE",
    body: JSON.stringify(body),
    headers: { "Content-Type": "application/json" },
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.guard.mockResolvedValue(null);
  mocks.prisma.brandTeamMember.findMany.mockResolvedValue([]);
  mocks.prisma.user.delete.mockResolvedValue({});
});

describe("DELETE /api/brand/delete", () => {
  it("the owner can delete the brand with the confirmation string", async () => {
    mocks.getServerSession.mockResolvedValue({
      user: { id: "brand-1", role: "BRAND" },
    });

    const res = await DELETE(delReq({ confirm: "DELETE" }));
    expect(res.status).toBe(200);
    expect(mocks.prisma.user.delete).toHaveBeenCalledWith({
      where: { id: "brand-1" },
    });
  });

  it("a team MANAGER gets 403 (owner-only) and nothing is deleted", async () => {
    mocks.getServerSession.mockResolvedValue({
      user: { id: "coach-1", role: "CREATOR" },
    });
    mocks.prisma.brandTeamMember.findMany.mockResolvedValue([
      { brandId: "brand-1", role: "MANAGER", brand: { orgType: "BRAND" } },
    ]);

    const res = await DELETE(delReq({ confirm: "DELETE" }));
    expect(res.status).toBe(403);
    expect((await res.json()).error).toMatch(/owner access required/i);
    expect(mocks.prisma.user.delete).not.toHaveBeenCalled();
  });

  it("returns 403 for a user with no brand role and no team seat", async () => {
    mocks.getServerSession.mockResolvedValue({
      user: { id: "u1", role: "CREATOR" },
    });

    const res = await DELETE(delReq({ confirm: "DELETE" }));
    expect(res.status).toBe(403);
    expect(mocks.prisma.user.delete).not.toHaveBeenCalled();
  });

  it("still requires the confirmation string (400 otherwise)", async () => {
    mocks.getServerSession.mockResolvedValue({
      user: { id: "brand-1", role: "BRAND" },
    });

    const res = await DELETE(delReq({ confirm: "nope" }));
    expect(res.status).toBe(400);
    expect(mocks.prisma.user.delete).not.toHaveBeenCalled();
  });
});
