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
  rankLeaderboard,
} from "@/app/api/community/dashboard/aggregate";
import type { CommunityMemberRow } from "@/lib/community/types";

// ── Builders ────────────────────────────────────────────────────────────────

/**
 * A PlatformPost row as `aggregateMemberViewStats` (the all-posts view/video
 * source for the members table) selects it: row id (groupSameVideo keys on it)
 * + viewCount + owning userId + optional UnifiedVideo link for cross-platform
 * grouping.
 */
let ppostSeq = 0;
function ppost(opts: {
  userId: string;
  views: number | null;
  uvId?: string | null;
}) {
  const id = `pp-${++ppostSeq}`;
  return {
    id,
    platform: "TIKTOK",
    platformPostId: id,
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

/**
 * A Campaign row as aggregateMemberEarnings selects it: the member's CURRENT pay
 * config + the connected accounts it owns. Earnings now apply the current
 * campaign rate to ALL posts on those accounts (no snapshot).
 */
let earnCampaignSeq = 0;
function earnCampaign(opts: {
  id?: string;
  userId: string;
  accountIds: string[];
  pay: number | null;
  minViews?: number;
  bonuses?: { views: number; bonus: number }[] | null;
  mode?: string;
  cpmRate?: number | null;
  cpmTiers?: { views: number; ratePerUnit: number }[] | null;
}) {
  return {
    id: opts.id ?? `camp-${++earnCampaignSeq}`,
    userId: opts.userId,
    paymentPerVideo: opts.pay,
    basePayMinViews: opts.minViews ?? 0,
    viewBonuses: opts.bonuses ?? null,
    viewBonusMode: opts.mode ?? "MAX",
    cpmRate: opts.cpmRate ?? null,
    cpmViewUnit: 1000,
    cpmCapViews: null,
    cpmTiers: opts.cpmTiers ?? null,
    connectedAccounts: opts.accountIds.map((id) => ({ id })),
  };
}

/** A PlatformPost row as aggregateMemberEarnings selects it (no snapshot). */
function earnPost(opts: {
  accountId: string;
  views: number | null;
  uvId?: string | null;
  /** Manual per-video override (override-first), or null. */
  override?: number | null;
}) {
  return {
    viewCount: opts.views,
    connectedAccountId: opts.accountId,
    manualEarningsOverride: opts.override ?? null,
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

  it("threads an explicit gte/lte window into the PlatformPost view/video source", async () => {
    mocks.prisma.user.findMany.mockResolvedValue([
      { id: "A", name: "Alice", image: null },
    ]);
    const gte = new Date("2026-01-01T00:00:00Z");
    const lte = new Date("2026-01-31T23:59:59.999Z");
    await aggregateMembers(["A"], { gte, lte });
    const where = mocks.prisma.platformPost.findMany.mock.calls[0][0].where;
    expect(where.postedAt).toEqual({ gte, lte });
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

  it("sums each standalone video's views per member and counts each post as a video", async () => {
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

  it("counts a cross-posted UnifiedVideo once at its best platform's views", async () => {
    mocks.prisma.platformPost.findMany.mockResolvedValue([
      ppost({ userId: "A", views: 700, uvId: "uv-1" }),
      ppost({ userId: "A", views: 300, uvId: "uv-1" }), // same video, other platform
    ]);
    const out = await aggregateMembers(["A", "B"], "all");
    const a = out.find((m) => m.creatorId === "A")!;
    expect(a.videoCount).toBe(1); // de-duped video count
    expect(a.totalViews).toBe(700); // best copy, never 700 + 300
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

  it("BRAND scope: a creator on the brand's campaign shows this brand (brandCount 1, not a bugged empty)", async () => {
    // On the brand path `communityId === scopeBrandId === the only brandId
    // present`. Excluding it (the community rule) would drop every row and leave
    // brandCount: 0 / brands: [] — the cross-brand-leak-fix regression Bugbot
    // flagged. The brand's own campaigns ARE the relevant brand, so the set
    // resolves to this one brand and the per-creator data stays correct.
    mocks.prisma.campaign.findMany.mockResolvedValue([
      campaign({ userId: "A", name: "Spring Launch", brandId: "brand-1", brandName: "Acme" }),
      campaign({ userId: "A", name: "Summer Launch", brandId: "brand-1", brandName: "Acme" }),
    ]);
    // communityId AND scopeBrandId are both the brand id (how buildOrgDashboard
    // calls it for the brand scope).
    const out = await aggregateMembers(["A"], "all", "brand-1", "brand-1");
    const a = out.find((m) => m.creatorId === "A")!;
    expect(a.brands).toEqual(["Acme"]);
    expect(a.brandCount).toBe(1);
    // The per-creator campaign data is untouched (both campaign names present).
    expect(a.campaigns).toEqual(["Spring Launch", "Summer Launch"]);
    expect(a.campaignCount).toBe(2);
  });

  it("BRAND scope: a creator with NO brand campaign in scope shows an empty brand set (correctly, not by the skip bug)", async () => {
    // The campaign query is brand-pinned, so a creator with no rows simply has no
    // brand — brandCount 0 here means "no scoped campaign", NOT the dropped-all bug.
    mocks.prisma.campaign.findMany.mockResolvedValue([]);
    const out = await aggregateMembers(["A"], "all", "brand-1", "brand-1");
    const a = out.find((m) => m.creatorId === "A")!;
    expect(a.brands).toEqual([]);
    expect(a.brandCount).toBe(0);
  });
});

// ────────────────────────── aggregateMemberEarnings ─────────────────────────

describe("aggregateMemberEarnings · all-posts, current campaign rate", () => {
  it("returns an empty map and does not query for no members", async () => {
    const out = await aggregateMemberEarnings([]);
    expect(out.size).toBe(0);
    expect(mocks.prisma.campaign.findMany).not.toHaveBeenCalled();
    expect(mocks.prisma.platformPost.findMany).not.toHaveBeenCalled();
  });

  it("scopes the campaign config query to ALL the members' campaigns — no current-pay filter", async () => {
    await aggregateMemberEarnings(["A", "B"]);
    const where = mocks.prisma.campaign.findMany.mock.calls[0][0].where;
    expect(where.userId.in).toEqual(["A", "B"]);
    // The OLD paying-campaign `OR` filter is GONE. It dropped a campaign whose
    // pay was later cleared BEFORE its snapshot-bearing posts could resolve,
    // undercounting the leader/brand "earned" vs the creator's own finances
    // (Phrasly bug). All campaigns now load; non-paying ones self-gate to $0
    // through the all-zero fallback, exactly like the creator dashboard.
    expect(where.OR).toBeUndefined();
  });

  it("includes a CLEARED-pay campaign so its snapshot-bearing posts still pay (the Phrasly undercount fix)", async () => {
    // A campaign with NO current pay config (pay null, no cpm/tiers/bonuses) —
    // the old OR filter dropped it entirely, so its accounts never reached the
    // posts query and its snapshot dollars vanished. It must now be in scope.
    mocks.prisma.campaign.findMany.mockResolvedValue([
      earnCampaign({ userId: "A", accountIds: ["a-cleared"], pay: null }),
    ]);
    mocks.prisma.platformPost.findMany.mockResolvedValue([]);
    await aggregateMemberEarnings(["A"]);
    const where = mocks.prisma.platformPost.findMany.mock.calls[0][0].where;
    // The cleared campaign's account reaches the posts query (not pre-filtered).
    expect(where.connectedAccountId.in).toContain("a-cleared");
  });

  it("a TIERS-ONLY CPM campaign (null flat rate) still produces earnings (Bugbot, PR #280)", async () => {
    mocks.prisma.campaign.findMany.mockResolvedValue([
      earnCampaign({
        userId: "A",
        accountIds: ["a1"],
        pay: null,
        cpmRate: null,
        cpmTiers: [{ views: 1000, ratePerUnit: 2 }],
      }),
    ]);
    mocks.prisma.platformPost.findMany.mockResolvedValue([
      earnPost({ accountId: "a1", views: 3000 }),
    ]);
    const out = await aggregateMemberEarnings(["A"]);
    // Marginal tier: (3000 − 1000) views × $2 / 1000 = $4 — was $0 before the
    // paying-campaign filter learned about cpmTiers/viewBonuses.
    expect(out.get("A")).toBe(4);
  });

  it("short-circuits (no PlatformPost query) when the members have no campaigns at all", async () => {
    mocks.prisma.campaign.findMany.mockResolvedValue([]);
    const out = await aggregateMemberEarnings(["A"]);
    expect(out.size).toBe(0);
    expect(mocks.prisma.platformPost.findMany).not.toHaveBeenCalled();
  });

  it("pulls ALL posts on the accounts — currently-connected — with NO snapshot filter and NO exclusion pre-filter", async () => {
    mocks.prisma.campaign.findMany.mockResolvedValue([
      earnCampaign({ userId: "A", accountIds: ["a1"], pay: 10 }),
    ]);
    mocks.prisma.platformPost.findMany.mockResolvedValue([]);
    await aggregateMemberEarnings(["A"]);
    const call = mocks.prisma.platformPost.findMany.mock.calls[0][0];
    const where = call.where;
    expect(where.connectedAccountId.in).toEqual(["a1"]);
    expect(where.connectedAccount.disconnectedAt).toBeNull();
    // C5 — exclusion is composed at the GROUP level inside
    // calcSnapshotDashboardEarnings, exactly like /api/finances and the pay
    // cycle. Pre-filtering it here let a PARTIALLY flagged cross-platform group
    // pay full price on this surface while the ledger paid $0.
    expect(where.excludeFromEarnings).toBeUndefined();
    expect(where.markedIrrelevantAt).toBeUndefined();
    expect(call.select.excludeFromEarnings).toBe(true);
    expect(call.select.markedIrrelevantAt).toBe(true);
    // VIDEO-only filter mirrors the creator dashboard so a non-video row never
    // accrues pay (Codex overcount fix) — the two totals reconcile.
    expect(where.mediaType).toEqual({ in: ["VIDEO", "REELS", "REEL"] });
    // The OLD snapshot-only gate must be GONE — that was the undercount bug.
    expect(where.paymentPerVideoSnapshot).toBeUndefined();
  });

  it("C5: an excluded post still contributes $0 now that the query no longer drops it", async () => {
    mocks.prisma.campaign.findMany.mockResolvedValue([
      earnCampaign({ userId: "A", accountIds: ["a1"], pay: 10 }),
    ]);
    mocks.prisma.platformPost.findMany.mockResolvedValue([
      { ...earnPost({ accountId: "a1", views: 5000 }), excludeFromEarnings: true },
    ]);
    expect((await aggregateMemberEarnings(["A"])).get("A") ?? 0).toBe(0);
  });

  it("applies an explicit postedAt window to the earnings PlatformPost query", async () => {
    mocks.prisma.campaign.findMany.mockResolvedValue([
      earnCampaign({ userId: "A", accountIds: ["a1"], pay: 10 }),
    ]);
    mocks.prisma.platformPost.findMany.mockResolvedValue([]);
    const gte = new Date("2026-01-01T00:00:00Z");
    const lte = new Date("2026-01-31T23:59:59.999Z");
    await aggregateMemberEarnings(["A"], undefined, { gte, lte });
    const where = mocks.prisma.platformPost.findMany.mock.calls[0][0].where;
    expect(where.postedAt).toEqual({ gte, lte });
    expect(where.mediaType).toEqual({ in: ["VIDEO", "REELS", "REEL"] });
  });

  it("counts EVERY post at the current campaign rate (not just Ripple-posted / snapshot rows)", async () => {
    mocks.prisma.campaign.findMany.mockResolvedValue([
      earnCampaign({ userId: "A", accountIds: ["a1"], pay: 10 }),
    ]);
    // Three plain synced posts — none would have carried a pay snapshot before.
    mocks.prisma.platformPost.findMany.mockResolvedValue([
      earnPost({ accountId: "a1", views: 5000 }),
      earnPost({ accountId: "a1", views: 1200 }),
      earnPost({ accountId: "a1", views: 90 }),
    ]);
    const out = await aggregateMemberEarnings(["A"]);
    expect(out.get("A")).toBe(30); // 3 videos × $10
  });

  it("sums standalone videos per member across all their campaigns and coalesces null views to 0", async () => {
    mocks.prisma.campaign.findMany.mockResolvedValue([
      earnCampaign({ userId: "A", accountIds: ["a1"], pay: 25 }),
      earnCampaign({ userId: "B", accountIds: ["b1"], pay: 40 }),
    ]);
    mocks.prisma.platformPost.findMany.mockResolvedValue([
      earnPost({ accountId: "a1", views: 1000 }),
      earnPost({ accountId: "a1", views: null }), // null views → still base pay
      earnPost({ accountId: "b1", views: 500 }),
    ]);
    const out = await aggregateMemberEarnings(["A", "B"]);
    expect(out.get("A")).toBe(50);
    expect(out.get("B")).toBe(40);
  });

  it("pays a cross-platform UnifiedVideo ONCE, on the max-views post", async () => {
    mocks.prisma.campaign.findMany.mockResolvedValue([
      earnCampaign({ userId: "A", accountIds: ["a1"], pay: 30 }),
    ]);
    mocks.prisma.platformPost.findMany.mockResolvedValue([
      earnPost({ accountId: "a1", views: 1000, uvId: "uv1" }),
      earnPost({ accountId: "a1", views: 400, uvId: "uv1" }), // same video → not paid again
    ]);
    const out = await aggregateMemberEarnings(["A"]);
    expect(out.get("A")).toBe(30);
  });

  it("applies base-pay min-views gating", async () => {
    mocks.prisma.campaign.findMany.mockResolvedValue([
      earnCampaign({ userId: "A", accountIds: ["a1"], pay: 100, minViews: 100 }),
    ]);
    mocks.prisma.platformPost.findMany.mockResolvedValue([
      earnPost({ accountId: "a1", views: 50 }), // below floor → 0
      earnPost({ accountId: "a1", views: 150 }), // above floor → 100
    ]);
    const out = await aggregateMemberEarnings(["A"]);
    expect(out.get("A")).toBe(100);
  });

  it("stacks an ADD bonus on top of base pay; REPLACE takes max(base, bonus)", async () => {
    // The schema's only modes are REPLACE | ADD (zod-enforced). The canonical
    // aggregate path (PR #280) branches on mode === "REPLACE" → max; the old
    // fixture's fake "MAX" label would silently hit the ADD branch.
    mocks.prisma.campaign.findMany.mockResolvedValue([
      earnCampaign({ userId: "A", accountIds: ["a1"], pay: 50, bonuses: [{ views: 1000, bonus: 30 }], mode: "ADD" }),
      earnCampaign({ userId: "B", accountIds: ["b1"], pay: 50, bonuses: [{ views: 1000, bonus: 30 }], mode: "REPLACE" }),
    ]);
    mocks.prisma.platformPost.findMany.mockResolvedValue([
      earnPost({ accountId: "a1", views: 2000 }), // 50 + 30 = 80
      earnPost({ accountId: "b1", views: 2000 }), // max(50, 30) = 50
    ]);
    const out = await aggregateMemberEarnings(["A", "B"]);
    expect(out.get("A")).toBe(80);
    expect(out.get("B")).toBe(50);
  });

  it("selects manualEarningsOverride on the PlatformPost query", async () => {
    mocks.prisma.campaign.findMany.mockResolvedValue([
      earnCampaign({ userId: "A", accountIds: ["a1"], pay: 10 }),
    ]);
    mocks.prisma.platformPost.findMany.mockResolvedValue([]);
    await aggregateMemberEarnings(["A"]);
    const select = mocks.prisma.platformPost.findMany.mock.calls[0][0].select;
    expect(select.manualEarningsOverride).toBe(true);
  });

  it("applies a standalone manual override OVERRIDE-FIRST (bypassing base/min/bonus)", async () => {
    mocks.prisma.campaign.findMany.mockResolvedValue([
      earnCampaign({ userId: "A", accountIds: ["a1"], pay: 10, minViews: 100 }),
    ]);
    mocks.prisma.platformPost.findMany.mockResolvedValue([
      // Below the min-views floor (would be $0 base) but overridden to $99.
      earnPost({ accountId: "a1", views: 5, override: 99 }),
      // Plain post → $10 base rate.
      earnPost({ accountId: "a1", views: 200 }),
    ]);
    const out = await aggregateMemberEarnings(["A"]);
    expect(out.get("A")).toBe(109);
  });

  it("pays an overridden cross-platform UnifiedVideo its override ONCE", async () => {
    mocks.prisma.campaign.findMany.mockResolvedValue([
      earnCampaign({ userId: "A", accountIds: ["a1"], pay: 10 }),
    ]);
    mocks.prisma.platformPost.findMany.mockResolvedValue([
      // Override on ANY of the group's rows wins; the group pays it once.
      earnPost({ accountId: "a1", views: 1000, uvId: "uv1", override: 77 }),
      earnPost({ accountId: "a1", views: 400, uvId: "uv1" }),
    ]);
    const out = await aggregateMemberEarnings(["A"]);
    expect(out.get("A")).toBe(77);
  });
});

// ── rankLeaderboard — leader-only earnings join ─────────────────────────────

/** A money-free member row for ranking tests. */
function memberRow(opts: {
  creatorId: string;
  name?: string | null;
  totalViews?: number;
  videoCount?: number;
}): CommunityMemberRow {
  return {
    creatorId: opts.creatorId,
    name: opts.name ?? `Member ${opts.creatorId}`,
    image: null,
    totalViews: opts.totalViews ?? 0,
    videoCount: opts.videoCount ?? 0,
    brandCount: 0,
    brands: [],
    campaigns: [],
    campaignCount: 0,
  };
}

describe("rankLeaderboard · leader-only earnings", () => {
  it("WITHOUT a map: entries carry NO totalEarnings key at all (member-facing pin)", () => {
    const out = rankLeaderboard([
      memberRow({ creatorId: "A", totalViews: 100 }),
      memberRow({ creatorId: "B", totalViews: 50 }),
    ]);
    expect(out).toHaveLength(2);
    for (const entry of out) {
      // Not even `totalEarnings: undefined` — the KEY must be absent so a
      // member-facing JSON payload can never include money.
      expect("totalEarnings" in entry).toBe(false);
    }
    expect(JSON.stringify(out)).not.toContain("totalEarnings");
  });

  it("WITH a map: each entry gets its member's earnings, missing members default to 0", () => {
    const out = rankLeaderboard(
      [
        memberRow({ creatorId: "A", totalViews: 100 }),
        memberRow({ creatorId: "B", totalViews: 50 }),
      ],
      new Map([["A", 123.45]]),
    );
    expect(out[0]).toMatchObject({ creatorId: "A", totalEarnings: 123.45 });
    expect(out[1]).toMatchObject({ creatorId: "B", totalEarnings: 0 });
  });

  it("the earnings join never changes the ranking (views desc, videos tiebreak, name tiebreak)", () => {
    const rows = [
      memberRow({ creatorId: "low", name: "Zed", totalViews: 10 }),
      memberRow({ creatorId: "hi", name: "Abe", totalViews: 100 }),
      memberRow({ creatorId: "mid-b", name: "Bea", totalViews: 50, videoCount: 1 }),
      memberRow({ creatorId: "mid-a", name: "Cal", totalViews: 50, videoCount: 2 }),
    ];
    // The low-views member out-earns everyone — rank stays views-first.
    const out = rankLeaderboard(rows, new Map([["low", 9999]]));
    expect(out.map((e) => e.creatorId)).toEqual(["hi", "mid-a", "mid-b", "low"]);
    expect(out.map((e) => e.rank)).toEqual([1, 2, 3, 4]);
  });
});
