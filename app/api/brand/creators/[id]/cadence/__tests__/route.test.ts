/**
 * Tests for GET /api/brand/creators/[id]/cadence
 *
 * Covers:
 *  - 401 unauthenticated
 *  - 403 when the creator is not a member of the caller's brand (no leak — no
 *    platformPost query runs)
 *  - the platformPost query is scoped to THIS creator's MEMBER-VISIBLE
 *    accounts: this brand's campaign + the member's personal/no-campaign
 *    accounts, with another brand's campaign accounts structurally excluded
 *    (no IDOR / cross-brand leak)
 *  - the cadence calendar buckets deduped posts to the right UTC days
 *  - cross-platform posts (same unifiedVideoId) count ONCE in the calendar AND
 *    the filtered list
 *  - the date filter returns the right videos for today/day/week/month
 *  - empty / no-posts creator yields a clean zero-filled calendar
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const mocks = vi.hoisted(() => ({
  getServerSession: vi.fn(),
  prisma: {
    brandMembership: { findUnique: vi.fn() },
    platformPost: { findMany: vi.fn() },
  },
  getOrCreateBrandCampaign: vi.fn(),
}));

vi.mock("next-auth", () => ({ getServerSession: mocks.getServerSession }));
vi.mock("@/lib/auth", () => ({ authOptions: { providers: [] } }));
vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));
vi.mock("@/lib/brand-campaign", () => ({
  getOrCreateBrandCampaign: mocks.getOrCreateBrandCampaign,
}));

import { GET } from "@/app/api/brand/creators/[id]/cadence/route";
import { NextRequest } from "next/server";

const BRAND_ID = "brand-1";
const OTHER_BRAND = "brand-2";
const CREATOR_ID = "creator-1";

// Pin "now" so today/week/month presets are deterministic. 2026-06-10 = Wed.
const NOW = new Date("2026-06-10T12:00:00Z");

function params(id = CREATOR_ID) {
  return { params: Promise.resolve({ id }) };
}
function req(query = "") {
  return new NextRequest(
    `http://localhost/api/brand/creators/${CREATOR_ID}/cadence${query}`,
  );
}
function authedBrand(id = BRAND_ID) {
  mocks.getServerSession.mockResolvedValue({ user: { id, role: "BRAND" } });
}

/** PlatformPost row shaped as the cadence route selects it. */
function pp(over: Partial<Record<string, unknown>> = {}) {
  return {
    id: "pp-1",
    platform: "TIKTOK",
    viewCount: 100,
    likeCount: 10,
    commentCount: 2,
    shareCount: 1,
    savedCount: 0,
    mediaUrl: null,
    postedAt: new Date("2026-06-10T08:00:00Z"),
    unifiedVideoLink: null,
    ...over,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  authedBrand();
  mocks.prisma.brandMembership.findUnique.mockResolvedValue({ id: "m-1" });
  mocks.getOrCreateBrandCampaign.mockResolvedValue({ id: "camp-1" });
  mocks.prisma.platformPost.findMany.mockResolvedValue([]);
});

afterEach(() => {
  vi.useRealTimers();
});

describe("GET cadence — auth & scoping", () => {
  it("returns 401 when not authenticated", async () => {
    mocks.getServerSession.mockResolvedValue(null);
    const res = await GET(req(), params());
    expect(res.status).toBe(401);
    expect(mocks.prisma.platformPost.findMany).not.toHaveBeenCalled();
  });

  it("returns 403 when the creator is not a member of the caller's brand", async () => {
    mocks.prisma.brandMembership.findUnique.mockResolvedValue(null);
    const res = await GET(req(), params());
    expect(res.status).toBe(403);
    // No leak — the post query must not run.
    expect(mocks.prisma.platformPost.findMany).not.toHaveBeenCalled();
  });

  it("checks membership for the CALLER's brand + this creator (no IDOR)", async () => {
    await GET(req(), params());
    expect(mocks.prisma.brandMembership.findUnique).toHaveBeenCalledWith({
      where: { brandId_creatorId: { brandId: BRAND_ID, creatorId: CREATOR_ID } },
      select: { id: true },
    });
  });

  it("scopes the platformPost query to this creator's MEMBER-VISIBLE accounts", async () => {
    await GET(req(), params());
    const arg = mocks.prisma.platformPost.findMany.mock.calls[0][0];
    // Member-visibility lens: this brand's campaign OR unattached OR
    // personal-campaign accounts. Another brand's campaign can never match
    // (#244). Disconnected accounts dropped.
    expect(arg.where.connectedAccount).toEqual({
      userId: CREATOR_ID,
      disconnectedAt: null,
      OR: [
        { campaign: { brandId: BRAND_ID } },
        { campaignId: null },
        { campaign: { brandId: null } },
      ],
    });
  });

  it("a different brand id flows into the scope (no cross-brand leak)", async () => {
    // Another brand session → its own brand id is what scopes the query.
    authedBrand(OTHER_BRAND);
    await GET(req(), params());
    const arg = mocks.prisma.platformPost.findMany.mock.calls[0][0];
    expect(arg.where.connectedAccount.OR[0]).toEqual({
      campaign: { brandId: OTHER_BRAND },
    });
  });

  it("bounds the postedAt query at BOTH ends (no unbounded history scan)", async () => {
    await GET(req(), params());
    const arg = mocks.prisma.platformPost.findMany.mock.calls[0][0];
    // Lower bound (calendar start, ~182 days back) AND an upper bound.
    expect(arg.where.postedAt.gte).toBeInstanceOf(Date);
    expect(arg.where.postedAt.lte).toBeInstanceOf(Date);
    // Upper bound is the end of the current UTC day (bounds the scan; never the
    // open-ended future). NOW = 2026-06-10T12:00Z → 2026-06-10T23:59:59.999Z.
    expect(arg.where.postedAt.lte.toISOString()).toBe(
      "2026-06-10T23:59:59.999Z",
    );
  });

  it("rejects a ?day older than ~2 years with 400 (no unbounded scan)", async () => {
    // NOW = 2026-06-10 → anything before ~2024-06-10 is rejected.
    const res = await GET(req("?preset=day&day=2023-01-01"), params());
    expect(res.status).toBe(400);
    // The post query must never run for a rejected day.
    expect(mocks.prisma.platformPost.findMany).not.toHaveBeenCalled();
  });

  it("accepts a ?day just inside the ~2-year window", async () => {
    // ~2024-06-11 is within 2 years of NOW = 2026-06-10.
    const res = await GET(req("?preset=day&day=2024-06-11"), params());
    expect(res.status).toBe(200);
    expect(mocks.prisma.platformPost.findMany).toHaveBeenCalled();
  });

  it("does NOT reject a stale/old ?day when the preset is month (day is ignored)", async () => {
    // A leftover ?day older than ~2 years must NOT 400 when preset=month —
    // resolveDateRange ignores `day` for month/week/today and it never widens
    // the fetch window, so the request must succeed.
    const res = await GET(req("?preset=month&day=2020-01-01"), params());
    expect(res.status).toBe(200);
    expect(mocks.prisma.platformPost.findMany).toHaveBeenCalled();
    // The fetch lower bound stays the ~182-day calendar start, NOT 2020.
    const arg = mocks.prisma.platformPost.findMany.mock.calls[0][0];
    expect(arg.where.postedAt.gte.getTime()).toBeGreaterThan(
      new Date("2025-01-01T00:00:00Z").getTime(),
    );
    const body = await res.json();
    expect(body.filter.preset).toBe("month");
  });

  it("does NOT reject a stale/old ?day when the preset is week", async () => {
    const res = await GET(req("?preset=week&day=2019-06-01"), params());
    expect(res.status).toBe(200);
    expect(mocks.prisma.platformPost.findMany).toHaveBeenCalled();
  });

  it("does NOT reject a stale/old ?day when the preset is today", async () => {
    const res = await GET(req("?preset=today&day=2018-03-15"), params());
    expect(res.status).toBe(200);
    expect(mocks.prisma.platformPost.findMany).toHaveBeenCalled();
  });
});

describe("GET cadence — calendar bucketing & dedup", () => {
  it("buckets deduped posts to the right UTC days", async () => {
    mocks.prisma.platformPost.findMany.mockResolvedValue([
      pp({ id: "a", postedAt: new Date("2026-06-09T23:30:00Z") }), // 06-09
      pp({ id: "b", postedAt: new Date("2026-06-10T00:30:00Z") }), // 06-10
      pp({ id: "c", postedAt: new Date("2026-06-10T20:00:00Z") }), // 06-10
    ]);
    const res = await GET(req(), params());
    const body = await res.json();
    const map = Object.fromEntries(
      body.cadence.days.map((d: { date: string; count: number }) => [
        d.date,
        d.count,
      ]),
    );
    expect(map["2026-06-09"]).toBe(1);
    expect(map["2026-06-10"]).toBe(2);
    expect(body.cadence.summary.totalPosts).toBe(3);
  });

  it("counts a cross-platform group ONCE in the calendar (dedup by UnifiedVideo)", async () => {
    mocks.prisma.platformPost.findMany.mockResolvedValue([
      pp({
        id: "ig",
        platform: "INSTAGRAM",
        viewCount: 1000,
        postedAt: new Date("2026-06-10T08:00:00Z"),
        unifiedVideoLink: { unifiedVideoId: "uv-1" },
      }),
      pp({
        id: "tt",
        platform: "TIKTOK",
        viewCount: 5000,
        postedAt: new Date("2026-06-10T08:00:00Z"),
        unifiedVideoLink: { unifiedVideoId: "uv-1" },
      }),
    ]);
    const res = await GET(req("?preset=today"), params());
    const body = await res.json();
    // ONE post on 06-10, not two.
    const day = body.cadence.days.find(
      (d: { date: string }) => d.date === "2026-06-10",
    );
    expect(day.count).toBe(1);
    expect(body.cadence.summary.totalPosts).toBe(1);
    // And ONE video in the filtered list, represented by the best (TikTok).
    expect(body.videos).toHaveLength(1);
    expect(body.videos[0].platform).toBe("TIKTOK");
    expect(body.videos[0].views).toBe(5000);
    expect(body.videos[0].platforms).toEqual(["TIKTOK", "INSTAGRAM"]);
  });

  it("a cross-post whose best-viewed platform is OUTSIDE the day still shows on that day (no silent drop)", async () => {
    // Same UnifiedVideo cross-posted to IG + TikTok. The best-VIEWED platform
    // (TikTok) landed at 06-09 23:30Z → the 06-09 UTC day; the IG post landed
    // at 06-10 00:30Z → the 06-10 UTC day. Picking 06-10 must NOT drop the
    // video just because the best-viewed platform's day is 06-09.
    mocks.prisma.platformPost.findMany.mockResolvedValue([
      pp({
        id: "ig",
        platform: "INSTAGRAM",
        viewCount: 1000,
        postedAt: new Date("2026-06-10T00:30:00Z"), // 06-10, in-range
        unifiedVideoLink: { unifiedVideoId: "uv-1" },
      }),
      pp({
        id: "tt",
        platform: "TIKTOK",
        viewCount: 5000, // best-viewed
        postedAt: new Date("2026-06-09T23:30:00Z"), // 06-09, OUT of the 06-10 range
        unifiedVideoLink: { unifiedVideoId: "uv-1" },
      }),
    ]);
    const res = await GET(req("?preset=day&day=2026-06-10"), params());
    const body = await res.json();
    // The video SHOWS for 06-10 — counted ONCE, represented by the best (TikTok).
    expect(body.videos).toHaveLength(1);
    expect(body.videos[0].platform).toBe("TIKTOK");
    expect(body.videos[0].views).toBe(5000);
    // The displayed date is the in-range member's (IG, 06-10), not 06-09.
    expect(body.videos[0].postedAt).toBe("2026-06-10T00:30:00.000Z");

    // Calendar buckets it on the day a member actually posted in-window: it
    // appears ONCE total across the heatmap (not double-counted on 06-09+06-10).
    const total = body.cadence.days.reduce(
      (s: number, d: { count: number }) => s + d.count,
      0,
    );
    expect(total).toBe(1);
    expect(body.cadence.summary.totalPosts).toBe(1);
  });

  it("backfills a cross-post sibling that posted BEFORE the fetch window (correct dedup + representative)", async () => {
    // A UnifiedVideo cross-posted to IG + TikTok. The IG row is INSIDE the
    // ~182-day window; the higher-viewed TikTok sibling posted ~200 days ago —
    // BEFORE fetchFrom — so the windowed query never returns it. Without the
    // sibling backfill, dedup would treat the in-window IG row as the
    // representative (1000 views) and miss the sibling's engagement. With the backfill the
    // whole group loads: ONE video, represented by TikTok (the higher views),
    // engagement = each count's best platform, displayed on the in-window IG day.
    const igInWindow = pp({
      id: "ig",
      platform: "INSTAGRAM",
      viewCount: 1000,
      likeCount: 10,
      commentCount: 0,
      shareCount: 0,
      savedCount: 0,
      postedAt: new Date("2026-06-10T08:00:00Z"), // in window + today
      unifiedVideoLink: { unifiedVideoId: "uv-1" },
    });
    const ttOutOfWindow = pp({
      id: "tt",
      platform: "TIKTOK",
      viewCount: 9000, // higher → the true representative
      likeCount: 100,
      commentCount: 5,
      shareCount: 2,
      savedCount: 3,
      postedAt: new Date("2025-11-20T08:00:00Z"), // ~200 days back, before fetchFrom
      unifiedVideoLink: { unifiedVideoId: "uv-1" },
    });

    // The windowed query returns ONLY the in-window IG row; the sibling query
    // (keyed by unifiedVideoId) returns the whole group.
    mocks.prisma.platformPost.findMany.mockImplementation((arg: any) => {
      const isSiblingQuery = !!arg?.where?.unifiedVideoLink?.unifiedVideoId?.in;
      if (isSiblingQuery) {
        expect(arg.where.unifiedVideoLink.unifiedVideoId.in).toEqual(["uv-1"]);
        // Same no-IDOR member-visible scope on the sibling query.
        expect(arg.where.connectedAccount).toEqual({
          userId: CREATOR_ID,
          disconnectedAt: null,
          OR: [
            { campaign: { brandId: BRAND_ID } },
            { campaignId: null },
            { campaign: { brandId: null } },
          ],
        });
        return Promise.resolve([igInWindow, ttOutOfWindow]);
      }
      return Promise.resolve([igInWindow]);
    });

    const res = await GET(req("?preset=today"), params());
    const body = await res.json();

    // ONE video — the group did not split into a standalone in-window row.
    expect(body.videos).toHaveLength(1);
    const v = body.videos[0];
    // Represented by the higher-viewed (out-of-window) TikTok sibling.
    expect(v.platform).toBe("TIKTOK");
    expect(v.views).toBe(9000);
    expect(v.platforms).toEqual(["TIKTOK", "INSTAGRAM"]);
    // Engagement is each count's best platform, never the sum (owner
    // 2026-11-03): likes max(10,100) + comments max(0,5) + shares max(0,2) +
    // saves 0 = 107. Saves only count copies whose platform reports them
    // (metricReported), and TikTok reports none, so its 3 is ignored and IG's
    // 0 is the max. Without the backfill it would be the IG row's 10.
    expect(v.engagement).toBe(107);
    // Displayed on the IN-WINDOW member's day (IG, 06-10) — not the old day.
    expect(v.postedAt).toBe("2026-06-10T08:00:00.000Z");
    // Counted exactly ONCE in the calendar, on the in-window day.
    expect(body.cadence.summary.totalPosts).toBe(1);
    const day = body.cadence.days.find(
      (d: { date: string }) => d.date === "2026-06-10",
    );
    expect(day.count).toBe(1);
  });

  it("does NOT issue a sibling query when no in-window row is a cross-post", async () => {
    mocks.prisma.platformPost.findMany.mockResolvedValue([
      pp({ id: "solo", postedAt: new Date("2026-06-10T08:00:00Z"), unifiedVideoLink: null }),
    ]);
    await GET(req("?preset=today"), params());
    // Only the windowed query ran — no second sibling findMany.
    expect(mocks.prisma.platformPost.findMany).toHaveBeenCalledTimes(1);
  });

  it("yields a clean zero-filled calendar for a no-posts creator", async () => {
    mocks.prisma.platformPost.findMany.mockResolvedValue([]);
    const res = await GET(req(), params());
    const body = await res.json();
    expect(body.cadence.summary.totalPosts).toBe(0);
    expect(body.cadence.summary.busiestDay).toBeNull();
    expect(body.cadence.days.length).toBeGreaterThan(0);
    expect(
      body.cadence.days.every((d: { count: number }) => d.count === 0),
    ).toBe(true);
    expect(body.videos).toEqual([]);
  });
});

describe("GET cadence — date filter (today/day/week/month)", () => {
  // A spread of posts across June 2026 relative to NOW = Wed 2026-06-10.
  function spread() {
    return [
      pp({ id: "today", postedAt: new Date("2026-06-10T08:00:00Z") }), // today
      pp({ id: "mon", postedAt: new Date("2026-06-08T08:00:00Z") }), // this week (Mon)
      pp({ id: "early-june", postedAt: new Date("2026-06-02T08:00:00Z") }), // this month, prev week
      pp({ id: "may", postedAt: new Date("2026-05-20T08:00:00Z") }), // last month
    ];
  }

  it("today → only posts on the current UTC day", async () => {
    mocks.prisma.platformPost.findMany.mockResolvedValue(spread());
    const res = await GET(req("?preset=today"), params());
    const body = await res.json();
    expect(body.videos.map((v: { videoId: string }) => v.videoId)).toEqual([
      "today",
    ]);
    expect(body.filter.preset).toBe("today");
  });

  it("week → Mon..Sun ISO week containing now", async () => {
    mocks.prisma.platformPost.findMany.mockResolvedValue(spread());
    const res = await GET(req("?preset=week"), params());
    const body = await res.json();
    // Week of Mon 06-08 .. Sun 06-14 → 'today' (06-10) + 'mon' (06-08).
    expect(
      body.videos.map((v: { videoId: string }) => v.videoId).sort(),
    ).toEqual(["mon", "today"]);
  });

  it("month → all posts in the current calendar month", async () => {
    mocks.prisma.platformPost.findMany.mockResolvedValue(spread());
    const res = await GET(req("?preset=month"), params());
    const body = await res.json();
    expect(
      body.videos.map((v: { videoId: string }) => v.videoId).sort(),
    ).toEqual(["early-june", "mon", "today"]);
    // The May post is excluded.
    expect(
      body.videos.some((v: { videoId: string }) => v.videoId === "may"),
    ).toBe(false);
  });

  it("day → only posts on a specific picked UTC day", async () => {
    mocks.prisma.platformPost.findMany.mockResolvedValue(spread());
    const res = await GET(req("?preset=day&day=2026-06-08"), params());
    const body = await res.json();
    expect(body.videos.map((v: { videoId: string }) => v.videoId)).toEqual([
      "mon",
    ]);
    expect(body.filter.day).toBe("2026-06-08");
  });

  it("day → an out-of-window past day widens the fetch + filters to that day", async () => {
    // The picked day (2025-01-15) is older than the ~182-day calendar window
    // (which starts 2025-12-11 for NOW=2026-06-10). The route must widen the
    // DB fetch back to that day's start, then filter the list to exactly it.
    mocks.prisma.platformPost.findMany.mockResolvedValue([
      pp({ id: "old", postedAt: new Date("2025-01-15T08:00:00Z") }),
      pp({ id: "today", postedAt: new Date("2026-06-10T08:00:00Z") }),
    ]);
    const res = await GET(req("?preset=day&day=2025-01-15"), params());
    const body = await res.json();
    // The DB query was widened back to the old day's UTC start.
    const arg = mocks.prisma.platformPost.findMany.mock.calls[0][0];
    expect(arg.where.postedAt.gte.toISOString()).toBe(
      "2025-01-15T00:00:00.000Z",
    );
    expect(body.videos.map((v: { videoId: string }) => v.videoId)).toEqual([
      "old",
    ]);
    // The old day is OUTSIDE the calendar window, so it must NOT appear in the
    // heatmap buckets (the calendar only spans the last ~182 days).
    expect(body.cadence.summary.totalPosts).toBe(1); // only 'today'
  });

  it("picked-day → returned videos map to the SAME UTC calendar day (no off-by-one)", async () => {
    // The picked day-key is interpreted as a UTC calendar day end-to-end. Posts
    // at the UTC-day EDGES (00:00:00Z and 23:30:00Z) of the picked day belong to
    // it; the neighbouring UTC days' edge posts (23:30Z the day before, 00:30Z
    // the day after) do NOT. A local-timezone misread of the "YYYY-MM-DD" string
    // (e.g. treating it as local midnight for a user behind UTC) would shift the
    // window by a day and grab the wrong edge posts — this asserts it does not.
    mocks.prisma.platformPost.findMany.mockResolvedValue([
      pp({ id: "prev-late", postedAt: new Date("2026-06-07T23:30:00Z") }), // day before, OUT
      pp({ id: "edge-start", postedAt: new Date("2026-06-08T00:00:00Z") }), // picked day, IN (start edge)
      pp({ id: "edge-end", postedAt: new Date("2026-06-08T23:30:00Z") }), // picked day, IN (end edge)
      pp({ id: "next-early", postedAt: new Date("2026-06-09T00:30:00Z") }), // day after, OUT
    ]);
    const res = await GET(req("?preset=day&day=2026-06-08"), params());
    const body = await res.json();
    expect(
      body.videos.map((v: { videoId: string }) => v.videoId).sort(),
    ).toEqual(["edge-end", "edge-start"]);
    // Filter window is exactly the picked UTC day [00:00:00.000Z, 23:59:59.999Z].
    expect(body.filter.start).toBe("2026-06-08T00:00:00.000Z");
    expect(body.filter.end).toBe("2026-06-08T23:59:59.999Z");
    // Each returned video's displayed date stays inside the picked UTC day.
    for (const v of body.videos) {
      expect(v.postedAt.slice(0, 10)).toBe("2026-06-08");
    }
  });

  it("an invalid ?day is ignored and the 'day' preset falls back to today", async () => {
    mocks.prisma.platformPost.findMany.mockResolvedValue([
      pp({ id: "today", postedAt: new Date("2026-06-10T08:00:00Z") }),
      pp({ id: "may", postedAt: new Date("2026-05-20T08:00:00Z") }),
    ]);
    const res = await GET(req("?preset=day&day=not-a-date"), params());
    const body = await res.json();
    expect(body.filter.day).toBeNull();
    expect(body.videos.map((v: { videoId: string }) => v.videoId)).toEqual([
      "today",
    ]);
  });

  it("an unknown preset defaults to month", async () => {
    mocks.prisma.platformPost.findMany.mockResolvedValue([]);
    const res = await GET(req("?preset=bogus"), params());
    const body = await res.json();
    expect(body.filter.preset).toBe("month");
  });
});
