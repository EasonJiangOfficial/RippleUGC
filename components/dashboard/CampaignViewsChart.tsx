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
          margin={{ top: 4, right: 4, left: 0, bottom: 0 }}
        >
          <CartesianGrid
            strokeDasharray="3 3"
            stroke="var(--chart-grid)"
          />
          <XAxis
            dataKey="date"
            tick={{ fill: "var(--chart-axis)", fontSize: 11 }}
            axisLine={false}
            tickLine={false}
          />
          {/* The gutter is sized from the tick labels, not guessed. The old
              `margin.left: -20` reclaimed dead space by shrinking recharts'
              fixed 60px default, which is right for short ticks and wrong for
              long ones: a 7-digit view count ("1400000") overflowed the plot
              edge and lost its leading digits at EVERY width, not only 390.
              `width="auto"` gives back the space when ticks are short and
              takes only what it needs when they are long. */}
          <YAxis
            width="auto"
            tick={{ fill: "var(--chart-axis)", fontSize: 11 }}
            axisLine={false}
            tickLine={false}
          />
          <Tooltip
            cursor={{ stroke: "var(--color-primary)", strokeWidth: 1 }}
            contentStyle={{
              background: "var(--surface)",
              border: "1px solid var(--glass-border)",
              borderRadius: "var(--radius-control)",
              color: "var(--glass-text)",
              fontSize: 12,
              boxShadow: "var(--shadow-overlay)",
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
            <span className="text-[11px] font-semibold uppercase tracking-[0.14em] text-themed-muted">
              {campaign.name}
            </span>
          </div>
        ))}
      </div>
    </>
  );
}
