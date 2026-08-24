/**
 * GET /api/dashboard — the `from`/`to` analytics window (page-level range
 * selector).
 *
 * Pinned:
 *  - Validation: malformed `from`/`to` and `from` > `to` → 400 before any
 *    data access.
 *  - NO params = all-time = the exact historical behavior: no postedAt
 *    filter on any platform-post lane, no links predicate on the
 *    unified-video count, publishedThisWeek keeps its trailing-7d bound, and
 *    the response is byte-identical across two identical calls.
 *  - WINDOWED vs UNWINDOWED split: posted/engagement/per-platform/earnings
 *    lanes carry the postedAt window; the Scheduled queue and Failed backlog
 *    counts carry NO time filter at all.
 *  - `to` defaults to now when only `from` is sent; a date-only `to` is
 *    inclusive of its whole UTC day.
 *
 * Heavy collaborators (prisma, session, sync, queue) are mocked exactly like
 * route-earnings.test.ts; assertions inspect the prisma `where` shapes the
 * route actually issued.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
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
vi.mock("@/lib/queue", () => ({ matchQueue: { add: vi.fn() } }));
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
const NOW = new Date("2026-07-21T12:00:00.000Z");
const DAY_MS = 24 * 60 * 60 * 1000;

function req(qs = "") {
  return new NextRequest(`http://localhost/api/dashboard${qs}`);
}

type WhereCall = { where: Record<string, any> };

/** All scheduledPost.count wheres issued by the last GET. */
function scheduledCountWheres(): Record<string, any>[] {
  return mocks.prisma.scheduledPost.count.mock.calls.map(
    (c: WhereCall[]) => c[0].where,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
  mocks.requireSession.mockResolvedValue({ userId: USER_ID, error: null });
  mocks.resolveActingUserId.mockResolvedValue({
    actingUserId: USER_ID,
    scopeOrgId: null,
    impersonating: false,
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
  mocks.prisma.scheduledPost.count.mockResolvedValue(2);
  mocks.prisma.scheduledPost.findMany.mockResolvedValue([]);
  // TWO campaign.findMany shapes: the cards list vs the revenue scope —
  // route on the select shape (route-earnings convention). The revenue
  // campaign carries one connected account so the earnings platformPost
  // query RUNS (its `where` is what the window tests inspect).
  mocks.prisma.campaign.findMany.mockImplementation(
    (args: { select?: Record<string, unknown> }) =>
      Promise.resolve(
        args?.select && "paymentPerVideo" in args.select
          ? [
              {
                id: "camp-1",
                name: "Camp",
                paymentPerVideo: null,
                basePayMinViews: 0,
                viewBonuses: null,
                viewBonusMode: "REPLACE",
                cpmRate: null,
                cpmViewUnit: 1000,
                cpmCapViews: null,
                cpmTiers: null,
                cpmMode: "ADD",
                cpmMinViews: null,
                tierEvaluationMode: "PER_VIDEO",
                connectedAccounts: [{ id: "acc-1" }],
              },
            ]
          : [],
      ),
  );
  mocks.prisma.platformPost.aggregate.mockResolvedValue({
    _sum: { viewCount: 100, likeCount: 10, commentCount: 5 },
    _count: 3,
  });
  mocks.prisma.platformPost.count.mockResolvedValue(2);
  mocks.prisma.platformPost.groupBy.mockResolvedValue([
    { platform: "INSTAGRAM", _sum: { viewCount: 60 } },
    { platform: "TIKTOK", _sum: { viewCount: 40 } },
  ]);
  // Two DISTINCT ungrouped posts for the unique-video lane; the earnings lane
  // (selected by shape) stays empty.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  mocks.prisma.platformPost.findMany.mockImplementation((args: any) =>
    Promise.resolve(
      args?.select?.excludeFromEarnings
        ? []
        : [
            { platform: "INSTAGRAM", platformPostId: "ig-1" },
            { platform: "TIKTOK", platformPostId: "tt-1" },
          ],
    ),
  );
  mocks.prisma.unifiedVideo.count.mockResolvedValue(1);
});


/**
 * The ungrouped unique-video lane is a `findMany` selecting the identity
 * columns, not a `count()` — a row count reads one post synced under two
 * providers as two videos (lib/platform-post-identity.ts). Select the call by
 * its SELECT shape rather than by position, so adding a lane can never
 * silently re-point these assertions at the wrong query.
 */
function uniqueVideoLaneCall() {
  return mocks.prisma.platformPost.findMany.mock.calls.find(
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (c: any) => c[0]?.select?.platformPostId && !c[0]?.select?.excludeFromEarnings,
  )![0];
}

/** The earnings lane, likewise selected by shape. */
function earningsLaneCall() {
  return mocks.prisma.platformPost.findMany.mock.calls.find(
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (c: any) => c[0]?.select?.excludeFromEarnings,
  )![0];
}

afterEach(() => {
  vi.useRealTimers();
});

describe("GET /api/dashboard — from/to validation", () => {
  it.each([
    ["?from=notadate", "from"],
    ["?from=2026-01-01&to=alsojunk", "to"],
  ])("%s → 400 naming the bad param", async (qs, param) => {
    const res = await GET(req(qs));
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toContain(param);
    // Fail-closed BEFORE any aggregate ran.
    expect(mocks.prisma.platformPost.aggregate).not.toHaveBeenCalled();
  });

  it("from AFTER to → 400", async () => {
    const res = await GET(req("?from=2026-02-01&to=2026-01-01"));
    expect(res.status).toBe(400);
    expect((await res.json()).error).toContain("before");
  });
});

describe("GET /api/dashboard — NO params = all-time = historical behavior", () => {
  it("issues NO postedAt filter on any platform-post lane and keeps the trailing-7d via-Ripple bound", async () => {
    const res = await GET(req());
    expect(res.status).toBe(200);

    // Engagement aggregate, per-platform groupBy, ungrouped count: no postedAt.
    expect(
      mocks.prisma.platformPost.aggregate.mock.calls[0][0].where.postedAt,
    ).toBeUndefined();
    expect(
      mocks.prisma.platformPost.groupBy.mock.calls[0][0].where.postedAt,
    ).toBeUndefined();
    expect(uniqueVideoLaneCall().where.postedAt).toBeUndefined();
    // Unified-video count: a bare { userId } where — NO links predicate at
    // all off-window/off-impersonation (byte-identical query).
    expect(mocks.prisma.unifiedVideo.count.mock.calls[0][0].where).toEqual({
      userId: USER_ID,
    });
    // Earnings source rows: no postedAt.
    expect(earningsLaneCall().where.postedAt).toBeUndefined();

    // publishedThisWeek keeps the trailing-7d gte (open-ended lte).
    const weekWhere = scheduledCountWheres().find(
      (w) => w.status === "PUBLISHED" && w.updatedAt?.gte && !w.updatedAt?.lte,
    );
    expect(weekWhere).toBeDefined();
    expect(weekWhere!.updatedAt.gte.getTime()).toBe(
      Date.parse("2026-07-14T00:00:00.000Z"),
    );
  });

  it("returns the pinned all-time response, byte-identical across two calls", async () => {
    const first = await (await GET(req())).json();
    const second = await (await GET(req())).json();
    expect(JSON.stringify(first)).toBe(JSON.stringify(second));
    // Pin the aggregate numbers so a windowing regression can't silently
    // reshape the default payload.
    expect(first).toMatchObject({
      totalViews: 100,
      totalLikes: 10,
      totalComments: 5,
      totalPosted: 3, // 1 unified group + 2 ungrouped
      platformPostCount: 3,
      instagramViews: 60,
      tiktokViews: 40,
      youtubeViews: 0,
      totalEarnings: 0,
      scheduledCount: 2,
      failedTotal: 2,
    });
  });
});

describe("GET /api/dashboard — windowed vs unwindowed split", () => {
  const FROM = "2026-01-01";
  const TO = "2026-01-31";
  const fromDate = new Date("2026-01-01T00:00:00.000Z");
  // Date-only `to` is inclusive of its whole UTC day.
  const toEod = new Date("2026-01-31T23:59:59.999Z");

  it("windows the engagement/per-platform/unique-video/earnings lanes on postedAt", async () => {
    const res = await GET(req(`?from=${FROM}&to=${TO}`));
    expect(res.status).toBe(200);

    const expected = { postedAt: { gte: fromDate, lte: toEod } };
    expect(
      mocks.prisma.platformPost.aggregate.mock.calls[0][0].where,
    ).toMatchObject(expected);
    expect(
      mocks.prisma.platformPost.groupBy.mock.calls[0][0].where,
    ).toMatchObject(expected);
    expect(uniqueVideoLaneCall().where).toMatchObject(expected);
    // Unified groups count when ANY platform copy was posted in the window.
    expect(mocks.prisma.unifiedVideo.count.mock.calls[0][0].where).toEqual({
      userId: USER_ID,
      links: { some: { platformPost: expected } },
    });
    // Earnings window rides the earning event's own timestamp (postedAt).
    expect(earningsLaneCall().where).toMatchObject(expected);
  });

  it("windows the via-Ripple publish count (updatedAt) and leaves Scheduled/Failed unwindowed", async () => {
    await GET(req(`?from=${FROM}&to=${TO}`));
    const wheres = scheduledCountWheres();

    // publishedThisWeek: the window replaces the trailing-7d bound.
    const viaRipple = wheres.find(
      (w) =>
        w.status === "PUBLISHED" &&
        w.updatedAt?.gte?.getTime() === fromDate.getTime(),
    );
    expect(viaRipple).toBeDefined();
    expect(viaRipple!.updatedAt.lte.getTime()).toBe(toEod.getTime());

    // Scheduled queue + Failed backlog: current-state — NO time filter.
    const scheduled = wheres.find((w) => w.status === "SCHEDULED");
    const failed = wheres.find((w) => w.status === "FAILED");
    expect(scheduled).toBeDefined();
    expect(failed).toBeDefined();
    expect(scheduled!.updatedAt).toBeUndefined();
    expect(scheduled!.postedAt).toBeUndefined();
    expect(failed!.updatedAt).toBeUndefined();
    expect(failed!.postedAt).toBeUndefined();
  });

  it("publishedToday intersects today with the window (a past window honestly bounds to zero rows)", async () => {
    await GET(req(`?from=${FROM}&to=${TO}`));
    // The today lane clamps: gte stays at TODAY's UTC start (later than the
    // window start) while lte clamps DOWN to the window end — an impossible
    // range for a January window in July, i.e. zero rows, honestly.
    const today = scheduledCountWheres().find(
      (w) =>
        w.status === "PUBLISHED" &&
        w.updatedAt?.gte?.getTime() ===
          Date.parse("2026-07-21T00:00:00.000Z"),
    );
    expect(today).toBeDefined();
    expect(today!.updatedAt.lte.getTime()).toBe(toEod.getTime());
  });

  it("`to` defaults to now when only `from` is sent", async () => {
    await GET(req(`?from=${FROM}`));
    const agg = mocks.prisma.platformPost.aggregate.mock.calls[0][0].where;
    expect(agg.postedAt.gte.getTime()).toBe(fromDate.getTime());
    expect(agg.postedAt.lte.getTime()).toBe(NOW.getTime());
  });

  it("accepts full ISO timestamps and uses them verbatim (no day extension)", async () => {
    const fromIso = new Date(NOW.getTime() - 7 * DAY_MS).toISOString();
    const toIso = NOW.toISOString();
    await GET(req(`?from=${encodeURIComponent(fromIso)}&to=${encodeURIComponent(toIso)}`));
    const agg = mocks.prisma.platformPost.aggregate.mock.calls[0][0].where;
    expect(agg.postedAt.gte.toISOString()).toBe(fromIso);
    expect(agg.postedAt.lte.toISOString()).toBe(toIso);
  });
});
