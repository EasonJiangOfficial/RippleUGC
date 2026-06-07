/**
 * Unit tests for lib/community/auth.ts — requireCommunityLeader.
 *
 * A community leader = a brand-session user (owner/team member) whose org
 * `orgType === "COMMUNITY"`. The brand session is resolved via
 * `requireBrandSession`; the org sub-type is re-verified from the DB (the token
 * may be stale). Covers: allows a COMMUNITY leader, rejects a non-leader
 * (propagates brand 401/403), rejects a brand whose org is not COMMUNITY (403).
 * Mirrors the vi.hoisted + vi.mock pattern used across the suite.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextResponse } from "next/server";

// ── Hoisted mocks ──────────────────────────────────────────────────────────
const mocks = vi.hoisted(() => ({
  prisma: {
    user: {
      findUnique: vi.fn(),
    },
  },
  requireBrandSession: vi.fn(),
}));

vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));
vi.mock("@/lib/brand-auth", () => ({
  requireBrandSession: mocks.requireBrandSession,
}));

// ── Imports (after mocks) ──────────────────────────────────────────────────
import { requireCommunityLeader } from "@/lib/community/auth";

function seedBrandOwner(brandId = "comm-1", userId = "comm-1") {
  mocks.requireBrandSession.mockResolvedValue({
    userId,
    brandId,
    teamRole: "OWNER",
    error: null,
  });
}

describe("lib/community/auth — requireCommunityLeader", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("allows a COMMUNITY-org brand owner and returns the resolved leader", async () => {
    seedBrandOwner("comm-1", "comm-1");
    mocks.prisma.user.findUnique.mockResolvedValue({
      orgType: "COMMUNITY",
      brandName: "Creator Catalyst",
    });

    const result = await requireCommunityLeader();

    expect(result.error).toBeNull();
    expect(result).toMatchObject({
      userId: "comm-1",
      communityId: "comm-1",
      communityName: "Creator Catalyst",
      teamRole: "OWNER",
    });
    // Org sub-type re-verified from the DB against the resolved brandId.
    expect(mocks.prisma.user.findUnique).toHaveBeenCalledWith({
      where: { id: "comm-1" },
      select: { orgType: true, brandName: true },
    });
  });

  it("allows a COMMUNITY-org team member (MANAGER) acting for the org", async () => {
    mocks.requireBrandSession.mockResolvedValue({
      userId: "mgr-user",
      brandId: "comm-1",
      teamRole: "MANAGER",
      error: null,
    });
    mocks.prisma.user.findUnique.mockResolvedValue({
      orgType: "COMMUNITY",
      brandName: "Creator Catalyst",
    });

    const result = await requireCommunityLeader();

    expect(result.error).toBeNull();
    expect(result.userId).toBe("mgr-user");
    expect(result.communityId).toBe("comm-1");
    expect(result.teamRole).toBe("MANAGER");
  });

  it("propagates the brand 401 for an unauthenticated user (no DB lookup)", async () => {
    mocks.requireBrandSession.mockResolvedValue({
      userId: null,
      brandId: null,
      teamRole: null,
      error: NextResponse.json({ error: "Unauthorized" }, { status: 401 }),
    });

    const result = await requireCommunityLeader();

    expect(result.userId).toBeNull();
    expect(result.communityId).toBeNull();
    expect(result.error).not.toBeNull();
    expect(result.error!.status).toBe(401);
    expect(mocks.prisma.user.findUnique).not.toHaveBeenCalled();
  });

  it("propagates the brand 403 for a non-brand (non-leader) user", async () => {
    mocks.requireBrandSession.mockResolvedValue({
      userId: null,
      brandId: null,
      teamRole: null,
      error: NextResponse.json({ error: "Forbidden" }, { status: 403 }),
    });

    const result = await requireCommunityLeader();

    expect(result.error).not.toBeNull();
    expect(result.error!.status).toBe(403);
  });

  it("rejects a brand whose org is NOT a COMMUNITY (403 community required)", async () => {
    seedBrandOwner("brand-1", "brand-1");
    mocks.prisma.user.findUnique.mockResolvedValue({
      orgType: "BRAND",
      brandName: "Acme",
    });

    const result = await requireCommunityLeader();

    expect(result.userId).toBeNull();
    expect(result.communityId).toBeNull();
    expect(result.error).not.toBeNull();
    expect(result.error!.status).toBe(403);
    const body = await result.error!.json();
    expect(body).toEqual({ error: "Community access required" });
  });

  it("rejects when the org row is missing (orgType undefined → 403)", async () => {
    seedBrandOwner("ghost", "ghost");
    mocks.prisma.user.findUnique.mockResolvedValue(null);

    const result = await requireCommunityLeader();

    expect(result.error).not.toBeNull();
    expect(result.error!.status).toBe(403);
  });
});
