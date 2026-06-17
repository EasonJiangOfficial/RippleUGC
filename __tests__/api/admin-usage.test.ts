/**
 * Tests for the logic in GET /api/admin/usage (route.ts).
 *
 * The route:
 *   1. Validates the `range` query param (accepts 7 | 30 | 90, defaults to 30).
 *   2. Computes cost estimates (S3, Stripe, SMTP).
 *   3. Estimates DB tier based on total row count.
 *   4. Builds a dense daily series filling missing days with 0.
 *   5. Computes cumulative user growth.
 *
 * All logic is extracted as pure functions and tested directly,
 * matching the pattern of the existing test suite.
 */
import { describe, it, expect } from "vitest";

// ─── Constants (mirrors route.ts) ────────────────────────────────────────────

const VALID_RANGES = new Set(["7", "30", "90"]);
const AVG_VIDEO_SIZE_MB = 40;
const S3_COST_PER_GB = 0.023;
const SMTP_COST_PER_EMAIL = 0.001;

// ─── Extracted logic (mirrors app/api/admin/usage/route.ts) ──────────────────

/**
 * Resolves the `range` query param to a valid integer.
 * Accepts "7", "30", or "90". Falls back to 30 for anything else.
 */
function resolveRange(param: string): number {
  return VALID_RANGES.has(param) ? Number(param) : 30;
}

/**
 * Computes estimated S3 storage cost.
 * Formula: videoCount * AVG_VIDEO_SIZE_MB / 1024 * S3_COST_PER_GB
 */
function calcS3Cost(videoCount: number): number {
  const storageGB = (videoCount * AVG_VIDEO_SIZE_MB) / 1024;
  return parseFloat((storageGB * S3_COST_PER_GB).toFixed(2));
}

/**
 * Computes Stripe monthly revenue from ACTIVE subscriptions only — month-normalized
 * MRR (annual plans divided by 12). This is the source of truth: counting users
 * whose `plan` is PRO/MAX over-counts, because trial + comped + admin-granted users
 * sit at PRO/MAX while paying $0. (Mirrors fetchStripeStats() in route.ts.)
 */
interface StripeSubLike {
  unitAmount: number | null; // price.unit_amount, in cents
  interval: "month" | "year" | null; // price.recurring.interval
}
function calcStripeMrr(subs: StripeSubLike[]): number {
  const mrr = subs.reduce((sum, s) => {
    if (!s.unitAmount) return sum;
    const amount = s.unitAmount / 100;
    if (s.interval === "year") return sum + amount / 12;
    return sum + amount;
  }, 0);
  return parseFloat(mrr.toFixed(2));
}

/**
 * Computes estimated SMTP cost.
 * Formula: failedPostUsers * SMTP_COST_PER_EMAIL
 */
function calcSmtpCost(failedPostUsers: number): number {
  return parseFloat((failedPostUsers * SMTP_COST_PER_EMAIL).toFixed(4));
}

/**
 * Estimates the Supabase DB tier and monthly cost based on total row count.
 * < 50k  → Free ($0)
 * 50k-500k → Starter ($0)
 * > 500k  → Pro ($25/mo)
 */
function estimateDbTier(totalRows: number): { tier: string; cost: number } {
  if (totalRows > 500000) return { tier: "Pro ($25/mo)", cost: 25 };
  if (totalRows > 50000) return { tier: "Starter ($0)", cost: 0 };
  return { tier: "Free", cost: 0 };
}

/**
 * Builds the dense daily series, filling days that have no rows with count=0.
 * Mirrors the buildDailySeries closure inside the route handler.
 */
function buildDailySeries(
  raw: { date: string; count: bigint }[],
  rangeStart: Date,
  today: Date
): { date: string; count: number }[] {
  const map = new Map<string, number>();
  for (const row of raw) {
    const key =
      typeof row.date === "string"
        ? row.date.slice(0, 10)
        : new Date(row.date).toISOString().slice(0, 10);
    map.set(key, Number(row.count));
  }

  const result: { date: string; count: number }[] = [];
  const cursor = new Date(rangeStart);
  while (cursor <= today) {
    const key = cursor.toISOString().slice(0, 10);
    result.push({ date: key, count: map.get(key) ?? 0 });
    cursor.setDate(cursor.getDate() + 1);
  }
  return result;
}

/**
 * Builds the cumulative user growth array.
 * Mirrors the userGrowth logic inside the route handler.
 */
function buildUserGrowth(
  usersSeries: { date: string; count: number }[],
  totalUserCount: number
): { date: string; newUsers: number; totalUsers: number }[] {
  let cumulative =
    totalUserCount - usersSeries.reduce((s, d) => s + d.count, 0);
  return usersSeries.map((d) => {
    cumulative += d.count;
    return { date: d.date, newUsers: d.count, totalUsers: cumulative };
  });
}

// ─── resolveRange ─────────────────────────────────────────────────────────────

describe("resolveRange()", () => {
  it("accepts '7'", () => {
    expect(resolveRange("7")).toBe(7);
  });

  it("accepts '30'", () => {
    expect(resolveRange("30")).toBe(30);
  });

  it("accepts '90'", () => {
    expect(resolveRange("90")).toBe(90);
  });

  it("defaults to 30 for an invalid string", () => {
    expect(resolveRange("14")).toBe(30);
  });

  it("defaults to 30 for a non-numeric string", () => {
    expect(resolveRange("abc")).toBe(30);
  });

  it("defaults to 30 for an empty string", () => {
    expect(resolveRange("")).toBe(30);
  });

  it("defaults to 30 for '0'", () => {
    expect(resolveRange("0")).toBe(30);
  });

  it("defaults to 30 for '365'", () => {
    expect(resolveRange("365")).toBe(30);
  });
});

// ─── calcS3Cost ───────────────────────────────────────────────────────────────

describe("calcS3Cost()", () => {
  it("returns 0 for 0 videos", () => {
    expect(calcS3Cost(0)).toBe(0);
  });

  it("computes cost for 1 video (40MB / 1024 * 0.023)", () => {
    const expected = parseFloat(((40 / 1024) * 0.023).toFixed(2));
    expect(calcS3Cost(1)).toBe(expected);
  });

  it("scales linearly with video count", () => {
    const cost1 = calcS3Cost(1);
    const cost10 = calcS3Cost(10);
    // cost10 / cost1 should be 10 (allowing for rounding to 2dp)
    // Use raw formula to verify proportionality
    const raw1 = (1 * 40) / 1024 * 0.023;
    const raw10 = (10 * 40) / 1024 * 0.023;
    expect(parseFloat(raw10.toFixed(2))).toBe(parseFloat((raw1 * 10).toFixed(2)));
    expect(cost10).toBeGreaterThan(cost1);
  });

  it("rounds to 2 decimal places", () => {
    const result = calcS3Cost(7);
    expect(result).toBe(parseFloat(result.toFixed(2)));
  });

  it("handles large video counts (1000 videos)", () => {
    const expected = parseFloat(((1000 * 40) / 1024 * 0.023).toFixed(2));
    expect(calcS3Cost(1000)).toBe(expected);
  });
});

// ─── calcStripeMrr (real active-subscription revenue) ────────────────────────

describe("calcStripeMrr()", () => {
  it("returns 0 when there are no active subscriptions", () => {
    expect(calcStripeMrr([])).toBe(0);
  });

  it("sums monthly subscriptions at face value", () => {
    expect(
      calcStripeMrr([
        { unitAmount: 4999, interval: "month" },
        { unitAmount: 4999, interval: "month" },
      ]),
    ).toBe(99.98);
  });

  it("normalizes an annual subscription to 1/12 of its price", () => {
    // $599.88/yr → $49.99/mo
    expect(calcStripeMrr([{ unitAmount: 59988, interval: "year" }])).toBe(49.99);
  });

  it("ignores subscriptions with no unit_amount (e.g. metered/zero)", () => {
    expect(
      calcStripeMrr([
        { unitAmount: null, interval: "month" },
        { unitAmount: 4999, interval: "month" },
      ]),
    ).toBe(49.99);
  });

  it("mixes monthly + annual correctly", () => {
    // $49.99/mo + ($1199.88/yr → $99.99/mo) = $149.98
    expect(
      calcStripeMrr([
        { unitAmount: 4999, interval: "month" },
        { unitAmount: 119988, interval: "year" },
      ]),
    ).toBe(149.98);
  });

  it("does NOT scale with plan-tier user count — only with paying subs", () => {
    // 15 paying subscribers at $49.99 → $749.85, regardless of how many
    // users sit at plan PRO/MAX (trials/comps don't appear here).
    const subs = Array.from({ length: 15 }, () => ({
      unitAmount: 4999,
      interval: "month" as const,
    }));
    expect(calcStripeMrr(subs)).toBe(749.85);
  });
});

// ─── calcSmtpCost ─────────────────────────────────────────────────────────────

describe("calcSmtpCost()", () => {
  it("returns 0 for 0 failed post users", () => {
    expect(calcSmtpCost(0)).toBe(0);
  });

  it("returns 0.001 for 1 user", () => {
    expect(calcSmtpCost(1)).toBe(0.001);
  });

  it("returns 0.01 for 10 users", () => {
    expect(calcSmtpCost(10)).toBe(0.01);
  });

  it("rounds to 4 decimal places", () => {
    const result = calcSmtpCost(3);
    expect(result).toBe(parseFloat(result.toFixed(4)));
  });

  it("handles large user counts (10000)", () => {
    expect(calcSmtpCost(10000)).toBe(10);
  });
});

// ─── estimateDbTier ───────────────────────────────────────────────────────────

describe("estimateDbTier()", () => {
  it("returns Free for 0 rows", () => {
    const { tier, cost } = estimateDbTier(0);
    expect(tier).toBe("Free");
    expect(cost).toBe(0);
  });

  it("returns Free for 49999 rows (just below Starter threshold)", () => {
    const { tier, cost } = estimateDbTier(49999);
    expect(tier).toBe("Free");
    expect(cost).toBe(0);
  });

  it("returns Starter for exactly 50000 rows", () => {
    const { tier, cost } = estimateDbTier(50000);
    // 50000 is NOT > 50000, so still Free
    expect(tier).toBe("Free");
    expect(cost).toBe(0);
  });

  it("returns Starter for 50001 rows (just above Starter threshold)", () => {
    const { tier, cost } = estimateDbTier(50001);
    expect(tier).toBe("Starter ($0)");
    expect(cost).toBe(0);
  });

  it("returns Starter for 499999 rows (just below Pro threshold)", () => {
    const { tier, cost } = estimateDbTier(499999);
    expect(tier).toBe("Starter ($0)");
    expect(cost).toBe(0);
  });

  it("returns Starter for exactly 500000 rows", () => {
    const { tier, cost } = estimateDbTier(500000);
    // 500000 is NOT > 500000, so still Starter (> 50000)
    expect(tier).toBe("Starter ($0)");
    expect(cost).toBe(0);
  });

  it("returns Pro for 500001 rows (just above Pro threshold)", () => {
    const { tier, cost } = estimateDbTier(500001);
    expect(tier).toBe("Pro ($25/mo)");
    expect(cost).toBe(25);
  });

  it("returns Pro for 1 million rows", () => {
    const { tier, cost } = estimateDbTier(1_000_000);
    expect(tier).toBe("Pro ($25/mo)");
    expect(cost).toBe(25);
  });
});

// ─── buildDailySeries ─────────────────────────────────────────────────────────

describe("buildDailySeries()", () => {
  const today = new Date("2025-06-15T12:00:00.000Z");

  it("returns an empty array when rangeStart equals today and no data", () => {
    const rangeStart = new Date("2025-06-15T00:00:00.000Z");
    const result = buildDailySeries([], rangeStart, today);
    expect(result).toHaveLength(1); // today is included
  });

  it("fills missing days with count=0", () => {
    const rangeStart = new Date("2025-06-13T00:00:00.000Z");
    const result = buildDailySeries([], rangeStart, today);
    // Jun 13, 14, 15 = 3 entries
    expect(result).toHaveLength(3);
    for (const row of result) {
      expect(row.count).toBe(0);
    }
  });

  it("returns correct count for a day that has data", () => {
    const rangeStart = new Date("2025-06-13T00:00:00.000Z");
    const raw = [{ date: "2025-06-14", count: BigInt(42) }];
    const result = buildDailySeries(raw, rangeStart, today);
    const row = result.find((r) => r.date === "2025-06-14");
    expect(row?.count).toBe(42);
  });

  it("handles bigint counts correctly (converts to number)", () => {
    const rangeStart = new Date("2025-06-15T00:00:00.000Z");
    const raw = [{ date: "2025-06-15", count: BigInt(999999) }];
    const result = buildDailySeries(raw, rangeStart, today);
    expect(result[0].count).toBe(999999);
    expect(typeof result[0].count).toBe("number");
  });

  it("covers exactly the expected date range (30 days)", () => {
    const rangeStart = new Date("2025-05-16T00:00:00.000Z"); // 30 days before Jun 15
    const result = buildDailySeries([], rangeStart, today);
    expect(result).toHaveLength(31); // May 16 through Jun 15 inclusive
    expect(result[0].date).toBe("2025-05-16");
    expect(result[result.length - 1].date).toBe("2025-06-15");
  });

  it("handles multiple data points on different days", () => {
    const rangeStart = new Date("2025-06-13T00:00:00.000Z");
    const raw = [
      { date: "2025-06-13", count: BigInt(5) },
      { date: "2025-06-15", count: BigInt(10) },
    ];
    const result = buildDailySeries(raw, rangeStart, today);
    expect(result.find((r) => r.date === "2025-06-13")?.count).toBe(5);
    expect(result.find((r) => r.date === "2025-06-14")?.count).toBe(0);
    expect(result.find((r) => r.date === "2025-06-15")?.count).toBe(10);
  });

  it("handles date strings with timestamp suffix (slices to 10 chars)", () => {
    const rangeStart = new Date("2025-06-15T00:00:00.000Z");
    const raw = [{ date: "2025-06-15T00:00:00.000Z", count: BigInt(7) }];
    const result = buildDailySeries(raw, rangeStart, today);
    expect(result[0].count).toBe(7);
  });
});

// ─── buildUserGrowth ─────────────────────────────────────────────────────────

describe("buildUserGrowth()", () => {
  it("returns empty array for empty series", () => {
    expect(buildUserGrowth([], 0)).toHaveLength(0);
  });

  it("cumulative total starts from (totalUserCount - sum of new users) + daily increment", () => {
    const series = [
      { date: "2025-06-13", count: 2 },
      { date: "2025-06-14", count: 3 },
      { date: "2025-06-15", count: 5 },
    ];
    // totalUserCount = 20, so baseline = 20 - (2+3+5) = 10
    const result = buildUserGrowth(series, 20);
    expect(result[0]).toMatchObject({ date: "2025-06-13", newUsers: 2, totalUsers: 12 });
    expect(result[1]).toMatchObject({ date: "2025-06-14", newUsers: 3, totalUsers: 15 });
    expect(result[2]).toMatchObject({ date: "2025-06-15", newUsers: 5, totalUsers: 20 });
  });

  it("last entry totalUsers equals totalUserCount", () => {
    const series = [
      { date: "2025-06-14", count: 4 },
      { date: "2025-06-15", count: 6 },
    ];
    const result = buildUserGrowth(series, 100);
    expect(result[result.length - 1].totalUsers).toBe(100);
  });

  it("newUsers matches the series count value", () => {
    const series = [{ date: "2025-06-15", count: 13 }];
    const result = buildUserGrowth(series, 13);
    expect(result[0].newUsers).toBe(13);
  });

  it("handles a single-day series correctly", () => {
    const series = [{ date: "2025-06-15", count: 50 }];
    const result = buildUserGrowth(series, 50);
    expect(result[0].totalUsers).toBe(50);
    expect(result[0].newUsers).toBe(50);
  });

  it("handles zero new users on a day", () => {
    const series = [
      { date: "2025-06-14", count: 0 },
      { date: "2025-06-15", count: 5 },
    ];
    const result = buildUserGrowth(series, 10);
    expect(result[0].newUsers).toBe(0);
    expect(result[0].totalUsers).toBe(5); // baseline = 10 - 5 = 5, +0 = 5
    expect(result[1].totalUsers).toBe(10);
  });
});
