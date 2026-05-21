/**
 * Tests for brand auth helpers in lib/brand-auth.ts.
 * Validates session checking, role gating, and team membership lookup.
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
const { mockPrisma, mockQueryRaw } = vi.hoisted(() => {
  const mockQueryRaw = vi.fn();
  return {
    mockQueryRaw,
    mockPrisma: { $queryRaw: mockQueryRaw },
  };
});

vi.mock("@/lib/prisma", () => ({
  prisma: mockPrisma,
}));

import { requireBrandSession, requireBrandOwner } from "@/lib/brand-auth";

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
    mockQueryRaw.mockResolvedValue([
      { brandId: "brand-xyz", role: "MANAGER" },
    ]);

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
    mockQueryRaw.mockResolvedValue([
      { brandId: "brand-xyz", role: "OWNER" },
    ]);

    const result = await requireBrandSession();

    expect(result.teamRole).toBe("OWNER");
  });

  it("returns 403 for CREATOR who is NOT a team member", async () => {
    mockGetServerSession.mockResolvedValue({
      user: { id: "creator-no-team", role: "CREATOR" },
    });
    mockQueryRaw.mockResolvedValue([]);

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
    mockQueryRaw.mockRejectedValue(new Error("DB error"));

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
    mockQueryRaw.mockResolvedValue([
      { brandId: "brand-xyz", role: "MANAGER" },
    ]);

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
    mockQueryRaw.mockResolvedValue([
      { brandId: "brand-xyz", role: "OWNER" },
    ]);

    const result = await requireBrandOwner();

    expect(result.error).toBeNull();
    expect(result.teamRole).toBe("OWNER");
    expect(result.brandId).toBe("brand-xyz");
  });
});
