/**
 * "Mark Irrelevant" exclusion-sweep guard for the org-dashboard aggregation
 * lanes (sibling of brand-scope.test.ts — same mocking style).
 *
 * The flag (`PlatformPost.markedIrrelevantAt`) is a BRAND-side lens:
 *  - BRAND-scoped reads (scopeBrandId set) must ADD `markedIrrelevantAt: null`
 *    to their PlatformPost where-clause — a disowned post drops out of EVERY
 *    brand statistic (views, videos, top lists, trends, hero, health).
 *  - COMMUNITY / no-scope reads must NOT filter — a creator's reach is not
 *    any one brand's to scrub. Their EARNINGS lanes, however, still skip
 *    flagged posts (a brand never pays a video it disowned), composed in JS
 *    with excludeFromEarnings.
 *
 * These tests assert the exact WHERE-CLAUSE shape (and the JS pay-compose
 * behavior) in both modes, so a future edit that drops the filter — silently
 * counting disowned posts in brand stats again — fails here.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const mockPrisma = vi.hoisted(() => ({
  user: { findMany: vi.fn() },
  campaign: { findMany: vi.fn() },
  platformPost: { findMany: vi.fn() },
  scheduledPost: { findMany: vi.fn() },
  postTarget: { findMany: vi.fn() },
  brandMembership: { findMany: vi.fn() },
}));
vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

vi.mock("@/lib/resolve-image", () => ({
  resolveDisplayImage: (v: string | null) => Promise.resolve(v),
}));
vi.mock("@/lib/inspiration/thumbnail-proxy", () => ({
  selfHealingThumbUrl: (
    id: string,
    type: string,
    url: string | null | undefined,
  ) => (url ? `heal:${type}:${id}` : null),
  proxiedThumbUrl: (url: string | null | undefined) =>
    url ? `proxied:${url}` : null,
}));

import {
  aggregateMemberEarnings,
  aggregateTimeSeries,
} from "@/app/api/community/dashboard/aggregate";
import { aggregateCampaigns } from "@/lib/community/dashboard/campaigns";
import {
  aggregateContent,
  aggregateTopVideos,
} from "@/lib/community/dashboard/content";
import { aggregateTopCreators } from "@/lib/community/dashboard/top-creators";
import { aggregateCreatorsHealth } from "@/lib/community/dashboard/creators-health";
import {
  aggregateTrends,
  aggregateHeroKpis,
} from "@/lib/community/dashboard/trends";
import { aggregateMemberViewStats } from "@/lib/brand-view-stats";

const BRAND = "brand-a";
const MEMBERS = ["creator-1", "creator-2"];
const identities = MEMBERS.map((id) => ({
  creatorId: id,
  name: id,
  image: null,
}));

beforeEach(() => {
  vi.clearAllMocks();
  mockPrisma.user.findMany.mockResolvedValue([]);
  mockPrisma.campaign.findMany.mockResolvedValue([]);
  mockPrisma.platformPost.findMany.mockResolvedValue([]);
  mockPrisma.scheduledPost.findMany.mockResolvedValue([]);
  mockPrisma.postTarget.findMany.mockResolvedValue([]);
  mockPrisma.brandMembership.findMany.mockResolvedValue([]);
});

/** Every `where` arg passed to a given prisma mock across all its calls. */
function wheres(mock: { mock: { calls: unknown[][] } }): Record<string, unknown>[] {
  return mock.mock.calls.map((c) => (c[0] as { where: Record<string, unknown> }).where);
}

// ─────────────────────────── aggregateMemberViewStats ──────────────────────

describe("aggregateMemberViewStats · marked-irrelevant", () => {
  it("BRAND: adds markedIrrelevantAt: null to the PlatformPost where", async () => {
    await aggregateMemberViewStats(MEMBERS, undefined, BRAND);
    const where = wheres(mockPrisma.platformPost.findMany)[0];
    expect(where.markedIrrelevantAt).toBeNull();
  });

  it("COMMUNITY (no scope): does NOT filter — the creator keeps their reach", async () => {
    await aggregateMemberViewStats(MEMBERS);
    const where = wheres(mockPrisma.platformPost.findMany)[0];
    expect("markedIrrelevantAt" in where).toBe(false);
  });

  it("CAMPAIGN scope only (creator-facing leaderboard): does NOT filter", async () => {
    await aggregateMemberViewStats(MEMBERS, undefined, undefined, "camp-1");
    const where = wheres(mockPrisma.platformPost.findMany)[0];
    expect("markedIrrelevantAt" in where).toBe(false);
  });
});

// ───────────────────── aggregateContent / aggregateTopVideos ───────────────

describe("aggregateContent · marked-irrelevant", () => {
  it("BRAND: filters flagged posts out of top-videos/donut/histogram", async () => {
    await aggregateContent(MEMBERS, identities, 12, BRAND);
    const where = wheres(mockPrisma.platformPost.findMany)[0];
    expect(where.markedIrrelevantAt).toBeNull();
  });

  it("COMMUNITY: does NOT filter", async () => {
    await aggregateContent(MEMBERS, identities);
    const where = wheres(mockPrisma.platformPost.findMany)[0];
    expect("markedIrrelevantAt" in where).toBe(false);
  });
});

describe("aggregateTopVideos · marked-irrelevant", () => {
  it("BRAND: a flagged post never ranks in the paginated Top Videos", async () => {
    await aggregateTopVideos(MEMBERS, identities, { range: "all" }, BRAND);
    const where = wheres(mockPrisma.platformPost.findMany)[0];
    expect(where.markedIrrelevantAt).toBeNull();
  });

  it("no scope: does NOT filter", async () => {
    await aggregateTopVideos(MEMBERS, identities, { range: "all" });
    const where = wheres(mockPrisma.platformPost.findMany)[0];
    expect("markedIrrelevantAt" in where).toBe(false);
  });
});

// ───────────────────────────── aggregateTopCreators ────────────────────────

describe("aggregateTopCreators · marked-irrelevant", () => {
  it("BRAND: flagged posts contribute nothing to the ranking", async () => {
    await aggregateTopCreators(MEMBERS, identities, { range: "all" }, BRAND);
    const where = wheres(mockPrisma.platformPost.findMany)[0];
    expect(where.markedIrrelevantAt).toBeNull();
  });

  it("no scope: does NOT filter", async () => {
    await aggregateTopCreators(MEMBERS, identities, { range: "all" });
    const where = wheres(mockPrisma.platformPost.findMany)[0];
    expect("markedIrrelevantAt" in where).toBe(false);
  });
});

// ─────────────────────────── aggregateCreatorsHealth ───────────────────────

describe("aggregateCreatorsHealth · marked-irrelevant", () => {
  it("BRAND: both PlatformPost reads (health scan + view stats) filter", async () => {
    await aggregateCreatorsHealth(MEMBERS, identities, 30, BRAND);
    for (const where of wheres(mockPrisma.platformPost.findMany)) {
      expect(where.markedIrrelevantAt).toBeNull();
    }
  });

  it("COMMUNITY: neither read filters", async () => {
    await aggregateCreatorsHealth(MEMBERS, identities);
    for (const where of wheres(mockPrisma.platformPost.findMany)) {
      expect("markedIrrelevantAt" in where).toBe(false);
    }
  });
});

// ───────────────────────────── aggregateTrends ─────────────────────────────

describe("aggregateTrends · marked-irrelevant", () => {
  it("BRAND: the windowed PlatformPost read filters flagged posts", async () => {
    await aggregateTrends(MEMBERS, "30d", BRAND, BRAND);
    const where = wheres(mockPrisma.platformPost.findMany)[0];
    expect(where.markedIrrelevantAt).toBeNull();
  });

  it("COMMUNITY: keeps flagged posts for views/cadence but pays them $0", async () => {
    const today = new Date();
    today.setUTCHours(12, 0, 0, 0);
    // One paying campaign mapping acc-1 → $10/video, no min, no bonus.
    mockPrisma.campaign.findMany.mockResolvedValue([
      {
        paymentPerVideo: 10,
        basePayMinViews: 0,
        viewBonuses: [],
        viewBonusMode: "REPLACE",
        connectedAccounts: [{ id: "acc-1" }],
      },
    ]);
    // A flagged post: views must land in the trend, pay must not.
    mockPrisma.platformPost.findMany.mockResolvedValue([
      {
        viewCount: 500,
        platform: "INSTAGRAM",
        postedAt: today,
        connectedAccountId: "acc-1",
        manualEarningsOverride: null,
        excludeFromEarnings: false,
        markedIrrelevantAt: new Date("2026-06-01T00:00:00Z"),
        connectedAccount: { userId: "creator-1" },
        unifiedVideoLink: null,
      },
    ]);

    const out = await aggregateTrends(MEMBERS, "30d", "community-x");
    const totalViews = out.viewsByPlatform.reduce((s, p) => s + p.total, 0);
    const totalEarnings = out.earnings.reduce((s, p) => s + p.earnings, 0);
    const totalPosts = out.cadence.reduce((s, p) => s + p.posts, 0);
    expect(totalViews).toBe(500); // reach kept (community lens)
    expect(totalPosts).toBe(1); // cadence kept
    expect(totalEarnings).toBe(0); // money dropped — the brand never pays it
  });
});

// ───────────────────────────── aggregateHeroKpis ───────────────────────────

describe("aggregateHeroKpis · marked-irrelevant", () => {
  it("BRAND: all-time + windowed PlatformPost reads filter flagged posts", async () => {
    await aggregateHeroKpis(MEMBERS, BRAND, BRAND);
    for (const where of wheres(mockPrisma.platformPost.findMany)) {
      expect(where.markedIrrelevantAt).toBeNull();
    }
  });

  it("COMMUNITY: keeps the flagged post's views/videos but not its earnings", async () => {
    const today = new Date();
    today.setUTCHours(12, 0, 0, 0);
    mockPrisma.campaign.findMany.mockResolvedValue([
      {
        paymentPerVideo: 10,
        basePayMinViews: 0,
        viewBonuses: [],
        viewBonusMode: "REPLACE",
        connectedAccounts: [{ id: "acc-1" }],
      },
    ]);
    mockPrisma.platformPost.findMany.mockResolvedValue([
      {
        viewCount: 500,
        platform: "INSTAGRAM",
        postedAt: today,
        connectedAccountId: "acc-1",
        manualEarningsOverride: null,
        excludeFromEarnings: false,
        markedIrrelevantAt: new Date("2026-06-01T00:00:00Z"),
        connectedAccount: { userId: "creator-1" },
        unifiedVideoLink: null,
      },
    ]);

    const out = await aggregateHeroKpis(MEMBERS, "community-x");
    expect(out.totalViews).toBe(500); // reach kept
    expect(out.totalVideos).toBe(1); // video count kept
    expect(out.totalEarnings).toBe(0); // money dropped
  });
});

// ─────────────────────────── aggregateMemberEarnings ───────────────────────

describe("aggregateMemberEarnings · marked-irrelevant", () => {
  it("filters flagged posts UNCONDITIONALLY — earnings mirror what brands pay", async () => {
    // Earnings is a money lane: brand AND community variants both drop the
    // post (otherwise the rollup shows money the brand will never pay).
    mockPrisma.campaign.findMany.mockResolvedValue([
      {
        userId: "creator-1",
        paymentPerVideo: 10,
        basePayMinViews: 0,
        viewBonuses: [],
        viewBonusMode: "REPLACE",
        connectedAccounts: [{ id: "acc-1" }],
      },
    ]);
    await aggregateMemberEarnings(MEMBERS);
    const noScope = wheres(mockPrisma.platformPost.findMany)[0];
    expect(noScope.markedIrrelevantAt).toBeNull();

    mockPrisma.platformPost.findMany.mockClear();
    await aggregateMemberEarnings(MEMBERS, BRAND);
    const brandScope = wheres(mockPrisma.platformPost.findMany)[0];
    expect(brandScope.markedIrrelevantAt).toBeNull();
  });
});

// ───────────────────────────── aggregateTimeSeries ─────────────────────────

describe("aggregateTimeSeries · marked-irrelevant", () => {
  it("BRAND: the videos lane excludes posts whose targets carry a flagged PlatformPost", async () => {
    await aggregateTimeSeries(MEMBERS, 90, BRAND);
    const spWhere = wheres(mockPrisma.scheduledPost.findMany)[0];
    expect(spWhere.targets).toEqual({
      none: { platformPost: { markedIrrelevantAt: { not: null } } },
    });
  });

  it("BRAND: the views lane skips a target whose PlatformPost is flagged", async () => {
    const today = new Date();
    today.setUTCHours(12, 0, 0, 0);
    mockPrisma.postTarget.findMany.mockResolvedValue([
      {
        publishedAt: today,
        platformPost: {
          viewCount: 500,
          markedIrrelevantAt: new Date("2026-06-01T00:00:00Z"),
        },
      },
      {
        publishedAt: today,
        platformPost: { viewCount: 70, markedIrrelevantAt: null },
      },
    ]);
    const series = await aggregateTimeSeries(MEMBERS, 90, BRAND);
    const totalViews = series.reduce((s, p) => s + p.views, 0);
    expect(totalViews).toBe(70); // only the relevant target's views
  });

  it("COMMUNITY: neither lane filters — flagged views still count", async () => {
    const today = new Date();
    today.setUTCHours(12, 0, 0, 0);
    mockPrisma.postTarget.findMany.mockResolvedValue([
      {
        publishedAt: today,
        platformPost: {
          viewCount: 500,
          markedIrrelevantAt: new Date("2026-06-01T00:00:00Z"),
        },
      },
    ]);
    const series = await aggregateTimeSeries(MEMBERS);
    const spWhere = wheres(mockPrisma.scheduledPost.findMany)[0];
    expect("targets" in spWhere).toBe(false);
    const totalViews = series.reduce((s, p) => s + p.views, 0);
    expect(totalViews).toBe(500);
  });
});

// ───────────────────────────── aggregateCampaigns ──────────────────────────

describe("aggregateCampaigns · marked-irrelevant", () => {
  const flaggedPost = (views: number) => ({
    userId: "creator-1",
    campaign: {
      name: "Launch",
      brandId: BRAND,
      brand: { brandName: "Brand A", name: null },
      paymentPerVideo: 10,
      basePayMinViews: 0,
      viewBonuses: [],
      viewBonusMode: "REPLACE",
    },
    targets: [
      {
        platformPost: {
          viewCount: views,
          manualEarningsOverride: null,
          excludeFromEarnings: false,
          markedIrrelevantAt: new Date("2026-06-01T00:00:00Z"),
          unifiedVideoLink: null,
        },
      },
    ],
  });

  it("BRAND: a flagged post vanishes from views AND earnings", async () => {
    mockPrisma.scheduledPost.findMany.mockResolvedValue([flaggedPost(500)]);
    const out = await aggregateCampaigns(MEMBERS, BRAND);
    // The campaign row still exists (the ScheduledPost names it — same as any
    // zero-target post) but the flagged video contributed NOTHING.
    const row = out.performance.find((p) => p.campaign === "Launch");
    expect(row?.views).toBe(0);
    expect(row?.videos).toBe(0);
    expect(row?.earnings).toBe(0);
  });

  it("COMMUNITY: keeps the flagged post's views but pays it $0", async () => {
    mockPrisma.scheduledPost.findMany.mockResolvedValue([flaggedPost(500)]);
    const out = await aggregateCampaigns(MEMBERS);
    const row = out.performance.find((p) => p.campaign === "Launch");
    expect(row?.views).toBe(500);
    expect(row?.earnings).toBe(0);
  });
});
