/**
 * Finances month calendar: bucket the SAME per-video rows + UGC Deal
 * bonusDelta the finances page already charts (lib/finances/earnings-report.ts).
 *
 * Callers: components/finances/EarningsCalendar.tsx on app/finances/page.tsx.
 * Money formula is NOT reimplemented: each day's $ is row.totalEarned
 * (snapshot pay + override) plus that deal's bonusDelta on the deal's most
 * recent contributing day in the window, matching the chart and CSV
 * attribution documented in earnings-report.ts.
 *
 * Dates are LOCAL YYYY-MM-DD, matching finances CSV export and thisMonth
 * (date-fns startOfMonth on the server).
 */
import { endOfMonth, format, startOfMonth } from "date-fns";
import { NO_VIEW_READING } from "@/lib/format-views";
import type { ReportEarningRow } from "@/lib/finances/earnings-report";

export { NO_VIEW_READING };

export interface CalendarEarningRow extends ReportEarningRow {
  isManualOverride?: boolean;
}

export interface CalendarCampaignLine {
  campaignId: string;
  campaignName: string;
  bonusDelta: number;
  /** Window-scoped deal total from GET /api/finances (already includes bonus). */
  totalEarned: number;
}

/** Synced posts used for content metrics (views, post counts, top video). */
export interface CalendarContentRow {
  postedAt: string;
  totalViews: number;
  campaignName: string;
  description: string;
  excluded?: boolean;
}

function toCents(n: number): number {
  return Math.round(n * 100) / 100;
}

function safeAmount(n: unknown): number {
  return typeof n === "number" && Number.isFinite(n) ? n : 0;
}

export function localMonthKey(d: Date = new Date()): string {
  return format(d, "yyyy-MM");
}

export function localMonthRange(month: string): { start: Date; end: Date } {
  const [y, m] = month.split("-").map(Number);
  const start = startOfMonth(new Date(y, m - 1, 1));
  return { start, end: endOfMonth(start) };
}

export function localDayKey(d: Date): string {
  return format(d, "yyyy-MM-dd");
}

export function formatLocalMonthHeading(month: string): string {
  const [y, m] = month.split("-").map(Number);
  if (!y || !m) return month;
  return format(new Date(y, m - 1, 1), "MMM yyyy");
}

export function prevLocalMonthKey(month: string): string {
  const [y, m] = month.split("-").map(Number);
  return format(new Date(y, m - 2, 1), "yyyy-MM");
}

export function nextLocalMonthKey(month: string): string {
  const [y, m] = month.split("-").map(Number);
  return format(new Date(y, m, 1), "yyyy-MM");
}

/**
 * A row whose dollars we cannot honestly show: no override, no views, $0.
 * Could be never-measured or a genuine zero. The dash is the safe direction,
 * same trade as formatViewCount.
 */
export function isRowEarningsUnknown(row: CalendarEarningRow): boolean {
  if (row.excluded) return false;
  if (row.isManualOverride) return false;
  if (safeAmount(row.totalEarned) > 0) return false;
  if (safeAmount(row.totalViews) > 0) return false;
  return true;
}

function latestRowDateByCampaign(
  rows: readonly CalendarEarningRow[],
): Map<string, Date> {
  const latest = new Map<string, Date>();
  for (const row of rows) {
    if (row.excluded || !row.campaignId) continue;
    const at = new Date(row.postedAt);
    if (Number.isNaN(at.getTime())) continue;
    const current = latest.get(row.campaignId);
    if (!current || at.getTime() > current.getTime()) {
      latest.set(row.campaignId, at);
    }
  }
  return latest;
}

export interface EarningsCalendarDay {
  date: string;
  dayOfMonth: number;
  inMonth: boolean;
  isPad: boolean;
  isToday: boolean;
  videoCount: number;
  /** null = at least one video that day has no usable reading. */
  earnings: number | null;
  isPaid: boolean;
}

export interface EarningsCalendarHighlights {
  bestDay: { date: string; earnings: number } | null;
  bestWeek: { start: string; end: string; earnings: number } | null;
  paidDays: { paid: number; elapsed: number };
  topVideo: {
    views: number | null;
    dealName: string;
    description: string;
  } | null;
}

export interface EarningsCalendarModel {
  month: string;
  days: EarningsCalendarDay[];
  sidebar: {
    /** null when the displayed month is not the current month, or views unknown. */
    viewsToday: number | null;
    postsToday: number | null;
    avgPerVideo: number | null;
    thisMonth: number | null;
  };
  byDeal: { id: string; name: string; earnings: number }[];
  highlights: EarningsCalendarHighlights;
}

export function buildEarningsCalendar(args: {
  rows: readonly CalendarEarningRow[];
  lines: readonly CalendarCampaignLine[];
  month: string;
  now?: Date;
  /** Canonical month total from the month-windowed finances payload. */
  thisMonth?: number;
  avgPerVideo?: number;
  /** All synced posts in scope. Money still uses `rows`. */
  contentRows?: readonly CalendarContentRow[];
}): EarningsCalendarModel {
  const now = args.now ?? new Date();
  const { end } = localMonthRange(args.month);
  const todayKey = localDayKey(now);
  const monthContainsToday = todayKey.slice(0, 7) === args.month;
  const pad = startOfMonth(new Date(
    Number(args.month.slice(0, 4)),
    Number(args.month.slice(5, 7)) - 1,
    1,
  )).getDay();

  const money = new Map<string, { amount: number; unknown: boolean }>();
  const videos = new Map<string, number>();
  const ensure = (key: string) => {
    if (!money.has(key)) money.set(key, { amount: 0, unknown: false });
    if (!videos.has(key)) videos.set(key, 0);
  };

  for (const row of args.rows) {
    const at = new Date(row.postedAt);
    if (Number.isNaN(at.getTime())) continue;
    const key = localDayKey(at);
    if (key.slice(0, 7) !== args.month) continue;
    ensure(key);
    const cell = money.get(key)!;
    if (isRowEarningsUnknown(row)) {
      cell.unknown = true;
    } else if (!row.excluded) {
      cell.amount = toCents(cell.amount + safeAmount(row.totalEarned));
    }
  }

  const content = args.contentRows ?? args.rows;
  for (const row of content) {
    const at = new Date(row.postedAt);
    if (Number.isNaN(at.getTime())) continue;
    const key = localDayKey(at);
    if (key.slice(0, 7) !== args.month) continue;
    ensure(key);
    videos.set(key, (videos.get(key) ?? 0) + 1);
  }

  const latestByCampaign = latestRowDateByCampaign(args.rows);
  for (const line of args.lines) {
    const delta = safeAmount(line.bonusDelta);
    if (delta <= 0) continue;
    const anchor = latestByCampaign.get(line.campaignId);
    if (!anchor) continue;
    const key = localDayKey(anchor);
    if (key.slice(0, 7) !== args.month) continue;
    ensure(key);
    const cell = money.get(key)!;
    cell.amount = toCents(cell.amount + delta);
  }

  const daysInMonth = end.getDate();
  const days: EarningsCalendarDay[] = [];
  for (let i = 0; i < pad; i++) {
    days.push({
      date: "",
      dayOfMonth: 0,
      inMonth: false,
      isPad: true,
      isToday: false,
      videoCount: 0,
      earnings: null,
      isPaid: false,
    });
  }
  for (let d = 1; d <= daysInMonth; d++) {
    const date = `${args.month}-${String(d).padStart(2, "0")}`;
    const cell = money.get(date);
    const earnings = !cell ? 0 : cell.unknown ? null : cell.amount;
    days.push({
      date,
      dayOfMonth: d,
      inMonth: true,
      isPad: false,
      isToday: date === todayKey,
      videoCount: videos.get(date) ?? 0,
      earnings,
      isPaid: earnings != null && earnings > 0,
    });
  }

  const inMonth = days.filter((d) => d.inMonth);
  const elapsed = inMonth.filter((d) => d.date <= todayKey).length;
  const paid = inMonth.filter((d) => d.isPaid && d.date <= todayKey).length;

  let bestDay: EarningsCalendarHighlights["bestDay"] = null;
  for (const d of inMonth) {
    if (d.earnings == null || d.earnings <= 0) continue;
    if (!bestDay || d.earnings > bestDay.earnings) {
      bestDay = { date: d.date, earnings: d.earnings };
    }
  }

  let bestWeek: EarningsCalendarHighlights["bestWeek"] = null;
  const dated = inMonth.filter((d) => !d.isPad);
  for (let i = 0; i <= dated.length - 7; i++) {
    const window = dated.slice(i, i + 7);
    if (window.some((d) => d.earnings == null)) continue;
    const sum = toCents(window.reduce((s, d) => s + (d.earnings ?? 0), 0));
    if (sum <= 0) continue;
    if (!bestWeek || sum > bestWeek.earnings) {
      bestWeek = {
        start: window[0]!.date,
        end: window[6]!.date,
        earnings: sum,
      };
    }
  }

  let topVideo: EarningsCalendarHighlights["topVideo"] = null;
  for (const row of content) {
    if (row.excluded) continue;
    const at = new Date(row.postedAt);
    if (Number.isNaN(at.getTime())) continue;
    if (localDayKey(at).slice(0, 7) !== args.month) continue;
    const viewsKnown = safeAmount(row.totalViews) > 0;
    const views = viewsKnown ? row.totalViews : null;
    if (!topVideo) {
      topVideo = {
        views,
        dealName: row.campaignName,
        description: row.description,
      };
      continue;
    }
    const prev = topVideo.views ?? -1;
    const next = views ?? -1;
    if (next > prev) {
      topVideo = {
        views,
        dealName: row.campaignName,
        description: row.description,
      };
    }
  }

  const todayRows = monthContainsToday
    ? content.filter((row) => {
        const at = new Date(row.postedAt);
        return !Number.isNaN(at.getTime()) && localDayKey(at) === todayKey;
      })
    : [];
  const todayKnown = todayRows.filter((r) => safeAmount(r.totalViews) > 0);
  const viewsToday = !monthContainsToday
    ? null
    : todayRows.length === 0
      ? 0
      : todayKnown.length === 0
        ? null
        : todayKnown.reduce((s, r) => s + r.totalViews, 0);

  const thisMonth =
    typeof args.thisMonth === "number" && Number.isFinite(args.thisMonth)
      ? args.thisMonth
      : inMonth.some((d) => d.earnings == null)
        ? null
        : toCents(inMonth.reduce((s, d) => s + (d.earnings ?? 0), 0));

  const avgPerVideo =
    typeof args.avgPerVideo === "number" && Number.isFinite(args.avgPerVideo)
      ? args.avgPerVideo
      : null;

  const byDeal = args.lines
    .map((l) => ({
      id: l.campaignId,
      name: l.campaignName,
      earnings: toCents(safeAmount(l.totalEarned)),
    }))
    .filter((d) => d.earnings > 0)
    .sort((a, b) => b.earnings - a.earnings);

  return {
    month: args.month,
    days,
    sidebar: {
      viewsToday,
      postsToday: monthContainsToday ? todayRows.length : null,
      avgPerVideo,
      thisMonth,
    },
    byDeal,
    highlights: { bestDay, bestWeek, paidDays: { paid, elapsed }, topVideo },
  };
}

export function formatDayMoney(amount: number | null): string {
  if (amount == null) return NO_VIEW_READING;
  return amount.toLocaleString("en-US", {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: amount % 1 === 0 ? 0 : 2,
    maximumFractionDigits: 2,
  });
}

export function formatHighlightDate(isoDay: string): string {
  const at = new Date(`${isoDay}T12:00:00`);
  if (Number.isNaN(at.getTime())) return isoDay;
  return format(at, "MMM d");
}
