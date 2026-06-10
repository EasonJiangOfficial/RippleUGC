/**
 * Projected / Realistic income math — DISPLAY ONLY.
 *
 * ─────────────────────────────────────────────────────────────────────────────
 * ⚠ NEVER feed these numbers into payouts, pay cycles, or any money that
 *   moves. They power the read-only "Projected | Realistic" views on the
 *   finances page and the campaign pay-breakdown row, nothing else.
 * ─────────────────────────────────────────────────────────────────────────────
 *
 * ── maxPosts SOURCE DECISION (read before changing) ─────────────────────────
 * Projected income = maxPosts(period) × base pay per video, per campaign.
 *
 *   maxPosts(period) = Campaign.dailyVideos × days the campaign existed
 *                      within the selected period
 *
 * `Campaign.dailyVideos` ("Post planner: target number of videos per day",
 * default 1) is the ONLY per-campaign posting-cadence field in the schema —
 * there is no harder per-campaign posting cap. Rejected alternatives:
 *   - PLAN_LIMITS postsPerDay (lib/plan.ts): an ACCOUNT-wide ceiling across
 *     all campaigns. Applying it per campaign overstates (cap × N campaigns);
 *     splitting it across campaigns requires an allocation policy that doesn't
 *     exist. It is also a hard publish gate, not an expected cadence.
 *   - Historical post counts: that's attainment's job (the Realistic view),
 *     not the projection ceiling.
 * dailyVideos is per-campaign, visible to the creator (planner settings), and
 * already drives the post-planner cadence — the most defensible "max posts"
 * the owner formula can anchor on. Plan caps are deliberately NOT applied
 * here (cross-campaign concern; this is a display-only theoretical max).
 *
 * Bonuses / CPM are deliberately EXCLUDED from the projection: projecting
 * them honestly requires a view forecast we don't have, and faking views
 * violates the "never fake a number" rule. The headline projection is the
 * owner's exact formula: posts × base pay.
 *
 * ── Attainment (Realistic view) ──────────────────────────────────────────────
 * Realistic = projected × attainment, where attainment is the historical
 * ratio of ACTUAL canonical earnings vs what this same projection formula
 * predicts, over the trailing TRAILING_PERIOD_COUNT periods of the selected
 * granularity (sum-of-actuals / sum-of-projections — more stable than a mean
 * of per-period ratios), clamped to [0, 1]. Periods where the projection
 * baseline is $0 (campaign didn't exist yet / no base pay) carry no signal
 * and are skipped. When NO trailing period has a usable baseline, attainment
 * is null — callers must show "not enough history yet", never a fake number.
 *
 * Money discipline: Prisma.Decimal end-to-end; callers apply the single
 * roundCents at the API boundary (matches lib/pay-aggregate).
 *
 * Pure module — no Prisma client, no Next imports — unit-tested standalone in
 * __tests__/lib/finances-projection.test.ts.
 */
import { Prisma } from "@prisma/client";

const DAY_MS = 24 * 60 * 60 * 1000;

/** How many trailing periods feed the attainment ratio. */
export const TRAILING_PERIOD_COUNT = 3;

/** Granularities the projection understands (mirrors the page's range UI). */
export type ProjectionGranularity =
  | "day"
  | "week"
  | "month"
  | "year"
  | "custom";

/**
 * An inclusive period window. By convention `end` is the LAST instant of the
 * period (e.g. `endOfDay`/`endOfMonth`, i.e. 23:59:59.999), matching how the
 * finances page already builds its custom-range bounds.
 */
export interface PeriodWindow {
  start: Date;
  end: Date;
}

/**
 * Inclusive calendar-day count of a period window.
 *
 * Day count = round((end + 1ms − start) / 24h). The +1ms restores the
 * end-of-day convention to an exact day multiple, and rounding (not ceil)
 * absorbs DST shifts: a 31-day month containing a fall-back day spans
 * 31d + 1h and must still count 31, a spring-forward month spans 30d − 1h
 * and must still count 30.
 *
 * Returns 0 when the window is empty (end before start).
 */
export function countPeriodDays(start: Date, end: Date): number {
  const span = end.getTime() + 1 - start.getTime();
  if (span <= 0) return 0;
  return Math.max(0, Math.round(span / DAY_MS));
}

/**
 * Clamp a period to the campaign's existence: days before the campaign was
 * created can never produce posts and must not inflate the projection
 * ("partial period" proration). Returns null when the campaign did not exist
 * at any point of the window.
 */
export function clampPeriodToCampaign(
  period: PeriodWindow,
  campaignCreatedAt: Date,
): PeriodWindow | null {
  if (campaignCreatedAt.getTime() > period.end.getTime()) return null;
  const start =
    campaignCreatedAt.getTime() > period.start.getTime()
      ? campaignCreatedAt
      : period.start;
  return { start, end: period.end };
}

/**
 * THE maxPosts formula (see module docstring for the source decision):
 *
 *   maxPosts = dailyVideos × inclusive days of (period ∩ campaign existence)
 *
 * dailyVideos < 1 (0 / negative / NaN from bad data) clamps to 0 — a
 * campaign with no posting cadence projects $0, never a negative number.
 */
export function maxPostsForPeriod(args: {
  dailyVideos: number;
  period: PeriodWindow;
  campaignCreatedAt: Date;
}): number {
  const daily =
    Number.isFinite(args.dailyVideos) && args.dailyVideos > 0
      ? Math.floor(args.dailyVideos)
      : 0;
  if (daily === 0) return 0;
  const clamped = clampPeriodToCampaign(args.period, args.campaignCreatedAt);
  if (!clamped) return 0;
  return daily * countPeriodDays(clamped.start, clamped.end);
}

/**
 * Projected earnings for a period: maxPosts × base pay, in Decimal.
 * A null base pay (no base-pay component on the deal) projects $0 — CPM and
 * bonuses are deliberately excluded (module docstring). Accepts a plain
 * number alongside Prisma.Decimal (lib/money MaybeDecimal convention) so
 * partially-mocked campaign shapes behave like real Decimal columns.
 */
export function projectedEarnings(
  basePayPerPost: Prisma.Decimal | number | null,
  maxPosts: number,
): Prisma.Decimal {
  if (basePayPerPost === null || maxPosts <= 0) return new Prisma.Decimal(0);
  return new Prisma.Decimal(basePayPerPost).times(maxPosts);
}

/**
 * Shift an instant back by `k` calendar months in UTC field space, preserving
 * the anchor's UTC time-of-day. The anchor is the client-supplied projStart —
 * the exact instant of the USER's local startOfMonth/startOfYear — so a
 * field-preserving shift keeps every shifted boundary on the user's previous
 * local period boundary (e.g. anchor 2026-06-01T04:00:00Z for a UTC-4 user
 * → previous month starts 2026-05-01T04:00:00Z), letting trailing windows
 * tile the user's calendar months/years.
 *
 * Day-of-month mapping: preserved, EXCEPT when the anchor sits on the LAST
 * day of its UTC month — then the result takes the last day of the target
 * month. Positive-UTC-offset users depend on this: their local month start
 * falls on the last UTC day of the *previous* month (local Jul 1 00:00 in
 * UTC+10 = Jun 30 14:00Z), and the previous local boundary is May 31
 * 14:00Z — the last day of May, NOT "day 30". Plain min-clamping (the old
 * behavior) put boundaries up to 3 local days off (Feb 28 → Jan 28).
 * Non-boundary inputs that still overflow (day 30 → February) clamp to the
 * target month's length.
 *
 * Deliberately NOT date-fns `sub`: date-fns shifts calendar fields in the
 * RUNTIME's local timezone, so the same anchor would produce different
 * trailing windows on differently-configured servers. UTC field math is
 * deterministic everywhere.
 *
 * The ONE remaining approximation: a DST transition between the anchor and a
 * shifted boundary moves the user's wall-clock boundary by the DST delta
 * (typically 1h) — e.g. a June 04:00Z anchor (EDT, UTC-4) shifted to March
 * lands at 04:00Z while local midnight in EST is 05:00Z. Acceptable for a
 * display-only trailing ratio (documented trade-off).
 */
function shiftMonthsUtc(d: Date, k: number): Date {
  const total = d.getUTCFullYear() * 12 + d.getUTCMonth() - k;
  const year = Math.floor(total / 12);
  const month = total - year * 12;
  const daysInSource = new Date(
    Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0),
  ).getUTCDate();
  const daysInTarget = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  const day =
    d.getUTCDate() === daysInSource
      ? daysInTarget
      : Math.min(d.getUTCDate(), daysInTarget);
  return new Date(
    Date.UTC(
      year,
      month,
      day,
      d.getUTCHours(),
      d.getUTCMinutes(),
      d.getUTCSeconds(),
      d.getUTCMilliseconds(),
    ),
  );
}

/**
 * The trailing `count` periods of the given granularity immediately before
 * `anchor` (the currently-selected period), most recent first.
 *
 * month/year shift by UTC calendar months (a trailing "month" of a March
 * anchor is all of February — 28/29 days, not 31) via shiftMonthsUtc above,
 * which preserves the anchor's UTC time-of-day so the windows tile the
 * USER's calendar months/years (anchor.start is the client-supplied local
 * period-start instant; see shiftMonthsUtc for the lone DST caveat).
 * day/week shift by exact 24h multiples; `custom` shifts by the anchor
 * window's exact millisecond length — contiguous, equal-length,
 * non-overlapping windows back from the start.
 *
 * Every returned window ends 1ms before the next one starts (the same
 * end-of-period convention as the anchor), so [prevStart, start) chains
 * tile contiguously back from anchor.start.
 */
export function trailingPeriods(
  granularity: ProjectionGranularity,
  anchor: PeriodWindow,
  count: number = TRAILING_PERIOD_COUNT,
): PeriodWindow[] {
  const windows: PeriodWindow[] = [];
  if (granularity === "month" || granularity === "year") {
    const monthsPer = granularity === "year" ? 12 : 1;
    for (let k = 1; k <= count; k++) {
      const start = shiftMonthsUtc(anchor.start, k * monthsPer);
      const next = shiftMonthsUtc(anchor.start, (k - 1) * monthsPer);
      windows.push({ start, end: new Date(next.getTime() - 1) });
    }
    return windows;
  }
  const len =
    granularity === "day"
      ? DAY_MS
      : granularity === "week"
        ? 7 * DAY_MS
        : anchor.end.getTime() + 1 - anchor.start.getTime();
  if (len <= 0) return [];
  for (let k = 1; k <= count; k++) {
    const start = new Date(anchor.start.getTime() - k * len);
    windows.push({ start, end: new Date(start.getTime() + len - 1) });
  }
  return windows;
}

/** One trailing period's attainment inputs, both in Decimal dollars. */
export interface AttainmentPeriodInput {
  /** What the projection formula predicts for that past period. */
  projected: Prisma.Decimal;
  /** What the canonical pay model says was actually earned in it. */
  actual: Prisma.Decimal;
}

export interface AttainmentResult {
  /**
   * sum(actual) / sum(projected) over usable periods, clamped to [0, 1] —
   * or null when no trailing period has a positive projection baseline
   * ("not enough history yet"; callers must NOT substitute a number).
   */
  attainment: number | null;
  /** How many trailing periods carried a usable (projected > 0) baseline. */
  periodsUsed: number;
}

/**
 * Historical attainment over trailing periods. Periods with a zero/negative
 * projection baseline are skipped (no signal — the campaign didn't exist or
 * had no base pay). Negative actuals (impossible, but data is data) clamp
 * up to 0 via the final [0, 1] clamp.
 */
export function computeAttainment(
  periods: AttainmentPeriodInput[],
): AttainmentResult {
  let projectedSum = new Prisma.Decimal(0);
  let actualSum = new Prisma.Decimal(0);
  let periodsUsed = 0;
  for (const p of periods) {
    if (p.projected.lte(0)) continue;
    periodsUsed += 1;
    projectedSum = projectedSum.plus(p.projected);
    actualSum = actualSum.plus(p.actual);
  }
  if (periodsUsed === 0 || projectedSum.lte(0)) {
    return { attainment: null, periodsUsed: 0 };
  }
  const raw = actualSum.div(projectedSum).toNumber();
  return { attainment: Math.min(1, Math.max(0, raw)), periodsUsed };
}

/**
 * Realistic earnings = projected × attainment. Null attainment propagates to
 * a null result (the UI shows "—" + "not enough history yet") — NEVER a
 * fabricated fallback number.
 */
export function realisticEarnings(
  projected: Prisma.Decimal,
  attainment: number | null,
): Prisma.Decimal | null {
  if (attainment === null) return null;
  return projected.times(attainment);
}
