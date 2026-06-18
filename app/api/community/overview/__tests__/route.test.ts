/**
 * Integration tests for GET /api/community/overview — the community port of
 * the brand Overview endpoint.
 *
 * Pinned:
 *  - 401/403 propagates when the caller is not a community leader; no DB read.
 *  - `range` parsing: unknown values fall back to "all"; "cycle" is NOT a
 *    community range (it parses as the all fallback and reads no pay cycle).
 *  - Custom range validation: missing/invalid/inverted bounds → 400 before
 *    any aggregation.
 *  - The payload carries `members/videos/views/audience/deltas` PLUS a
 *    LEADER-ONLY `payouts` rollup (this route is requireCommunityLeader-gated)
 *    — but still NO `cycles` and NO `cycleId` key (pay cycles never cross to
 *    the community lens). The Payment read is creator-keyed, never brand-keyed.
 *  - COMMUNITY scope: posts + audience reads cover member accounts across ALL
 *    their campaigns — NO `campaign.brandId` pin.
 *  - Trailing ranges return current-vs-prior deltas; all-time returns null.
 *
 * Only prisma + the leader guard are mocked; the real aggregateOverviewCore +
 * aggregateCommunityPayouts run through the mocked prisma.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";
import { Prisma } from "@prisma/client";

const mockRequireCommunityLeader = vi.hoisted(() => vi.fn());
vi.mock("@/lib/community/auth", () => ({
  requireCommunityLeader: () => mockRequireCommunityLeader(),
}));

// `payment.findMany` IS mocked — the community route now layers a LEADER-ONLY
// payouts rollup (aggregateCommunityPayouts) on top of the money-free core. It
// is keyed by member `creatorId`, NOT by a brand. `payCycle` is still absent ON
// PURPOSE: the community lens has no pay cycles, so touching it must throw.
const mockPrisma = vi.hoisted(() => ({
  brandMembership: { findMany: vi.fn() },
  platformPost: { findMany: vi.fn() },
  connectedAccount: { findMany: vi.fn() },
  payment: { findMany: vi.fn() },
}));
vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

// The Payouts tile's headline number is now the TOTAL EARNED by members
// (accrued via aggregateMemberEarnings) — mocked here (it has its own tests);
// getCommunityMemberIds + everything else in the module stay REAL.
const mockAggregateMemberEarnings = vi.hoisted(() => vi.fn());
vi.mock("@/app/api/community/dashboard/aggregate", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/app/api/community/dashboard/aggregate")>();
  return { ...actual, aggregateMemberEarnings: mockAggregateMemberEarnings };
});

import { GET } from "@/app/api/community/overview/route";

const leaderOk = {
  userId: "leader-1",
  communityId: "community-1",
  communityName: "Creator Catalyst",
  teamRole: "OWNER" as const,
  error: null,
};

function req(qs = ""): NextRequest {
  return new NextRequest(`http://localhost/api/community/overview${qs}`);
}

function makePost(p: {
  platform?: string;
  views?: number;
  postedAt?: Date | null;
  uv?: string | null;
}) {
  return {
    platform: p.platform ?? "INSTAGRAM",
    viewCount: p.views ?? 0,
    postedAt: p.postedAt === undefined ? new Date("2026-06-01T00:00:00Z") : p.postedAt,
    unifiedVideoLink: p.uv ? { unifiedVideoId: p.uv } : null,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mockRequireCommunityLeader.mockResolvedValue(leaderOk);
  // Default: no accrued earnings (total 0) — individual tests override.
  mockAggregateMemberEarnings.mockResolvedValue(new Map<string, number>());
  mockPrisma.brandMembership.findMany.mockResolvedValue([
    { creatorId: "creator-a" },
    { creatorId: "creator-b" },
  ]);
  mockPrisma.platformPost.findMany.mockResolvedValue([]);
  mockPrisma.connectedAccount.findMany.mockResolvedValue([]);
  mockPrisma.payment.findMany.mockResolvedValue([]);
});

describe("GET /api/community/overview · auth", () => {
  it("propagates the guard's error and never touches the DB", async () => {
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
    const res = await GET(req());
    expect(res).toBe(forbidden);
    expect(mockPrisma.brandMembership.findMany).not.toHaveBeenCalled();
    expect(mockPrisma.platformPost.findMany).not.toHaveBeenCalled();
    expect(mockPrisma.payment.findMany).not.toHaveBeenCalled();
  });
});

describe("GET /api/community/overview · range parsing", () => {
  it("falls back to all-time for unknown ranges (including the brand-only 'cycle')", async () => {
    const res = await GET(req("?range=cycle"));
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.range).toBe("all");
  });

  it.each([
    ["missing end", "?range=custom&start=2026-01-01"],
    ["missing start", "?range=custom&end=2026-01-31"],
    ["garbage bounds", "?range=custom&start=garbage&end=2026-01-31"],
    ["inverted", "?range=custom&start=2026-02-01&end=2026-01-01"],
  ])("rejects a custom range with %s (400, no aggregation)", async (_l, qs) => {
    const res = await GET(req(qs));
    expect(res.status).toBe(400);
    expect(mockPrisma.platformPost.findMany).not.toHaveBeenCalled();
  });
});

describe("GET /api/community/overview · payload", () => {
  it("returns members/videos/views/audience plus a leader-only payouts rollup", async () => {
    mockPrisma.platformPost.findMany.mockResolvedValue([
      makePost({ platform: "INSTAGRAM", views: 100, uv: "uv1" }),
      makePost({ platform: "TIKTOK", views: 300, uv: "uv1" }),
      makePost({ platform: "YOUTUBE", views: 50 }),
    ]);
    mockPrisma.connectedAccount.findMany.mockResolvedValue([
      { platform: "INSTAGRAM", followersCount: 1000 },
      { platform: "TIKTOK", followersCount: 250 },
      { platform: "INSTAGRAM", followersCount: null },
    ]);
    mockPrisma.payment.findMany.mockResolvedValue([
      { amount: new Prisma.Decimal(120), status: "SENT" },
      { amount: new Prisma.Decimal(80), status: "CONFIRMED" },
      { amount: new Prisma.Decimal(40), status: "PENDING" },
      { amount: new Prisma.Decimal(999), status: "FAILED" }, // excluded
    ]);
    // Accrued earnings (distinct from paid+pending=240 so we prove `total`
    // comes from earnings, not the Payment rollup).
    mockAggregateMemberEarnings.mockResolvedValue(
      new Map([
        ["creator-a", 1000],
        ["creator-b", 500],
      ]),
    );

    const res = await GET(req());
    const body = await res.json();
    expect(res.status).toBe(200);

    expect(body.range).toBe("all");
    expect(body.members).toEqual({ total: 2 });
    // Videos de-dupe per UnifiedVideo (the cross-post is ONE video).
    expect(body.videos.total).toBe(2);
    // Views are total reach (every copy counts).
    expect(body.views.total).toBe(450);
    expect(body.views.byPlatform).toEqual({
      INSTAGRAM: 100,
      TIKTOK: 300,
      YOUTUBE: 50,
      FACEBOOK: 0,
    });
    expect(body.audience.total).toBe(1250);
    expect(body.deltas).toBeNull();

    // LEADER-ONLY payouts: total = TOTAL EARNED by members (1000+500=1500);
    // paid = SENT+CONFIRMED, pending = PENDING, FAILED excluded (Payment context).
    expect(body.payouts).toEqual({ total: 1500, paid: 200, pending: 40 });

    // Pay CYCLES never cross to the community lens — those keys must not exist.
    expect(body).not.toHaveProperty("cycles");
    expect(body).not.toHaveProperty("cycleId");
  });

  it("scopes the leader payouts read to member creatorIds (not a brandId)", async () => {
    await GET(req());
    const payWhere = mockPrisma.payment.findMany.mock.calls[0][0].where;
    expect(payWhere.creatorId).toEqual({ in: ["creator-a", "creator-b"] });
    expect(payWhere.brandId).toBeUndefined();
    expect(payWhere.payCycleId).toBeUndefined();
  });
});

describe("GET /api/community/overview · community scope", () => {
  it("reads posts + audience across ALL member campaigns — no brand pin", async () => {
    await GET(req());
    const postWhere = mockPrisma.platformPost.findMany.mock.calls[0][0].where;
    expect(postWhere.connectedAccount.userId.in).toEqual([
      "creator-a",
      "creator-b",
    ]);
    expect(postWhere.connectedAccount.disconnectedAt).toBeNull();
    expect(postWhere.connectedAccount.campaign).toBeUndefined();

    const audienceWhere =
      mockPrisma.connectedAccount.findMany.mock.calls[0][0].where;
    expect(audienceWhere.userId.in).toEqual(["creator-a", "creator-b"]);
    expect(audienceWhere.campaign).toBeUndefined();
  });
});

describe("GET /api/community/overview · trailing deltas", () => {
  it("a trailing week range partitions current vs prior and reports deltas", async () => {
    const now = Date.now();
    const DAY = 24 * 60 * 60 * 1000;
    mockPrisma.platformPost.findMany.mockResolvedValue([
      // Current week: 100 views, 1 video.
      makePost({ views: 100, postedAt: new Date(now - 1 * DAY) }),
      // Prior week: 50 views, 1 video.
      makePost({ views: 50, postedAt: new Date(now - 10 * DAY) }),
    ]);

    const res = await GET(req("?range=week"));
    const body = await res.json();
    expect(body.range).toBe("week");
    expect(body.views.total).toBe(100); // current window only
    expect(body.deltas.views).toMatchObject({
      current: 100,
      previous: 50,
      direction: "up",
    });
    expect(body.deltas.videos).toMatchObject({ current: 1, previous: 1 });
  });
});
