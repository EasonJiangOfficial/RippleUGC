"use client";

import { useMemo, useState, useEffect } from "react";
import { Card } from "@/components/shadcn/card";
import {
  AreaChart,
  Area,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ResponsiveContainer,
} from "recharts";
import { format, isSameDay, subDays } from "date-fns";
import { formatCompactCount } from "@/lib/format-views";
// ─── Types ──────────────────────────────────────────────────────────────────

type TimeRange = "7d" | "30d" | "90d";

interface GraphEntry {
  readonly date: string;
  readonly status: string;
  readonly views: number;
  readonly source: "scheduled" | "synced";
}

// ─── Helpers ────────────────────────────────────────────────────────────────

function fmtViews(n: number): string {
  if (n < 1_000) return n.toLocaleString();
  // Unit ladder, carry rule and B tier live in formatCompactCount
  // (lib/format-views.ts). A private ladder here printed "1000.0K" for 999,950.
  return formatCompactCount(n);
}

export const CustomTooltip = ({ active, payload, label }: any) => {
  if (!active || !payload?.length) return null;
  return (
    <div className="bg-[var(--surface)] border border-themed rounded-md p-2.5 text-[13px] overlay-shadow">
      <p className="text-themed-muted mb-2 text-xs">{label}</p>
      {payload.map((entry: any) => (
        <div key={entry.name} className="flex items-center gap-2">
          <div className="w-2 h-2 rounded-full" style={{ backgroundColor: entry.color }} />
          <span className="text-themed capitalize">{entry.name}</span>
          <span className="text-themed font-bold ml-1">{entry.value.toLocaleString()}</span>
        </div>
      ))}
    </div>
  );
};

// ─── Component ──────────────────────────────────────────────────────────────

export function PerformanceGraph() {
  const [timeRange, setTimeRange] = useState<TimeRange>("30d");
  const [entries, setEntries] = useState<GraphEntry[]>([]);

  useEffect(() => {
    fetch("/api/posts/graph-data")
      .then((r) => (r.ok ? r.json() : []))
      .then((data) => { if (Array.isArray(data)) setEntries(data); })
      .catch(() => { });
  }, []);

  const chartData = useMemo(() => {
    const days = timeRange === "7d" ? 7 : timeRange === "30d" ? 30 : 90;
    const now = new Date();
    return Array.from({ length: days }, (_, i) => {
      const day = subDays(now, days - 1 - i);
      let postsCount = 0;
      let views = 0;
      for (const entry of entries) {
        if (!isSameDay(new Date(entry.date), day)) continue;
        postsCount++;
        views += entry.views;
      }
      return { date: format(day, "MMM d"), posts: postsCount, views };
    });
  }, [entries, timeRange]);

  // Total Views reflects the SELECTED range (7d/30d/90d), so it updates with
  // the toggle. Derived from chartData (already windowed to the range) rather
  // than all of `entries`, which previously made this number all-time and
  // frozen across range changes.
  const totalViews = useMemo(
    () => chartData.reduce((s, d) => s + d.views, 0),
    [chartData],
  );

  const publishedCount = entries.filter((e) => e.status === "PUBLISHED").length;
  const scheduledCount = entries.filter((e) => e.status === "SCHEDULED").length;

  return (
    <Card className="p-5 space-y-5">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="flex gap-6">
          <div>
            <p className="text-xs text-themed-dim">Published</p>
            <p className="text-2xl font-bold text-themed">{publishedCount}</p>
          </div>
          <div>
            <p className="text-xs text-themed-dim">Scheduled</p>
            <p className="text-2xl font-bold text-themed">{scheduledCount}</p>
          </div>
          <div>
            <p className="text-xs text-themed-dim">Total Views</p>
            <p className="text-2xl font-bold text-themed">{fmtViews(totalViews)}</p>
          </div>
        </div>
        <div className="flex gap-1 p-1 bg-[var(--surface-secondary)] border border-[var(--glass-border)] rounded-xl">
          {(["7d", "30d", "90d"] as TimeRange[]).map((r) => (
            <button
              key={r}
              onClick={() => setTimeRange(r)}
              className={`px-3 py-1 rounded-lg text-xs font-medium transition-all ${timeRange === r
                ? "bg-[var(--surface-secondary)] text-themed"
                : "text-themed-dim bg-themed-hover"
                }`}
            >
              {r}
            </button>
          ))}
        </div>
      </div>

      <div className="h-52">
        <ResponsiveContainer width="100%" height="100%">
          <AreaChart data={chartData} margin={{ top: 4, right: 4, left: -20, bottom: 0 }}>
            {/* --chart-videos / --chart-views are the semantic series accents
                globals.css keeps for exactly this pair. The axes and the grid
                were already on tokens; only the two traces were still pre-V2
                literals (#3b82f6 / #34d399), so this chart was half-migrated
                and did not follow the theme. */}
            <defs>
              <linearGradient id="postsGrad" x1="0" y1="0" x2="0" y2="1">
                <stop offset="5%" stopColor="var(--chart-videos)" stopOpacity={0.4} />
                <stop offset="95%" stopColor="var(--chart-videos)" stopOpacity={0} />
              </linearGradient>
              <linearGradient id="viewsGrad" x1="0" y1="0" x2="0" y2="1">
                <stop offset="5%" stopColor="var(--chart-views)" stopOpacity={0.3} />
                <stop offset="95%" stopColor="var(--chart-views)" stopOpacity={0} />
              </linearGradient>
            </defs>
            <CartesianGrid strokeDasharray="3 3" stroke="var(--glass-border)" />
            <XAxis
              dataKey="date"
              tick={{ fill: "var(--glass-text-muted)", fontSize: 11 }}
              axisLine={false}
              tickLine={false}
              interval={timeRange === "7d" ? 0 : timeRange === "30d" ? 4 : 13}
            />
            <YAxis
              allowDecimals={false}
              tick={{ fill: "var(--glass-text-muted)", fontSize: 11 }}
              axisLine={false}
              tickLine={false}
            />
            <Tooltip content={<CustomTooltip />} />
            <Area type="monotone" dataKey="posts" stroke="var(--chart-videos)" strokeWidth={2} fill="url(#postsGrad)" dot={false} />
            <Area type="monotone" dataKey="views" stroke="var(--chart-views)" strokeWidth={2} fill="url(#viewsGrad)" dot={false} />
          </AreaChart>
        </ResponsiveContainer>
      </div>
    </Card>
  );
}
