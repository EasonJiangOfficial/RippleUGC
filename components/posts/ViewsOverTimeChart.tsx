"use client";

/**
 * Views-over-time line chart for a single video's PostViewSnapshot history —
 * shared by the brand's video-detail page (app/campaigns/[id]/videos/[videoId])
 * and the creator's own post-detail page (app/posts/[id]). Mirrors the
 * recharts idioms already established by CampaignViewsChart (per-series
 * <Line>, themed via CSS vars) and PerformanceGraph (time-range chips,
 * custom tooltip card).
 *
 * A video can back onto more than one PlatformPost (a unified/matched video
 * posted to two+ platforms) — each is synced independently, so their
 * snapshot timestamps are NOT aligned. Rather than force them into one
 * per-date row (which would misrepresent independent capture times), each
 * series keeps its own points and is charted on a shared NUMERIC (epoch ms)
 * time axis via recharts' per-<Line> `data` override.
 */
import { useMemo, useState } from "react";
import {
  LineChart,
  Line,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ResponsiveContainer,
} from "recharts";
import { format, subDays } from "date-fns";
import { Card } from "@/components/shadcn/card";
import { TrendingUp } from "lucide-react";
import { formatHandle } from "@/lib/platform-display";
import { formatCompactCount } from "@/lib/format-views";

export interface ViewHistoryPoint {
  readonly capturedAt: string;
  readonly views: number;
}

export interface ViewHistorySeriesInput {
  readonly id: string;
  readonly platform: string;
  readonly username: string;
  readonly points: readonly ViewHistoryPoint[];
}

interface ViewsOverTimeChartProps {
  readonly series: readonly ViewHistorySeriesInput[];
  /** Loading skeleton instead of the empty state / chart. */
  readonly isLoading?: boolean;
}

type TimeRange = "7d" | "30d" | "90d" | "all";
const RANGES: ReadonlyArray<{ value: TimeRange; label: string }> = [
  { value: "7d", label: "7d" },
  { value: "30d", label: "30d" },
  { value: "90d", label: "90d" },
  { value: "all", label: "All" },
];

/* The four platform hues globals.css already keeps for chart marks — brand-
   evocative but tuned for legibility, and theme-aware. These were pre-V2
   Tailwind literals (#ec4899 / #14b8a6 / #ef4444 / #3b82f6), which is why
   Instagram plotted PINK next to an Instagram glyph rendered in
   --color-instagram, and why nothing here moved when Night's palette did. */
const PLATFORM_COLORS: Record<string, string> = {
  INSTAGRAM: "var(--chart-instagram)",
  TIKTOK: "var(--chart-tiktok)",
  YOUTUBE: "var(--chart-youtube)",
  FACEBOOK: "var(--chart-facebook)",
};
/* Anything that is not one of the four: the data-viz ramp, in order. Spread
   across hue families so two unknown series never look like the same one. */
const FALLBACK_COLORS = ["var(--chart-1)", "var(--chart-4)", "var(--chart-6)", "var(--chart-2)"];

function seriesColor(platform: string, index: number): string {
  return PLATFORM_COLORS[platform.toUpperCase()] ?? FALLBACK_COLORS[index % FALLBACK_COLORS.length];
}

function fmtViews(n: number): string {
  if (n < 1_000) return n.toLocaleString();
  // Unit ladder, carry rule and B tier live in formatCompactCount
  // (lib/format-views.ts). A private ladder here printed "1000.0K" for 999,950.
  return formatCompactCount(n);
}

interface ChartPoint {
  t: number;
  views: number;
}

interface TooltipPayloadEntry {
  color: string;
  name: string | number;
  value: number;
  payload: ChartPoint;
}

function ChartTooltip({
  active,
  payload,
}: {
  active?: boolean;
  payload?: TooltipPayloadEntry[];
}) {
  if (!active || !payload?.length) return null;
  const t = payload[0]?.payload?.t;
  return (
    <div className="bg-[var(--surface)] border border-themed rounded-md p-2.5 text-[13px] overlay-shadow">
      {typeof t === "number" && (
        <p className="text-themed-muted mb-2 text-xs">
          {format(new Date(t), "MMM d, yyyy · h:mm a")}
        </p>
      )}
      {payload.map((entry, i) => (
        <div key={`${entry.name}-${i}`} className="flex items-center gap-2">
          <div className="w-2 h-2 rounded-full" style={{ backgroundColor: entry.color }} />
          <span className="text-themed font-bold">{fmtViews(entry.value)}</span>
          <span className="text-themed-dim text-xs">views</span>
        </div>
      ))}
    </div>
  );
}

export function ViewsOverTimeChart({ series, isLoading }: ViewsOverTimeChartProps) {
  const [range, setRange] = useState<TimeRange>("30d");

  const totalPoints = useMemo(
    () => series.reduce((sum, s) => sum + s.points.length, 0),
    [series],
  );

  const earliestCapturedAt = useMemo(() => {
    let earliest: string | null = null;
    for (const s of series) {
      for (const p of s.points) {
        if (!earliest || p.capturedAt < earliest) earliest = p.capturedAt;
      }
    }
    return earliest;
  }, [series]);

  const filteredSeries = useMemo(() => {
    if (range === "all") {
      return series.map((s) => ({
        ...s,
        chartPoints: s.points.map((p) => ({
          t: new Date(p.capturedAt).getTime(),
          views: p.views,
        })),
      }));
    }
    const days = range === "7d" ? 7 : range === "30d" ? 30 : 90;
    const cutoff = subDays(new Date(), days).getTime();
    return series.map((s) => ({
      ...s,
      chartPoints: s.points
        .filter((p) => new Date(p.capturedAt).getTime() >= cutoff)
        .map((p) => ({ t: new Date(p.capturedAt).getTime(), views: p.views })),
    }));
  }, [series, range]);

  if (isLoading) {
    return (
      <Card className="p-5">
        <div className="h-52 animate-pulse rounded-xl surface-secondary" />
      </Card>
    );
  }

  if (totalPoints < 2) {
    return (
      <Card className="p-5">
        <div className="flex h-52 flex-col items-center justify-center gap-2 text-center">
          <TrendingUp className="h-6 w-6 text-themed-dim" />
          <p className="text-sm font-medium text-themed">
            {earliestCapturedAt
              ? `View tracking started ${format(new Date(earliestCapturedAt), "MMM d, yyyy")}. History builds from here.`
              : "View tracking started. History builds from here."}
          </p>
          <p className="text-xs text-themed-dim">
            Check back after the next sync to see the trend.
          </p>
        </div>
      </Card>
    );
  }

  return (
    <Card className="p-5 space-y-4">
      <div className="flex items-center justify-between">
        <h3 className="text-sm font-semibold text-themed">Views over time</h3>
        <div className="flex gap-1 p-1 bg-[var(--surface-secondary)] border border-[var(--glass-border)] rounded-xl">
          {RANGES.map((r) => (
            <button
              key={r.value}
              onClick={() => setRange(r.value)}
              className={`px-2.5 py-1 rounded-lg text-xs font-medium transition-all ${
                range === r.value
                  ? "bg-[var(--surface-secondary)] text-themed"
                  : "text-themed-dim bg-themed-hover"
              }`}
            >
              {r.label}
            </button>
          ))}
        </div>
      </div>

      <div className="h-52">
        <ResponsiveContainer width="100%" height="100%">
          <LineChart margin={{ top: 4, right: 4, left: -20, bottom: 0 }}>
            <CartesianGrid strokeDasharray="3 3" stroke="var(--glass-border)" />
            <XAxis
              dataKey="t"
              type="number"
              domain={["dataMin", "dataMax"]}
              tick={{ fill: "var(--glass-text-dim)", fontSize: 11 }}
              tickFormatter={(t: number) => format(new Date(t), "MMM d")}
              axisLine={false}
              tickLine={false}
            />
            <YAxis
              tick={{ fill: "var(--glass-text-dim)", fontSize: 11 }}
              tickFormatter={fmtViews}
              axisLine={false}
              tickLine={false}
              allowDecimals={false}
            />
            <Tooltip content={<ChartTooltip />} />
            {filteredSeries.map((s, i) => (
              <Line
                key={s.id}
                data={s.chartPoints}
                type="monotone"
                dataKey="views"
                name={series.length > 1 ? `${s.platform} · ${formatHandle(s.username)}` : "views"}
                stroke={seriesColor(s.platform, i)}
                strokeWidth={2}
                dot={false}
                isAnimationActive={false}
              />
            ))}
          </LineChart>
        </ResponsiveContainer>
      </div>

      {series.length > 1 && (
        <div className="flex flex-wrap items-center gap-3 pt-3 border-t border-themed">
          {series.map((s, i) => (
            <div key={s.id} className="flex items-center gap-1.5">
              <span
                className="inline-block h-2 w-2 rounded-full"
                style={{ backgroundColor: seriesColor(s.platform, i) }}
              />
              <span className="text-xs text-themed-muted">
                {s.platform} · {formatHandle(s.username)}
              </span>
            </div>
          ))}
        </div>
      )}
    </Card>
  );
}
