"use client";

/**
 * Visual-verification harness for the Finances money calendar.
 * Fixture only. Renders the shipped EarningsCalendarView. No fetch.
 */
import { EarningsCalendarView } from "@/components/finances/EarningsCalendar";
import { UnifiedEarningsChart } from "@/components/finances/UnifiedEarningsChart";
import type { UnifiedChartPoint } from "@/lib/finances/earnings-report";
import {
  buildEarningsCalendar,
  type CalendarCampaignLine,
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
];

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
});

const TREND: UnifiedChartPoint[] = [
  { ts: Date.parse("2026-08-03T00:00:00Z"), week: "Aug 3", earnings: 25, bonus: 0, projected: 30 },
  { ts: Date.parse("2026-08-10T00:00:00Z"), week: "Aug 10", earnings: 40, bonus: 50, projected: 55 },
  { ts: Date.parse("2026-08-17T00:00:00Z"), week: "Aug 17", earnings: 180, bonus: 0, projected: 190 },
  { ts: Date.parse("2026-08-24T00:00:00Z"), week: "Aug 24", earnings: 40, bonus: 0, projected: 70 },
];

export function FinancesEarningsCalendarHarness() {
  return (
    <div className="min-h-screen bg-[var(--background)] p-6">
      <div className="mx-auto max-w-[1120px] space-y-4">
        <h1 className="text-2xl font-bold text-themed">Finances</h1>
        <p className="text-themed-muted">Track your earnings across UGC deals.</p>
        <EarningsCalendarView
          model={MODEL}
          month="2026-08"
          canPrev
          canNext={false}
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
