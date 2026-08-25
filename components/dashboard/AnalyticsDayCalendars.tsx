"use client";

/**
 * Posts-by-day + Views-by-day ChartCards for the creator Analytics page.
 *
 * Data comes from the SAME analytics-bands payload CreatorAnalyticsBands
 * already fetches (cadence + viewsByPlatform). No extra query. Missing
 * view readings stay null in the grid; they are never painted as 0.
 *
 * The page-level time range is the series window (subtitle uses the same
 * span text as Earnings over time). The month pager only walks months that
 * exist in that series.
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
  const pager = (
    <MonthPager
      month={month}
      canPrev={canPrev}
      canNext={canNext}
      onPrev={() => canPrev && setMonth(prevMonthKey(month))}
      onNext={() => canNext && setMonth(nextMonthKey(month))}
    />
  );

  return (
    <div className="grid grid-cols-1 items-start gap-4 lg:grid-cols-2">
      <ChartCard
        title="Posts by day"
        subtitle={`Posts per day · ${span}`}
        icon={CalendarDays}
        accent="var(--chart-videos)"
        height="auto"
        delay={0.18}
        action={hasPosts ? pager : undefined}
        className={cardClassName}
      >
        {hasPosts ? (
          <MonthDayGrid cells={postCells} metric="posts" />
        ) : (
          <ChartEmpty
            icon={CalendarDays}
            {...chartEmptyCopy("posts", emptyInput)}
          />
        )}
      </ChartCard>

      <ChartCard
        title="Views by day"
        subtitle={`Views per day · ${span}`}
        icon={Eye}
        accent="var(--chart-views)"
        height="auto"
        delay={0.22}
        action={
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
        className={cardClassName}
      >
        {hasPosts ? (
          <MonthDayGrid cells={viewCells} metric="views" />
        ) : (
          <ChartEmpty
            icon={Eye}
            {...chartEmptyCopy("views", emptyInput)}
          />
        )}
      </ChartCard>
    </div>
  );
}
