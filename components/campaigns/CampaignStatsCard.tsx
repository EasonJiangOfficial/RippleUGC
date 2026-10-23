"use client";

/**
 * "UGC Deal performance" — the ONE performance card on the UGC deal page.
 *
 * Owner, 2026-10-22: "combine these graphs into one on the ugc deals page".
 * This card used to sit directly above a separate "Post Activity" card, and
 * the two disagreed: this one read synced PlatformPost rows ("Posts 0"), the
 * other charted Ripple's own scheduled/published posts (a chart full of
 * posts). Now:
 *
 *  - The six tiles ARE the metric selector. The chart shows the selected
 *    metric over time; Posts is the default.
 *  - Posts = Ripple's posts per day per platform (the old Post Activity data,
 *    passed in by the page). Views/Likes/Comments/Shares/Saved = the stats
 *    API's synced data, split by platform (`timeseries[].byPlatform`).
 *  - ONE range control and ONE platform filter drive every tile and the
 *    chart. Every tile value is the sum of exactly what the chart draws for
 *    it, so a tile can never disagree with the chart it selects.
 *  - No fake zeros: with no connected accounts / no synced posts the
 *    engagement tiles read "—" with a hint, never 0.
 *  - The old "Connected accounts" list is gone: the accounts section at the
 *    top of the page already shows the same accounts and their post counts.
 *    Follower counts are NOT shown there, so they stay here as one quiet line.
 */
import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { format, parseISO } from "date-fns";
import {
  AlertOctagon,
  Bookmark,
  Eye,
  FileText,
  Heart,
  MessageCircle,
  Share2,
  Video as VideoIcon,
} from "lucide-react";
import {
  Area,
  AreaChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { Card } from "@/components/shadcn/card";
import { Skeleton } from "@/components/shadcn/skeleton";
import { SegmentedTabs } from "@/components/dashboard/RangeControls";
import { formatHandle } from "@/lib/platform-display";
import { formatCompactCount } from "@/lib/format-views";

// ── Types ────────────────────────────────────────────────────────────────

export type MetricKey = "posts" | "views" | "likes" | "comments" | "shares" | "saved";
type EngagementKey = Exclude<MetricKey, "posts">;
export type RangeKey = "7d" | "30d" | "90d";
/** Lower-case platform key ("instagram", "tiktok", ...) or "ALL". */
export type PlatformKey = string;

type DayMetrics = Record<EngagementKey, number>;

export interface StatsTimeseriesPoint extends DayMetrics {
  date: string; // YYYY-MM-DD (UTC day)
  /** Upper-case platform -> that day's metrics. */
  byPlatform?: Record<string, DayMetrics>;
}

interface ConnectedAccountSummary {
  id: string;
  platform: string;
  username: string;
  followersCount: number | null;
}

export interface CampaignStatsResponse {
  postCount: number;
  timeseries: StatsTimeseriesPoint[];
  connectedAccounts: ConnectedAccountSummary[];
}

/** One Ripple post (scheduled or synced) as /api/posts/graph-data returns it. */
export interface PostActivityEntry {
  date: string; // ISO timestamp
  platforms: string[]; // lower-case
}

/** One chart row: a day label plus one numeric column per platform key. */
export type ChartRow = { date: string } & Record<string, number | string>;

// ── Constants ────────────────────────────────────────────────────────────

const METRICS: ReadonlyArray<{
  key: MetricKey;
  label: string;
  Icon: typeof Eye;
}> = [
  { key: "posts", label: "Posts", Icon: FileText },
  { key: "views", label: "Views", Icon: Eye },
  { key: "likes", label: "Likes", Icon: Heart },
  { key: "comments", label: "Comments", Icon: MessageCircle },
  { key: "shares", label: "Shares", Icon: Share2 },
  { key: "saved", label: "Saved", Icon: Bookmark },
];

const RANGE_DAYS: Record<RangeKey, number> = { "7d": 7, "30d": 30, "90d": 90 };
const RANGE_OPTIONS = (["7d", "30d", "90d"] as const).map((r) => ({ value: r, label: r }));

/** Draw order (bottom of the stack first) and the platform colours Post
 *  Activity used. Unknown platforms fall to the end on the categorical ramp. */
const PLATFORM_ORDER = ["instagram", "tiktok", "youtube", "facebook", "snapchat"];
const PLATFORM_COLOR: Record<string, string> = {
  instagram: "var(--chart-instagram)",
  tiktok: "var(--chart-tiktok)",
  youtube: "var(--chart-youtube)",
  facebook: "var(--chart-facebook)",
};
const PLATFORM_LABEL: Record<string, string> = {
  instagram: "Instagram",
  tiktok: "TikTok",
  youtube: "YouTube",
  facebook: "Facebook",
  snapchat: "Snapchat",
};

function platformColor(key: string): string {
  return PLATFORM_COLOR[key] ?? "var(--chart-5)";
}
function platformLabel(key: string): string {
  return PLATFORM_LABEL[key] ?? key.charAt(0).toUpperCase() + key.slice(1);
}
function sortPlatforms(keys: Iterable<string>): string[] {
  const rank = (k: string) => {
    const i = PLATFORM_ORDER.indexOf(k);
    return i === -1 ? PLATFORM_ORDER.length : i;
  };
  return [...new Set(keys)].sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
}

function fmtNumber(n: number): string {
  if (n < 1_000) return n.toLocaleString();
  return formatCompactCount(n);
}

// ── Pure data builders (exported for tests) ──────────────────────────────

/** The last `days` UTC day keys ("YYYY-MM-DD"), oldest first — the same
 *  buckets the stats API returns, so every metric shares one x-axis.
 *  ponytail: UTC days, like the API; send the viewer's tz offset to the API
 *  and bucket both by it if local-day edges ever matter. */
function utcDayKeys(days: number, now: Date): string[] {
  return Array.from({ length: days }, (_, i) => {
    const d = new Date(now);
    d.setUTCDate(d.getUTCDate() - (days - 1 - i));
    return d.toISOString().slice(0, 10);
  });
}

/** Ripple posts per UTC day per platform over the last `days` days. Same
 *  counting as the retired Post Activity chart: a post to two platforms counts
 *  once on each; an entry with no platform counts as Instagram. */
export function buildPostRows(
  entries: PostActivityEntry[],
  days: number,
  now: Date = new Date(),
): ChartRow[] {
  const byDay = new Map<string, Record<string, number>>();
  for (const entry of entries) {
    const key = new Date(entry.date).toISOString().slice(0, 10);
    const counts = byDay.get(key) ?? {};
    for (const p of entry.platforms?.length ? entry.platforms : ["instagram"]) {
      counts[p] = (counts[p] ?? 0) + 1;
    }
    byDay.set(key, counts);
  }
  return utcDayKeys(days, now).map((key) => ({
    date: format(parseISO(key), "MMM d"),
    ...byDay.get(key),
  }));
}

/** One engagement metric per UTC day per platform, last `days` points. */
export function buildEngagementRows(
  timeseries: StatsTimeseriesPoint[],
  metric: EngagementKey,
  days: number,
): ChartRow[] {
  return timeseries.slice(-days).map((point) => {
    // parseISO keeps a date-only key on its own calendar day; `new Date(key)`
    // reads it as UTC midnight and shows the previous day west of Greenwich.
    const row: ChartRow = { date: format(parseISO(point.date), "MMM d") };
    for (const [platform, m] of Object.entries(point.byPlatform ?? {})) {
      row[platform.toLowerCase()] = m[metric];
    }
    return row;
  });
}

/** The tile figure: exactly the sum of what the chart draws. */
export function sumRows(rows: ChartRow[], keys: string[]): number {
  let total = 0;
  for (const row of rows) for (const k of keys) total += Number(row[k] ?? 0);
  return total;
}

// ── Component ────────────────────────────────────────────────────────────

interface CampaignStatsCardProps {
  campaignId: string;
  /** Ripple's own posts for this deal (/api/posts/graph-data?campaignId=). */
  postEntries: PostActivityEntry[];
}

type EngagementState = "loading" | "error" | "no-accounts" | "no-sync" | "ready";

export function ChartTooltip({ active, payload, label }: {
  active?: boolean;
  payload?: Array<{ dataKey: string; value: number; color: string }>;
  label?: string;
}) {
  if (!active || !payload?.length) return null;
  return (
    <div className="bg-[var(--surface)] border border-themed rounded-xl p-3 text-sm overlay-shadow">
      <p className="text-themed-muted mb-2 text-xs">{label}</p>
      {payload.map((entry) => (
        <div key={entry.dataKey} className="flex items-center gap-2">
          <div className="w-2 h-2 rounded-full" style={{ backgroundColor: entry.color }} />
          <span className="text-themed">{platformLabel(entry.dataKey)}</span>
          <span className="text-themed font-semibold ml-1 tabular-nums">
            {fmtNumber(Number(entry.value ?? 0))}
          </span>
        </div>
      ))}
    </div>
  );
}

function ChartEmpty({ children }: { children: React.ReactNode }) {
  return (
    <div
      data-testid="performance-chart-empty"
      className="h-52 flex items-center justify-center rounded-xl border border-dashed border-themed px-4 text-center"
    >
      <div>{children}</div>
    </div>
  );
}

export function CampaignStatsCard({ campaignId, postEntries }: CampaignStatsCardProps) {
  const [stats, setStats] = useState<CampaignStatsResponse | null>(null);
  const [statsLoading, setStatsLoading] = useState(true);
  const [statsError, setStatsError] = useState<string | null>(null);
  const [retry, setRetry] = useState(0);
  const [metric, setMetric] = useState<MetricKey>("posts");
  const [range, setRange] = useState<RangeKey>("30d");
  const [platform, setPlatform] = useState<PlatformKey>("ALL");

  // ONE fetch at the widest range; 7d/30d are its trailing slices, so the
  // range control never refetches or flashes a skeleton.
  useEffect(() => {
    let cancelled = false;
    setStatsLoading(true);
    setStatsError(null);
    fetch(`/api/campaigns/${campaignId}/stats?range=90`)
      .then(async (res) => {
        const json = (await res.json().catch(() => null)) as
          | (CampaignStatsResponse & { error?: string })
          | null;
        if (cancelled) return;
        if (!res.ok || !json) {
          setStatsError(json?.error ?? "Couldn't load views and engagement.");
          return;
        }
        setStats(json);
      })
      .catch(() => {
        if (!cancelled) setStatsError("Couldn't load views and engagement.");
      })
      .finally(() => {
        if (!cancelled) setStatsLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [campaignId, retry]);

  const engagementState: EngagementState = statsLoading
    ? "loading"
    : statsError || !stats
      ? "error"
      : stats.connectedAccounts.length === 0
        ? "no-accounts"
        : stats.postCount === 0
          ? "no-sync"
          : "ready";

  const days = RANGE_DAYS[range];

  // Platforms with data, over everything loaded (not just the range), so the
  // filter does not reshuffle when the range changes.
  const platforms = useMemo(() => {
    const keys: string[] = [];
    for (const e of postEntries) keys.push(...(e.platforms?.length ? e.platforms : ["instagram"]));
    for (const p of stats?.timeseries ?? []) {
      keys.push(...Object.keys(p.byPlatform ?? {}).map((k) => k.toLowerCase()));
    }
    return sortPlatforms(keys);
  }, [postEntries, stats]);

  // A platform that has no data any more (e.g. after a refetch) falls back.
  const activePlatform = platform !== "ALL" && !platforms.includes(platform) ? "ALL" : platform;
  const seriesKeys = activePlatform === "ALL" ? platforms : [activePlatform];

  // Every drawn platform gets an explicit 0 on its empty days: a missing key
  // is a GAP in a stacked area, not a zero.
  const rowsFor = (m: MetricKey): ChartRow[] =>
    (m === "posts"
      ? buildPostRows(postEntries, days)
      : buildEngagementRows(stats?.timeseries ?? [], m, days)
    ).map((row) => {
      for (const k of seriesKeys) row[k] ??= 0;
      return row;
    });

  const totals = {} as Record<MetricKey, number>;
  for (const { key } of METRICS) totals[key] = sumRows(rowsFor(key), seriesKeys);

  const rows = rowsFor(metric);
  const metricLabel = METRICS.find((m) => m.key === metric)!.label;
  const isEngagement = metric !== "posts";
  const engagementReady = engagementState === "ready";

  const engagementHint =
    engagementState === "no-accounts"
      ? "Connect an account to see views, likes and engagement."
      : engagementState === "no-sync"
        ? "Views and engagement appear after your accounts' first sync."
        : null;

  const tileValue = (key: MetricKey) => {
    if (key === "posts" || engagementReady) return fmtNumber(totals[key]);
    if (engagementState === "loading") return null; // skeleton
    return "—";
  };

  const platformOptions = [
    { value: "ALL", label: "All" },
    ...platforms.map((p) => ({ value: p, label: platformLabel(p) })),
  ];

  const followers = (stats?.connectedAccounts ?? []).filter((a) => a.followersCount !== null);

  const subtitle = `Last ${days} days${activePlatform === "ALL" ? "" : ` · ${platformLabel(activePlatform)}`}`;

  let chart: React.ReactNode;
  let chartDrawn = false;
  if (isEngagement && engagementState === "loading") {
    chart = <Skeleton className="h-52 rounded-xl border border-themed" />;
  } else if (isEngagement && engagementState === "error") {
    chart = (
      <ChartEmpty>
        <AlertOctagon className="w-6 h-6 mx-auto mb-2 text-themed-dim" />
        <p className="text-sm text-themed-muted">{statsError ?? "Couldn't load views and engagement."}</p>
        <button
          type="button"
          onClick={() => setRetry((n) => n + 1)}
          className="mt-1 text-xs text-[var(--link)] hover:text-[var(--color-primary)] transition-colors"
        >
          Try again
        </button>
      </ChartEmpty>
    );
  } else if (isEngagement && engagementHint) {
    chart = (
      <ChartEmpty>
        <Eye className="w-6 h-6 mx-auto mb-2 text-themed-dim" />
        <p className="text-sm text-themed-muted">{engagementHint}</p>
      </ChartEmpty>
    );
  } else if (!isEngagement && postEntries.length === 0) {
    chart = (
      <ChartEmpty>
        <VideoIcon className="w-6 h-6 mx-auto mb-2 text-themed-dim" />
        <p className="text-sm text-themed-muted font-medium">No posts yet</p>
        <Link
          href="/posts/create"
          className="text-xs text-[var(--link)] hover:text-[var(--color-primary)] transition-colors mt-1 inline-block"
        >
          Schedule your first post →
        </Link>
      </ChartEmpty>
    );
  } else {
    chartDrawn = true;
    chart = (
      <div className="h-52" data-testid="performance-chart" data-metric={metric}>
        <ResponsiveContainer width="100%" height="100%">
          <AreaChart data={rows} margin={{ top: 4, right: 4, left: -16, bottom: 0 }}>
            <defs>
              {seriesKeys.map((k) => (
                <linearGradient key={k} id={`perf-grad-${k}`} x1="0" y1="0" x2="0" y2="1">
                  <stop offset="5%" stopColor={platformColor(k)} stopOpacity={0.3} />
                  <stop offset="95%" stopColor={platformColor(k)} stopOpacity={0} />
                </linearGradient>
              ))}
            </defs>
            <CartesianGrid strokeDasharray="3 3" stroke="var(--chart-grid)" />
            <XAxis
              dataKey="date"
              tick={{ fill: "var(--chart-axis)", fontSize: 11 }}
              axisLine={false}
              tickLine={false}
              interval="preserveStartEnd"
              minTickGap={16}
            />
            <YAxis
              allowDecimals={false}
              tick={{ fill: "var(--chart-axis)", fontSize: 11 }}
              axisLine={false}
              tickLine={false}
              tickFormatter={(v: number) => fmtNumber(v)}
            />
            <Tooltip content={<ChartTooltip />} />
            {/* Stacked, so the top of the stack is the day's total and the
                tile (the sum of every drawn value) reads straight off it. */}
            {seriesKeys.map((k) => (
              <Area
                key={k}
                type="monotone"
                dataKey={k}
                name={k}
                stackId="perf"
                stroke={platformColor(k)}
                strokeWidth={2}
                fill={`url(#perf-grad-${k})`}
                dot={false}
                isAnimationActive={false}
              />
            ))}
          </AreaChart>
        </ResponsiveContainer>
      </div>
    );
  }

  return (
    <Card className="p-5 space-y-4" data-testid="deal-performance-card">
      <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
        <div>
          <h2 className="text-base font-semibold text-themed">UGC Deal performance</h2>
          <p className="text-xs text-themed-dim mt-0.5" data-testid="performance-range-caption">
            {subtitle}
          </p>
        </div>
        <div className="flex flex-wrap gap-2" data-testid="performance-controls">
          {platforms.length > 1 && (
            <SegmentedTabs
              options={platformOptions}
              value={activePlatform}
              onChange={setPlatform}
              ariaLabel="Performance platform"
            />
          )}
          <SegmentedTabs
            options={RANGE_OPTIONS}
            value={range}
            onChange={setRange}
            ariaLabel="Performance range"
          />
        </div>
      </div>

      <div className="grid grid-cols-3 lg:grid-cols-6 gap-2" role="group" aria-label="Metric">
        {METRICS.map(({ key, label, Icon }) => {
          const selected = metric === key;
          const value = tileValue(key);
          return (
            <button
              key={key}
              type="button"
              aria-pressed={selected}
              data-testid={`metric-tile-${key}`}
              onClick={() => setMetric(key)}
              className={`min-w-0 text-left rounded-xl border p-2.5 sm:p-3 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--background)] ${
                selected
                  ? "border-[var(--color-primary)] bg-[color-mix(in_srgb,var(--color-primary)_8%,transparent)]"
                  : "surface-secondary border-themed hover:border-[var(--border-strong)]"
              }`}
            >
              <span
                className={`flex items-center gap-1.5 mb-1 ${selected ? "text-[var(--link)]" : "text-themed-dim"}`}
              >
                {/* No icon on a phone: three tiles a row leave ~80px, and
                    "COMMENTS" plus an icon truncated. */}
                <Icon className="hidden sm:block w-3.5 h-3.5 shrink-0" aria-hidden />
                <span className="text-[10px] font-medium uppercase tracking-wider truncate">{label}</span>
              </span>
              {value === null ? (
                <Skeleton className="h-6 w-12 rounded-md" />
              ) : (
                <span
                  className={`block text-lg font-semibold tabular-nums ${value === "—" ? "text-themed-dim" : "text-themed"}`}
                  data-testid={`metric-value-${key}`}
                >
                  {value}
                </span>
              )}
            </button>
          );
        })}
      </div>

      {!isEngagement && (engagementHint || engagementState === "error") && (
        <p className="text-xs text-themed-dim" data-testid="engagement-hint">
          {engagementHint ?? statsError ?? "Couldn't load views and engagement."}
        </p>
      )}

      <div>
        <h3 className="sr-only">{metricLabel} over time</h3>
        {chart}
        {chartDrawn && seriesKeys.length > 1 && (
          <div className="mt-3 flex flex-wrap gap-x-4 gap-y-1" aria-hidden>
            {seriesKeys.map((k) => (
              <span key={k} className="inline-flex items-center gap-1.5 text-xs text-themed-muted">
                <span className="w-2 h-2 rounded-full" style={{ backgroundColor: platformColor(k) }} />
                {platformLabel(k)}
              </span>
            ))}
          </div>
        )}
      </div>

      {followers.length > 0 && (
        <p className="text-xs text-themed-dim tabular-nums" data-testid="performance-followers">
          <span className="font-medium text-themed-muted">Followers</span>
          {followers.map((a) => (
            <span key={a.id}>
              {" · "}
              {formatHandle(a.username)} {fmtNumber(a.followersCount!)}
            </span>
          ))}
        </p>
      )}
    </Card>
  );
}
