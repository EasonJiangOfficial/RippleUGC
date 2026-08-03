/**
 * Tests for brand auth helpers in lib/brand-auth.ts.
 * Validates session checking, role gating, and team membership lookup —
 * including the DETERMINISTIC multi-org resolution (Bugbot: the previous
 * LIMIT 1 with no ORDER BY made the resolved org arbitrary for users on
 * more than one staff team).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

// ── Mock next-auth ─────────────────────────────────────────────────────────
const mockGetServerSession = vi.hoisted(() => vi.fn());

vi.mock("next-auth", () => ({
  getServerSession: (...args: unknown[]) => mockGetServerSession(...args),
}));

vi.mock("@/lib/auth", () => ({
  authOptions: { providers: [] },
}));

// ── Mock Prisma ────────────────────────────────────────────────────────────
const { mockPrisma, mockFindMany } = vi.hoisted(() => {
  const mockFindMany = vi.fn();
  return {
    mockFindMany,
    mockPrisma: { brandTeamMember: { findMany: mockFindMany } },
  };
});

vi.mock("@/lib/prisma", () => ({
  prisma: mockPrisma,
}));

import {
  requireBrandSession,
  requireBrandOwner,
  requireOrgSession,
} from "@/lib/brand-auth";

/** Membership row in the shape the new findMany select returns. */
function row(brandId: string, role: string, orgType: "BRAND" | "COMMUNITY") {
  return { brandId, role, brand: { orgType } };
}

describe("requireBrandSession", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("returns 401 error when no session exists", async () => {
    mockGetServerSession.mockResolvedValue(null);

    const result = await requireBrandSession();

    expect(result.error).not.toBeNull();
    expect(result.userId).toBeNull();
    expect(result.brandId).toBeNull();
    const errorResponse = result.error!;
    const body = await errorResponse.json();
    expect(body.error).toBe("Unauthorized");
    expect(errorResponse.status).toBe(401);
  });

  it("returns 401 when session has no user", async () => {
    mockGetServerSession.mockResolvedValue({ user: null });

    const result = await requireBrandSession();
    expect(result.error).not.toBeNull();
    expect(result.error!.status).toBe(401);
  });

  it("returns brandId = userId and OWNER role for BRAND role user", async () => {
    mockGetServerSession.mockResolvedValue({
      user: { id: "brand-user-1", role: "BRAND" },
    });

    const result = await requireBrandSession();

    expect(result.error).toBeNull();
    expect(result.userId).toBe("brand-user-1");
    expect(result.brandId).toBe("brand-user-1");
    expect(result.teamRole).toBe("OWNER");
  });

  it("returns correct brandId and role for CREATOR who is a BrandTeamMember", async () => {
    mockGetServerSession.mockResolvedValue({
      user: { id: "creator-1", role: "CREATOR" },
    });
    mockFindMany.mockResolvedValue([row("brand-xyz", "MANAGER", "BRAND")]);

    const result = await requireBrandSession();

    expect(result.error).toBeNull();
    expect(result.userId).toBe("creator-1");
    expect(result.brandId).toBe("brand-xyz");
    expect(result.teamRole).toBe("MANAGER");
  });

  it("returns OWNER teamRole when team member role is OWNER", async () => {
    mockGetServerSession.mockResolvedValue({
      user: { id: "creator-1", role: "CREATOR" },
    });
    mockFindMany.mockResolvedValue([row("brand-xyz", "OWNER", "BRAND")]);

    const result = await requireBrandSession();

    expect(result.teamRole).toBe("OWNER");
  });

  it("queries memberships with a DETERMINISTIC order (oldest invite first)", async () => {
    mockGetServerSession.mockResolvedValue({
      user: { id: "creator-1", role: "CREATOR" },
    });
    mockFindMany.mockResolvedValue([row("brand-xyz", "MANAGER", "BRAND")]);

    await requireBrandSession();

    // The `role` predicate is the C1 fix (staff-only seats never resolve an org
    // session) — asserted here so the where-clause shape stays pinned.
    expect(mockFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { userId: "creator-1", role: { in: ["OWNER", "MANAGER"] } },
        orderBy: [{ invitedAt: "asc" }, { id: "asc" }],
      }),
    );
  });

  it("prefers the BRAND-org membership for a multi-org member regardless of row order", async () => {
    mockGetServerSession.mockResolvedValue({
      user: { id: "dual-coach", role: "CREATOR" },
    });
    // Community membership is OLDER (sorts first) — brand must still win.
    mockFindMany.mockResolvedValue([
      row("community-1", "OWNER", "COMMUNITY"),
      row("brand-1", "MANAGER", "BRAND"),
    ]);

    const result = await requireBrandSession();

    expect(result.error).toBeNull();
    expect(result.brandId).toBe("brand-1");
    expect(result.teamRole).toBe("MANAGER");
  });

  it("falls back to the community org when the member has ONLY community memberships", async () => {
    mockGetServerSession.mockResolvedValue({
      user: { id: "community-coach", role: "CREATOR" },
    });
    mockFindMany.mockResolvedValue([row("community-1", "MANAGER", "COMMUNITY")]);

    const result = await requireBrandSession();

    expect(result.error).toBeNull();
    expect(result.brandId).toBe("community-1");
  });

  it("returns 403 for CREATOR who is NOT a team member", async () => {
    mockGetServerSession.mockResolvedValue({
      user: { id: "creator-no-team", role: "CREATOR" },
    });
    mockFindMany.mockResolvedValue([]);

    const result = await requireBrandSession();

    expect(result.error).not.toBeNull();
    const body = await result.error!.json();
    expect(body.error).toBe("Forbidden");
    expect(result.error!.status).toBe(403);
  });

  it("returns 403 when DB query for team membership fails", async () => {
    mockGetServerSession.mockResolvedValue({
      user: { id: "creator-1", role: "CREATOR" },
    });
    mockFindMany.mockRejectedValue(new Error("DB error"));

    const result = await requireBrandSession();

    // The catch returns [], so it should be treated as no membership
    expect(result.error).not.toBeNull();
    expect(result.error!.status).toBe(403);
  });

  it("returns 401 when session user has no id", async () => {
    mockGetServerSession.mockResolvedValue({
      user: { name: "No ID User" },
    });

    const result = await requireBrandSession();
    expect(result.error!.status).toBe(401);
  });
});

describe("requireOrgSession — org-kind scoped resolution", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("filters memberships to the requested org kind in the query", async () => {
    mockGetServerSession.mockResolvedValue({
      user: { id: "dual-coach", role: "CREATOR" },
    });
    mockFindMany.mockResolvedValue([row("community-1", "MANAGER", "COMMUNITY")]);

    const result = await requireOrgSession("COMMUNITY");

    expect(mockFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          userId: "dual-coach",
          role: { in: ["OWNER", "MANAGER"] },
          brand: { orgType: "COMMUNITY" },
        },
      }),
    );
    expect(result.error).toBeNull();
    expect(result.brandId).toBe("community-1");
  });

  it("returns 403 when the member has no membership of the requested kind", async () => {
    mockGetServerSession.mockResolvedValue({
      user: { id: "brand-only-coach", role: "CREATOR" },
    });
    // The orgKind filter is part of the query — a brand-only member yields
    // zero COMMUNITY rows.
    mockFindMany.mockResolvedValue([]);

    const result = await requireOrgSession("COMMUNITY");

    expect(result.error).not.toBeNull();
    expect(result.error!.status).toBe(403);
  });

  it("returns the BRAND-role org itself without a membership query", async () => {
    mockGetServerSession.mockResolvedValue({
      user: { id: "org-1", role: "BRAND" },
    });

    const result = await requireOrgSession("COMMUNITY");

    expect(result.error).toBeNull();
    expect(result.brandId).toBe("org-1");
    expect(mockFindMany).not.toHaveBeenCalled();
  });
});

describe("requireBrandOwner", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("allows BRAND user (who is OWNER)", async () => {
    mockGetServerSession.mockResolvedValue({
      user: { id: "brand-1", role: "BRAND" },
    });

    const result = await requireBrandOwner();

    expect(result.error).toBeNull();
    expect(result.teamRole).toBe("OWNER");
  });

  it("returns 403 for MANAGER role team member", async () => {
    mockGetServerSession.mockResolvedValue({
      user: { id: "creator-1", role: "CREATOR" },
    });
    mockFindMany.mockResolvedValue([row("brand-xyz", "MANAGER", "BRAND")]);

    const result = await requireBrandOwner();

    expect(result.error).not.toBeNull();
    const body = await result.error!.json();
    expect(body.error).toBe("Owner access required");
    expect(result.error!.status).toBe(403);
  });

  it("returns 401 when no session", async () => {
    mockGetServerSession.mockResolvedValue(null);

    const result = await requireBrandOwner();

    expect(result.error!.status).toBe(401);
  });

  it("allows team member with OWNER role", async () => {
    mockGetServerSession.mockResolvedValue({
      user: { id: "creator-1", role: "CREATOR" },
    });
    mockFindMany.mockResolvedValue([row("brand-xyz", "OWNER", "BRAND")]);

    const result = await requireBrandOwner();

    expect(result.error).toBeNull();
    expect(result.teamRole).toBe("OWNER");
    expect(result.brandId).toBe("brand-xyz");
  });
});
