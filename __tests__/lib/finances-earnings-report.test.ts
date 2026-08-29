/**
 * Tests for the pure chart/CSV/label helpers powering the finances page
 * (lib/finances/earnings-report.ts — consumed verbatim by
 * app/finances/page.tsx).
 *
 * The core invariant under test (Bugbot MEDIUM, PR #280): per-video rows
 * carry only base + CPM (or an override) while campaign view bonuses are a
 * per-campaign AGGREGATE — the chart and CSV must add each campaign's
 * `bonusDelta` so their totals reconcile with summary.totalEarned exactly.
 */
import { describe, it, expect } from "vitest";
import {
  buildEarningsChartData,
  buildEarningsCsv,
  buildUnifiedChartData,
  monthSummaryLabel,
  type ReportCampaignLine,
  type ReportEarningRow,
  type ReportProjectionBucket,
} from "@/lib/finances/earnings-report";

// ── Fixtures ───────────────────────────────────────────────────────────────

function makeRow(opts: Partial<ReportEarningRow> = {}): ReportEarningRow {
  return {
    postedAt: "2026-03-02T10:00:00.000Z",
    campaignId: "camp-1",
    campaignName: "Campaign One",
    description: "a video",
    totalViews: 1000,
    cpm: 0,
    basePay: 10,
    bonus: 0,
    totalEarned: 10,
    tier: null,
    excluded: false,
    ...opts,
  };
}

function makeLine(opts: Partial<ReportCampaignLine> = {}): ReportCampaignLine {
  return {
    campaignId: "camp-1",
    campaignName: "Campaign One",
    bonusDelta: 0,
    ...opts,
  };
}

function chartTotal(data: { earnings: number; bonus: number }[]): number {
  return data.reduce((sum, d) => sum + d.earnings + d.bonus, 0);
}

/** Parse the CSV body (skip header) into cell arrays. */
function csvBody(csv: string): string[][] {
  return csv
    .split("\n")
    .slice(1)
    .map((line) => line.split(","));
}

// ── Chart ──────────────────────────────────────────────────────────────────

describe("buildEarningsChartData", () => {
  it("chart total reconciles with summary.totalEarned when an aggregate bonus applies", () => {
    // Two $10 rows + a REPLACE bonus of $50 → summary.totalEarned = $50
    // (max(20, 50)); the rows alone only carry $20, the delta is $30.
    const rows = [
      makeRow({ postedAt: "2026-03-02T10:00:00.000Z", totalEarned: 10 }),
      makeRow({ postedAt: "2026-03-09T10:00:00.000Z", totalEarned: 10 }),
    ];
    const lines = [makeLine({ bonusDelta: 30 })];
    const summaryTotalEarned = 50;

    const data = buildEarningsChartData(rows, lines);
    expect(chartTotal(data)).toBeCloseTo(summaryTotalEarned, 2);
  });

  it("attributes each campaign's bonus to the week of its most recent non-excluded row", () => {
    const rows = [
      makeRow({ postedAt: "2026-03-02T10:00:00.000Z", totalEarned: 10 }),
      makeRow({ postedAt: "2026-03-09T10:00:00.000Z", totalEarned: 10 }),
      // Newer but EXCLUDED — must not become the bonus anchor.
      makeRow({
        postedAt: "2026-03-16T10:00:00.000Z",
        totalEarned: 0,
        excluded: true,
      }),
    ];
    const data = buildEarningsChartData(rows, [makeLine({ bonusDelta: 30 })]);

    // Two visible weeks only (the excluded row creates no bucket).
    expect(data).toHaveLength(2);
    const [first, last] = data;
    expect(first.bonus).toBe(0);
    expect(last.bonus).toBe(30); // bonus rides on the LAST contributing week
    expect(last.earnings).toBe(10);
  });

  it("keeps the bonuses of different campaigns on their own anchors", () => {
    const rows = [
      makeRow({
        campaignId: "camp-1",
        postedAt: "2026-03-02T10:00:00.000Z",
        totalEarned: 10,
      }),
      makeRow({
        campaignId: "camp-2",
        campaignName: "Campaign Two",
        postedAt: "2026-03-09T10:00:00.000Z",
        totalEarned: 5,
      }),
    ];
    const lines = [
      makeLine({ campaignId: "camp-1", bonusDelta: 30 }),
      makeLine({
        campaignId: "camp-2",
        campaignName: "Campaign Two",
        bonusDelta: 7,
      }),
    ];
    const data = buildEarningsChartData(rows, lines);

    expect(data[0].bonus).toBe(30); // camp-1's only (and latest) week
    expect(data[1].bonus).toBe(7); // camp-2's only (and latest) week
    expect(chartTotal(data)).toBeCloseTo(10 + 5 + 30 + 7, 2);
  });

  it("orders buckets chronologically regardless of the input row order", () => {
    const rows = [
      makeRow({ postedAt: "2026-03-09T10:00:00.000Z", totalEarned: 2 }),
      makeRow({ postedAt: "2026-02-02T10:00:00.000Z", totalEarned: 1 }),
      makeRow({ postedAt: "2026-03-23T10:00:00.000Z", totalEarned: 3 }),
    ];
    const data = buildEarningsChartData(rows, []);
    expect(data.map((d) => d.earnings)).toEqual([1, 2, 3]);
  });

  it("skips excluded rows and zero/absent bonus deltas", () => {
    const rows = [
      makeRow({ totalEarned: 10 }),
      makeRow({ postedAt: "2026-03-09T10:00:00.000Z", excluded: true, totalEarned: 99 }),
    ];
    // A stale client payload could lack bonusDelta entirely — treat as 0.
    const staleLine = { campaignId: "camp-1", campaignName: "Campaign One" };
    const data = buildEarningsChartData(rows, [
      staleLine as unknown as ReportCampaignLine,
    ]);
    expect(chartTotal(data)).toBe(10);
    expect(data.every((d) => d.bonus === 0)).toBe(true);
  });

  it("returns [] for no rows", () => {
    expect(buildEarningsChartData([], [makeLine({ bonusDelta: 30 })])).toEqual(
      [],
    );
  });
});

// ── CSV ────────────────────────────────────────────────────────────────────

describe("buildEarningsCsv", () => {
  it("appends one aggregate-bonus row per campaign so Total Earned sums to summary.totalEarned", () => {
    const rows = [
      makeRow({ totalEarned: 10 }),
      makeRow({ postedAt: "2026-03-09T10:00:00.000Z", totalEarned: 10 }),
    ];
    const csv = buildEarningsCsv(rows, [makeLine({ bonusDelta: 30 })]);
    const body = csvBody(csv);

    expect(body).toHaveLength(3); // 2 video rows + 1 aggregate-bonus row
    const bonusRow = body[2];
    expect(bonusRow[0]).toBe("2026-03-09"); // dated by latest contributing row
    expect(bonusRow[1]).toBe('"Campaign One"');
    expect(bonusRow[3]).toBe(""); // Views left empty — no double counting
    expect(bonusRow[5]).toBe("0.00"); // CPM column — an aggregate bonus has none
    expect(bonusRow[6]).toBe("30.00"); // Bonus column
    expect(bonusRow[7]).toBe("30.00"); // Total Earned column
    expect(bonusRow[8]).toBe("Aggregate");

    const totalColumn = body.reduce((sum, r) => sum + Number(r[7]), 0);
    expect(totalColumn).toBeCloseTo(50, 2); // reconciles with summary
  });

  it("adds no aggregate rows when no campaign has a bonus delta", () => {
    const csv = buildEarningsCsv(
      [makeRow({ totalEarned: 10 })],
      [makeLine({ bonusDelta: 0 })],
    );
    expect(csvBody(csv)).toHaveLength(1);
  });

  it("escapes quotes in descriptions and campaign names", () => {
    const csv = buildEarningsCsv(
      [
        makeRow({
          description: 'He said "wow", twice',
          campaignName: 'The "Big" Push',
        }),
      ],
      [],
    );
    expect(csv).toContain('"He said ""wow"", twice"');
    expect(csv).toContain('"The ""Big"" Push"');
  });

  it("keeps the header row intact", () => {
    const csv = buildEarningsCsv([makeRow()], []);
    // CPM sits between Base Pay and Bonus. Without it Base Pay + Bonus does
    // not equal Total Earned on a CPM deal, in the file the creator sends the
    // brand.
    expect(csv.split("\n")[0]).toBe(
      "Date,UGC Deal,Description,Views,Base Pay,CPM,Bonus,Total Earned,Tier",
    );
  });

  // ── CSV formula-injection guard ───────────────────────────────────────────
  it("a normal campaign name/description round-trips unchanged", () => {
    const csv = buildEarningsCsv(
      [makeRow({ campaignName: "Summer Launch", description: "a video" })],
      [],
    );
    const body = csvBody(csv);
    expect(body[0][1]).toBe('"Summer Launch"');
    expect(body[0][2]).toBe('"a video"');
  });

  it.each(["=cmd|' /C calc'!A1", "+1+1", "-2+3", "@SUM(1+1)", "\tSUM(1)"])(
    "neutralises a formula-leading description %j so Excel/Sheets treat it as text",
    (payload) => {
      const csv = buildEarningsCsv([makeRow({ description: payload })], []);
      const body = csvBody(csv);
      // Prefixed with a leading single quote inside the (still-quoted) cell —
      // the dangerous leading char is no longer the first character Excel sees.
      expect(body[0][2]).toBe(`"'${payload}"`);
      expect(body[0][2].startsWith('"=')).toBe(false);
      expect(body[0][2].startsWith('"+')).toBe(false);
      expect(body[0][2].startsWith('"-')).toBe(false);
      expect(body[0][2].startsWith('"@')).toBe(false);
    },
  );

  it("neutralises a formula-leading campaign name the same way", () => {
    const csv = buildEarningsCsv(
      [makeRow({ campaignName: "=HYPERLINK(\"http://evil\")" })],
      [],
    );
    expect(csv).toContain('"\'=HYPERLINK(""http://evil"")"');
  });

  it("a value needing BOTH the formula guard and comma/quote escaping gets both", () => {
    const csv = buildEarningsCsv(
      [makeRow({ description: '=cmd,"gotcha"' })],
      [],
    );
    const body = csvBody(csv);
    // Guarded first (leading ' ) then quote-escaped (comma stays inside the
    // quoted cell, embedded quotes doubled) — still exactly one CSV cell.
    expect(body).toHaveLength(1);
    expect(csv).toContain('"\'=cmd,""gotcha"""');
  });
});

// ── Unified Current + Projected chart data ─────────────────────────────────

describe("buildUnifiedChartData", () => {
  // June 2026 tiled weekly (the server's tileBucketWindows shape).
  const JUNE_BUCKETS: ReportProjectionBucket[] = [
    { start: "2026-06-01T00:00:00.000Z", end: "2026-06-07T23:59:59.999Z", projected: 350 },
    { start: "2026-06-08T00:00:00.000Z", end: "2026-06-14T23:59:59.999Z", projected: 350 },
    { start: "2026-06-15T00:00:00.000Z", end: "2026-06-21T23:59:59.999Z", projected: 350 },
    { start: "2026-06-22T00:00:00.000Z", end: "2026-06-28T23:59:59.999Z", projected: 350 },
    { start: "2026-06-29T00:00:00.000Z", end: "2026-06-30T23:59:59.999Z", projected: 100 },
  ];
  const NOW = new Date("2026-06-10T12:00:00.000Z"); // inside bucket 2

  it("buckets actual rows into the SERVER windows and carries projected verbatim", () => {
    const rows = [
      makeRow({ postedAt: "2026-06-02T10:00:00.000Z", totalEarned: 10 }),
      makeRow({ postedAt: "2026-06-06T10:00:00.000Z", totalEarned: 5 }),
      makeRow({ postedAt: "2026-06-09T10:00:00.000Z", totalEarned: 20 }),
    ];
    const data = buildUnifiedChartData(rows, [], JUNE_BUCKETS, NOW);

    expect(data).toHaveLength(5);
    expect(data[0].earnings).toBe(15); // Jun 2 + Jun 6
    expect(data[1].earnings).toBe(20); // Jun 9
    expect(data.map((d) => d.projected)).toEqual([350, 350, 350, 350, 100]);
    expect(data[0].ts).toBe(new Date(JUNE_BUCKETS[0].start).getTime());
  });

  it("future buckets carry null actuals (area stops at today), never a $0 floor", () => {
    const rows = [
      makeRow({ postedAt: "2026-06-02T10:00:00.000Z", totalEarned: 10 }),
    ];
    const data = buildUnifiedChartData(rows, [], JUNE_BUCKETS, NOW);

    // Bucket 2 contains today → real (zero) actuals still render…
    expect(data[1].earnings).toBe(0);
    // …buckets 3–5 start after today → null, but projected still present.
    for (const point of data.slice(2)) {
      expect(point.earnings).toBeNull();
      expect(point.bonus).toBeNull();
      expect(point.projected).toBeGreaterThan(0);
    }
  });

  it("attributes each campaign's bonusDelta to the bucket of its latest non-excluded row", () => {
    const rows = [
      makeRow({ postedAt: "2026-06-02T10:00:00.000Z", totalEarned: 10 }),
      makeRow({ postedAt: "2026-06-09T10:00:00.000Z", totalEarned: 10 }),
      // Newer but EXCLUDED — must not become the bonus anchor.
      makeRow({
        postedAt: "2026-06-10T10:00:00.000Z",
        totalEarned: 0,
        excluded: true,
      }),
    ];
    const data = buildUnifiedChartData(
      rows,
      [makeLine({ bonusDelta: 30 })],
      JUNE_BUCKETS,
      NOW,
    );

    expect(data[0].bonus).toBe(0);
    expect(data[1].bonus).toBe(30); // rides on the Jun 9 bucket
    // Reconciliation: chart total = rows (20) + delta (30).
    const total = data.reduce(
      (sum, d) => sum + (d.earnings ?? 0) + (d.bonus ?? 0),
      0,
    );
    expect(total).toBeCloseTo(50, 2);
  });

  it("skips excluded rows and rows outside every bucket (defensive)", () => {
    const rows = [
      makeRow({ postedAt: "2026-06-02T10:00:00.000Z", totalEarned: 10 }),
      makeRow({
        postedAt: "2026-06-03T10:00:00.000Z",
        totalEarned: 99,
        excluded: true,
      }),
      makeRow({ postedAt: "2026-05-20T10:00:00.000Z", totalEarned: 77 }), // pre-period
    ];
    const data = buildUnifiedChartData(rows, [], JUNE_BUCKETS, NOW);
    const total = data.reduce((sum, d) => sum + (d.earnings ?? 0), 0);
    expect(total).toBe(10);
  });

  it("a single bucket renders one sane point", () => {
    const data = buildUnifiedChartData(
      [makeRow({ postedAt: "2026-06-10T01:00:00.000Z", totalEarned: 12 })],
      [],
      [
        {
          start: "2026-06-10T00:00:00.000Z",
          end: "2026-06-10T23:59:59.999Z",
          projected: 25,
        },
      ],
      NOW,
    );
    expect(data).toHaveLength(1);
    expect(data[0].earnings).toBe(12);
    expect(data[0].projected).toBe(25);
  });

  it("returns [] with no buckets (All Time / incomplete custom range)", () => {
    expect(buildUnifiedChartData([makeRow()], [], [], NOW)).toEqual([]);
  });

  it("drops malformed buckets instead of charting NaN", () => {
    const data = buildUnifiedChartData(
      [],
      [],
      [
        { start: "not-a-date", end: "2026-06-07T23:59:59.999Z", projected: 1 },
        ...JUNE_BUCKETS,
      ],
      NOW,
    );
    expect(data).toHaveLength(5);
    expect(data.every((d) => Number.isFinite(d.projected))).toBe(true);
  });
});

// ── Month card label ───────────────────────────────────────────────────────

describe("monthSummaryLabel", () => {
  const now = new Date("2026-06-09T12:00:00Z");

  it("relabels to 'Latest Month' for a historical custom window", () => {
    expect(monthSummaryLabel("custom", "2026-02-28", now)).toBe("Latest Month");
  });

  it("keeps 'This Month' when the custom end is in the current month", () => {
    // Mid-day local timestamps so the assertion holds in any timezone.
    expect(monthSummaryLabel("custom", "2026-06-15T12:00:00", now)).toBe(
      "This Month",
    );
    expect(monthSummaryLabel("custom", "2026-06-05T12:00:00", now)).toBe(
      "This Month",
    );
  });

  it("keeps 'This Month' for non-custom periods and open-ended customs", () => {
    expect(monthSummaryLabel("all", "", now)).toBe("This Month");
    expect(monthSummaryLabel("year", "2026-01-31", now)).toBe("This Month");
    expect(monthSummaryLabel("custom", "", now)).toBe("This Month");
  });

  it("falls back to 'This Month' on an unparseable end date", () => {
    expect(monthSummaryLabel("custom", "not-a-date", now)).toBe("This Month");
  });
});
