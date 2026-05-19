/**
 * Instagram insights fetcher (per-media + account-level).
 *
 * Uses the Instagram Login path (graph.instagram.com). Requires the decrypted
 * IG long-lived access token.
 *
 * Notes on deprecations (verified April 2026):
 *  - `impressions` and `plays` removed v22.0+ — use `views`
 *  - `profile_views` / `website_clicks` dead Jan 8 2025 — use `profile_links_taps`
 */
import axios, { AxiosError } from "axios";

const GRAPH = "https://graph.instagram.com";
// 30s — IG's insights API takes longer to return for viral / high-volume
// posts (the aggregation is heavier server-side). 10s timed out reliably on
// reels with 100K+ views, leaving us with stale 0s on the most important
// posts. 30s comfortably covers the slow case without blocking the sync
// loop unreasonably long.
const REQUEST_TIMEOUT_MS = 30_000;

const REEL_METRICS = [
  "reach",
  "views",
  "likes",
  "comments",
  "saved",
  "shares",
  "total_interactions",
  "ig_reels_avg_watch_time",
].join(",");

const FEED_METRICS = [
  "reach",
  "views",
  "likes",
  "comments",
  "saved",
  "shares",
  "total_interactions",
].join(",");

const ACCOUNT_METRICS = [
  "reach",
  "views",
  "accounts_engaged",
  "total_interactions",
  "follows_and_unfollows",
  "profile_links_taps",
].join(",");

export interface MediaInsights {
  reach: number | null;
  views: number | null;
  likes: number | null;
  comments: number | null;
  saved: number | null;
  shares: number | null;
  totalInteractions: number | null;
  /** Reel-only — average watch time in ms */
  avgWatchTimeMs: number | null;
}

export interface AccountInsightDataPoint {
  date: string;
  value: number;
}

export interface AccountInsights {
  reach: AccountInsightDataPoint[];
  views: AccountInsightDataPoint[];
  accountsEngaged: AccountInsightDataPoint[];
  totalInteractions: AccountInsightDataPoint[];
  /** total followers gained minus lost over period */
  netFollowerChange: number | null;
  /** profile link clicks (replaces deprecated profile_views/website_clicks) */
  profileLinksTaps: number | null;
}

// ─── Internal helpers ──────────────────────────────────────────────────────

interface InsightDataItem {
  name?: unknown;
  values?: unknown;
  total_value?: unknown;
}

function logAxiosError(prefix: string, err: unknown): void {
  if (axios.isAxiosError(err)) {
    const axErr = err as AxiosError<unknown>;
    console.error(
      `[ig-insights] ${prefix} failed:`,
      axErr.response?.status,
      JSON.stringify(axErr.response?.data ?? axErr.message)
    );
    return;
  }
  if (err instanceof Error) {
    console.error(`[ig-insights] ${prefix} failed:`, err.message);
    return;
  }
  console.error(`[ig-insights] ${prefix} failed:`, String(err));
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function asNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function pickDataItems(raw: unknown): InsightDataItem[] {
  if (!isRecord(raw) || !Array.isArray(raw.data)) return [];
  return raw.data.filter(isRecord) as InsightDataItem[];
}

function indexByName(items: InsightDataItem[]): Map<string, InsightDataItem> {
  const map = new Map<string, InsightDataItem>();
  for (const item of items) {
    if (typeof item.name === "string") map.set(item.name, item);
  }
  return map;
}

/** Read total_value.value if present. */
function readTotalValueScalar(item: InsightDataItem): number | null {
  if (!isRecord(item.total_value)) return null;
  return asNumber(item.total_value.value);
}

/** Pull a scalar from values[0].value or total_value.value. */
function readScalar(item: InsightDataItem): number | null {
  if (Array.isArray(item.values) && item.values.length > 0) {
    const first = item.values[0];
    if (isRecord(first)) {
      const v = asNumber(first.value);
      if (v !== null) return v;
    }
  }
  return readTotalValueScalar(item);
}

/**
 * Convert account-level time-series data to ISO-date data points.
 *
 * The Meta API has shifted between two response shapes for `period=day`
 * insights, depending on whether `metric_type=total_value` is set and on the
 * specific metric:
 *   - Legacy:   `{ values: [{ value, end_time }, ...] }`
 *   - Current:  `{ total_value: { value: <scalar> } }` for the whole window
 *
 * We try the legacy shape first (preferred — gives us a per-day series) and
 * fall back to the scalar as a single data point so the chart still has
 * something to render. End-of-day timestamp falls back to today.
 */
function readTimeSeries(item: InsightDataItem): AccountInsightDataPoint[] {
  if (Array.isArray(item.values) && item.values.length > 0) {
    const out: AccountInsightDataPoint[] = [];
    for (const entry of item.values) {
      if (!isRecord(entry)) continue;
      const value = asNumber(entry.value);
      const endTime = typeof entry.end_time === "string" ? entry.end_time : null;
      if (value === null || !endTime) continue;
      out.push({ date: endTime.split("T")[0], value });
    }
    if (out.length > 0) return out;
  }
  const scalar = readTotalValueScalar(item);
  if (scalar !== null) {
    return [{ date: new Date().toISOString().split("T")[0], value: scalar }];
  }
  return [];
}

/**
 * Walk total_value.breakdowns[].results[] and reduce numeric values.
 * `reducer(acc, value, dimensionKey)` — dimensionKey is the first dimension_value
 * lowercased (or "" if absent). Returns null if no numeric results were seen.
 */
function reduceBreakdowns(
  item: InsightDataItem,
  reducer: (acc: number, value: number, dimensionKey: string) => number
): number | null {
  if (!isRecord(item.total_value) || !Array.isArray(item.total_value.breakdowns)) {
    return null;
  }
  let acc = 0;
  let saw = false;
  for (const bd of item.total_value.breakdowns) {
    if (!isRecord(bd) || !Array.isArray(bd.results)) continue;
    for (const result of bd.results) {
      if (!isRecord(result)) continue;
      const value = asNumber(result.value);
      if (value === null) continue;
      const dims = Array.isArray(result.dimension_values) ? result.dimension_values : [];
      const dimKey = typeof dims[0] === "string" ? dims[0].toLowerCase() : "";
      acc = reducer(acc, value, dimKey);
      saw = true;
    }
  }
  return saw ? acc : null;
}

// ─── Public API ────────────────────────────────────────────────────────────

/**
 * Fetch insights for a single Instagram media.
 *
 * mediaType is the value from the Media Object (e.g. "REELS", "VIDEO",
 * "IMAGE", "CAROUSEL_ALBUM"). Reels and VIDEO get the reel-specific metric set
 * (which includes ig_reels_avg_watch_time); everything else uses the feed set.
 *
 * Caller passes DECRYPTED Instagram User access token. Returns null on failure.
 */
export async function fetchMediaInsights(
  mediaId: string,
  mediaType: string,
  accessToken: string
): Promise<MediaInsights | null> {
  const upper = mediaType.toUpperCase();
  const isReel = upper === "REELS" || upper === "VIDEO";
  const metric = isReel ? REEL_METRICS : FEED_METRICS;

  const url = `${GRAPH}/${encodeURIComponent(mediaId)}/insights`;
  console.log("[ig-insights] GET", url, "metric=", metric);

  try {
    const res = await axios.get<unknown>(url, {
      params: { metric, access_token: accessToken },
      timeout: REQUEST_TIMEOUT_MS,
    });

    const map = indexByName(pickDataItems(res.data));
    const get = (name: string): number | null => {
      const item = map.get(name);
      return item ? readScalar(item) : null;
    };

    return {
      reach: get("reach"),
      views: get("views"),
      likes: get("likes"),
      comments: get("comments"),
      saved: get("saved"),
      shares: get("shares"),
      totalInteractions: get("total_interactions"),
      avgWatchTimeMs: isReel ? get("ig_reels_avg_watch_time") : null,
    };
  } catch (err: unknown) {
    logAxiosError("fetchMediaInsights", err);
    return null;
  }
}

/**
 * Fetch account-level insights for a date range (Unix timestamps in seconds).
 *
 * Caller passes DECRYPTED Instagram User access token. Returns null on failure.
 */
export async function fetchAccountInsights(
  igUserId: string,
  accessToken: string,
  sinceUnix: number,
  untilUnix: number
): Promise<AccountInsights | null> {
  const url = `${GRAPH}/${encodeURIComponent(igUserId)}/insights`;
  console.log(
    "[ig-insights] GET",
    url,
    "metric=",
    ACCOUNT_METRICS,
    "since=",
    sinceUnix,
    "until=",
    untilUnix
  );

  try {
    const res = await axios.get<unknown>(url, {
      params: {
        metric: ACCOUNT_METRICS,
        period: "day",
        metric_type: "total_value",
        since: sinceUnix,
        until: untilUnix,
        access_token: accessToken,
      },
      timeout: REQUEST_TIMEOUT_MS,
    });

    const map = indexByName(pickDataItems(res.data));
    const series = (name: string): AccountInsightDataPoint[] => {
      const item = map.get(name);
      return item ? readTimeSeries(item) : [];
    };

    const followsItem = map.get("follows_and_unfollows");
    const netFollowerChange = followsItem
      ? reduceBreakdowns(followsItem, (acc, value, dimKey) =>
          dimKey.includes("unfollow") ? acc - value : acc + value
        ) ?? readTotalValueScalar(followsItem)
      : null;

    const linksItem = map.get("profile_links_taps");
    const profileLinksTaps = linksItem
      ? reduceBreakdowns(linksItem, (acc, value) => acc + value) ??
        readTotalValueScalar(linksItem)
      : null;

    return {
      reach: series("reach"),
      views: series("views"),
      accountsEngaged: series("accounts_engaged"),
      totalInteractions: series("total_interactions"),
      netFollowerChange,
      profileLinksTaps,
    };
  } catch (err: unknown) {
    logAxiosError("fetchAccountInsights", err);
    return null;
  }
}
