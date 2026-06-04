/**
 * Tests for pay cycle calculation logic in lib/pay-cycle-service.ts.
 * Mocks Prisma to isolate the business logic.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

// ── Mock Prisma ────────────────────────────────────────────────────────────
const mockPrisma = vi.hoisted(() => ({
  payCycle: {
    findUnique: vi.fn(),
    update: vi.fn(),
    create: vi.fn(),
  },
  payCycleEntry: {
    upsert: vi.fn(),
    // Added by the 2026-05-21 audit pass: stale-entry deletion (P0-3/P1-9)
    // and totalAmount recomputed from the persisted set (P1-9).
    deleteMany: vi.fn(),
    aggregate: vi.fn(),
  },
  scheduledPost: {
    findMany: vi.fn(),
  },
  platformPost: {
    findMany: vi.fn(),
  },
}));

vi.mock("@/lib/prisma", () => ({
  prisma: mockPrisma,
}));

import { calculatePayCycleEntries } from "@/lib/pay-cycle-service";
import { Prisma } from "@prisma/client";

// ── Helpers ────────────────────────────────────────────────────────────────

/**
 * Money columns are Prisma.Decimal (audit P1-8). calculatePayCycleEntries
 * writes Decimal values into PayCycleEntry — `money()` collapses a Decimal
 * (or a plain number, for robustness) to a JS number for assertions.
 */
function money(value: unknown): number {
  if (value instanceof Prisma.Decimal) return value.toNumber();
  if (typeof value === "number") return value;
  throw new Error(`Expected a Decimal or number, got ${typeof value}`);
}

function makeCampaign(overrides: Record<string, unknown> = {}) {
  return {
    paymentPerVideo: 25,
    basePayMinViews: 0,
    viewBonuses: null,
    viewBonusMode: null,
    ...overrides,
  };
}

function makePayCycle(campaign: Record<string, unknown>, overrides: Record<string, unknown> = {}) {
  return {
    id: "pc-1",
    campaignId: "camp-1",
    periodStart: new Date("2026-01-01"),
    periodEnd: new Date("2026-01-07"),
    campaign,
    ...overrides,
  };
}

/**
 * Creates a minimal ScheduledPost fixture that will NOT trigger
 * prisma.platformPost.findMany — targets have platformPostId: null,
 * so the service's `t.platformPostId !== null` filter excludes them.
 */
// Each fixture gets a unique id — production ScheduledPosts always carry one
// (the service query uses `include`, returning all scalars), and the pay-cycle
// groups unmatched posts by `post.id`, so distinct posts must have distinct ids.
let _postIdSeq = 0;
function nextPostId(): string {
  _postIdSeq += 1;
  return `sp-${_postIdSeq}`;
}

function makePost(
  userId: string,
  viewCounts: (number | null)[],
  id: string = nextPostId(),
) {
  return {
    id,
    userId,
    targets: viewCounts.map((v) => ({
      viewCount: v,
      platformPostId: null,
      connectedAccountId: "acct-1",
    })),
  };
}

/**
 * Creates a ScheduledPost fixture whose targets have real platformPostId
 * and connectedAccountId values, so they trigger the platformPost.findMany
 * call. Use when you want to test snapshot behaviour.
 */
function makePostWithPlatform(
  userId: string,
  viewCounts: (number | null)[],
  connectedAccountId = "acct-snap",
  platformPostIdPrefix = "pp",
  id: string = nextPostId(),
) {
  return {
    id,
    userId,
    targets: viewCounts.map((v, i) => ({
      viewCount: v,
      platformPostId: `${platformPostIdPrefix}-${i}`,
      connectedAccountId,
    })),
  };
}

// ── Tests ──────────────────────────────────────────────────────────────────

describe("calculatePayCycleEntries", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    // Record every upserted entry so the aggregate mock can sum the same
    // totalPay values the production code persists (audit P1-9: totalAmount
    // is now recomputed from the PERSISTED entry set, not an in-memory
    // accumulator). totalPay values are Prisma.Decimal (audit P1-8) — the
    // aggregate sums them with Decimal arithmetic, mirroring Postgres SUM().
    const upsertedTotals = new Map<string, Prisma.Decimal>();
    mockPrisma.payCycleEntry.upsert.mockImplementation(
      async (args: { create?: { creatorId?: string; totalPay?: unknown } }) => {
        const c = args.create;
        if (c?.creatorId !== undefined) {
          upsertedTotals.set(c.creatorId, new Prisma.Decimal(money(c.totalPay ?? 0)));
        }
        return {};
      },
    );
    mockPrisma.payCycleEntry.deleteMany.mockResolvedValue({ count: 0 });
    mockPrisma.payCycleEntry.aggregate.mockImplementation(async () => {
      let sum = new Prisma.Decimal(0);
      for (const v of upsertedTotals.values()) sum = sum.plus(v);
      return { _sum: { totalPay: sum } };
    });
    mockPrisma.payCycle.update.mockResolvedValue({});
    // Default: no platform-post snapshot rows (falls back to campaign rate)
    mockPrisma.platformPost.findMany.mockResolvedValue([]);
  });

  it("throws when pay cycle is not found", async () => {
    mockPrisma.payCycle.findUnique.mockResolvedValue(null);

    await expect(calculatePayCycleEntries("nonexistent")).rejects.toThrow(
      "Pay cycle not found"
    );
  });

  it("handles zero videos — no entries created, totalAmount = 0", async () => {
    const campaign = makeCampaign();
    mockPrisma.payCycle.findUnique.mockResolvedValue(makePayCycle(campaign));
    mockPrisma.scheduledPost.findMany.mockResolvedValue([]);

    await calculatePayCycleEntries("pc-1");

    expect(mockPrisma.payCycleEntry.upsert).not.toHaveBeenCalled();
    // totalAmount is written as a Prisma.Decimal (audit P1-8).
    const updateArg = mockPrisma.payCycle.update.mock.calls[0][0];
    expect(money(updateArg.data.totalAmount)).toBe(0);
  });

  it("calculates base pay only when no view bonuses configured", async () => {
    const campaign = makeCampaign({ paymentPerVideo: 50 });
    mockPrisma.payCycle.findUnique.mockResolvedValue(makePayCycle(campaign));
    mockPrisma.scheduledPost.findMany.mockResolvedValue([
      makePost("creator-1", [100]),
      makePost("creator-1", [200]),
    ]);

    await calculatePayCycleEntries("pc-1");

    expect(mockPrisma.payCycleEntry.upsert).toHaveBeenCalledOnce();
    const upsertCall = mockPrisma.payCycleEntry.upsert.mock.calls[0][0];
    expect(money(upsertCall.create.basePay)).toBe(100); // 50 * 2 videos
    expect(money(upsertCall.create.bonusPay)).toBe(0);
    expect(money(upsertCall.create.totalPay)).toBe(100);
    expect(upsertCall.create.videoCount).toBe(2);
    expect(upsertCall.create.totalViews).toBe(300);
  });

  it("uses view bonus REPLACE mode — max(basePay, bonus)", async () => {
    const campaign = makeCampaign({
      paymentPerVideo: 25,
      viewBonuses: [
        { views: 1000, bonus: 50 },
        { views: 5000, bonus: 200 },
      ],
      viewBonusMode: "REPLACE",
    });
    mockPrisma.payCycle.findUnique.mockResolvedValue(makePayCycle(campaign));
    // 1 video with 6000 views total
    mockPrisma.scheduledPost.findMany.mockResolvedValue([
      makePost("creator-1", [6000]),
    ]);

    await calculatePayCycleEntries("pc-1");

    const upsertCall = mockPrisma.payCycleEntry.upsert.mock.calls[0][0];
    // basePay = 25 * 1 = 25, bonusPay = 200 (5000 tier), REPLACE → max(25, 200) = 200
    expect(money(upsertCall.create.basePay)).toBe(25);
    expect(money(upsertCall.create.bonusPay)).toBe(200);
    expect(money(upsertCall.create.totalPay)).toBe(200);
  });

  it("REPLACE mode — basePay wins when higher than bonus", async () => {
    const campaign = makeCampaign({
      paymentPerVideo: 100,
      viewBonuses: [{ views: 500, bonus: 30 }],
      viewBonusMode: "REPLACE",
    });
    mockPrisma.payCycle.findUnique.mockResolvedValue(makePayCycle(campaign));
    mockPrisma.scheduledPost.findMany.mockResolvedValue([
      makePost("creator-1", [1000]),
      makePost("creator-1", [500]),
    ]);

    await calculatePayCycleEntries("pc-1");

    const upsertCall = mockPrisma.payCycleEntry.upsert.mock.calls[0][0];
    // basePay = 100 * 2 = 200, bonusPay = 30 (500 tier), max(200, 30) = 200
    expect(money(upsertCall.create.totalPay)).toBe(200);
  });

  it("uses view bonus ADD mode — basePay + bonus", async () => {
    const campaign = makeCampaign({
      paymentPerVideo: 25,
      viewBonuses: [
        { views: 1000, bonus: 50 },
        { views: 5000, bonus: 200 },
      ],
      viewBonusMode: "ADD",
    });
    mockPrisma.payCycle.findUnique.mockResolvedValue(makePayCycle(campaign));
    mockPrisma.scheduledPost.findMany.mockResolvedValue([
      makePost("creator-1", [6000]),
    ]);

    await calculatePayCycleEntries("pc-1");

    const upsertCall = mockPrisma.payCycleEntry.upsert.mock.calls[0][0];
    // basePay = 25, bonusPay = 200, ADD → 25 + 200 = 225
    expect(money(upsertCall.create.basePay)).toBe(25);
    expect(money(upsertCall.create.bonusPay)).toBe(200);
    expect(money(upsertCall.create.totalPay)).toBe(225);
  });

  it("videos below basePayMinViews do not earn base pay", async () => {
    const campaign = makeCampaign({
      paymentPerVideo: 50,
      basePayMinViews: 500,
    });
    mockPrisma.payCycle.findUnique.mockResolvedValue(makePayCycle(campaign));
    mockPrisma.scheduledPost.findMany.mockResolvedValue([
      makePost("creator-1", [100]), // below threshold
      makePost("creator-1", [600]), // above threshold
    ]);

    await calculatePayCycleEntries("pc-1");

    const upsertCall = mockPrisma.payCycleEntry.upsert.mock.calls[0][0];
    // Only 1 qualified video earns base pay
    expect(money(upsertCall.create.basePay)).toBe(50); // 50 * 1 qualified
    expect(upsertCall.create.videoCount).toBe(2); // total still 2
    expect(upsertCall.create.totalViews).toBe(700); // 100 + 600
  });

  it("handles multiple creators in one cycle", async () => {
    const campaign = makeCampaign({ paymentPerVideo: 30 });
    mockPrisma.payCycle.findUnique.mockResolvedValue(makePayCycle(campaign));
    mockPrisma.scheduledPost.findMany.mockResolvedValue([
      makePost("creator-1", [500]),
      makePost("creator-1", [300]),
      makePost("creator-2", [1000]),
    ]);

    await calculatePayCycleEntries("pc-1");

    expect(mockPrisma.payCycleEntry.upsert).toHaveBeenCalledTimes(2);

    // Find calls by creatorId
    const calls = mockPrisma.payCycleEntry.upsert.mock.calls;
    const c1 = calls.find(
      (c: Record<string, unknown>[]) =>
        (c[0] as { create: { creatorId: string } }).create.creatorId === "creator-1"
    )![0] as { create: { basePay: number; totalViews: number; videoCount: number } };
    const c2 = calls.find(
      (c: Record<string, unknown>[]) =>
        (c[0] as { create: { creatorId: string } }).create.creatorId === "creator-2"
    )![0] as { create: { basePay: number; totalViews: number; videoCount: number } };

    expect(money(c1.create.basePay)).toBe(60); // 30 * 2
    expect(c1.create.totalViews).toBe(800);
    expect(money(c2.create.basePay)).toBe(30); // 30 * 1
    expect(c2.create.totalViews).toBe(1000);

    // totalAmount = 60 + 30 = 90 (written as a Prisma.Decimal, audit P1-8)
    const updateArg = mockPrisma.payCycle.update.mock.calls[0][0];
    expect(money(updateArg.data.totalAmount)).toBe(90);
  });

  it("selects highest matching bonus tier (sorted desc, first match wins)", async () => {
    const campaign = makeCampaign({
      paymentPerVideo: 10,
      viewBonuses: [
        { views: 100, bonus: 20 },
        { views: 1000, bonus: 50 },
        { views: 10000, bonus: 200 },
      ],
      viewBonusMode: "ADD",
    });
    mockPrisma.payCycle.findUnique.mockResolvedValue(makePayCycle(campaign));
    // Total views = 5000: qualifies for 1000 tier but not 10000
    mockPrisma.scheduledPost.findMany.mockResolvedValue([
      makePost("creator-1", [3000]),
      makePost("creator-1", [2000]),
    ]);

    await calculatePayCycleEntries("pc-1");

    const upsertCall = mockPrisma.payCycleEntry.upsert.mock.calls[0][0];
    expect(money(upsertCall.create.bonusPay)).toBe(50); // 1000 tier, not 100 tier
  });

  it("handles unsorted bonus tiers correctly", async () => {
    const campaign = makeCampaign({
      paymentPerVideo: 10,
      viewBonuses: [
        { views: 10000, bonus: 200 },
        { views: 100, bonus: 20 },
        { views: 1000, bonus: 50 },
      ],
      viewBonusMode: "ADD",
    });
    mockPrisma.payCycle.findUnique.mockResolvedValue(makePayCycle(campaign));
    mockPrisma.scheduledPost.findMany.mockResolvedValue([
      makePost("creator-1", [5000]),
    ]);

    await calculatePayCycleEntries("pc-1");

    const upsertCall = mockPrisma.payCycleEntry.upsert.mock.calls[0][0];
    // Should still pick 1000 tier (sorted internally)
    expect(money(upsertCall.create.bonusPay)).toBe(50);
  });

  it("no bonus when views below all tiers", async () => {
    const campaign = makeCampaign({
      paymentPerVideo: 10,
      viewBonuses: [
        { views: 1000, bonus: 50 },
        { views: 5000, bonus: 100 },
      ],
      viewBonusMode: "ADD",
    });
    mockPrisma.payCycle.findUnique.mockResolvedValue(makePayCycle(campaign));
    mockPrisma.scheduledPost.findMany.mockResolvedValue([
      makePost("creator-1", [500]),
    ]);

    await calculatePayCycleEntries("pc-1");

    const upsertCall = mockPrisma.payCycleEntry.upsert.mock.calls[0][0];
    expect(money(upsertCall.create.bonusPay)).toBe(0);
    expect(money(upsertCall.create.totalPay)).toBe(10);
  });

  it("counts a post's targets as ONE video at its best-platform views (max, not sum)", async () => {
    const campaign = makeCampaign({ paymentPerVideo: 20 });
    mockPrisma.payCycle.findUnique.mockResolvedValue(makePayCycle(campaign));
    // Single post (one video) cross-posted to three platforms. The targets are
    // the SAME video on different platforms, so it's one video paid once on the
    // most-viewed platform — never the sum of the platforms' views.
    mockPrisma.scheduledPost.findMany.mockResolvedValue([
      {
        id: "sp-agg",
        userId: "creator-1",
        targets: [
          { viewCount: 300, platformPostId: null, connectedAccountId: "acct-1" },
          { viewCount: 200, platformPostId: null, connectedAccountId: "acct-1" },
          { viewCount: null, platformPostId: null, connectedAccountId: "acct-1" },
        ],
      },
    ]);

    await calculatePayCycleEntries("pc-1");

    const upsertCall = mockPrisma.payCycleEntry.upsert.mock.calls[0][0];
    expect(upsertCall.create.videoCount).toBe(1); // one video, not three
    expect(upsertCall.create.totalViews).toBe(300); // max(300,200,0), not 500
    expect(money(upsertCall.create.basePay)).toBe(20); // base pay charged ONCE
  });

  it("cross-platform matched video pays ONCE on its best platform (regression: payments stacking)", async () => {
    // The reported bug: a video posted to Instagram AND TikTok with ~1k views
    // each was counted as TWO payments and tier-matched on the SUMMED views.
    // The cross-platform matcher links both PlatformPosts under one
    // unifiedVideoId, so it must be ONE video paid on the most-viewed platform.
    const campaign = makeCampaign({
      paymentPerVideo: 20,
      viewBonuses: [{ views: 2000, bonus: 50 }], // only triggers if views SUM
      viewBonusMode: "ADD",
    });
    mockPrisma.payCycle.findUnique.mockResolvedValue(makePayCycle(campaign));

    // Two separate ScheduledPosts (IG + TikTok) for the same underlying video.
    mockPrisma.scheduledPost.findMany.mockResolvedValue([
      makePostWithPlatform("creator-1", [1000], "acct-ig", "ig", "sp-ig"),
      makePostWithPlatform("creator-1", [1200], "acct-tt", "tt", "sp-tt"),
    ]);

    // Both platform rows share unifiedVideoId "uv-1" → same video.
    mockPrisma.platformPost.findMany.mockResolvedValue([
      {
        connectedAccountId: "acct-ig",
        platformPostId: "ig-0",
        paymentPerVideoSnapshot: null,
        basePayMinViewsSnapshot: 0,
        viewBonusesSnapshot: null,
        viewBonusModeSnapshot: "REPLACE",
        manualEarningsOverride: null,
        unifiedVideoLink: { unifiedVideoId: "uv-1" },
      },
      {
        connectedAccountId: "acct-tt",
        platformPostId: "tt-0",
        paymentPerVideoSnapshot: null,
        basePayMinViewsSnapshot: 0,
        viewBonusesSnapshot: null,
        viewBonusModeSnapshot: "REPLACE",
        manualEarningsOverride: null,
        unifiedVideoLink: { unifiedVideoId: "uv-1" },
      },
    ]);

    await calculatePayCycleEntries("pc-1");

    expect(mockPrisma.payCycleEntry.upsert).toHaveBeenCalledOnce();
    const upsertCall = mockPrisma.payCycleEntry.upsert.mock.calls[0][0];
    expect(upsertCall.create.videoCount).toBe(1); // ONE video, not two
    expect(upsertCall.create.totalViews).toBe(1200); // best platform, not 2200
    expect(money(upsertCall.create.basePay)).toBe(20); // base paid once, not 40
    expect(money(upsertCall.create.bonusPay)).toBe(0); // 1200 < 2000 → no tier
    expect(money(upsertCall.create.totalPay)).toBe(20); // not 90 (40 + 50)
  });

  // ── NEW: snapshot tests ────────────────────────────────────────────────────

  it("uses PlatformPost snapshot rate instead of current campaign rate", async () => {
    // Campaign currently pays $10, but the post was snapshotted at $5
    const campaign = makeCampaign({ paymentPerVideo: 10, viewBonuses: null, viewBonusMode: null });
    mockPrisma.payCycle.findUnique.mockResolvedValue(makePayCycle(campaign));

    // Post has a platformPostId, so it will look up the snapshot
    mockPrisma.scheduledPost.findMany.mockResolvedValue([
      makePostWithPlatform("creator-1", [1000], "acct-snap", "pp-snap"),
    ]);

    // Snapshot says $5 — different from the campaign's current $10
    mockPrisma.platformPost.findMany.mockResolvedValue([
      {
        connectedAccountId: "acct-snap",
        platformPostId: "pp-snap-0",
        paymentPerVideoSnapshot: 5,
        basePayMinViewsSnapshot: 0,
        viewBonusesSnapshot: null,
        viewBonusModeSnapshot: "REPLACE",
        manualEarningsOverride: null,
      },
    ]);

    await calculatePayCycleEntries("pc-1");

    const upsertCall = mockPrisma.payCycleEntry.upsert.mock.calls[0][0];
    // Should use snapshot $5, not campaign $10
    expect(money(upsertCall.create.basePay)).toBe(5);
    expect(money(upsertCall.create.totalPay)).toBe(5);
  });

  it("snapshot with view bonuses overrides current campaign bonus tiers", async () => {
    // Campaign currently has no bonuses
    const campaign = makeCampaign({
      paymentPerVideo: 20,
      viewBonuses: null,
      viewBonusMode: null,
    });
    mockPrisma.payCycle.findUnique.mockResolvedValue(makePayCycle(campaign));

    mockPrisma.scheduledPost.findMany.mockResolvedValue([
      makePostWithPlatform("creator-1", [6000], "acct-snap", "bonus-snap"),
    ]);

    // Snapshot has bonuses: [{views:5000, bonus:100}] with ADD mode
    mockPrisma.platformPost.findMany.mockResolvedValue([
      {
        connectedAccountId: "acct-snap",
        platformPostId: "bonus-snap-0",
        paymentPerVideoSnapshot: 20,
        basePayMinViewsSnapshot: 0,
        viewBonusesSnapshot: [{ views: 5000, bonus: 100 }],
        viewBonusModeSnapshot: "ADD",
        manualEarningsOverride: null,
      },
    ]);

    await calculatePayCycleEntries("pc-1");

    const upsertCall = mockPrisma.payCycleEntry.upsert.mock.calls[0][0];
    // basePay = 20, bonus = 100 (5000 tier), ADD → 20 + 100 = 120
    expect(money(upsertCall.create.basePay)).toBe(20);
    expect(money(upsertCall.create.bonusPay)).toBe(100);
    expect(money(upsertCall.create.totalPay)).toBe(120);
  });

  it("manualEarningsOverride on a post bypasses base+bonus calc for that post", async () => {
    // Campaign rate is $10, but one post has a manual override of $99
    const campaign = makeCampaign({ paymentPerVideo: 10, viewBonuses: null, viewBonusMode: null });
    mockPrisma.payCycle.findUnique.mockResolvedValue(makePayCycle(campaign));

    // Two posts: one with override, one without
    mockPrisma.scheduledPost.findMany.mockResolvedValue([
      makePostWithPlatform("creator-1", [500], "acct-1", "post-override"),
      makePost("creator-1", [300]),
    ]);

    // The first post has a $99 manual override
    mockPrisma.platformPost.findMany.mockResolvedValue([
      {
        connectedAccountId: "acct-1",
        platformPostId: "post-override-0",
        paymentPerVideoSnapshot: null,
        basePayMinViewsSnapshot: 0,
        viewBonusesSnapshot: null,
        viewBonusModeSnapshot: "REPLACE",
        manualEarningsOverride: 99,
      },
    ]);

    await calculatePayCycleEntries("pc-1");

    const upsertCall = mockPrisma.payCycleEntry.upsert.mock.calls[0][0];
    // Override post: $99 (bypasses base pay calc)
    // Regular post: $10 (campaign rate, no snapshot — falls back)
    // basePay in upsert = calcBasePay + overrideSum = 10 + 99 = 109
    // totalPay = calcTotalPay + overrideSum = 10 + 99 = 109
    expect(money(upsertCall.create.totalPay)).toBe(109);
  });

  it("manualEarningsOverride of null clears override — post uses rate calc", async () => {
    const campaign = makeCampaign({ paymentPerVideo: 15 });
    mockPrisma.payCycle.findUnique.mockResolvedValue(makePayCycle(campaign));

    mockPrisma.scheduledPost.findMany.mockResolvedValue([
      makePostWithPlatform("creator-1", [800], "acct-1", "post-clear"),
    ]);

    mockPrisma.platformPost.findMany.mockResolvedValue([
      {
        connectedAccountId: "acct-1",
        platformPostId: "post-clear-0",
        paymentPerVideoSnapshot: 15,
        basePayMinViewsSnapshot: 0,
        viewBonusesSnapshot: null,
        viewBonusModeSnapshot: "REPLACE",
        manualEarningsOverride: null, // explicitly null — no override
      },
    ]);

    await calculatePayCycleEntries("pc-1");

    const upsertCall = mockPrisma.payCycleEntry.upsert.mock.calls[0][0];
    // No override — uses snapshot rate $15
    expect(money(upsertCall.create.totalPay)).toBe(15);
  });
});
