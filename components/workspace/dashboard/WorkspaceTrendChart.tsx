"use client";

/**
 * Recharts area chart for workspace dashboard trends (V2.1 · Signal · Grid · Klein).
 * Lazy-loaded from dashboard views via next/dynamic (ssr: false).
 *
 * A trace over a grid: the Klein data-viz anchor (`--chart-1`, themed — 10.24:1
 * in Day, 7.26:1 in Night), the graticule's own gridline for chrome, mono
 * numerals on the axes, and a hard-edged tooltip. Callers no longer pass a
 * bespoke hex; `color` stays for the odd chart that needs a second series.
 */
import { useId } from "react";
import {
  Area,
  AreaChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import type { WorkspaceTrendPoint } from "./types";
import { formatDayLabel, formatDayTick } from "./format";

export interface WorkspaceTrendChartProps {
  data: WorkspaceTrendPoint[];
  label: string;
  color?: string;
  loading?: boolean;
  /**
   * Renders the y-axis ticks and the tooltip figure. Default: the raw number.
   * Exists so a MONEY series ($3.50/day) can reuse this chart instead of a
   * second area-chart implementation — the alternative was a near-copy whose
   * axis said "350" for $3.50.
   */
  valueFormatter?: (value: number) => string;
  /**
   * Counts are whole, so the default y-axis suppresses decimal ticks (a
   * 3-edit day must not draw a "1.5" gridline). Money is not whole — a
   * $3.50 series with integer-only ticks collapses to a useless axis.
   */
  allowDecimals?: boolean;
  /** Optional line under the title, e.g. the raw total the chart sums to. */
  subtitle?: string;
}

const TICK = {
  fill: "var(--chart-axis)",
  fontSize: 11,
  fontFamily: "var(--font-geist-mono), ui-monospace, monospace",
};

export function WorkspaceTrendChart({
  data,
  label,
  color = "var(--chart-1)",
  loading,
  valueFormatter,
  allowDecimals = false,
  subtitle,
}: WorkspaceTrendChartProps) {
  const chartData = data.map((d) => ({
    ...d,
    tick: formatDayTick(d.date),
  }));
  const format = valueFormatter ?? ((v: number) => String(v));
  // PER-INSTANCE gradient id. SVG ids are document-global, so a module-level
  // constant made every trend chart on a page share one <linearGradient> —
  // and the stops are keyed off `color`, which is per-instance. The editor
  // dashboard renders two (Edits completed on --chart-1, Earned on
  // --chart-earnings); the second was drawing the first one's fill.
  // useId is SSR-safe; the colons it emits are stripped because they are not
  // valid inside a url(#…) reference.
  const fillId = `workspaceTrendFill-${useId().replace(/:/g, "")}`;

  return (
    <section className="surface-card p-5">
      <div className="mb-4">
        <h2 className="text-heading-3 text-themed">{label}</h2>
        {subtitle && (
          <p className="mt-1 font-mono text-micro uppercase text-themed-muted">
            {subtitle}
          </p>
        )}
      </div>
      {loading ? (
        <div className="h-[220px] bg-[var(--surface-secondary)]" aria-busy="true" />
      ) : chartData.length === 0 ? (
        <div className="flex h-[220px] items-center justify-center text-body-sm text-themed-muted">
          No data for this period
        </div>
      ) : (
        <ResponsiveContainer width="100%" height={220}>
          <AreaChart data={chartData} margin={{ top: 4, right: 4, left: -20, bottom: 0 }}>
            <defs>
              <linearGradient id={fillId} x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor={color} stopOpacity={0.28} />
                <stop offset="100%" stopColor={color} stopOpacity={0.02} />
              </linearGradient>
            </defs>
            <CartesianGrid stroke="var(--chart-grid)" />
            <XAxis
              dataKey="tick"
              tick={TICK}
              axisLine={false}
              tickLine={false}
              interval="preserveStartEnd"
            />
            <YAxis
              allowDecimals={allowDecimals}
              tick={TICK}
              axisLine={false}
              tickLine={false}
              tickFormatter={(v) => format(Number(v ?? 0))}
            />
            <Tooltip
              cursor={{ stroke: "var(--border-strong)", strokeWidth: 1 }}
              contentStyle={{
                background: "var(--surface)",
                border: "1px solid var(--border-strong)",
                borderRadius: 0,
                color: "var(--glass-text)",
                fontSize: 12,
              }}
              labelFormatter={(_, payload) => {
                const row = payload?.[0]?.payload as { date?: string } | undefined;
                return row?.date ? formatDayLabel(row.date) : "";
              }}
              formatter={(value) => [format(Number(value ?? 0)), label]}
            />
            <Area
              type="monotone"
              dataKey="count"
              stroke={color}
              strokeWidth={1.5}
              fill={`url(#${fillId})`}
              dot={false}
            />
          </AreaChart>
        </ResponsiveContainer>
      )}
    </section>
  );
}
