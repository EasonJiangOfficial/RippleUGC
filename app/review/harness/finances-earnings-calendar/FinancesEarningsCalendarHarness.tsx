"use client";

/**
 * Visual-verification harness for the Finances money calendar.
 * Fixture only. Renders the shipped EarningsCalendarView. No fetch.
 */
import { EarningsCalendarView } from "@/components/finances/EarningsCalendar";
import { MoneyLostCard } from "@/components/finances/MoneyLostCard";
import { UnifiedEarningsChart } from "@/components/finances/UnifiedEarningsChart";
import type { UnifiedChartPoint } from "@/lib/finances/earnings-report";
import {
  buildEarningsCalendar,
  computeMissedEarnings,
  type CalendarCampaignLine,
  type CalendarDealTarget,
  type CalendarEarningRow,
} from "@/lib/finances/earnings-calendar";

const NOW = new Date("2026-08-24T18:00:00");

function row(
  partial: Partial<CalendarEarningRow> & { postedAt: string },
): CalendarEarningRow {
  return {
    campaignId: "deal-1",
    campaignName: "Glow Serum",
    description: "hook take",
    totalViews: 0,
    basePay: 0,
    cpm: 0,
    bonus: 0,
    totalEarned: 0,
    tier: null,
    excluded: false,
    ...partial,
  };
}

const ROWS: CalendarEarningRow[] = [
  row({
    postedAt: "2026-08-03T14:00:00",
    totalViews: 412,
    totalEarned: 25,
  }),
  row({
    postedAt: "2026-08-10T14:00:00",
    totalViews: 0,
    totalEarned: 0,
  }),
  row({
    postedAt: "2026-08-12T14:00:00",
    campaignId: "deal-2",
    campaignName: "Night Cream",
    totalViews: 1800,
    totalEarned: 90,
  }),
  row({
    postedAt: "2026-08-18T14:00:00",
    totalViews: 2580,
    totalEarned: 140,
  }),
  row({
    postedAt: "2026-08-24T10:00:00",
    totalViews: 130,
    totalEarned: 40,
  }),
  // Money Lost fixture: a mixed month. Glow Serum (1/day) is met on these
  // days; Night Cream (1/day, joined Aug 5) is mostly missed, so most days
  // carry both a green earned line and a red lost line.
  ...["05", "06", "13", "14", "19", "20", "21"].map((d) =>
    row({ postedAt: `2026-08-${d}T15:00:00`, totalViews: 900, totalEarned: 30 }),
  ),
  // July history, so early-August days have a trailing rate to price at.
  row({ postedAt: "2026-07-28T15:00:00", totalViews: 700, totalEarned: 25 }),
];

const TARGETS: CalendarDealTarget[] = [
  {
    campaignId: "deal-1",
    dailyVideos: 1,
    createdAt: "2026-07-01T09:00:00",
    archivedAt: null,
  },
  {
    campaignId: "deal-2",
    dailyVideos: 1,
    createdAt: "2026-08-05T09:00:00",
    archivedAt: null,
  },
];

const LOSS = computeMissedEarnings({
  month: "2026-08",
  targets: TARGETS,
  rows: ROWS,
  contentRows: ROWS,
  now: NOW,
});

const LINES: CalendarCampaignLine[] = [
  {
    campaignId: "deal-1",
    campaignName: "Glow Serum",
    bonusDelta: 50,
    totalEarned: 255,
  },
  {
    campaignId: "deal-2",
    campaignName: "Night Cream",
    bonusDelta: 0,
    totalEarned: 90,
  },
];

const MODEL = buildEarningsCalendar({
  rows: ROWS,
  lines: LINES,
  month: "2026-08",
  now: NOW,
  thisMonth: 345,
  avgPerVideo: 69,
  loss: LOSS,
});

// `?state=empty` (owner, 2026-10-19: "money missed not posts missed"): a
// month with NO earnings anywhere. A retainer-only deal prices at its terms
// ($620 / 31 days = $20), a deal with no terms at Ripple's average ($18.40),
// so every completed day reads in dollars, never "N missed".
const EMPTY_TARGETS: CalendarDealTarget[] = [
  {
    campaignId: "deal-1",
    dailyVideos: 1,
    createdAt: "2026-07-01T09:00:00",
    archivedAt: null,
    retainerEnabled: true,
    retainerAmount: 620,
  },
  {
    campaignId: "deal-2",
    dailyVideos: 2,
    createdAt: "2026-07-01T09:00:00",
    archivedAt: null,
  },
];

const EMPTY_LOSS = computeMissedEarnings({
  month: "2026-08",
  targets: EMPTY_TARGETS,
  rows: [],
  contentRows: [],
  platformAvgPerVideo: 18.4,
  now: NOW,
});

const EMPTY_MODEL = buildEarningsCalendar({
  rows: [],
  lines: [],
  month: "2026-08",
  now: NOW,
  thisMonth: 0,
  avgPerVideo: 0,
  loss: EMPTY_LOSS,
});

// `?state=floor`: the last resort. A CPM-only deal (no base pay, no
// retainer), no pay history anywhere and Ripple's average unavailable: each
// miss prices at MIN_LOSS_RATE_PER_VIDEO, never "-$0".
const FLOOR_LOSS = computeMissedEarnings({
  month: "2026-08",
  targets: [
    {
      campaignId: "deal-cpm",
      dailyVideos: 2,
      createdAt: "2026-07-01T09:00:00",
      archivedAt: null,
    },
  ],
  rows: [],
  contentRows: [],
  platformAvgPerVideo: null,
  now: NOW,
});

const FLOOR_MODEL = buildEarningsCalendar({
  rows: [],
  lines: [],
  month: "2026-08",
  now: NOW,
  thisMonth: 0,
  avgPerVideo: 0,
  loss: FLOOR_LOSS,
});

// `?state=navigating` / `?state=july`: the pager went back one month. While
// July loads, August stays up with its grid dimmed and the label already reads
// Jul 2026; then July lands.
const JULY_ROWS: CalendarEarningRow[] = [
  row({ postedAt: "2026-07-07T15:00:00", totalViews: 640, totalEarned: 30 }),
  row({ postedAt: "2026-07-15T15:00:00", totalViews: 1200, totalEarned: 55 }),
  row({ postedAt: "2026-07-28T15:00:00", totalViews: 700, totalEarned: 25 }),
];
const JULY_MODEL = buildEarningsCalendar({
  rows: JULY_ROWS,
  lines: [{ campaignId: "deal-1", campaignName: "Glow Serum", bonusDelta: 0, totalEarned: 110 }],
  month: "2026-07",
  now: NOW,
  thisMonth: 110,
  avgPerVideo: 36.67,
  loss: null,
});

const TREND: UnifiedChartPoint[] = [
  { ts: Date.parse("2026-08-03T00:00:00Z"), week: "Aug 3", earnings: 25, bonus: 0, projected: 30 },
  { ts: Date.parse("2026-08-10T00:00:00Z"), week: "Aug 10", earnings: 40, bonus: 50, projected: 55 },
  { ts: Date.parse("2026-08-17T00:00:00Z"), week: "Aug 17", earnings: 180, bonus: 0, projected: 190 },
  { ts: Date.parse("2026-08-24T00:00:00Z"), week: "Aug 24", earnings: 40, bonus: 0, projected: 70 },
];

export function FinancesEarningsCalendarHarness({
  empty = false,
  floor = false,
  nav,
}: {
  empty?: boolean;
  floor?: boolean;
  nav?: "navigating" | "july";
}) {
  const loss = floor ? FLOOR_LOSS : empty ? EMPTY_LOSS : LOSS;
  const model =
    nav === "july" ? JULY_MODEL : floor ? FLOOR_MODEL : empty ? EMPTY_MODEL : MODEL;
  return (
    <div className="min-h-screen bg-[var(--background)] p-6">
      <div className="mx-auto max-w-[1120px] space-y-4">
        <h1 className="text-2xl font-bold text-themed">Finances</h1>
        <p className="text-themed-muted">Track your earnings across UGC deals.</p>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <MoneyLostCard
            now={NOW}
            loss={{ month: "2026-08", total: loss.total, missed: loss.missed }}
          />
        </div>
        <EarningsCalendarView
          model={model}
          month={nav ? "2026-07" : "2026-08"}
          busy={nav === "navigating"}
          canPrev
          canNext={nav != null}
          onPrev={() => undefined}
          onNext={() => undefined}
          overTime={
            <UnifiedEarningsChart
              data={TREND}
              view="current"
              onViewChange={() => undefined}
            />
          }
        />
      </div>
    </div>
  );
}
