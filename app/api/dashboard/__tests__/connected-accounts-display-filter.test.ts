/**
 * GET /api/dashboard — the `campaigns[].connectedAccounts` display field (R2
 * residual bug from #838's connect-family cleanup).
 *
 * #838 fixed the campaign-detail GET's `connectedAccounts` to exclude
 * soft-disconnected rows, but this dashboard query (feeds each campaign
 * card's connected-platform icons) was untouched — a disconnected account
 * could still read as "connected" on a dashboard campaign card.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const mocks = vi.hoisted(() => ({
  requireSession: vi.fn(),
  resolveActingUserId: vi.fn(),
  getSiteSettings: vi.fn(),
  prisma: {
    user: { findUnique: vi.fn() },
    scheduledPost: { count: vi.fn(), findMany: vi.fn() },
    campaign: { findMany: vi.fn() },
    platformPost: {
      aggregate: vi.fn(),
      count: vi.fn(),
      groupBy: vi.fn(),
      findMany: vi.fn(),
    },
    unifiedVideo: { count: vi.fn() },
    connectedAccount: { findMany: vi.fn() },
  },
}));

vi.mock("@/lib/session", () => ({
  requireSession: () => mocks.requireSession(),
}));
vi.mock("@/lib/community", () => ({
  resolveActingUserId: (id: string) => mocks.resolveActingUserId(id),
}));
vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));
vi.mock("@/lib/site-settings", () => ({
  getSiteSettings: () => mocks.getSiteSettings(),
}));
vi.mock("@/lib/providers", () => ({ syncPostsForAccount: vi.fn() }));
vi.mock("@/lib/token-refresh", () => ({ ensureFreshAccountToken: vi.fn() }));
vi.mock("@/lib/queue", () => ({ matchQueue: { add: vi.fn() } }));
vi.mock("@/lib/matching/caption-match", () => ({ matchByCaption: vi.fn() }));
vi.mock("@/lib/matching/hash", () => ({ generateHashes: vi.fn() }));
vi.mock("@/lib/matching/link-scheduled", () => ({
  linkFromScheduledPosts: vi.fn(),
}));
vi.mock("@/lib/storage", () => ({
  getPublicUrl: (k: string) => `https://public/${k}`,
}));
vi.mock("@/lib/refresh-cap", () => ({ claimDailyRefresh: vi.fn() }));

import { GET } from "@/app/api/dashboard/route";

const USER_ID = "user-1";

function req() {
  return new NextRequest("http://localhost/api/dashboard");
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireSession.mockResolvedValue({ userId: USER_ID, error: null });
  mocks.resolveActingUserId.mockResolvedValue({
    actingUserId: USER_ID,
    error: null,
  });
  mocks.getSiteSettings.mockResolvedValue({
    maxFreeRefreshes: 1,
    maxProRefreshes: 3,
    maxMaxRefreshes: 10,
    viewFreezeDays: 0,
  });
  mocks.prisma.user.findUnique.mockResolvedValue({
    plan: "FREE",
    adminRole: null,
    dashboardRefreshCount: 0,
    dashboardRefreshDate: null,
  });
  mocks.prisma.scheduledPost.count.mockResolvedValue(0);
  mocks.prisma.scheduledPost.findMany.mockResolvedValue([]);
  mocks.prisma.platformPost.aggregate.mockResolvedValue({
    _sum: { viewCount: 0, likeCount: 0, commentCount: 0 },
    _count: 0,
  });
  mocks.prisma.platformPost.count.mockResolvedValue(0);
  mocks.prisma.platformPost.groupBy.mockResolvedValue([]);
  mocks.prisma.platformPost.findMany.mockResolvedValue([]);
  mocks.prisma.unifiedVideo.count.mockResolvedValue(0);
  // Two campaign.findMany calls run inside the same Promise.all: the
  // DISPLAY query (select: {id,name,color,brandId,connectedAccounts,_count})
  // and the REVENUE query (select includes paymentPerVideo + friends). Only
  // the display query's shape is asserted here — R2 fixed only that one
  // (the revenue query's connectedAccounts feeds a lookup map that's already
  // re-filtered downstream by the platformPost query's own disconnectedAt
  // filter, so it was already a behavioral no-op; fixed anyway for
  // consistency — see the route's inline comment).
  mocks.prisma.campaign.findMany.mockImplementation(async (args: unknown) => {
    const a = args as {
      select?: {
        paymentPerVideo?: unknown;
        connectedAccounts?: { where?: unknown; select?: unknown };
      };
    };
    if (a.select?.paymentPerVideo) {
      // Revenue query — no accounts needed for this test.
      return [];
    }
    // Display query.
    expect(a.select?.connectedAccounts).toMatchObject({
      where: { disconnectedAt: null },
    });
    return [
      {
        id: "camp-1",
        name: "Study Content",
        color: "#6366f1",
        brandId: null,
        connectedAccounts: [
          // Only the LIVE account should ever reach this mock's return value
          // in production (the DB applies the where clause) — returning just
          // the live one here proves the route trusts Prisma's filtered
          // result rather than re-filtering client-side (which would mask a
          // regression if the `where` clause were ever dropped).
          { id: "acc-live", platform: "INSTAGRAM", username: "creator" },
        ],
        _count: { scheduledPosts: 2 },
      },
    ];
  });
});

describe("GET /api/dashboard — campaigns[].connectedAccounts display filter", () => {
  it("requests connectedAccounts scoped to disconnectedAt: null and returns only live accounts", async () => {
    const res = await GET(req());
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.campaigns).toHaveLength(1);
    expect(body.campaigns[0].connectedAccounts).toEqual([
      { id: "acc-live", platform: "INSTAGRAM", username: "creator" },
    ]);
    // brandId is select-only (drives the org-root filter) and must never
    // reach the wire.
    expect(body.campaigns[0]).not.toHaveProperty("brandId");
  });
});
