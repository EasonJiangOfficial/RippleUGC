"use client";

/**
 * Recharts-based "Views by Campaign" line chart.
 *
 * Extracted into its own module so app/dashboard/page.tsx can
 * lazy-load it via next/dynamic (ssr: false). This keeps the heavy
 * recharts bundle out of the initial JS payload and lets the
 * dashboard shell + stat cards paint while the chart hydrates.
 */
import {
  LineChart,
  Line,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ResponsiveContainer,
} from "recharts";

interface Campaign {
  id: string;
  name: string;
  color: string;
}

interface CampaignViewsChartProps {
  campaigns: Campaign[];
  data: Record<string, number | string>[];
}

export function CampaignViewsChart({ campaigns, data }: CampaignViewsChartProps) {
  return (
    <>
      <ResponsiveContainer width="100%" height={220}>
        <LineChart
          data={data}
          margin={{ top: 4, right: 4, left: -20, bottom: 0 }}
        >
          {/* The graticule, not a dashed decoration: solid hairlines in the
              chart-grid token, the same texture the display surfaces use. */}
          <CartesianGrid stroke="var(--chart-grid)" />
          <XAxis
            dataKey="date"
            tick={{ fill: "var(--chart-axis)", fontSize: 11 }}
            axisLine={false}
            tickLine={false}
          />
          <YAxis
            tick={{ fill: "var(--chart-axis)", fontSize: 11 }}
            axisLine={false}
            tickLine={false}
          />
          <Tooltip
            cursor={{ stroke: "var(--color-primary)", strokeWidth: 1 }}
            contentStyle={{
              background: "var(--surface)",
              border: "1px solid var(--border-strong)",
              borderRadius: 0,
              color: "var(--glass-text)",
              fontSize: 12.5,
              fontVariantNumeric: "tabular-nums",
            }}
            formatter={(value, name) => {
              const campaign = campaigns.find((c) => c.id === name);
              return [
                String(value ?? 0),
                campaign?.name ?? String(name),
              ];
            }}
          />
          {campaigns.map((campaign) => (
            <Line
              key={campaign.id}
              type="monotone"
              dataKey={campaign.id}
              stroke={campaign.color}
              strokeWidth={2}
              dot={false}
            />
          ))}
        </LineChart>
      </ResponsiveContainer>
      {/* Legend keys are 7px SQUARE dots — the spec's status mark. A dot here
          is a series swatch, not a circle-by-meaning, so it takes radius 0. */}
      <div className="mt-3 flex flex-wrap items-center gap-3 border-t border-[var(--hairline)] pt-3">
        {campaigns.map((campaign) => (
          <div key={campaign.id} className="flex items-center gap-2">
            <span
              className="inline-block h-[7px] w-[7px] shrink-0"
              style={{ backgroundColor: campaign.color }}
            />
            <span className="font-mono text-micro uppercase text-themed-muted">
              {campaign.name}
            </span>
          </div>
        ))}
      </div>
    </>
  );
}
