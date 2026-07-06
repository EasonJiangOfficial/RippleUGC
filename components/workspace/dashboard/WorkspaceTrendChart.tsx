"use client";

/**
 * Recharts area chart for workspace dashboard trends.
 * Lazy-loaded from dashboard views via next/dynamic (ssr: false).
 */
import {
  Area,
  AreaChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { GlassCard } from "@/components/ui/GlassCard";
import type { WorkspaceTrendPoint } from "./types";
import { formatDayLabel, formatDayTick } from "./format";

export interface WorkspaceTrendChartProps {
  data: WorkspaceTrendPoint[];
  label: string;
  color?: string;
  loading?: boolean;
}

export function WorkspaceTrendChart({
  data,
  label,
  color = "var(--color-primary)",
  loading,
}: WorkspaceTrendChartProps) {
  const chartData = data.map((d) => ({
    ...d,
    tick: formatDayTick(d.date),
  }));

  return (
    <GlassCard className="p-5">
      <h2 className="mb-4 text-sm font-semibold text-themed">{label}</h2>
      {loading ? (
        <div className="flex h-[220px] items-center justify-center">
          <div className="h-full w-full animate-pulse rounded-lg bg-[var(--surface-secondary)]" />
        </div>
      ) : chartData.length === 0 ? (
        <div className="flex h-[220px] items-center justify-center text-sm text-[var(--glass-text-muted)]">
          No data for this period
        </div>
      ) : (
        <ResponsiveContainer width="100%" height={220}>
          <AreaChart data={chartData} margin={{ top: 4, right: 4, left: -20, bottom: 0 }}>
            <defs>
              <linearGradient id="workspaceTrendFill" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor={color} stopOpacity={0.35} />
                <stop offset="100%" stopColor={color} stopOpacity={0.02} />
              </linearGradient>
            </defs>
            <CartesianGrid strokeDasharray="3 3" stroke="var(--glass-border)" />
            <XAxis
              dataKey="tick"
              tick={{ fill: "var(--glass-text-dim)", fontSize: 11 }}
              axisLine={false}
              tickLine={false}
              interval="preserveStartEnd"
            />
            <YAxis
              allowDecimals={false}
              tick={{ fill: "var(--glass-text-dim)", fontSize: 11 }}
              axisLine={false}
              tickLine={false}
            />
            <Tooltip
              contentStyle={{
                background: "var(--surface)",
                border: "1px solid var(--glass-border)",
                borderRadius: "0.5rem",
                color: "var(--glass-text)",
                fontSize: 12,
              }}
              labelFormatter={(_, payload) => {
                const row = payload?.[0]?.payload as { date?: string } | undefined;
                return row?.date ? formatDayLabel(row.date) : "";
              }}
              formatter={(value) => [String(value ?? 0), label]}
            />
            <Area
              type="monotone"
              dataKey="count"
              stroke={color}
              strokeWidth={2}
              fill="url(#workspaceTrendFill)"
              dot={false}
            />
          </AreaChart>
        </ResponsiveContainer>
      )}
    </GlassCard>
  );
}
