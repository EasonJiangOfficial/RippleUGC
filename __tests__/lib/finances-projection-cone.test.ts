/**
 * Hand-computed unit tests for the projection-cone chart data
 * (lib/finances/projection-cone.ts) — the merged daily array behind the
 * Projected/Realistic lens chart on the finances page.
 *
 * Covers: cumulative actuals (incl. bonus-delta attribution + excluded /
 * out-of-window rows), today-anchoring of both dashed trajectories, linear
 * ramp endpoints and interior values, null-attainment omission of the
 * realistic series + cone band, anchor-exceeds-target flattening, and period
 * boundaries (fully past, fully future, today-as-last-day, single-day,
 * empty/inverted windows, custom partial ranges).
 */
import { describe, it, expect } from "vitest";
import {
  buildProjectionConeData,
  type ConeEarningRow,
  type ConeCampaignLine,
} from "@/lib/finances/projection-cone";

/** Local-midnight epoch for year/month(0-based)/day — matches startOfDay. */
const day = (y: number, m: number, d: number) => new Date(y, m, d).getTime();

const row = (
  postedAt: Date,
  totalEarned: number,
  campaignId: string | null = null,
  excluded = false,
): ConeEarningRow => ({
  postedAt: postedAt.toISOString(),
  campaignId,
  totalEarned,
  excluded,
});

/** June 1–30 2026, today = June 10 (mid-day — must clamp to day start). */
const JUNE = { start: new Date(2026, 5, 1), end: new Date(2026, 5, 30, 23, 59, 59, 999) };
const TODAY = new Date(2026, 5, 10, 12, 34, 56);

const JUNE_ROWS: ConeEarningRow[] = [
  row(new Date(2026, 5, 2, 9, 0), 50),
  row(new Date(2026, 5, 5, 18, 0), 30, "c1"),
  row(new Date(2026, 5, 10, 8, 0), 20, "c1"),
  row(new Date(2026, 5, 3), 999, null, true), // excluded — must not count
  row(new Date(2026, 4, 20), 500), // before the window — skipped
  row(new Date(2026, 5, 25), 777), // future-dated (defensive) — skipped
];
const JUNE_LINES: ConeCampaignLine[] = [
  { campaignId: "c1", bonusDelta: 10 }, // lands on c1's latest row day (Jun 10)
];

describe("buildProjectionConeData — standard month window", () => {
  const points = buildProjectionConeData({
    rows: JUNE_ROWS,
    lines: JUNE_LINES,
    period: JUNE,
    projectedTotal: 600,
    realisticTotal: 300,
    today: TODAY,
  });

  it("emits one contiguous point per period day", () => {
    expect(points).toHaveLength(30);
    expect(points[0].ts).toBe(day(2026, 5, 1));
    expect(points[29].ts).toBe(day(2026, 5, 30));
    for (let i = 1; i < points.length; i++) {
      expect(points[i].ts).toBeGreaterThan(points[i - 1].ts);
    }
  });

  it("accumulates actuals day by day, skipping excluded and out-of-window rows", () => {
    // Jun 1: $0 · Jun 2: +50 · Jun 5: +30 · Jun 10: +20 + $10 bonus = 110.
    expect(points[0].actual).toBe(0);
    expect(points[1].actual).toBe(50); // Jun 2
    expect(points[3].actual).toBe(50); // Jun 4 — carries forward
    expect(points[4].actual).toBe(80); // Jun 5
    expect(points[8].actual).toBe(80); // Jun 9
    expect(points[9].actual).toBe(110); // Jun 10 (today): 100 rows + 10 bonus
  });

  it("nulls actuals after today and projections before today", () => {
    for (let i = 0; i < 9; i++) {
      expect(points[i].projected).toBeNull();
      expect(points[i].realistic).toBeNull();
      expect(points[i].cone).toBeNull();
    }
    for (let i = 10; i < 30; i++) expect(points[i].actual).toBeNull();
  });

  it("anchors both trajectories at today's actual cumulative value", () => {
    expect(points[9].isToday).toBe(true);
    expect(points[9].projected).toBe(110);
    expect(points[9].realistic).toBe(110);
    expect(points[9].cone).toEqual([110, 110]); // zero-width cone start
    expect(points.filter((p) => p.isToday)).toHaveLength(1);
  });

  it("ramps linearly to the period-end targets", () => {
    // span = 29 − 9 = 20 days. Midpoint i=19: t = 0.5.
    expect(points[19].projected).toBe(110 + (600 - 110) * 0.5); // 355
    expect(points[19].realistic).toBe(110 + (300 - 110) * 0.5); // 205
    expect(points[29].projected).toBe(600);
    expect(points[29].realistic).toBe(300);
    expect(points[29].cone).toEqual([300, 600]);
  });

  it("keeps the cone as [realistic, projected] with realistic ≤ projected", () => {
    for (const p of points) {
      if (p.cone === null) continue;
      expect(p.cone[0]).toBe(p.realistic);
      expect(p.cone[1]).toBe(p.projected);
      expect(p.cone[0]).toBeLessThanOrEqual(p.cone[1]);
    }
  });
});

describe("null attainment — realistic omitted, never faked", () => {
  it("nulls realistic and the cone everywhere; projected still ramps", () => {
    const points = buildProjectionConeData({
      rows: JUNE_ROWS,
      lines: JUNE_LINES,
      period: JUNE,
      projectedTotal: 600,
      realisticTotal: null,
      today: TODAY,
    });
    expect(points.every((p) => p.realistic === null && p.cone === null)).toBe(true);
    expect(points[9].projected).toBe(110);
    expect(points[29].projected).toBe(600);
  });

  it("treats a non-finite realistic total as null (boundary validation)", () => {
    const points = buildProjectionConeData({
      rows: [],
      lines: [],
      period: JUNE,
      projectedTotal: 600,
      realisticTotal: Number.NaN,
      today: TODAY,
    });
    expect(points.every((p) => p.realistic === null && p.cone === null)).toBe(true);
  });
});

describe("anchor clamping — cumulative earnings never slope downward", () => {
  it("flattens both trajectories at the anchor when actuals already exceed targets", () => {
    const points = buildProjectionConeData({
      rows: JUNE_ROWS,
      lines: JUNE_LINES,
      period: JUNE,
      projectedTotal: 100, // < $110 already earned (bonuses excluded from projections)
      realisticTotal: 50,
      today: TODAY,
    });
    for (let i = 9; i < 30; i++) {
      expect(points[i].projected).toBe(110);
      expect(points[i].realistic).toBe(110);
      expect(points[i].cone).toEqual([110, 110]);
    }
  });

  it("treats a non-finite projected total as $0 and clamps it up to the anchor", () => {
    const points = buildProjectionConeData({
      rows: JUNE_ROWS,
      lines: JUNE_LINES,
      period: JUNE,
      projectedTotal: Number.NaN,
      realisticTotal: null,
      today: TODAY,
    });
    expect(points[29].projected).toBe(110);
  });
});

describe("period boundaries", () => {
  it("fully past period: actuals only, no projection or cone", () => {
    const points = buildProjectionConeData({
      rows: [row(new Date(2026, 4, 3), 40)],
      lines: [],
      period: { start: new Date(2026, 4, 1), end: new Date(2026, 4, 10, 23, 59, 59, 999) },
      projectedTotal: 600,
      realisticTotal: 300,
      today: TODAY, // June 10 — after the whole window
    });
    expect(points).toHaveLength(10);
    expect(points[2].actual).toBe(40);
    expect(points[9].actual).toBe(40);
    expect(points.every((p) => p.projected === null && p.realistic === null && p.cone === null)).toBe(true);
    expect(points.every((p) => !p.isToday)).toBe(true);
  });

  it("fully future period: cone from $0 at the first day, no actuals or Today marker", () => {
    const points = buildProjectionConeData({
      rows: [],
      lines: [],
      period: { start: new Date(2026, 6, 1), end: new Date(2026, 6, 10, 23, 59, 59, 999) },
      projectedTotal: 90,
      realisticTotal: 45,
      today: TODAY, // June 10 — before the whole window
    });
    expect(points).toHaveLength(10);
    expect(points.every((p) => p.actual === null)).toBe(true);
    expect(points.every((p) => !p.isToday)).toBe(true);
    expect(points[0].projected).toBe(0);
    expect(points[0].realistic).toBe(0);
    expect(points[9].projected).toBe(90);
    expect(points[9].realistic).toBe(45);
    expect(points[3].projected).toBe(30); // 90 × 3/9
  });

  it("today is the last period day: the ramp collapses to the targets at that point", () => {
    const points = buildProjectionConeData({
      rows: [row(new Date(2026, 5, 4), 25)],
      lines: [],
      period: { start: new Date(2026, 5, 1), end: new Date(2026, 5, 10, 23, 59, 59, 999) },
      projectedTotal: 200,
      realisticTotal: 120,
      today: TODAY, // June 10 = last day
    });
    expect(points).toHaveLength(10);
    expect(points[9].actual).toBe(25);
    expect(points[9].projected).toBe(200); // "by end of today"
    expect(points[9].realistic).toBe(120);
    expect(points[8].projected).toBeNull(); // ramp exists only at today
  });

  it("single-day period (the Today lens): one degenerate point", () => {
    const points = buildProjectionConeData({
      rows: [row(new Date(2026, 5, 10, 6, 0), 15)],
      lines: [],
      period: { start: new Date(2026, 5, 10), end: new Date(2026, 5, 10, 23, 59, 59, 999) },
      projectedTotal: 40,
      realisticTotal: 20,
      today: TODAY,
    });
    expect(points).toHaveLength(1);
    expect(points[0].actual).toBe(15);
    expect(points[0].projected).toBe(40);
    expect(points[0].isToday).toBe(true);
  });

  it("inverted window returns an empty array", () => {
    expect(
      buildProjectionConeData({
        rows: [],
        lines: [],
        period: { start: new Date(2026, 5, 10), end: new Date(2026, 5, 1) },
        projectedTotal: 100,
        realisticTotal: null,
        today: TODAY,
      }),
    ).toEqual([]);
  });

  it("custom partial range mid-period: cumulative restarts at the range start", () => {
    // Custom June 8–14 — only the Jun 10 row (+bonus) is inside the range.
    const points = buildProjectionConeData({
      rows: JUNE_ROWS,
      lines: JUNE_LINES,
      period: { start: new Date(2026, 5, 8), end: new Date(2026, 5, 14, 23, 59, 59, 999) },
      projectedTotal: 70,
      realisticTotal: 35,
      today: TODAY,
    });
    expect(points).toHaveLength(7);
    expect(points[0].actual).toBe(0); // Jun 8 — Jun 2/5 rows are outside
    expect(points[2].actual).toBe(30); // Jun 10: $20 row + $10 bonus
    expect(points[2].projected).toBe(30); // anchored
    expect(points[6].projected).toBe(70);
    expect(points[6].realistic).toBe(35);
    expect(points[4].projected).toBe(50); // 30 + 40 × 2/4
  });
});

describe("empty state — no actuals yet in the period", () => {
  it("draws a $0 actual baseline up to today and a cone from $0", () => {
    const points = buildProjectionConeData({
      rows: [],
      lines: [],
      period: JUNE,
      projectedTotal: 600,
      realisticTotal: 300,
      today: TODAY,
    });
    for (let i = 0; i <= 9; i++) expect(points[i].actual).toBe(0);
    expect(points[9].projected).toBe(0); // anchored at $0
    expect(points[9].cone).toEqual([0, 0]);
    expect(points[29].projected).toBe(600);
    expect(points[29].realistic).toBe(300);
  });
});

describe("bonus-delta attribution and money hygiene", () => {
  it("falls back to the newest visible row when a bonus campaign has no rows", () => {
    const points = buildProjectionConeData({
      rows: [row(new Date(2026, 5, 2), 50), row(new Date(2026, 5, 6), 10)],
      lines: [{ campaignId: "ghost", bonusDelta: 7 }],
      period: JUNE,
      projectedTotal: 600,
      realisticTotal: null,
      today: TODAY,
    });
    expect(points[1].actual).toBe(50); // Jun 2
    expect(points[5].actual).toBe(67); // Jun 6: 60 + 7 fallback-attributed
  });

  it("drops bonus deltas entirely when no row is visible (nothing to anchor on)", () => {
    const points = buildProjectionConeData({
      rows: [row(new Date(2026, 5, 3), 999, "c1", true)],
      lines: [{ campaignId: "c1", bonusDelta: 25 }],
      period: JUNE,
      projectedTotal: 600,
      realisticTotal: null,
      today: TODAY,
    });
    expect(points[9].actual).toBe(0);
  });

  it("skips rows with unparseable dates and non-finite amounts", () => {
    const points = buildProjectionConeData({
      rows: [
        { postedAt: "not-a-date", campaignId: null, totalEarned: 50, excluded: false },
        { postedAt: new Date(2026, 5, 4).toISOString(), campaignId: null, totalEarned: Number.NaN, excluded: false },
      ],
      lines: [],
      period: JUNE,
      projectedTotal: 100,
      realisticTotal: null,
      today: TODAY,
    });
    expect(points[9].actual).toBe(0);
  });

  it("rounds ramp values to whole cents", () => {
    // 4-day window starting today: span 3, target 100 → 0, 33.33, 66.67, 100.
    const points = buildProjectionConeData({
      rows: [],
      lines: [],
      period: { start: new Date(2026, 5, 10), end: new Date(2026, 5, 13, 23, 59, 59, 999) },
      projectedTotal: 100,
      realisticTotal: null,
      today: TODAY,
    });
    expect(points.map((p) => p.projected)).toEqual([0, 33.33, 66.67, 100]);
  });
});
