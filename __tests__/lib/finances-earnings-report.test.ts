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
  monthSummaryLabel,
  type ReportCampaignLine,
  type ReportEarningRow,
} from "@/lib/finances/earnings-report";

// ── Fixtures ───────────────────────────────────────────────────────────────

function makeRow(opts: Partial<ReportEarningRow> = {}): ReportEarningRow {
  return {
    postedAt: "2026-03-02T10:00:00.000Z",
    campaignId: "camp-1",
    campaignName: "Campaign One",
    description: "a video",
    totalViews: 1000,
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
    expect(bonusRow[5]).toBe("30.00"); // Bonus column
    expect(bonusRow[6]).toBe("30.00"); // Total Earned column
    expect(bonusRow[7]).toBe("Aggregate");

    const totalColumn = body.reduce((sum, r) => sum + Number(r[6]), 0);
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
    expect(csv.split("\n")[0]).toBe(
      "Date,Campaign,Description,Views,Base Pay,Bonus,Total Earned,Tier",
    );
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
