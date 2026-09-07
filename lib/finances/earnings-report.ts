/**
 * Pure presentation helpers for the finances page's earnings trend chart,
 * CSV export and summary-card labels. Extracted from app/finances/page.tsx
 * (the page consumes these verbatim) so the reconciliation invariants can be
 * unit-tested without rendering the page.
 *
 * THE INVARIANT (Bugbot MEDIUM, PR #280): per-video rows carry ONLY base pay
 * + per-video CPM (or a manual override) — the campaign view bonus is ONE
 * AGGREGATE amount per campaign (lib/pay-aggregate.ts) that no row carries.
 * A chart/CSV that sums rows therefore under-reports whenever bonuses apply.
 * Both helpers here add each campaign's `bonusDelta` (computed server-side:
 * STACK → the full bonus; REPLACE → max(0, bonus − base-pay sum)) so:
 *
 *   chart total === CSV "Total Earned" sum === summary.totalEarned
 *
 * for ANY window.
 *
 * BONUS ATTRIBUTION (documented choice): the aggregate bonus is matched on
 * the window's SUMMED views, so it has no single "earned on" date. We date
 * each campaign's bonus by the campaign's most recent non-excluded row in
 * the window — the bonus is only fully determined once the window's last
 * contributing video is in, so the end of the contributing window is the
 * least-misleading single-point attribution. In the chart it renders as its
 * OWN stacked series ("bonus"), never folded into the per-video series; in
 * the CSV it is appended as its own clearly-labelled per-campaign row.
 */
import { format, startOfMonth, startOfWeek, endOfDay } from "date-fns";

/** The row fields the chart/CSV need (structural subset of EarningRow). */
export interface ReportEarningRow {
  postedAt: string;
  campaignId: string | null;
  campaignName: string;
  description: string;
  totalViews: number;
  basePay: number;
  /**
   * The CPM payout for this video. Base Pay + Bonus does NOT equal Total
   * Earned on a CPM deal, and this is the file the creator sends the brand —
   * so the missing column made the export fail to add up.
   */
  cpm: number;
  bonus: number;
  totalEarned: number;
  tier: string | null;
  excluded: boolean;
}

/** The campaign-line fields the chart/CSV need. */
export interface ReportCampaignLine {
  campaignId: string;
  campaignName: string;
  /** Aggregate-bonus amount paid ABOVE the per-row sums (see route docs). */
  bonusDelta: number;
}

export interface EarningsChartPoint {
  week: string;
  /** Per-video earnings (base + CPM + overrides) bucketed by posting week. */
  earnings: number;
  /** Aggregate campaign bonuses attributed to this week (own series). */
  bonus: number;
}

/** Round a display-layer float sum back to whole cents. */
function toCents(n: number): number {
  return Math.round(n * 100) / 100;
}

/**
 * CSV formula-injection guard, shared by both CSV exporters in this repo
 * (this module and app/api/brand/export/route.ts — the only two places a
 * CSV is built). Spreadsheet apps (Excel/Google Sheets) execute a cell as a
 * formula whenever its value STARTS with `=`, `+`, `-`, `@`, or a leading
 * tab/CR — regardless of RFC4180 quoting. A correctly-quoted
 * `"=cmd|' /C calc'!A1"` still opens as a formula in Excel, because quoting
 * only protects the CSV grammar (delimiters/newlines), not the spreadsheet
 * app's own cell-content sniffing. Prefixing with a single quote is the
 * standard mitigation (OWASP CSV Injection): Excel/Sheets render a cell
 * starting `'=SUM(...)` as literal text, never evaluating it.
 *
 * Only ever apply this to free-text fields that can carry attacker/user
 * content (campaign name, video description/caption, creator name/email) —
 * never to computed numeric cells, where a leading "-" is a legitimate
 * negative amount, not an injection vector.
 */
export function neutralizeCsvFormula(value: string): string {
  return /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
}

/** Validate at the boundary: API payloads could be stale/partial. */
function safeAmount(n: unknown): number {
  return typeof n === "number" && Number.isFinite(n) ? n : 0;
}

/**
 * The date each campaign's aggregate bonus is attributed to: the campaign's
 * most recent NON-EXCLUDED row in the window (excluded rows feed nothing).
 * Returns null when the campaign has no visible non-excluded rows — only
 * possible defensively, since a non-zero bonus requires the latest-deal row
 * to carry bonus tiers, which makes it a visible row.
 */
function latestRowDateByCampaign(
  rows: readonly ReportEarningRow[],
): Map<string, Date> {
  const latest = new Map<string, Date>();
  for (const row of rows) {
    if (row.excluded || !row.campaignId) continue;
    const at = new Date(row.postedAt);
    if (isNaN(at.getTime())) continue;
    const current = latest.get(row.campaignId);
    if (!current || at.getTime() > current.getTime()) {
      latest.set(row.campaignId, at);
    }
  }
  return latest;
}

/**
 * Weekly trend-chart data: per-video earnings bucketed by posting week PLUS
 * each campaign's aggregate bonus as its own series, attributed to the week
 * of that campaign's most recent contributing row (see module docstring).
 * Buckets are sorted chronologically regardless of the input row order, so
 * the x-axis stays stable under any user-selected table sort.
 */
export function buildEarningsChartData(
  rows: readonly ReportEarningRow[],
  lines: readonly ReportCampaignLine[],
): EarningsChartPoint[] {
  // Key buckets by the week-start epoch (stable, sortable), render label later.
  const buckets = new Map<number, { earnings: number; bonus: number }>();
  const bucketOf = (date: Date) => {
    const key = startOfWeek(date).getTime();
    const bucket = buckets.get(key) ?? { earnings: 0, bonus: 0 };
    buckets.set(key, bucket);
    return bucket;
  };

  for (const row of rows) {
    if (row.excluded) continue;
    const at = new Date(row.postedAt);
    if (isNaN(at.getTime())) continue;
    bucketOf(at).earnings += safeAmount(row.totalEarned);
  }

  const latestByCampaign = latestRowDateByCampaign(rows);
  // Defensive fallback anchor: the newest non-excluded row overall.
  const fallbackAnchor = [...latestByCampaign.values()].reduce<Date | null>(
    (max, d) => (max === null || d.getTime() > max.getTime() ? d : max),
    null,
  );
  for (const line of lines) {
    const delta = safeAmount(line.bonusDelta);
    if (delta <= 0) continue;
    const anchor = latestByCampaign.get(line.campaignId) ?? fallbackAnchor;
    if (!anchor) continue; // nothing visible to chart against
    bucketOf(anchor).bonus += delta;
  }

  return [...buckets.entries()]
    .sort(([a], [b]) => a - b)
    .map(([key, { earnings, bonus }]) => ({
      week: format(new Date(key), "MMM d"),
      earnings: toCents(earnings),
      bonus: toCents(bonus),
    }));
}

/** One server-computed projection bucket (subset of the API's payload). */
export interface ReportProjectionBucket {
  /** ISO instant the bucket starts at (inclusive). */
  start: string;
  /** ISO last instant of the bucket (end-of-period convention). */
  end: string;
  /** Projected earnings for the bucket (already rounded server-side). */
  projected: number;
}

export interface UnifiedChartPoint {
  /** Bucket-start epoch ms — stable x value. */
  ts: number;
  /** Bucket label rendered on the x-axis. */
  week: string;
  /** Per-video earnings in the bucket — null for buckets fully after today. */
  earnings: number | null;
  /** Aggregate campaign bonuses attributed to this bucket (own series). */
  bonus: number | null;
  /** The server-computed projected series for the bucket. */
  projected: number;
}

/**
 * Unified Current + Projected chart data: ONE x-axis whose buckets are the
 * SERVER's projection windows (tileBucketWindows — weekly, anchored at the
 * selected period's start), carrying:
 *
 *   - `earnings`/`bonus`: the same per-video + aggregate-bonus attribution as
 *     buildEarningsChartData, just bucketed into the server windows so both
 *     series share an x-axis. Buckets that start AFTER today carry null —
 *     no actuals can exist yet, and null stops the area instead of drawing a
 *     misleading $0 floor under the projection.
 *   - `projected`: the server-computed projected series, verbatim.
 *
 * Rows outside every bucket are skipped defensively (the server window and
 * the chart period should always match). Returns [] when there are no
 * buckets — the page falls back to the history-only chart.
 */
export function buildUnifiedChartData(
  rows: readonly ReportEarningRow[],
  lines: readonly ReportCampaignLine[],
  buckets: readonly ReportProjectionBucket[],
  now: Date = new Date(),
): UnifiedChartPoint[] {
  const windows = buckets
    .map((b) => ({
      start: new Date(b.start).getTime(),
      end: new Date(b.end).getTime(),
      projected: safeAmount(b.projected),
    }))
    .filter((w) => !isNaN(w.start) && !isNaN(w.end) && w.end >= w.start)
    .sort((a, b) => a.start - b.start);
  if (windows.length === 0) return [];

  const bucketIdxOf = (at: Date): number =>
    windows.findIndex(
      (w) => at.getTime() >= w.start && at.getTime() <= w.end,
    );

  const earnings = windows.map(() => 0);
  const bonus = windows.map(() => 0);
  for (const row of rows) {
    if (row.excluded) continue;
    const at = new Date(row.postedAt);
    if (isNaN(at.getTime())) continue;
    const idx = bucketIdxOf(at);
    if (idx === -1) continue; // outside the charted period — defensive
    earnings[idx] += safeAmount(row.totalEarned);
  }

  // Aggregate-bonus attribution: same anchor choice as buildEarningsChartData
  // (each campaign's most recent non-excluded row, falling back to the newest
  // visible row), mapped into its bucket.
  const latestByCampaign = latestRowDateByCampaign(rows);
  const fallbackAnchor = [...latestByCampaign.values()].reduce<Date | null>(
    (max, d) => (max === null || d.getTime() > max.getTime() ? d : max),
    null,
  );
  for (const line of lines) {
    const delta = safeAmount(line.bonusDelta);
    if (delta <= 0) continue;
    const anchor = latestByCampaign.get(line.campaignId) ?? fallbackAnchor;
    if (!anchor) continue; // nothing visible to chart against
    const idx = bucketIdxOf(anchor);
    if (idx === -1) continue;
    bonus[idx] += delta;
  }

  const nowMs = now.getTime();
  return windows.map((w, i) => {
    const isFuture = w.start > nowMs;
    return {
      ts: w.start,
      week: format(new Date(w.start), "MMM d"),
      earnings: isFuture ? null : toCents(earnings[i]),
      bonus: isFuture ? null : toCents(bonus[i]),
      projected: w.projected,
    };
  });
}

/**
 * CSV export: the per-video rows in their given (user-sorted) order, then
 * one clearly-labelled aggregate-bonus row per campaign with a non-zero
 * bonusDelta — so the "Total Earned" column sums to summary.totalEarned.
 * The bonus rows carry an empty Views cell on purpose: their matched views
 * are the SUM of the rows above, and repeating them would double-count any
 * spreadsheet SUM over the column.
 */
export function buildEarningsCsv(
  rows: readonly ReportEarningRow[],
  lines: readonly ReportCampaignLine[],
): string {
  const headers = [
    "Date",
    "UGC Deal",
    "Description",
    "Views",
    "Base Pay",
    "CPM",
    "Bonus",
    "Total Earned",
    "Tier",
  ];
  const quote = (s: string) =>
    `"${neutralizeCsvFormula(s).replace(/"/g, '""')}"`;
  const csvRows = rows.map((e) => [
    format(new Date(e.postedAt), "yyyy-MM-dd"),
    quote(e.campaignName),
    quote(e.description),
    String(e.totalViews),
    safeAmount(e.basePay).toFixed(2),
    safeAmount(e.cpm).toFixed(2),
    safeAmount(e.bonus).toFixed(2),
    safeAmount(e.totalEarned).toFixed(2),
    e.tier ?? "",
  ]);

  const latestByCampaign = latestRowDateByCampaign(rows);
  for (const line of lines) {
    const delta = safeAmount(line.bonusDelta);
    if (delta <= 0) continue;
    const anchor = latestByCampaign.get(line.campaignId);
    csvRows.push([
      anchor ? format(anchor, "yyyy-MM-dd") : "",
      quote(line.campaignName),
      quote("UGC Deal view bonus (aggregate: matched on summed views)"),
      "",
      (0).toFixed(2),
      // An aggregate campaign bonus has no CPM component of its own.
      (0).toFixed(2),
      delta.toFixed(2),
      delta.toFixed(2),
      "Aggregate",
    ]);
  }

  return [headers.join(","), ...csvRows.map((r) => r.join(","))].join("\n");
}

/**
 * Label for the month summary card (Bugbot LOW, PR #280). The API anchors
 * summary.thisMonth to the EFFECTIVE END of the requested window: for any
 * window that reaches the present (All Time / This Year / rolling / custom
 * with no end or an end in the current month) it is the current calendar
 * month → "This Month". For a HISTORICAL custom window (end before the
 * current month) it is the window's most recent calendar month → relabelled
 * "Latest Month" so the card never claims a present-tense number it isn't
 * showing.
 */
export function monthSummaryLabel(
  timePeriod: string,
  customEnd: string,
  now: Date = new Date(),
): string {
  if (timePeriod !== "custom" || !customEnd) return "This Month";
  const end = new Date(customEnd);
  if (isNaN(end.getTime())) return "This Month";
  return endOfDay(end) < startOfMonth(now) ? "Latest Month" : "This Month";
}
