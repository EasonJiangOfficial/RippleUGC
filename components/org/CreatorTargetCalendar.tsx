"use client";

/**
 * CreatorTargetCalendar — is this creator hitting their daily video targets?
 * One month grid on both creator twins (`/community/creators/[id]`,
 * `/brand/creators/[id]`), directly under the Videos card.
 *
 * Owner, 2026-10-23: "It should show a calendar with days and whether they hit
 * their video targets on those days ... It should show their videos, the
 * platforms that they posted on (with icons), and then, out of how many videos
 * they were supposed to post that day, how many they actually did".
 *
 * Data: GET /api/org/members/[creatorId]/daily-targets (contract C, rules in
 * lib/org/daily-target-calendar.ts). Each day: posted/target, a state drawn as
 * icon + tint + a spoken label (never colour alone), the platforms, and up to
 * three thumbnails with "+n". A day with videos opens a popover of them;
 * a video opens {@link CreatorPostSlideout}, stepping through that day only.
 * Below 640px a cell keeps the count, the state icon and small platform
 * marks (the "dots"); thumbnails move into the popover.
 *
 * Today is still open: below target it reads "In progress", never "Missed",
 * and the summary counts it only once it is hit.
 *
 * It replaces the "Posting cadence" chart on these pages (same figure: videos
 * per day). Chrome copied from CreatorVideosCard (the `.chart-card` shell) and
 * the month pager from components/finances/EarningsCalendar.tsx.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { format } from "date-fns";
import {
  CalendarCheck,
  ChevronLeft,
  ChevronRight,
  CircleCheck,
  CircleMinus,
  CircleX,
  Clock,
  Contrast,
  ImageOff,
  type LucideIcon,
} from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/shadcn/popover";
import { PostThumbnail } from "@/components/posts/PostThumbnail";
import {
  CreatorPostSlideout,
  PlatformMark,
  platformPostHealUrl,
} from "@/components/org/CreatorPostSlideout";
import { platformDisplayName } from "@/lib/platform-display";
import {
  formatLocalMonthHeading,
  nextLocalMonthKey,
  prevLocalMonthKey,
} from "@/lib/finances/earnings-calendar";
import type {
  DailyTargetCalendarPayload,
  TargetDay,
  TargetDayVideo,
} from "@/lib/org/daily-target-calendar";

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;

/** The state a cell draws: contract C's status, plus today while still open. */
type CellState = TargetDay["status"] | "today";

const STATE: Record<CellState, { label: string; Icon: LucideIcon | null; icon: string; cell: string }> = {
  hit: {
    label: "Hit",
    Icon: CircleCheck,
    icon: "text-[var(--color-success)]",
    cell: "border-transparent bg-[color-mix(in_srgb,var(--color-success)_11%,transparent)]",
  },
  partial: {
    label: "Partial",
    Icon: Contrast,
    icon: "text-[var(--color-warning)]",
    cell: "border-transparent bg-[color-mix(in_srgb,var(--color-warning)_11%,transparent)]",
  },
  missed: {
    label: "Missed",
    Icon: CircleX,
    icon: "text-[var(--color-danger)]",
    cell: "border-transparent bg-[color-mix(in_srgb,var(--color-danger)_9%,transparent)]",
  },
  today: { label: "In progress", Icon: Clock, icon: "text-themed-dim", cell: "border-themed surface-secondary" },
  // Its own muted mark, so "no target" never reads as a blank, unused cell.
  none: { label: "No target", Icon: CircleMinus, icon: "text-themed-dim", cell: "border-themed" },
  future: { label: "Upcoming", Icon: null, icon: "", cell: "border-dashed border-themed" },
};

function cellState(day: TargetDay, today: string): CellState {
  return day.date === today && (day.status === "partial" || day.status === "missed")
    ? "today"
    : day.status;
}

/** "2026-10-05" -> a local Date for that calendar day (display only). */
function calendarDate(date: string): Date {
  const [y, m, d] = date.split("-").map(Number);
  return new Date(y, m - 1, d);
}

function platformList(platforms: readonly string[]): string {
  return platforms.map(platformDisplayName).join(", ");
}

export interface CreatorTargetCalendarProps {
  creatorId: string;
  orgKind: "community" | "brand";
  /** View-as: the slideout drops its feedback composer. */
  readOnly: boolean;
  /** For the slideout's "Sent to <name>'s Discord channel." */
  creatorName?: string | null;
  /**
   * Bump to refetch the month on screen in place (the brand twin's
   * matchVersion: a match / unmatch / irrelevant change regroups videos). Not
   * a remount key, so the viewed month, an open day and the slideout survive.
   */
  refreshToken?: number;
}

export function CreatorTargetCalendar({
  creatorId,
  orgKind,
  readOnly,
  creatorName,
  refreshToken = 0,
}: CreatorTargetCalendarProps) {
  /** null = the creator's current local month (the server decides). */
  const [month, setMonth] = useState<string | null>(null);
  const [data, setData] = useState<DailyTargetCalendarPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [openDate, setOpenDate] = useState<string | null>(null);
  const [slide, setSlide] = useState<{ postId: string; pageIds: string[] } | null>(null);
  const requestId = useRef(0);
  const triggers = useRef(new Map<string, HTMLButtonElement>());
  const picked = useRef(false);
  // The month on screen, read by a refresh: before the first answer `month`
  // is null (the server picks the creator's current month) and a refresh must
  // stay on the month that answer showed, not ask the server again.
  const shownRef = useRef<string | null>(null);

  useEffect(() => {
    const id = ++requestId.current;
    setLoading(true);
    setError(false);
    const params = new URLSearchParams({ orgKind });
    const want = month ?? shownRef.current;
    if (want) params.set("month", want);
    fetch(`/api/org/members/${encodeURIComponent(creatorId)}/daily-targets?${params.toString()}`)
      .then(async (res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const body = (await res.json()) as DailyTargetCalendarPayload;
        if (id === requestId.current) setData(body);
      })
      .catch(() => {
        if (id === requestId.current) setError(true);
      })
      .finally(() => {
        if (id === requestId.current) setLoading(false);
      });
  }, [creatorId, orgKind, month, attempt, refreshToken]);

  const shown = month ?? data?.month ?? null;
  useEffect(() => {
    shownRef.current = shown;
  }, [shown]);
  const thisMonth = data?.today.slice(0, 7) ?? null;
  const canNext = !!shown && !!thisMonth && shown < thisMonth;

  const step = useCallback(
    (to: "prev" | "next") => {
      if (!shown) return;
      setOpenDate(null);
      setMonth(to === "prev" ? prevLocalMonthKey(shown) : nextLocalMonthKey(shown));
    },
    [shown],
  );

  function pick(day: TargetDay, video: TargetDayVideo) {
    // Hand focus back to the day before the sheet opens, so the sheet
    // restores it there on close (the popover row is gone by then).
    picked.current = true;
    triggers.current.get(day.date)?.focus();
    setOpenDate(null);
    setSlide({ postId: video.postId, pageIds: day.videos.map((v) => v.postId) });
  }

  const pagerButton =
    "inline-flex h-7 w-6 items-center justify-center rounded-md text-themed-muted transition-colors duration-state ease-state hover:bg-[var(--surface-hover)] hover:text-themed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring aria-disabled:cursor-default aria-disabled:opacity-30 aria-disabled:hover:bg-transparent sm:w-7";

  const summary = data && data.summary.targetDays > 0 ? data.summary : null;

  return (
    <section className="chart-card flex flex-col p-4 sm:p-5" data-testid="creator-target-calendar">
      <div className="mb-4 flex flex-wrap items-center gap-x-3 gap-y-2">
        <div className="mr-auto flex min-w-0 items-center gap-2">
          <CalendarCheck className="h-3.5 w-3.5 shrink-0 text-themed-dim" aria-hidden />
          <h3 className="text-body-sm truncate text-themed">Video targets</h3>
          {summary && (
            <p className="nums shrink-0 text-label text-themed-dim" data-testid="target-summary">
              Hit {summary.hitDays} of {summary.targetDays} {summary.targetDays === 1 ? "day" : "days"}
            </p>
          )}
        </div>
        <div className="flex items-center gap-0.5 sm:gap-1" role="group" aria-label="Month">
          <button
            type="button"
            aria-label="Previous month"
            aria-disabled={!shown || undefined}
            onClick={shown ? () => step("prev") : undefined}
            className={pagerButton}
          >
            <ChevronLeft className="h-3.5 w-3.5" aria-hidden />
          </button>
          <span
            aria-live="polite"
            className="whitespace-nowrap text-center text-label tabular-nums text-themed sm:min-w-[4.75rem]"
          >
            {shown ? formatLocalMonthHeading(shown) : " "}
          </span>
          <button
            type="button"
            aria-label="Next month"
            aria-disabled={!canNext || undefined}
            onClick={canNext ? () => step("next") : undefined}
            className={pagerButton}
          >
            <ChevronRight className="h-3.5 w-3.5" aria-hidden />
          </button>
        </div>
      </div>

      <div className="mb-1.5 grid grid-cols-7 gap-1 sm:gap-1.5" aria-hidden>
        {WEEKDAYS.map((d) => (
          <div key={d} className="text-center text-[10px] font-medium uppercase tracking-wide text-themed-dim">
            {d}
          </div>
        ))}
      </div>

      {error && !data ? (
        <div role="alert" className="flex flex-wrap items-center gap-3 py-1">
          <p className="text-body-sm text-themed-muted">Couldn&apos;t load video targets</p>
          <button
            type="button"
            onClick={() => setAttempt((n) => n + 1)}
            className="rounded-md surface-secondary px-3 py-1.5 text-control text-themed transition-colors duration-state ease-state hover:bg-[var(--surface-hover)]"
          >
            Retry
          </button>
        </div>
      ) : !data ? (
        <ol aria-busy="true" aria-label="Loading video targets" className="grid grid-cols-7 gap-1 sm:gap-1.5">
          {Array.from({ length: 35 }, (_, i) => (
            <li key={i} className="h-14 animate-pulse rounded-lg surface-secondary sm:h-[6.5rem]" />
          ))}
        </ol>
      ) : (
        <>
          {error && (
            <div role="alert" className="mb-2 flex items-center gap-3">
              <p className="text-label text-themed-muted">Couldn&apos;t load that month</p>
              <button
                type="button"
                onClick={() => setAttempt((n) => n + 1)}
                className="text-control text-themed underline-offset-2 hover:underline"
              >
                Retry
              </button>
            </div>
          )}
          <ol
            aria-label={formatLocalMonthHeading(data.month)}
            aria-busy={loading || undefined}
            className={`grid grid-cols-7 gap-1 transition-opacity duration-state ease-state sm:gap-1.5 ${
              loading ? "opacity-60" : ""
            }`}
          >
            {Array.from({ length: calendarDate(data.days[0].date).getDay() }, (_, i) => (
              <li key={`pad-${i}`} aria-hidden />
            ))}
            {data.days.map((day) => (
              <DayCell
                key={day.date}
                day={day}
                state={cellState(day, data.today)}
                isToday={day.date === data.today}
                open={openDate === day.date}
                onOpenChange={(open) => setOpenDate(open ? day.date : null)}
                onPick={(v) => pick(day, v)}
                triggerRef={(el) => {
                  if (el) triggers.current.set(day.date, el);
                  else triggers.current.delete(day.date);
                }}
                onCloseAutoFocus={(e) => {
                  // A picked video moves focus itself; do not pull it back.
                  if (picked.current) {
                    e.preventDefault();
                    picked.current = false;
                  }
                }}
              />
            ))}
          </ol>
        </>
      )}

      <CreatorPostSlideout
        creatorId={creatorId}
        orgKind={orgKind}
        postId={slide?.postId ?? null}
        pageIds={slide?.pageIds ?? []}
        onNavigate={(postId) => setSlide((s) => (s ? { ...s, postId } : s))}
        onClose={() => setSlide(null)}
        readOnly={readOnly}
        creatorName={creatorName}
      />
    </section>
  );
}

function Thumb({
  video,
  className,
  imgClassName = "",
}: {
  video: TargetDayVideo;
  /** Width and radius. */
  className: string;
  imgClassName?: string;
}) {
  return (
    <span className={`relative block aspect-[9/16] shrink-0 overflow-hidden border border-themed surface-secondary ${className}`}>
      <PostThumbnail
        src={video.thumbnailUrl}
        healUrl={platformPostHealUrl(video.postId)}
        alt=""
        imgClassName={`h-full w-full object-cover ${imgClassName}`}
        fallback={
          <span className="flex h-full w-full items-center justify-center">
            <ImageOff className="h-2.5 w-2.5 text-themed-dim" aria-hidden />
          </span>
        }
      />
    </span>
  );
}

function DayCell({
  day,
  state,
  isToday,
  open,
  onOpenChange,
  onPick,
  triggerRef,
  onCloseAutoFocus,
}: {
  day: TargetDay;
  state: CellState;
  isToday: boolean;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onPick: (video: TargetDayVideo) => void;
  triggerRef: (el: HTMLButtonElement | null) => void;
  onCloseAutoFocus: (e: Event) => void;
}) {
  const s = STATE[state];
  const when = calendarDate(day.date);
  const dayNum = when.getDate();
  const future = state === "future";
  const showCount = !future && (day.target > 0 || day.posted > 0);
  const counted = day.target > 0 ? `${day.posted} of ${day.target} videos` : `${day.posted} ${day.posted === 1 ? "video" : "videos"}`;
  const spoken = [
    format(when, "EEEE, MMMM d"),
    ...(showCount ? [counted] : []),
    s.label,
    ...(day.platforms.length ? [platformList(day.platforms)] : []),
  ].join(", ");
  const interactive = day.videos.length > 0 && !future;
  const extraSm = day.videos.length - 2;
  const extraLg = day.videos.length - 3;

  const body = (
    <>
      <span className="flex items-start justify-between gap-0.5">
        <span className={`nums text-[11px] font-semibold leading-none ${future ? "text-themed-dim" : "text-themed"}`}>
          {dayNum}
        </span>
        {s.Icon && <s.Icon className={`h-3 w-3 shrink-0 ${s.icon}`} aria-hidden />}
      </span>
      {showCount && (
        <span className="nums mt-1 block text-[11px] font-semibold leading-tight text-themed sm:text-label">
          {day.target > 0 ? `${day.posted}/${day.target}` : day.posted}
        </span>
      )}
      {day.platforms.length > 0 && (
        <span className="mt-1 flex flex-wrap items-center gap-0.5 sm:gap-1" aria-hidden data-testid="day-platforms">
          {day.platforms.map((p) => (
            <PlatformMark key={p} platform={p} className="h-2 w-2 sm:h-3 sm:w-3" />
          ))}
        </span>
      )}
      {day.videos.length > 0 && (
        <span className="mt-auto hidden items-end gap-1 pt-1.5 sm:flex" aria-hidden>
          {day.videos.slice(0, 3).map((v, i) => (
            <Thumb
              key={v.postId}
              video={v}
              className={`w-5 rounded-badge lg:w-6 ${i === 2 ? "hidden lg:block" : ""}`}
            />
          ))}
          {extraSm > 0 && (
            <span className="nums text-[10px] font-medium text-themed-dim lg:hidden">+{extraSm}</span>
          )}
          {extraLg > 0 && (
            <span className="nums hidden text-[10px] font-medium text-themed-dim lg:inline">+{extraLg}</span>
          )}
        </span>
      )}
    </>
  );

  const shell = `flex h-full min-h-14 w-full flex-col rounded-lg border p-1 text-left sm:min-h-[6.5rem] sm:p-1.5 ${s.cell} ${
    isToday ? "!border-[var(--color-primary)] shadow-[0_0_0_1px_var(--color-primary)]" : ""
  }`;

  return (
    <li data-date={day.date} data-state={state} className="min-w-0">
      {interactive ? (
        <Popover open={open} onOpenChange={onOpenChange}>
          <PopoverTrigger asChild>
            <button
              ref={triggerRef}
              type="button"
              aria-label={spoken}
              aria-current={isToday ? "date" : undefined}
              title={s.label}
              className={`${shell} transition-[filter] duration-state ease-state hover:brightness-[0.97] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background dark:hover:brightness-110`}
            >
              {body}
            </button>
          </PopoverTrigger>
          <PopoverContent
            align="start"
            collisionPadding={16}
            className="w-64 p-3"
            onCloseAutoFocus={onCloseAutoFocus}
          >
            <p className="flex items-center gap-1.5 text-body-sm text-themed">
              {s.Icon && <s.Icon className={`h-3.5 w-3.5 shrink-0 ${s.icon}`} aria-hidden />}
              <span className="font-semibold">{format(when, "EEE, MMM d")}</span>
              <span className="text-themed-dim">{s.label}</span>
            </p>
            {/* The Videos card's tile language: 9:16 poster, platform pill on top. */}
            <ul className="mt-2.5 grid grid-cols-3 gap-2" aria-label={`Videos on ${format(when, "MMMM d")}`}>
              {day.videos.map((v, i) => (
                <li key={v.postId} className="min-w-0">
                  <button
                    type="button"
                    onClick={() => onPick(v)}
                    aria-label={`Open video ${i + 1}: ${platformList(v.platforms)}`}
                    className="group relative block w-full rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
                  >
                    <Thumb
                      video={v}
                      className="w-full rounded-lg"
                      imgClassName="transition-opacity duration-state ease-state group-hover:opacity-90"
                    />
                    <span className="absolute left-1 top-1 inline-flex items-center gap-0.5 rounded-full bg-[color-mix(in_srgb,var(--surface)_92%,transparent)] px-1 py-0.5 shadow-sm">
                      {v.platforms.map((p) => (
                        <PlatformMark key={p} platform={p} className="h-2.5 w-2.5" />
                      ))}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
            {day.posted > day.videos.length && (
              <p className="mt-2 text-label text-themed-dim">
                {day.posted - day.videos.length} more not synced yet
              </p>
            )}
          </PopoverContent>
        </Popover>
      ) : (
        <div aria-label={spoken} role="group" aria-current={isToday ? "date" : undefined} title={s.label} className={shell}>
          {body}
        </div>
      )}
    </li>
  );
}
