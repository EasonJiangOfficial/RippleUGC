/**
 * Unit tests for app/api/community/dashboard/aggregate.ts — the cross-brand
 * member rollup that powers the members table + the FIX-2 campaigns-per-member
 * data, plus the leader-only accrued-earnings metric.
 *
 * These exercise `aggregateMembers` and `aggregateMemberEarnings` in ISOLATION
 * (only prisma + the image resolver are mocked) so the grouping/coalescing/
 * windowing/dedup contracts are pinned at the unit level — complementing the
 * route-level integration tests in `route.test.ts` / `visuals.test.ts`.
 *
 * Assertions cover:
 *  - grouping by member `userId` across MULTIPLE campaigns (no campaignId — BUG A),
 *  - FIX 2: each member's DISTINCT, SORTED campaign names + campaignCount,
 *  - distinct brand names (brandId != null; brandName preferred over name),
 *  - view/video rollup from each member's published targets, null views → 0,
 *  - members with zero activity still appear (freshly joined creators),
 *  - window filtering (a window bound on the target's publishedAt; "all" = none),
 *  - earnings de-dup: cross-platform UnifiedVideo pays ONCE on the max-views post,
 *  - earnings base-pay min-views gating + bonus modes,
 *  - empty member list short-circuits (no query).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const mocks = vi.hoisted(() => ({
  prisma: {
    user: { findMany: vi.fn() },
    scheduledPost: { findMany: vi.fn() },
    campaign: { findMany: vi.fn() },
    platformPost: { findMany: vi.fn() },
  },
}));
vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));
vi.mock("@/lib/resolve-image", () => ({
  resolveDisplayImage: (v: string | null) => Promise.resolve(v),
}));

import {
  aggregateMembers,
  aggregateMemberEarnings,
} from "@/app/api/community/dashboard/aggregate";

// ── Builders ────────────────────────────────────────────────────────────────

/**
 * A PlatformPost row as `aggregateMemberViewStats` (the all-posts view/video
 * source for the members table) selects it: viewCount + owning userId + optional
 * UnifiedVideo link for cross-platform de-dup.
 */
function ppost(opts: {
  userId: string;
  views: number | null;
  uvId?: string | null;
}) {
  return {
    viewCount: opts.views,
    connectedAccount: { userId: opts.userId },
    unifiedVideoLink: opts.uvId ? { unifiedVideoId: opts.uvId } : null,
  };
}

/** A Campaign row as aggregateMembers selects it. */
function campaign(opts: {
  userId: string;
  name: string | null;
  brandId?: string | null;
  brandName?: string | null;
  brandFallback?: string | null;
}) {
  return {
    userId: opts.userId,
    name: opts.name,
    brandId: opts.brandId ?? null,
    brand: opts.brandId
      ? { brandName: opts.brandName ?? null, name: opts.brandFallback ?? null }
      : null,
  };
}

/** A PlatformPost pay-snapshot row as aggregateMemberEarnings selects it. */
function payRow(opts: {
  userId: string;
  views: number | null;
  pay: number;
  minViews?: number;
  bonuses?: { views: number; bonus: number }[] | null;
  mode?: string;
  uvId?: string | null;
}) {
  return {
    viewCount: opts.views,
    paymentPerVideoSnapshot: opts.pay,
    basePayMinViewsSnapshot: opts.minViews ?? 0,
    viewBonusesSnapshot: opts.bonuses ?? null,
    viewBonusModeSnapshot: opts.mode ?? "MAX",
    connectedAccount: { userId: opts.userId },
    unifiedVideoLink: opts.uvId ? { unifiedVideoId: opts.uvId } : null,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.prisma.user.findMany.mockResolvedValue([]);
  mocks.prisma.scheduledPost.findMany.mockResolvedValue([]);
  mocks.prisma.campaign.findMany.mockResolvedValue([]);
  mocks.prisma.platformPost.findMany.mockResolvedValue([]);
});

// ───────────────────────────── aggregateMembers ────────────────────────────

describe("aggregateMembers · empty", () => {
  it("returns [] and does not query for an empty member list", async () => {
    const out = await aggregateMembers([]);
    expect(out).toEqual([]);
    expect(mocks.prisma.user.findMany).not.toHaveBeenCalled();
    expect(mocks.prisma.scheduledPost.findMany).not.toHaveBeenCalled();
  });
});

describe("aggregateMembers · all-posts query scoping", () => {
  it("scopes the PlatformPost view/video source to members' connected accounts — not a campaignId", async () => {
    mocks.prisma.user.findMany.mockResolvedValue([
      { id: "A", name: "Alice", image: null },
    ]);
    await aggregateMembers(["A"], "all");
    // Views/videos come from PlatformPost via aggregateMemberViewStats (all posts
    // on connected accounts), never the Ripple-only ScheduledPost rollup.
    expect(mocks.prisma.scheduledPost.findMany).not.toHaveBeenCalled();
    const where = mocks.prisma.platformPost.findMany.mock.calls[0][0].where;
    expect(where.connectedAccount.userId.in).toEqual(["A"]);
    expect(where.connectedAccount.disconnectedAt).toBeNull();
    expect(JSON.stringify(where)).not.toContain("campaign");
  });

  it("applies a postedAt window bound for a windowed call", async () => {
    mocks.prisma.user.findMany.mockResolvedValue([
      { id: "A", name: "Alice", image: null },
    ]);
    await aggregateMembers(["A"], "30d");
    const where = mocks.prisma.platformPost.findMany.mock.calls[0][0].where;
    expect(where.postedAt.gte).toBeInstanceOf(Date);
  });

  it("applies NO time filter for the 'all' window", async () => {
    mocks.prisma.user.findMany.mockResolvedValue([
      { id: "A", name: "Alice", image: null },
    ]);
    await aggregateMembers(["A"], "all");
    const where = mocks.prisma.platformPost.findMany.mock.calls[0][0].where;
    expect(where.postedAt).toBeUndefined();
  });
});

describe("aggregateMembers · all-posts view/video rollup", () => {
  beforeEach(() => {
    mocks.prisma.user.findMany.mockResolvedValue([
      { id: "A", name: "Alice", image: "a.png" },
      { id: "B", name: "Bob", image: null },
    ]);
  });

  it("sums total cross-platform reach per member and counts each post as a video", async () => {
    mocks.prisma.platformPost.findMany.mockResolvedValue([
      ppost({ userId: "A", views: 1000 }),
      ppost({ userId: "A", views: 500 }),
      ppost({ userId: "A", views: 2000 }),
      ppost({ userId: "B", views: 100 }),
    ]);
    const out = await aggregateMembers(["A", "B"], "all");
    const byId = Object.fromEntries(out.map((m) => [m.creatorId, m]));
    expect(byId.A.totalViews).toBe(3500);
    expect(byId.A.videoCount).toBe(3);
    expect(byId.B.totalViews).toBe(100);
    expect(byId.B.videoCount).toBe(1);
  });

  it("counts a cross-posted UnifiedVideo once but sums all platforms' views (total reach)", async () => {
    mocks.prisma.platformPost.findMany.mockResolvedValue([
      ppost({ userId: "A", views: 700, uvId: "uv-1" }),
      ppost({ userId: "A", views: 300, uvId: "uv-1" }), // same video, other platform
    ]);
    const out = await aggregateMembers(["A", "B"], "all");
    const a = out.find((m) => m.creatorId === "A")!;
    expect(a.videoCount).toBe(1); // de-duped video count
    expect(a.totalViews).toBe(1000); // total reach across both platforms
  });

  it("coalesces null views to 0 (never NaN) and still counts the post as a video", async () => {
    mocks.prisma.platformPost.findMany.mockResolvedValue([
      ppost({ userId: "A", views: null }),
      ppost({ userId: "A", views: 0 }),
    ]);
    const out = await aggregateMembers(["A", "B"], "all");
    const a = out.find((m) => m.creatorId === "A")!;
    expect(a.totalViews).toBe(0);
    expect(a.videoCount).toBe(2);
    expect(Number.isNaN(a.totalViews)).toBe(false);
  });

  it("includes zero-activity members so freshly joined creators still appear", async () => {
    mocks.prisma.platformPost.findMany.mockResolvedValue([
      ppost({ userId: "A", views: 10 }),
    ]);
    const out = await aggregateMembers(["A", "B"], "all");
    const b = out.find((m) => m.creatorId === "B")!;
    expect(b).toBeTruthy();
    expect(b.totalViews).toBe(0);
    expect(b.videoCount).toBe(0);
    expect(b.campaigns).toEqual([]);
    expect(b.campaignCount).toBe(0);
    expect(b.brands).toEqual([]);
  });
});

describe("aggregateMembers · campaigns-per-member (FIX 2) + brands", () => {
  beforeEach(() => {
    mocks.prisma.user.findMany.mockResolvedValue([
      { id: "A", name: "Alice", image: null },
      { id: "B", name: "Bob", image: null },
    ]);
  });

  it("collects each member's DISTINCT, SORTED campaign names with a count", async () => {
    mocks.prisma.campaign.findMany.mockResolvedValue([
      campaign({ userId: "A", name: "Summer Drop", brandId: "x", brandName: "BrandX" }),
      campaign({ userId: "A", name: "Holiday Push", brandId: "y", brandName: "BrandY" }),
      // A duplicate campaign name for the same member → de-duped.
      campaign({ userId: "A", name: "Summer Drop", brandId: null }),
      // Bob shares a campaign NAME but it's his own row → his own list.
      campaign({ userId: "B", name: "Summer Drop", brandId: "x", brandName: "BrandX" }),
    ]);
    const out = await aggregateMembers(["A", "B"], "all");
    const byId = Object.fromEntries(out.map((m) => [m.creatorId, m]));

    // Sorted + de-duped.
    expect(byId.A.campaigns).toEqual(["Holiday Push", "Summer Drop"]);
    expect(byId.A.campaignCount).toBe(2);
    expect(byId.B.campaigns).toEqual(["Summer Drop"]);
    expect(byId.B.campaignCount).toBe(1);
  });

  it("collects DISTINCT brand names only for brand-linked campaigns (brandName preferred)", async () => {
    mocks.prisma.campaign.findMany.mockResolvedValue([
      campaign({ userId: "A", name: "C1", brandId: "x", brandName: "BrandX" }),
      campaign({ userId: "A", name: "C2", brandId: "x", brandName: "BrandX" }), // dup brand
      campaign({
        userId: "A",
        name: "C3",
        brandId: "z",
        brandName: null,
        brandFallback: "Fallback Co", // brandName null → fall back to name
      }),
      campaign({ userId: "A", name: "Indie", brandId: null }), // no brand → excluded
    ]);
    const out = await aggregateMembers(["A", "B"], "all");
    const a = out.find((m) => m.creatorId === "A")!;
    expect(a.brands).toEqual(["BrandX", "Fallback Co"]);
    expect(a.brandCount).toBe(2);
    // The brandless campaign name is still in the campaign list (FIX 2 is broader).
    expect(a.campaigns).toContain("Indie");
  });

  it("scopes the campaign query to member userIds (no campaignId pin)", async () => {
    await aggregateMembers(["A", "B"], "all");
    const where = mocks.prisma.campaign.findMany.mock.calls[0][0].where;
    expect(where.userId.in).toEqual(["A", "B"]);
    expect(where.campaignId).toBeUndefined();
  });

  it("excludes the community org itself from each member's brand set (when communityId is passed)", async () => {
    mocks.prisma.campaign.findMany.mockResolvedValue([
      campaign({ userId: "A", name: "Real Campaign", brandId: "brand-1", brandName: "Real Brand" }),
      // A campaign whose brand IS the community org — must not count as a brand.
      campaign({ userId: "A", name: "Community Campaign", brandId: "community-1", brandName: "Creator Catalyst" }),
    ]);
    const out = await aggregateMembers(["A"], "all", "community-1");
    const a = out.find((m) => m.creatorId === "A")!;
    expect(a.brands).toEqual(["Real Brand"]);
    expect(a.brandCount).toBe(1);
    // The community campaign's NAME still appears (campaign list isn't brand-gated).
    expect(a.campaigns).toContain("Community Campaign");
  });

  it("counts a community-org-linked campaign as a brand when NO communityId is passed (back-compat)", async () => {
    mocks.prisma.campaign.findMany.mockResolvedValue([
      campaign({ userId: "A", name: "Community Campaign", brandId: "community-1", brandName: "Creator Catalyst" }),
    ]);
    const out = await aggregateMembers(["A"], "all");
    const a = out.find((m) => m.creatorId === "A")!;
    expect(a.brands).toEqual(["Creator Catalyst"]);
  });
});

// ────────────────────────── aggregateMemberEarnings ─────────────────────────

describe("aggregateMemberEarnings · all-posts pay snapshots", () => {
  it("returns an empty map and does not query for no members", async () => {
    const out = await aggregateMemberEarnings([]);
    expect(out.size).toBe(0);
    expect(mocks.prisma.platformPost.findMany).not.toHaveBeenCalled();
  });

  it("reads PlatformPost pay snapshots over members' connected accounts (accrued, not payouts)", async () => {
    await aggregateMemberEarnings(["A", "B"]);
    const where = mocks.prisma.platformPost.findMany.mock.calls[0][0].where;
    expect(where.connectedAccount.userId.in).toEqual(["A", "B"]);
    expect(where.paymentPerVideoSnapshot).toEqual({ not: null });
    // Grouped by member userId, never a campaignId (community = layer above brands).
    expect(JSON.stringify(where)).not.toContain("campaign\"");
  });

  it("scopes earnings to currently-connected accounts (disconnectedAt: null) so the member rows reconcile with the hero total", async () => {
    await aggregateMemberEarnings(["A"]);
    const where = mocks.prisma.platformPost.findMany.mock.calls[0][0].where;
    expect(where.connectedAccount.disconnectedAt).toBeNull();
  });

  it("sums standalone videos per member and coalesces null views to 0", async () => {
    mocks.prisma.platformPost.findMany.mockResolvedValue([
      payRow({ userId: "A", views: 1000, pay: 25 }),
      payRow({ userId: "A", views: null, pay: 25 }), // null views → still pays base
      payRow({ userId: "B", views: 500, pay: 40 }),
    ]);
    const out = await aggregateMemberEarnings(["A", "B"]);
    expect(out.get("A")).toBe(50);
    expect(out.get("B")).toBe(40);
  });

  it("pays a cross-platform UnifiedVideo ONCE, on the max-views post", async () => {
    mocks.prisma.platformPost.findMany.mockResolvedValue([
      payRow({ userId: "A", views: 1000, pay: 30, uvId: "uv1" }),
      payRow({ userId: "A", views: 400, pay: 30, uvId: "uv1" }), // same video → not paid again
    ]);
    const out = await aggregateMemberEarnings(["A"]);
    expect(out.get("A")).toBe(30);
  });

  it("applies base-pay min-views gating", async () => {
    mocks.prisma.platformPost.findMany.mockResolvedValue([
      payRow({ userId: "A", views: 50, pay: 100, minViews: 100 }), // below floor → 0
      payRow({ userId: "A", views: 150, pay: 100, minViews: 100 }), // above floor → 100
    ]);
    const out = await aggregateMemberEarnings(["A"]);
    expect(out.get("A")).toBe(100);
  });

  it("stacks an ADD bonus on top of base pay; takes MAX otherwise", async () => {
    mocks.prisma.platformPost.findMany.mockResolvedValue([
      payRow({
        userId: "A",
        views: 2000,
        pay: 50,
        bonuses: [{ views: 1000, bonus: 30 }],
        mode: "ADD",
      }), // 50 + 30 = 80
      payRow({
        userId: "B",
        views: 2000,
        pay: 50,
        bonuses: [{ views: 1000, bonus: 30 }],
        mode: "MAX",
      }), // max(50, 30) = 50
    ]);
    const out = await aggregateMemberEarnings(["A", "B"]);
    expect(out.get("A")).toBe(80);
    expect(out.get("B")).toBe(50);
  });
});
