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
  /** The deal the post counts toward (missed-target math). Older payloads omit it. */
  campaignId?: string | null;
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
  /**
   * ESTIMATED earnings missed by posting under the daily target (see
   * computeMissedEarnings). null = not a completed active day, or no miss.
   * Display only: never feeds a total, a payout or the CSV.
   */
  lost: DayLoss | null;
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
  /** null when no deal targets were supplied (editor surface, older payloads). */
  loss: MonthLoss | null;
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
  /** Missed-target estimate for this month (computeMissedEarnings). */
  loss?: MonthLoss | null;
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
      lost: null,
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
      lost: args.loss?.days.get(date) ?? null,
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
    loss: args.loss ?? null,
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

// ─── Missed-target estimate ("Money Lost") ───────────────────────────────────
//
// Owner, 2026-10-17: "for everyday the person doesnt meet their vid target,
// calculate how much money they lost and put them as negative in the calendar
// block". An ESTIMATE, display only: nothing here is added to Total Earned,
// Profit, a payout or the CSV.
//
// Active window: the per-day form of lib/alerts/campaign-trends/evaluate.ts.
// That rule never counts dailyVideos <= 0 (paused), never counts an archived
// deal, and only counts a deal that existed for the FULL window. For a
// one-day window that is: the deal's row was created BEFORE the day started
// (Campaign.createdAt — the creator's own deal row, so it is their join
// date) and was not archived before the day ended. dailyVideos and
// archivedAt are current values; the schema keeps no history of either.

/** One deal's daily target, served by GET /api/finances as `dealTargets`. */
export interface CalendarDealTarget {
  campaignId: string;
  dailyVideos: number;
  /** ISO. The creator's own deal row, i.e. when they joined the deal. */
  createdAt: string;
  archivedAt: string | null;
  /** The deal's own pay terms: rate level 3 when the deal has no history. */
  paymentPerVideo?: number;
  retainerEnabled?: boolean;
  retainerAmount?: number | null;
}

export interface DayLoss {
  /** Videos short of the summed daily targets of the deals active that day. */
  missed: number;
  /** Estimated $ missed, cents-rounded. Always a dollar figure (owner 2026-10-19). */
  amount: number;
}

export interface MonthLoss {
  /** Completed in-month days with a miss, keyed by local YYYY-MM-DD. */
  days: Map<string, DayLoss>;
  /** Sum of the month's day amounts. */
  total: number;
  /** Sum of the month's missed videos. */
  missed: number;
  /** Today's live shortfall; null unless the month contains today. */
  today: DayLoss | null;
}

/**
 * The floor when no source above has a rate (a CPM- or bonus-only deal, no
 * pay history anywhere, Ripple's average unavailable): a miss is never $0.
 * ponytail: flat $1; price CPM terms against the creator's views if it matters.
 */
export const MIN_LOSS_RATE_PER_VIDEO = 1;

/** Trailing rate window, in local days, INCLUDING the day being priced. */
export const LOSS_RATE_WINDOW_DAYS = 30;

function shiftDayKey(key: string, deltaDays: number): string {
  const [y, m, d] = key.split("-").map(Number);
  // Local constructor: day arithmetic stays on calendar days across DST.
  return localDayKey(new Date(y, m - 1, d + deltaDays));
}

function dayKeyOf(iso: string | null | undefined): string | null {
  if (!iso) return null;
  const at = new Date(iso);
  return Number.isNaN(at.getTime()) ? null : localDayKey(at);
}

/** A deal counts on `day` only for a FULL day of activity (see header). */
export function isDealActiveOnDay(
  target: CalendarDealTarget,
  day: string,
): boolean {
  if (!(target.dailyVideos > 0)) return false;
  const created = dayKeyOf(target.createdAt);
  if (!created || created >= day) return false;
  const archived = dayKeyOf(target.archivedAt);
  if (archived && archived <= day) return false;
  return true;
}

export function computeMissedEarnings(args: {
  month: string;
  targets: readonly CalendarDealTarget[];
  /** Money rows up to the month's end; older rows feed the all-time averages. */
  rows: readonly CalendarEarningRow[];
  /** Posted videos (the calendar's per-day count source), same span. */
  contentRows: readonly CalendarContentRow[];
  /** Ripple-wide average pay per video, last 30 days (rate level 5). */
  platformAvgPerVideo?: number | null;
  /**
   * Per-deal pay sums for videos posted BEFORE `rows` begin (served by the
   * loss read as `priorRates`): the older part of the all-time averages.
   */
  priorRates?: Readonly<Record<string, { sum: number; n: number }>> | null;
  now?: Date;
}): MonthLoss {
  const todayKey = localDayKey(args.now ?? new Date());

  // Per-day money sums, per deal and overall, from the calendar's rows.
  // Excluded and unknown readings price nothing, so they count nowhere.
  const byDeal = new Map<string, Map<string, { sum: number; n: number }>>();
  const overall = new Map<string, { sum: number; n: number }>();
  const bump = (m: Map<string, { sum: number; n: number }>, k: string, v: number) => {
    const cur = m.get(k) ?? { sum: 0, n: 0 };
    cur.sum += v;
    cur.n += 1;
    m.set(k, cur);
  };
  for (const row of args.rows) {
    if (row.excluded || !row.campaignId || isRowEarningsUnknown(row)) continue;
    const key = dayKeyOf(row.postedAt);
    if (!key) continue;
    const amount = safeAmount(row.totalEarned);
    if (!byDeal.has(row.campaignId)) byDeal.set(row.campaignId, new Map());
    bump(byDeal.get(row.campaignId)!, key, amount);
    bump(overall, key, amount);
  }

  const posted = new Map<string, number>(); // `${deal}|${day}` -> videos
  for (const row of args.contentRows) {
    if (!row.campaignId) continue;
    const key = dayKeyOf(row.postedAt);
    if (!key) continue;
    const k = `${row.campaignId}|${key}`;
    posted.set(k, (posted.get(k) ?? 0) + 1);
  }

  const windowAvg = (
    m: Map<string, { sum: number; n: number }> | undefined,
    day: string,
  ): number | null => {
    if (!m) return null;
    let sum = 0;
    let n = 0;
    for (let i = 0; i < LOSS_RATE_WINDOW_DAYS; i++) {
      const cell = m.get(shiftDayKey(day, -i));
      if (cell) {
        sum += cell.sum;
        n += cell.n;
      }
    }
    return n > 0 ? sum / n : null;
  };

  const prior = args.priorRates ?? {};
  const priorOverall = { sum: 0, n: 0 };
  for (const cell of Object.values(prior)) {
    if (!Number.isFinite(cell?.sum) || !(cell?.n > 0)) continue;
    priorOverall.sum += cell.sum;
    priorOverall.n += cell.n;
  }

  /** The prior sums plus every row strictly BEFORE `day` (D1: "any date before X"). */
  const allTimeAvg = (
    m: Map<string, { sum: number; n: number }> | undefined,
    day: string,
    seed: { sum: number; n: number } | undefined,
  ): number | null => {
    let sum = seed && Number.isFinite(seed.sum) && seed.n > 0 ? seed.sum : 0;
    let n = seed && Number.isFinite(seed.sum) && seed.n > 0 ? seed.n : 0;
    for (const [k, cell] of m ?? []) {
      if (k >= day) continue;
      sum += cell.sum;
      n += cell.n;
    }
    return n > 0 ? sum / n : null;
  };

  /** What the deal's own terms pay per video: base pay, else retainer per target video. */
  const termsRate = (target: CalendarDealTarget, day: string): number | null => {
    const ppv = safeAmount(target.paymentPerVideo);
    if (ppv > 0) return ppv;
    const retainer = safeAmount(target.retainerAmount);
    if (!target.retainerEnabled || retainer <= 0 || !(target.dailyVideos > 0)) {
      return null;
    }
    const daysInMonth = localMonthRange(day.slice(0, 7)).end.getDate();
    return retainer / (target.dailyVideos * daysInMonth);
  };

  /**
   * Owner, 2026-10-19: "it should be money missed not posts missed". First
   * source above $0 wins: the deal's 30-day average, the deal's all-time
   * average, the deal's own pay terms, the creator's 30-day then all-time
   * average across deals, then Ripple's 30-day average per video, then the
   * MIN_LOSS_RATE_PER_VIDEO floor.
   */
  const rateFor = (target: CalendarDealTarget, day: string): number => {
    const deal = byDeal.get(target.campaignId);
    const sources: (() => number | null | undefined)[] = [
      () => windowAvg(deal, day),
      () => allTimeAvg(deal, day, prior[target.campaignId]),
      () => termsRate(target, day),
      () => windowAvg(overall, day),
      () => allTimeAvg(overall, day, priorOverall),
      () => args.platformAvgPerVideo,
    ];
    for (const source of sources) {
      const rate = source();
      if (typeof rate === "number" && Number.isFinite(rate) && rate > 0) return rate;
    }
    return MIN_LOSS_RATE_PER_VIDEO;
  };

  const lossOn = (day: string): DayLoss | null => {
    let missed = 0;
    let amount = 0;
    for (const target of args.targets) {
      if (!isDealActiveOnDay(target, day)) continue;
      // Per deal: over-delivery on one deal never offsets another's miss.
      const short = Math.max(
        0,
        target.dailyVideos - (posted.get(`${target.campaignId}|${day}`) ?? 0),
      );
      if (short === 0) continue;
      missed += short;
      amount += short * rateFor(target, day);
    }
    if (missed === 0) return null;
    return { missed, amount: toCents(amount) };
  };

  const { end } = localMonthRange(args.month);
  const days = new Map<string, DayLoss>();
  let total = 0;
  let missed = 0;
  for (let d = 1; d <= end.getDate(); d++) {
    const date = `${args.month}-${String(d).padStart(2, "0")}`;
    // Only COMPLETED days: today can still be saved, the future is unknown.
    if (date >= todayKey) break;
    const loss = lossOn(date);
    if (!loss) continue;
    days.set(date, loss);
    missed += loss.missed;
    total = toCents(total + loss.amount);
  }

  const today =
    todayKey.slice(0, 7) === args.month ? lossOn(todayKey) : null;

  return { days, total, missed, today };
}

/** "-$52" style: the estimate is always shown as a negative. */
export function formatLossMoney(amount: number): string {
  return `-${formatDayMoney(amount)}`;
}

/** Phone-cell form: whole dollars, thousands as "k" ("-$53", "-$1.2k"). */
export function formatLossMoneyCompact(amount: number): string {
  if (amount >= 1000) {
    return `-$${(Math.round(amount / 100) / 10).toLocaleString("en-US")}k`;
  }
  // A sub-dollar loss still reads as "-$1"; only a true $0 estimate is "-$0".
  const whole = amount > 0 ? Math.max(1, Math.round(amount)) : 0;
  return `-$${whole.toLocaleString("en-US")}`;
}
