"use client";

/**
 * Community leader dashboard charts — money-free views-over-time + videos-posted
 * trends across ALL member campaigns (last 90 days). Mirrors the brand
 * dashboard chart styling (`app/brand/dashboard/page.tsx`) but with no payment
 * series, since communities are metrics-only. See docs/plans/community-feature.md.
 */
import { motion } from "framer-motion";
import { Eye, Video } from "lucide-react";
import { format } from "date-fns";
import {
  AreaChart,
  Area,
  BarChart,
  Bar,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ResponsiveContainer,
} from "recharts";
import { GlassCard } from "@/components/ui/GlassCard";

export interface CommunityTimeSeriesPoint {
  date: string;
  views: number;
  videos: number;
}

function fmtDateShort(iso: string): string {
  return format(new Date(iso), "MMM d");
}

function fmtCompact(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
  return String(n);
}

const chartTooltipStyle = {
  background: "var(--surface)",
  border: "1px solid var(--glass-border)",
  borderRadius: 8,
  fontSize: 12,
  color: "var(--glass-text)",
} as const;

interface ChartCardProps {
  title: string;
  subtitle?: string;
  icon: React.ComponentType<{ className?: string }>;
  iconColor: string;
  delay?: number;
  children: React.ReactNode;
}

function ChartCard({
  title,
  subtitle,
  icon: Icon,
  iconColor,
  delay = 0,
  children,
}: ChartCardProps) {
  return (
    <motion.div
      initial={{ opacity: 0, y: 12 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.35, ease: "easeOut", delay }}
    >
      <GlassCard>
        <div className="flex items-center gap-3 mb-4 pb-4 border-b border-themed">
          <Icon className={`h-5 w-5 ${iconColor}`} />
          <div className="min-w-0">
            <h2 className="text-base font-semibold text-themed">{title}</h2>
            {subtitle && (
              <p className="text-xs text-themed-dim mt-0.5">{subtitle}</p>
            )}
          </div>
        </div>
        <div className="h-[220px]">{children}</div>
      </GlassCard>
    </motion.div>
  );
}

export default function CommunityCharts({
  series,
}: {
  series: CommunityTimeSeriesPoint[];
}) {
  const data = series.map((p) => ({ ...p, dateLabel: fmtDateShort(p.date) }));

  return (
    <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
      <ChartCard
        title="Views over time"
        subtitle="Member views across all campaigns, last 90 days"
        icon={Eye}
        iconColor="text-cyan-500 dark:text-cyan-400"
        delay={0.1}
      >
        <ResponsiveContainer width="100%" height="100%">
          <AreaChart data={data} margin={{ top: 8, right: 12, bottom: 0, left: 0 }}>
            <defs>
              <linearGradient id="communityViewsFill" x1="0" y1="0" x2="0" y2="1">
                <stop offset="5%" stopColor="#06B6D4" stopOpacity={0.4} />
                <stop offset="95%" stopColor="#06B6D4" stopOpacity={0} />
              </linearGradient>
            </defs>
            <CartesianGrid stroke="var(--glass-border)" strokeDasharray="3 3" vertical={false} />
            <XAxis
              dataKey="dateLabel"
              tick={{ fill: "var(--glass-text-dim)", fontSize: 11 }}
              axisLine={false}
              tickLine={false}
              interval={Math.max(1, Math.floor(data.length / 6))}
            />
            <YAxis
              tick={{ fill: "var(--glass-text-dim)", fontSize: 11 }}
              axisLine={false}
              tickLine={false}
              tickFormatter={fmtCompact}
              width={44}
            />
            <Tooltip
              contentStyle={chartTooltipStyle}
              formatter={(v) => [Number(v ?? 0).toLocaleString(), "Views"]}
            />
            <Area
              type="monotone"
              dataKey="views"
              stroke="#06B6D4"
              strokeWidth={2}
              fill="url(#communityViewsFill)"
            />
          </AreaChart>
        </ResponsiveContainer>
      </ChartCard>

      <ChartCard
        title="Videos posted"
        subtitle="New member videos per day, last 90 days"
        icon={Video}
        iconColor="text-violet-500 dark:text-violet-400"
        delay={0.15}
      >
        <ResponsiveContainer width="100%" height="100%">
          <BarChart data={data} margin={{ top: 8, right: 12, bottom: 0, left: 0 }}>
            <CartesianGrid stroke="var(--glass-border)" strokeDasharray="3 3" vertical={false} />
            <XAxis
              dataKey="dateLabel"
              tick={{ fill: "var(--glass-text-dim)", fontSize: 11 }}
              axisLine={false}
              tickLine={false}
              interval={Math.max(1, Math.floor(data.length / 6))}
            />
            <YAxis
              tick={{ fill: "var(--glass-text-dim)", fontSize: 11 }}
              axisLine={false}
              tickLine={false}
              allowDecimals={false}
              width={30}
            />
            <Tooltip
              contentStyle={chartTooltipStyle}
              formatter={(v) => [Number(v ?? 0), "Videos"]}
            />
            <Bar dataKey="videos" fill="#8B5CF6" radius={[4, 4, 0, 0]} />
          </BarChart>
        </ResponsiveContainer>
      </ChartCard>
    </div>
  );
}
