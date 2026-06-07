/**
 * STRESS tests for the TRENDS lane (visuals 1–4) + the route-active HERO KPIs
 * (visual 16) — `lib/community/dashboard/trends.ts`.
 *
 * The edge-case correctness suite lives in `trends.test.ts`. THIS file proves
 * the aggregations stay fast and exact at the scale a real community hits:
 * hundreds of members × thousands of PlatformPosts. Key invariants under load:
 *
 *  - The series length is bounded by the WINDOW (~30/90 days), NOT the row
 *    count — a 10k-post community still returns ≤95 daily points.
 *  - Totals reconcile EXACTLY across the stacked series (no lost/double views).
 *  - Cross-platform UnifiedVideos pay once even when thousands collide.
 *  - Every number is finite (null views/earnings never poison the sums).
 *  - Wall-clock stays well under a generous ceiling (these are pure in-memory
 *    folds over a mocked DB result — the DB round-trip is not measured here).
 *
 * Only `@/lib/prisma` is mocked; the real aggregation logic runs over the
 * mocked result set. Mirrors the existing community route/test mock style.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const mockPrisma = vi.hoisted(() => ({
  platformPost: { findMany: vi.fn() },
  brandMembership: { findMany: vi.fn() },
}));
vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

import {
  aggregateTrends,
  aggregateHeroKpis,
} from "@/lib/community/dashboard/trends";
import type { DashboardPlatform } from "@/lib/community/dashboard-types";

const PLATFORMS: readonly DashboardPlatform[] = [
  "INSTAGRAM",
  "TIKTOK",
  "YOUTUBE",
];

/** Noon-UTC timestamp `daysAgo` days back (dodges day-boundary flakiness). */
function daysAgo(days: number): Date {
  const d = new Date();
  d.setUTCHours(12, 0, 0, 0);
  d.setUTCDate(d.getUTCDate() - days);
  return d;
}

interface PostStub {
  viewCount?: number | null;
  platform?: DashboardPlatform;
  postedAt?: Date | null;
  paymentPerVideoSnapshot?: number | null;
  userId?: string;
  unifiedVideoId?: string | null;
}

function post(stub: PostStub) {
  return {
    viewCount: stub.viewCount ?? null,
    platform: stub.platform ?? "INSTAGRAM",
    postedAt: stub.postedAt ?? null,
    paymentPerVideoSnapshot: stub.paymentPerVideoSnapshot ?? null,
    basePayMinViewsSnapshot: null,
    viewBonusesSnapshot: null,
    viewBonusModeSnapshot: "MAX",
    connectedAccount: { userId: stub.userId ?? "creator-a" },
    unifiedVideoLink: stub.unifiedVideoId
      ? { unifiedVideoId: stub.unifiedVideoId }
      : null,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mockPrisma.platformPost.findMany.mockResolvedValue([]);
  mockPrisma.brandMembership.findMany.mockResolvedValue([]);
});

describe("aggregateTrends · STRESS (400 members × 9,000 posts, 90d)", () => {
  it("returns a window-bounded series that reconciles all views/posts exactly", async () => {
    const MEMBERS = 400;
    const POSTS = 9000;
    const memberIds = Array.from({ length: MEMBERS }, (_, i) => `m-${i}`);

    const rows = [];
    let expectedViews = 0;
    let paidExpected = 0;
    for (let i = 0; i < POSTS; i++) {
      const views = (i % 1000) + 1; // 1..1000, never null here
      expectedViews += views;
      // Spread posts across the full 90d window (all in-window).
      const dayBack = i % 90;
      const paid = i % 5 === 0;
      if (paid) paidExpected += 10;
      rows.push(
        post({
          userId: `m-${i % MEMBERS}`,
          platform: PLATFORMS[i % 3],
          viewCount: views,
          postedAt: daysAgo(dayBack),
          paymentPerVideoSnapshot: paid ? 10 : null,
        }),
      );
    }
    mockPrisma.platformPost.findMany.mockResolvedValue(rows);
    mockPrisma.brandMembership.findMany.mockResolvedValue(
      memberIds.map((_, i) => ({ joinedAt: daysAgo(i % 90) })),
    );

    const t0 = performance.now();
    const trends = await aggregateTrends(memberIds, "90d", "community-1");
    const ms = performance.now() - t0;

    // 1) Length is bounded by the window, not the 9,000 rows.
    expect(trends.viewsByPlatform.length).toBeLessThan(95);
    expect(trends.cadence.length).toBe(trends.viewsByPlatform.length);
    expect(trends.earnings.length).toBe(trends.viewsByPlatform.length);

    // 2) Stacked views reconcile EXACTLY (no lost/double-counted views).
    const summedViews = trends.viewsByPlatform.reduce((s, p) => s + p.total, 0);
    expect(summedViews).toBe(expectedViews);
    // Per-platform stack also reconciles to the row total.
    for (const p of trends.viewsByPlatform) {
      expect(p.INSTAGRAM + p.TIKTOK + p.YOUTUBE).toBe(p.total);
      expect(Number.isFinite(p.total)).toBe(true);
    }

    // 3) Cadence counts every posted row exactly once.
    const summedPosts = trends.cadence.reduce((s, c) => s + c.posts, 0);
    expect(summedPosts).toBe(POSTS);

    // 4) Earnings (all standalone here) reconcile to the paid count × $10.
    const summedEarn = trends.earnings.reduce((s, e) => s + e.earnings, 0);
    expect(summedEarn).toBe(paidExpected);

    // 5) Fast (pure in-memory fold over the mocked result).
    expect(ms).toBeLessThan(2000);
  });

  it("pays thousands of cross-platform UnifiedVideos exactly ONCE each", async () => {
    // 2,000 distinct unified videos, each posted to all 3 platforms = 6,000
    // rows. Every video pays $7 once → $14,000 total, not $42,000.
    const VIDEOS = 2000;
    const rows = [];
    for (let v = 0; v < VIDEOS; v++) {
      for (let p = 0; p < 3; p++) {
        rows.push(
          post({
            userId: `m-${v % 50}`,
            platform: PLATFORMS[p],
            viewCount: 100 * (p + 1) + v, // distinct so a unique max exists
            postedAt: daysAgo(v % 30),
            paymentPerVideoSnapshot: 7,
            unifiedVideoId: `uv-${v}`,
          }),
        );
      }
    }
    mockPrisma.platformPost.findMany.mockResolvedValue(rows);
    const memberIds = Array.from({ length: 50 }, (_, i) => `m-${i}`);

    const t0 = performance.now();
    const trends = await aggregateTrends(memberIds, "30d", "community-1");
    const ms = performance.now() - t0;

    const summedEarn = trends.earnings.reduce((s, e) => s + e.earnings, 0);
    expect(summedEarn).toBe(VIDEOS * 7); // paid once per unified video
    // Reach (views) still stacks every platform row.
    const summedViews = trends.viewsByPlatform.reduce((s, p) => s + p.total, 0);
    expect(summedViews).toBeGreaterThan(0);
    expect(Number.isFinite(summedViews)).toBe(true);
    expect(ms).toBeLessThan(2000);
  });
});

describe("aggregateHeroKpis · STRESS (300 members × 12,000 posts)", () => {
  it("keeps totals finite and the period windows a subset of all-time", async () => {
    const memberIds = Array.from({ length: 300 }, (_, i) => `m-${i}`);
    const rows = Array.from({ length: 12000 }, (_, i) =>
      post({
        userId: `m-${i % 300}`,
        viewCount: (i % 5000) + 1,
        // Straddle the 60d delta boundary: half current/prior 30d, half older.
        postedAt: daysAgo(i % 120),
        paymentPerVideoSnapshot: i % 3 === 0 ? 5 : null,
        unifiedVideoId: i % 7 === 0 ? `uv-${i % 1500}` : null,
      }),
    );
    mockPrisma.platformPost.findMany.mockResolvedValue(rows);
    mockPrisma.brandMembership.findMany.mockResolvedValue(
      memberIds.map((_, i) => ({ joinedAt: daysAgo(i % 120) })),
    );

    const t0 = performance.now();
    const hero = await aggregateHeroKpis(memberIds, "community-1");
    const ms = performance.now() - t0;

    expect(hero.totalMembers).toBe(300);
    expect(Number.isFinite(hero.totalViews)).toBe(true);
    expect(Number.isFinite(hero.totalEarnings)).toBe(true);
    expect(hero.totalViews).toBeGreaterThan(0);
    expect(hero.totalEarnings).toBeGreaterThan(0);

    // The two 30d delta windows are disjoint subsets of the all-time totals.
    expect(
      hero.deltas.views.current + hero.deltas.views.previous,
    ).toBeLessThanOrEqual(hero.totalViews);
    expect(
      hero.deltas.videos.current + hero.deltas.videos.previous,
    ).toBeLessThanOrEqual(hero.totalVideos);
    expect(
      hero.deltas.earnings.current + hero.deltas.earnings.previous,
    ).toBeLessThanOrEqual(hero.totalEarnings + 1e-6);

    expect(ms).toBeLessThan(2000);
  });
});
