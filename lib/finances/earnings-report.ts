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
    "Campaign",
    "Description",
    "Views",
    "Base Pay",
    "Bonus",
    "Total Earned",
    "Tier",
  ];
  const quote = (s: string) => `"${s.replace(/"/g, '""')}"`;
  const csvRows = rows.map((e) => [
    format(new Date(e.postedAt), "yyyy-MM-dd"),
    quote(e.campaignName),
    quote(e.description),
    String(e.totalViews),
    safeAmount(e.basePay).toFixed(2),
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
      quote("Campaign view bonus (aggregate — matched on summed views)"),
      "",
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
