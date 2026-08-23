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
          <YAxis
            tick={{ fill: "var(--chart-axis)", fontSize: 11 }}
            axisLine={false}
            tickLine={false}
          />
          <Tooltip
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
      <div className="flex flex-wrap items-center gap-3 mt-3 pt-3 border-t border-themed">
        {campaigns.map((campaign) => (
          <div
            key={campaign.id}
            className="flex items-center gap-1.5"
          >
            <span
              className="inline-block h-2 w-2 rounded-full"
              style={{ backgroundColor: campaign.color }}
            />
            <span className="text-xs text-themed-muted">
              {campaign.name}
            </span>
          </div>
        ))}
      </div>
    </>
  );
}
