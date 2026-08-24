/**
 * Integration tests for GET /api/dashboard/analytics-bands — the CREATOR port
 * of the brand/community trends + platform-mix bands (owner: bring the leader
 * components over "only for the creator and their metrics instead").
 *
 * Pinned:
 *  - 401 propagates when there is no session (resolveActingUserId error); no
 *    DB read.
 *  - CREATOR scope (self): every PlatformPost read covers ONLY the acting
 *    user's accounts — NO `campaign` pin and NO markedIrrelevantAt filter in
 *    the WHERE (creator lens keeps disowned videos for reach; the earnings
 *    lanes skip them via the selected column, exactly like the community
 *    trends lane).
 *  - View-as tenant scope: when impersonating, the account filter is ANDed
 *    with `connectedAccountScopeWhere(scopeOrgId, userId)` on EVERY
 *    PlatformPost read — the same F3-r4 predicate the sibling
 *    /api/dashboard/top-videos threads.
 *  - Window parsing: default 30d; 90d honored; garbage falls back (no 500).
 *  - The payload shape: `trends` (TrendsData) + `content` (ContentData) with
 *    an EMPTY topVideos bake (the interactive card self-fetches its rows).
 *
 * Only prisma + the acting-user resolver + the scope helper are mocked; the
 * REAL aggregateTrends/aggregateContent run through mocked prisma.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const mockResolveActingUserId = vi.hoisted(() => vi.fn());
vi.mock("@/lib/community", () => ({
  resolveActingUserId: () => mockResolveActingUserId(),
}));

const mockConnectedAccountScopeWhere = vi.hoisted(() => vi.fn());
vi.mock("@/lib/community/session-scope", () => ({
  connectedAccountScopeWhere: (scopeOrgId: string, userId: string) =>
    mockConnectedAccountScopeWhere(scopeOrgId, userId),
}));

const mockPrisma = vi.hoisted(() => ({
  user: { findUnique: vi.fn() },
  // `findFirst` + `count` back the all-time empty-state context
  // (`fetchLifetimeContext`) — two scoped reads that feed the chart copy and
  // no series.
  platformPost: { findMany: vi.fn(), count: vi.fn(), findFirst: vi.fn() },
  campaign: { findMany: vi.fn() },
  brandMembership: { findMany: vi.fn() },
}));
vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

import { GET } from "@/app/api/dashboard/analytics-bands/route";

function req(qs = ""): NextRequest {
  return new NextRequest(
    `http://localhost/api/dashboard/analytics-bands${qs}`,
  );
}

const selfActing = {
  actingUserId: "user-1",
  sessionUserId: "user-1",
  scopeOrgId: null,
  impersonating: false,
  leaderId: null,
  error: null,
};

/** A minimal PlatformPost row satisfying BOTH aggregation selects. */
function makePost(p: {
  id: string;
  views: number;
  platform?: string;
  postedAt?: Date;
}) {
  return {
    id: `row-${p.id}`,
    platformPostId: p.id,
    platform: p.platform ?? "INSTAGRAM",
    mediaUrl: `https://cdn/${p.id}.jpg`,
    permalinkUrl: null,
    caption: p.id,
    viewCount: p.views,
    likeCount: 1,
    commentCount: 0,
    postedAt: p.postedAt ?? new Date(),
    connectedAccountId: "acc-1",
    manualEarningsOverride: null,
    excludeFromEarnings: false,
    markedIrrelevantAt: null,
    connectedAccount: { userId: "user-1", username: "jess" },
    unifiedVideoLink: null,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mockResolveActingUserId.mockResolvedValue(selfActing);
  mockPrisma.user.findUnique.mockResolvedValue({ name: "Jess" });
  mockPrisma.platformPost.findMany.mockResolvedValue([]);
  mockPrisma.platformPost.count.mockResolvedValue(0);
  mockPrisma.platformPost.findFirst.mockResolvedValue(null);
  mockPrisma.campaign.findMany.mockResolvedValue([]);
  mockPrisma.brandMembership.findMany.mockResolvedValue([]);
});

describe("GET /api/dashboard/analytics-bands · auth", () => {
  it("propagates the resolver's error and never touches the DB", async () => {
    const unauthorized = new Response(JSON.stringify({ error: "x" }), {
      status: 401,
    });
    mockResolveActingUserId.mockResolvedValue({
      actingUserId: null,
      sessionUserId: null,
      scopeOrgId: null,
      impersonating: false,
      leaderId: null,
      error: unauthorized,
    });
    const res = await GET(req());
    expect(res).toBe(unauthorized);
    expect(mockPrisma.platformPost.findMany).not.toHaveBeenCalled();
  });
});

describe("GET /api/dashboard/analytics-bands · creator scope", () => {
  it("every PlatformPost read pins the acting user's accounts — no campaign pin, no irrelevant filter", async () => {
    const res = await GET(req());
    expect(res.status).toBe(200);
    expect(
      mockPrisma.platformPost.findMany.mock.calls.length,
    ).toBeGreaterThan(0);
    for (const call of mockPrisma.platformPost.findMany.mock.calls) {
      const where = call[0].where;
      // Trends pins `userId: { in: [...] }`; content the same — both must
      // cover ONLY the acting user.
      expect(where.connectedAccount.userId).toEqual({ in: ["user-1"] });
      expect(where.connectedAccount.disconnectedAt).toBeNull();
      expect(where.connectedAccount.campaign).toBeUndefined();
      expect(where.markedIrrelevantAt).toBeUndefined();
    }
    expect(mockConnectedAccountScopeWhere).not.toHaveBeenCalled();
  });

  it("under View-as, ANDs the tenant scope onto EVERY PlatformPost read (F3-r4 parity)", async () => {
    mockResolveActingUserId.mockResolvedValue({
      ...selfActing,
      scopeOrgId: "org-1",
      impersonating: true,
      leaderId: "leader-1",
    });
    const scopeCampaign = {
      OR: [
        { brandId: "org-1" },
        { brandId: null, masterCampaignId: { in: [] } },
      ],
    };
    mockConnectedAccountScopeWhere.mockResolvedValue({
      userId: "user-1",
      campaign: scopeCampaign,
    });

    const res = await GET(req());
    expect(res.status).toBe(200);
    expect(mockConnectedAccountScopeWhere).toHaveBeenCalledWith(
      "org-1",
      "user-1",
    );
    for (const call of mockPrisma.platformPost.findMany.mock.calls) {
      const where = call[0].where;
      expect(where.connectedAccount.campaign).toEqual(scopeCampaign);
      // Tenant scope must not smuggle in the brand lens.
      expect(where.markedIrrelevantAt).toBeUndefined();
    }
  });
});

describe("GET /api/dashboard/analytics-bands · payload", () => {
  it("returns creator-scoped trends + platform-mix content with an EMPTY topVideos bake", async () => {
    mockPrisma.platformPost.findMany.mockResolvedValue([
      makePost({ id: "p1", views: 1_000 }),
      makePost({ id: "p2", views: 500, platform: "TIKTOK" }),
    ]);

    const res = await GET(req());
    const body = await res.json();
    expect(res.status).toBe(200);

    // Trends: the shared series shapes, zero-seeded across the window.
    expect(body.trends.window).toBe("30d");
    expect(Array.isArray(body.trends.cadence)).toBe(true);
    expect(Array.isArray(body.trends.earnings)).toBe(true);

    // Content: the platform-mix trio is populated…
    const byPlatform = Object.fromEntries(
      body.content.platformViews.map((s: { platform: string }) => [
        s.platform,
        s,
      ]),
    );
    expect(byPlatform.INSTAGRAM).toMatchObject({ views: 1_000, videos: 1 });
    expect(byPlatform.TIKTOK).toMatchObject({ views: 500, videos: 1 });
    expect(body.content.totalVideosDeduped).toBe(2);
    // …while the topVideos bake stays EMPTY (the interactive card owns it).
    expect(body.content.topVideos).toEqual([]);
  });

  it("honors window=90d and falls back to 30d on garbage (no 500)", async () => {
    const res90 = await GET(req("?window=90d"));
    expect((await res90.json()).trends.window).toBe("90d");

    const resGarbage = await GET(req("?window=1000d"));
    expect(resGarbage.status).toBe(200);
    expect((await resGarbage.json()).trends.window).toBe("30d");
  });
});

describe("GET /api/dashboard/analytics-bands · page-level range (from/to)", () => {
  it("REGRESSION PIN: no from/to (the page's default 'All time' state) is byte-identical to before range wiring — window=30d, unbounded content", async () => {
    mockPrisma.platformPost.findMany.mockResolvedValue([
      makePost({ id: "old", views: 999, postedAt: new Date("2020-01-01") }),
    ]);

    const res = await GET(req());
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.trends.window).toBe("30d");
    // A post from 2020 has NO `postedAt` in-window for the trend series
    // (outside the trailing 30d), but the content donut is UNFILTERED —
    // exactly today's pre-range-wiring behavior (aggregateContent has never
    // been date-windowed).
    const byPlatform = Object.fromEntries(
      body.content.platformViews.map((s: { platform: string }) => [
        s.platform,
        s,
      ]),
    );
    expect(byPlatform.INSTAGRAM).toMatchObject({ views: 999, videos: 1 });

    // No date filter reached the PlatformPost queries at all — the TRENDS
    // read always carries a `gte` (its own trailing-window default), but
    // never an `lte`; the CONTENT read carries no `postedAt` key whatsoever
    // (aggregateContent has never been date-windowed by default).
    for (const call of mockPrisma.platformPost.findMany.mock.calls) {
      expect(call[0].where.postedAt?.lte).toBeUndefined();
    }
  });

  it("valid from/to REPLACES the window-derived bounds for BOTH trends AND content (the reported bug: donuts must actually change with the range)", async () => {
    mockPrisma.platformPost.findMany.mockResolvedValue([
      makePost({ id: "in", views: 100, postedAt: new Date("2026-06-15") }),
    ]);

    const res = await GET(
      req("?from=2026-06-01T00:00:00.000Z&to=2026-06-30T23:59:59.999Z"),
    );
    const body = await res.json();
    expect(res.status).toBe(200);

    // The trend series' day axis spans exactly the requested range, not a
    // trailing-from-now window.
    expect(body.trends.cadence[0].date).toBe("2026-06-01");
    expect(body.trends.cadence.at(-1).date).toBe("2026-06-30");

    // Every PlatformPost read — trends AND content — carries BOTH bounds.
    // This is the actual bug fix: before, `aggregateContent`'s query had NO
    // `postedAt` filter at all, so the donuts could never reflect a range
    // change no matter how the client was wired.
    expect(mockPrisma.platformPost.findMany.mock.calls.length).toBe(2);
    for (const call of mockPrisma.platformPost.findMany.mock.calls) {
      const postedAt = call[0].where.postedAt;
      expect(postedAt.gte.toISOString()).toBe("2026-06-01T00:00:00.000Z");
      expect(postedAt.lte.toISOString()).toBe("2026-06-30T23:59:59.999Z");
    }
  });

  it("an inverted or partial from/to pair is ignored (falls back to the window default, no 500)", async () => {
    const inverted = await GET(
      req("?from=2026-06-30T00:00:00.000Z&to=2026-06-01T00:00:00.000Z"),
    );
    expect(inverted.status).toBe(200);
    expect((await inverted.json()).trends.window).toBe("30d");

    const fromOnly = await GET(req("?from=2026-06-01T00:00:00.000Z"));
    expect(fromOnly.status).toBe(200);
    expect((await fromOnly.json()).trends.window).toBe("30d");

    const garbage = await GET(req("?from=not-a-date&to=also-not-a-date"));
    expect(garbage.status).toBe(200);
    expect((await garbage.json()).trends.window).toBe("30d");
  });
});

describe("GET /api/dashboard/analytics-bands · window=all (\"All time\")", () => {
  const OLD = new Date("2025-01-05T00:00:00.000Z");

  it("REGRESSION: All time is NOT a 30-day window — the lower bound is the creator's earliest post", async () => {
    // The owner's report: the selector read "All time" while the card read
    // "last 30 days", because the All-time selection resolved to a 30-day
    // window. Posts older than 30 days must now be inside the trend window.
    mockPrisma.platformPost.findFirst.mockResolvedValue({ postedAt: OLD });
    mockPrisma.platformPost.findMany.mockResolvedValue([
      makePost({ id: "old", views: 999, postedAt: OLD }),
    ]);

    const res = await GET(req("?window=all"));
    expect(res.status).toBe(200);

    // The TRENDS read (the one carrying a postedAt.gte) reaches back to the
    // earliest post, not ~30 days.
    const gtes = mockPrisma.platformPost.findMany.mock.calls
      .map((c) => c[0].where.postedAt?.gte)
      .filter(Boolean) as Date[];
    expect(gtes.length).toBeGreaterThan(0);
    for (const gte of gtes) {
      expect(gte.getTime()).toBe(OLD.getTime());
      // …and emphatically not the trailing 30-day floor.
      expect(Date.now() - gte.getTime()).toBeGreaterThan(
        40 * 24 * 60 * 60 * 1000,
      );
    }

    // The zero-seeded day axis spans the real history, not 30 buckets.
    const body = await res.json();
    expect(body.trends.earnings.length).toBeGreaterThan(300);
    expect(body.trends.earnings[0].date).toBe("2025-01-05");
  });

  it("no posts at all → falls back to the 30d default rather than inventing a floor", async () => {
    mockPrisma.platformPost.findFirst.mockResolvedValue(null);
    const res = await GET(req("?window=all"));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.trends.earnings.length).toBe(30);
  });

  it("explicit from/to still wins over window=all", async () => {
    mockPrisma.platformPost.findFirst.mockResolvedValue({ postedAt: OLD });
    const res = await GET(
      req("?window=all&from=2026-06-01T00:00:00.000Z&to=2026-06-07T00:00:00.000Z"),
    );
    expect(res.status).toBe(200);
    const gtes = mockPrisma.platformPost.findMany.mock.calls
      .map((c) => c[0].where.postedAt?.gte)
      .filter(Boolean) as Date[];
    for (const gte of gtes) {
      expect(gte.toISOString()).toBe("2026-06-01T00:00:00.000Z");
    }
  });
});
