"use client";

/**
 * The planner's CALENDAR view. Owner, 2026-11-14: *"calendar view should look
 * like metricool's"*, and the big earnings calendar that sat on top of the
 * page moves INTO this view.
 *
 * Metricool-style: calm, information-dense cards on a clean grid.
 *   - Week (the default from 640px): seven day columns, cards stacked by time.
 *     No 24-hour grid: creators post 1-5 a day, so an hour grid is mostly
 *     empty space. A ROLLING week: today plus the next six (owner,
 *     2026-11-14: "why is it showing the day today at the end"). The
 *     planner looks forward; ‹ reaches the past.
 *   - Month: up to three compact chips per day, then "+N more" (opens Day).
 *   - Day: an hour list with full cards and the post status label.
 *   - Below 640px: an agenda list (days as sticky headers). Week and Month
 *     have no room at 390.
 *
 * Every card names its deal (DealTag, the deal hue only via `dealEdgeStyle`)
 * and its creative phase (PhaseTag). The old legend keyed by post STATUS is
 * gone; the PhaseTag explains its own colour, and only FAILED, PUBLISHED and
 * PENDING_APPROVAL wear a small status icon.
 *
 * Drag to reschedule (Week, Day, Month, and the agenda below 640px) runs on
 * @dnd-kit/core with a DragOverlay, the Board's library and its motion
 * (lib/planner/drag-motion.ts): the card lifts and follows the pointer, the
 * source dims, the day under the pointer highlights, and on drop the card
 * settles into its new slot, or back home when the drop is refused.
 *
 * Mounted with NO props by the e2e visual harnesses and ContrastSev1Controls,
 * so every prop is optional and the no-prop behaviour is today's: a card click
 * goes to /posts/[id].
 */

import { useCallback, useEffect, useMemo, useReducer, useRef, useState, useSyncExternalStore } from "react";
import type { ReactNode } from "react";
import { useRouter } from "next/navigation";
import {
  DndContext,
  DragOverlay,
  MouseSensor,
  TouchSensor,
  useDraggable,
  useDroppable,
  useSensor,
  useSensors,
  type DragEndEvent,
  type DragStartEvent,
} from "@dnd-kit/core";
import {
  MOUSE_ACTIVATION,
  TOUCH_ACTIVATION,
  dropAnimationFor,
  liftClass,
  usePrefersReducedMotion,
} from "@/lib/planner/drag-motion";
import Link from "next/link";
import { Card } from "@/components/shadcn/card";
import { RippleLoader } from "@/components/shadcn/ripple-loader";
import { Badge } from "@/components/ui/Badge";
import { FacebookIcon, InstagramIcon, SnapchatIcon, TikTokIcon, YouTubeIcon } from "@/components/ui/PlatformIcon";
import { tabClass } from "@/components/ui/Tabs";
import { useImpersonation } from "@/components/ImpersonationBanner";
import { DealTag, type DealTagCampaign } from "@/components/posts/DealTag";
import { PhaseTag } from "@/components/posts/PhaseTag";
import { VideoThumbnail } from "@/components/posts/VideoThumbnail";
import { dealEdgeStyle, NO_DEAL_LABEL } from "@/components/posts/composer/DealOptionRow";
import { PHASE_BAR_FILL, PHASE_PILL_STYLES } from "@/components/posts/phase-pill-styles";
import { useToast } from "@/lib/toast-context";
import { safeJson } from "@/lib/safe-json";
import { isSwelloEditUnconfirmed, SWELLO_EDIT_UNCONFIRMED, SWELLO_EDIT_LOCKED } from "@/lib/swello/edit-response";
import {
  AlertCircle,
  CalendarDays,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Clock,
  Plus,
} from "lucide-react";
import {
  addDays,
  addMonths,
  addWeeks,
  endOfMonth,
  endOfWeek,
  format,
  isSameDay,
  isSameMonth,
  set,
  startOfDay,
  startOfMonth,
  startOfWeek,
  subMonths,
  subWeeks,
} from "date-fns";

import { derivePostTitle } from "@/lib/planner/post-title";
import { coerceCreativePhase, type CreativePhase } from "@/lib/planner/creative-phase";
import { deriveSlideoutArgs, type PlannerPost } from "@/lib/planner/grouping";
import { displayStatusLabel } from "@/lib/posts/targetless-status";
import { PLANNER_REFRESH_EVENT } from "@/lib/planner/refresh";
import { boostedFreezeLockReason } from "@/lib/scheduling/lead-time";
import { ProviderScheduleTimes, providerScheduleLabel } from "@/components/posts/ProviderScheduleTimes";
import { iconMeaningColor, iconMeaningTint } from "@/lib/design/icon-meaning";
import { fetchLossPayload, monthLossFromPayload } from "@/lib/finances/money-loss";
import {
  buildEarningsCalendar,
  formatDayMoney,
  formatLossMoney,
  localDayKey,
  localMonthKey,
  localMonthRange,
  type CalendarCampaignLine,
  type CalendarContentRow,
  type CalendarEarningRow,
  type DayLoss,
} from "@/lib/finances/earnings-calendar";

// ─── Types ──────────────────────────────────────────────────────────────────

interface CalendarPost {
  readonly id: string;
  readonly description: string | null;
  readonly status: string;
  readonly scheduledAt: string;
  readonly premiumRail?: boolean | null;
  readonly video?: { readonly id: string; readonly filename: string; readonly thumbnailUrl?: string | null } | null;
  readonly targets: readonly {
    readonly id: string;
    readonly remoteScheduledFor?: string | null;
    readonly providerStatus?: string | null;
    readonly igFacebookCrosspost?: boolean | null;
    readonly connectedAccount: { readonly platform: string; readonly username: string };
  }[];
  /**
   * Task #129 — fields lib/posts/targetless-status.ts's mid-pipeline
   * exception needs (a live campaign, an Ultra script-drop, a written
   * script, a linked reference video, or a creativePhase moved off
   * NOT_STARTED). GET /api/posts already ships these as raw ScheduledPost
   * columns; optional here since older cached payloads still typecheck.
   */
  readonly campaignId?: string | null;
  readonly creativePhase?: string;
  readonly ultraScriptDroppedAt?: string | null;
  readonly referenceVideoId?: string | null;
  readonly script?: string | null;
}

export interface PostCalendarProps {
  /** When set, a card opens the planner slide-out (same args as PostPlannerTable onRowClick). When absent: today's behaviour, router.push('/posts/'+id). */
  readonly onPostClick?: (campaignId: string, date: string, postId: string) => void;
  /** The page passes `financesOpen`: show daily earnings in day headers/cells and the period total in the toolbar. */
  readonly showEarnings?: boolean;
  /** From the page's status strip: cards of other phases dim (not hidden). */
  readonly focusPhase?: CreativePhase | null;
  /** Bumped by the page after a slide-out save: refetch. */
  readonly refreshKey?: number;
  /** Rendered at the right end of the calendar toolbar (the page puts its View menu here so there is ONE toolbar row). */
  readonly toolbarEnd?: React.ReactNode;
}

type ViewMode = "month" | "week" | "day";
const VIEW_ORDER: readonly ViewMode[] = ["day", "week", "month"];

/** The hour a "create on this day" affordance seeds, matching handleCreateOnDate. */
const CREATE_HOUR = 12;
const MONTH_CHIPS = 3;
const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const HOURS = Array.from({ length: 24 }, (_, i) => i);

const FOCUS_RING =
  "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)] focus-visible:ring-offset-1 focus-visible:ring-offset-[var(--background)]";

function canDragPost(post: CalendarPost) {
  return post.status === "SCHEDULED" && !boostedFreezeLockReason(post);
}

/** Enter / Space on a `role="button"` div, the way a native button answers. */
function onActivate(fn: () => void) {
  return (e: React.KeyboardEvent) => {
    if (e.target !== e.currentTarget) return;
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      fn();
    }
  };
}

// ─── Narrow viewport (agenda) ──────────────────────────────────────────────

const NARROW_QUERY = "(max-width: 639px)";
function subscribeNarrow(cb: () => void) {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return () => {};
  const mq = window.matchMedia(NARROW_QUERY);
  mq.addEventListener?.("change", cb);
  return () => mq.removeEventListener?.("change", cb);
}
function readNarrow() {
  return typeof window !== "undefined" && typeof window.matchMedia === "function"
    && window.matchMedia(NARROW_QUERY).matches;
}
function useNarrow() {
  return useSyncExternalStore(subscribeNarrow, readNarrow, () => false);
}

// ─── Earnings (fails soft) ──────────────────────────────────────────────────

interface FinancesMonthPayload {
  earnings?: CalendarEarningRow[];
  contentRows?: CalendarContentRow[];
  campaignEarnings?: CalendarCampaignLine[];
  summary?: { totalEarned?: number };
}

type DayMoney = ReadonlyMap<string, number | null>;
type DayLosses = ReadonlyMap<string, DayLoss>;

/**
 * One local month's per-day earned dollars, from the same read and the same
 * builder /finances uses (`buildEarningsCalendar`), so a day reads the same
 * figure on both pages. Only the earnings are taken: no projection params.
 */
async function readMonthEarnings(month: string, signal: AbortSignal): Promise<DayMoney> {
  const { start, end } = localMonthRange(month);
  const params = new URLSearchParams({
    start: start.toISOString(),
    end: end.toISOString(),
    activeDeals: "1",
  });
  const res = await fetch(`/api/finances?${params}`, { signal });
  if (!res.ok) throw new Error(`finances HTTP ${res.status}`);
  const data = ((await res.json()) ?? {}) as FinancesMonthPayload;
  const rows = Array.isArray(data.earnings) ? data.earnings : [];
  const model = buildEarningsCalendar({
    rows,
    contentRows: Array.isArray(data.contentRows) ? data.contentRows : rows,
    lines: Array.isArray(data.campaignEarnings) ? data.campaignEarnings : [],
    month,
    thisMonth: data.summary?.totalEarned,
  });
  return new Map(model.days.filter((d) => d.inMonth).map((d) => [d.date, d.earnings]));
}

/**
 * One local month's Money Lost estimate per completed day, from the SAME read
 * and computation /finances uses (lib/finances/money-loss.ts). No deal with a
 * daily target: an empty map, nothing to miss.
 */
async function readMonthLoss(month: string, signal: AbortSignal): Promise<DayLosses> {
  return monthLossFromPayload(month, await fetchLossPayload(month, signal))?.days ?? new Map();
}

/**
 * Per-day figures for the visible months (earnings or the loss estimate), or
 * `null` while a month's FIRST read is loading, when disabled, or when ANY
 * month's read failed. Null hides those figures and nothing else: the
 * calendar never waits on, or breaks over, these reads.
 *
 * One entry per month, stamped with the `refreshKey` it was read under. A
 * refresh re-reads a month whose stamp is stale but keeps showing its last
 * figures until the new ones land, so a save never blanks every day amount.
 */
function useMonthDays<V>(
  months: readonly string[],
  enabled: boolean,
  refreshKey: number,
  read: (month: string, signal: AbortSignal) => Promise<ReadonlyMap<string, V>>,
): ReadonlyMap<string, V> | null {
  const cache = useRef(new Map<string, { readonly key: number; readonly money: ReadonlyMap<string, V> | "error" }>());
  const [, rerender] = useReducer((n: number) => n + 1, 0);
  const monthsKey = months.join(",");

  useEffect(() => {
    if (!enabled) return;
    const ctrl = new AbortController();
    for (const m of monthsKey.split(",")) {
      if (cache.current.get(m)?.key === refreshKey) continue;
      read(m, ctrl.signal).then(
        (money) => {
          cache.current.set(m, { key: refreshKey, money });
          rerender();
        },
        () => {
          if (ctrl.signal.aborted) return;
          cache.current.set(m, { key: refreshKey, money: "error" });
          rerender();
        },
      );
    }
    return () => ctrl.abort();
    // `read` is a module-level function per call site: stable.
  }, [monthsKey, enabled, refreshKey]);

  if (!enabled) return null;
  const merged = new Map<string, V>();
  for (const m of months) {
    const money = cache.current.get(m)?.money;
    if (!money || money === "error") return null;
    for (const [day, amount] of money) merged.set(day, amount);
  }
  return merged;
}

/**
 * The day washes, the /finances calendar's language: green for a day that
 * earned, red for a completed day with an estimated loss (earned wins). The
 * production helpers at a lighter strength than /finances' empty cells (16%),
 * because chips sit on these: muted chip text keeps 4.5:1 in light and dark.
 */
const EARNED_WASH = iconMeaningTint("money", 10);
const LOSS_WASH = "color-mix(in srgb, var(--color-danger) 7%, transparent)";
const LOSS_TOOLTIP =
  "Estimate: daily-target videos you didn't post, priced at your recent pay per video. Never added to Earned.";

interface DayFigures {
  readonly money: DayMoney | null;
  readonly loss: DayLosses | null;
}

type DayTone = "earned" | "lost";
const WASH: Record<DayTone, string> = { earned: EARNED_WASH, lost: LOSS_WASH };

function dayTone({ money, loss }: DayFigures, day: Date): DayTone | undefined {
  const key = localDayKey(day);
  if ((money?.get(key) ?? 0) > 0) return "earned";
  if (loss?.get(key)) return "lost";
  return undefined;
}

/** "$12.40" in the money green on a day that earned; nothing on a $0 or unread day. */
function DayEarned({ money, day, className = "" }: { readonly money: DayMoney | null; readonly day: Date; readonly className?: string }) {
  const key = localDayKey(day);
  const amount = money?.get(key);
  if (amount == null || amount <= 0) return null;
  return (
    <span
      className={`shrink-0 text-[11px] font-semibold tabular-nums ${className}`}
      style={{ color: iconMeaningColor("money") }}
      data-testid={`calendar-day-earned-${key}`}
    >
      {formatDayMoney(amount)}
    </span>
  );
}

/** "−$52.50" in the loss red on a completed day that missed its targets. */
function DayLost({ loss, day, className = "" }: { readonly loss: DayLosses | null; readonly day: Date; readonly className?: string }) {
  const key = localDayKey(day);
  const lost = loss?.get(key);
  if (!lost) return null;
  return (
    <span
      className={`shrink-0 text-[11px] font-semibold tabular-nums ${className}`}
      style={{ color: "var(--color-danger)" }}
      title={`${formatLossMoney(lost.amount)} missed (estimate)`}
      data-testid={`calendar-day-lost-${key}`}
    >
      {formatLossMoney(lost.amount)}
    </span>
  );
}

/** Earned, then the loss line, stacked at the right of a day header. */
function DayFiguresBlock({ figures, day, className = "" }: { readonly figures: DayFigures; readonly day: Date; readonly className?: string }) {
  return (
    <span className={`flex shrink-0 flex-col items-end leading-4 ${className}`}>
      <DayEarned money={figures.money} day={day} />
      <DayLost loss={figures.loss} day={day} />
    </span>
  );
}

// ─── Small pieces ───────────────────────────────────────────────────────────

function CalendarPostDetails({ post }: { post: CalendarPost }) {
  const times = post.targets.flatMap(target => target.remoteScheduledFor && Number.isFinite(Date.parse(target.remoteScheduledFor)) ? [{
    time: target.remoteScheduledFor, label: providerScheduleLabel(target), status: target.providerStatus,
    facebookCrosspost: target.connectedAccount.platform === "INSTAGRAM" && target.igFacebookCrosspost === true,
  }] : []);
  const reason = post.status === "SCHEDULED" ? boostedFreezeLockReason(post) : null;
  if (!times.length && !reason) return null;
  return <div className="mt-1 min-w-0 space-y-1 whitespace-normal">
    {times.length > 0 && <ProviderScheduleTimes times={times} compact />}
    {reason && <p className="text-micro text-themed-muted" data-testid={`calendar-freeze-${post.id}`}>{reason}</p>}
  </div>;
}

const PLATFORM_ICONS: Record<string, (p: { className?: string }) => ReactNode> = {
  tiktok: TikTokIcon,
  instagram: InstagramIcon,
  facebook: FacebookIcon,
  youtube: YouTubeIcon,
  snapchat: SnapchatIcon,
};

function PlatformGlyphs({ post }: { post: CalendarPost }) {
  const platforms = [...new Set(post.targets.map((t) => t.connectedAccount.platform.toLowerCase()))];
  if (platforms.length === 0) return null;
  return (
    <span className="ml-auto flex shrink-0 items-center gap-1 text-themed-muted">
      {platforms.map((p) => {
        const Icon = PLATFORM_ICONS[p] ?? TikTokIcon;
        return (
          <span key={p} title={p} className="flex">
            <Icon className="h-3 w-3" />
          </span>
        );
      })}
    </span>
  );
}

const STATUS_ICONS: Record<string, { icon: typeof AlertCircle; label: string; className: string }> = {
  FAILED: { icon: AlertCircle, label: "Failed", className: "text-[var(--color-danger)]" },
  PUBLISHED: { icon: CheckCircle2, label: "Published", className: "text-[var(--color-success)]" },
  PENDING_APPROVAL: { icon: Clock, label: "Awaiting approval", className: "text-[var(--color-warning)]" },
};

function PostStatusIcon({ status }: { status: string }) {
  const s = STATUS_ICONS[status];
  if (!s) return null;
  const Icon = s.icon;
  return (
    <span role="img" aria-label={s.label} title={s.label} className={`flex shrink-0 ${s.className}`} data-testid={`calendar-status-${status}`}>
      <Icon className="h-3 w-3" aria-hidden="true" />
    </span>
  );
}

function getStatusBadgeVariant(status: string) {
  switch (status) {
    case "PUBLISHED": return "success" as const;
    case "FAILED": return "error" as const;
    case "SCHEDULED": return "default" as const;
    default: return "glass" as const;
  }
}

/**
 * Owner 2026-08-03 (raised twice): "there shouldn't be this incomplete
 * thing... on the rows". Task #129's red "Incomplete" pill used to render
 * here for a targetless SCHEDULED row; it does not anymore.
 *
 * But dropping the pill alone let this badge fall back to printing
 * `post.status` — "SCHEDULED" — on exactly the rows where that word is false
 * (the publish worker requires `targets.length > 0`, so the post can never
 * go out). So the ORDINARY badge, same variant and same weight, with no icon
 * and no alert colour, simply reads the honest label. Shown in the Day view,
 * the one view with room for a status word.
 */
function StatusBadge({ post }: { post: CalendarPost }) {
  const label = displayStatusLabel({
    status: post.status,
    videoId: post.video?.id ?? null,
    targetCount: post.targets.length,
    campaignId: post.campaignId ?? null,
    creativePhase: post.creativePhase ?? "NOT_STARTED",
    ultraScriptDroppedAt: post.ultraScriptDroppedAt ?? null,
    referenceVideoId: post.referenceVideoId ?? null,
    script: post.script ?? null,
  });
  return <Badge variant={getStatusBadgeVariant(post.status)}>{label}</Badge>;
}

/** The deal-colour left edge. Same bar as DealOptionRow; painted only through dealEdgeStyle. */
function DealEdge() {
  return (
    <span
      aria-hidden
      className="absolute inset-y-0 left-0 w-[3px] bg-[var(--campaign-edge)] dark:bg-[var(--campaign-edge-dark)]"
    />
  );
}

interface CardProps {
  readonly post: CalendarPost;
  readonly campaign: DealTagCampaign | null;
  readonly dimmed: boolean;
  /** `canDragPost`, and false under read-only View-as. */
  readonly draggable: boolean;
  readonly onOpen: (post: CalendarPost) => void;
}

/**
 * The dnd-kit hookup of an in-grid card. Absent on the DragOverlay copy, which
 * is a picture of the card, not a second draggable with the same id.
 */
interface DragHandle {
  readonly ref: (el: HTMLElement | null) => void;
  readonly listeners: ReturnType<typeof useDraggable>["listeners"];
  readonly isDragging: boolean;
}

/** What a drop zone stands for: a day (keep the post's time) or a day at an hour (Day view). */
interface DropTargetData {
  readonly day: Date;
  readonly hour?: number;
}

function useDragHandle(post: CalendarPost, draggable: boolean): DragHandle {
  const { setNodeRef, listeners, isDragging } = useDraggable({ id: post.id, disabled: !draggable });
  return { ref: setNodeRef, listeners: draggable ? listeners : undefined, isDragging };
}

/**
 * A drop zone. `className` is a function of `isOver` so each view keeps its own
 * shape; the highlight is the Board column's `--sel`.
 */
function DropZone({
  id,
  target,
  className,
  style,
  children,
  ...rest
}: {
  readonly id: string;
  readonly target: DropTargetData;
  readonly className: (isOver: boolean) => string;
  readonly style?: (isOver: boolean) => React.CSSProperties | undefined;
  readonly children: ReactNode;
} & Omit<React.HTMLAttributes<HTMLDivElement>, "className" | "style" | "children" | "id">) {
  const { setNodeRef, isOver } = useDroppable({ id, data: target });
  return (
    <div ref={setNodeRef} data-drop-over={isOver ? "true" : undefined} className={className(isOver)} style={style?.(isOver)} {...rest}>
      {children}
    </div>
  );
}

const DROP_OVER = "bg-[var(--sel)]";

// ─── Card (week, day, agenda) ───────────────────────────────────────────────

function CalendarPostCard({
  post, campaign, dimmed, draggable, onOpen, showStatus = false, drag, className = "",
}: CardProps & { readonly showStatus?: boolean; readonly drag?: DragHandle; readonly className?: string }) {
  const phase = coerceCreativePhase(post.creativePhase);
  return (
    <div
      ref={drag?.ref}
      {...drag?.listeners}
      role="button"
      tabIndex={0}
      data-testid={drag ? `calendar-post-${post.id}` : `calendar-drag-overlay-${post.id}`}
      data-draggable={draggable ? "true" : "false"}
      data-dimmed={dimmed ? "true" : undefined}
      title={boostedFreezeLockReason(post) ?? undefined}
      onClick={() => onOpen(post)}
      onKeyDown={onActivate(() => onOpen(post))}
      style={campaign ? dealEdgeStyle(campaign.color) : undefined}
      className={`group relative min-w-0 max-w-full touch-manipulation overflow-hidden rounded-md border border-[var(--hairline)] bg-[var(--surface-secondary)] py-1.5 pl-2.5 pr-2 [container-type:inline-size] text-left transition-[opacity,background-color] hover:bg-[var(--surface-hover)] ${FOCUS_RING} ${
        draggable ? "cursor-grab active:cursor-grabbing" : "cursor-pointer"
      } ${dimmed || drag?.isDragging ? "opacity-40" : ""} ${className}`}
    >
      {campaign && <DealEdge />}
      <div className="flex min-w-0 flex-wrap items-center gap-x-1 gap-y-0.5 text-[11px] leading-4">
        <span className="shrink-0 font-semibold tabular-nums text-themed">
          {format(new Date(post.scheduledAt), "h:mm a")}
        </span>
        <PostStatusIcon status={post.status} />
        <PlatformGlyphs post={post} />
      </div>
      <div className="mt-0.5 flex min-w-0 items-start gap-2">
        <p
          className="line-clamp-2 min-w-0 flex-1 text-xs leading-4 text-themed [overflow-wrap:anywhere]"
          data-testid={`calendar-title-${post.id}`}
        >
          {derivePostTitle(post)}
        </p>
        {/* The card is its own size container: in a narrow week column
            (production at 1024-1280, with the sidebar) a 40px thumbnail
            would leave the title one word wide, so it shows only when the
            card itself has room. */}
        {/* A videoless post shows NO thumbnail: the title takes the width.
            With a video it is the SAME path the List row uses
            (`VideoThumbnail`): the stored JPEG, else a first-frame capture,
            and the List's quiet framed-image icon while loading or on
            failure. Never a generated swatch (owner, 2026-11-14: "don't have
            like these weird gradient AI squares"). */}
        {post.video?.id && (
          <span className="hidden h-10 w-10 shrink-0 [@container_(min-width:7.5rem)]:flex items-center justify-center overflow-hidden rounded bg-[var(--surface-hover)]">
            <VideoThumbnail videoId={post.video.id} preloadedUrl={post.video.thumbnailUrl ?? undefined} />
          </span>
        )}
      </div>
      <div className="mt-1.5 flex min-w-0 flex-wrap items-center gap-1">
        <DealTag campaign={campaign} size="sm" className="min-w-0" />
        <PhaseTag phase={phase} />
      </div>
      <CalendarPostDetails post={post} />
      {showStatus && (
        <div className="mt-1.5">
          <StatusBadge post={post} />
        </div>
      )}
    </div>
  );
}

// ─── Chip (month) ───────────────────────────────────────────────────────────

function CalendarMonthChip({
  post, campaign, dimmed, draggable, onOpen, drag, className = "",
}: CardProps & { readonly drag?: DragHandle; readonly className?: string }) {
  const phase = coerceCreativePhase(post.creativePhase);
  const time = format(new Date(post.scheduledAt), "h:mmaaaaa");
  // Same derivation the List view uses, so the two never disagree about the
  // same post (see lib/planner/post-title.ts).
  const label = derivePostTitle(post);
  const freeze = boostedFreezeLockReason(post);
  return (
    <div
      ref={drag?.ref}
      {...drag?.listeners}
      role="button"
      tabIndex={0}
      data-testid={drag ? `calendar-post-${post.id}` : `calendar-drag-overlay-${post.id}`}
      data-draggable={draggable ? "true" : "false"}
      data-dimmed={dimmed ? "true" : undefined}
      onClick={(e) => {
        e.stopPropagation();
        onOpen(post);
      }}
      onKeyDown={onActivate(() => onOpen(post))}
      title={`${time} · ${label} · ${campaign?.name ?? NO_DEAL_LABEL} · ${PHASE_PILL_STYLES[phase].label}${freeze ? ` · ${freeze}` : ""}`}
      className={`min-w-0 w-full touch-manipulation overflow-hidden rounded px-1 py-0.5 text-left text-[11px] leading-4 transition-[opacity,background-color] hover:bg-[var(--surface-hover)] ${FOCUS_RING} ${
        draggable ? "cursor-grab active:cursor-grabbing" : "cursor-pointer"
      } ${dimmed || drag?.isDragging ? "opacity-40" : ""} ${className}`}
    >
      <span className="flex min-w-0 items-center gap-1">
        <span className="shrink-0 font-semibold tabular-nums text-themed">{time}</span>
        <DealTag campaign={campaign} hideName className="shrink-0" />
        <span className="block min-w-0 flex-1 truncate text-themed-muted" data-testid={`calendar-title-${post.id}`}>
          {label}
        </span>
        <span aria-hidden className="h-1.5 w-1.5 shrink-0 rounded-full" style={{ background: PHASE_BAR_FILL[phase] }} />
        <span className="sr-only">{PHASE_PILL_STYLES[phase].label}</span>
      </span>
      <CalendarPostDetails post={post} />
    </div>
  );
}

function DraggablePostCard(props: CardProps & { readonly showStatus?: boolean }) {
  const drag = useDragHandle(props.post, props.draggable);
  return <CalendarPostCard {...props} drag={drag} />;
}

function DraggableMonthChip(props: CardProps) {
  const drag = useDragHandle(props.post, props.draggable);
  return <CalendarMonthChip {...props} drag={drag} />;
}

// ─── Data helpers ───────────────────────────────────────────────────────────

function parseCampaigns(raw: unknown): ReadonlyMap<string, DealTagCampaign> {
  const map = new Map<string, DealTagCampaign>();
  if (!Array.isArray(raw)) return map;
  for (const c of raw as Record<string, unknown>[]) {
    if (!c || typeof c.id !== "string" || typeof c.name !== "string") continue;
    map.set(c.id, {
      id: c.id,
      name: c.name,
      color: typeof c.color === "string" ? c.color : null,
      logoUrl: typeof c.logoUrl === "string" ? c.logoUrl : null,
    });
  }
  return map;
}

/** The rolling week: `date` and the six days after it (not a Sunday-start week). */
function getWeekDays(date: Date): Date[] {
  const start = startOfDay(date);
  return Array.from({ length: 7 }, (_, i) => addDays(start, i));
}

function getMonthGridDays(date: Date): Date[] {
  const days: Date[] = [];
  const last = endOfWeek(endOfMonth(date));
  for (let d = startOfWeek(startOfMonth(date)); d <= last; d = addDays(d, 1)) days.push(d);
  return days;
}

// ─── Main Component ─────────────────────────────────────────────────────────

export function PostCalendar({
  onPostClick,
  showEarnings = false,
  focusPhase = null,
  refreshKey: refreshKeyProp,
  toolbarEnd,
}: PostCalendarProps = {}) {
  const refreshKey = refreshKeyProp ?? 0;
  const router = useRouter();
  const toast = useToast();
  // View-as is read-only: the server 403s the reschedule PATCH, so no drag.
  const { readOnly } = useImpersonation();
  const today = new Date();
  const narrow = useNarrow();
  const [currentDate, setCurrentDate] = useState<Date>(today);
  const [posts, setPosts] = useState<CalendarPost[]>([]);
  const [campaigns, setCampaigns] = useState<ReadonlyMap<string, DealTagCampaign>>(new Map());
  const [isLoading, setIsLoading] = useState(true);
  const [chosenView, setChosenView] = useState<ViewMode>("week");
  const [activeId, setActiveId] = useState<string | null>(null);
  const reducedMotion = usePrefersReducedMotion();
  const sensors = useSensors(
    useSensor(MouseSensor, { activationConstraint: MOUSE_ACTIVATION }),
    // A press-and-hold, so a swipe on a phone still scrolls the agenda.
    useSensor(TouchSensor, { activationConstraint: TOUCH_ACTIVATION }),
  );
  const [fetchError, setFetchError] = useState<string | null>(null);
  // Below 640px the agenda list replaces every view; it steps by week.
  const viewMode: ViewMode = narrow ? "week" : chosenView;

  // Latest request wins: an older read that lands late is dropped.
  const fetchSeq = useRef(0);
  // After one good load, a failed REFETCH keeps the posts on screen (the
  // board does the same); the error card is only for a calendar with nothing.
  const hasLoaded = useRef(false);

  const fetchPosts = useCallback(async () => {
    const mySeq = ++fetchSeq.current;
    const fail = (message: string) => {
      if (mySeq === fetchSeq.current && !hasLoaded.current) setFetchError(message);
    };
    setFetchError(null);
    try {
      // /api/posts is read FIRST: the deal join is a nice-to-have that must
      // never stall or fail the calendar, so its read fails soft to "no deal".
      const postsRead = fetch("/api/posts");
      const campaignsRead = fetch("/api/campaigns")
        .then((r) => (r && r.ok ? r.json() : null))
        .catch(() => null);
      const [res, campaignsData] = await Promise.all([postsRead, campaignsRead]);
      if (!res.ok) {
        fail("Failed to load posts. Please try again.");
        return;
      }
      const data = await res.json();
      if (mySeq !== fetchSeq.current) return;
      hasLoaded.current = true;
      setPosts(Array.isArray(data) ? data : []);
      setCampaigns(parseCampaigns(campaignsData));
    } catch (err) {
      console.error("Failed to fetch posts:", err);
      fail("Could not connect to the server. Please check your connection and try again.");
    } finally {
      if (mySeq === fetchSeq.current) setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchPosts();
  }, [fetchPosts]);

  // With a `refreshKey` the page already turns the refresh event into a key
  // bump; listening as well would fetch twice per event.
  const listensForRefresh = refreshKeyProp === undefined;
  useEffect(() => {
    if (!listensForRefresh) return;
    const handler = () => {
      void fetchPosts();
    };
    window.addEventListener(PLANNER_REFRESH_EVENT, handler);
    return () => window.removeEventListener(PLANNER_REFRESH_EVENT, handler);
  }, [fetchPosts, listensForRefresh]);

  // The page bumps `refreshKey` after a slide-out save. The mount read above
  // already covers the first value.
  const lastRefreshKey = useRef(refreshKey);
  useEffect(() => {
    if (lastRefreshKey.current === refreshKey) return;
    lastRefreshKey.current = refreshKey;
    void fetchPosts();
  }, [refreshKey, fetchPosts]);

  // ─── Reschedule via PATCH ───────────────────────────────────────────────

  /**
   * A refused drop (frozen, a past time) returns before anything moves, so the
   * drag overlay animates back home. An accepted one moves the card at once
   * (optimistic), so the overlay settles into the new slot; anything short of
   * a confirmed save re-reads the posts, which puts the card back where the
   * server says it is.
   */
  const reschedulePost = async (postId: string, newDate: Date) => {
    const post = posts.find(row => row.id === postId);
    const reason = post && boostedFreezeLockReason(post);
    if (reason) { toast.warning(reason); return; }
    if (newDate <= new Date()) {
      toast.warning("Can't reschedule to a past time.");
      return;
    }

    setPosts((prev) => prev.map((p) => (p.id === postId ? { ...p, scheduledAt: newDate.toISOString() } : p)));
    const resync = () => void fetchPosts();
    try {
      const res = await fetch(`/api/posts/${postId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ scheduledAt: newDate.toISOString() }),
      });

      // safeJson never throws — a 500 with an empty body used to make the
      // old `res.json()` call throw "Unexpected end of JSON input" straight
      // into the user-facing toast below.
      const data = await safeJson<{ error?: string }>(res);
      if (!res.ok || data === null) {
        toast.error(
          res.status === 423 ? SWELLO_EDIT_LOCKED : data?.error ?? `Failed to reschedule post (HTTP ${res.status}).`,
        );
        resync();
        return;
      }

      if (isSwelloEditUnconfirmed(res.status, data)) {
        toast.warning(SWELLO_EDIT_UNCONFIRMED);
        resync();
        return;
      }
      toast.success("Post rescheduled!");
      await fetchPosts();
    } catch {
      toast.error("Failed to reschedule post.");
      resync();
    }
  };

  // ─── Drag handlers ─────────────────────────────────────────────────────

  const handleDragStart = (e: DragStartEvent) => setActiveId(String(e.active.id));

  /**
   * A day keeps the post's time; a Day-view hour keeps its minutes. The same
   * rules as ever: read-only View-as and a non-draggable post move nothing
   * (dnd-kit never starts their drag; this is the belt to that), and
   * reschedulePost refuses a frozen post and a past time.
   */
  const handleDragEnd = (e: DragEndEvent) => {
    setActiveId(null);
    const target = e.over?.data.current as DropTargetData | undefined;
    const post = posts.find((p) => p.id === String(e.active.id));
    if (!target || !post || readOnly || !canDragPost(post)) return;
    const original = new Date(post.scheduledAt);
    const newDate = set(target.day, {
      hours: target.hour ?? original.getHours(),
      minutes: original.getMinutes(),
      seconds: 0,
      milliseconds: 0,
    });
    if (newDate.getTime() === original.getTime()) return;
    void reschedulePost(post.id, newDate);
  };

  // ─── Open a post ───────────────────────────────────────────────────────

  /** The planner slide-out when the page wires it, with the table's own
   *  derivation of its args; otherwise the post page, as before. */
  const openPost = (post: CalendarPost) => {
    if (onPostClick) {
      const args = deriveSlideoutArgs(post as unknown as PlannerPost, format(new Date(), "yyyy-MM-dd"));
      onPostClick(args.campaignId, args.date, args.postId);
      return;
    }
    router.push(`/posts/${post.id}`);
  };

  const openDay = (day: Date) => {
    setCurrentDate(day);
    setChosenView("day");
  };

  // ─── Click-to-create ───────────────────────────────────────────────────

  /**
   * ⛳ ONE ROUTE FOR EVERY "create on this day" AFFORDANCE.
   *
   * `tab=new` is stated rather than left to the page's default. The calendar is
   * reached at `?tab=planner`, so a bare `?scheduledAt=` used to drop the tab
   * and rely on "unknown tab falls back to the composer" — true today, and
   * exactly the kind of default a later change silently reverses, which would
   * land the creator back on the list they clicked out of.
   *
   * `scheduledAt` is an ISO instant; `NewVideoComposer` reads it on mount and
   * ignores a past one (see its own note).
   */
  const openComposerAt = (when: Date) => {
    router.push(
      `/posts/create?tab=new&scheduledAt=${encodeURIComponent(when.toISOString())}`,
    );
  };

  const handleCreateOnDate = (date: Date) => {
    openComposerAt(
      set(date, { hours: CREATE_HOUR, minutes: 0, seconds: 0, milliseconds: 0 }),
    );
  };

  const handleCreateOnHour = (date: Date, hour: number) => {
    openComposerAt(
      set(date, { hours: hour, minutes: 0, seconds: 0, milliseconds: 0 }),
    );
  };

  // ─── Navigation ────────────────────────────────────────────────────────

  const goBack = () => {
    if (viewMode === "month") setCurrentDate((d) => subMonths(d, 1));
    else if (viewMode === "week") setCurrentDate((d) => subWeeks(d, 1));
    else setCurrentDate((d) => addDays(d, -1));
  };

  const goForward = () => {
    if (viewMode === "month") setCurrentDate((d) => addMonths(d, 1));
    else if (viewMode === "week") setCurrentDate((d) => addWeeks(d, 1));
    else setCurrentDate((d) => addDays(d, 1));
  };

  const goToday = () => setCurrentDate(new Date());

  const weekDays = getWeekDays(currentDate);
  const headerLabel = () => {
    if (viewMode === "month") return format(currentDate, "MMMM yyyy");
    if (viewMode === "week") {
      const [first, last] = [weekDays[0], weekDays[6]];
      return isSameMonth(first, last)
        ? `${format(first, "MMM d")} – ${format(last, "d, yyyy")}`
        : `${format(first, "MMM d")} – ${format(last, "MMM d, yyyy")}`;
    }
    return format(currentDate, "EEEE, MMMM d, yyyy");
  };

  // ─── Grouping ──────────────────────────────────────────────────────────

  const postsByDay = useMemo(() => {
    const map = new Map<string, CalendarPost[]>();
    for (const p of posts) {
      const at = new Date(p.scheduledAt);
      if (Number.isNaN(at.getTime())) continue;
      const key = localDayKey(at);
      const list = map.get(key);
      if (list) list.push(p);
      else map.set(key, [p]);
    }
    for (const list of map.values()) {
      list.sort((a, b) => new Date(a.scheduledAt).getTime() - new Date(b.scheduledAt).getTime());
    }
    return map;
  }, [posts]);
  const postsOn = (d: Date) => postsByDay.get(localDayKey(d)) ?? [];

  // ─── Earnings ──────────────────────────────────────────────────────────

  const periodDays =
    viewMode === "month"
      ? getMonthGridDays(currentDate).filter((d) => isSameMonth(d, currentDate))
      : viewMode === "week"
        ? weekDays
        : [currentDate];
  const earningMonths = [...new Set(periodDays.map((d) => localMonthKey(d)))];
  const dayMoney = useMonthDays(earningMonths, showEarnings, refreshKey, readMonthEarnings);
  const dayLoss = useMonthDays(earningMonths, showEarnings, refreshKey, readMonthLoss);
  const figures: DayFigures = { money: dayMoney, loss: dayLoss };
  const periodEarned = dayMoney
    ? periodDays.reduce((sum, d) => sum + (dayMoney.get(localDayKey(d)) ?? 0), 0)
    : null;
  // An estimate: shown beside Earned, never added to it.
  const periodMissed = dayLoss
    ? Math.round(periodDays.reduce((sum, d) => sum + (dayLoss.get(localDayKey(d))?.amount ?? 0), 0) * 100) / 100
    : 0;

  // ─── Day view: open at the first post (or 8 AM), not at midnight ─────

  const dayScrollRef = useRef<HTMLDivElement>(null);
  const dayFirstHour = viewMode === "day" ? (postsOn(currentDate)[0] ? new Date(postsOn(currentDate)[0].scheduledAt).getHours() : 8) : null;
  useEffect(() => {
    const box = dayScrollRef.current;
    if (!box || dayFirstHour == null) return;
    const row = box.querySelector<HTMLElement>(`[data-hour="${Math.max(0, dayFirstHour - 1)}"]`);
    if (row) box.scrollTop = row.offsetTop - box.offsetTop;
  }, [dayFirstHour, currentDate]);

  const dimmed = (p: CalendarPost) => !!focusPhase && coerceCreativePhase(p.creativePhase) !== focusPhase;
  const cardProps = (p: CalendarPost): CardProps => ({
    post: p,
    campaign: (p.campaignId && campaigns.get(p.campaignId)) || null,
    dimmed: dimmed(p),
    draggable: !readOnly && canDragPost(p),
    onOpen: openPost,
  });
  const activePost = activeId ? posts.find((p) => p.id === activeId) : undefined;

  // ─── States ────────────────────────────────────────────────────────────

  if (isLoading) {
    return (
      <div className="relative flex h-[32rem] items-center justify-center" aria-busy="true">
        <RippleLoader variant="drop" className="absolute" />
      </div>
    );
  }

  if (fetchError) {
    return (
      <div className="flex h-[32rem] items-center justify-center">
        <Card className="p-8 max-w-md text-center">
          <div className="w-12 h-12 rounded-2xl bg-[color-mix(in_srgb,var(--color-danger)_10%,transparent)] border border-[color-mix(in_srgb,var(--color-danger)_20%,transparent)] flex items-center justify-center mx-auto mb-4">
            <CalendarDays className="w-6 h-6 text-[var(--color-danger)]" />
          </div>
          <h2 className="text-lg font-semibold text-themed mb-2">Something went wrong</h2>
          <p className="text-sm text-themed-muted mb-5">{fetchError}</p>
          <button
            onClick={() => {
              setIsLoading(true);
              fetchPosts();
            }}
            className={`inline-flex items-center gap-2 px-4 py-2 rounded-xl text-sm font-medium glass-button-primary transition-all ${FOCUS_RING}`}
          >
            Try again
          </button>
        </Card>
      </div>
    );
  }

  const iconButton = `flex h-7 w-7 items-center justify-center rounded-md text-themed-muted transition-colors hover:bg-[var(--surface-hover)] hover:text-themed ${FOCUS_RING}`;
  const isToday = (d: Date) => isSameDay(d, today);

  return (
    <DndContext
      sensors={sensors}
      onDragStart={handleDragStart}
      onDragEnd={handleDragEnd}
      onDragCancel={() => setActiveId(null)}
    >
    <div className="space-y-3">
      {/* ═══════════ TOOLBAR (one row) ═══════════ */}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <div className="flex items-center gap-1">
          <button type="button" onClick={goBack} aria-label={`Previous ${viewMode}`} className={iconButton}>
            <ChevronLeft className="h-4 w-4" aria-hidden="true" />
          </button>
          <button
            type="button"
            onClick={goToday}
            className={`rounded-md border border-themed px-2.5 py-1 text-control font-medium text-themed-muted transition-colors hover:bg-[var(--surface-hover)] hover:text-themed ${FOCUS_RING}`}
          >
            Today
          </button>
          <button type="button" onClick={goForward} aria-label={`Next ${viewMode}`} className={iconButton}>
            <ChevronRight className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>
        <h2 className="text-sm font-semibold text-themed tabular-nums">{headerLabel()}</h2>
        {periodEarned != null && (
          <span className="text-xs text-themed-muted" data-testid="calendar-period-earned">
            Earned <span className="font-medium tabular-nums text-themed">{formatDayMoney(periodEarned)}</span>
          </span>
        )}
        {periodMissed > 0 && (
          <span className="text-xs text-themed-muted" data-testid="calendar-period-missed" title={LOSS_TOOLTIP}>
            Missed{" "}
            <span className="font-medium tabular-nums" style={{ color: "var(--color-danger)" }}>
              ~{formatDayMoney(periodMissed)}
            </span>
          </span>
        )}
        <div className="ml-auto flex items-center gap-2">
          {!narrow && (
            <div role="group" aria-label="Calendar range" className="inline-flex items-center gap-1 rounded-lg p-0.5 surface-secondary">
              {VIEW_ORDER.map((mode) => (
                <button
                  key={mode}
                  type="button"
                  aria-pressed={chosenView === mode}
                  onClick={() => setChosenView(mode)}
                  className={`${tabClass("segmented", chosenView === mode)} capitalize ${FOCUS_RING}`}
                >
                  {mode}
                </button>
              ))}
            </div>
          )}
          {toolbarEnd}
        </div>
      </div>

      {/* ═══════════ EMPTY STATE ═══════════ */}
      {posts.length === 0 && (
        <div className="surface-card flex flex-wrap items-center justify-between gap-2 px-4 py-3">
          <p className="text-sm text-themed-muted">No posts planned yet. Pick a day to add one.</p>
          <Link
            href="/posts/create?tab=new"
            className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-control font-medium text-[var(--link)] hover:bg-[var(--surface-hover)] ${FOCUS_RING}`}
          >
            <Plus className="h-3.5 w-3.5" aria-hidden="true" />
            New post
          </Link>
        </div>
      )}

      {/* ═══════════ AGENDA (below 640px) ═══════════ */}
      {narrow && (
        <div className="surface-card overflow-clip" data-testid="calendar-agenda">
          {weekDays.map((d) => {
            const dayPosts = postsOn(d);
            const tone = dayTone(figures, d);
            return (
              <DropZone
                key={d.toISOString()}
                id={`agenda-${localDayKey(d)}`}
                target={{ day: d }}
                className={(over) => `border-b border-[var(--hairline)] transition-colors duration-150 last:border-b-0 ${over ? DROP_OVER : ""}`}
              >
                {/* Sticks BELOW the Auto Poster page's own sticky header, whose
                    live height the page publishes as --auto-poster-sticky-h
                    (0 anywhere else this calendar mounts). */}
                <header
                  className="sticky top-[var(--auto-poster-sticky-h,0px)] z-[1] flex items-center justify-between gap-2 bg-[var(--surface)] px-3 py-2"
                  // The wash layers OVER the opaque surface: a sticky header
                  // must still hide the cards scrolling under it.
                  style={tone ? { backgroundImage: `linear-gradient(${WASH[tone]}, ${WASH[tone]})` } : undefined}
                  data-wash={tone}
                  data-testid={`calendar-day-head-${localDayKey(d)}`}
                >
                  <span className={`text-xs font-medium ${isToday(d) ? "text-[var(--link)]" : "text-themed-muted"}`}>
                    <span>{format(d, "EEE")}</span> <span>{format(d, "MMM d")}</span>
                    {isToday(d) && <span className="ml-1.5 font-normal">Today</span>}
                  </span>
                  <span className="flex shrink-0 items-baseline gap-2">
                    <DayEarned money={dayMoney} day={d} />
                    <DayLost loss={dayLoss} day={d} />
                  </span>
                </header>
                <div className="space-y-1.5 px-2 pb-2">
                  {dayPosts.map((p) => (
                    <DraggablePostCard key={p.id} {...cardProps(p)} />
                  ))}
                  {dayPosts.length === 0 && (
                    <button
                      type="button"
                      onClick={() => handleCreateOnDate(d)}
                      className={`flex w-full items-center gap-1.5 rounded-md px-2 py-1.5 text-xs text-themed-dim transition-colors hover:bg-[var(--surface-hover)] hover:text-themed-muted ${FOCUS_RING}`}
                    >
                      <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                      Add a post
                    </button>
                  )}
                </div>
              </DropZone>
            );
          })}
        </div>
      )}

      {/* ═══════════ WEEK VIEW ═══════════ */}
      {!narrow && viewMode === "week" && (
        <div data-tutorial="calendar-grid" className="surface-card grid grid-cols-7 overflow-hidden">
          {weekDays.map((d) => {
            const dayPosts = postsOn(d);
            const hour = CREATE_HOUR;
            const tone = dayTone(figures, d);
            return (
              <DropZone
                key={d.toISOString()}
                id={`week-${localDayKey(d)}`}
                target={{ day: d }}
                className={(over) => `group/col flex min-w-0 flex-col border-r border-[var(--hairline)] transition-colors duration-150 last:border-r-0 ${over ? DROP_OVER : ""}`}
              >
                <header
                  className="flex items-start justify-between gap-1 border-b border-[var(--hairline)] px-2 py-2"
                  style={tone ? { background: WASH[tone] } : undefined}
                  data-wash={tone}
                  data-testid={`calendar-day-head-${localDayKey(d)}`}
                >
                  <div
                    role="button"
                    tabIndex={0}
                    onClick={() => openDay(d)}
                    onKeyDown={onActivate(() => openDay(d))}
                    aria-label={`Open ${format(d, "EEEE, MMMM d")}`}
                    className={`flex min-w-0 cursor-pointer items-baseline gap-1.5 rounded px-0.5 ${FOCUS_RING}`}
                  >
                    <span className="text-[11px] font-medium text-themed-muted">{format(d, "EEE")}</span>
                    <span
                      className={`text-sm font-semibold tabular-nums ${
                        isToday(d) ? "rounded-full bg-[var(--sel)] px-1.5 text-[var(--link)]" : "text-themed"
                      }`}
                    >
                      {format(d, "d")}
                    </span>
                  </div>
                  <DayFiguresBlock figures={figures} day={d} className="pt-0.5" />
                </header>
                <div
                  className="flex min-h-[26rem] flex-1 flex-col gap-1.5 p-1.5"
                  onDoubleClick={(e) => {
                    if (e.target === e.currentTarget) handleCreateOnDate(d);
                  }}
                >
                  {dayPosts.map((p) => (
                    <DraggablePostCard key={p.id} {...cardProps(p)} />
                  ))}
                  <button
                    type="button"
                    onClick={() => handleCreateOnHour(d, hour)}
                    aria-label={`New post on ${format(d, "EEEE, MMMM d")} at ${format(set(d, { hours: hour }), "h:00 a")}`}
                    className={`flex h-7 shrink-0 items-center justify-center rounded-md text-themed-dim opacity-0 transition-opacity hover:bg-[var(--surface-hover)] group-hover/col:opacity-100 focus:opacity-100 ${FOCUS_RING}`}
                  >
                    <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                  </button>
                </div>
              </DropZone>
            );
          })}
        </div>
      )}

      {/* ═══════════ MONTH VIEW ═══════════ */}
      {!narrow && viewMode === "month" && (
        <div data-tutorial="calendar-grid" className="surface-card overflow-hidden">
          <div className="grid grid-cols-7 border-b border-[var(--hairline)]">
            {WEEKDAYS.map((day) => (
              <div key={day} className="px-2 py-1.5 text-[11px] font-medium text-themed-muted">
                {day}
              </div>
            ))}
          </div>
          <div className="grid grid-cols-7">
            {getMonthGridDays(currentDate).map((d, i) => {
              const inMonth = isSameMonth(d, currentDate);
              const tone = dayTone(figures, d);
              const dayPosts = postsOn(d);
              const overflow = Math.max(0, dayPosts.length - MONTH_CHIPS);
              return (
                <DropZone
                  key={d.toISOString()}
                  id={`month-${localDayKey(d)}`}
                  target={{ day: d }}
                  onDoubleClick={(e) => {
                    // The cell's own empty space only: a chip, the day
                    // number or "+N more" opens something else.
                    if (e.target === e.currentTarget) handleCreateOnDate(d);
                  }}
                  data-testid={`calendar-day-cell-${localDayKey(d)}`}
                  // The drop highlight wins over the day wash while a card hovers.
                  data-wash={inMonth ? tone : undefined}
                  style={(over) => (!over && inMonth && tone ? { background: WASH[tone] } : undefined)}
                  className={(over) => `flex min-h-[7.5rem] min-w-0 flex-col gap-0.5 border-[var(--hairline)] p-1 transition-colors duration-150 ${
                    i % 7 !== 6 ? "border-r" : ""
                  } ${i >= 7 ? "border-t" : ""} ${over ? DROP_OVER : ""}`}
                >
                  <div className="flex items-center justify-between gap-1 px-0.5">
                    <button
                      type="button"
                      onClick={() => openDay(d)}
                      title={`Open ${format(d, "EEEE, MMMM d")}`}
                      className={`min-w-[1.25rem] rounded-full px-1 text-xs font-medium tabular-nums transition-colors hover:bg-[var(--surface-hover)] ${FOCUS_RING} ${
                        isToday(d)
                          ? "bg-[var(--sel)] text-[var(--link)]"
                          : inMonth
                            ? "text-themed"
                            : "text-themed-dim"
                      }`}
                    >
                      {format(d, "d")}
                    </button>
                    {inMonth && (
                      <span className="flex min-w-0 items-baseline gap-1.5">
                        <DayLost loss={dayLoss} day={d} />
                        <DayEarned money={dayMoney} day={d} />
                      </span>
                    )}
                  </div>
                  {dayPosts.slice(0, MONTH_CHIPS).map((p) => (
                    <DraggableMonthChip key={p.id} {...cardProps(p)} />
                  ))}
                  {overflow > 0 && (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        openDay(d);
                      }}
                      className={`rounded px-1 text-left text-[11px] text-themed-muted transition-colors hover:bg-[var(--surface-hover)] hover:text-themed ${FOCUS_RING}`}
                    >
                      +{overflow} more
                    </button>
                  )}
                </DropZone>
              );
            })}
          </div>
        </div>
      )}

      {/* ═══════════ DAY VIEW ═══════════ */}
      {!narrow && viewMode === "day" && (
        <div className="surface-card overflow-hidden">
          <div className="flex items-center justify-between gap-3 border-b border-[var(--hairline)] px-4 py-2.5">
            <span className="text-sm text-themed-muted">
              {postsOn(currentDate).length} post{postsOn(currentDate).length !== 1 ? "s" : ""}
            </span>
            <button
              type="button"
              onClick={() => handleCreateOnDate(currentDate)}
              className={`flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs glass-button-primary ${FOCUS_RING}`}
            >
              <Plus className="h-3.5 w-3.5" aria-hidden="true" />
              New Post
            </button>
          </div>
          <div ref={dayScrollRef} className="max-h-[36rem] overflow-y-auto">
            {HOURS.map((hour) => {
              const hourPosts = postsOn(currentDate).filter((p) => new Date(p.scheduledAt).getHours() === hour);
              const isCurrentHour = isSameDay(today, currentDate) && today.getHours() === hour;
              return (
                <DropZone
                  key={hour}
                  id={`hour-${hour}`}
                  target={{ day: currentDate, hour }}
                  data-hour={hour}
                  className={(over) => `group/hour flex min-h-[2.5rem] gap-3 border-t border-[var(--hairline)] transition-colors duration-150 first:border-t-0 ${over ? DROP_OVER : ""}`}
                >
                  <div className="w-16 shrink-0 py-2 pr-1 text-right">
                    <span className={`text-[11px] tabular-nums ${isCurrentHour ? "font-semibold text-[var(--link)]" : "text-themed-dim"}`}>
                      {format(set(new Date(), { hours: hour }), "h a")}
                    </span>
                  </div>
                  <div
                    className="grid min-w-0 flex-1 gap-1.5 py-1.5 pr-3 sm:grid-cols-2 xl:grid-cols-3"
                    onDoubleClick={(e) => {
                      if (e.target === e.currentTarget) handleCreateOnHour(currentDate, hour);
                    }}
                  >
                    {hourPosts.length > 0 ? (
                      hourPosts.map((post) => (
                        <DraggablePostCard key={post.id} {...cardProps(post)} showStatus />
                      ))
                    ) : (
                      <button
                        type="button"
                        onClick={() => handleCreateOnHour(currentDate, hour)}
                        aria-label={`New post at ${format(set(currentDate, { hours: hour }), "h:00 a")}`}
                        className={`col-span-full flex h-7 items-center justify-center rounded-md opacity-0 transition-opacity hover:bg-[var(--surface-hover)] hover:opacity-100 group-hover/hour:opacity-100 focus:opacity-100 ${FOCUS_RING}`}
                      >
                        <Plus className="h-3.5 w-3.5 text-themed-dim" aria-hidden="true" />
                      </button>
                    )}
                  </div>
                </DropZone>
              );
            })}
          </div>
        </div>
      )}
    </div>
    {/* The lifted copy follows the pointer; the in-grid card dims in place.
        `!bg` keeps it opaque: the pointer sits on it, and the card's hover
        fill (--surface-hover) is translucent. */}
    <DragOverlay dropAnimation={dropAnimationFor(reducedMotion)}>
      {activePost
        ? !narrow && viewMode === "month"
          ? <CalendarMonthChip {...cardProps(activePost)} onOpen={() => {}} className={`border border-[var(--hairline)] !bg-[var(--surface-secondary)] ${liftClass(reducedMotion)}`} />
          : <CalendarPostCard {...cardProps(activePost)} onOpen={() => {}} showStatus={!narrow && viewMode === "day"} className={`!bg-[var(--surface-secondary)] ${liftClass(reducedMotion)}`} />
        : null}
    </DragOverlay>
    </DndContext>
  );
}
