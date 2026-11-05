/**
 * Integration tests for the community-LEADER dashboard payload.
 *
 * Companion to `route.test.ts` (which covers the legacy flat totals + the BUG A
 * cross-campaign grouping). This file asserts the REDESIGNED payload: every one
 * of the visuals' data is present, shaped, and correctly aggregated, the
 * route is `requireCommunityLeader`-guarded, and the leader-only earnings
 * metrics flow only through the leader path.
 *
 * Only prisma + the leader guard + the image/thumbnail resolvers are mocked; the
 * REAL aggregation modules under `lib/community/dashboard/*` and
 * `./aggregate` run end-to-end so the visuals' contracts are genuinely
 * exercised:
 *   - hero (16): all-time totals + 30d-vs-prior-30d ▲/▼ deltas.
 *   - trends (1–4): views-by-platform (stacked), cadence, earnings, new members.
 *   - creators (5–8): activity split, engagement, momentum, avg views.
 *   - campaigns (9–12): REMOVED from the community payload entirely (owner
 *     2026-07-17). `body.campaigns` is always `undefined` here — the
 *     aggregation's own computation is unit-tested in
 *     `lib/community/dashboard/__tests__/campaigns.test.ts` and exercised
 *     end-to-end on the BRAND route instead.
 *   - content (13–15): top videos (thumbnails), platform donut, view histogram.
 *
 * Money privacy: every earnings number here is a leader-only METRIC. The
 * member-facing route is verified separately in
 * `app/api/communities/[id]/__tests__/money-privacy.test.ts`.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

// ── Mock the community leader guard ─────────────────────────────────────────
const mockRequireCommunityLeader = vi.hoisted(() => vi.fn());
vi.mock("@/lib/community/auth", () => ({
  requireCommunityLeader: () => mockRequireCommunityLeader(),
}));

// ── Mock Prisma (every real aggregate/* module reads through this) ───────────
const mockPrisma = vi.hoisted(() => ({
  brandMembership: { findMany: vi.fn() },
  user: { findMany: vi.fn(), findUnique: vi.fn() },
  scheduledPost: { findMany: vi.fn() },
  campaign: { findMany: vi.fn() },
  payment: { groupBy: vi.fn() },
  // `findFirst` backs `fetchLifetimeContext` — the unbounded "most recent
  // post" read that lets an empty chart say WHY it is empty. Series-free.
  platformPost: { findMany: vi.fn(), findFirst: vi.fn() },
  postTarget: { findMany: vi.fn() },
  // @handle decoration for the TOP leaderboard rows (attachLeaderboardAccounts).
  connectedAccount: { findMany: vi.fn() },
  brandTeamMember: { findUnique: vi.fn() },
}));
vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

// ── Image / thumbnail resolvers: identity passthrough ───────────────────────
vi.mock("@/lib/resolve-image", () => ({
  resolveDisplayImage: (v: string | null) => Promise.resolve(v),
}));
// Make the proxy deterministic so we can assert the top-video thumbnail wiring.
vi.mock("@/lib/inspiration/thumbnail-proxy", () => ({
  selfHealingThumbUrl: (
    id: string,
    type: string,
    url: string | null | undefined,
  ) => (url ? `heal:${type}:${id}` : null),
  proxiedThumbUrl: (url: string | null) => (url ? `proxied(${url})` : null),
}));

import { GET } from "@/app/api/community/dashboard/route";

// ─────────────────────────────── helpers ──────────────────────────────────

function req(window?: string): NextRequest {
  const qs = window ? `?window=${window}` : "";
  return new NextRequest(`http://localhost/api/community/dashboard${qs}`);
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

/** Days ago at UTC midnight (today = 0), the timestamp the modules bucket on. */
function daysAgo(n: number): Date {
  const d = new Date();
  d.setUTCHours(12, 0, 0, 0); // noon to dodge any TZ-edge day flip
  d.setUTCDate(d.getUTCDate() - n);
  return d;
}

function dayKey(d: Date): string {
  return d.toISOString().slice(0, 10);
}

/**
 * A PlatformPost row shaped to satisfy EVERY `platformPost.findMany` select
 * across the trends / creators / content / earnings / hero modules. Each module
 * only reads the subset it `select`s, so a superset row works for all of them.
 */
function platformPost(opts: {
  userId: string;
  views?: number;
  likes?: number;
  comments?: number;
  platform?: "INSTAGRAM" | "TIKTOK" | "YOUTUBE" | "FACEBOOK";
  postedAt?: Date;
  pay?: number | null;
  uvId?: string | null;
  mediaUrl?: string | null;
  caption?: string | null;
  postId?: string;
  /** Owning connected account (earnings map posts→account→campaign). */
  accountId?: string;
}) {
  const id = opts.postId ?? `pp-${Math.random().toString(36).slice(2)}`;
  return {
    id,
    platformPostId: id,
    viewCount: opts.views ?? 0,
    likeCount: opts.likes ?? 0,
    commentCount: opts.comments ?? 0,
    platform: opts.platform ?? "INSTAGRAM",
    postedAt: opts.postedAt ?? daysAgo(1),
    mediaUrl: opts.mediaUrl ?? null,
    caption: opts.caption ?? null,
    paymentPerVideoSnapshot: opts.pay ?? null,
    basePayMinViewsSnapshot: 0,
    viewBonusesSnapshot: null,
    viewBonusModeSnapshot: "MAX",
    excludeFromEarnings: false,
    connectedAccountId: opts.accountId ?? `acc-${opts.userId}`,
    connectedAccount: { userId: opts.userId },
    unifiedVideoLink: opts.uvId ? { unifiedVideoId: opts.uvId } : null,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  // Safe empty defaults; individual suites override what they assert on.
  mockPrisma.brandMembership.findMany.mockResolvedValue([]);
  mockPrisma.user.findMany.mockResolvedValue([]);
  mockPrisma.scheduledPost.findMany.mockResolvedValue([]);
  mockPrisma.campaign.findMany.mockResolvedValue([]);
  mockPrisma.payment.groupBy.mockResolvedValue([]);
  mockPrisma.platformPost.findMany.mockResolvedValue([]);
  mockPrisma.platformPost.findFirst.mockResolvedValue(null);
  mockPrisma.postTarget.findMany.mockResolvedValue([]);
  mockPrisma.connectedAccount.findMany.mockResolvedValue([]);
});

// ───────────────────────────────── auth ───────────────────────────────────

describe("GET /api/community/dashboard · leader guard", () => {
  it("propagates the guard's 403 before any aggregation (leader-only)", async () => {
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
    expect(res.status).toBe(403);
    // No DB read happens for a non-leader.
    expect(mockPrisma.brandMembership.findMany).not.toHaveBeenCalled();
    expect(mockPrisma.platformPost.findMany).not.toHaveBeenCalled();
  });
});

// ───────────────────────── empty community → full shape ────────────────────

describe("GET /api/community/dashboard · empty community", () => {
  it("returns every visual bundle fully shaped and zeroed, EXCEPT campaigns (never shipped for community)", async () => {
    stubLeader();
    mockPrisma.brandMembership.findMany.mockResolvedValue([]);

    const res = await GET(req());
    const body = await res.json();
    expect(res.status).toBe(200);

    // hero (16)
    expect(body.hero).toMatchObject({
      totalMembers: 0,
      totalVideos: 0,
      totalViews: 0,
      totalEarnings: 0,
    });
    for (const k of ["members", "videos", "views", "earnings"] as const) {
      expect(body.hero.deltas[k]).toMatchObject({
        current: 0,
        previous: 0,
        deltaPct: null,
        direction: "flat",
      });
    }

    // trends (1–4): series are zero-seeded (a continuous x-axis), not empty.
    expect(body.trends.window).toBe("30d");
    expect(body.trends.viewsByPlatform.length).toBeGreaterThan(0);
    expect(body.trends.viewsByPlatform.every((p: { total: number }) => p.total === 0)).toBe(
      true,
    );
    expect(body.trends.cadence.length).toBe(body.trends.viewsByPlatform.length);
    expect(body.trends.earnings.length).toBe(body.trends.viewsByPlatform.length);
    expect(body.trends.newMembers.length).toBe(
      body.trends.viewsByPlatform.length,
    );
    expect(
      body.trends.newMembers.every(
        (p: { joined: number; cumulative: number }) =>
          p.joined === 0 && p.cumulative === 0,
      ),
    ).toBe(true);

    // creators (5–8)
    expect(body.creators.activity).toMatchObject({ active: 0, dormant: 0, total: 0 });
    expect(body.creators.engagement).toEqual([]);
    expect(body.creators.momentum).toEqual([]);
    expect(body.creators.avgViews).toEqual([]);

    // campaigns (9–12): OMITTED entirely for community — owner 2026-07-17
    // dropped the per-campaign-name lens ("there are multiple campaigns that
    // a creator in the community is linked to. Not just one campaign"), and
    // `buildOrgDashboard` now skips the aggregation for community rather than
    // ship a payload the client discards (see lib/dashboard/org-dashboard.ts).
    expect(body.campaigns).toBeUndefined();

    // content (13–15): donut + histogram are present-but-zeroed.
    expect(body.content.topVideos).toEqual([]);
    expect(body.content.platformViews.map((s: { platform: string }) => s.platform)).toEqual(
      ["INSTAGRAM", "TIKTOK", "YOUTUBE", "FACEBOOK"],
    );
    expect(body.content.platformViews.every((s: { views: number }) => s.views === 0)).toBe(
      true,
    );
    expect(body.content.viewDistribution.length).toBe(7);
    expect(
      body.content.viewDistribution.every((b: { count: number }) => b.count === 0),
    ).toBe(true);

    // table + leaderboard
    expect(body.members).toEqual([]);
    expect(body.leaderboard).toEqual([]);

    // The empty path never aggregates posts (existing-contract guard).
    expect(mockPrisma.scheduledPost.findMany).not.toHaveBeenCalled();
  });
});

// ───────────────────── populated community: the 16 visuals ─────────────────

describe("GET /api/community/dashboard · 16 visuals (populated)", () => {
  beforeEach(() => {
    stubLeader();

    // Two members: Alice (active, prolific) + Bob (dormant — last post 40d ago).
    mockPrisma.brandMembership.findMany.mockResolvedValue([
      { creatorId: "alice", joinedAt: daysAgo(10) }, // joined in the last 30d
      { creatorId: "bob", joinedAt: daysAgo(120) }, // joined long ago
    ]);
    mockPrisma.user.findMany.mockResolvedValue([
      { id: "alice", name: "Alice", image: "a.png" },
      { id: "bob", name: "Bob", image: null },
    ]);

    // The single PlatformPost universe shared by every PlatformPost-backed
    // module (trends/creators/content/earnings/hero all `findMany` the same
    // connectedAccount.userId scope; the modules each read their own subset).
    const universe = [
      // Alice — cross-platform UnifiedVideo "uv1" (IG winner + TikTok copy),
      // both in the last 7d → momentum + recent-period views.
      platformPost({
        userId: "alice",
        views: 10_000,
        likes: 500,
        comments: 100,
        platform: "INSTAGRAM",
        postedAt: daysAgo(2),
        pay: 300,
        uvId: "uv1",
        mediaUrl: "https://cdn/ig1.jpg",
        caption: "Alice IG hit",
        postId: "alice-ig-1",
      }),
      platformPost({
        userId: "alice",
        views: 4_000,
        likes: 100,
        comments: 20,
        platform: "TIKTOK",
        postedAt: daysAgo(3),
        pay: 300,
        uvId: "uv1", // same unified video → de-duped (paid once, on IG winner)
        mediaUrl: "https://cdn/tt1.jpg",
        caption: "Alice TT copy",
        postId: "alice-tt-1",
      }),
      // Alice — a standalone YouTube short ~10d ago (prior 7d window for momentum).
      platformPost({
        userId: "alice",
        views: 2_000,
        likes: 40,
        comments: 10,
        platform: "YOUTUBE",
        postedAt: daysAgo(10),
        pay: 150,
        uvId: null,
        mediaUrl: "https://cdn/yt1.jpg",
        caption: "Alice YT",
        postId: "alice-yt-1",
      }),
      // Bob — one old standalone IG post (40d ago) → dormant, prior-period only.
      platformPost({
        userId: "bob",
        views: 500,
        likes: 5,
        comments: 0,
        platform: "INSTAGRAM",
        postedAt: daysAgo(40),
        pay: null, // no pay snapshot → contributes $0 earnings
        uvId: null,
        mediaUrl: null, // null media → thumbnail null (placeholder path)
        caption: "Bob old",
        postId: "bob-ig-1",
      }),
    ];
    mockPrisma.platformPost.findMany.mockResolvedValue(universe);

    // Campaign attribution (visuals 9–12). Two ScheduledPosts under named
    // campaigns; published targets link a PlatformPost with views + pay snapshot.
    mockPrisma.scheduledPost.findMany.mockImplementation((args: { where?: { campaignId?: unknown } }) => {
      // The campaign-attribution lane filters `campaignId: { not: null }`; the
      // members rollup + time-series lanes do NOT. Only the attribution call
      // gets the campaign-shaped rows.
      const attributed =
        args?.where?.campaignId &&
        typeof args.where.campaignId === "object";
      if (attributed) {
        return Promise.resolve([
          {
            userId: "alice",
            campaign: {
              name: "Summer Drop",
              brandId: "brand-x",
              brand: { brandName: "BrandX", name: null },
              // CURRENT campaign rate (not a per-post snapshot) → $300/video.
              paymentPerVideo: 300,
              basePayMinViews: 0,
              viewBonuses: null,
              viewBonusMode: "MAX",
            },
            targets: [
              {
                platformPost: {
                  viewCount: 10_000,
                  manualEarningsOverride: null,
                  unifiedVideoLink: { unifiedVideoId: "uv1" },
                },
              },
            ],
          },
          {
            userId: "bob",
            campaign: {
              name: "Summer Drop",
              brandId: "brand-x",
              brand: { brandName: "BrandX", name: null },
              // Bob's copy of the campaign has no current rate set → $0.
              paymentPerVideo: null,
              basePayMinViews: 0,
              viewBonuses: null,
              viewBonusMode: "MAX",
            },
            targets: [
              {
                platformPost: {
                  viewCount: 500,
                  manualEarningsOverride: null,
                  unifiedVideoLink: null,
                },
              },
            ],
          },
        ]);
      }
      // Members rollup (./aggregate.aggregateMembers) + time-series: keep simple
      // PUBLISHED rows so the legacy totals + table render without affecting the
      // PlatformPost-backed visuals.
      return Promise.resolve([
        {
          userId: "alice",
          updatedAt: daysAgo(2),
          targets: [{ platformPost: { viewCount: 10_000 } }],
        },
        {
          userId: "bob",
          updatedAt: daysAgo(40),
          targets: [{ platformPost: { viewCount: 500 } }],
        },
      ]);
    });

    // Campaigns per member — read by aggregateMembers (name/brand) AND by
    // aggregateMemberEarnings (current pay rate + connected accounts). Earnings
    // now apply the CURRENT campaign rate to ALL posts on the account.
    mockPrisma.campaign.findMany.mockResolvedValue([
      {
        userId: "alice",
        name: "Summer Drop",
        brandId: "brand-x",
        brand: { brandName: "BrandX", name: null },
        paymentPerVideo: 200,
        basePayMinViews: 0,
        viewBonuses: null,
        viewBonusMode: "MAX",
        connectedAccounts: [{ id: "acc-alice" }],
      },
      {
        userId: "bob",
        name: "Summer Drop",
        brandId: "brand-x",
        brand: { brandName: "BrandX", name: null },
        paymentPerVideo: 50,
        basePayMinViews: 0,
        viewBonuses: null,
        viewBonusMode: "MAX",
        connectedAccounts: [{ id: "acc-bob" }],
      },
    ]);
  });

  it("hero (16): all-time totals + 30d-vs-prior-30d deltas", async () => {
    const res = await GET(req());
    const body = await res.json();
    expect(res.status).toBe(200);

    // All-time, de-duped: Alice uv1 (one video) + her 2k YT standalone + Bob's
    // 500 IG = 3 videos. Earnings are SNAPSHOT-FIRST (canonical pay path, PR
    // #280): Alice uv1 pays its $300 snapshot once (IG winner) + her YT pays
    // its $150 snapshot; Bob's row has NO snapshot so it falls back to his
    // CURRENT $50 campaign rate
    // → $500 total — the same number the creators' own dashboards show.
    expect(body.hero.totalMembers).toBe(2);
    expect(body.hero.totalVideos).toBe(3);
    // Each video once at its best copy: uv1's IG 10k (not + TT 4k) + 2k YT +
    // 500 Bob = 12,500. Pay stays once.
    expect(body.hero.totalViews).toBe(12_500);
    expect(body.hero.totalEarnings).toBe(500);
    // The hero IS the sum of the members table's rows (one counting rule).
    const sum = (k: "totalViews" | "videoCount") =>
      body.members.reduce((s: number, m: Record<string, number>) => s + m[k], 0);
    expect(body.hero.totalViews).toBe(sum("totalViews"));
    expect(body.hero.totalVideos).toBe(sum("videoCount"));

    // Members delta: Alice joined in the last 30d, Bob long ago.
    expect(body.hero.deltas.members).toMatchObject({
      current: 1,
      previous: 0,
      direction: "up",
    });
    // Views delta: current 30d (Alice's recent posts) > prior 30d (none recent).
    expect(body.hero.deltas.views.current).toBeGreaterThan(0);
    expect(body.hero.deltas.views.direction).toBe("up");
  });

  it("trends 1 (views by platform, stacked): per-platform sums on the post's day", async () => {
    const res = await GET(req("90d"));
    const body = await res.json();
    expect(body.trends.window).toBe("90d");

    const igDay = body.trends.viewsByPlatform.find(
      (p: { date: string }) => p.date === dayKey(daysAgo(2)),
    );
    const ttDay = body.trends.viewsByPlatform.find(
      (p: { date: string }) => p.date === dayKey(daysAgo(3)),
    );
    expect(igDay).toMatchObject({ INSTAGRAM: 10_000, total: 10_000 });
    expect(ttDay).toMatchObject({ TIKTOK: 4_000, total: 4_000 });

    // Stacked total across the window == raw reach (no de-dup on the trend line).
    const stacked = body.trends.viewsByPlatform.reduce(
      (s: number, p: { total: number }) => s + p.total,
      0,
    );
    // 10k + 4k + 2k (Bob's 40d-old post is outside the would-be 30d default but
    // inside 90d): 10_000 + 4_000 + 2_000 + 500 = 16_500.
    expect(stacked).toBe(16_500);
  });

  it("trends 2 (cadence): post count per day; counts every platform copy", async () => {
    const res = await GET(req("90d"));
    const body = await res.json();
    const total = body.trends.cadence.reduce(
      (s: number, p: { posts: number }) => s + p.posts,
      0,
    );
    // 4 raw PlatformPost rows in the 90d window.
    expect(total).toBe(4);
    const d2 = body.trends.cadence.find(
      (p: { date: string }) => p.date === dayKey(daysAgo(2)),
    );
    expect(d2.posts).toBe(1);
  });

  it("trends 3 (earnings over time): accrued pay per day, de-duped", async () => {
    const res = await GET(req("90d"));
    const body = await res.json();
    const total = body.trends.earnings.reduce(
      (s: number, p: { earnings: number }) => s + p.earnings,
      0,
    );
    // CURRENT-rate basis (acc-alice $200/video, acc-bob $50/video):
    // Alice uv1 paid once @ $200 (on its winning IG day) + YT standalone @ $200
    // + Bob's 40d-old IG @ $50 = $450. Reconciles with the hero/members total.
    expect(total).toBe(450);
    const igDay = body.trends.earnings.find(
      (p: { date: string }) => p.date === dayKey(daysAgo(2)),
    );
    expect(igDay.earnings).toBe(200);
  });

  it("trends 4 (new members over time): joined-per-day + cumulative", async () => {
    const res = await GET(req("30d"));
    const body = await res.json();
    const joinDay = body.trends.newMembers.find(
      (p: { date: string }) => p.date === dayKey(daysAgo(10)),
    );
    expect(joinDay.joined).toBe(1); // Alice joined 10d ago
    // Cumulative seeds with the 1 member (Bob) who joined BEFORE the window, then
    // climbs to 2 by Alice's join day and holds.
    const last = body.trends.newMembers[body.trends.newMembers.length - 1];
    expect(last.cumulative).toBe(2);
    expect(body.trends.newMembers[0].cumulative).toBeGreaterThanOrEqual(1);
  });

  it("creators 5 (activity): active vs dormant by last post", async () => {
    const res = await GET(req());
    const body = await res.json();
    // Alice posted in the last 30d (active); Bob's last post was 40d ago (dormant).
    expect(body.creators.activity).toMatchObject({
      active: 1,
      dormant: 1,
      total: 2,
    });
  });

  it("creators 6 (engagement): (likes+comments)/views per member, sorted desc", async () => {
    const res = await GET(req());
    const body = await res.json();
    const byId = Object.fromEntries(
      body.creators.engagement.map((r: { creatorId: string }) => [r.creatorId, r]),
    );
    // Alice: (500+100 + 100+20 + 40+10) interactions / (10000+4000+2000) views.
    const aliceInteractions = 500 + 100 + 100 + 20 + 40 + 10; // 770
    const aliceViews = 10_000 + 4_000 + 2_000; // 16_000
    expect(byId.alice.interactions).toBe(aliceInteractions);
    expect(byId.alice.views).toBe(aliceViews);
    expect(byId.alice.rate).toBeCloseTo(aliceInteractions / aliceViews, 6);
    // Bob: (5+0)/500.
    expect(byId.bob.rate).toBeCloseTo(5 / 500, 6);
    // Sorted descending by rate.
    const rates = body.creators.engagement.map((r: { rate: number }) => r.rate);
    expect(rates).toEqual([...rates].sort((a: number, b: number) => b - a));
  });

  it("creators 7 (momentum): last-7d vs prior-7d, sorted by |delta|", async () => {
    const res = await GET(req());
    const body = await res.json();
    const alice = body.creators.momentum.find(
      (r: { creatorId: string }) => r.creatorId === "alice",
    );
    // Last 7d: IG 10k + TT 4k = 14_000. Prior 7d (8–14d ago): YT 2k.
    expect(alice.recentViews).toBe(14_000);
    expect(alice.priorViews).toBe(2_000);
    expect(alice.delta).toBe(12_000);
    expect(alice.direction).toBe("up");
    // Biggest mover ranks first.
    expect(body.creators.momentum[0].creatorId).toBe("alice");
  });

  it("creators 8 (avg views): best-copy totalViews / videoCount per member", async () => {
    const res = await GET(req());
    const body = await res.json();
    const byId = Object.fromEntries(
      body.creators.avgViews.map((r: { creatorId: string }) => [r.creatorId, r]),
    );
    // Alice: uv1 (1 video, best copy IG 10_000, not + TikTok 4_000) + YT
    // standalone 2_000 = 2 videos, 12_000 views → avg 6_000.
    expect(byId.alice.videoCount).toBe(2);
    expect(byId.alice.totalViews).toBe(12_000);
    expect(byId.alice.avgViews).toBe(6_000);
    // Bob: 1 video, 500 views.
    expect(byId.bob.avgViews).toBe(500);
  });

  // campaigns (9–12) were REMOVED from the community payload on owner request
  // 2026-07-17 ("there are multiple campaigns that a creator in the community
  // is linked to. Not just one campaign") — `buildOrgDashboard` no longer
  // calls `aggregateCampaigns` for community (lib/dashboard/org-dashboard.ts),
  // so `body.campaigns` is always `undefined` here even though this `beforeEach`
  // seeds REAL campaign-attributed ScheduledPost rows ("Summer Drop", BrandX,
  // Alice + Bob) — proving the omission is a deliberate skip, not just "no
  // data to aggregate". The aggregation's OWN computation (grouping by
  // campaign name, brand rollup, leaderboard ranking, dedup, pay) remains
  // fully covered at the unit level in
  // lib/community/dashboard/__tests__/campaigns.test.ts and end-to-end for
  // the BRAND route in app/api/brand/dashboard/__tests__/route.test.ts.
  it("campaigns (9-12): omitted entirely for community, even with real attributed campaign data present", async () => {
    const res = await GET(req());
    const body = await res.json();
    expect(body.campaigns).toBeUndefined();
    // The attribution query (`campaignId: { not: null }`) never fires for
    // community — only the members-rollup shape of scheduledPost.findMany
    // runs (the `else` branch of the mock's mockImplementation above).
    for (const call of mockPrisma.scheduledPost.findMany.mock.calls) {
      const where = call[0]?.where as { campaignId?: unknown } | undefined;
      expect(
        where?.campaignId && typeof where.campaignId === "object",
      ).toBeFalsy();
    }
  });

  it("content 13 (top videos): ordered by views desc, proxied thumbnails + creator", async () => {
    const res = await GET(req());
    const body = await res.json();
    const top = body.content.topVideos;
    // Ordered by views desc.
    const views = top.map((v: { views: number }) => v.views);
    expect(views).toEqual([...views].sort((a: number, b: number) => b - a));
    // The top video is Alice's 10k IG post with the proxied thumbnail + name.
    expect(top[0]).toMatchObject({
      platformPostId: "alice-ig-1",
      views: 10_000,
      platform: "INSTAGRAM",
      creatorId: "alice",
      creatorName: "Alice",
      thumbnailUrl: "heal:PLATFORM_POST:alice-ig-1",
    });
    // Bob's media-less post resolves to a null thumbnail (placeholder path).
    const bob = top.find((v: { platformPostId: string }) => v.platformPostId === "bob-ig-1");
    expect(bob.thumbnailUrl).toBeNull();
  });

  it("content 14 (platform donut): views + videos + pct by platform", async () => {
    const res = await GET(req());
    const body = await res.json();
    const byPlatform = Object.fromEntries(
      body.content.platformViews.map((s: { platform: string }) => [s.platform, s]),
    );
    // IG: Alice 10k + Bob 500 = 10_500 (2 videos). TT: 4_000 (1). YT: 2_000 (1).
    expect(byPlatform.INSTAGRAM).toMatchObject({ views: 10_500, videos: 2 });
    expect(byPlatform.TIKTOK).toMatchObject({ views: 4_000, videos: 1 });
    expect(byPlatform.YOUTUBE).toMatchObject({ views: 2_000, videos: 1 });
    const pctSum = body.content.platformViews.reduce(
      (s: number, x: { pct: number }) => s + x.pct,
      0,
    );
    // Rounded percentages sum to ~100.
    expect(Math.abs(pctSum - 100)).toBeLessThanOrEqual(1);
  });

  it("FACEBOOK end-to-end: an FB post's views land in views-by-platform, the donut and the top-video platform (hand-checked)", async () => {
    // Override the universe: Alice has one FACEBOOK post (3k) + one IG post (1k).
    mockPrisma.platformPost.findMany.mockResolvedValue([
      platformPost({
        userId: "alice",
        views: 3_000,
        platform: "FACEBOOK",
        postedAt: daysAgo(2),
        mediaUrl: "https://cdn/fb1.jpg",
        caption: "Alice FB",
        postId: "alice-fb-1",
      }),
      platformPost({
        userId: "alice",
        views: 1_000,
        platform: "INSTAGRAM",
        postedAt: daysAgo(3),
        mediaUrl: "https://cdn/ig2.jpg",
        caption: "Alice IG",
        postId: "alice-ig-2",
      }),
    ]);

    const res = await GET(req());
    const body = await res.json();
    expect(res.status).toBe(200);

    // Trends (1): the FB post stacks under its own FACEBOOK key on its day.
    const fbDay = body.trends.viewsByPlatform.find(
      (p: { date: string }) => p.date === dayKey(daysAgo(2)),
    );
    expect(fbDay).toMatchObject({ FACEBOOK: 3_000, total: 3_000 });

    // Content (14): the donut carries an FB slice — 3k of 4k total = 75%.
    const byPlatform = Object.fromEntries(
      body.content.platformViews.map((s: { platform: string }) => [s.platform, s]),
    );
    expect(byPlatform.FACEBOOK).toMatchObject({ views: 3_000, videos: 1, pct: 75 });
    expect(byPlatform.INSTAGRAM).toMatchObject({ views: 1_000, pct: 25 });

    // Content (13): the FB post ranks first and keeps its FACEBOOK
    // discriminator (the row/grid platform chips key off it).
    expect(body.content.topVideos[0]).toMatchObject({
      platformPostId: "alice-fb-1",
      platform: "FACEBOOK",
      views: 3_000,
    });

    // Hero: FB reach counts toward the total like any platform.
    expect(body.hero.totalViews).toBe(4_000);
  });

  it("content 15 (view distribution): posts bucketed by viewCount", async () => {
    const res = await GET(req());
    const body = await res.json();
    const byLabel = Object.fromEntries(
      body.content.viewDistribution.map((b: { label: string }) => [b.label, b]),
    );
    // Views present: 10_000 (10K–100K), 4_000 (1K–10K), 2_000 (1K–10K), 500 (100–1K).
    expect(byLabel["10K-100K"].count).toBe(1);
    expect(byLabel["1K-10K"].count).toBe(2);
    expect(byLabel["100-1K"].count).toBe(1);
    expect(byLabel["1M+"].count).toBe(0);
    const totalBucketed = body.content.viewDistribution.reduce(
      (s: number, b: { count: number }) => s + b.count,
      0,
    );
    expect(totalBucketed).toBe(4);
  });

  it("members table carries leader-only earnings + campaigns (FIX 2)", async () => {
    const res = await GET(req());
    const body = await res.json();
    const alice = body.members.find((m: { creatorId: string }) => m.creatorId === "alice");
    // Earnings metric is layered on (leader-only).
    expect(alice).toHaveProperty("totalEarnings");
    expect(typeof alice.totalEarnings).toBe("number");
    // Distinct campaign names surfaced for the table.
    expect(alice.campaigns).toEqual(["Summer Drop"]);
    expect(alice.campaignCount).toBe(1);
  });

  it("window param is zod-validated (unknown → 30d default)", async () => {
    const res = await GET(req("nonsense"));
    const body = await res.json();
    expect(body.window).toBe("30d");
    expect(body.trends.window).toBe("30d");
  });
});
