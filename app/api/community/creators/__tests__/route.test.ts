/**
 * Integration tests for GET /api/community/creators.
 *
 * Full member list for the community leader — each row aggregated across ALL of
 * the member's campaigns/brands (group by member `userId`, NOT a single
 * campaignId — the BUG A fix), plus read-only earnings METRICS and connected
 * platforms. Guarded by `requireCommunityLeader()`.
 *
 * Only prisma + the leader guard + the image resolver are mocked; the real
 * `../dashboard/aggregate` helpers run so the aggregation contract is exercised.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

// ── Mock the community leader guard ─────────────────────────────────────────
const mockRequireCommunityLeader = vi.hoisted(() => vi.fn());
vi.mock("@/lib/community/auth", () => ({
  requireCommunityLeader: () => mockRequireCommunityLeader(),
}));

// ── Mock Prisma ─────────────────────────────────────────────────────────────
const mockPrisma = vi.hoisted(() => ({
  brandMembership: { findMany: vi.fn() },
  user: { findMany: vi.fn() },
  scheduledPost: { findMany: vi.fn() },
  campaign: { findMany: vi.fn() },
  payment: { groupBy: vi.fn() },
  platformPost: { findMany: vi.fn() },
  connectedAccount: { findMany: vi.fn() },
}));
vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

vi.mock("@/lib/resolve-image", () => ({
  resolveDisplayImage: (v: string | null) => Promise.resolve(v),
}));

import { GET } from "@/app/api/community/creators/route";

/** A PlatformPost pay-snapshot row as aggregateMemberEarnings selects it. */
function pp(
  userId: string,
  viewCount: number,
  pay: number,
  opts: {
    uvId?: string | null;
    minViews?: number;
    bonuses?: { views: number; bonus: number }[] | null;
    mode?: string;
  } = {},
) {
  return {
    viewCount,
    paymentPerVideoSnapshot: pay,
    basePayMinViewsSnapshot: opts.minViews ?? 0,
    viewBonusesSnapshot: opts.bonuses ?? null,
    viewBonusModeSnapshot: opts.mode ?? "MAX",
    connectedAccount: { userId },
    unifiedVideoLink: opts.uvId ? { unifiedVideoId: opts.uvId } : null,
  };
}

const leaderOk = {
  userId: "leader-1",
  communityId: "community-1",
  communityName: "Creator Catalyst",
  teamRole: "OWNER" as const,
  error: null,
};

function stubLeader() {
  mockRequireCommunityLeader.mockResolvedValue(leaderOk);
}

beforeEach(() => {
  vi.clearAllMocks();
  mockPrisma.brandMembership.findMany.mockResolvedValue([]);
  mockPrisma.user.findMany.mockResolvedValue([]);
  mockPrisma.scheduledPost.findMany.mockResolvedValue([]);
  mockPrisma.campaign.findMany.mockResolvedValue([]);
  mockPrisma.payment.groupBy.mockResolvedValue([]);
  mockPrisma.platformPost.findMany.mockResolvedValue([]);
  mockPrisma.connectedAccount.findMany.mockResolvedValue([]);
});

describe("GET /api/community/creators · auth", () => {
  it("propagates the guard error when caller is not a community leader (403)", async () => {
    const forbidden = new Response(JSON.stringify({ error: "x" }), {
      status: 403,
    });
    mockRequireCommunityLeader.mockResolvedValue({
      userId: null,
      communityId: null,
      communityName: null,
      teamRole: null,
      error: forbidden,
    });

    const res = await GET();
    expect(res).toBe(forbidden);
    expect(mockPrisma.brandMembership.findMany).not.toHaveBeenCalled();
  });
});

describe("GET /api/community/creators · empty community", () => {
  it("returns an empty creators array (200)", async () => {
    stubLeader();
    const res = await GET();
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.communityName).toBe("Creator Catalyst");
    expect(body.creators).toEqual([]);
    expect(mockPrisma.scheduledPost.findMany).not.toHaveBeenCalled();
  });
});

describe("GET /api/community/creators · aggregation", () => {
  beforeEach(() => {
    stubLeader();
    mockPrisma.brandMembership.findMany.mockResolvedValue([
      { creatorId: "creator-a" },
      { creatorId: "creator-b" },
    ]);
    mockPrisma.user.findMany.mockResolvedValue([
      { id: "creator-a", name: "Alice", image: null },
      { id: "creator-b", name: "Bob", image: null },
    ]);
  });

  it("aggregates each member across ALL campaigns with earnings + platforms", async () => {
    mockPrisma.scheduledPost.findMany.mockResolvedValue([
      {
        userId: "creator-a",
        targets: [
          { platformPost: { viewCount: 400 } },
          { platformPost: { viewCount: 100 } },
        ],
      },
      { userId: "creator-a", targets: [{ platformPost: { viewCount: 1000 } }] },
      { userId: "creator-b", targets: [{ platformPost: { viewCount: 25 } }] },
    ]);
    mockPrisma.campaign.findMany.mockResolvedValue([
      {
        userId: "creator-a",
        name: "Summer Drop",
        brandId: "brand-x",
        brand: { brandName: "BrandX", name: null },
      },
      {
        userId: "creator-a",
        name: "Holiday Push",
        brandId: "brand-y",
        brand: { brandName: "BrandY", name: null },
      },
    ]);
    // Accrued earnings now come from PlatformPost pay snapshots, not payouts.
    // creator-a: two standalone paid videos @ $25 (no min, no bonus) = $50.
    mockPrisma.platformPost.findMany.mockResolvedValue([
      pp("creator-a", 1000, 25),
      pp("creator-a", 400, 25),
    ]);
    mockPrisma.connectedAccount.findMany.mockResolvedValue([
      { userId: "creator-a", platform: "INSTAGRAM" },
      { userId: "creator-a", platform: "TIKTOK" },
      { userId: "creator-a", platform: "INSTAGRAM" }, // duplicate → dedupe
      { userId: "creator-b", platform: "TIKTOK" },
    ]);

    const res = await GET();
    const body = await res.json();
    expect(res.status).toBe(200);

    const byId = Object.fromEntries(
      body.creators.map((c: { creatorId: string }) => [c.creatorId, c]),
    );

    expect(byId["creator-a"].totalViews).toBe(1500);
    expect(byId["creator-a"].videoCount).toBe(2);
    expect(byId["creator-a"].brands.sort()).toEqual(["BrandX", "BrandY"]);
    // Distinct campaign names the member is placed into (FIX 2).
    expect(byId["creator-a"].campaigns.sort()).toEqual([
      "Holiday Push",
      "Summer Drop",
    ]);
    expect(byId["creator-a"].campaignCount).toBe(2);
    expect(byId["creator-a"].totalEarnings).toBe(50);
    expect(byId["creator-a"].platforms).toEqual(["INSTAGRAM", "TIKTOK"]);
    expect(byId["creator-a"].connectedAccountCount).toBe(3);

    expect(byId["creator-b"].totalViews).toBe(25);
    expect(byId["creator-b"].totalEarnings).toBe(0);
    expect(byId["creator-b"].platforms).toEqual(["TIKTOK"]);
  });

  it("scopes the post query to member userIds with no campaignId filter (BUG A)", async () => {
    await GET();
    expect(mockPrisma.scheduledPost.findMany).toHaveBeenCalled();
    const where = mockPrisma.scheduledPost.findMany.mock.calls[0][0].where;
    expect(where.userId.in).toEqual(["creator-a", "creator-b"]);
    expect(where.campaignId).toBeUndefined();
    expect(where.status).toBe("PUBLISHED");
  });

  it("earnings reads PlatformPost pay snapshots for member accounts (accrued, not payouts)", async () => {
    await GET();
    expect(mockPrisma.platformPost.findMany).toHaveBeenCalled();
    const arg = mockPrisma.platformPost.findMany.mock.calls[0][0];
    expect(arg.where.connectedAccount.userId.in).toEqual([
      "creator-a",
      "creator-b",
    ]);
    expect(arg.where.paymentPerVideoSnapshot).toEqual({ not: null });
  });

  it("only counts live connected accounts (disconnectedAt: null)", async () => {
    await GET();
    expect(mockPrisma.connectedAccount.findMany).toHaveBeenCalled();
    const where = mockPrisma.connectedAccount.findMany.mock.calls[0][0].where;
    expect(where.userId.in).toEqual(["creator-a", "creator-b"]);
    expect(where.disconnectedAt).toBeNull();
  });
});
