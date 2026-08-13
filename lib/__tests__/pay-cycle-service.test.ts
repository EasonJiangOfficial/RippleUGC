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
  // Durable pay claims (owner ruling 2026-08-13): the shared video-group
  // resolver reads this table to exclude already-paid identities, and the
  // close writes it. Empty = nothing claimed yet, the pre-claim behaviour
  // these tests were written against.
  payCycleVideoClaim: {
    findMany: vi.fn(async () => []),
    createMany: vi.fn(async () => ({ count: 0 })),
  },
  platformPost: {
    findMany: vi.fn(),
  },
}));

vi.mock("@/lib/prisma", () => ({
  prisma: mockPrisma,
}));

import {
  calculateLivePayCycleOwedEntries,
  calculatePayCycleEntries,
  computePreviewPayCycleEntries,
} from "@/lib/pay-cycle-service";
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

// The close now reads `prisma.platformPost.findMany` ONLY (the shared eligible-
// posts selector), never `scheduledPost`. Seeds are PlatformPost rows exactly
// as `selectEligiblePayCyclePosts` selects them — modeled on the canonical
// `ppRow` in pay-cycle-native-close-parity.test.ts.
const IN_WINDOW = new Date("2026-01-03T00:00:00.000Z");

let _ppSeq = 0;
function nextPpId(): string {
  _ppSeq += 1;
  return `pp-${_ppSeq}`;
}

/**
 * One PlatformPost row as the shared selector returns it. A null snapshot
 * (the default) falls the row back to the cycle campaign's current rate; two
 * rows sharing a `unifiedVideoId` collapse into ONE video paid on the
 * best-views platform. `connectedAccount.campaign` is null here so the math
 * falls back to the cycle's campaign rate.
 */
function makePlatformPost(
  userId: string,
  viewCount: number,
  opts: {
    id?: string;
    platform?: string;
    postedAt?: Date;
    excludeFromEarnings?: boolean;
    markedIrrelevantAt?: Date | null;
    manualEarningsOverride?: number | string | Prisma.Decimal | null;
    overrideSource?: string | null;
    unifiedVideoId?: string | null;
    // The parent ScheduledPost id (via PostTarget) — drives the `s:` canonical
    // pay identity so the unlinked cross-platform rows of ONE scheduled post
    // collapse to one paid video. Null (default) → standalone `p:` identity.
    scheduledPostId?: string | null;
    paymentPerVideoSnapshot?: number | Prisma.Decimal | null;
    basePayMinViewsSnapshot?: number;
    viewBonusesSnapshot?: unknown;
    viewBonusModeSnapshot?: string;
    cpmRateSnapshot?: number | Prisma.Decimal | null;
    cpmViewUnitSnapshot?: number;
    cpmCapViewsSnapshot?: number | null;
    cpmTiersSnapshot?: unknown;
    cpmModeSnapshot?: string;
    cpmMinViewsSnapshot?: number | null;
    tierEvaluationModeSnapshot?: string;
    campaign?: Record<string, unknown> | null;
  } = {},
) {
  return {
    id: opts.id ?? nextPpId(),
    platform: opts.platform ?? "instagram",
    viewCount,
    mediaUrl: null,
    postedAt: opts.postedAt ?? IN_WINDOW,
    excludeFromEarnings: opts.excludeFromEarnings ?? false,
    markedIrrelevantAt: opts.markedIrrelevantAt ?? null,
    paymentPerVideoSnapshot: opts.paymentPerVideoSnapshot ?? null,
    basePayMinViewsSnapshot: opts.basePayMinViewsSnapshot ?? 0,
    viewBonusesSnapshot: opts.viewBonusesSnapshot ?? null,
    viewBonusModeSnapshot: opts.viewBonusModeSnapshot ?? "REPLACE",
    cpmRateSnapshot: opts.cpmRateSnapshot ?? null,
    cpmViewUnitSnapshot: opts.cpmViewUnitSnapshot ?? 1000,
    cpmCapViewsSnapshot: opts.cpmCapViewsSnapshot ?? null,
    cpmTiersSnapshot: opts.cpmTiersSnapshot ?? null,
    cpmModeSnapshot: opts.cpmModeSnapshot ?? "ADD",
    cpmMinViewsSnapshot: opts.cpmMinViewsSnapshot ?? null,
    tierEvaluationModeSnapshot: opts.tierEvaluationModeSnapshot ?? "PER_VIDEO",
    manualEarningsOverride:
      opts.manualEarningsOverride != null
        ? new Prisma.Decimal(opts.manualEarningsOverride)
        : null,
    overrideSource: opts.overrideSource ?? null,
    unifiedVideoLink: opts.unifiedVideoId
      ? { unifiedVideoId: opts.unifiedVideoId }
      : null,
    scheduledPostTarget: opts.scheduledPostId
      ? { scheduledPostId: opts.scheduledPostId }
      : null,
    connectedAccount: { userId, campaign: opts.campaign ?? null },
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
    mockPrisma.platformPost.findMany.mockResolvedValue([]);

    await calculatePayCycleEntries("pc-1");

    expect(mockPrisma.payCycleEntry.upsert).not.toHaveBeenCalled();
    // totalAmount is written as a Prisma.Decimal (audit P1-8).
    const updateArg = mockPrisma.payCycle.update.mock.calls[0][0];
    expect(money(updateArg.data.totalAmount)).toBe(0);
  });

  it("calculates base pay only when no view bonuses configured", async () => {
    const campaign = makeCampaign({ paymentPerVideo: 50 });
    mockPrisma.payCycle.findUnique.mockResolvedValue(makePayCycle(campaign));
    mockPrisma.platformPost.findMany.mockResolvedValue([
      makePlatformPost("creator-1", 100),
      makePlatformPost("creator-1", 200),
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
    mockPrisma.platformPost.findMany.mockResolvedValue([
      makePlatformPost("creator-1", 6000),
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
    mockPrisma.platformPost.findMany.mockResolvedValue([
      makePlatformPost("creator-1", 1000),
      makePlatformPost("creator-1", 500),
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
    mockPrisma.platformPost.findMany.mockResolvedValue([
      makePlatformPost("creator-1", 6000),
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
    mockPrisma.platformPost.findMany.mockResolvedValue([
      makePlatformPost("creator-1", 100), // below threshold
      makePlatformPost("creator-1", 600), // above threshold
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
    mockPrisma.platformPost.findMany.mockResolvedValue([
      makePlatformPost("creator-1", 500),
      makePlatformPost("creator-1", 300),
      makePlatformPost("creator-2", 1000),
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
    mockPrisma.platformPost.findMany.mockResolvedValue([
      makePlatformPost("creator-1", 3000),
      makePlatformPost("creator-1", 2000),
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
    mockPrisma.platformPost.findMany.mockResolvedValue([
      makePlatformPost("creator-1", 5000),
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
    mockPrisma.platformPost.findMany.mockResolvedValue([
      makePlatformPost("creator-1", 500),
    ]);

    await calculatePayCycleEntries("pc-1");

    const upsertCall = mockPrisma.payCycleEntry.upsert.mock.calls[0][0];
    expect(money(upsertCall.create.bonusPay)).toBe(0);
    expect(money(upsertCall.create.totalPay)).toBe(10);
  });

  it("counts a post's targets as ONE video at its best-platform views (max, not sum)", async () => {
    const campaign = makeCampaign({ paymentPerVideo: 20 });
    mockPrisma.payCycle.findUnique.mockResolvedValue(makePayCycle(campaign));
    // ORIGINAL PREMISE (fix round 2, restores HIGH-1 coverage): ONE ScheduledPost
    // cross-posted to three platforms. Each target minted its OWN PlatformPost,
    // and the async cross-platform matcher has NOT linked them yet — so they carry
    // NO unifiedVideoId. They must STILL collapse to ONE paid video via the `s:`
    // canonical identity (shared scheduledPostId), exactly as the pre-native-seam
    // close did by grouping on ScheduledPost.id — never three separate videos.
    // (Round 1 rewrote this to already-linked uv rows, which hid the HIGH-1
    // regression: the `s:${platformPost.id}` fallback paid each as its own video.)
    mockPrisma.platformPost.findMany.mockResolvedValue([
      makePlatformPost("creator-1", 300, { scheduledPostId: "sp-agg" }),
      makePlatformPost("creator-1", 200, { scheduledPostId: "sp-agg" }),
      makePlatformPost("creator-1", 0, { scheduledPostId: "sp-agg" }),
    ]);

    await calculatePayCycleEntries("pc-1");

    expect(mockPrisma.payCycleEntry.upsert).toHaveBeenCalledOnce();
    const upsertCall = mockPrisma.payCycleEntry.upsert.mock.calls[0][0];
    expect(upsertCall.create.videoCount).toBe(1); // one video, not three
    expect(upsertCall.create.totalViews).toBe(300); // max(300,200,0), not 500
    expect(money(upsertCall.create.basePay)).toBe(20); // base pay charged ONCE
    expect(money(upsertCall.create.totalPay)).toBe(20); // not 60 (3 × 20)
  });

  it("(fix round 2 test i) two same-ScheduledPost rows, no UnifiedVideoLink → ONE video, ONE base payment", async () => {
    const campaign = makeCampaign({ paymentPerVideo: 37, basePayMinViews: 0 });
    mockPrisma.payCycle.findUnique.mockResolvedValue(makePayCycle(campaign));
    // Two platform posts of ONE scheduled post, not yet linked by the matcher.
    // Genuinely true now via the `s:` identity (round 1 would have paid $74).
    mockPrisma.platformPost.findMany.mockResolvedValue([
      makePlatformPost("creator-1", 900, {
        platform: "instagram",
        scheduledPostId: "sp-twin",
      }),
      makePlatformPost("creator-1", 400, {
        platform: "tiktok",
        scheduledPostId: "sp-twin",
      }),
    ]);

    await calculatePayCycleEntries("pc-1");

    expect(mockPrisma.payCycleEntry.upsert).toHaveBeenCalledOnce();
    const upsertCall = mockPrisma.payCycleEntry.upsert.mock.calls[0][0];
    expect(upsertCall.create.videoCount).toBe(1);
    expect(upsertCall.create.totalViews).toBe(900); // best of the two
    expect(money(upsertCall.create.basePay)).toBe(37); // ONE base payment, exact
    expect(money(upsertCall.create.totalPay)).toBe(37); // never $74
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

    // Same underlying video on IG + TikTok, linked by the matcher (shared
    // unifiedVideoId "uv-1") → ONE video paid on the most-viewed platform.
    mockPrisma.platformPost.findMany.mockResolvedValue([
      makePlatformPost("creator-1", 1000, {
        platform: "instagram",
        unifiedVideoId: "uv-1",
      }),
      makePlatformPost("creator-1", 1200, {
        platform: "tiktok",
        unifiedVideoId: "uv-1",
      }),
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

    // Snapshot says $5 — different from the campaign's current $10
    mockPrisma.platformPost.findMany.mockResolvedValue([
      makePlatformPost("creator-1", 1000, { paymentPerVideoSnapshot: 5 }),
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

    // Snapshot has bonuses: [{views:5000, bonus:100}] with ADD mode
    mockPrisma.platformPost.findMany.mockResolvedValue([
      makePlatformPost("creator-1", 6000, {
        paymentPerVideoSnapshot: 20,
        viewBonusesSnapshot: [{ views: 5000, bonus: 100 }],
        viewBonusModeSnapshot: "ADD",
      }),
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

    // Two videos: one with a $99 manual override, one at the campaign rate.
    mockPrisma.platformPost.findMany.mockResolvedValue([
      makePlatformPost("creator-1", 500, { manualEarningsOverride: 99 }),
      makePlatformPost("creator-1", 300),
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

    mockPrisma.platformPost.findMany.mockResolvedValue([
      makePlatformPost("creator-1", 800, {
        paymentPerVideoSnapshot: 15,
        manualEarningsOverride: null, // explicitly null — no override
      }),
    ]);

    await calculatePayCycleEntries("pc-1");

    const upsertCall = mockPrisma.payCycleEntry.upsert.mock.calls[0][0];
    // No override — uses snapshot rate $15
    expect(money(upsertCall.create.totalPay)).toBe(15);
  });

  // ── NEW: excludeFromEarnings parity with /api/finances ─────────────────────

  it("excludeFromEarnings video earns $0 and its views are not paid (HIGH)", async () => {
    const campaign = makeCampaign({ paymentPerVideo: 50 });
    mockPrisma.payCycle.findUnique.mockResolvedValue(makePayCycle(campaign));
    // The single video is flagged excludeFromEarnings → finances shows $0.
    mockPrisma.platformPost.findMany.mockResolvedValue([
      makePlatformPost("creator-1", 1000, {
        excludeFromEarnings: true,
        paymentPerVideoSnapshot: 50,
      }),
    ]);

    await calculatePayCycleEntries("pc-1");

    const upsertCall = mockPrisma.payCycleEntry.upsert.mock.calls[0][0];
    // Excluded → skipped entirely: no videoCount, no views, no base pay.
    expect(upsertCall.create.videoCount).toBe(0);
    expect(upsertCall.create.totalViews).toBe(0);
    expect(money(upsertCall.create.basePay)).toBe(0);
    expect(money(upsertCall.create.totalPay)).toBe(0);
  });

  it("excluded video's views do not inflate another video's bonus tier (HIGH)", async () => {
    // A $0-base campaign with a single $100 bonus tier at 5000 aggregate views.
    const campaign = makeCampaign({
      paymentPerVideo: 0,
      viewBonuses: [{ views: 5000, bonus: 100 }],
      viewBonusMode: "ADD",
    });
    mockPrisma.payCycle.findUnique.mockResolvedValue(makePayCycle(campaign));
    // Two videos: a counted 3000-view video + an excluded 4000-view video.
    // If the excluded views counted, the 7000 aggregate would cross the 5000
    // tier and wrongly pay $100. They must NOT count → aggregate is 3000 → $0.
    mockPrisma.platformPost.findMany.mockResolvedValue([
      makePlatformPost("creator-1", 3000, {
        postedAt: new Date("2026-01-02"),
        paymentPerVideoSnapshot: 0,
        viewBonusesSnapshot: [{ views: 5000, bonus: 100 }],
        viewBonusModeSnapshot: "ADD",
      }),
      makePlatformPost("creator-1", 4000, {
        postedAt: new Date("2026-01-04"),
        excludeFromEarnings: true,
        paymentPerVideoSnapshot: 0,
        viewBonusesSnapshot: [{ views: 5000, bonus: 100 }],
        viewBonusModeSnapshot: "ADD",
      }),
    ]);

    await calculatePayCycleEntries("pc-1");

    const upsertCall = mockPrisma.payCycleEntry.upsert.mock.calls[0][0];
    expect(upsertCall.create.videoCount).toBe(1); // only the kept video
    expect(upsertCall.create.totalViews).toBe(3000); // excluded 4000 dropped
    expect(money(upsertCall.create.bonusPay)).toBe(0); // 3000 < 5000 tier
    expect(money(upsertCall.create.totalPay)).toBe(0);
  });

  it("an overridden BUT excluded video is not paid the override (MEDIUM)", async () => {
    const campaign = makeCampaign({ paymentPerVideo: 10 });
    mockPrisma.payCycle.findUnique.mockResolvedValue(makePayCycle(campaign));
    // Override of $99 but the video is also excludeFromEarnings → finances
    // reports $0, so pay-cycle must NOT add the override to the payout.
    mockPrisma.platformPost.findMany.mockResolvedValue([
      makePlatformPost("creator-1", 500, {
        excludeFromEarnings: true,
        manualEarningsOverride: 99,
      }),
    ]);

    await calculatePayCycleEntries("pc-1");

    const upsertCall = mockPrisma.payCycleEntry.upsert.mock.calls[0][0];
    expect(money(upsertCall.create.totalPay)).toBe(0);
    expect(upsertCall.create.videoCount).toBe(0);
  });

  // ── "Mark Irrelevant" (brand-side) — composes with excludeFromEarnings ────

  it("a marked-irrelevant video earns $0 and is dropped from the entry", async () => {
    const campaign = makeCampaign({ paymentPerVideo: 50 });
    mockPrisma.payCycle.findUnique.mockResolvedValue(makePayCycle(campaign));
    // NOT excludeFromEarnings — markedIrrelevantAt alone must zero the video
    // (the brand disowned it; stronger than the pay-only exclude flag).
    mockPrisma.platformPost.findMany.mockResolvedValue([
      makePlatformPost("creator-1", 1000, {
        markedIrrelevantAt: new Date("2026-01-05"),
        paymentPerVideoSnapshot: 50,
      }),
    ]);

    await calculatePayCycleEntries("pc-1");

    const upsertCall = mockPrisma.payCycleEntry.upsert.mock.calls[0][0];
    // Irrelevant → skipped entirely: no videoCount, no views, no pay.
    expect(upsertCall.create.videoCount).toBe(0);
    expect(upsertCall.create.totalViews).toBe(0);
    expect(money(upsertCall.create.basePay)).toBe(0);
    expect(money(upsertCall.create.totalPay)).toBe(0);
  });

  it("a marked-irrelevant video's views do not inflate the bonus aggregate", async () => {
    // Same shape as the excludeFromEarnings tier test: if the irrelevant
    // 4000 views counted, 3000+4000 would cross the 5000 tier and wrongly
    // pay the $100 bonus. They must not → aggregate is 3000 → $0.
    const campaign = makeCampaign({
      paymentPerVideo: 0,
      viewBonuses: [{ views: 5000, bonus: 100 }],
      viewBonusMode: "ADD",
    });
    mockPrisma.payCycle.findUnique.mockResolvedValue(makePayCycle(campaign));
    mockPrisma.platformPost.findMany.mockResolvedValue([
      makePlatformPost("creator-1", 3000, {
        postedAt: new Date("2026-01-02"),
        paymentPerVideoSnapshot: 0,
        viewBonusesSnapshot: [{ views: 5000, bonus: 100 }],
        viewBonusModeSnapshot: "ADD",
      }),
      makePlatformPost("creator-1", 4000, {
        postedAt: new Date("2026-01-04"),
        markedIrrelevantAt: new Date("2026-01-05"),
        paymentPerVideoSnapshot: 0,
        viewBonusesSnapshot: [{ views: 5000, bonus: 100 }],
        viewBonusModeSnapshot: "ADD",
      }),
    ]);

    await calculatePayCycleEntries("pc-1");

    const upsertCall = mockPrisma.payCycleEntry.upsert.mock.calls[0][0];
    expect(upsertCall.create.videoCount).toBe(1); // only the relevant video
    expect(upsertCall.create.totalViews).toBe(3000); // irrelevant 4000 dropped
    expect(money(upsertCall.create.bonusPay)).toBe(0); // 3000 < 5000 tier
    expect(money(upsertCall.create.totalPay)).toBe(0);
  });

  // ── NEW: deterministic bonus tier table (latest deal) ──────────────────────

  it("bonus tier table is taken from the chronologically-latest video, order-independent (HIGH)", async () => {
    // Two videos with DIFFERENT snapshot tiers (a mid-cycle deal change). The
    // later-posted video carries the new tier table ($300 at 5000). Aggregate
    // views = 6000. The bonus MUST come from the latest deal regardless of the
    // order the posts arrive from the DB (which has no orderBy).
    const campaign = makeCampaign({ paymentPerVideo: 0 });

    const oldRow = makePlatformPost("creator-1", 3000, {
      id: "pp-old",
      postedAt: new Date("2026-01-02"),
      paymentPerVideoSnapshot: 0,
      // Old deal: cheap bonus.
      viewBonusesSnapshot: [{ views: 5000, bonus: 50 }],
      viewBonusModeSnapshot: "ADD",
    });
    const newRow = makePlatformPost("creator-1", 3000, {
      id: "pp-new",
      postedAt: new Date("2026-01-05"), // posted later → the "latest deal"
      paymentPerVideoSnapshot: 0,
      // New deal: richer bonus.
      viewBonusesSnapshot: [{ views: 5000, bonus: 300 }],
      viewBonusModeSnapshot: "ADD",
    });

    async function runWithOrder(rows: unknown[]): Promise<number> {
      vi.clearAllMocks();
      const upsertedTotals = new Map<string, Prisma.Decimal>();
      let captured = 0;
      mockPrisma.payCycleEntry.upsert.mockImplementation(
        async (args: { create?: { creatorId?: string; totalPay?: unknown; bonusPay?: unknown } }) => {
          const c = args.create;
          if (c?.creatorId !== undefined) {
            upsertedTotals.set(c.creatorId, new Prisma.Decimal(money(c.totalPay ?? 0)));
            captured = money(c.bonusPay ?? 0);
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
      mockPrisma.payCycle.findUnique.mockResolvedValue(makePayCycle(campaign));
      mockPrisma.platformPost.findMany.mockResolvedValue(rows);
      await calculatePayCycleEntries("pc-1");
      return captured;
    }

    // Both orderings must produce the SAME bonus from the latest deal ($300).
    const bonusA = await runWithOrder([oldRow, newRow]);
    const bonusB = await runWithOrder([newRow, oldRow]);

    expect(bonusA).toBe(300);
    expect(bonusB).toBe(300);
    expect(bonusA).toBe(bonusB);
  });

  // ── NEW: PlatformPost.viewCount is the source of truth ─────────────────────

  it("pays on the fresh best-platform viewCount, not a stale competing sibling (PFM sync)", async () => {
    const campaign = makeCampaign({
      paymentPerVideo: 0,
      viewBonuses: [{ views: 5000, bonus: 80 }],
      viewBonusMode: "ADD",
    });
    mockPrisma.payCycle.findUnique.mockResolvedValue(makePayCycle(campaign));
    // COMPETING STALE VALUE (fix round 2, restores the gutted negative control):
    // ONE scheduled post cross-posted to two platforms (shared `s:` identity). The
    // fresh PFM-synced row carries the source-of-truth 6000 views; a STALE sibling
    // still reads 100. The pay must ride the BEST member (6000, crossing the 5000
    // tier) and count the video ONCE — never the stale 100 (bonus 0), never the
    // sum 6100, never two videos. Round 1 dropped the competing sibling, so a
    // best-selection or grouping regression could no longer be caught.
    mockPrisma.platformPost.findMany.mockResolvedValue([
      makePlatformPost("creator-1", 100, {
        id: "pp-stale",
        platform: "tiktok",
        scheduledPostId: "sp-pfm",
        paymentPerVideoSnapshot: 0,
        viewBonusesSnapshot: [{ views: 5000, bonus: 80 }],
        viewBonusModeSnapshot: "ADD",
      }),
      makePlatformPost("creator-1", 6000, {
        id: "pp-fresh",
        platform: "instagram",
        scheduledPostId: "sp-pfm",
        paymentPerVideoSnapshot: 0,
        viewBonusesSnapshot: [{ views: 5000, bonus: 80 }],
        viewBonusModeSnapshot: "ADD",
      }),
    ]);

    await calculatePayCycleEntries("pc-1");

    expect(mockPrisma.payCycleEntry.upsert).toHaveBeenCalledOnce();
    const upsertCall = mockPrisma.payCycleEntry.upsert.mock.calls[0][0];
    expect(upsertCall.create.videoCount).toBe(1); // ONE video, not two
    expect(upsertCall.create.totalViews).toBe(6000); // best member, not 100 or 6100
    expect(money(upsertCall.create.bonusPay)).toBe(80); // 6000 >= 5000 tier, not 0
  });

  it("a scheduled target with NO linked PlatformPost is NOT paid at close (matches the preview)", async () => {
    const campaign = makeCampaign({ paymentPerVideo: 7 });
    mockPrisma.payCycle.findUnique.mockResolvedValue(makePayCycle(campaign));
    // REMOVED behavior: the close used to pay a scheduled target that had NO
    // linked PlatformPost. The close now reads platformPost ONLY (the same set
    // the live-owed preview reads), which never saw such a target — so a
    // creator with no PlatformPost is paid $0 at close, exactly like the preview.
    mockPrisma.platformPost.findMany.mockResolvedValue([]);

    await calculatePayCycleEntries("pc-1");

    // No eligible PlatformPost → no entry is minted and the cycle total is 0.
    expect(mockPrisma.payCycleEntry.upsert).not.toHaveBeenCalled();
    const updateArg = mockPrisma.payCycle.update.mock.calls[0][0];
    expect(money(updateArg.data.totalAmount)).toBe(0);
  });

  // ── CPM component in pay-cycle entries ─────────────────────────────────

  it("writes cpmPay as its own entry line and includes it in totalPay (campaign fallback rate)", async () => {
    const campaign = makeCampaign({
      paymentPerVideo: 25,
      cpmRate: 2,
      cpmViewUnit: 1000,
      cpmCapViews: null,
      cpmTiers: null,
    });
    mockPrisma.payCycle.findUnique.mockResolvedValue(makePayCycle(campaign));
    mockPrisma.platformPost.findMany.mockResolvedValue([
      makePlatformPost("creator-1", 50_000),
    ]);

    await calculatePayCycleEntries("pc-1");

    const upsertCall = mockPrisma.payCycleEntry.upsert.mock.calls[0][0];
    expect(money(upsertCall.create.basePay)).toBe(25);
    expect(money(upsertCall.create.cpmPay)).toBe(100); // 50k × $2/1k
    expect(money(upsertCall.create.totalPay)).toBe(125);
    // The update branch mirrors create.
    expect(money(upsertCall.update.cpmPay)).toBe(100);
  });

  it("pays CPM from the per-post SNAPSHOT, ignoring the campaign's current rate", async () => {
    // Campaign now says $9/1k — but the post was synced at $2/1k with a 10k
    // cap. The snapshot wins: history never reprices.
    const campaign = makeCampaign({
      paymentPerVideo: null,
      cpmRate: 9,
      cpmViewUnit: 1000,
    });
    mockPrisma.payCycle.findUnique.mockResolvedValue(makePayCycle(campaign));
    // Snapshot: $2/1k capped at 10k views. No paymentPerVideoSnapshot → the
    // snapshot's $0 base is used (a CPM-only snapshot still wins over the
    // campaign's current $9/1k rate).
    mockPrisma.platformPost.findMany.mockResolvedValue([
      makePlatformPost("creator-1", 50_000, {
        postedAt: new Date("2026-01-02"),
        cpmRateSnapshot: 2,
        cpmViewUnitSnapshot: 1000,
        cpmCapViewsSnapshot: 10_000,
      }),
    ]);

    await calculatePayCycleEntries("pc-1");

    const upsertCall = mockPrisma.payCycleEntry.upsert.mock.calls[0][0];
    // Snapshot: $2/1k capped at 10k views → $20. NOT 50k × $9/1k = $450.
    expect(money(upsertCall.create.cpmPay)).toBe(20);
    expect(money(upsertCall.create.totalPay)).toBe(20);
  });

  it("mixed components across creators: totalAmount sums base + cpm + bonus entries", async () => {
    const campaign = makeCampaign({
      paymentPerVideo: 10,
      cpmRate: 1,
      cpmViewUnit: 1000,
      viewBonuses: [{ views: 100_000, bonus: 100 }],
      viewBonusMode: "ADD",
    });
    mockPrisma.payCycle.findUnique.mockResolvedValue(makePayCycle(campaign));
    mockPrisma.platformPost.findMany.mockResolvedValue([
      makePlatformPost("creator-a", 120_000), // base 10 + cpm 120 + bonus 100 = 230
      makePlatformPost("creator-b", 10_000), // base 10 + cpm 10 = 20
    ]);

    await calculatePayCycleEntries("pc-1");

    expect(mockPrisma.payCycleEntry.upsert).toHaveBeenCalledTimes(2);
    const totals = mockPrisma.payCycleEntry.upsert.mock.calls.map((call) => {
      const create = call[0].create as {
        creatorId: string;
        totalPay: unknown;
        cpmPay: unknown;
      };
      return {
        creatorId: create.creatorId,
        totalPay: money(create.totalPay),
        cpmPay: money(create.cpmPay),
      };
    });
    expect(totals).toContainEqual({ creatorId: "creator-a", totalPay: 230, cpmPay: 120 });
    expect(totals).toContainEqual({ creatorId: "creator-b", totalPay: 20, cpmPay: 10 });
    // totalAmount = sum of persisted totalPay (P1-9 recompute path).
    const totalAmountWrite = mockPrisma.payCycle.update.mock.calls[0][0];
    expect(money(totalAmountWrite.data.totalAmount)).toBe(250);
  });

  it("REPLACE bonus never erases CPM in the cycle totals", async () => {
    const campaign = makeCampaign({
      paymentPerVideo: 5,
      cpmRate: 2,
      cpmViewUnit: 1000,
      viewBonuses: [{ views: 1000, bonus: 1000 }],
      viewBonusMode: "REPLACE",
    });
    mockPrisma.payCycle.findUnique.mockResolvedValue(makePayCycle(campaign));
    mockPrisma.platformPost.findMany.mockResolvedValue([
      makePlatformPost("creator-1", 5000),
    ]);

    await calculatePayCycleEntries("pc-1");

    const upsertCall = mockPrisma.payCycleEntry.upsert.mock.calls[0][0];
    // max(base 5, bonus 1000) + cpm 10 = 1010 — never max(15, 1000) = 1000.
    expect(money(upsertCall.create.cpmPay)).toBe(10);
    expect(money(upsertCall.create.totalPay)).toBe(1010);
  });

  it("Decimal precision survives the cycle write ($2 CPM × 333,333 views)", async () => {
    const campaign = makeCampaign({
      paymentPerVideo: null,
      cpmRate: 2,
      cpmViewUnit: 1000,
    });
    mockPrisma.payCycle.findUnique.mockResolvedValue(makePayCycle(campaign));
    mockPrisma.platformPost.findMany.mockResolvedValue([
      makePlatformPost("creator-1", 333_333),
    ]);

    await calculatePayCycleEntries("pc-1");

    const upsertCall = mockPrisma.payCycleEntry.upsert.mock.calls[0][0];
    expect((upsertCall.create.cpmPay as Prisma.Decimal).toString()).toBe("666.67");
    expect((upsertCall.create.totalPay as Prisma.Decimal).toString()).toBe("666.67");
  });
});

describe("calculateLivePayCycleOwedEntries", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockPrisma.platformPost.findMany.mockResolvedValue([]);
  });

  it("computes live OPEN-cycle owed from brand-scoped creator campaign posts", async () => {
    const periodStart = new Date("2026-06-01T00:00:00.000Z");
    const periodEnd = new Date("2026-06-15T00:00:00.000Z");
    const campaign = {
      paymentPerVideo: new Prisma.Decimal(25),
      basePayMinViews: 0,
      viewBonuses: null,
      viewBonusMode: "REPLACE",
      cpmRate: null,
      cpmViewUnit: 1000,
      cpmCapViews: null,
      cpmTiers: null,
      cpmMode: "ADD",
      cpmMinViews: null,
    };

    mockPrisma.platformPost.findMany.mockResolvedValue([
      {
        id: "pp-creator-campaign",
        platform: "TIKTOK",
        viewCount: 5000,
        mediaUrl: null,
        postedAt: new Date("2026-06-03T00:00:00.000Z"),
        excludeFromEarnings: false,
        markedIrrelevantAt: null,
        paymentPerVideoSnapshot: null,
        basePayMinViewsSnapshot: 0,
        viewBonusesSnapshot: null,
        viewBonusModeSnapshot: "REPLACE",
        cpmRateSnapshot: null,
        cpmViewUnitSnapshot: 1000,
        cpmCapViewsSnapshot: null,
        cpmTiersSnapshot: null,
        cpmModeSnapshot: "ADD",
        cpmMinViewsSnapshot: null,
        manualEarningsOverride: null,
        unifiedVideoLink: null,
        connectedAccount: {
          userId: "creator-a",
          campaign,
        },
      },
    ]);

    const entries = await calculateLivePayCycleOwedEntries({
      brandId: "brand-1",
      periodStart,
      periodEnd,
      campaign,
      creatorIds: ["creator-a"],
    });

    // Fix round 2 (MED-3): the money selector is ALWAYS the full brand-scoped map
    // — `creatorIds` NEVER enters the WHERE (it is a result-only display filter),
    // so the query has NO `userId` predicate. This is exactly what keeps the
    // preview's inputs identical to the (unscoped) close.
    expect(mockPrisma.platformPost.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          connectedAccount: {
            campaign: { brandId: "brand-1" },
            disconnectedAt: null,
          },
          postedAt: { gte: periodStart, lt: periodEnd },
        },
      }),
    );
    expect(entries.get("creator-a")).toEqual({
      creatorId: "creator-a",
      videoCount: 1,
      totalViews: 5000,
      basePay: 25,
      bonusPay: 0,
      cpmPay: 0,
      // Stack 2: retainer lane rides on every live-owed entry (0 = lane off).
      retainerPay: 0,
      // One-time flat rate rides on every entry too (0 = lane off / already spent).
      flatRatePay: 0,
      totalPay: 25,
    });
  });
});

// ── Dual-account F1: self-payment backstop (creatorId === brandId) ───────────
// Defense in depth. A published post whose userId equals the brand's own id
// would pay the org to its own owner. The primary guards live upstream (GET
// /api/campaigns + the POST/draft/move post paths); these tests pin the
// last-line-of-defense in the pay-cycle math so it can NEVER mint such a payout.
describe("pay-cycle self-payment backstop (dual-account F1)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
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
    mockPrisma.platformPost.findMany.mockResolvedValue([]);
  });

  it("calculatePayCycleEntries DROPS the creatorId===brandId group and pays only real creators", async () => {
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const campaign = makeCampaign({ paymentPerVideo: 40 });
    mockPrisma.payCycle.findUnique.mockResolvedValue(
      makePayCycle(campaign, { brandId: "brand-1" }),
    );
    // The brand owner (userId === brandId) leaked a published post in AND a
    // legit creator has real posts. Only the creator may be paid.
    mockPrisma.platformPost.findMany.mockResolvedValue([
      makePlatformPost("brand-1", 9999), // self-payment attempt — must be dropped
      makePlatformPost("creator-1", 500),
    ]);

    await calculatePayCycleEntries("pc-1");

    // Exactly ONE entry, for the real creator — never for the brand itself.
    expect(mockPrisma.payCycleEntry.upsert).toHaveBeenCalledOnce();
    const upsertCall = mockPrisma.payCycleEntry.upsert.mock.calls[0][0];
    expect(upsertCall.create.creatorId).toBe("creator-1");
    expect(money(upsertCall.create.totalPay)).toBe(40);

    // The stale-row deleteMany must purge any historical brand self-entry: the
    // active-creator set must NOT contain the brand id.
    const deleteArg = mockPrisma.payCycleEntry.deleteMany.mock.calls[0][0];
    expect(deleteArg.where.creatorId.notIn).toContain("creator-1");
    expect(deleteArg.where.creatorId.notIn).not.toContain("brand-1");

    // totalAmount reflects only the legitimate creator's pay.
    const updateArg = mockPrisma.payCycle.update.mock.calls[0][0];
    expect(money(updateArg.data.totalAmount)).toBe(40);

    // The leak is logged LOUDLY for investigation.
    expect(errSpy).toHaveBeenCalledWith(
      expect.stringContaining("BLOCKED self-payment"),
    );
    errSpy.mockRestore();
  });

  it("calculatePayCycleEntries mints NOTHING when the ONLY posts are the brand's own", async () => {
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const campaign = makeCampaign({ paymentPerVideo: 40 });
    mockPrisma.payCycle.findUnique.mockResolvedValue(
      makePayCycle(campaign, { brandId: "brand-1" }),
    );
    mockPrisma.platformPost.findMany.mockResolvedValue([
      makePlatformPost("brand-1", 1000),
      makePlatformPost("brand-1", 2000),
    ]);

    await calculatePayCycleEntries("pc-1");

    expect(mockPrisma.payCycleEntry.upsert).not.toHaveBeenCalled();
    const updateArg = mockPrisma.payCycle.update.mock.calls[0][0];
    expect(money(updateArg.data.totalAmount)).toBe(0);
    expect(errSpy).toHaveBeenCalledWith(
      expect.stringContaining("BLOCKED self-payment"),
    );
    errSpy.mockRestore();
  });

  it("calculateLivePayCycleOwedEntries omits the creatorId===brandId entry", async () => {
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const campaign = {
      paymentPerVideo: new Prisma.Decimal(25),
      basePayMinViews: 0,
      viewBonuses: null,
      viewBonusMode: "REPLACE",
      cpmRate: null,
      cpmViewUnit: 1000,
      cpmCapViews: null,
      cpmTiers: null,
      cpmMode: "ADD",
      cpmMinViews: null,
    };
    // Two platform posts: one owned by the brand itself (self-payment), one by a
    // real creator. Only the creator's entry may appear.
    const basePost = {
      id: "pp",
      platform: "TIKTOK",
      viewCount: 5000,
      mediaUrl: null,
      postedAt: new Date("2026-06-03T00:00:00.000Z"),
      excludeFromEarnings: false,
      markedIrrelevantAt: null,
      paymentPerVideoSnapshot: null,
      basePayMinViewsSnapshot: 0,
      viewBonusesSnapshot: null,
      viewBonusModeSnapshot: "REPLACE",
      cpmRateSnapshot: null,
      cpmViewUnitSnapshot: 1000,
      cpmCapViewsSnapshot: null,
      cpmTiersSnapshot: null,
      cpmModeSnapshot: "ADD",
      cpmMinViewsSnapshot: null,
      manualEarningsOverride: null,
      unifiedVideoLink: null,
    };
    mockPrisma.platformPost.findMany.mockResolvedValue([
      { ...basePost, id: "pp-brand", connectedAccount: { userId: "brand-1", campaign } },
      { ...basePost, id: "pp-creator", connectedAccount: { userId: "creator-a", campaign } },
    ]);

    const entries = await calculateLivePayCycleOwedEntries({
      brandId: "brand-1",
      periodStart: new Date("2026-06-01T00:00:00.000Z"),
      periodEnd: new Date("2026-06-15T00:00:00.000Z"),
      campaign,
    });

    expect(entries.has("brand-1")).toBe(false);
    expect(entries.get("creator-a")?.totalPay).toBe(25);
    expect(errSpy).toHaveBeenCalledWith(
      expect.stringContaining("BLOCKED self-payment"),
    );
    errSpy.mockRestore();
  });
});

// ── Fix-round I (I-1): the PURE, non-persisting funding-preview calculator ────
describe("computePreviewPayCycleEntries (I-1 pure preview)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockPrisma.platformPost.findMany.mockResolvedValue([]);
  });

  it("returns the same per-creator owed values the close would materialise", async () => {
    const campaign = makeCampaign(); // paymentPerVideo 25, basePayMinViews 0
    mockPrisma.payCycle.findUnique.mockResolvedValue(makePayCycle(campaign));
    mockPrisma.platformPost.findMany.mockResolvedValue([
      makePlatformPost("creator-a", 100),
      makePlatformPost("creator-b", 50),
    ]);

    const entries = await computePreviewPayCycleEntries("pc-1");

    const byCreator = new Map(entries.map((e) => [e.creatorId, money(e.totalPay)]));
    // One published video each at the $25 flat rate.
    expect(byCreator.get("creator-a")).toBe(25);
    expect(byCreator.get("creator-b")).toBe(25);
  });

  it("writes NOTHING — no PayCycleEntry upsert/delete, no cycle-total rewrite (the whole point of I-1)", async () => {
    const campaign = makeCampaign();
    mockPrisma.payCycle.findUnique.mockResolvedValue(makePayCycle(campaign));
    mockPrisma.platformPost.findMany.mockResolvedValue([
      makePlatformPost("creator-a", 100),
    ]);

    await computePreviewPayCycleEntries("pc-1");

    // The GET can never rewrite a cycle a concurrent close already CLOSED, because it
    // performs ZERO writes. Any of these firing means the preview mutates payout data.
    expect(mockPrisma.payCycleEntry.upsert).not.toHaveBeenCalled();
    expect(mockPrisma.payCycleEntry.deleteMany).not.toHaveBeenCalled();
    expect(mockPrisma.payCycleEntry.aggregate).not.toHaveBeenCalled();
    expect(mockPrisma.payCycle.update).not.toHaveBeenCalled();
  });

  it("throws 'Pay cycle not found' (route maps to 404) when the cycle was deleted mid-request", async () => {
    mockPrisma.payCycle.findUnique.mockResolvedValue(null);

    await expect(computePreviewPayCycleEntries("gone")).rejects.toThrow(
      "Pay cycle not found",
    );
    expect(mockPrisma.payCycleEntry.upsert).not.toHaveBeenCalled();
  });
});
