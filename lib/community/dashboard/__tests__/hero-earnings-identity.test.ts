/**
 * Earnings byte-identity for the leader hero (`aggregateHeroKpis`).
 *
 * The hero's views/videos moved to the best-copy rule (countMemberViewStats);
 * its money must not move by a cent. The pinned figures below were captured by
 * running this exact fixture against the pre-change code (PR #1892's tip,
 * 31b2cd140) and must stay identical: twins, cross-posts, overrides, a pay
 * exclusion, a brand-irrelevant flag, REPLACE + ADD CPM, a bonus tier, an
 * exact-tie group and a null-dated row all ride through it.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const mockPrisma = vi.hoisted(() => ({
  platformPost: { findMany: vi.fn(), findFirst: vi.fn() },
  brandMembership: { findMany: vi.fn() },
  campaign: { findMany: vi.fn() },
}));
vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

import { aggregateHeroKpis } from "@/lib/community/dashboard/trends";

const DAY_MS = 24 * 60 * 60 * 1000;
function daysAgo(days: number): Date {
  const d = new Date();
  d.setUTCHours(12, 0, 0, 0);
  return new Date(d.getTime() - days * DAY_MS);
}

let seq = 0;
function row(o: {
  userId: string;
  accountId: string;
  views: number | null;
  postedAt: Date | null;
  platform?: string;
  platformPostId?: string;
  uv?: string;
  override?: number | null;
  exclude?: boolean;
  irrelevant?: boolean;
}) {
  seq += 1;
  const id = `pp-${String(seq).padStart(3, "0")}`;
  return {
    id,
    platform: o.platform ?? "TIKTOK",
    platformPostId: o.platformPostId ?? `media-${id}`,
    permalinkUrl: null,
    connectedAccountId: o.accountId,
    viewCount: o.views,
    likeCount: 0,
    commentCount: 0,
    shareCount: 0,
    savedCount: 0,
    postedAt: o.postedAt,
    manualEarningsOverride: o.override ?? null,
    excludeFromEarnings: o.exclude ?? false,
    markedIrrelevantAt: o.irrelevant ? daysAgo(1) : null,
    connectedAccount: { userId: o.userId, username: null, campaignId: null },
    unifiedVideoLink: o.uv ? { unifiedVideoId: o.uv } : null,
    scheduledPostTarget: null,
    facebookCrosspostTarget: null,
  };
}

function fixture() {
  seq = 0;
  return [
    // m1 cross-post (uv-1): IG 1,000 + TikTok 4,000, current period.
    row({ userId: "m1", accountId: "acc-m1a", views: 1000, postedAt: daysAgo(5), platform: "INSTAGRAM", uv: "uv-1" }),
    row({ userId: "m1", accountId: "acc-m1b", views: 4000, postedAt: daysAgo(5), uv: "uv-1" }),
    // m1 Post for Me twin: one TikTok media on two live accounts, both with views.
    row({ userId: "m1", accountId: "acc-m1b", views: 3000, postedAt: daysAgo(10), platformPostId: "tt-twin" }),
    row({ userId: "m1", accountId: "acc-m1c", views: 2800, postedAt: daysAgo(10), platformPostId: "tt-twin" }),
    // m1 manual override, previous period.
    row({ userId: "m1", accountId: "acc-m1a", views: 200, postedAt: daysAgo(40), override: 77 }),
    // m1 pay-excluded and brand-irrelevant rows: reach only, never money.
    row({ userId: "m1", accountId: "acc-m1a", views: 9000, postedAt: daysAgo(20), exclude: true }),
    row({ userId: "m1", accountId: "acc-m1b", views: 5000, postedAt: daysAgo(45), irrelevant: true }),
    // m1 exact-tie cross-post (uv-3).
    row({ userId: "m1", accountId: "acc-m1a", views: 800, postedAt: daysAgo(15), platform: "INSTAGRAM", uv: "uv-3" }),
    row({ userId: "m1", accountId: "acc-m1b", views: 800, postedAt: daysAgo(15), uv: "uv-3" }),
    // m2 cross-post (uv-2) with an override on the weaker copy, previous period.
    row({ userId: "m2", accountId: "acc-m2", views: 600, postedAt: daysAgo(35), platform: "INSTAGRAM", uv: "uv-2" }),
    row({ userId: "m2", accountId: "acc-m2", views: 300, postedAt: daysAgo(35), uv: "uv-2", override: 12.5 }),
    // m2 big standalone (current), old standalone (all-time only), null-dated.
    row({ userId: "m2", accountId: "acc-m2", views: 50_000, postedAt: daysAgo(3) }),
    row({ userId: "m2", accountId: "acc-m2", views: 1000, postedAt: daysAgo(200) }),
    row({ userId: "m2", accountId: "acc-m2", views: 700, postedAt: null }),
    // m2 below the base-pay floor and a null-view row.
    row({ userId: "m2", accountId: "acc-m2", views: 120, postedAt: daysAgo(50) }),
    row({ userId: "m2", accountId: "acc-m2", views: null, postedAt: daysAgo(8) }),
  ];
}

const CAMPAIGNS = [
  {
    paymentPerVideo: 25,
    basePayMinViews: 0,
    viewBonuses: [{ views: 3000, bonus: 15 }],
    viewBonusMode: "MAX",
    cpmRate: 10,
    cpmViewUnit: 1000,
    cpmCapViews: null,
    cpmTiers: null,
    cpmMode: "REPLACE",
    cpmMinViews: null,
    connectedAccounts: [{ id: "acc-m1a" }, { id: "acc-m1b" }, { id: "acc-m1c" }],
  },
  {
    paymentPerVideo: 10,
    basePayMinViews: 500,
    viewBonuses: null,
    viewBonusMode: "MAX",
    cpmRate: 5,
    cpmViewUnit: 1000,
    cpmCapViews: null,
    cpmTiers: null,
    cpmMode: "ADD",
    cpmMinViews: null,
    connectedAccounts: [{ id: "acc-m2" }],
  },
];

beforeEach(() => {
  vi.clearAllMocks();
  const rows = fixture();
  mockPrisma.platformPost.findMany.mockImplementation(
    async (args: { where?: { postedAt?: { gte?: Date } } }) => {
      const gte = args.where?.postedAt?.gte;
      return gte ? rows.filter((r) => r.postedAt && r.postedAt >= gte) : rows;
    },
  );
  mockPrisma.campaign.findMany.mockResolvedValue(CAMPAIGNS);
  mockPrisma.brandMembership.findMany.mockResolvedValue([
    { joinedAt: daysAgo(2) },
    { joinedAt: daysAgo(40) },
  ]);
});

describe("aggregateHeroKpis · earnings are byte-identical to the pre-change code", () => {
  it("pins totalEarnings and the earnings delta captured on 31b2cd140", async () => {
    const hero = await aggregateHeroKpis(["m1", "m2"], "community-1");
    expect(JSON.stringify({ total: hero.totalEarnings, delta: hero.deltas.earnings })).toBe(
      '{"total":471.1,"delta":{"current":366,"previous":90.1,"deltaPct":306,"direction":"up"}}',
    );
  });

  it("views/videos use the best copy per video, summed per creator", async () => {
    const hero = await aggregateHeroKpis(["m1", "m2"], "community-1");
    // m1: uv-1 4,000 + twin 3,000 + 200 + 9,000 + 5,000 + uv-3 800 = 22,000 over 6 videos.
    // m2: uv-2 600 + 50,000 + 1,000 + 700 + 120 + 0 = 52,420 over 6 videos.
    expect(hero.totalViews).toBe(74_420);
    expect(hero.totalVideos).toBe(12);
    // Current 30d: m1 uv-1 4,000 + twin 3,000 + 9,000 + uv-3 800; m2 50,000 + 0.
    expect(hero.deltas.views.current).toBe(66_800);
    expect(hero.deltas.videos.current).toBe(6);
    // Prior 30d: m1 200 + 5,000; m2 uv-2 600 + 120.
    expect(hero.deltas.views.previous).toBe(5_920);
    expect(hero.deltas.videos.previous).toBe(4);
  });
});
