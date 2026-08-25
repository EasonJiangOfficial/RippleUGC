"use client";

/**
 * Posts-by-day + Views-by-day in ONE ChartCard for the creator Analytics page.
 *
 * Data comes from the SAME analytics-bands payload CreatorAnalyticsBands
 * already fetches (cadence + viewsByPlatform). No extra query. Missing
 * view readings stay null in the grid; they are never painted as 0.
 *
 * The page-level time range is the series window (subtitle uses the same
 * span text as Earnings over time). The month pager only walks months that
 * exist in that series. Tabs switch which metric fills the same grid.
 */
import { useEffect, useMemo, useState } from "react";
import { CalendarDays, Eye } from "lucide-react";
import {
  ChartCard,
  ChartEmpty,
} from "@/app/community/dashboard/charts/chart-kit";
import { chartEmptyCopy } from "@/lib/community/chart-empty-copy";
import type { ChartEmptyInput } from "@/lib/community/chart-empty-copy";
import type {
  CadencePoint,
  ViewsByPlatformPoint,
} from "@/lib/community/dashboard-types";
import {
  buildMonthGrid,
  currentUtcMonthKey,
  defaultMonthKey,
  monthsCoveredBySeries,
  nextMonthKey,
  postsSeriesFromCadence,
  prevMonthKey,
  viewsSeriesFromBands,
} from "@/lib/analytics/month-day-grid";
import { MonthDayGrid, MonthPager } from "@/components/dashboard/MonthDayGrid";
import { ChartCardTabs } from "@/components/dashboard/ChartCardTabs";

type DayTab = "posts" | "views";

const DAY_TABS = [
  { value: "posts" as const, label: "Posts" },
  { value: "views" as const, label: "Views" },
];

export function AnalyticsDayCalendars({
  cadence,
  viewsByPlatform,
  span,
  emptyInput,
  cardClassName,
}: {
  cadence: readonly CadencePoint[];
  viewsByPlatform: readonly ViewsByPlatformPoint[];
  span: string;
  emptyInput: ChartEmptyInput;
  cardClassName?: string;
}) {
  const postsSeries = useMemo(
    () => postsSeriesFromCadence(cadence),
    [cadence],
  );
  const viewsSeries = useMemo(
    () => viewsSeriesFromBands(cadence, viewsByPlatform),
    [cadence, viewsByPlatform],
  );
  const months = useMemo(() => {
    const keys = monthsCoveredBySeries([...postsSeries, ...viewsSeries]);
    return keys.length > 0 ? keys : [currentUtcMonthKey()];
  }, [postsSeries, viewsSeries]);

  const [month, setMonth] = useState(() =>
    defaultMonthKey(months, currentUtcMonthKey()),
  );
  const [tab, setTab] = useState<DayTab>("posts");

  useEffect(() => {
    setMonth((current) =>
      months.includes(current)
        ? current
        : defaultMonthKey(months, currentUtcMonthKey()),
    );
  }, [months]);

  const hasPosts = cadence.some((d) => d.posts > 0);
  const now = useMemo(() => new Date(), []);
  const postCells = useMemo(
    () => buildMonthGrid(postsSeries, month, now),
    [postsSeries, month, now],
  );
  const viewCells = useMemo(
    () => buildMonthGrid(viewsSeries, month, now),
    [viewsSeries, month, now],
  );

  const idx = months.indexOf(month);
  const canPrev = idx > 0;
  const canNext = idx >= 0 && idx < months.length - 1;
  const isPosts = tab === "posts";

  return (
    <ChartCard
      title={isPosts ? "Posts by day" : "Views by day"}
      subtitle={
        isPosts ? `Posts per day · ${span}` : `Views per day · ${span}`
      }
      icon={isPosts ? CalendarDays : Eye}
      accent={isPosts ? "var(--chart-videos)" : "var(--chart-views)"}
      height="auto"
      delay={0.18}
      className={cardClassName}
      action={
        <ChartCardTabs
          options={DAY_TABS}
          value={tab}
          onChange={setTab}
          ariaLabel="Day metric"
          extra={
            hasPosts ? (
              <MonthPager
                month={month}
                canPrev={canPrev}
                canNext={canNext}
                onPrev={() => canPrev && setMonth(prevMonthKey(month))}
                onNext={() => canNext && setMonth(nextMonthKey(month))}
              />
            ) : undefined
          }
        />
      }
    >
      {hasPosts ? (
        <MonthDayGrid
          cells={isPosts ? postCells : viewCells}
          metric={isPosts ? "posts" : "views"}
        />
      ) : (
        <ChartEmpty
          icon={isPosts ? CalendarDays : Eye}
          {...chartEmptyCopy(isPosts ? "posts" : "views", emptyInput)}
        />
      )}
    </ChartCard>
  );
}
