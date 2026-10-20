"use client";

/**
 * Finances money calendar: month grid of paid / unpaid / unknown days plus
 * sidebar stats, By UGC Deal bars, and highlight blocks.
 *
 * Fetches GET /api/finances?start=&end= for the displayed LOCAL month, with
 * the month's projection params (Projected income). Day $ is row.totalEarned + bonusDelta on the deal's
 * latest contributing day (lib/finances/earnings-calendar.ts). Unknown
 * readings render the no-reading glyph, never a fake $0.
 *
 * Money Lost (owner, 2026-10-17; dollars only since 2026-10-19): a second
 * read of the trailing LOSS_RATE_WINDOW_DAYS + month span, plus server-side
 * prior sums and Ripple's average, prices each completed day's missed
 * daily-target videos (computeMissedEarnings) at the first rate that exists
 * (30-day, all-time, deal terms, creator, Ripple average). It is an ESTIMATE
 * shown in red and never joins a total; the month paints without waiting for
 * it, and if that read fails the calendar renders without it.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ComponentProps, CSSProperties, ReactNode } from "react";
import {
  Calendar,
  ChevronLeft,
  ChevronRight,
  Eye,
  Scissors,
  TrendingDown,
  TrendingUp,
  Video,
} from "lucide-react";
import { Card } from "@/components/shadcn/card";
import {
  ChartCard,
  ChartEmpty,
} from "@/app/community/dashboard/charts/chart-kit";
import { ChartCardTabs } from "@/components/dashboard/ChartCardTabs";
import { MeaningIcon } from "@/components/ui/MeaningIcon";
import { iconMeaningColor, iconMeaningTint } from "@/lib/design/icon-meaning";
import { formatViewCount } from "@/lib/format-views";
import {
  buildEarningsCalendar,
  computeMissedEarnings,
  formatDayMoney,
  formatLossMoney,
  formatLossMoneyCompact,
  LOSS_RATE_WINDOW_DAYS,
  formatHighlightDate,
  formatLocalMonthHeading,
  localMonthKey,
  localMonthRange,
  nextLocalMonthKey,
  prevLocalMonthKey,
  type CalendarCampaignLine,
  type CalendarContentRow,
  type CalendarDealTarget,
  type CalendarEarningRow,
  type DayLoss,
  type EarningsCalendarModel,
  type MonthLoss,
} from "@/lib/finances/earnings-calendar";
import { useEditorT } from "@/lib/i18n/useEditorLocale";

/**
 * ⚠️ KEYS, NOT COPY. English repeats two initials (S, T), so there are seven
 * entries rather than five; `useEditorT` resolves each one, and outside
 * `EditorLocaleProvider` it resolves to exactly the English it always was.
 */
const WEEKDAY_HEADERS = [
  "calendar.weekday.sun",
  "calendar.weekday.mon",
  "calendar.weekday.tue",
  "calendar.weekday.wed",
  "calendar.weekday.thu",
  "calendar.weekday.fri",
  "calendar.weekday.sat",
] as const;

type EarningsTab = "calendar" | "trend";

function fmtMoney(n: number): string {
  return n.toLocaleString("en-US", { style: "currency", currency: "USD" });
}

/** The loss red, and its washes. Status colour, not an icon meaning. */
const LOSS = "var(--color-danger)";
const lossTint = (percent: number) =>
  `color-mix(in srgb, var(--color-danger) ${percent}%, transparent)`;

/**
 * ═══ ONE CALENDAR, TWO AUDIENCES ═══════════════════════════════════════════
 * Owner, 2026-08-27: *"bring over the finance earnign claendar from creator
 * side and adapt it to editors side earnings"*. The grid, the money tint, the
 * pager and the highlight walk are IDENTICAL for both, so the component is
 * shared and only the vocabulary and the creator-only tiles are switched here.
 *
 * ⚠️ THE ABSENT TILES ARE ABSENT, NOT BLANK. An editor has no view count and no
 * projected income: rendering those tiles as a dash would claim we measured
 * something and got nothing. `showViewsToday` / `showProjection` remove them.
 *
 * ONE HOME PER FIGURE (owner, 2026-10-20: "dont have ui repeating same info
 * multiple times"). `finances` is the creator calendar mounted on /finances,
 * whose top row already has "Avg per Video": `showAvg` drops the side panel's
 * Avg / video there, and `showDeals` its "By UGC Deal" list (the page's own
 * "Earnings by UGC Deal" card sits right below it). The month's earned total
 * lives only in the stat row's "Income earned so far" (the side panel's
 * "This month" repeated it).
 *
 * One table, one switch. Spelling "is this the editor one?" a second time
 * inside the JSX is exactly how a shared surface drifts apart.
 */
const CALENDAR_VARIANTS = {
  creator: {
    countIcon: Video,
    countLabel: "calendar.stat.postsToday",
    avgLabel: "calendar.stat.avgPerVideo",
    avgLabelIn: "calendar.stat.avgPerVideoIn",
    dayCountKey: "calendar.dayCount.posts",
    showViewsToday: true,
    showProjection: true,
    showAvg: true,
    showDeals: true,
  },
  finances: {
    countIcon: Video,
    countLabel: "calendar.stat.postsToday",
    avgLabel: "calendar.stat.avgPerVideo",
    avgLabelIn: "calendar.stat.avgPerVideoIn",
    dayCountKey: "calendar.dayCount.posts",
    showViewsToday: true,
    showProjection: true,
    showAvg: false,
    showDeals: false,
  },
  editor: {
    countIcon: Scissors,
    countLabel: "calendar.stat.jobsToday",
    avgLabel: "calendar.stat.avgPerJob",
    avgLabelIn: "calendar.stat.avgPerJobIn",
    dayCountKey: "calendar.dayCount.jobs",
    showViewsToday: false,
    showProjection: false,
    showAvg: true,
    showDeals: true,
  },
} as const;

/**
 * The grid's floor: six 72px weeks and their five 6px gaps. Every month
 * draws only its own weeks and stretches them to this height, so the card
 * never changes height when the pager moves (owner, 2026-10-20) and a
 * five-week month carries no blank sixth row.
 */
const GRID_MIN_HEIGHT = 6 * 72 + 5 * 6;

/** Three deal rows (13px caption + 2px + 6px bar, 8px apart): the list's
 *  fixed height beside the grid from lg (D3). Below lg the panel stacks
 *  under the grid, so it sizes to its rows: a held height there was a
 *  visible dead band (review, 2026-10-20). More than three rows scroll. */
const DEAL_LIST_HEIGHT = "max-h-[5.5rem] lg:h-[5.5rem]";

const NUDGE_CLASS =
  "rounded-lg border px-2.5 py-2 text-caption font-semibold leading-snug";
const NUDGE_STYLE = {
  color: LOSS,
  borderColor: lossTint(30),
  background: lossTint(8),
} as const;

/** A single deal whose earnings ARE the month's total: its row only repeats
 *  "Income earned so far" (owner, 2026-10-20), so the list is not drawn. */
const soloDeal = (m: EarningsCalendarModel) =>
  m.byDeal.length === 1 &&
  m.sidebar.thisMonth != null &&
  m.byDeal[0]!.earnings === m.sidebar.thisMonth;

/** Today's side-panel figures, whatever month the pager shows. */
export type CalendarTodayStats = Pick<
  EarningsCalendarModel["sidebar"],
  "viewsToday" | "postsToday"
>;

/**
 * A figure whose month has not landed yet: a quiet bar in the value's own
 * line, so nothing shifts when the number arrives and no other month's number
 * stands under this month's label.
 */
function Pending({ className = "h-3 w-12" }: { className?: string }) {
  return (
    <span
      aria-hidden
      data-testid="figure-pending"
      className={`inline-block rounded align-middle bg-[var(--surface-hover)] ${className}`}
    />
  );
}

export type EarningsCalendarVariant = keyof typeof CALENDAR_VARIANTS;

/** A header icon drawn from sm up only, beside a title that is too. */
function smOnly(Icon: typeof Calendar) {
  function SmOnlyIcon({ className = "", ...rest }: ComponentProps<typeof Calendar>) {
    return <Icon {...rest} className={`hidden sm:block ${className}`} />;
  }
  return SmOnlyIcon;
}
const CalendarIconSm = smOnly(Calendar);
const TrendingUpIconSm = smOnly(TrendingUp);

export function EarningsCalendarView({
  model,
  month,
  canPrev,
  canNext,
  onPrev,
  onNext,
  overTime,
  variant = "creator",
  pending = false,
  lossPending = false,
  frame,
  gridError,
  projected,
  todayStats,
  todayPending = false,
}: {
  model: EarningsCalendarModel;
  month: string;
  canPrev: boolean;
  canNext: boolean;
  onPrev: () => void;
  onNext: () => void;
  overTime?: ReactNode;
  /** "editor" swaps the vocabulary and drops the tiles an editor has no data for. */
  variant?: EarningsCalendarVariant;
  /**
   * `month` is still loading. `model` is that month's EMPTY frame (right
   * weekday offset, day count, today outline); every figure is a placeholder.
   */
  pending?: boolean;
  /** The month's Money Lost read has not landed: its value is a placeholder. */
  lossPending?: boolean;
  /**
   * The last settled month, for layout only while `pending`: which side-panel
   * rows exist and how many deal rows to hold. None of its figures render.
   */
  frame?: EarningsCalendarModel;
  /** `month` failed to load: said inside the grid area, the pager keeps working. */
  gridError?: string;
  /**
   * The month's projected income (GET /api/finances projection, the Finances
   * page's own number). undefined = still loading, null = the read failed:
   * both render "—" in that card only. Display only.
   */
  projected?: number | null;
  /**
   * Today's figures for a month that is not the current one: the "today"
   * rows stay about today (D5). undefined there = not known, a dash.
   */
  todayStats?: CalendarTodayStats;
  /** `todayStats` is being re-read (a revision): a placeholder, not a dash. */
  todayPending?: boolean;
}) {
  const t = useEditorT("earnings");
  const maxDeal = model.byDeal[0]?.earnings ?? 0;
  const v = CALENDAR_VARIANTS[variant];
  const { highlights: h, sidebar } = model;
  const [tab, setTab] = useState<EarningsTab>("calendar");
  const isCalendar = tab === "calendar" || !overTime;
  const isCurrentMonth = month === localMonthKey();
  // A failed month has no figures: every value is a dash, never an invented
  // $0.00, 0 or "none yet" (only the grid says why).
  const failed = gridError != null;
  const earningsTabs = [
    { value: "calendar" as const, label: t("calendar.tab.calendar") },
    { value: "trend" as const, label: t("calendar.tab.overTime") },
  ];

  const monthName = formatLocalMonthHeading(month);
  // ⚠️ While `pending`, the grid is THIS month's frame and every figure is a
  // placeholder: no other month's number ever stands under this label.
  const layout = pending ? (frame ?? model) : model;
  const loss = model.loss;
  // The Lost row holds its place while its read is out if the last settled
  // month had one, so the panel does not jump when the estimate lands.
  // A failed month keeps the row too (as a dash), so the card does not shrink.
  const showLossRow =
    loss != null || ((pending || lossPending || failed) && frame?.loss != null);
  // A re-read's carried-over estimate is pre-edit: it waits like a new one.
  const lossValuePending = pending || lossPending;
  // Today's nudge only ever belongs to the current month, and only its own
  // figure: while pending, the slot is held with no amount in it.
  const nudge =
    isCurrentMonth && !lossValuePending && loss?.today && loss.today.amount > 0
      ? loss.today
      : null;
  // An absent nudge holds its slot only while the current month is pending
  // and the last settled frame had one, so the panel does not jump when it
  // lands. A settled month with no nudge holds nothing: below lg that slot
  // was a visible dead band under the Lost row (review, 2026-10-20).
  const nudgeHold =
    !nudge && showLossRow && isCurrentMonth && lossValuePending && (frame?.loss?.today?.amount ?? 0) > 0
      ? "invisible"
      : null;
  const cells = [...model.days];
  while (cells.length % 7 !== 0) cells.push({ ...PAD_DAY });
  // undefined = still loading (placeholder), null = not known (dash).
  const today: CalendarTodayStats | null | undefined = isCurrentMonth
    ? pending
      ? undefined
      : failed
        ? null
        : sidebar
    : todayPending
      ? undefined
      : (todayStats ?? null);
  // A solo deal's row only repeats "Income earned so far": not drawn (and
  // no space held). `showDeals` is off on /finances (D4).
  const hideDeals = !failed && soloDeal(layout);

  // aria-disabled, not disabled: the arrow just clicked into the current
  // month keeps focus (a disabled button drops it to <body>), and the month
  // label is a live region, so the change is announced.
  const pagerButton =
    "inline-flex h-7 w-6 sm:w-7 items-center justify-center rounded-md text-themed-muted hover:bg-[var(--surface-hover)] hover:text-themed aria-disabled:cursor-default aria-disabled:opacity-30 aria-disabled:hover:bg-transparent";
  const pager = (
    <div className="flex items-center gap-0.5 sm:gap-1" role="group" aria-label={t("calendar.pager.ariaLabel")}>
      <button
        type="button"
        aria-label={t("calendar.pager.prev")}
        aria-disabled={!canPrev || undefined}
        onClick={canPrev ? onPrev : undefined}
        className={pagerButton}
      >
        <ChevronLeft className="h-3.5 w-3.5" />
      </button>
      {/* Below `sm` the fixed label width and wide buttons squeezed the card
          title to "Earnings calen..." at 390px; they only matter on desktop. */}
      <span
        aria-live="polite"
        className="whitespace-nowrap sm:min-w-[4.75rem] text-center text-label tabular-nums text-themed"
      >
        {formatLocalMonthHeading(month)}
      </span>
      <button
        type="button"
        aria-label={t("calendar.pager.next")}
        aria-disabled={!canNext || undefined}
        onClick={canNext ? onNext : undefined}
        className={pagerButton}
      >
        <ChevronRight className="h-3.5 w-3.5" />
      </button>
    </div>
  );

  // At 390px the tabs and pager leave the title ~5 characters ("Earni..."):
  // below sm, with tabs, the title is read out but not drawn, because the
  // active tab ("Calendar" / "Over time") already names the view.
  const fullTitle = isCalendar ? t("calendar.title") : t("calendar.overTime.title");
  const cardTitle = overTime ? (
    <span className="sr-only sm:not-sr-only">{fullTitle}</span>
  ) : (
    fullTitle
  );

  return (
    <ChartCard
      title={cardTitle}
      /* The calendar carries no subtitle: the month pager in `action` already
         names the period, so a second line only repeated it. */
      subtitle={isCalendar ? undefined : t("calendar.overTime.subtitle")}
      // Below sm with tabs the title is not drawn, so neither is its icon: a
      // lone glyph beside the tabs read as an orphan.
      icon={
        overTime
          ? isCalendar
            ? CalendarIconSm
            : TrendingUpIconSm
          : isCalendar
            ? Calendar
            : TrendingUp
      }
      accent="var(--chart-earnings)"
      height={isCalendar ? "auto" : 280}
      action={
        /* ⚠️ NO TAB TO NOWHERE. The "Over time" chart is supplied by the
           caller; the editor surface has no weekly trend to hand over, and a
           tab whose only content is an empty state is a dead control. Without
           `overTime` the card is just the calendar and its month pager. */
        overTime ? (
          <ChartCardTabs
            options={earningsTabs}
            value={tab}
            onChange={setTab}
            ariaLabel={t("calendar.tabs.ariaLabel")}
            extra={isCalendar ? pager : undefined}
          />
        ) : (
          pager
        )
      }
    >
      {isCalendar ? (
        <div className="space-y-4">
          <div className="grid grid-cols-1 gap-5 lg:grid-cols-[minmax(0,1fr)_16rem]">
          <div>
            <div className="mb-1.5 grid grid-cols-7 gap-1.5">
              {WEEKDAY_HEADERS.map((d, i) => (
                <div
                  key={d + i}
                  className="text-center text-[10px] font-medium uppercase tracking-wide text-themed-dim"
                >
                  {t(d)}
                </div>
              ))}
            </div>
            <div className="relative">
            <div
              role="grid"
              aria-busy={pending || undefined}
              className="grid grid-cols-7 gap-1.5"
              style={{
                minHeight: GRID_MIN_HEIGHT,
                gridTemplateRows: `repeat(${cells.length / 7}, 1fr)`,
              }}
            >
              {cells.map((day, i) => {
                if (day.isPad) {
                  return <div key={`pad-${i}`} role="presentation" />;
                }
                const paid = day.isPaid;
                const unknown = day.earnings == null;
                const lost = day.lost;
                return (
                  <div
                    key={day.date}
                    role="gridcell"
                    aria-label={`${day.date}, ${formatDayMoney(day.earnings)}${
                      lost ? `, ${lossLabel(t, lost)}` : ""
                    }`}
                    className="flex min-h-[72px] flex-col rounded-lg border p-1 sm:p-1.5"
                    style={{
                      background: paid
                        ? iconMeaningTint("money", 16)
                        : lost
                          ? lossTint(7)
                          : "var(--surface-secondary)",
                      borderColor: day.isToday
                        ? "var(--color-primary)"
                        : "var(--glass-border)",
                      boxShadow: day.isToday
                        ? "0 0 0 1px var(--color-primary)"
                        : undefined,
                    }}
                  >
                    {/* Wraps: at 390 a two-digit date plus the count ran
                        into the cell border, so the count drops a line. */}
                    <div className="flex flex-wrap items-center justify-between gap-x-1">
                      <span className="text-[11px] font-semibold tabular-nums text-themed">
                        {day.dayOfMonth}
                      </span>
                      {!pending && day.videoCount > 0 && (
                        <span
                          className="inline-flex items-center gap-px text-[10px] text-themed-dim sm:gap-0.5"
                          title={t(v.dayCountKey, { count: day.videoCount })}
                        >
                          {/* Icon shrinks below sm instead of hiding: a bare
                              digit with no icon read as noise on touch, where
                              the title never shows. */}
                          <v.countIcon
                            aria-hidden
                            className="h-2 w-2 shrink-0 sm:h-2.5 sm:w-2.5"
                          />
                          {day.videoCount}
                        </span>
                      )}
                    </div>
                    <div className="mt-auto flex min-w-0 flex-col">
                      <span
                        className={`text-[11px] font-semibold tabular-nums leading-tight ${
                          paid ? "" : "text-themed-muted"
                        }`}
                        style={
                          paid ? { color: iconMeaningColor("money") } : undefined
                        }
                      >
                        {pending ? (
                          <Pending className="h-2 w-6 sm:w-9" />
                        ) : unknown || paid || day.videoCount > 0 ? (
                          formatDayMoney(day.earnings)
                        ) : (
                          ""
                        )}
                      </span>
                      {lost && <DayLossLine lost={lost} t={t} />}
                    </div>
                  </div>
                );
              })}
            </div>
            {gridError && (
              <div
                role="alert"
                className="absolute inset-0 flex items-center justify-center rounded-lg border p-4 text-center text-body-sm text-themed-muted"
                style={{
                  background: "var(--surface-secondary)",
                  borderColor: "var(--glass-border)",
                }}
              >
                {gridError}
              </div>
            )}
            </div>
          </div>

          <div
            className="space-y-3"
            data-testid="calendar-side-panel"
            aria-busy={pending || undefined}
          >
            {v.showViewsToday && (
              <SidebarStat
                meaning="performance"
                icon={Eye}
                label={t("calendar.stat.viewsToday")}
                value={
                  today === undefined ? (
                    <Pending />
                  ) : today?.viewsToday == null ? (
                    "—"
                  ) : (
                    formatViewCount(today.viewsToday)
                  )
                }
              />
            )}
            <SidebarStat
              meaning="content"
              icon={v.countIcon}
              label={t(v.countLabel)}
              value={
                today === undefined ? (
                  <Pending className="h-3 w-6" />
                ) : today?.postsToday == null ? (
                  "—"
                ) : (
                  String(today.postsToday)
                )
              }
            />
            {v.showAvg && (
              <SidebarStat
                meaning="performance"
                icon={TrendingUp}
                label={
                  isCurrentMonth
                    ? t(v.avgLabel)
                    : t(v.avgLabelIn, { month: monthName })
                }
                value={
                  pending ? (
                    <Pending />
                  ) : failed || sidebar.avgPerVideo == null ? (
                    "—"
                  ) : (
                    fmtMoney(sidebar.avgPerVideo)
                  )
                }
              />
            )}
            {showLossRow && (
              <SidebarStat
                meaning="money"
                loss
                icon={TrendingDown}
                label={
                  isCurrentMonth
                    ? t("calendar.stat.lostThisMonth")
                    : t("calendar.stat.lostIn", { month: monthName })
                }
                hint={t("calendar.loss.estimate")}
                danger={!lossValuePending && loss != null && loss.missed > 0}
                value={
                  failed ? (
                    "—"
                  ) : lossValuePending || loss == null ? (
                    <Pending className="h-3 w-16" />
                  ) : loss.missed > 0 ? (
                    fmtMoney(-loss.total)
                  ) : (
                    fmtMoney(0)
                  )
                }
              />
            )}
            {/* An action prompt for TODAY: never readable over another month,
                never another scope's amount. */}
            {nudge ? (
              <p
                key="nudge"
                role="status"
                data-testid="loss-nudge"
                title={t("calendar.loss.estimate")}
                className={NUDGE_CLASS}
                style={NUDGE_STYLE}
              >
                {t("calendar.nudge.today", {
                  count: nudge.missed,
                  amount: fmtMoney(nudge.amount),
                })}
              </p>
            ) : nudgeHold ? (
              <p
                key="nudge-hold"
                aria-hidden
                data-testid="loss-nudge-hold"
                className={`${NUDGE_CLASS} ${nudgeHold}`}
              >
                {t("calendar.nudge.today", { count: 1, amount: fmtMoney(0) })}
              </p>
            ) : null}

            {v.showDeals && !hideDeals && (
            <div>
              <p className="mb-2 text-label text-themed-dim">
                {isCurrentMonth
                  ? t("calendar.byDeal.title")
                  : t("calendar.byDeal.titleIn", { month: monthName })}
              </p>
              {/* One fixed height for every month (D3): up to three rows
                  show, more scroll inside it. */}
              <div className={`${DEAL_LIST_HEIGHT} overflow-y-auto`} data-testid="deal-list">
              {failed ? (
                <p className="text-caption text-themed-muted">—</p>
              ) : pending ? (
                <ul className="space-y-2" aria-hidden>
                  {Array.from(
                    { length: Math.min(3, Math.max(1, layout.byDeal.length)) },
                    (_, i) => (
                      <li key={i}>
                        <div className="mb-0.5 flex items-center justify-between gap-2 text-caption">
                          <Pending className="h-2.5 w-20" />
                          <Pending className="h-2.5 w-12" />
                        </div>
                        <div className="h-1.5 rounded-full bg-[var(--surface-secondary)]" />
                      </li>
                    ),
                  )}
                </ul>
              ) : model.byDeal.length === 0 ? (
                <p className="text-caption text-themed-muted">
                  {t("calendar.byDeal.empty")}
                </p>
              ) : (
                <ul className="space-y-2">
                  {model.byDeal.map((deal) => (
                    <li key={deal.id}>
                      <div className="mb-0.5 flex items-center justify-between gap-2 text-caption">
                        <span className="truncate text-themed">{deal.name}</span>
                        <span className="shrink-0 tabular-nums text-themed">
                          {fmtMoney(deal.earnings)}
                        </span>
                      </div>
                      <div className="h-1.5 overflow-hidden rounded-full bg-[var(--surface-secondary)]">
                        <div
                          className="h-full rounded-full"
                          style={{
                            width: `${maxDeal > 0 ? (deal.earnings / maxDeal) * 100 : 0}%`,
                            background: iconMeaningColor("money"),
                          }}
                        />
                      </div>
                    </li>
                  ))}
                </ul>
              )}
              </div>
            </div>
            )}
          </div>
        </div>

      <div
        data-testid="calendar-stat-row"
        aria-busy={pending || undefined}
        // 2x2 on a phone (one per row made the card very tall above the
        // Auto Poster tabs); 4 across from lg.
        className={`grid grid-cols-2 gap-3 sm:gap-4 ${
          v.showProjection ? "lg:grid-cols-4" : "lg:grid-cols-3"
        }`}
      >
        <HighlightBlock
          label={t("calendar.bestDay.label")}
          value={
            pending ? (
              <Pending className="h-5 w-24" />
            ) : failed ? (
              "—"
            ) : h.bestDay ? (
              fmtMoney(h.bestDay.earnings)
            ) : (
              "—"
            )
          }
          // The empty copy sits in the hint, not the figure: a sentence in
          // the figure slot wrapped to 2-3 lines on a phone and made the row
          // taller than a paid month (D3).
          hint={
            pending ? (
              <Pending className="h-2.5 w-14" />
            ) : failed ? undefined : h.bestDay ? (
              formatHighlightDate(h.bestDay.date)
            ) : (
              t("calendar.bestDay.empty")
            )
          }
        />
        <HighlightBlock
          label={t("calendar.bestWeek.label")}
          value={
            pending ? (
              <Pending className="h-5 w-24" />
            ) : failed ? (
              "—"
            ) : h.bestWeek ? (
              fmtMoney(h.bestWeek.earnings)
            ) : (
              "—"
            )
          }
          hint={
            pending ? (
              <Pending className="h-2.5 w-24" />
            ) : failed ? undefined : h.bestWeek ? (
              t("calendar.bestWeek.range", {
                start: formatHighlightDate(h.bestWeek.start),
                end: formatHighlightDate(h.bestWeek.end),
              })
            ) : (
              t("calendar.bestWeek.empty")
            )
          }
        />
        {v.showProjection && (
          <HighlightBlock
            label={
              isCurrentMonth
                ? t("calendar.projected.label")
                : t("calendar.projected.labelIn", { month: monthName })
            }
            value={
              projected === undefined ? (
                <Pending className="h-5 w-24" />
              ) : projected === null ? (
                "—"
              ) : (
                fmtMoney(projected)
              )
            }
            // Base pay only (CPM and bonuses can take earnings past it). A
            // failed read is a dash with no hint under it.
            hint={projected === null ? undefined : t("calendar.projected.hint")}
            hintLines={3}
          />
        )}
        {/* No hint: "Earned this month so far" only restated the label. */}
        <HighlightBlock
          label={
            isCurrentMonth
              ? t("calendar.earned.label")
              : t("calendar.earned.labelIn", { month: monthName })
          }
          value={
            pending ? (
              <Pending className="h-5 w-24" />
            ) : failed || sidebar.thisMonth == null ? (
              "—"
            ) : (
              fmtMoney(sidebar.thisMonth)
            )
          }
        />
      </div>
        </div>
      ) : (
        overTime ?? (
          <ChartEmpty
            message={t("calendar.overTime.empty")}
            hint={t("calendar.overTime.emptyHint")}
          />
        )
      )}
    </ChartCard>
  );
}

type T = ReturnType<typeof useEditorT<"earnings">>;

/** A trailing blank cell that completes the month's last week. */
const PAD_DAY: EarningsCalendarModel["days"][number] = {
  date: "",
  dayOfMonth: 0,
  inMonth: false,
  isPad: true,
  isToday: false,
  videoCount: 0,
  earnings: null,
  isPaid: false,
  lost: null,
};

function lossLabel(t: T, lost: DayLoss): string {
  return t("calendar.day.lossAria", { amount: formatLossMoney(lost.amount) });
}

/**
 * The red line under a day's earnings: "-$52.50 lost" from sm up; the 390
 * cell is ~27px wide, so there it is whole dollars ("-$53", "-$1.2k"). Always
 * money, never a missed-video count (owner, 2026-10-19).
 */
function DayLossLine({ lost, t }: { lost: DayLoss; t: T }) {
  const label = lossLabel(t, lost);
  return (
    <span
      data-testid="day-loss"
      title={label}
      // Phone: no ellipsis. A compact figure may run into the cell's 4px
      // padding, which reads fine; "-$..." reads as nothing.
      className="whitespace-nowrap text-[9px] font-semibold tabular-nums leading-tight sm:truncate sm:text-[10px]"
      style={{ color: LOSS }}
    >
      <span className="tracking-tight sm:hidden">
        {formatLossMoneyCompact(lost.amount)}
      </span>
      <span className="hidden sm:inline">{formatLossMoney(lost.amount)}</span>
      <span className="hidden font-medium sm:inline">
        {" "}
        {t("calendar.day.lostCue")}
      </span>
    </span>
  );
}

function SidebarStat({
  meaning,
  icon,
  label,
  value,
  hint,
  danger = false,
  loss = false,
}: {
  meaning: "money" | "performance" | "content";
  /** A loss row: the icon tile takes the loss red, not the meaning hue. */
  loss?: boolean;
  icon: typeof Eye;
  label: string;
  value: ReactNode;
  /** Hover text, e.g. the estimate disclosure. */
  hint?: string;
  /** The value is a loss: paint it in the loss red. */
  danger?: boolean;
}) {
  return (
    <div className="flex items-center gap-3" title={hint}>
      {loss ? (
        <span
          aria-hidden="true"
          data-testid="loss-tile"
          className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg"
          style={{ backgroundColor: lossTint(14) }}
        >
          {(() => {
            const Icon = icon;
            return <Icon aria-hidden className="h-3.5 w-3.5 shrink-0" style={{ color: LOSS }} />;
          })()}
        </span>
      ) : (
        <MeaningIcon
          meaning={meaning}
          icon={icon}
          tile
          tileSize={28}
          className="h-3.5 w-3.5"
          tileClassName="rounded-lg"
        />
      )}
      <div className="min-w-0">
        <p className="text-label text-themed-dim">{label}</p>
        <p
          className={`text-body-sm font-semibold tabular-nums ${danger ? "" : "text-themed"}`}
          style={danger ? { color: LOSS } : undefined}
        >
          {value}
        </p>
      </div>
    </div>
  );
}

function HighlightBlock({
  label,
  value,
  hint,
  hintLines = 2,
}: {
  label: string;
  value: ReactNode;
  hint?: ReactNode;
  /** Lines the hint reserves below sm (its longest copy at 360px). */
  hintLines?: 2 | 3;
}) {
  // D3: one card height across months. Below sm the card is ~91px of text
  // wide at 360, so every slot has a FIXED height there: the label and hint
  // reserve their longest copy's lines, and the figure is one line whose font
  // shrinks to fit its own length ("$123,456.78" would otherwise wrap
  // mid-digits). From sm everything is one truncated line.
  const chars = typeof value === "string" ? value.length : 1;
  return (
    <Card className="min-w-0 p-3 [container-type:inline-size] sm:p-5">
      <p className="min-h-[2lh] text-xs text-themed-dim sm:min-h-0">{label}</p>
      <p
        className="mt-1.5 whitespace-nowrap text-[length:min(1.125rem,calc(100cqi/(var(--chars)*0.58)))] font-bold leading-[1.40625rem] tabular-nums text-themed sm:mt-2 sm:truncate sm:text-xl sm:leading-normal"
        style={{ "--chars": chars } as CSSProperties}
      >
        {value}
      </p>
      {/* Always drawn (blank when there is no hint). Wraps on a phone. */}
      <p
        className={`mt-1 break-words text-caption text-themed-muted sm:min-h-0 sm:truncate ${
          hintLines === 3 ? "min-h-[3lh]" : "min-h-[2lh]"
        }`}
      >
        {hint ?? "\u00a0"}
      </p>
    </Card>
  );
}

interface LossPayload {
  earnings?: CalendarEarningRow[];
  contentRows?: CalendarContentRow[];
  dealTargets?: CalendarDealTarget[];
  platformAvgPerVideo?: number | null;
  priorRates?: Record<string, { sum: number; n: number }> | null;
}

interface MonthPayload {
  earnings?: CalendarEarningRow[];
  contentRows?: CalendarContentRow[];
  campaignEarnings?: CalendarCampaignLine[];
  summary?: { totalEarned?: number; avgPerVideo?: number };
  projection?: { totals?: { projected?: number } };
}

/** Idle callback with a timeout fallback (Safari has no requestIdleCallback). */
function whenIdle(fn: () => void): () => void {
  if (typeof window.requestIdleCallback === "function") {
    const id = window.requestIdleCallback(fn, { timeout: 2000 });
    return () => window.cancelIdleCallback(id);
  }
  const id = window.setTimeout(fn, 200);
  return () => window.clearTimeout(id);
}


/** A superseded read: not an error, nothing to cache, the next visit retries. */
const ABORTED = Symbol("aborted");
const isAbort = (err: unknown) =>
  err instanceof DOMException && err.name === "AbortError";

/**
 * Owner, 2026-10-19: *"when I click arrows for months it refreshes all the
 * component ... it needs to just go to the next month"*.
 *
 * ⚠️ STALE-WHILE-REVALIDATE, KEYED. Every month's read writes only its OWN
 * slot in `models` (keyed month + deal), and the card renders the slot for
 * the month the pager names. So a slow answer for an older month can never
 * paint over the month now selected: it just fills the cache. While the
 * selected slot is empty, the card draws THAT month's empty frame at once
 * (weekday offset, day count, today outline) with a placeholder in every
 * figure (`pending`; owner, 2026-10-20: never month A's figures under month
 * B's label). The pager label moves at once and the grid is always six weeks,
 * so nothing shifts. Only the very first read (nothing to show yet) renders
 * the full-card loader. A failed month is said inside the grid, never
 * as a card swap, and its cache entry is dropped so the next visit retries.
 * The previous and next month are prefetched at idle; reads for a month the
 * pager has left are aborted. The loss read is keyed by month alone (it reads
 * every deal), so a deal switch reuses it.
 *
 * `revision`: any value the parent changes when its data changed (Finances
 * passes a counter its mutations bump). Every cached month goes stale: the
 * selected one is re-read and, until it lands, drawn as pending (its old
 * figures are pre-edit, so they are not shown); others re-read on visit.
 *
 * Projected income (owner, 2026-10-19): the month read carries the SAME
 * `projGranularity=month` projection params the Finances page sends (one
 * function, lib/finances/creator-projection.ts), over the month's full local
 * bounds, so the projection shares its cache key, abort and prefetch and
 * costs no second computation. A payload with no projection is "—".
 */
export function EarningsCalendar({
  campaignId,
  overTime,
  revision,
  variant = "creator",
}: {
  campaignId?: string | null;
  overTime?: ReactNode;
  revision?: unknown;
  /** "finances" on /finances (its top row already shows Avg per Video). */
  variant?: "creator" | "finances";
}) {
  const t = useEditorT("earnings");
  const [month, setMonth] = useState(() => localMonthKey());
  const [models, setModels] = useState<Record<string, EarningsCalendarModel>>({});
  const [lossSettled, setLossSettled] = useState<Record<string, true>>({});
  const [errors, setErrors] = useState<Record<string, string>>({});
  /** Keyed like `models`; null = the projection read failed. */
  const [projections, setProjections] = useState<Record<string, number | null>>({});
  const [shownKey, setShownKey] = useState<string | null>(null);
  const [epoch, setEpoch] = useState(0);
  /** key -> the epoch its model was read in. Older = stale (pre-revision). */
  const [modelEpochs, setModelEpochs] = useState<Record<string, number>>({});
  const epochRef = useRef(0);
  /** Some month has settled or failed: from then on, never the full loader. */
  const [primed, setPrimed] = useState(false);
  // ponytail: per-mount cache, never evicted; a session browses a handful of
  // months, each a few KB. Add an LRU if a page ever pages through years.
  /** key -> the read that owns it. Only that read may clear it. */
  const started = useRef(new Map<string, AbortController>());
  const monthReads = useRef(new Map<string, AbortController>());
  const lossReads = useRef(
    new Map<
      string,
      { ctrl: AbortController; done: boolean; read: Promise<LossPayload | null | typeof ABORTED> }
    >(),
  );
  const current = useMemo(() => localMonthKey(), []);
  const requestKey = `${month}::${campaignId ?? ""}`;

  /** One loss read per month, shared by every deal filter. */
  const lossFor = useCallback((m: string, start: Date, end: Date) => {
    const hit = lossReads.current.get(m);
    if (hit) return hit.read;
    // The loss read: the trailing LOSS_RATE_WINDOW_DAYS + month span (the
    // 30-day rates), plus the server's `priorRates` for everything older
    // (the all-time rates) and Ripple's average (lossRates=1). Its own
    // request: the month read's totals (and its bonus re-match) must stay
    // month-scoped. It reads EVERY deal (no campaignId), so the creator-wide
    // fallback holds in a deal filter; only the filtered deal's targets are
    // priced.
    const lossParams = new URLSearchParams();
    lossParams.set(
      "start",
      new Date(
        start.getFullYear(),
        start.getMonth(),
        start.getDate() - (LOSS_RATE_WINDOW_DAYS - 1),
      ).toISOString(),
    );
    lossParams.set("end", end.toISOString());
    lossParams.set("lossRates", "1");
    lossParams.set("activeDeals", "1");
    const ctrl = new AbortController();
    const read = fetch(`/api/finances?${lossParams}`, { signal: ctrl.signal })
      .then((res) => (res.ok ? (res.json() as Promise<LossPayload>) : null))
      .catch((err: unknown) => (isAbort(err) ? ABORTED : null))
      .then((out) => {
        if (out !== ABORTED) entry.done = true;
        else if (lossReads.current.get(m) === entry) lossReads.current.delete(m);
        return out;
      });
    const entry = { ctrl, done: false, read };
    lossReads.current.set(m, entry);
    return read;
  }, []);

  const ensure = useCallback(
    (m: string) => {
      const key = `${m}::${campaignId ?? ""}`;
      if (started.current.has(key)) return;
      const ctrl = new AbortController();
      started.current.set(key, ctrl);
      setErrors((e) => {
        if (!(key in e)) return e;
        const next = { ...e };
        delete next[key];
        return next;
      });

      const { start, end } = localMonthRange(m);
      const params = new URLSearchParams();
      params.set("start", start.toISOString());
      params.set("end", end.toISOString());
      params.set("activeDeals", "1");
      if (campaignId) params.set("campaignId", campaignId);
      // Projected income rides THIS read (the same additive projection block
      // the Finances page asks for): one server computation per month, and
      // no second read that could outlive a revision or the unmount.
      params.set("projGranularity", "month");
      params.set("projStart", start.toISOString());
      params.set("projEnd", end.toISOString());

      const lossRead = lossFor(m, start, end);
      const readEpoch = epochRef.current;
      monthReads.current.set(key, ctrl);
      // A superseded read (revision, month bounce) must not clear the newer
      // read's claim on the key, or a second read starts while it is out.
      const release = () => {
        if (started.current.get(key) === ctrl) started.current.delete(key);
      };
      const abandon = () => {
        if (monthReads.current.get(key) === ctrl) monthReads.current.delete(key);
        release();
      };

      fetch(`/api/finances?${params}`, { signal: ctrl.signal })
        .then((res) => {
          if (!res.ok) throw new Error(t("calendar.error.loadFailed"));
          return res.json() as Promise<MonthPayload>;
        })
        .then((data) => {
          if (monthReads.current.get(key) === ctrl) monthReads.current.delete(key);
          const projected = data.projection?.totals?.projected;
          setProjections((ps) => ({
            ...ps,
            [key]:
              typeof projected === "number" && Number.isFinite(projected)
                ? projected
                : null,
          }));
          const build = (loss: MonthLoss | null) =>
            buildEarningsCalendar({
              rows: data.earnings ?? [],
              contentRows: Array.isArray(data.contentRows)
                ? data.contentRows
                : (data.earnings ?? []),
              lines: data.campaignEarnings ?? [],
              month: m,
              thisMonth: data.summary?.totalEarned,
              avgPerVideo: data.summary?.avgPerVideo,
              loss,
            });
          // The month paints now; the estimate joins when its read lands. A
          // re-read keeps the estimate it already had until then.
          setModels((ms) => ({ ...ms, [key]: build(ms[key]?.loss ?? null) }));
          setModelEpochs((es) => ({ ...es, [key]: readEpoch }));
          void lossRead.then((lossData) => {
            if (lossData === ABORTED) {
              release();
              return;
            }
            const targets = Array.isArray(lossData?.dealTargets)
              ? lossData.dealTargets.filter(
                  (d) => !campaignId || d.campaignId === campaignId,
                )
              : [];
            // No deal with a daily target: nothing to miss, so no Money Lost
            // card claiming "every target met".
            const loss =
              lossData && targets.some((d) => d.dailyVideos > 0)
                ? computeMissedEarnings({
                    month: m,
                    targets,
                    rows: lossData.earnings ?? [],
                    contentRows: Array.isArray(lossData.contentRows)
                      ? lossData.contentRows
                      : [],
                    platformAvgPerVideo: lossData.platformAvgPerVideo,
                    priorRates: lossData.priorRates,
                  })
                : null;
            setModels((ms) => ({ ...ms, [key]: build(loss) }));
            setLossSettled((s) => (s[key] ? s : { ...s, [key]: true }));
          });
        })
        .catch((err: unknown) => {
          abandon();
          if (isAbort(err)) return;
          setErrors((e) => ({
            ...e,
            [key]:
              err instanceof Error ? err.message : t("calendar.error.loadFailed"),
          }));
        });
    },
    [campaignId, t, lossFor],
  );

  // The parent's data changed: drop the cache, re-read the selected month.
  const lastRevision = useRef(revision);
  useEffect(() => {
    const prev = lastRevision.current;
    lastRevision.current = revision;
    if (prev === revision || prev == null) return;
    for (const c of monthReads.current.values()) c.abort();
    for (const r of lossReads.current.values()) r.ctrl.abort();
    monthReads.current.clear();
    lossReads.current.clear();
    started.current.clear();
    epochRef.current += 1;
    setLossSettled({});
    setEpoch(epochRef.current);
  }, [revision]);

  // Unmount: nothing left to paint, so no read is left running.
  useEffect(
    () => () => {
      for (const c of monthReads.current.values()) c.abort();
      for (const r of lossReads.current.values()) r.ctrl.abort();
    },
    [],
  );

  // Abort reads for months the pager has left (prefetches of the month just
  // selected survive: they are now its read).
  const currentKey = `${current}::${campaignId ?? ""}`;
  useEffect(() => {
    for (const [k, c] of monthReads.current) {
      // The current month's read feeds today's rows on any month: kept.
      if (k !== requestKey && k !== currentKey) {
        c.abort();
        monthReads.current.delete(k);
      }
    }
    for (const [m, r] of lossReads.current) {
      // Only an unfinished loss read is aborted; a settled one is cache.
      if (m !== month && m !== current && !r.done) {
        r.ctrl.abort();
        lossReads.current.delete(m);
      }
    }
    ensure(month);
    // Today's rows on a past month come from the current month's read: a
    // revision or deal switch re-reads it here, not only on a visit (N2).
    ensure(current);
  }, [ensure, month, requestKey, currentKey, current, epoch]);

  // A model read before the last revision is pre-edit: not shown as fresh.
  const isCurrentEpoch = (k: string) => modelEpochs[k] === epoch;
  const fresh = isCurrentEpoch(requestKey) ? models[requestKey] : undefined;
  const settled = fresh != null;
  const lossReady = lossSettled[requestKey] === true;
  // The layout frame: the last month whose month AND loss reads both landed.
  useEffect(() => {
    if (settled && lossReady) setShownKey(requestKey);
  }, [settled, lossReady, requestKey]);
  useEffect(() => {
    if (!settled) return;
    // Neighbours at idle, low priority, same cache. Never past this month.
    return whenIdle(() => {
      ensure(prevLocalMonthKey(month));
      const next = nextLocalMonthKey(month);
      if (next <= current) ensure(next);
    });
  }, [settled, requestKey, month, current, ensure]);

  const error = errors[requestKey];
  useEffect(() => {
    if (settled || error) setPrimed(true);
  }, [settled, error]);

  // A month not landed yet, or failed (even with a stale cached model: a
  // failed re-read), is drawn as THAT month's empty frame, never the last
  // month's figures under the new label; the pager keeps working.
  const needBlank = fresh == null || error != null;
  const blank = useMemo(
    () =>
      needBlank
        ? buildEarningsCalendar({ rows: [], contentRows: [], lines: [], month, loss: null })
        : null,
    [needBlank, month],
  );
  // Layout only (no figure renders from it): a stale model still has the shape.
  const frame = shownKey ? models[shownKey] : undefined;
  const shown = error ? blank : (fresh ?? blank);
  // Today's rows on a past month come from the current month's read; while
  // it is re-read they are placeholders, after a failed read a dash.
  const todayStats = isCurrentEpoch(currentKey) ? models[currentKey]?.sidebar : undefined;
  const todayPending = todayStats == null && errors[currentKey] == null;

  // The full loader only before any month has ever settled or failed.
  if (!shown || (!primed && !fresh && !error)) {
    return (
      <Card
        className="skeleton-shimmer h-[28rem]"
        aria-busy="true"
        aria-label={t("calendar.loading")}
      />
    );
  }

  return (
    <EarningsCalendarView
      model={shown}
      month={month}
      canPrev
      canNext={month < current}
      onPrev={() => setMonth(prevLocalMonthKey(month))}
      onNext={() => setMonth(nextLocalMonthKey(month))}
      overTime={overTime}
      variant={variant}
      pending={!fresh && !error}
      lossPending={!error && !lossReady}
      frame={frame}
      gridError={error}
      // Always the month the label names; undefined (not landed) is a
      // placeholder, a failed month a dash.
      projected={error ? null : fresh ? projections[requestKey] : undefined}
      todayStats={todayStats}
      todayPending={todayPending}
    />
  );
}
