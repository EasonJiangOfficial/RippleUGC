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
  portfolio: { findMany: vi.fn() },
}));
vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

vi.mock("@/lib/resolve-image", () => ({
  resolveDisplayImage: (v: string | null) => Promise.resolve(v),
}));

import { GET } from "@/app/api/community/creators/route";

/**
 * A PlatformPost row as the earnings/view-stats lanes select it. Earnings now
 * come from the account's CURRENT campaign rate (no snapshot). `_pay` is kept
 * for call-site compatibility but unused — the rate lives on the campaign.
 */
function pp(
  userId: string,
  viewCount: number,
  _pay: number,
  opts: { uvId?: string | null; accountId?: string } = {},
) {
  return {
    viewCount,
    connectedAccountId: opts.accountId ?? `acc-${userId}`,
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
  mockPrisma.portfolio.findMany.mockResolvedValue([]);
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
    mockPrisma.campaign.findMany.mockResolvedValue([
      {
        userId: "creator-a",
        name: "Summer Drop",
        brandId: "brand-x",
        brand: { brandName: "BrandX", name: null },
        paymentPerVideo: 25,
        basePayMinViews: 0,
        viewBonuses: null,
        viewBonusMode: "MAX",
        connectedAccounts: [{ id: "acc-creator-a" }],
      },
      {
        userId: "creator-a",
        name: "Holiday Push",
        brandId: "brand-y",
        brand: { brandName: "BrandY", name: null },
        paymentPerVideo: null,
        basePayMinViews: 0,
        viewBonuses: null,
        viewBonusMode: "MAX",
        connectedAccounts: [],
      },
    ]);
    // Views/videos + earnings BOTH come from all-posts PlatformPost. Earnings use
    // the account's CURRENT campaign rate: creator-a has 2 videos on acc-creator-a
    // @ $25 = $50; creator-b has no paying campaign → $0.
    mockPrisma.platformPost.findMany.mockResolvedValue([
      pp("creator-a", 1000, 25),
      pp("creator-a", 500, 25),
      pp("creator-b", 25, 0),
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

  it("scopes the all-posts query to member userIds with no campaignId filter (BUG A)", async () => {
    await GET();
    // Views/videos + earnings both read PlatformPost scoped by the member's
    // connected accounts — group by member, never pin a single campaignId.
    expect(mockPrisma.platformPost.findMany).toHaveBeenCalled();
    for (const call of mockPrisma.platformPost.findMany.mock.calls) {
      const where = call[0].where;
      expect(where.connectedAccount.userId.in).toEqual([
        "creator-a",
        "creator-b",
      ]);
      expect(JSON.stringify(where)).not.toContain("campaign");
    }
  });

  it("earnings uses each account's CURRENT campaign rate over ALL posts (no snapshot filter)", async () => {
    mockPrisma.campaign.findMany.mockResolvedValue([
      {
        userId: "creator-a",
        name: "C",
        brandId: null,
        brand: null,
        paymentPerVideo: 10,
        basePayMinViews: 0,
        viewBonuses: null,
        viewBonusMode: "MAX",
        connectedAccounts: [{ id: "acc-creator-a" }],
      },
    ]);
    mockPrisma.platformPost.findMany.mockResolvedValue([]);
    await GET();

    // Campaign config query: ALL the members' campaigns — the old current-pay
    // `OR: [paymentPerVideo/cpmRate/cpmTiers/viewBonuses configured]` filter is
    // GONE (it dropped cleared-pay campaigns before their snapshot rows could
    // pay — the Phrasly undercount fix). No campaign.findMany call carries an OR.
    for (const call of mockPrisma.campaign.findMany.mock.calls) {
      expect(call[0]?.where?.OR).toBeUndefined();
    }

    // Earnings posts query: scoped by connected account, currently-connected,
    // not earnings-excluded — and NO snapshot filter (that was the undercount bug).
    const earningsCall = mockPrisma.platformPost.findMany.mock.calls.find(
      (c) => c[0]?.where?.connectedAccountId,
    );
    expect(earningsCall).toBeTruthy();
    expect(earningsCall![0].where.connectedAccount.disconnectedAt).toBeNull();
    expect(earningsCall![0].where.excludeFromEarnings).toBe(false);
    // VIDEO-only filter mirrors the creator dashboard so non-video rows never
    // accrue pay (Codex overcount fix).
    expect(earningsCall![0].where.mediaType).toEqual({
      in: ["VIDEO", "REELS", "REEL"],
    });
    expect(earningsCall![0].where.paymentPerVideoSnapshot).toBeUndefined();
  });

  it("only counts live connected accounts (disconnectedAt: null)", async () => {
    await GET();
    expect(mockPrisma.connectedAccount.findMany).toHaveBeenCalled();
    const where = mockPrisma.connectedAccount.findMany.mock.calls[0][0].where;
    expect(where.userId.in).toEqual(["creator-a", "creator-b"]);
    expect(where.disconnectedAt).toBeNull();
  });
});
