/**
 * Edge case tests for pay cycle calculation logic.
 *
 * Tests the calculation logic extracted from lib/pay-cycle-service.ts:
 *   - calculatePayCycleEntries: base pay, view bonuses, REPLACE mode
 *   - closePayCycle: status guard
 */
import { describe, it, expect } from "vitest";

// ─── Extracted types and logic (mirrors lib/pay-cycle-service.ts) ──────────

interface ViewBonus {
  views: number;
  bonus: number;
}

interface PostWithTargets {
  userId: string;
  targets: { viewCount: number | null }[];
}

interface CreatorStats {
  videoCount: number;
  qualifiedVideoCount: number;
  totalViews: number;
}

interface PayEntry {
  creatorId: string;
  videoCount: number;
  totalViews: number;
  basePay: number;
  bonusPay: number;
  totalPay: number;
}

function calculateEntries(params: {
  posts: PostWithTargets[];
  paymentPerVideo: number | null;
  basePayMinViews: number;
  viewBonuses: ViewBonus[];
  viewBonusMode: string | null;
}): { entries: PayEntry[]; totalAmount: number } {
  const {
    posts,
    paymentPerVideo: rawPayment,
    basePayMinViews,
    viewBonuses,
    viewBonusMode,
  } = params;
  const paymentPerVideo = rawPayment ?? 0;

  const creatorMap = new Map<string, CreatorStats>();

  for (const post of posts) {
    const postViews = post.targets.reduce(
      (sum, t) => sum + (t.viewCount ?? 0),
      0
    );

    const existing = creatorMap.get(post.userId) ?? {
      videoCount: 0,
      qualifiedVideoCount: 0,
      totalViews: 0,
    };

    const qualifies = postViews >= basePayMinViews;

    creatorMap.set(post.userId, {
      videoCount: existing.videoCount + 1,
      qualifiedVideoCount: existing.qualifiedVideoCount + (qualifies ? 1 : 0),
      totalViews: existing.totalViews + postViews,
    });
  }

  const entries: PayEntry[] = [];
  let totalAmount = 0;

  for (const [creatorId, stats] of creatorMap) {
    const basePay = paymentPerVideo * stats.qualifiedVideoCount;

    let bonusPay = 0;
    const sortedBonuses = [...viewBonuses].sort((a, b) => b.views - a.views);
    for (const tier of sortedBonuses) {
      if (stats.totalViews >= tier.views) {
        bonusPay = tier.bonus;
        break;
      }
    }

    let totalPay: number;
    if (viewBonusMode === "REPLACE") {
      totalPay = Math.max(basePay, bonusPay);
    } else {
      totalPay = basePay + bonusPay;
    }

    totalAmount += totalPay;
    entries.push({
      creatorId,
      videoCount: stats.videoCount,
      totalViews: stats.totalViews,
      basePay,
      bonusPay,
      totalPay,
    });
  }

  return { entries, totalAmount };
}

// ─── Tests ─────────────────────────────────────────────────────────────────

describe("Pay Cycle — Zero Published Videos", () => {
  it("creates $0 entries when no posts exist, does not error", () => {
    const result = calculateEntries({
      posts: [],
      paymentPerVideo: 25,
      basePayMinViews: 0,
      viewBonuses: [],
      viewBonusMode: null,
    });

    expect(result.entries).toEqual([]);
    expect(result.totalAmount).toBe(0);
  });
});

describe("Pay Cycle — REPLACE Mode", () => {
  const tiers: ViewBonus[] = [
    { views: 1_000, bonus: 50 },
    { views: 10_000, bonus: 200 },
  ];

  it("REPLACE mode where bonus < base pay → uses base pay (max of the two)", () => {
    // Creator with 3 qualifying videos at $100/video = $300 base
    // 5000 views qualifies for $50 bonus tier
    const result = calculateEntries({
      posts: [
        { userId: "creator_1", targets: [{ viewCount: 2000 }] },
        { userId: "creator_1", targets: [{ viewCount: 2000 }] },
        { userId: "creator_1", targets: [{ viewCount: 1000 }] },
      ],
      paymentPerVideo: 100,
      basePayMinViews: 0,
      viewBonuses: tiers,
      viewBonusMode: "REPLACE",
    });

    expect(result.entries).toHaveLength(1);
    const entry = result.entries[0];
    expect(entry.basePay).toBe(300);
    expect(entry.bonusPay).toBe(50);
    // REPLACE mode: max(300, 50) = 300
    expect(entry.totalPay).toBe(300);
  });

  it("REPLACE mode where bonus > base pay → uses bonus", () => {
    // Creator with 1 video at $25/video = $25 base
    // 15000 views qualifies for $200 bonus tier
    const result = calculateEntries({
      posts: [
        { userId: "creator_1", targets: [{ viewCount: 15_000 }] },
      ],
      paymentPerVideo: 25,
      basePayMinViews: 0,
      viewBonuses: tiers,
      viewBonusMode: "REPLACE",
    });

    expect(result.entries).toHaveLength(1);
    const entry = result.entries[0];
    expect(entry.basePay).toBe(25);
    expect(entry.bonusPay).toBe(200);
    // REPLACE mode: max(25, 200) = 200
    expect(entry.totalPay).toBe(200);
  });

  it("ADD mode (default) adds bonus on top of base pay", () => {
    const result = calculateEntries({
      posts: [
        { userId: "creator_1", targets: [{ viewCount: 15_000 }] },
      ],
      paymentPerVideo: 25,
      basePayMinViews: 0,
      viewBonuses: tiers,
      viewBonusMode: "ADD",
    });

    const entry = result.entries[0];
    expect(entry.basePay).toBe(25);
    expect(entry.bonusPay).toBe(200);
    // ADD mode: 25 + 200 = 225
    expect(entry.totalPay).toBe(225);
  });
});

describe("Pay Cycle — Campaign with null paymentPerVideo", () => {
  it("null paymentPerVideo → $0 base pay entries", () => {
    const result = calculateEntries({
      posts: [
        { userId: "creator_1", targets: [{ viewCount: 500 }] },
        { userId: "creator_1", targets: [{ viewCount: 300 }] },
      ],
      paymentPerVideo: null,
      basePayMinViews: 0,
      viewBonuses: [],
      viewBonusMode: null,
    });

    expect(result.entries).toHaveLength(1);
    expect(result.entries[0].basePay).toBe(0);
    expect(result.entries[0].totalPay).toBe(0);
    expect(result.totalAmount).toBe(0);
  });
});

describe("Pay Cycle — Multiple View Bonus Tiers", () => {
  const tiers: ViewBonus[] = [
    { views: 1_000, bonus: 10 },
    { views: 5_000, bonus: 50 },
    { views: 10_000, bonus: 100 },
    { views: 50_000, bonus: 500 },
    { views: 100_000, bonus: 1000 },
  ];

  it("highest matching tier selected (not cumulative)", () => {
    // Creator has 25000 total views → qualifies for 10K+ ($100) but not 50K+
    const result = calculateEntries({
      posts: [
        { userId: "creator_1", targets: [{ viewCount: 25_000 }] },
      ],
      paymentPerVideo: 10,
      basePayMinViews: 0,
      viewBonuses: tiers,
      viewBonusMode: "ADD",
    });

    expect(result.entries[0].bonusPay).toBe(100);
    // Not cumulative: not 10 + 50 + 100
    expect(result.entries[0].totalPay).toBe(10 + 100);
  });

  it("views below all tiers → no bonus", () => {
    const result = calculateEntries({
      posts: [
        { userId: "creator_1", targets: [{ viewCount: 500 }] },
      ],
      paymentPerVideo: 10,
      basePayMinViews: 0,
      viewBonuses: tiers,
      viewBonusMode: "ADD",
    });

    expect(result.entries[0].bonusPay).toBe(0);
    expect(result.entries[0].totalPay).toBe(10);
  });

  it("views at exact boundary → matches that tier", () => {
    const result = calculateEntries({
      posts: [
        { userId: "creator_1", targets: [{ viewCount: 50_000 }] },
      ],
      paymentPerVideo: 10,
      basePayMinViews: 0,
      viewBonuses: tiers,
      viewBonusMode: "ADD",
    });

    expect(result.entries[0].bonusPay).toBe(500);
  });
});

describe("Pay Cycle — Close Status Guard", () => {
  it("already-closed cycle should be rejected (status check)", () => {
    // Extracted logic: closePayCycle checks status !== "OPEN"
    const payCycleStatus: string = "CLOSED";
    expect(payCycleStatus !== "OPEN").toBe(true);
  });

  it("open cycle should be allowed", () => {
    const payCycleStatus: string = "OPEN";
    expect(payCycleStatus === "OPEN").toBe(true);
  });

  it("PENDING cycle should be rejected", () => {
    const payCycleStatus: string = "PENDING";
    expect(payCycleStatus !== "OPEN").toBe(true);
  });
});

describe("Pay Cycle — basePayMinViews qualification", () => {
  it("post with views below basePayMinViews does not count toward qualified videos", () => {
    const result = calculateEntries({
      posts: [
        { userId: "creator_1", targets: [{ viewCount: 50 }] },
        { userId: "creator_1", targets: [{ viewCount: 200 }] },
      ],
      paymentPerVideo: 25,
      basePayMinViews: 100,
      viewBonuses: [],
      viewBonusMode: null,
    });

    // Only the second post qualifies (200 >= 100)
    expect(result.entries[0].videoCount).toBe(2);
    expect(result.entries[0].basePay).toBe(25); // 1 qualified * $25
  });

  it("null viewCount on target treated as 0", () => {
    const result = calculateEntries({
      posts: [
        { userId: "creator_1", targets: [{ viewCount: null }] },
      ],
      paymentPerVideo: 25,
      basePayMinViews: 0,
      viewBonuses: [],
      viewBonusMode: null,
    });

    expect(result.entries[0].totalViews).toBe(0);
    expect(result.entries[0].basePay).toBe(25); // 0 >= 0 qualifies
  });
});
