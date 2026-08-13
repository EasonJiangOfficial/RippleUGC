/**
 * Integration tests for GET /api/brand/overview — the range-filterable brand
 * Overview band (Videos · Views · Audience · Payouts with per-platform splits,
 * pay-cycle ranges, trailing-window deltas).
 *
 * Pinned:
 *   - 401/403 propagates when the caller is not an authenticated brand; a
 *     COMMUNITY org is rejected with 403 (wrong dashboard) before aggregation.
 *   - Every PlatformPost/ConnectedAccount read is brand-scoped
 *     (`connectedAccount.campaign.brandId === brand.brandId`) — the #244
 *     cross-brand leak guard, end-to-end.
 *   - Range windows: all-time applies no postedAt filter; day/week/month are
 *     trailing windows that ALSO fetch the prior window for the delta; custom
 *     is end-of-day inclusive and 400s on missing/invalid/inverted bounds;
 *     cycle resolves the window from THIS brand's own PayCycle (404 on a
 *     foreign/unknown id) and scopes payouts to the cycle's Payment rows.
 *   - Videos de-dupe per UnifiedVideo (cross-posted = 1 combined, 1 per
 *     platform in the split); views are total reach.
 *   - Payouts: SENT/CONFIRMED → paid, PENDING/APPROVED → pending, FAILED in
 *     neither; Decimal amounts sum exactly (never float money math).
 *   - Audience sums CURRENT followersCount per platform (null → 0); the
 *     cycles list returns OPEN first, then periodEnd desc.
 *
 * Only prisma + the brand guard are mocked; the real aggregation logic in
 * lib/brand/overview.ts runs through the mocked prisma.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";
import { Prisma } from "@prisma/client";

const mockRequireBrandSession = vi.hoisted(() => vi.fn());
vi.mock("@/lib/brand-auth", () => ({
  requireBrandSession: () => mockRequireBrandSession(),
}));

const mockPrisma = vi.hoisted(() => ({
  user: { findUnique: vi.fn() },
  brandMembership: { findMany: vi.fn() },
  platformPost: { findMany: vi.fn() },
  connectedAccount: { findMany: vi.fn() },
  payment: { findMany: vi.fn() },
  payCycle: { findMany: vi.fn(), findFirst: vi.fn() },
  // getOrCreateBrandCampaign's read path (lib/brand-campaign.ts) — the
  // qualifiedVideos rollup gates on this brand's one campaign's
  // basePayMinViews/viewAggregationMode. `findFirst` resolving a row every
  // time short-circuits the get-OR-create's create branch (`campaign.create`,
  // `user.findUnique` for naming) — this route never mutates on a GET.
  campaign: { findFirst: vi.fn(), create: vi.fn() },
}));
vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

import { GET } from "@/app/api/brand/overview/route";

const BRAND = "brand-1";
const DAY_MS = 24 * 60 * 60 * 1000;

function req(qs = ""): NextRequest {
  return new NextRequest(`http://localhost/api/brand/overview${qs}`);
}

const brandOk = {
  userId: BRAND,
  brandId: BRAND,
  teamRole: "OWNER" as const,
  error: null,
};

/** A Date `days` days before now. */
function daysAgo(days: number): Date {
  return new Date(Date.now() - days * DAY_MS);
}

/** Auto-incrementing id so distinct `makePost()` calls never collide on the
 *  qualifiedVideos standalone-row dedup key (real PlatformPost rows always
 *  carry a unique id; this mock helper predates that requirement). */
let postIdCounter = 0;

function makePost(p: {
  views: number;
  platform?: string;
  uv?: string | null;
  postedAt?: Date | null;
  id?: string;
  markedIrrelevantAt?: Date | null;
}) {
  return {
    id: p.id ?? `post-${++postIdCounter}`,
    platform: p.platform ?? "INSTAGRAM",
    viewCount: p.views,
    postedAt: p.postedAt === undefined ? daysAgo(1) : p.postedAt,
    unifiedVideoLink: p.uv ? { unifiedVideoId: p.uv } : null,
    markedIrrelevantAt: p.markedIrrelevantAt ?? null,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mockRequireBrandSession.mockResolvedValue(brandOk);
  mockPrisma.user.findUnique.mockResolvedValue({ orgType: "BRAND" });
  mockPrisma.brandMembership.findMany.mockResolvedValue([
    { creatorId: "creator-a" },
  ]);
  mockPrisma.platformPost.findMany.mockResolvedValue([]);
  mockPrisma.connectedAccount.findMany.mockResolvedValue([]);
  mockPrisma.payment.findMany.mockResolvedValue([]);
  mockPrisma.payCycle.findMany.mockResolvedValue([]);
  mockPrisma.payCycle.findFirst.mockResolvedValue(null);
  // Default campaign: no view minimum set (basePayMinViews: 0), HIGHEST
  // aggregation — the existing-behavior default a NEW campaign carries.
  mockPrisma.campaign.findFirst.mockResolvedValue({
    id: "campaign-1",
    brandId: BRAND,
    userId: BRAND,
    basePayMinViews: 0,
    viewAggregationMode: "HIGHEST",
  });
});

describe("GET /api/brand/overview · auth", () => {
  it("propagates the guard's 401 and never touches the DB", async () => {
    const unauthorized = new Response(JSON.stringify({ error: "x" }), {
      status: 401,
    });
    mockRequireBrandSession.mockResolvedValue({
      userId: null,
      brandId: null,
      teamRole: null,
      error: unauthorized,
    });
    const res = await GET(req());
    expect(res).toBe(unauthorized);
    expect(mockPrisma.user.findUnique).not.toHaveBeenCalled();
    expect(mockPrisma.platformPost.findMany).not.toHaveBeenCalled();
    expect(mockPrisma.payment.findMany).not.toHaveBeenCalled();
  });

  it("rejects a COMMUNITY org with 403 before any aggregation", async () => {
    mockPrisma.user.findUnique.mockResolvedValue({ orgType: "COMMUNITY" });
    const res = await GET(req());
    const body = await res.json();
    expect(res.status).toBe(403);
    expect(body.error).toMatch(/community/i);
    expect(mockPrisma.brandMembership.findMany).not.toHaveBeenCalled();
    expect(mockPrisma.platformPost.findMany).not.toHaveBeenCalled();
  });
});

describe("GET /api/brand/overview · empty brand", () => {
  it("zeroes post/audience metrics without querying them, but still reports payouts + cycles", async () => {
    mockPrisma.brandMembership.findMany.mockResolvedValue([]);
    mockPrisma.payment.findMany.mockResolvedValue([
      { amount: new Prisma.Decimal("25.00"), status: "SENT" },
    ]);
    const res = await GET(req());
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.videos).toEqual({
      total: 0,
      byPlatform: { INSTAGRAM: 0, TIKTOK: 0, YOUTUBE: 0, FACEBOOK: 0 },
    });
    expect(body.views.total).toBe(0);
    expect(body.audience.total).toBe(0);
    // Payment rows are brand-keyed (they outlive a departed creator).
    expect(body.payouts).toEqual({ total: 25, paid: 25, pending: 0 });
    expect(mockPrisma.platformPost.findMany).not.toHaveBeenCalled();
    expect(mockPrisma.connectedAccount.findMany).not.toHaveBeenCalled();
  });
});

describe("GET /api/brand/overview · brand scope (#244)", () => {
  it("pins the PlatformPost read to this brand's campaign accounts", async () => {
    await GET(req("?range=all"));
    const where = mockPrisma.platformPost.findMany.mock.calls[0][0].where;
    expect(where.connectedAccount.userId.in).toEqual(["creator-a"]);
    expect(where.connectedAccount.disconnectedAt).toBeNull();
    expect(where.connectedAccount.campaign).toEqual({ brandId: BRAND });
    // Never a concrete campaignId (BUG A guard).
    expect(where).not.toHaveProperty("campaignId");
  });

  it("pins the audience (ConnectedAccount) read to this brand's campaign accounts", async () => {
    await GET(req("?range=all"));
    const where = mockPrisma.connectedAccount.findMany.mock.calls[0][0].where;
    expect(where.userId.in).toEqual(["creator-a"]);
    expect(where.disconnectedAt).toBeNull();
    expect(where.campaign).toEqual({ brandId: BRAND });
  });

  it("pins the payouts (Payment) read to this brand", async () => {
    await GET(req("?range=all"));
    const where = mockPrisma.payment.findMany.mock.calls[0][0].where;
    expect(where.brandId).toBe(BRAND);
  });
});

describe("GET /api/brand/overview · range windows", () => {
  it("all-time applies no postedAt filter and returns deltas: null", async () => {
    const res = await GET(req("?range=all"));
    const body = await res.json();
    const where = mockPrisma.platformPost.findMany.mock.calls[0][0].where;
    expect(where.postedAt).toBeUndefined();
    expect(body.range).toBe("all");
    expect(body.deltas).toBeNull();
    expect(body.start).toBeNull();
    expect(body.end).toBeNull();
  });

  it("an unknown range falls back to all-time (no 500)", async () => {
    const res = await GET(req("?range=garbage"));
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.range).toBe("all");
  });

  it("week fetches DOUBLE the window (prior 7d ride along for the delta)", async () => {
    await GET(req("?range=week"));
    const where = mockPrisma.platformPost.findMany.mock.calls[0][0].where;
    const gte: Date = where.postedAt.gte;
    // ~14 days back (7d visible + 7d prior), within a small clock tolerance.
    const expected = Date.now() - 14 * DAY_MS;
    expect(Math.abs(gte.getTime() - expected)).toBeLessThan(5_000);
  });

  it("day/week/month report current-vs-prior deltas; only in-window posts count toward totals", async () => {
    mockPrisma.platformPost.findMany.mockResolvedValue([
      // Visible window (last 7d).
      makePost({ views: 600, postedAt: daysAgo(1) }),
      makePost({ views: 400, postedAt: daysAgo(2) }),
      // Prior window (7–14d ago) — delta baseline only.
      makePost({ views: 500, postedAt: daysAgo(10) }),
    ]);
    const res = await GET(req("?range=week"));
    const body = await res.json();
    expect(body.views.total).toBe(1000); // prior-window post excluded
    expect(body.videos.total).toBe(2);
    expect(body.deltas).not.toBeNull();
    expect(body.deltas.views).toMatchObject({
      current: 1000,
      previous: 500,
      deltaPct: 100,
      direction: "up",
    });
    expect(body.deltas.videos).toMatchObject({ current: 2, previous: 1 });
  });

  it("a zero prior window yields a null deltaPct ('new'), never divide-by-zero", async () => {
    mockPrisma.platformPost.findMany.mockResolvedValue([
      // Well inside the trailing 24h window (daysAgo(1) would sit ON the
      // boundary and race the clock into the prior window).
      makePost({ views: 100, postedAt: new Date(Date.now() - 2 * 60 * 60 * 1000) }),
    ]);
    const res = await GET(req("?range=day"));
    const body = await res.json();
    expect(body.deltas.views).toMatchObject({
      deltaPct: null,
      direction: "up",
    });
  });
});

describe("GET /api/brand/overview · custom range", () => {
  it("forwards start/end into the window, end-of-day inclusive, deltas null", async () => {
    const res = await GET(req("?range=custom&start=2026-01-01&end=2026-01-31"));
    const body = await res.json();
    const where = mockPrisma.platformPost.findMany.mock.calls[0][0].where;
    expect(where.postedAt.gte.toISOString()).toBe("2026-01-01T00:00:00.000Z");
    expect(where.postedAt.lte.toISOString()).toBe("2026-01-31T23:59:59.999Z");
    expect(body.deltas).toBeNull();
    expect(body.start).toBe("2026-01-01T00:00:00.000Z");
    expect(body.end).toBe("2026-01-31T23:59:59.999Z");
  });

  it("a same-day custom range (start === end) is a valid one-day window", async () => {
    const res = await GET(req("?range=custom&start=2026-01-05&end=2026-01-05"));
    expect(res.status).toBe(200);
    const where = mockPrisma.platformPost.findMany.mock.calls[0][0].where;
    expect(where.postedAt.gte.toISOString()).toBe("2026-01-05T00:00:00.000Z");
    expect(where.postedAt.lte.toISOString()).toBe("2026-01-05T23:59:59.999Z");
  });

  it.each([
    ["both bounds missing", "?range=custom"],
    ["only end missing", "?range=custom&start=2026-01-01"],
    ["only start missing", "?range=custom&end=2026-01-31"],
    ["a non-ISO bound", "?range=custom&start=not-a-date&end=2026-01-31"],
    ["inverted (start > end)", "?range=custom&start=2026-02-01&end=2026-01-01"],
  ])("rejects a custom range with %s (400, no broad read)", async (_label, qs) => {
    const res = await GET(req(qs));
    const body = await res.json();
    expect(res.status).toBe(400);
    expect(body.error).toMatch(/start and end/i);
    expect(mockPrisma.platformPost.findMany).not.toHaveBeenCalled();
    expect(mockPrisma.payment.findMany).not.toHaveBeenCalled();
  });
});

describe("GET /api/brand/overview · cycle range", () => {
  const CYCLE = {
    id: "cycle-1",
    periodStart: new Date("2026-05-01T00:00:00Z"),
    periodEnd: new Date("2026-05-14T23:59:59Z"),
  };

  it("rejects a cycle range without a cycleId (400, no reads)", async () => {
    const res = await GET(req("?range=cycle"));
    const body = await res.json();
    expect(res.status).toBe(400);
    expect(body.error).toMatch(/cycleId/i);
    expect(mockPrisma.platformPost.findMany).not.toHaveBeenCalled();
  });

  it("404s an unknown/foreign cycle — the lookup is brand-scoped", async () => {
    mockPrisma.payCycle.findFirst.mockResolvedValue(null);
    const res = await GET(req("?range=cycle&cycleId=other-brands-cycle"));
    const body = await res.json();
    expect(res.status).toBe(404);
    expect(body.error).toMatch(/not found/i);
    // Ownership is enforced IN the lookup (a foreign id reads as not-found).
    const where = mockPrisma.payCycle.findFirst.mock.calls[0][0].where;
    expect(where).toEqual({ id: "other-brands-cycle", brandId: BRAND });
    expect(mockPrisma.platformPost.findMany).not.toHaveBeenCalled();
  });

  it("scopes posts to the cycle's bounds and payouts to the cycle's Payment rows", async () => {
    mockPrisma.payCycle.findFirst.mockResolvedValue(CYCLE);
    mockPrisma.payment.findMany.mockResolvedValue([
      { amount: new Prisma.Decimal("40.00"), status: "SENT" },
      { amount: new Prisma.Decimal("10.00"), status: "PENDING" },
    ]);
    const res = await GET(req("?range=cycle&cycleId=cycle-1"));
    const body = await res.json();
    expect(res.status).toBe(200);

    const postWhere = mockPrisma.platformPost.findMany.mock.calls[0][0].where;
    expect(postWhere.postedAt.gte).toEqual(CYCLE.periodStart);
    expect(postWhere.postedAt.lte).toEqual(CYCLE.periodEnd);

    // A cycle's payouts are created at CLOSE time (after periodEnd) — so the
    // payment scope is the cycle's own rows, never a createdAt window.
    const payWhere = mockPrisma.payment.findMany.mock.calls[0][0].where;
    expect(payWhere.payCycleId).toBe("cycle-1");
    expect(payWhere.createdAt).toBeUndefined();

    expect(body.range).toBe("cycle");
    expect(body.cycleId).toBe("cycle-1");
    expect(body.payouts).toEqual({ total: 50, paid: 40, pending: 10 });
    expect(body.deltas).toBeNull();
    expect(body.start).toBe(CYCLE.periodStart.toISOString());
    expect(body.end).toBe(CYCLE.periodEnd.toISOString());
  });
});

describe("GET /api/brand/overview · dedup + platform splits", () => {
  it("counts a cross-posted UnifiedVideo once combined, once per platform in the split", async () => {
    mockPrisma.platformPost.findMany.mockResolvedValue([
      makePost({ views: 100, platform: "INSTAGRAM", uv: "uv-1" }),
      makePost({ views: 300, platform: "TIKTOK", uv: "uv-1" }),
      makePost({ views: 50, platform: "TIKTOK", uv: null }), // standalone
    ]);
    const res = await GET(req("?range=all"));
    const body = await res.json();
    expect(body.videos.total).toBe(2); // uv-1 (combined) + standalone
    expect(body.videos.byPlatform).toEqual({
      INSTAGRAM: 1,
      TIKTOK: 2,
      YOUTUBE: 0,
      FACEBOOK: 0,
    });
    // Views are TOTAL REACH — every platform copy counts.
    expect(body.views.total).toBe(450);
    expect(body.views.byPlatform).toEqual({
      INSTAGRAM: 100,
      TIKTOK: 350,
      YOUTUBE: 0,
      FACEBOOK: 0,
    });
  });

  it("lands a FACEBOOK post's views + video in the FB chip split (hand-checked)", async () => {
    mockPrisma.platformPost.findMany.mockResolvedValue([
      makePost({ views: 700, platform: "FACEBOOK", uv: null }),
      makePost({ views: 300, platform: "INSTAGRAM", uv: null }),
    ]);
    const res = await GET(req("?range=all"));
    const body = await res.json();
    // 700 FB + 300 IG = 1000 total reach; FB carries its own chip value.
    expect(body.views.total).toBe(1000);
    expect(body.views.byPlatform).toEqual({
      INSTAGRAM: 300,
      TIKTOK: 0,
      YOUTUBE: 0,
      FACEBOOK: 700,
    });
    expect(body.videos.total).toBe(2);
    expect(body.videos.byPlatform).toEqual({
      INSTAGRAM: 1,
      TIKTOK: 0,
      YOUTUBE: 0,
      FACEBOOK: 1,
    });
  });

  it("all-time includes legacy null-postedAt posts (matches the content donut)", async () => {
    mockPrisma.platformPost.findMany.mockResolvedValue([
      makePost({ views: 100, postedAt: null }),
    ]);
    const res = await GET(req("?range=all"));
    const body = await res.json();
    expect(body.videos.total).toBe(1);
    expect(body.views.total).toBe(100);
  });

  it("null viewCounts coalesce to 0 — totals never NaN", async () => {
    mockPrisma.platformPost.findMany.mockResolvedValue([
      {
        platform: "INSTAGRAM",
        viewCount: null,
        postedAt: daysAgo(1),
        unifiedVideoLink: null,
      },
    ]);
    const res = await GET(req("?range=all"));
    const body = await res.json();
    expect(body.views.total).toBe(0);
    expect(body.videos.total).toBe(1);
  });
});

describe("GET /api/brand/overview · payouts math", () => {
  it("splits paid (SENT/CONFIRMED) from pending (PENDING/APPROVED); FAILED counts in neither", async () => {
    mockPrisma.payment.findMany.mockResolvedValue([
      { amount: new Prisma.Decimal("10.10"), status: "SENT" },
      { amount: new Prisma.Decimal("20.20"), status: "CONFIRMED" },
      { amount: new Prisma.Decimal("5.05"), status: "PENDING" },
      { amount: new Prisma.Decimal("2.50"), status: "APPROVED" },
      { amount: new Prisma.Decimal("99.99"), status: "FAILED" },
    ]);
    const res = await GET(req("?range=all"));
    const body = await res.json();
    // Decimal math: 10.10 + 20.20 = exactly 30.3 (no float drift).
    expect(body.payouts.paid).toBe(30.3);
    expect(body.payouts.pending).toBe(7.55);
    expect(body.payouts.total).toBe(37.85);
  });

  it("windows non-cycle payouts on createdAt with the resolved bounds", async () => {
    await GET(req("?range=custom&start=2026-01-01&end=2026-01-31"));
    const where = mockPrisma.payment.findMany.mock.calls[0][0].where;
    expect(where.createdAt.gte.toISOString()).toBe("2026-01-01T00:00:00.000Z");
    expect(where.createdAt.lte.toISOString()).toBe("2026-01-31T23:59:59.999Z");
    expect(where.payCycleId).toBeUndefined();
  });

  it("all-time payouts apply no createdAt window", async () => {
    await GET(req("?range=all"));
    const where = mockPrisma.payment.findMany.mock.calls[0][0].where;
    expect(where.createdAt).toBeUndefined();
  });
});

describe("GET /api/brand/overview · audience", () => {
  it("sums CURRENT followersCount per platform (null → 0; FACEBOOK is a split platform)", async () => {
    mockPrisma.connectedAccount.findMany.mockResolvedValue([
      { platform: "INSTAGRAM", followersCount: 1_000 },
      { platform: "INSTAGRAM", followersCount: 250 },
      { platform: "TIKTOK", followersCount: null },
      { platform: "YOUTUBE", followersCount: 75 },
      { platform: "FACEBOOK", followersCount: 9_999 }, // first-class since the FB pass
    ]);
    const res = await GET(req("?range=all"));
    const body = await res.json();
    expect(body.audience.byPlatform).toEqual({
      INSTAGRAM: 1_250,
      TIKTOK: 0,
      YOUTUBE: 75,
      FACEBOOK: 9_999,
    });
    // Headline always equals the sum of its chips: 1250 + 0 + 75 + 9999.
    expect(body.audience.total).toBe(11_324);
  });

  it("audience is a snapshot — the same read regardless of range", async () => {
    await GET(req("?range=week"));
    const where = mockPrisma.connectedAccount.findMany.mock.calls[0][0].where;
    expect(where).not.toHaveProperty("createdAt");
    expect(where).not.toHaveProperty("postedAt");
  });
});

describe("GET /api/brand/overview · qualifiedVideos", () => {
  it("no minimum set (basePayMinViews: 0): every non-irrelevant video qualifies, echoing viewMinimum: 0", async () => {
    mockPrisma.platformPost.findMany.mockResolvedValue([
      makePost({ views: 0 }),
      makePost({ views: 1 }),
    ]);
    const res = await GET(req("?range=all"));
    const body = await res.json();
    expect(body.qualifiedVideos).toEqual({ total: 2, viewMinimum: 0 });
  });

  it("a minimum IS set: only videos at/above it qualify, echoing viewMinimum", async () => {
    mockPrisma.campaign.findFirst.mockResolvedValue({
      id: "campaign-1",
      brandId: BRAND,
      userId: BRAND,
      basePayMinViews: 500,
      viewAggregationMode: "HIGHEST",
    });
    mockPrisma.platformPost.findMany.mockResolvedValue([
      makePost({ views: 500 }), // exactly at the floor — qualifies
      makePost({ views: 499 }), // just under — does not
    ]);
    const res = await GET(req("?range=all"));
    const body = await res.json();
    expect(body.qualifiedVideos).toEqual({ total: 1, viewMinimum: 500 });
  });

  it("a video passing the minimum but marked irrelevant does NOT qualify", async () => {
    mockPrisma.campaign.findFirst.mockResolvedValue({
      id: "campaign-1",
      brandId: BRAND,
      userId: BRAND,
      basePayMinViews: 500,
      viewAggregationMode: "HIGHEST",
    });
    mockPrisma.platformPost.findMany.mockResolvedValue([
      makePost({ views: 10_000, markedIrrelevantAt: new Date("2026-01-01") }),
      makePost({ views: 10_000 }), // same views, not marked — qualifies
    ]);
    const res = await GET(req("?range=all"));
    const body = await res.json();
    expect(body.qualifiedVideos).toEqual({ total: 1, viewMinimum: 500 });
  });

  it("empty brand: qualifiedVideos is a legitimate 0, not omitted/NaN", async () => {
    mockPrisma.brandMembership.findMany.mockResolvedValue([]);
    const res = await GET(req("?range=all"));
    const body = await res.json();
    expect(body.qualifiedVideos).toEqual({ total: 0, viewMinimum: 0 });
    expect(mockPrisma.platformPost.findMany).not.toHaveBeenCalled();
  });
});

describe("GET /api/brand/overview · cycles list", () => {
  it("returns OPEN cycles first, then past ones, each newest-first", async () => {
    // prisma returns periodEnd-desc; the lib re-groups OPEN to the front.
    mockPrisma.payCycle.findMany.mockResolvedValue([
      {
        id: "closed-new",
        periodStart: new Date("2026-05-15T00:00:00Z"),
        periodEnd: new Date("2026-05-28T00:00:00Z"),
        status: "CLOSED",
        campaign: { name: "Launch" },
      },
      {
        id: "open-1",
        periodStart: new Date("2026-05-01T00:00:00Z"),
        periodEnd: new Date("2026-05-14T00:00:00Z"),
        status: "OPEN",
        campaign: { name: "Launch" },
      },
      {
        id: "paid-old",
        periodStart: new Date("2026-04-01T00:00:00Z"),
        periodEnd: new Date("2026-04-14T00:00:00Z"),
        status: "PAID",
        campaign: null,
      },
    ]);
    const res = await GET(req("?range=all"));
    const body = await res.json();
    expect(body.cycles.map((c: { id: string }) => c.id)).toEqual([
      "open-1",
      "closed-new",
      "paid-old",
    ]);
    expect(body.cycles[0]).toMatchObject({
      status: "OPEN",
      campaignName: "Launch",
      periodStart: "2026-05-01T00:00:00.000Z",
      periodEnd: "2026-05-14T00:00:00.000Z",
    });
    expect(body.cycles[2].campaignName).toBeNull();
    // List query is brand-scoped.
    const where = mockPrisma.payCycle.findMany.mock.calls[0][0].where;
    expect(where).toEqual({ brandId: BRAND });
  });
});
