/**
 * Unit tests for lib/community/auth.ts — requireCommunityLeader.
 *
 * A community leader = an authenticated org-session user (owner OR
 * BrandTeamMember) whose org `orgType === "COMMUNITY"`. The org is resolved
 * via `requireOrgSession("COMMUNITY")` — for team members this considers
 * ONLY memberships of COMMUNITY orgs, so a user who is ALSO on a brand team
 * still resolves their community org here (Bugbot: the old delegation to
 * requireBrandSession's single arbitrary row could pick the brand
 * membership and 403 every community API). The org sub-type is then
 * re-verified from the DB (the token may be stale). Mirrors the vi.hoisted
 * + vi.mock pattern used across the suite.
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
  requireOrgSession: vi.fn(),
}));

vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));
vi.mock("@/lib/brand-auth", () => ({
  requireOrgSession: mocks.requireOrgSession,
}));

// ── Imports (after mocks) ──────────────────────────────────────────────────
import { requireCommunityLeader } from "@/lib/community/auth";

function seedOrgSession(
  brandId = "comm-1",
  userId = "comm-1",
  teamRole: "OWNER" | "MANAGER" = "OWNER",
) {
  mocks.requireOrgSession.mockResolvedValue({
    userId,
    brandId,
    teamRole,
    error: null,
  });
}

describe("lib/community/auth — requireCommunityLeader", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("resolves the org with the COMMUNITY kind filter (multi-org members get THEIR community org)", async () => {
    // The org-kind filter is the multi-org fix: a member on BOTH a brand and
    // a community team must resolve the community membership here, never the
    // arbitrary first row.
    seedOrgSession("comm-1", "dual-coach", "MANAGER");
    mocks.prisma.user.findUnique.mockResolvedValue({
      orgType: "COMMUNITY",
      brandName: "Creator Catalyst",
    });

    const result = await requireCommunityLeader();

    expect(mocks.requireOrgSession).toHaveBeenCalledWith("COMMUNITY");
    expect(result.error).toBeNull();
    expect(result.communityId).toBe("comm-1");
    expect(result.userId).toBe("dual-coach");
    expect(result.teamRole).toBe("MANAGER");
  });

  it("allows a COMMUNITY-org brand owner and returns the resolved leader", async () => {
    seedOrgSession("comm-1", "comm-1");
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
    // Org sub-type re-verified from the DB against the resolved org id.
    expect(mocks.prisma.user.findUnique).toHaveBeenCalledWith({
      where: { id: "comm-1" },
      select: { orgType: true, brandName: true },
    });
  });

  it("allows a COMMUNITY-org team member (MANAGER) acting for the org", async () => {
    seedOrgSession("comm-1", "mgr-user", "MANAGER");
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

  it("propagates the 401 for an unauthenticated user (no DB lookup)", async () => {
    mocks.requireOrgSession.mockResolvedValue({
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

  it("propagates the 403 for a user with no COMMUNITY membership (e.g. brand-only coach)", async () => {
    mocks.requireOrgSession.mockResolvedValue({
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
    seedOrgSession("brand-1", "brand-1");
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
    seedOrgSession("ghost", "ghost");
    mocks.prisma.user.findUnique.mockResolvedValue(null);

    const result = await requireCommunityLeader();

    expect(result.error).not.toBeNull();
    expect(result.error!.status).toBe(403);
  });
});
