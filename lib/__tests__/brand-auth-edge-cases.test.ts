/**
 * Edge case tests for brand authentication logic.
 *
 * Tests the logic extracted from lib/brand-auth.ts:
 *   - requireBrandSession: role-based access (BRAND user, team member, creator)
 *   - requireBrandOwner: owner-only access check
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

// ─── Mock next-auth ────────────────────────────────────────────────────────

const mockGetServerSession = vi.fn();

vi.mock("next-auth", () => ({
  getServerSession: (...args: unknown[]) => mockGetServerSession(...args),
}));

// ─── Mock auth options ─────────────────────────────────────────────────────

vi.mock("@/lib/auth", () => ({
  authOptions: {},
}));

// ─── Mock Prisma ───────────────────────────────────────────────────────────

const mockFindMany = vi.fn();

vi.mock("@/lib/prisma", () => ({
  prisma: {
    brandTeamMember: {
      findMany: (...args: unknown[]) => mockFindMany(...args),
    },
  },
}));

/** Membership row in the shape the findMany select returns. */
function membershipRow(
  brandId: string,
  role: string,
  orgType: "BRAND" | "COMMUNITY" = "BRAND",
) {
  return { brandId, role, brand: { orgType } };
}

// ─── Import under test ────────────────────────────────────────────────────

const { requireBrandSession, requireBrandOwner } = await import(
  "@/lib/brand-auth"
);

// ─── Tests ─────────────────────────────────────────────────────────────────

describe("Brand Auth — requireBrandSession", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("BRAND role user → returns userId as brandId with OWNER teamRole", async () => {
    mockGetServerSession.mockResolvedValue({
      user: { id: "brand_user_1", role: "BRAND" },
    });

    const result = await requireBrandSession();

    expect(result.error).toBeNull();
    expect(result.userId).toBe("brand_user_1");
    expect(result.brandId).toBe("brand_user_1");
    expect(result.teamRole).toBe("OWNER");
  });

  it("user with BrandTeamMember record (OWNER role) → teamRole is OWNER", async () => {
    mockGetServerSession.mockResolvedValue({
      user: { id: "team_member_1", role: "CREATOR" },
    });
    mockFindMany.mockResolvedValue([membershipRow("brand_ABC", "OWNER")]);

    const result = await requireBrandSession();

    expect(result.error).toBeNull();
    expect(result.userId).toBe("team_member_1");
    expect(result.brandId).toBe("brand_ABC");
    expect(result.teamRole).toBe("OWNER");
  });

  it("user with BrandTeamMember record (MANAGER role) → teamRole is MANAGER", async () => {
    mockGetServerSession.mockResolvedValue({
      user: { id: "team_member_2", role: "CREATOR" },
    });
    mockFindMany.mockResolvedValue([membershipRow("brand_ABC", "MANAGER")]);

    const result = await requireBrandSession();

    expect(result.error).toBeNull();
    expect(result.userId).toBe("team_member_2");
    expect(result.brandId).toBe("brand_ABC");
    expect(result.teamRole).toBe("MANAGER");
  });

  it("user who is both CREATOR role AND has BrandTeamMember record → returns team member context", async () => {
    // User has role CREATOR but is also a team member of a brand
    mockGetServerSession.mockResolvedValue({
      user: { id: "dual_user", role: "CREATOR" },
    });
    mockFindMany.mockResolvedValue([membershipRow("brand_XYZ", "MANAGER")]);

    const result = await requireBrandSession();

    // Should return brand team member context, not creator rejection
    expect(result.error).toBeNull();
    expect(result.userId).toBe("dual_user");
    expect(result.brandId).toBe("brand_XYZ");
    expect(result.teamRole).toBe("MANAGER");
  });

  it("user with no BRAND role and no BrandTeamMember → 403 Forbidden", async () => {
    mockGetServerSession.mockResolvedValue({
      user: { id: "plain_creator", role: "CREATOR" },
    });
    mockFindMany.mockResolvedValue([]);

    const result = await requireBrandSession();

    expect(result.error).not.toBeNull();
    expect(result.userId).toBeNull();
    expect(result.brandId).toBeNull();

    const response = result.error!;
    const body = await response.json();
    expect(response.status).toBe(403);
    expect(body.error).toBe("Forbidden");
  });

  it("no session → 401 Unauthorized", async () => {
    mockGetServerSession.mockResolvedValue(null);

    const result = await requireBrandSession();

    expect(result.error).not.toBeNull();
    const response = result.error!;
    const body = await response.json();
    expect(response.status).toBe(401);
    expect(body.error).toBe("Unauthorized");
  });
});

describe("Brand Auth — requireBrandOwner", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("MANAGER calling requireBrandOwner → 403", async () => {
    mockGetServerSession.mockResolvedValue({
      user: { id: "manager_user", role: "CREATOR" },
    });
    mockFindMany.mockResolvedValue([membershipRow("brand_ABC", "MANAGER")]);

    const result = await requireBrandOwner();

    expect(result.error).not.toBeNull();
    const response = result.error!;
    const body = await response.json();
    expect(response.status).toBe(403);
    expect(body.error).toBe("Owner access required");
  });

  it("OWNER calling requireBrandOwner → success", async () => {
    mockGetServerSession.mockResolvedValue({
      user: { id: "brand_owner", role: "BRAND" },
    });

    const result = await requireBrandOwner();

    expect(result.error).toBeNull();
    expect(result.teamRole).toBe("OWNER");
    expect(result.brandId).toBe("brand_owner");
  });

  it("team member with OWNER role calling requireBrandOwner → success", async () => {
    mockGetServerSession.mockResolvedValue({
      user: { id: "team_owner", role: "CREATOR" },
    });
    mockFindMany.mockResolvedValue([membershipRow("brand_DEF", "OWNER")]);

    const result = await requireBrandOwner();

    expect(result.error).toBeNull();
    expect(result.teamRole).toBe("OWNER");
    expect(result.brandId).toBe("brand_DEF");
  });
});
