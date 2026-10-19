"use client";

/**
 * Finances money calendar: month grid of paid / unpaid / unknown days plus
 * sidebar stats, By UGC Deal bars, and highlight blocks.
 *
 * Fetches GET /api/finances?start=&end= for the displayed LOCAL month (no
 * projection params). Day $ is row.totalEarned + bonusDelta on the deal's
 * latest contributing day (lib/finances/earnings-calendar.ts). Unknown
 * readings render the no-reading glyph, never a fake $0.
 *
 * Money Lost (owner, 2026-10-17): a second read of the trailing
 * LOSS_RATE_WINDOW_DAYS + month span prices each completed day's missed
 * daily-target videos (computeMissedEarnings). It is an ESTIMATE shown in red
 * and never joins a total; if that read fails the calendar renders without it.
 */
import { useEffect, useMemo, useState } from "react";
import type { ReactNode } from "react";
import {
  Calendar,
  ChevronLeft,
  ChevronRight,
  DollarSign,
  Eye,
  Scissors,
  TrendingDown,
  TrendingUp,
  Video,
  VideoOff,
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
 * top video: rendering those tiles as a dash would claim we measured something
 * and got nothing. `showViewsToday` / `showTopVideo` remove them outright.
 *
 * One table, one switch. Spelling "is this the editor one?" a second time
 * inside the JSX is exactly how a shared surface drifts apart.
 */
const CALENDAR_VARIANTS = {
  creator: {
    countIcon: Video,
    countLabel: "calendar.stat.postsToday",
    avgLabel: "calendar.stat.avgPerVideo",
    dayCountKey: "calendar.dayCount.posts",
    showViewsToday: true,
    showTopVideo: true,
  },
  editor: {
    countIcon: Scissors,
    countLabel: "calendar.stat.jobsToday",
    avgLabel: "calendar.stat.avgPerJob",
    dayCountKey: "calendar.dayCount.jobs",
    showViewsToday: false,
    showTopVideo: false,
  },
} as const;

export type EarningsCalendarVariant = keyof typeof CALENDAR_VARIANTS;

export function EarningsCalendarView({
  model,
  month,
  canPrev,
  canNext,
  onPrev,
  onNext,
  overTime,
  variant = "creator",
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
}) {
  const t = useEditorT("earnings");
  const maxDeal = model.byDeal[0]?.earnings ?? 0;
  const v = CALENDAR_VARIANTS[variant];
  const { highlights: h, sidebar } = model;
  const [tab, setTab] = useState<EarningsTab>("calendar");
  const isCalendar = tab === "calendar" || !overTime;
  const earningsTabs = [
    { value: "calendar" as const, label: t("calendar.tab.calendar") },
    { value: "trend" as const, label: t("calendar.tab.overTime") },
  ];

  const pager = (
    <div className="flex items-center gap-0.5 sm:gap-1" role="group" aria-label={t("calendar.pager.ariaLabel")}>
      <button
        type="button"
        aria-label={t("calendar.pager.prev")}
        disabled={!canPrev}
        onClick={onPrev}
        className="inline-flex h-7 w-6 sm:w-7 items-center justify-center rounded-md text-themed-muted hover:bg-[var(--surface-hover)] hover:text-themed disabled:opacity-30"
      >
        <ChevronLeft className="h-3.5 w-3.5" />
      </button>
      {/* Below `sm` the fixed label width and wide buttons squeezed the card
          title to "Earnings calen..." at 390px; they only matter on desktop. */}
      <span className="whitespace-nowrap sm:min-w-[4.75rem] text-center text-label tabular-nums text-themed">
        {formatLocalMonthHeading(month)}
      </span>
      <button
        type="button"
        aria-label={t("calendar.pager.next")}
        disabled={!canNext}
        onClick={onNext}
        className="inline-flex h-7 w-6 sm:w-7 items-center justify-center rounded-md text-themed-muted hover:bg-[var(--surface-hover)] hover:text-themed disabled:opacity-30"
      >
        <ChevronRight className="h-3.5 w-3.5" />
      </button>
    </div>
  );

  return (
    <ChartCard
      title={
        isCalendar ? t("calendar.title") : t("calendar.overTime.title")
      }
      /* The calendar carries no subtitle: the month pager in `action` already
         names the period, so a second line only repeated it. */
      subtitle={isCalendar ? undefined : t("calendar.overTime.subtitle")}
      icon={isCalendar ? Calendar : TrendingUp}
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
            <div role="grid" className="grid grid-cols-7 gap-1.5">
              {model.days.map((day, i) => {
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
                    <div className="flex items-center justify-between gap-1">
                      <span className="text-[11px] font-semibold tabular-nums text-themed">
                        {day.dayOfMonth}
                      </span>
                      {day.videoCount > 0 && (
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
                        {unknown || paid || day.videoCount > 0
                          ? formatDayMoney(day.earnings)
                          : ""}
                      </span>
                      {lost && <DayLossLine lost={lost} t={t} />}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          <div className="space-y-3">
            {v.showViewsToday && (
              <SidebarStat
                meaning="performance"
                icon={Eye}
                label={t("calendar.stat.viewsToday")}
                value={
                  sidebar.viewsToday == null
                    ? "—"
                    : formatViewCount(sidebar.viewsToday)
                }
              />
            )}
            <SidebarStat
              meaning="content"
              icon={v.countIcon}
              label={t(v.countLabel)}
              value={
                sidebar.postsToday == null
                  ? "—"
                  : String(sidebar.postsToday)
              }
            />
            <SidebarStat
              meaning="performance"
              icon={TrendingUp}
              label={t(v.avgLabel)}
              value={
                sidebar.avgPerVideo == null
                  ? "—"
                  : fmtMoney(sidebar.avgPerVideo)
              }
            />
            <SidebarStat
              meaning="money"
              icon={DollarSign}
              label={t("calendar.stat.thisMonth")}
              value={
                sidebar.thisMonth == null ? "—" : fmtMoney(sidebar.thisMonth)
              }
            />
            {model.loss && (
              <SidebarStat
                meaning="money"
                icon={TrendingDown}
                label={t("calendar.stat.lostThisMonth")}
                hint={t("calendar.loss.estimate")}
                danger={model.loss.missed > 0}
                value={
                  model.loss.total > 0
                    ? fmtMoney(-model.loss.total)
                    : model.loss.missed > 0
                      ? t("calendar.day.missed", { count: model.loss.missed })
                      : fmtMoney(0)
                }
              />
            )}
            {model.loss?.today?.amount != null && (
              <p
                role="status"
                data-testid="loss-nudge"
                title={t("calendar.loss.estimate")}
                className="rounded-lg border px-2.5 py-2 text-caption font-semibold leading-snug"
                style={{
                  color: LOSS,
                  borderColor: lossTint(30),
                  background: lossTint(8),
                }}
              >
                {t("calendar.nudge.today", {
                  count: model.loss.today.missed,
                  amount: fmtMoney(model.loss.today.amount),
                })}
              </p>
            )}

            <div>
              <p className="mb-2 text-label text-themed-dim">
                {t("calendar.byDeal.title")}
              </p>
              {model.byDeal.length === 0 ? (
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
        </div>

      <div
        className={`grid grid-cols-1 gap-4 sm:grid-cols-2 ${
          v.showTopVideo ? "lg:grid-cols-4" : "lg:grid-cols-3"
        }`}
      >
        <HighlightBlock
          label={t("calendar.bestDay.label")}
          value={
            h.bestDay
              ? fmtMoney(h.bestDay.earnings)
              : t("calendar.bestDay.empty")
          }
          hint={h.bestDay ? formatHighlightDate(h.bestDay.date) : undefined}
        />
        <HighlightBlock
          label={t("calendar.bestWeek.label")}
          value={
            h.bestWeek
              ? fmtMoney(h.bestWeek.earnings)
              : t("calendar.bestWeek.empty")
          }
          hint={
            h.bestWeek
              ? t("calendar.bestWeek.range", {
                  start: formatHighlightDate(h.bestWeek.start),
                  end: formatHighlightDate(h.bestWeek.end),
                })
              : t("calendar.bestWeek.hint")
          }
        />
        <HighlightBlock
          label={t("calendar.paidDays.label")}
          value={`${h.paidDays.paid} / ${h.paidDays.elapsed}`}
          hint={t("calendar.paidDays.hint")}
        />
        {v.showTopVideo && (
          <HighlightBlock
            label={t("calendar.topVideo.label")}
            value={
              h.topVideo
                ? h.topVideo.views == null
                  ? "—"
                  : formatViewCount(h.topVideo.views)
                : t("calendar.topVideo.empty")
            }
            hint={h.topVideo ? h.topVideo.dealName : undefined}
          />
        )}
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

function lossLabel(t: T, lost: DayLoss): string {
  return lost.amount != null
    ? t("calendar.day.lossAria", {
        count: lost.missed,
        amount: formatLossMoney(lost.amount),
      })
    : t("calendar.day.missed", { count: lost.missed });
}

/**
 * The red line under a day's earnings. Priced: "-$52.50 lost" from sm up; the
 * 390 cell is ~27px wide, so there it is whole dollars ("-$53", "-$1.2k"). Unpriced (no rate on any
 * deal): the missed count, never a made-up dollar amount.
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
      {lost.amount != null ? (
        <>
          <span className="tracking-tight sm:hidden">
            {formatLossMoneyCompact(lost.amount)}
          </span>
          <span className="hidden sm:inline">{formatLossMoney(lost.amount)}</span>
          <span className="hidden font-medium sm:inline">
            {" "}
            {t("calendar.day.lostCue")}
          </span>
        </>
      ) : (
        <>
          <span className="inline-flex items-center gap-0.5 sm:hidden">
            <VideoOff className="h-2.5 w-2.5" aria-hidden="true" />
            {lost.missed}
          </span>
          <span className="hidden sm:inline">
            {t("calendar.day.missed", { count: lost.missed })}
          </span>
        </>
      )}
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
}: {
  meaning: "money" | "performance" | "content";
  icon: typeof Eye;
  label: string;
  value: string;
  /** Hover text, e.g. the estimate disclosure. */
  hint?: string;
  /** The value is a loss: paint it in the loss red. */
  danger?: boolean;
}) {
  return (
    <div className="flex items-center gap-3" title={hint}>
      <MeaningIcon
        meaning={meaning}
        icon={icon}
        tile
        tileSize={28}
        className="h-3.5 w-3.5"
        tileClassName="rounded-lg"
      />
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
}: {
  label: string;
  value: string;
  hint?: string;
}) {
  return (
    <Card className="p-5 min-w-0">
      <p className="text-xs text-themed-dim">{label}</p>
      <p className="mt-2 truncate text-xl font-bold tabular-nums text-themed">
        {value}
      </p>
      {hint && (
        <p className="mt-1 truncate text-caption text-themed-muted">{hint}</p>
      )}
    </Card>
  );
}

interface LossPayload {
  earnings?: CalendarEarningRow[];
  contentRows?: CalendarContentRow[];
  dealTargets?: CalendarDealTarget[];
}

/** What the page's "Money Lost" card reads from the displayed month. */
export interface CalendarMonthLoss {
  month: string;
  total: number;
  missed: number;
}

export function EarningsCalendar({
  campaignId,
  overTime,
  onLossChange,
}: {
  campaignId?: string | null;
  overTime?: ReactNode;
  /** Called with the displayed month's estimate, or null when there is none. */
  onLossChange?: (loss: CalendarMonthLoss | null) => void;
}) {
  const t = useEditorT("earnings");
  const [month, setMonth] = useState(() => localMonthKey());
  const [model, setModel] = useState<EarningsCalendarModel | null>(null);
  const [error, setError] = useState("");
  const requestKey = `${month}::${campaignId ?? ""}`;
  const [loadedKey, setLoadedKey] = useState<string | null>(null);
  const current = useMemo(() => localMonthKey(), []);

  useEffect(() => {
    let cancelled = false;
    const { start, end } = localMonthRange(month);
    const params = new URLSearchParams();
    params.set("start", start.toISOString());
    params.set("end", end.toISOString());
    if (campaignId) params.set("campaignId", campaignId);

    // The rate behind each day's loss looks back LOSS_RATE_WINDOW_DAYS, so
    // the loss read starts that far before the month. Its own request: the
    // month read's totals (and its bonus re-match) must stay month-scoped.
    const lossParams = new URLSearchParams(params);
    lossParams.set(
      "start",
      new Date(
        start.getFullYear(),
        start.getMonth(),
        start.getDate() - (LOSS_RATE_WINDOW_DAYS - 1),
      ).toISOString(),
    );
    const lossRead: Promise<LossPayload | null> = fetch(
      `/api/finances?${lossParams}`,
    )
      .then((res) => (res.ok ? (res.json() as Promise<LossPayload>) : null))
      .catch(() => null);

    Promise.all([
      fetch(`/api/finances?${params}`).then((res) => {
        if (!res.ok) throw new Error(t("calendar.error.loadFailed"));
        return res.json();
      }),
      lossRead,
    ])
      .then(([data, lossData]: [{
        earnings?: CalendarEarningRow[];
        contentRows?: CalendarContentRow[];
        campaignEarnings?: CalendarCampaignLine[];
        summary?: { totalEarned?: number; avgPerVideo?: number };
      }, LossPayload | null]) => {
        if (cancelled) return;
        setError("");
        const loss =
          // No deal with a daily target: nothing to miss, so no Money Lost
          // card claiming "every target met".
          lossData &&
          Array.isArray(lossData.dealTargets) &&
          lossData.dealTargets.some((d) => d.dailyVideos > 0)
            ? computeMissedEarnings({
                month,
                targets: lossData.dealTargets,
                rows: lossData.earnings ?? [],
                contentRows: Array.isArray(lossData.contentRows)
                  ? lossData.contentRows
                  : [],
              })
            : null;
        setModel(
          buildEarningsCalendar({
            rows: data.earnings ?? [],
            contentRows: Array.isArray(data.contentRows)
              ? data.contentRows
              : (data.earnings ?? []),
            lines: data.campaignEarnings ?? [],
            month,
            thisMonth: data.summary?.totalEarned,
            avgPerVideo: data.summary?.avgPerVideo,
            loss,
          }),
        );
        setLoadedKey(requestKey);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setError(
          err instanceof Error ? err.message : t("calendar.error.loadFailed"),
        );
      });

    return () => {
      cancelled = true;
    };
  }, [month, campaignId, requestKey, t]);

  const ready = model != null && loadedKey === requestKey;
  const loss = ready ? model.loss : null;
  useEffect(() => {
    onLossChange?.(
      loss && model
        ? { month: model.month, total: loss.total, missed: loss.missed }
        : null,
    );
  }, [loss, model, onLossChange]);

  if (error) {
    return (
      <Card className="p-5">
        <p className="text-body-sm text-themed-muted">{error}</p>
      </Card>
    );
  }

  if (!model || loadedKey !== requestKey) {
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
      model={model}
      month={model.month}
      canPrev
      canNext={model.month < current}
      onPrev={() => setMonth(prevLocalMonthKey(model.month))}
      onNext={() => setMonth(nextLocalMonthKey(model.month))}
      overTime={overTime}
    />
  );
}
