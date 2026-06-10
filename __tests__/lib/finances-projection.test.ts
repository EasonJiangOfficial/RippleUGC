/**
 * Hand-computed tests for the Projected / Realistic income math
 * (lib/finances/projection.ts — display-only, never feeds payouts).
 *
 * Every expected number below is computed by hand in the comment next to it.
 * Covers: period day counts (incl. DST-ish offsets and the end-of-day −1ms
 * convention), campaign-existence proration (partial periods), the
 * dailyVideos × days × basePay formula, override-adjusted base pay (Decimal
 * passthrough), trailing-period generation per granularity, attainment
 * clamping, the zero-history fallback, and multi-brand composition.
 */
import { describe, it, expect } from "vitest";
import { Prisma } from "@prisma/client";
import {
  TRAILING_PERIOD_COUNT,
  countPeriodDays,
  clampPeriodToCampaign,
  maxPostsForPeriod,
  projectedEarnings,
  trailingPeriods,
  computeAttainment,
  realisticEarnings,
  type PeriodWindow,
} from "@/lib/finances/projection";

const D = (s: string) => new Date(s);
const dec = (v: number | string) => new Prisma.Decimal(v);

/** endOfDay-style window helper: [start 00:00, end 23:59:59.999] UTC. */
function win(startDay: string, endDay: string): PeriodWindow {
  return {
    start: D(`${startDay}T00:00:00.000Z`),
    end: D(`${endDay}T23:59:59.999Z`),
  };
}

// ── countPeriodDays ──────────────────────────────────────────────────────────

describe("countPeriodDays", () => {
  it("a single day (startOfDay → endOfDay) counts 1", () => {
    const w = win("2026-06-10", "2026-06-10");
    expect(countPeriodDays(w.start, w.end)).toBe(1);
  });

  it("a full 30-day month (June) counts 30", () => {
    const w = win("2026-06-01", "2026-06-30");
    expect(countPeriodDays(w.start, w.end)).toBe(30);
  });

  it("a full 31-day month (May) counts 31", () => {
    const w = win("2026-05-01", "2026-05-31");
    expect(countPeriodDays(w.start, w.end)).toBe(31);
  });

  it("a calendar week counts 7", () => {
    const w = win("2026-06-07", "2026-06-13"); // Sun → Sat
    expect(countPeriodDays(w.start, w.end)).toBe(7);
  });

  it("a leap-year February counts 29", () => {
    const w = win("2028-02-01", "2028-02-29");
    expect(countPeriodDays(w.start, w.end)).toBe(29);
  });

  it("absorbs a +1h DST (fall-back) stretch without over-counting", () => {
    // 31 days + 1 extra hour (a local-time October with fall-back) → 31.
    const start = D("2026-10-01T00:00:00.000Z");
    const end = new Date(
      start.getTime() + 31 * 24 * 3600 * 1000 + 3600 * 1000 - 1,
    );
    expect(countPeriodDays(start, end)).toBe(31);
  });

  it("absorbs a −1h DST (spring-forward) stretch without under-counting", () => {
    // 30 days − 1 hour → still 30.
    const start = D("2026-03-01T00:00:00.000Z");
    const end = new Date(
      start.getTime() + 30 * 24 * 3600 * 1000 - 3600 * 1000 - 1,
    );
    expect(countPeriodDays(start, end)).toBe(30);
  });

  it("returns 0 for an empty / inverted window", () => {
    const w = win("2026-06-10", "2026-06-10");
    expect(countPeriodDays(w.end, w.start)).toBe(0);
  });
});

// ── clampPeriodToCampaign (partial periods) ──────────────────────────────────

describe("clampPeriodToCampaign", () => {
  const june = win("2026-06-01", "2026-06-30");

  it("campaign older than the period → unchanged window", () => {
    const clamped = clampPeriodToCampaign(june, D("2026-01-05T12:00:00Z"));
    expect(clamped).toEqual(june);
  });

  it("campaign created mid-period → window starts at creation (partial period)", () => {
    const createdAt = D("2026-06-20T08:30:00Z");
    const clamped = clampPeriodToCampaign(june, createdAt);
    expect(clamped).toEqual({ start: createdAt, end: june.end });
  });

  it("campaign created after the period → null (no overlap)", () => {
    expect(clampPeriodToCampaign(june, D("2026-07-01T00:00:00Z"))).toBeNull();
  });
});

// ── maxPostsForPeriod — THE documented formula ───────────────────────────────

describe("maxPostsForPeriod", () => {
  const june = win("2026-06-01", "2026-06-30");

  it("dailyVideos 2 × 30-day June = 60", () => {
    expect(
      maxPostsForPeriod({
        dailyVideos: 2,
        period: june,
        campaignCreatedAt: D("2026-01-01T00:00:00Z"),
      }),
    ).toBe(60);
  });

  it("dailyVideos 1 × one day = 1", () => {
    expect(
      maxPostsForPeriod({
        dailyVideos: 1,
        period: win("2026-06-10", "2026-06-10"),
        campaignCreatedAt: D("2026-01-01T00:00:00Z"),
      }),
    ).toBe(1);
  });

  it("prorates a partial period: created Jun 20 08:30 → Jun 20..30 ≈ 11 days × 3 = 33", () => {
    // Window after clamp: [Jun 20 08:30, Jun 30 23:59:59.999] = 10.64 days
    // → rounds to 11 inclusive calendar days. 11 × 3 = 33.
    expect(
      maxPostsForPeriod({
        dailyVideos: 3,
        period: june,
        campaignCreatedAt: D("2026-06-20T08:30:00Z"),
      }),
    ).toBe(33);
  });

  it("campaign created after the period → 0", () => {
    expect(
      maxPostsForPeriod({
        dailyVideos: 5,
        period: june,
        campaignCreatedAt: D("2026-07-04T00:00:00Z"),
      }),
    ).toBe(0);
  });

  it("dailyVideos 0 → 0 (no cadence, no projection)", () => {
    expect(
      maxPostsForPeriod({
        dailyVideos: 0,
        period: june,
        campaignCreatedAt: D("2026-01-01T00:00:00Z"),
      }),
    ).toBe(0);
  });

  it("negative / NaN dailyVideos clamp to 0, never negative", () => {
    expect(
      maxPostsForPeriod({
        dailyVideos: -4,
        period: june,
        campaignCreatedAt: D("2026-01-01T00:00:00Z"),
      }),
    ).toBe(0);
    expect(
      maxPostsForPeriod({
        dailyVideos: Number.NaN,
        period: june,
        campaignCreatedAt: D("2026-01-01T00:00:00Z"),
      }),
    ).toBe(0);
  });

  it("fractional dailyVideos floors (2.9 → 2): 2 × 30 = 60", () => {
    expect(
      maxPostsForPeriod({
        dailyVideos: 2.9,
        period: june,
        campaignCreatedAt: D("2026-01-01T00:00:00Z"),
      }),
    ).toBe(60);
  });
});

// ── projectedEarnings ────────────────────────────────────────────────────────

describe("projectedEarnings", () => {
  it("60 posts × $25.50 = $1,530.00 exactly", () => {
    expect(projectedEarnings(dec("25.50"), 60).toString()).toBe("1530");
  });

  it("Decimal exactness: 3 × $0.10 = $0.30 (no float drift)", () => {
    expect(projectedEarnings(dec("0.10"), 3).toString()).toBe("0.3");
  });

  it("override-adjusted base pay flows through untouched: 14 × $32.75 = $458.50", () => {
    // Simulates resolveEffectivePayFields output (override.paymentPerVideo).
    expect(projectedEarnings(dec("32.75"), 14).toString()).toBe("458.5");
  });

  it("null base pay (no base-pay component) → $0", () => {
    expect(projectedEarnings(null, 60).toString()).toBe("0");
  });

  it("zero maxPosts → $0", () => {
    expect(projectedEarnings(dec("25"), 0).toString()).toBe("0");
  });
});

// ── trailingPeriods ──────────────────────────────────────────────────────────

describe("trailingPeriods", () => {
  it("month: anchor June 2026 → May, April, March with calendar lengths 31/30/31", () => {
    const periods = trailingPeriods("month", win("2026-06-01", "2026-06-30"));
    expect(periods).toHaveLength(TRAILING_PERIOD_COUNT);
    expect(periods[0].start.toISOString()).toBe("2026-05-01T00:00:00.000Z");
    expect(periods[0].end.toISOString()).toBe("2026-05-31T23:59:59.999Z");
    expect(periods[1].start.toISOString()).toBe("2026-04-01T00:00:00.000Z");
    expect(periods[1].end.toISOString()).toBe("2026-04-30T23:59:59.999Z");
    expect(periods[2].start.toISOString()).toBe("2026-03-01T00:00:00.000Z");
    expect(periods[2].end.toISOString()).toBe("2026-03-31T23:59:59.999Z");
    expect(countPeriodDays(periods[0].start, periods[0].end)).toBe(31);
    expect(countPeriodDays(periods[1].start, periods[1].end)).toBe(30);
    expect(countPeriodDays(periods[2].start, periods[2].end)).toBe(31);
  });

  it("month: a March anchor's first trailing month is February (28 days), not 31", () => {
    const periods = trailingPeriods("month", win("2026-03-01", "2026-03-31"));
    expect(periods[0].start.toISOString()).toBe("2026-02-01T00:00:00.000Z");
    expect(countPeriodDays(periods[0].start, periods[0].end)).toBe(28);
  });

  it("week: three contiguous 7-day windows immediately before the anchor", () => {
    const periods = trailingPeriods("week", win("2026-06-07", "2026-06-13"));
    expect(periods[0].start.toISOString()).toBe("2026-05-31T00:00:00.000Z");
    expect(periods[0].end.toISOString()).toBe("2026-06-06T23:59:59.999Z");
    expect(periods[2].start.toISOString()).toBe("2026-05-17T00:00:00.000Z");
    for (const p of periods) expect(countPeriodDays(p.start, p.end)).toBe(7);
  });

  it("day: trailing 3 single days", () => {
    const periods = trailingPeriods("day", win("2026-06-10", "2026-06-10"));
    expect(periods[0].start.toISOString()).toBe("2026-06-09T00:00:00.000Z");
    expect(periods[1].start.toISOString()).toBe("2026-06-08T00:00:00.000Z");
    expect(periods[2].start.toISOString()).toBe("2026-06-07T00:00:00.000Z");
    for (const p of periods) expect(countPeriodDays(p.start, p.end)).toBe(1);
  });

  it("year: trailing 3 calendar years", () => {
    const periods = trailingPeriods("year", win("2026-01-01", "2026-12-31"));
    expect(periods[0].start.toISOString()).toBe("2025-01-01T00:00:00.000Z");
    expect(periods[2].start.toISOString()).toBe("2023-01-01T00:00:00.000Z");
  });

  it("custom: shifts by the exact window length — contiguous, non-overlapping", () => {
    // 10-day custom window Jun 11–20 → trailing: Jun 1–10, May 22–31, May 12–21.
    const periods = trailingPeriods("custom", win("2026-06-11", "2026-06-20"));
    expect(periods[0].start.toISOString()).toBe("2026-06-01T00:00:00.000Z");
    expect(periods[0].end.toISOString()).toBe("2026-06-10T23:59:59.999Z");
    expect(periods[1].start.toISOString()).toBe("2026-05-22T00:00:00.000Z");
    expect(periods[2].start.toISOString()).toBe("2026-05-12T00:00:00.000Z");
    // No gaps: each window ends exactly 1ms before the next begins.
    expect(periods[0].end.getTime() + 1).toBe(
      D("2026-06-11T00:00:00.000Z").getTime(),
    );
    expect(periods[1].end.getTime() + 1).toBe(periods[0].start.getTime());
  });

  it("custom with an empty anchor window → no trailing periods", () => {
    expect(
      trailingPeriods("custom", {
        start: D("2026-06-10T00:00:00Z"),
        end: D("2026-06-01T00:00:00Z"),
      }),
    ).toEqual([]);
  });

  it("respects a custom count", () => {
    expect(
      trailingPeriods("month", win("2026-06-01", "2026-06-30"), 5),
    ).toHaveLength(5);
  });
});

// ── computeAttainment ────────────────────────────────────────────────────────

describe("computeAttainment", () => {
  it("sums across periods: (50+80+70)/(100+100+100) = 200/300 = 0.6667", () => {
    const { attainment, periodsUsed } = computeAttainment([
      { projected: dec(100), actual: dec(50) },
      { projected: dec(100), actual: dec(80) },
      { projected: dec(100), actual: dec(70) },
    ]);
    expect(periodsUsed).toBe(3);
    expect(attainment).toBeCloseTo(200 / 300, 10);
  });

  it("weights unequal baselines by dollars, not by period: (310+0)/(310+300) = 0.5082", () => {
    // May ($310 baseline, fully earned) + April ($300 baseline, nothing).
    const { attainment } = computeAttainment([
      { projected: dec(310), actual: dec(310) },
      { projected: dec(300), actual: dec(0) },
    ]);
    expect(attainment).toBeCloseTo(310 / 610, 10);
  });

  it("clamps over-attainment to 1 (earned more than projected)", () => {
    const { attainment } = computeAttainment([
      { projected: dec(100), actual: dec(250) },
    ]);
    expect(attainment).toBe(1);
  });

  it("clamps a (theoretically impossible) negative actual to 0", () => {
    const { attainment } = computeAttainment([
      { projected: dec(100), actual: dec(-5) },
    ]);
    expect(attainment).toBe(0);
  });

  it("zero earned with a real baseline is honest 0 — NOT 'no history'", () => {
    const { attainment, periodsUsed } = computeAttainment([
      { projected: dec(300), actual: dec(0) },
    ]);
    expect(attainment).toBe(0);
    expect(periodsUsed).toBe(1);
  });

  it("skips zero-baseline periods (campaign didn't exist): only May counts", () => {
    // Campaign created May 1: March/April baselines are $0 and carry no
    // signal. May: $150 of a $310 baseline → 150/310.
    const { attainment, periodsUsed } = computeAttainment([
      { projected: dec(310), actual: dec(150) }, // May
      { projected: dec(0), actual: dec(0) }, // April — skipped
      { projected: dec(0), actual: dec(0) }, // March — skipped
    ]);
    expect(periodsUsed).toBe(1);
    expect(attainment).toBeCloseTo(150 / 310, 10);
  });

  it("no usable history → attainment null, periodsUsed 0 (never a fake number)", () => {
    const { attainment, periodsUsed } = computeAttainment([
      { projected: dec(0), actual: dec(0) },
      { projected: dec(0), actual: dec(40) }, // actual without baseline: no signal
    ]);
    expect(attainment).toBeNull();
    expect(periodsUsed).toBe(0);
  });

  it("empty period list → null", () => {
    expect(computeAttainment([]).attainment).toBeNull();
  });
});

// ── realisticEarnings ────────────────────────────────────────────────────────

describe("realisticEarnings", () => {
  it("projected $300 × attainment 0.6667 trailing ratio (2/3) = $200 exactly", () => {
    // Decimal × ratio: 300 × (200/300) — feed the exact ratio.
    const realistic = realisticEarnings(dec(300), 200 / 300);
    expect(realistic).not.toBeNull();
    expect(realistic!.toNumber()).toBeCloseTo(200, 9);
  });

  it("null attainment → null (UI shows '—', not $0)", () => {
    expect(realisticEarnings(dec(300), null)).toBeNull();
  });

  it("attainment 0 → honest $0 (history says they never post)", () => {
    expect(realisticEarnings(dec(300), 0)!.toString()).toBe("0");
  });

  it("attainment 1 → realistic equals projected", () => {
    expect(realisticEarnings(dec("457.50"), 1)!.toString()).toBe("457.5");
  });
});

// ── End-to-end composition: multiple brands, hand-computed ───────────────────

describe("multi-brand composition (hand-computed end-to-end)", () => {
  it("two brand deals + one no-history campaign compose per campaign", () => {
    const june = win("2026-06-01", "2026-06-30");

    // Brand A: dailyVideos 1, base pay $25, created 2026-01-01.
    //   Projected June: 1 × 30 × 25 = $750.
    //   Trailing months (31/30/31 days → $775/$750/$775 baselines), earned
    //   $500/$400/$650 → attainment = 1550/2300 = 0.673913…
    //   Realistic: 750 × 1550/2300 = $505.434…
    const aMax = maxPostsForPeriod({
      dailyVideos: 1,
      period: june,
      campaignCreatedAt: D("2026-01-01T00:00:00Z"),
    });
    expect(aMax).toBe(30);
    const aProjected = projectedEarnings(dec(25), aMax);
    expect(aProjected.toString()).toBe("750");
    const aAtt = computeAttainment([
      { projected: dec(775), actual: dec(500) },
      { projected: dec(750), actual: dec(400) },
      { projected: dec(775), actual: dec(650) },
    ]);
    expect(aAtt.attainment).toBeCloseTo(1550 / 2300, 10);
    const aRealistic = realisticEarnings(aProjected, aAtt.attainment);
    expect(aRealistic!.toNumber()).toBeCloseTo(750 * (1550 / 2300), 6);

    // Brand B: override-adjusted base pay $40 (campaign default was $25),
    //   dailyVideos 2, created 2026-06-16 00:00 → 15 days of June remain.
    //   Projected: 2 × 15 × 40 = $1,200. No trailing overlap → no history.
    const bMax = maxPostsForPeriod({
      dailyVideos: 2,
      period: june,
      campaignCreatedAt: D("2026-06-16T00:00:00Z"),
    });
    expect(bMax).toBe(30);
    const bProjected = projectedEarnings(dec(40), bMax);
    expect(bProjected.toString()).toBe("1200");
    const bAtt = computeAttainment(
      trailingPeriods("month", june).map((w) => ({
        projected: projectedEarnings(
          dec(40),
          maxPostsForPeriod({
            dailyVideos: 2,
            period: w,
            campaignCreatedAt: D("2026-06-16T00:00:00Z"),
          }),
        ),
        actual: dec(0),
      })),
    );
    expect(bAtt.attainment).toBeNull(); // not enough history — never faked
    expect(realisticEarnings(bProjected, bAtt.attainment)).toBeNull();

    // Headline totals (the route rounds once at the boundary):
    //   projected = 750 + 1200 = 1950
    //   realistic = only brands WITH history → A's 505.43.
    const totalProjected = aProjected.plus(bProjected);
    expect(totalProjected.toString()).toBe("1950");
    expect(Math.round(aRealistic!.toNumber() * 100) / 100).toBe(505.43);
  });
});
