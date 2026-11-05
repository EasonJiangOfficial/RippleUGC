/**
 * Unit + SECURITY tests for the MONEY-FREE community dashboard built for the
 * CREATOR-FACING member view (`lib/community/member-view/dashboard.ts` + the
 * money-free aggregators `aggregateMemberTrends` / `aggregateMemberHeroKpis` in
 * `lib/community/dashboard/trends.ts`).
 *
 * What's pinned here:
 *  - METRIC CORRECTNESS: hero totals (members/videos/views, same-video count,
 *    best-copy views), the trend series shapes (views-by-platform · cadence ·
 *    new-members), and that the community-wide content band is wired through.
 *  - PEER PRIVACY (owner, 2026-08-08): the bundle carries NO per-peer band —
 *    no creators-health rows, no top-videos grid, no creator id/name anywhere.
 *  - SECURITY (the whole point): the bundle carries ZERO money-shaped keys
 *    anywhere; the money-free aggregators select NO pay column from PlatformPost;
 *    and the path NEVER queries the `campaign` table (the leader pay-rate source).
 *
 * Only prisma + the image/thumbnail helpers are mocked; the real aggregation
 * logic runs through them. A `campaign` mock is present ONLY so we can assert it
 * is never touched (any pay-rate lookup would have to hit it).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const mockPrisma = vi.hoisted(() => ({
  platformPost: { findMany: vi.fn() },
  brandMembership: { findMany: vi.fn() },
  // Used by aggregateMemberLeaderboard (identities + followers) in the
  // hero-vs-leaderboard reconciliation test.
  user: { findMany: vi.fn() },
  connectedAccount: { findMany: vi.fn() },
  // Present ONLY to assert it is never called on the money-free path.
  campaign: { findMany: vi.fn(), findUnique: vi.fn() },
}));
vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

// Thumbnail proxy is a pure helper; a deterministic stub keeps assertions simple.
// The leaderboard now routes per-video thumbnails through the SELF-HEALING url
// (keyed by post id + type), not the raw mediaUrl.
vi.mock("@/lib/inspiration/thumbnail-proxy", () => ({
  selfHealingThumbUrl: (
    id: string,
    _type: string,
    url: string | null | undefined,
  ) => (url ? `heal:${id}` : null),
}));

// Image resolver is a pure helper on the leaderboard path; identity passthrough.
vi.mock("@/lib/resolve-image", () => ({
  resolveDisplayImage: (v: string | null) => Promise.resolve(v),
}));

import { buildMemberDashboard } from "@/lib/community/member-view/dashboard";
import {
  aggregateMemberTrends,
  aggregateMemberHeroKpis,
} from "@/lib/community/dashboard/trends";
import { aggregateMemberLeaderboard } from "@/lib/community/member-view/aggregate";
import { aggregateMemberViewStats } from "@/lib/brand-view-stats";

const COMMUNITY = "community-1";
const A = "creator-a";
const B = "creator-b";

/** Money key fragments that must NEVER appear anywhere in the bundle. */
const MONEY_KEYS = [
  "earning",
  "earnings",
  "pay",
  "payment",
  "paymentpervideo",
  "payout",
  "payouts",
  "amount",
  "revenue",
  "balance",
  "bonus",
  "viewbonus",
  "snapshot",
  "money",
  "price",
  "override",
];

/** Recursively assert no money-shaped key exists anywhere in a JSON value. */
function assertNoMoneyKeys(value: unknown, path = "$"): void {
  if (Array.isArray(value)) {
    value.forEach((v, i) => assertNoMoneyKeys(v, `${path}[${i}]`));
    return;
  }
  if (value && typeof value === "object") {
    for (const [key, v] of Object.entries(value as Record<string, unknown>)) {
      const lower = key.toLowerCase();
      for (const money of MONEY_KEYS) {
        expect(
          lower.includes(money),
          `money-shaped key "${key}" leaked at ${path}`,
        ).toBe(false);
      }
      assertNoMoneyKeys(v, `${path}.${key}`);
    }
  }
}

const DAY_MS = 24 * 60 * 60 * 1000;
function daysAgo(days: number): Date {
  const d = new Date();
  d.setUTCHours(12, 0, 0, 0);
  return new Date(d.getTime() - days * DAY_MS);
}

interface PostStub {
  viewCount?: number | null;
  platform?: string;
  likeCount?: number | null;
  commentCount?: number | null;
  postedAt?: Date | null;
  userId?: string;
  unifiedVideoId?: string | null;
  mediaUrl?: string | null;
  caption?: string | null;
  id?: string;
}

/**
 * A maximal PlatformPost row carrying EVERY field any money-free scan selects
 * (hero/trends, view-stats dedup, creators-health, content). The mock returns the
 * same rows for every `findMany`, so each aggregator just reads its own subset.
 */
function post(stub: PostStub) {
  const userId = stub.userId ?? A;
  return {
    id: stub.id ?? `p-${Math.random()}`,
    platformPostId: stub.id ?? `pp-${Math.random()}`,
    viewCount: stub.viewCount ?? null,
    likeCount: stub.likeCount ?? null,
    commentCount: stub.commentCount ?? null,
    platform: stub.platform ?? "INSTAGRAM",
    mediaUrl: stub.mediaUrl ?? null,
    caption: stub.caption ?? null,
    postedAt: stub.postedAt ?? null,
    connectedAccount: { userId },
    unifiedVideoLink: stub.unifiedVideoId
      ? { unifiedVideoId: stub.unifiedVideoId }
      : null,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
});

// ───────────────────────── aggregateMemberHeroKpis ────────────────────────

describe("aggregateMemberHeroKpis — money-free hero", () => {
  it("totals members/videos/views with NO earnings field", async () => {
    mockPrisma.platformPost.findMany.mockResolvedValue([
      post({ userId: A, viewCount: 6000, postedAt: daysAgo(2) }),
      post({ userId: A, viewCount: 4000, postedAt: daysAgo(3) }),
      post({ userId: B, viewCount: 1000, postedAt: daysAgo(4) }),
    ]);
    mockPrisma.brandMembership.findMany.mockResolvedValue([
      { joinedAt: daysAgo(5) },
      { joinedAt: daysAgo(40) },
    ]);

    const hero = await aggregateMemberHeroKpis([A, B], COMMUNITY);

    expect(hero.totalMembers).toBe(2);
    expect(hero.totalVideos).toBe(3); // three standalone posts
    expect(hero.totalViews).toBe(11000); // total reach
    // No earnings KPI, no earnings delta — the shape itself excludes them.
    expect("totalEarnings" in hero).toBe(false);
    expect(Object.keys(hero.deltas).sort()).toEqual([
      "members",
      "videos",
      "views",
    ]);
    assertNoMoneyKeys(hero);
  });

  it("de-dupes cross-platform copies (one UnifiedVideo counts once)", async () => {
    mockPrisma.platformPost.findMany.mockResolvedValue([
      post({ userId: A, viewCount: 6000, postedAt: daysAgo(2), unifiedVideoId: "uv1" }),
      post({ userId: A, viewCount: 4000, postedAt: daysAgo(2), unifiedVideoId: "uv1" }),
    ]);
    mockPrisma.brandMembership.findMany.mockResolvedValue([{ joinedAt: daysAgo(5) }]);

    const hero = await aggregateMemberHeroKpis([A], COMMUNITY);
    expect(hero.totalVideos).toBe(1); // collapsed to one video
    expect(hero.totalViews).toBe(6000); // at its best copy, never the sum
  });

  it("NEVER selects a pay column and NEVER queries campaign", async () => {
    mockPrisma.platformPost.findMany.mockResolvedValue([]);
    mockPrisma.brandMembership.findMany.mockResolvedValue([]);

    await aggregateMemberHeroKpis([A], COMMUNITY);

    for (const [arg] of mockPrisma.platformPost.findMany.mock.calls) {
      const keys = Object.keys(arg?.select ?? {}).map((k) => k.toLowerCase());
      for (const k of keys) {
        for (const banned of ["payment", "earnings", "override", "snapshot", "bonus", "exclude"]) {
          expect(k.includes(banned)).toBe(false);
        }
      }
    }
    expect(mockPrisma.campaign.findMany).not.toHaveBeenCalled();
  });
});

// ───────── hero ⇄ leaderboard reconciliation (Bugbot finding #1) ───────────

/**
 * Regression for the Bugbot finding: the hero Views/Videos headline used a
 * windowed total that SKIPPED null-`postedAt` posts, while the leaderboard
 * (`aggregateMemberViewStats` + the per-member scan) COUNTS them for all-time
 * totals. Both reads must include null-dated rows, and both count each video
 * once at its best copy, so the hero equals the sum of the leaderboard rows.
 */
describe("aggregateMemberHeroKpis + leaderboard — null-postedAt inclusion", () => {
  it("hero Views/Videos equal the sum of the leaderboard rows, undated posts included", async () => {
    // A mix of dated AND null-`postedAt` posts. The prisma mock returns the
    // SAME rows for every findMany, so the hero (all-time, no `since`) and the
    // leaderboard (aggregateMemberViewStats all-time + engagement scan) read
    // the identical dataset.
    const rows = [
      post({ userId: A, viewCount: 6000, postedAt: daysAgo(2) }),
      post({ userId: A, viewCount: 4000, postedAt: null }), // undated — must count
      post({ userId: B, viewCount: 1000, postedAt: daysAgo(4) }),
      post({ userId: B, viewCount: 2500, postedAt: null }), // undated — must count
      // Cross-platform copy: one video, best views on the leaderboard.
      post({ userId: A, viewCount: 800, postedAt: null, unifiedVideoId: "uv-x" }),
      post({ userId: A, viewCount: 700, postedAt: daysAgo(9), unifiedVideoId: "uv-x" }),
    ];
    mockPrisma.platformPost.findMany.mockResolvedValue(rows);
    mockPrisma.brandMembership.findMany.mockResolvedValue([
      { joinedAt: daysAgo(5), creatorId: A },
      { joinedAt: daysAgo(6), creatorId: B },
    ]);
    mockPrisma.user.findMany.mockResolvedValue([
      { id: A, name: "Alice", image: null },
      { id: B, name: "Bob", image: null },
    ]);
    mockPrisma.connectedAccount.findMany.mockResolvedValue([]);

    const [hero, leaderboard] = await Promise.all([
      aggregateMemberHeroKpis([A, B], COMMUNITY),
      aggregateMemberLeaderboard([A, B], A),
    ]);

    const lbViews = leaderboard.reduce((s, r) => s + r.totalViews, 0);
    const lbVideos = leaderboard.reduce((s, r) => s + r.videoCount, 0);

    // The hero IS the sum of the leaderboard rows.
    expect(hero.totalViews).toBe(lbViews);
    expect(hero.totalVideos).toBe(lbVideos);

    // And concretely: 6000+4000+1000+2500 + uv-x at its best copy 800 = 14,300;
    // videos = A: p1 + undated p2 + uv-x(once) = 3; B: 2 → total 5.
    expect(hero.totalViews).toBe(14300);
    expect(hero.totalVideos).toBe(5);
  });
});

describe("aggregateMemberHeroKpis + leaderboard — a collab media shared by two members", () => {
  it("credits each member, so the hero equals the sum of the per-creator rows (2 videos)", async () => {
    mockPrisma.platformPost.findMany.mockResolvedValue([
      { ...post({ userId: A, viewCount: 5000, postedAt: daysAgo(3), id: "collab-a" }), platformPostId: "ig-collab" },
      { ...post({ userId: B, viewCount: 4800, postedAt: daysAgo(3), id: "collab-b" }), platformPostId: "ig-collab" },
    ]);
    mockPrisma.brandMembership.findMany.mockResolvedValue([
      { joinedAt: daysAgo(5), creatorId: A },
      { joinedAt: daysAgo(6), creatorId: B },
    ]);
    mockPrisma.user.findMany.mockResolvedValue([
      { id: A, name: "Alice", image: null },
      { id: B, name: "Bob", image: null },
    ]);
    mockPrisma.connectedAccount.findMany.mockResolvedValue([]);

    const [hero, leaderboard, perCreator] = await Promise.all([
      aggregateMemberHeroKpis([A, B], COMMUNITY),
      aggregateMemberLeaderboard([A, B], A),
      aggregateMemberViewStats([A, B]),
    ]);
    const rows = [...perCreator.byCreator.values()];
    expect(hero.totalVideos).toBe(rows.reduce((s, r) => s + r.videosPosted, 0));
    expect(hero.totalViews).toBe(rows.reduce((s, r) => s + r.totalViews, 0));
    // The leaderboard's Views column reads the same per-creator figures.
    expect(hero.totalViews).toBe(leaderboard.reduce((s, r) => s + r.totalViews, 0));
    // NOT asserted: leaderboard videoCount. It is the drill-down list length,
    // built from dedupePlatformPosts across ALL members, so a collab lands on
    // one member only (lib/community/member-view/aggregate.ts, #1892's file).
    // The org-wide `totals` would read 1 video / 5,000: the hero must not.
    expect(hero.totalVideos).toBe(2);
    expect(hero.totalViews).toBe(9800);
  });
});

// ───────────────────────── aggregateMemberTrends ──────────────────────────

describe("aggregateMemberTrends — money-free trends", () => {
  it("returns views/cadence/newMembers with NO earnings series", async () => {
    mockPrisma.platformPost.findMany.mockResolvedValue([
      post({ userId: A, viewCount: 5000, platform: "INSTAGRAM", postedAt: daysAgo(1) }),
      post({ userId: B, viewCount: 3000, platform: "TIKTOK", postedAt: daysAgo(1) }),
    ]);
    mockPrisma.brandMembership.findMany.mockResolvedValue([
      { joinedAt: daysAgo(2) },
      { joinedAt: daysAgo(2) },
    ]);

    const trends = await aggregateMemberTrends([A, B], "30d", COMMUNITY);

    expect(trends.window).toBe("30d");
    expect("earnings" in trends).toBe(false);
    expect(Object.keys(trends).sort()).toEqual([
      "cadence",
      "newMembers",
      "viewsByPlatform",
      "window",
    ]);
    // Continuous zero-seeded series across the 30d window.
    expect(trends.viewsByPlatform.length).toBeGreaterThanOrEqual(30);
    // The single in-window day carries both platforms' reach.
    const total = trends.viewsByPlatform.reduce((s, p) => s + p.total, 0);
    expect(total).toBe(8000);
    assertNoMoneyKeys(trends);
  });

  it("widens to the 90d window when requested", async () => {
    mockPrisma.platformPost.findMany.mockResolvedValue([]);
    mockPrisma.brandMembership.findMany.mockResolvedValue([]);

    const trends = await aggregateMemberTrends([A], "90d", COMMUNITY);
    expect(trends.window).toBe("90d");
    expect(trends.viewsByPlatform.length).toBeGreaterThanOrEqual(90);
  });

  it("NEVER selects a pay column and NEVER queries campaign", async () => {
    mockPrisma.platformPost.findMany.mockResolvedValue([]);
    mockPrisma.brandMembership.findMany.mockResolvedValue([]);

    await aggregateMemberTrends([A], "30d", COMMUNITY);

    for (const [arg] of mockPrisma.platformPost.findMany.mock.calls) {
      const keys = Object.keys(arg?.select ?? {}).map((k) => k.toLowerCase());
      for (const k of keys) {
        for (const banned of ["payment", "earnings", "override", "snapshot", "bonus", "exclude"]) {
          expect(k.includes(banned)).toBe(false);
        }
      }
    }
    expect(mockPrisma.campaign.findMany).not.toHaveBeenCalled();
  });

  it("reads only the chart columns: no peer username, permalink or row id", async () => {
    mockPrisma.platformPost.findMany.mockResolvedValue([]);
    mockPrisma.brandMembership.findMany.mockResolvedValue([]);

    await aggregateMemberTrends([A], "30d", COMMUNITY);

    expect(mockPrisma.platformPost.findMany).toHaveBeenCalledTimes(1);
    const [arg] = mockPrisma.platformPost.findMany.mock.calls[0];
    expect(arg.select).toEqual({
      viewCount: true,
      platform: true,
      postedAt: true,
      connectedAccount: { select: { userId: true } },
      unifiedVideoLink: { select: { unifiedVideoId: true } },
    });
  });
});

// ───────────────────────── buildMemberDashboard ───────────────────────────

describe("buildMemberDashboard — assembled money-free bundle", () => {
  const identities = [
    { creatorId: A, name: "Alice", image: null },
    { creatorId: B, name: "Bob", image: null },
  ];

  function seed() {
    mockPrisma.platformPost.findMany.mockResolvedValue([
      post({ id: "a1", userId: A, viewCount: 6000, likeCount: 400, commentCount: 80, platform: "INSTAGRAM", postedAt: daysAgo(1), mediaUrl: "https://t/a1.jpg", caption: "A1" }),
      post({ id: "a2", userId: A, viewCount: 4000, likeCount: 200, commentCount: 50, platform: "TIKTOK", postedAt: daysAgo(2) }),
      post({ id: "b1", userId: B, viewCount: 1000, likeCount: 10, commentCount: 5, platform: "TIKTOK", postedAt: daysAgo(3) }),
    ]);
    mockPrisma.brandMembership.findMany.mockResolvedValue([
      { joinedAt: daysAgo(5) },
      { joinedAt: daysAgo(6) },
    ]);
  }

  it("assembles hero · trends · content (community-wide only), fully shaped", async () => {
    seed();
    const dash = await buildMemberDashboard(COMMUNITY, [A, B], identities, "30d");

    expect(dash.window).toBe("30d");
    expect(dash.hero.totalMembers).toBe(2);
    expect(dash.hero.totalViews).toBe(11000);
    expect(dash.trends.viewsByPlatform.length).toBeGreaterThan(0);
    // Content: every platform slice present (IG/TT/YT/FB) — all community-wide.
    expect(dash.content.platformViews.length).toBe(4);
    expect(dash.content.viewDistribution.length).toBeGreaterThan(0);
  });

  // PEER-ANALYTICS PRIVACY (owner, 2026-08-08). The bundle used to carry the
  // creators-health band (per-member engagement/momentum/avg-views, NAMED) and
  // the top-videos grid (each card carries creatorId + creatorName + views).
  // Both are now withheld from members. These assertions were INVERTED from the
  // ones above, not deleted.
  it("carries NO per-peer band: no creators health, no top videos", async () => {
    seed();
    const dash = await buildMemberDashboard(COMMUNITY, [A, B], identities, "30d");

    expect("creators" in dash).toBe(false);
    expect("topVideos" in dash.content).toBe(false);
    // The whole bundle names no member and mentions no creator id at all.
    const serialized = JSON.stringify(dash);
    for (const leak of [A, B, "Alice", "Bob", "creatorId", "creatorName"]) {
      expect(serialized.includes(leak), `"${leak}" leaked into the member bundle`).toBe(
        false,
      );
    }
  });

  it("keys are exactly window · hero · trends · content (a new band cannot ride along)", async () => {
    seed();
    const dash = await buildMemberDashboard(COMMUNITY, [A, B], identities, "30d");
    expect(Object.keys(dash).sort()).toEqual([
      "content",
      "hero",
      "trends",
      "window",
    ]);
    // The content band is copied field-by-field in the builder (allowlist, not
    // a spread), so this is the full identity-free set.
    expect(Object.keys(dash.content).sort()).toEqual([
      "platformVideos",
      "platformViews",
      "totalVideosDeduped",
      "viewDistribution",
    ]);
  });

  it("the ENTIRE assembled bundle carries ZERO money-shaped keys", async () => {
    seed();
    const dash = await buildMemberDashboard(COMMUNITY, [A, B], identities, "30d");
    assertNoMoneyKeys(dash);
  });

  it("never queries the campaign table for the whole bundle", async () => {
    seed();
    await buildMemberDashboard(COMMUNITY, [A, B], identities, "30d");
    expect(mockPrisma.campaign.findMany).not.toHaveBeenCalled();
    expect(mockPrisma.campaign.findUnique).not.toHaveBeenCalled();
  });

  it("no PlatformPost scan in the bundle selects a pay column", async () => {
    seed();
    await buildMemberDashboard(COMMUNITY, [A, B], identities, "30d");
    for (const [arg] of mockPrisma.platformPost.findMany.mock.calls) {
      const keys = Object.keys(arg?.select ?? {}).map((k) => k.toLowerCase());
      for (const k of keys) {
        for (const banned of ["payment", "earnings", "override", "snapshot", "bonus", "exclude"]) {
          expect(k.includes(banned)).toBe(false);
        }
      }
    }
  });
});
