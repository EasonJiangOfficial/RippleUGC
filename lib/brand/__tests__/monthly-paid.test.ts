/**
 * Unit tests for the brand monthly-PAID period math
 * (`lib/brand/monthly-paid.ts`) — the NUMERATOR half of cost-per-download,
 * proving it is summed over the SAME calendar-month period as the downloads
 * DENOMINATOR (`sumDownloadsForWindow`).
 *
 * Pinned invariants:
 *  - Paid is attributed to each post's `postedAt` CALENDAR MONTH (UTC), not a
 *    trailing-day bucket — so a 30d window's numerator covers only the current
 *    month and a 90d window's covers the trailing 3, matching `monthsForWindow`.
 *  - A cross-posted UnifiedVideo pays ONCE (best-views post), override-first;
 *    earnings-excluded posts pay $0; standalone posts each pay.
 *  - `sumPaidForMonths` mirrors `sumDownloadsForWindow`: sums only in-set months,
 *    clamps negative/NaN, returns 0 when nothing in the set has paid.
 *  - PERIOD COHERENCE: paid(window months) ÷ downloads(SAME window months) is a
 *    coherent ratio — the regression the old trailing-day numerator broke.
 */
import { describe, it, expect } from "vitest";
import {
  paidByMonth,
  sumPaidForMonths,
  monthKeyOf,
  type PaidPostRow,
  type PaidCampaignConfig,
} from "@/lib/brand/monthly-paid";
import {
  monthsForWindow,
  sumDownloadsForWindow,
  type DownloadsRow,
} from "@/lib/brand/monthly-downloads";

const NOW = new Date("2026-06-09T12:00:00Z");

/** $150/video flat-rate config on acc-1. */
const config150 = new Map<string, PaidCampaignConfig>([
  [
    "acc-1",
    {
      paymentPerVideo: 150,
      basePayMinViews: 0,
      viewBonuses: [],
      viewBonusMode: "MAX",
    },
  ],
]);

function post(overrides: Partial<PaidPostRow>): PaidPostRow {
  return {
    viewCount: 1000,
    postedAt: new Date("2026-06-05T12:00:00Z"),
    connectedAccountId: "acc-1",
    manualEarningsOverride: null,
    excludeFromEarnings: false,
    userId: "creator-a",
    unifiedVideoId: null,
    ...overrides,
  };
}

describe("monthKeyOf", () => {
  it("resolves the UTC calendar month (month is 1–12)", () => {
    expect(monthKeyOf(new Date("2026-06-05T12:00:00Z"))).toEqual({
      year: 2026,
      month: 6,
    });
  });
  it("uses UTC (a late-UTC-day instant stays in its UTC month)", () => {
    expect(monthKeyOf(new Date("2026-06-30T23:59:59Z"))).toEqual({
      year: 2026,
      month: 6,
    });
  });
});

describe("paidByMonth", () => {
  it("attributes each post's pay to its own calendar month", () => {
    const rows = paidByMonth(
      [
        post({ postedAt: new Date("2026-06-05T00:00:00Z") }),
        post({ postedAt: new Date("2026-05-20T00:00:00Z") }),
        post({ postedAt: new Date("2026-04-02T00:00:00Z") }),
      ],
      config150,
    );
    const byKey = Object.fromEntries(rows.map((r) => [`${r.year}-${r.month}`, r.paid]));
    expect(byKey["2026-6"]).toBe(150);
    expect(byKey["2026-5"]).toBe(150);
    expect(byKey["2026-4"]).toBe(150);
  });

  it("sums multiple posts within the same month", () => {
    const rows = paidByMonth(
      [
        post({ postedAt: new Date("2026-06-01T00:00:00Z") }),
        post({ postedAt: new Date("2026-06-28T00:00:00Z") }),
      ],
      config150,
    );
    expect(rows).toEqual([{ year: 2026, month: 6, paid: 300 }]);
  });

  it("pays a cross-posted UnifiedVideo ONCE, on its best-views post's month", () => {
    // Same UnifiedVideo posted in May (2000 views) + June (5000 views) — pays
    // once on the June (best-views) post's month.
    const rows = paidByMonth(
      [
        post({
          unifiedVideoId: "uv-1",
          viewCount: 2000,
          postedAt: new Date("2026-05-25T00:00:00Z"),
        }),
        post({
          unifiedVideoId: "uv-1",
          viewCount: 5000,
          postedAt: new Date("2026-06-03T00:00:00Z"),
        }),
      ],
      config150,
    );
    expect(rows).toEqual([{ year: 2026, month: 6, paid: 150 }]);
  });

  it("applies a manual override first (bypassing the rate)", () => {
    const rows = paidByMonth(
      [post({ manualEarningsOverride: 42, viewCount: 99999 })],
      config150,
    );
    expect(rows).toEqual([{ year: 2026, month: 6, paid: 42 }]);
  });

  it("excludes earnings-excluded posts ($0)", () => {
    const rows = paidByMonth([post({ excludeFromEarnings: true })], config150);
    expect(rows).toEqual([]);
  });

  it("pays $0 for a post on an account with no paying campaign", () => {
    const rows = paidByMonth(
      [post({ connectedAccountId: "acc-unknown" })],
      config150,
    );
    expect(rows).toEqual([{ year: 2026, month: 6, paid: 0 }]);
  });

  it("skips posts with a null postedAt (cannot place in a month)", () => {
    const rows = paidByMonth([post({ postedAt: null })], config150);
    expect(rows).toEqual([]);
  });
});

describe("sumPaidForMonths", () => {
  const rows = [
    { year: 2026, month: 6, paid: 150 },
    { year: 2026, month: 5, paid: 150 },
    { year: 2026, month: 4, paid: 150 },
    { year: 2026, month: 3, paid: 999 }, // out of the 90d set
  ];

  it("30d sums only the current month", () => {
    expect(sumPaidForMonths(rows, monthsForWindow("30d", NOW))).toBe(150);
  });

  it("90d sums the trailing 3 months and excludes older ones", () => {
    expect(sumPaidForMonths(rows, monthsForWindow("90d", NOW))).toBe(450);
  });

  it("returns 0 when no in-set month has paid", () => {
    expect(
      sumPaidForMonths(
        [{ year: 2024, month: 1, paid: 50 }],
        monthsForWindow("90d", NOW),
      ),
    ).toBe(0);
  });

  it("clamps negative / NaN paid defensively", () => {
    expect(
      sumPaidForMonths(
        [
          { year: 2026, month: 6, paid: -100 },
          { year: 2026, month: 5, paid: Number.NaN },
          { year: 2026, month: 4, paid: 200 },
        ],
        monthsForWindow("90d", NOW),
      ),
    ).toBe(200);
  });
});

describe("PERIOD COHERENCE — numerator + denominator cover the identical period", () => {
  // The brand's posts (paid) + entered downloads, both keyed by calendar month.
  const posts: PaidPostRow[] = [
    post({ postedAt: new Date("2026-06-05T00:00:00Z") }), // June: $150
    post({ postedAt: new Date("2026-05-20T00:00:00Z") }), // May:  $150
    post({ postedAt: new Date("2026-04-10T00:00:00Z") }), // April:$150
  ];
  const downloads: DownloadsRow[] = [
    { year: 2026, month: 6, downloads: 1000 },
    { year: 2026, month: 5, downloads: 2000 },
    { year: 2026, month: 4, downloads: 3000 },
  ];
  const paidRows = paidByMonth(posts, config150);

  it("30d: paid + downloads both cover ONLY June → coherent $150 / 1000", () => {
    const months = monthsForWindow("30d", NOW);
    const paid = sumPaidForMonths(paidRows, months);
    const dls = sumDownloadsForWindow(downloads, "30d", NOW);
    // Numerator = June paid only; denominator = June downloads only.
    expect(paid).toBe(150);
    expect(dls).toBe(1000);
    expect(paid / dls).toBeCloseTo(0.15, 5);
  });

  it("90d: paid + downloads both cover April+May+June → coherent $450 / 6000", () => {
    const months = monthsForWindow("90d", NOW);
    const paid = sumPaidForMonths(paidRows, months);
    const dls = sumDownloadsForWindow(downloads, "90d", NOW);
    expect(paid).toBe(450);
    expect(dls).toBe(6000);
    expect(paid / dls).toBeCloseTo(0.075, 5);
  });

  it("the SAME month set drives both sides (no trailing-day vs calendar-month mismatch)", () => {
    // Regression guard: the months used to sum paid are the EXACT months used to
    // sum downloads. Previously the numerator was a trailing-30/90-DAY sum (a
    // different period) while the denominator was calendar-month — incoherent.
    for (const w of ["30d", "90d"] as const) {
      const months = monthsForWindow(w, NOW);
      const paidKeys = new Set(months.map((m) => `${m.year}-${m.month}`));
      // Every paid month we count is one the downloads sum also counts (same set).
      const counted = paidRows.filter((r) =>
        paidKeys.has(`${r.year}-${r.month}`),
      );
      const dlsCounted = downloads.filter((r) =>
        paidKeys.has(`${r.year}-${r.month}`),
      );
      expect(counted.length).toBe(months.length);
      expect(dlsCounted.length).toBe(months.length);
    }
  });
});
