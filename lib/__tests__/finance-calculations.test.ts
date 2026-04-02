/**
 * Tests for the earnings calculation logic from app/api/finances/route.ts.
 *
 * The `calculateEarnings` function:
 *   - Always returns base pay for a published video
 *   - View bonus tiers REPLACE base pay (whichever is higher wins)
 *   - Highest qualifying tier is used (sorted asc, last match wins)
 *   - 0 views or no bonus tiers → base pay only
 */
import { describe, it, expect } from "vitest";

// ─── Extracted logic (mirrors app/api/finances/route.ts) ────────────────────

interface ViewBonus {
  views: number;
  bonus: number;
}

function calculateEarnings(
  basePay: number,
  viewCount: number | null,
  viewBonuses: ViewBonus[]
): { base: number; bonus: number; total: number; tier: string | null } {
  const base = basePay;

  if (!viewCount || viewBonuses.length === 0) {
    return { base, bonus: 0, total: base, tier: null };
  }

  const sorted = [...viewBonuses].sort((a, b) => a.views - b.views);
  let matchedTier: ViewBonus | null = null;
  for (const tier of sorted) {
    if (viewCount >= tier.views) {
      matchedTier = tier;
    }
  }

  if (!matchedTier) {
    return { base, bonus: 0, total: base, tier: null };
  }

  const bonus = matchedTier.bonus;
  const total = Math.max(base, bonus);
  return {
    base,
    bonus,
    total,
    tier: `${(matchedTier.views / 1000).toFixed(0)}K+`,
  };
}

// ─── Test data ──────────────────────────────────────────────────────────────

const standardTiers: ViewBonus[] = [
  { views: 1_000, bonus: 50 },
  { views: 10_000, bonus: 100 },
  { views: 100_000, bonus: 500 },
];

describe("calculateEarnings", () => {
  describe("base pay only", () => {
    it("returns base pay when viewCount is null", () => {
      const result = calculateEarnings(25, null, standardTiers);
      expect(result).toEqual({ base: 25, bonus: 0, total: 25, tier: null });
    });

    it("returns base pay when viewCount is 0", () => {
      const result = calculateEarnings(25, 0, standardTiers);
      // 0 is falsy, so treated as no views
      expect(result).toEqual({ base: 25, bonus: 0, total: 25, tier: null });
    });

    it("returns base pay when viewBonuses array is empty", () => {
      const result = calculateEarnings(25, 50_000, []);
      expect(result).toEqual({ base: 25, bonus: 0, total: 25, tier: null });
    });

    it("returns base pay when views are below the lowest tier", () => {
      const result = calculateEarnings(25, 500, standardTiers);
      expect(result).toEqual({ base: 25, bonus: 0, total: 25, tier: null });
    });
  });

  describe("tier matching", () => {
    it("matches the first tier at exactly the boundary", () => {
      const result = calculateEarnings(25, 1_000, standardTiers);
      expect(result.tier).toBe("1K+");
      expect(result.bonus).toBe(50);
    });

    it("matches the second tier at exactly 10,000 views", () => {
      const result = calculateEarnings(25, 10_000, standardTiers);
      expect(result.tier).toBe("10K+");
      expect(result.bonus).toBe(100);
    });

    it("matches the highest tier when views exceed all thresholds", () => {
      const result = calculateEarnings(25, 200_000, standardTiers);
      expect(result.tier).toBe("100K+");
      expect(result.bonus).toBe(500);
    });

    it("matches the correct tier between boundaries (5K views)", () => {
      const result = calculateEarnings(25, 5_000, standardTiers);
      // 5000 >= 1000 ✓, 5000 >= 10000 ✗ → tier = 1K+
      expect(result.tier).toBe("1K+");
      expect(result.bonus).toBe(50);
    });
  });

  describe("total = max(base, bonus) — tier REPLACES base", () => {
    it("when bonus > base, total = bonus", () => {
      const result = calculateEarnings(25, 10_000, standardTiers);
      // base=25, bonus=100 → total=100
      expect(result.total).toBe(100);
    });

    it("when base > bonus, total = base", () => {
      // High base pay, low tier bonus
      const result = calculateEarnings(200, 1_000, standardTiers);
      // base=200, bonus=50 → total=200
      expect(result.total).toBe(200);
    });

    it("when base === bonus, total = either (they are equal)", () => {
      const result = calculateEarnings(50, 1_000, standardTiers);
      // base=50, bonus=50 → total=50
      expect(result.total).toBe(50);
      expect(result.base).toBe(result.bonus);
    });
  });

  describe("edge cases", () => {
    it("base pay of 0 with no views returns all zeros", () => {
      const result = calculateEarnings(0, null, []);
      expect(result).toEqual({ base: 0, bonus: 0, total: 0, tier: null });
    });

    it("base pay of 0 with qualifying views returns the bonus as total", () => {
      const result = calculateEarnings(0, 10_000, standardTiers);
      expect(result.total).toBe(100);
      expect(result.bonus).toBe(100);
    });

    it("handles unsorted viewBonuses input correctly", () => {
      const unsorted: ViewBonus[] = [
        { views: 100_000, bonus: 500 },
        { views: 1_000, bonus: 50 },
        { views: 10_000, bonus: 100 },
      ];
      const result = calculateEarnings(25, 15_000, unsorted);
      // Should still pick 10K+ tier after internal sorting
      expect(result.tier).toBe("10K+");
      expect(result.bonus).toBe(100);
    });

    it("single-tier config works", () => {
      const single: ViewBonus[] = [{ views: 5_000, bonus: 75 }];
      const result = calculateEarnings(25, 6_000, single);
      expect(result.tier).toBe("5K+");
      expect(result.bonus).toBe(75);
      expect(result.total).toBe(75);
    });

    it("tier label formats correctly for 1M+ views", () => {
      const bigTiers: ViewBonus[] = [{ views: 1_000_000, bonus: 5000 }];
      const result = calculateEarnings(25, 1_500_000, bigTiers);
      expect(result.tier).toBe("1000K+");
      expect(result.bonus).toBe(5000);
    });
  });
});
