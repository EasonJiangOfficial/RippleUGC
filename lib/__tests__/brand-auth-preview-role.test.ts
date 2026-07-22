/**
 * Integration: requireOrgSession applies the preview-role cap at BOTH sites
 * that resolve an OWNER seat.
 *
 * The cap's own security invariants (org-binding, precedence, live-seat, etc.)
 * are covered in lib/org/__tests__/preview-role.test.ts. Here we mock the cap
 * to prove ONLY the wiring: requireOrgSession(orgKind) passes the resolved
 * (brandId, orgKind, currentRole) into applyPreviewRoleCap and returns its
 * result as the effective teamRole — for a BRAND-role owner AND a team seat.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const mockGetServerSession = vi.hoisted(() => vi.fn());
vi.mock("next-auth", () => ({
  getServerSession: (...a: unknown[]) => mockGetServerSession(...a),
}));
vi.mock("@/lib/auth", () => ({ authOptions: { providers: [] } }));

const { mockPrisma, mockFindMany } = vi.hoisted(() => {
  const mockFindMany = vi.fn();
  return { mockFindMany, mockPrisma: { brandTeamMember: { findMany: mockFindMany } } };
});
vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

const mockApplyCap = vi.hoisted(() => vi.fn());
vi.mock("@/lib/org/preview-role", () => ({
  applyPreviewRoleCap: (...a: unknown[]) => mockApplyCap(...a),
}));

import { requireOrgSession } from "@/lib/brand-auth";

beforeEach(() => {
  vi.resetAllMocks();
});

describe("requireOrgSession — preview-role cap wiring", () => {
  it("BRAND owner: passes (userId, orgKind, 'OWNER') to the cap and returns its capped role", async () => {
    mockGetServerSession.mockResolvedValue({ user: { id: "org-1", role: "BRAND" } });
    mockApplyCap.mockResolvedValue("MANAGER");

    const res = await requireOrgSession("BRAND");
    expect(res.error).toBeNull();
    expect(res.brandId).toBe("org-1");
    expect(res.teamRole).toBe("MANAGER");
    expect(mockApplyCap).toHaveBeenCalledWith("org-1", "BRAND", "OWNER");
  });

  it("BRAND owner off-preview: the cap returns OWNER unchanged (byte-identical)", async () => {
    mockGetServerSession.mockResolvedValue({ user: { id: "org-1", role: "BRAND" } });
    mockApplyCap.mockResolvedValue("OWNER");

    const res = await requireOrgSession("COMMUNITY");
    expect(res.teamRole).toBe("OWNER");
    expect(mockApplyCap).toHaveBeenCalledWith("org-1", "COMMUNITY", "OWNER");
  });

  it("team OWNER seat: cap receives 'OWNER' and can downgrade to MANAGER", async () => {
    mockGetServerSession.mockResolvedValue({ user: { id: "coach", role: "CREATOR" } });
    mockFindMany.mockResolvedValue([
      { brandId: "org-9", role: "OWNER", brand: { orgType: "BRAND" } },
    ]);
    mockApplyCap.mockResolvedValue("MANAGER");

    const res = await requireOrgSession("BRAND");
    expect(res.brandId).toBe("org-9");
    expect(res.teamRole).toBe("MANAGER");
    expect(mockApplyCap).toHaveBeenCalledWith("org-9", "BRAND", "OWNER");
  });

  it("team MANAGER seat: cap receives 'MANAGER' and never escalates", async () => {
    mockGetServerSession.mockResolvedValue({ user: { id: "coach", role: "CREATOR" } });
    mockFindMany.mockResolvedValue([
      { brandId: "org-9", role: "MANAGER", brand: { orgType: "BRAND" } },
    ]);
    // The real cap returns MANAGER unchanged for a non-owner input.
    mockApplyCap.mockResolvedValue("MANAGER");

    const res = await requireOrgSession("BRAND");
    expect(res.teamRole).toBe("MANAGER");
    expect(mockApplyCap).toHaveBeenCalledWith("org-9", "BRAND", "MANAGER");
  });
});
