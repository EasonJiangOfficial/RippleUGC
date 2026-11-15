/**
 * The Money Lost read, shared by the /finances EarningsCalendar and the
 * planner PostCalendar so the two can never disagree about a day.
 *
 * One request per local month: the trailing LOSS_RATE_WINDOW_DAYS + the month
 * (the 30-day rates), plus the server's `priorRates` for everything older (the
 * all-time rates) and Ripple's average (`lossRates=1`). It reads EVERY deal (no
 * campaignId), so the creator-wide fallback holds under a deal filter; only the
 * filtered deal's targets are priced. An ESTIMATE, display only: it never joins
 * a total. See computeMissedEarnings.
 */
import {
  computeMissedEarnings,
  localMonthRange,
  LOSS_RATE_WINDOW_DAYS,
  type CalendarContentRow,
  type CalendarDealTarget,
  type CalendarEarningRow,
  type MonthLoss,
} from "@/lib/finances/earnings-calendar";

export interface LossPayload {
  earnings?: CalendarEarningRow[];
  contentRows?: CalendarContentRow[];
  dealTargets?: CalendarDealTarget[];
  platformAvgPerVideo?: number | null;
  priorRates?: Record<string, { sum: number; n: number }> | null;
}

/** GET /api/finances for `month`'s loss read. */
export function lossReadUrl(month: string): string {
  const { start, end } = localMonthRange(month);
  const params = new URLSearchParams();
  params.set(
    "start",
    new Date(
      start.getFullYear(),
      start.getMonth(),
      start.getDate() - (LOSS_RATE_WINDOW_DAYS - 1),
    ).toISOString(),
  );
  params.set("end", end.toISOString());
  params.set("lossRates", "1");
  params.set("activeDeals", "1");
  return `/api/finances?${params}`;
}

/** The loss payload, or null on a non-OK answer. Rejects on a network error or abort. */
export function fetchLossPayload(month: string, signal?: AbortSignal): Promise<LossPayload | null> {
  return fetch(lossReadUrl(month), { signal }).then((res) =>
    res.ok ? (res.json() as Promise<LossPayload>) : null,
  );
}

/**
 * The month's estimate from a loss payload, or null when there is nothing to
 * miss (no payload, or no deal with a daily target): never a "target met"
 * claim for a creator with no target.
 */
export function monthLossFromPayload(
  month: string,
  payload: LossPayload | null,
  campaignId?: string | null,
): MonthLoss | null {
  const targets = Array.isArray(payload?.dealTargets)
    ? payload.dealTargets.filter((d) => !campaignId || d.campaignId === campaignId)
    : [];
  if (!payload || !targets.some((d) => d.dailyVideos > 0)) return null;
  return computeMissedEarnings({
    month,
    targets,
    rows: payload.earnings ?? [],
    contentRows: Array.isArray(payload.contentRows) ? payload.contentRows : [],
    platformAvgPerVideo: payload.platformAvgPerVideo,
    priorRates: payload.priorRates,
  });
}
