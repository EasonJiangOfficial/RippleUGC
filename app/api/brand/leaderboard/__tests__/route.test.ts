/**
 * Tests for GET /api/brand/leaderboard — team-aware brand auth.
 *
 * READ endpoint: any team member (owner or manager) may view, and the
 * campaign-ownership check compares against the RESOLVED brandId from
 * requireBrandSession — never the caller's own userId (a manager's id would
 * never match Campaign.brandId, which used to 404 every team member).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const mocks = vi.hoisted(() => ({
  prisma: {
    user: { findUnique: vi.fn() },
    campaign: { findUnique: vi.fn() },
    scheduledPost: { findMany: vi.fn() },
    brandTeamMember: { findMany: vi.fn() },
  },
  getServerSession: vi.fn(),
}));

vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));
vi.mock("@/lib/org/nav-feature-guard", () => ({
  refuseHiddenNavFeature: vi.fn().mockResolvedValue(null),
}));
vi.mock("next-auth", () => ({ getServerSession: mocks.getServerSession }));
vi.mock("@/lib/auth", () => ({ authOptions: { providers: [] } }));

import { GET } from "@/app/api/brand/leaderboard/route";

function req(campaignId?: string): NextRequest {
  const url = new URL("http://localhost/api/brand/leaderboard");
  if (campaignId) url.searchParams.set("campaignId", campaignId);
  return new NextRequest(url);
}

/** A non-BRAND-role caller holding a MANAGER seat on brand-1's team. */
function seedManager() {
  mocks.getServerSession.mockResolvedValue({
    user: { id: "coach-1", role: "CREATOR" },
  });
  mocks.prisma.brandTeamMember.findMany.mockResolvedValue([
    { brandId: "brand-1", role: "MANAGER", brand: { orgType: "BRAND" } },
  ]);
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.prisma.brandTeamMember.findMany.mockResolvedValue([]);
  mocks.prisma.scheduledPost.findMany.mockResolvedValue([]);
});

describe("GET /api/brand/leaderboard", () => {
  it("a team MANAGER can GET the leaderboard of the BRAND's campaign (not their own userId)", async () => {
    seedManager();
    // The campaign belongs to the BRAND — the resolved brandId must match it
    // (the coach's own id never would).
    mocks.prisma.campaign.findUnique.mockResolvedValue({ brandId: "brand-1" });
    mocks.prisma.scheduledPost.findMany.mockResolvedValue([
      {
        userId: "creator-A",
        user: { name: "Alice", image: null },
        // FIXTURE SHAPE CHANGE, not a weakened assertion: views now come from
        // the linked PlatformPost (`PostTarget.viewCount` is write-dead since
        // PR #1553). The asserted total is still 100 — only the column the
        // route reads it from moved. See
        // __tests__/dead-post-target-viewcount.test.ts.
        targets: [{ platformPost: { viewCount: 100 } }],
      },
    ]);

    const res = await GET(req("camp-1"));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toHaveLength(1);
    expect(body[0].creatorId).toBe("creator-A");
    expect(body[0].totalViews).toBe(100);
  });

  it("404s a campaign owned by ANOTHER brand (cross-brand isolation holds for managers)", async () => {
    seedManager();
    mocks.prisma.campaign.findUnique.mockResolvedValue({
      brandId: "other-brand",
    });

    const res = await GET(req("camp-foreign"));
    expect(res.status).toBe(404);
  });

  it("returns 403 for a user with no brand role and no team seat", async () => {
    mocks.getServerSession.mockResolvedValue({
      user: { id: "u1", role: "CREATOR" },
    });

    const res = await GET(req("camp-1"));
    expect(res.status).toBe(403);
  });

  it("400s when campaignId is missing", async () => {
    mocks.getServerSession.mockResolvedValue({
      user: { id: "brand-1", role: "BRAND" },
    });

    const res = await GET(req());
    expect(res.status).toBe(400);
  });
});
