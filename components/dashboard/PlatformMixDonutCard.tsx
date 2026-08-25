"use client";

/**
 * One platform-mix ChartCard: the donut, plus a Calendar tab for THAT
 * card's day series. Views by platform and Videos by platform stay two
 * cards. Tabs only switch presentation. Same SegmentedTabs chrome as
 * Finances Calendar | Over time.
 *
 * Missing view readings stay null in the grid (house dash). They are
 * never painted as 0.
 */
import { useEffect, useMemo, useState, type ReactNode } from "react";
import {
  CalendarDays,
  Clapperboard,
  PieChart as PieIcon,
} from "lucide-react";
import {
  ChartCard,
  Donut,
  fmtCompact,
  type DonutSlice,
} from "@/app/community/dashboard/charts/chart-kit";
import { ChartCardTabs } from "@/components/dashboard/ChartCardTabs";
import {
  MonthDayGrid,
  MonthPager,
  type MonthDayMetric,
} from "@/components/dashboard/MonthDayGrid";
import {
  buildMonthGrid,
  currentUtcMonthKey,
  defaultMonthKey,
  monthsCoveredBySeries,
  nextMonthKey,
  prevMonthKey,
  type SeriesDay,
} from "@/lib/analytics/month-day-grid";

export type PlatformDonutMetric = "views" | "videos";
type CardTab = "chart" | "calendar";

const CHART_CALENDAR_TABS = [
  { value: "chart" as const, label: "Chart" },
  { value: "calendar" as const, label: "Calendar" },
];

function metricCopy(metric: PlatformDonutMetric): {
  title: string;
  chartSubtitle: string;
  calendarSubtitle: (span: string) => string;
  accent: string;
  dayMetric: MonthDayMetric;
  centerLabel: string;
  ariaLabel: string;
  chartIcon: typeof PieIcon;
  integerCenter: boolean;
} {
  switch (metric) {
    case "views":
      return {
        title: "Views by platform",
        chartSubtitle: "Share of total views",
        calendarSubtitle: (span) => `Views per day · ${span}`,
        accent: "var(--chart-views)",
        dayMetric: "views",
        centerLabel: "total views",
        ariaLabel: "Views by platform view",
        chartIcon: PieIcon,
        integerCenter: false,
      };
    case "videos":
      return {
        title: "Videos by platform",
        chartSubtitle: "Posts published per platform",
        calendarSubtitle: (span) => `Posts per day · ${span}`,
        accent: "var(--chart-videos)",
        dayMetric: "posts",
        centerLabel: "total videos",
        ariaLabel: "Videos by platform view",
        chartIcon: Clapperboard,
        integerCenter: true,
      };
    default: {
      const _exhaustive: never = metric;
      return _exhaustive;
    }
  }
}

export function PlatformDonutCalendarCard({
  metric,
  slices,
  total,
  chartEmpty,
  calendarEmpty,
  calendarSeries,
  calendarHasData,
  span,
  delay,
  className,
  cardKey,
}: {
  metric: PlatformDonutMetric;
  slices: readonly DonutSlice[];
  total: number;
  chartEmpty: ReactNode;
  calendarEmpty: ReactNode;
  calendarSeries: readonly SeriesDay[];
  calendarHasData: boolean;
  span: string;
  delay?: number;
  className?: string;
  cardKey?: string;
}) {
  const copy = metricCopy(metric);
  const [tab, setTab] = useState<CardTab>("chart");
  const months = useMemo(() => {
    const keys = monthsCoveredBySeries(calendarSeries);
    return keys.length > 0 ? keys : [currentUtcMonthKey()];
  }, [calendarSeries]);
  const [month, setMonth] = useState(() =>
    defaultMonthKey(months, currentUtcMonthKey()),
  );

  useEffect(() => {
    setMonth((current) =>
      months.includes(current)
        ? current
        : defaultMonthKey(months, currentUtcMonthKey()),
    );
  }, [months]);

  const now = useMemo(() => new Date(), []);
  const cells = useMemo(
    () => buildMonthGrid(calendarSeries, month, now),
    [calendarSeries, month, now],
  );
  const idx = months.indexOf(month);
  const canPrev = idx > 0;
  const canNext = idx >= 0 && idx < months.length - 1;
  const isCalendar = tab === "calendar";
  const ChartIcon = copy.chartIcon;

  return (
    <ChartCard
      title={copy.title}
      subtitle={
        isCalendar ? copy.calendarSubtitle(span) : copy.chartSubtitle
      }
      icon={isCalendar ? CalendarDays : ChartIcon}
      accent={copy.accent}
      height={isCalendar ? "auto" : 280}
      delay={delay}
      className={className}
      cardKey={cardKey}
      action={
        <ChartCardTabs
          options={CHART_CALENDAR_TABS}
          value={tab}
          onChange={setTab}
          ariaLabel={copy.ariaLabel}
        />
      }
    >
      {isCalendar ? (
        calendarHasData ? (
          <div className="space-y-3">
            <div className="flex justify-end">
              <MonthPager
                month={month}
                canPrev={canPrev}
                canNext={canNext}
                onPrev={() => canPrev && setMonth(prevMonthKey(month))}
                onNext={() => canNext && setMonth(nextMonthKey(month))}
              />
            </div>
            <MonthDayGrid cells={cells} metric={copy.dayMetric} />
          </div>
        ) : (
          calendarEmpty
        )
      ) : slices.length === 0 ? (
        chartEmpty
      ) : (
        <Donut
          slices={[...slices]}
          centerValue={fmtCompact(total)}
          centerLabel={copy.centerLabel}
          valueFormatter={
            copy.integerCenter
              ? (n) => String(Math.round(n))
              : undefined
          }
        />
      )}
    </ChartCard>
  );
}
