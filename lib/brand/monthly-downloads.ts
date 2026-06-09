/**
 * Brand monthly-downloads period math (server + client safe — pure, no prisma).
 *
 * The brand enters downloads per CALENDAR MONTH (a `BrandMonthlyDownloads` row
 * per `{brandId, year, month}`). The dashboard's cost-per-download is computed
 * for the PERIOD being viewed (the 30d / 90d hero window). This module owns the
 * pure mapping from a dashboard window → the set of `{year, month}` keys whose
 * stored downloads sum into that period, plus the summation itself, so the API
 * route and the tests share one boundary-correct implementation.
 *
 * Convention: a 30d window maps to the trailing 1 calendar month (the current
 * month), a 90d window to the trailing 3 calendar months (current + prior 2).
 * Using whole calendar months — rather than slicing a partial month by day —
 * keeps the metric legible (the brand entered "downloads in June", not "in the
 * last 30 days") and avoids attributing a fraction of a month's downloads. The
 * `now` clock is injectable for deterministic tests.
 */

import type { DashboardWindow } from "@/lib/community/dashboard-types";

/** A calendar-month key. `month` is 1–12. */
export interface MonthKey {
  year: number;
  month: number;
}

/** Number of trailing calendar months a dashboard window covers. */
export function monthsInWindow(window: DashboardWindow): number {
  return window === "90d" ? 3 : 1;
}

/**
 * The calendar-month keys a dashboard window covers, most-recent first.
 *
 * 30d → [current month]; 90d → [current, prior, prior-2]. Year rollover is
 * handled (Jan → prior Decembers). Computed in UTC off `now` so a server in any
 * timezone resolves the same set (matching the UTC bucketing used elsewhere in
 * the dashboard).
 */
export function monthsForWindow(
  window: DashboardWindow,
  now: Date = new Date(),
): MonthKey[] {
  const count = monthsInWindow(window);
  const keys: MonthKey[] = [];
  // 0-based month index off the current UTC month, walking backwards.
  let y = now.getUTCFullYear();
  let m = now.getUTCMonth(); // 0–11
  for (let i = 0; i < count; i++) {
    keys.push({ year: y, month: m + 1 }); // store 1–12
    m -= 1;
    if (m < 0) {
      m = 11;
      y -= 1;
    }
  }
  return keys;
}

/** One stored downloads row (the fields this math needs). */
export interface DownloadsRow {
  year: number;
  month: number;
  downloads: number;
}

/**
 * Sum the downloads stored for the months a window covers. Rows outside the
 * window (or for other brands — the caller must already have scoped the query)
 * are ignored. Returns `0` when no in-window rows exist, so the caller can treat
 * 0 as "no downloads entered" and render the cost-per-download empty state.
 *
 * Negative/NaN stored values are clamped to 0 defensively (the API validates on
 * write, but a direct DB edit shouldn't produce a negative or NaN metric).
 */
export function sumDownloadsForWindow(
  rows: readonly DownloadsRow[],
  window: DashboardWindow,
  now: Date = new Date(),
): number {
  const wanted = new Set(
    monthsForWindow(window, now).map((k) => `${k.year}-${k.month}`),
  );
  let total = 0;
  for (const r of rows) {
    if (!wanted.has(`${r.year}-${r.month}`)) continue;
    const d = Number(r.downloads);
    if (Number.isFinite(d) && d > 0) total += Math.floor(d);
  }
  return total;
}
