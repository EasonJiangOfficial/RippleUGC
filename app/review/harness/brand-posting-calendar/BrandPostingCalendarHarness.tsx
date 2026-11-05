"use client";

/**
 * Visual-verification harness: the brand dashboard's month posting calendar
 * inside its Trends ChartCard, August 2026, with all six intensity buckets.
 *
 * Max is 10 posts, so 1-2 → bucket 1, 3-4 → 2, 5-6 → 3, 7-8 → 4, 9-10 → 5.
 * Fixture only. No fetch. Gated out of production by the page.
 */
import { CalendarDays } from "lucide-react";
import { ChartCard } from "@/app/community/dashboard/charts/chart-kit";
import { MonthPostingCalendar } from "@/components/charts/MonthPostingCalendar";
import type { CadenceDay } from "@/lib/brand/creator-cadence";

const COUNTS: Record<number, number> = {
  3: 1, 4: 2, 5: 3, 6: 4, 7: 5, 10: 6, 11: 7, 12: 8, 13: 9, 14: 10,
  17: 2, 18: 4, 19: 6, 20: 8, 24: 1, 25: 3, 26: 10,
};

const DAYS: CadenceDay[] = Array.from({ length: 31 }, (_, i) => ({
  date: `2026-08-${String(i + 1).padStart(2, "0")}`,
  count: COUNTS[i + 1] ?? 0,
}));

const STATS = {
  activeDays: DAYS.filter((d) => d.count > 0).length,
  totalPosts: DAYS.reduce((sum, d) => sum + d.count, 0),
  peakDay: Math.max(...DAYS.map((d) => d.count)),
};

export function BrandPostingCalendarHarness() {
  return (
    <div className="min-h-screen bg-[var(--background)] p-6">
      <div className="mx-auto max-w-[1120px] space-y-5">
        <p className="text-label text-themed-dim">Brand dashboard</p>
        <h1 className="text-lg font-semibold text-themed">Posting calendar</h1>
        <div className="grid grid-cols-1 items-start gap-4 lg:grid-cols-3">
          <ChartCard
            title="Posting cadence"
            subtitle="Month-by-month · all tracked history"
            icon={CalendarDays}
            height="auto"
          >
            <h4 className="mb-2 text-caption text-themed">All Creators Videos Calendar</h4>
            <MonthPostingCalendar
              month="2026-08"
              days={DAYS}
              stats={STATS}
              onPrevMonth={() => {}}
              onNextMonth={() => {}}
              canPrev
              canNext={false}
            />
          </ChartCard>
        </div>
      </div>
    </div>
  );
}
