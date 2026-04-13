"use client";

import { useEffect, useState, useCallback } from "react";
import { GlassCard } from "@/components/ui/GlassCard";
import { Spinner } from "@/components/ui/Spinner";
import { motion } from "framer-motion";
import { Eye, Video, Users, Instagram, BarChart3 } from "lucide-react";
import { TikTokIcon } from "@/components/ui/PlatformIcon";
import {
  AreaChart,
  Area,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ResponsiveContainer,
} from "recharts";

interface ViewEntry {
  date: string;
  views: number;
}

interface TopVideo {
  postId: string;
  creatorName: string;
  thumbnail: string;
  views: number;
  platform: string;
}

interface AnalyticsData {
  viewsOverTime: ViewEntry[];
  topVideos: TopVideo[];
  platformSplit: { instagram: number; tiktok: number };
  creatorCount: number;
  totalViews: number;
  totalVideos: number;
}

interface CampaignOption {
  id: string;
  name: string;
}

type TimeRange = "7" | "30" | "90" | "custom";

function formatCount(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
  return String(n);
}

const tooltipStyle = {
  background: "var(--surface)",
  border: "1px solid var(--glass-border)",
  borderRadius: "0.5rem",
  color: "var(--glass-text)",
  fontSize: "12px",
};

export default function BrandAnalyticsPage() {
  const [data, setData] = useState<AnalyticsData | null>(null);
  const [campaigns, setCampaigns] = useState<CampaignOption[]>([]);
  const [selectedCampaign, setSelectedCampaign] = useState("");
  const [timeRange, setTimeRange] = useState<TimeRange>("30");
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    fetch("/api/brand/campaigns")
      .then((res) => res.json())
      .then((data) => {
        if (Array.isArray(data)) {
          setCampaigns(data.map((c: { id: string; name: string }) => ({ id: c.id, name: c.name })));
        }
      })
      .catch(() => {});
  }, []);

  const fetchAnalytics = useCallback(async () => {
    setLoading(true);
    const params = new URLSearchParams();
    if (selectedCampaign) params.set("campaignId", selectedCampaign);

    const now = new Date();
    const from = new Date(now);
    from.setDate(from.getDate() - Number(timeRange));
    params.set("from", from.toISOString());
    params.set("to", now.toISOString());

    const res = await fetch(`/api/brand/analytics?${params}`);
    if (res.ok) {
      setData(await res.json());
    }
    setLoading(false);
  }, [selectedCampaign, timeRange]);

  useEffect(() => {
    fetchAnalytics();
  }, [fetchAnalytics]);

  const stats = data
    ? [
        { label: "Total Views", value: formatCount(data.totalViews), icon: Eye, color: "text-cyan-500" },
        { label: "Total Videos", value: formatCount(data.totalVideos), icon: Video, color: "text-violet-500" },
        { label: "Creators", value: String(data.creatorCount), icon: Users, color: "text-blue-500" },
      ]
    : [];

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-end sm:justify-between flex-wrap gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-themed">
            Program <span className="font-display italic text-blue-600 dark:text-blue-400">analytics</span>
          </h1>
          <p className="mt-1 text-sm text-themed-muted">
            Track views, top videos, and platform split across campaigns.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <select
            value={selectedCampaign}
            onChange={(e) => setSelectedCampaign(e.target.value)}
            className="surface-card rounded-lg px-3 py-2 text-sm text-themed focus:outline-none focus:border-blue-500/50 border border-themed"
          >
            <option value="">All Campaigns</option>
            {campaigns.map((c) => (
              <option key={c.id} value={c.id}>{c.name}</option>
            ))}
          </select>
          <select
            value={timeRange}
            onChange={(e) => setTimeRange(e.target.value as TimeRange)}
            className="surface-card rounded-lg px-3 py-2 text-sm text-themed focus:outline-none focus:border-blue-500/50 border border-themed"
          >
            <option value="7">Last 7 days</option>
            <option value="30">Last 30 days</option>
            <option value="90">Last 90 days</option>
          </select>
        </div>
      </div>

      {loading ? (
        <div className="flex justify-center py-20">
          <Spinner size="lg" />
        </div>
      ) : !data ? (
        <GlassCard>
          <div className="flex flex-col items-center justify-center py-12 text-center">
            <BarChart3 className="h-10 w-10 text-themed-dim mb-3" />
            <p className="text-sm text-themed-muted">Failed to load analytics.</p>
          </div>
        </GlassCard>
      ) : (
        <>
          {/* Compact Stat Strip */}
          <div className="surface-card p-0 overflow-hidden">
            <div className="grid grid-cols-3 divide-x divide-[var(--glass-border)]">
              {stats.map((stat, i) => {
                const Icon = stat.icon;
                return (
                  <motion.div
                    key={stat.label}
                    className="flex items-center gap-3 p-4"
                    initial={{ opacity: 0 }}
                    animate={{ opacity: 1 }}
                    transition={{ delay: i * 0.04 }}
                  >
                    <Icon className={`h-4 w-4 shrink-0 ${stat.color}`} />
                    <div className="min-w-0">
                      <p className="text-xs text-themed-dim truncate">{stat.label}</p>
                      <p className="text-lg font-semibold text-themed tabular-nums">
                        {stat.value}
                      </p>
                    </div>
                  </motion.div>
                );
              })}
            </div>
          </div>

          {/* Views over time chart */}
          <GlassCard>
            <div className="flex items-center gap-3 mb-6 pb-4 border-b border-themed">
              <BarChart3 className="h-5 w-5 text-blue-500 dark:text-blue-400" />
              <h2 className="text-base font-semibold text-themed">Views Over Time</h2>
            </div>
            {data.viewsOverTime.length === 0 ? (
              <div className="flex flex-col items-center justify-center py-10 text-center">
                <BarChart3 className="h-10 w-10 text-themed-dim mb-3" />
                <p className="text-sm text-themed-muted">No view data for this period.</p>
              </div>
            ) : (
              <ResponsiveContainer width="100%" height={280}>
                <AreaChart data={data.viewsOverTime}>
                  <defs>
                    <linearGradient id="viewsGradient" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="5%" stopColor="#3b82f6" stopOpacity={0.3} />
                      <stop offset="95%" stopColor="#3b82f6" stopOpacity={0} />
                    </linearGradient>
                  </defs>
                  <CartesianGrid strokeDasharray="3 3" stroke="var(--glass-border)" />
                  <XAxis
                    dataKey="date"
                    tick={{ fill: "var(--glass-text-dim)", fontSize: 11 }}
                    tickFormatter={(v: string) => v.slice(5)}
                    axisLine={false}
                    tickLine={false}
                  />
                  <YAxis
                    tick={{ fill: "var(--glass-text-dim)", fontSize: 11 }}
                    tickFormatter={(v: number) => formatCount(v)}
                    axisLine={false}
                    tickLine={false}
                  />
                  <Tooltip
                    contentStyle={tooltipStyle}
                    formatter={(value) => [formatCount(Number(value ?? 0)), "Views"]}
                  />
                  <Area
                    type="monotone"
                    dataKey="views"
                    stroke="#3b82f6"
                    fill="url(#viewsGradient)"
                    strokeWidth={2}
                  />
                </AreaChart>
              </ResponsiveContainer>
            )}
          </GlassCard>

          {/* Top performing videos */}
          <GlassCard>
            <div className="flex items-center gap-3 mb-6 pb-4 border-b border-themed">
              <Video className="h-5 w-5 text-emerald-500 dark:text-emerald-400" />
              <h2 className="text-base font-semibold text-themed">Top Performing Videos</h2>
            </div>
            {data.topVideos.length === 0 ? (
              <div className="flex flex-col items-center justify-center py-10 text-center">
                <Video className="h-10 w-10 text-themed-dim mb-3" />
                <p className="text-sm text-themed-muted">No published videos yet.</p>
              </div>
            ) : (
              <div className="space-y-2">
                {data.topVideos.map((video, i) => (
                  <motion.div
                    key={video.postId}
                    initial={{ opacity: 0 }}
                    animate={{ opacity: 1 }}
                    transition={{ delay: i * 0.04 }}
                    className="flex items-center gap-3 p-3 rounded-lg surface-secondary"
                  >
                    <span className="text-xs text-themed-dim w-6 text-right font-mono">
                      #{i + 1}
                    </span>
                    <div className="w-10 h-10 rounded-lg surface-card flex items-center justify-center overflow-hidden shrink-0">
                      {video.thumbnail ? (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img
                          src={video.thumbnail}
                          alt=""
                          className="w-full h-full object-cover"
                        />
                      ) : (
                        <Video className="w-4 h-4 text-themed-dim" />
                      )}
                    </div>
                    <div className="flex-1 min-w-0">
                      <p className="text-sm text-themed truncate">@{video.creatorName}</p>
                    </div>
                    <div className="flex items-center gap-1.5">
                      {video.platform === "instagram" ? (
                        <Instagram className="w-4 h-4 text-[var(--color-instagram)]" />
                      ) : (
                        <TikTokIcon className="w-4 h-4 text-themed" />
                      )}
                    </div>
                    <div className="flex items-center gap-1 text-sm text-themed-muted tabular-nums">
                      <Eye className="w-3.5 h-3.5" />
                      {formatCount(video.views)}
                    </div>
                  </motion.div>
                ))}
              </div>
            )}
          </GlassCard>

          {/* Platform split */}
          <GlassCard>
            <div className="flex items-center gap-3 mb-6 pb-4 border-b border-themed">
              <Instagram className="h-5 w-5 text-[var(--color-instagram)]" />
              <h2 className="text-base font-semibold text-themed">Platform Split</h2>
            </div>
            <div className="grid gap-6 sm:grid-cols-2">
              <PlatformBar
                label="Instagram"
                count={data.platformSplit.instagram}
                total={data.platformSplit.instagram + data.platformSplit.tiktok}
                color="var(--color-instagram)"
                icon={<Instagram className="w-4 h-4 text-[var(--color-instagram)]" />}
              />
              <PlatformBar
                label="TikTok"
                count={data.platformSplit.tiktok}
                total={data.platformSplit.instagram + data.platformSplit.tiktok}
                color="var(--color-tiktok-accent)"
                icon={<TikTokIcon className="w-4 h-4 text-themed" />}
              />
            </div>
          </GlassCard>
        </>
      )}
    </div>
  );
}

function PlatformBar({
  label,
  count,
  total,
  color,
  icon,
}: {
  label: string;
  count: number;
  total: number;
  color: string;
  icon: React.ReactNode;
}) {
  const pct = total > 0 ? Math.round((count / total) * 100) : 0;
  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2">
        {icon}
        <span className="text-sm text-themed">{label}</span>
        <span className="text-xs text-themed-dim ml-auto tabular-nums">{count} accounts ({pct}%)</span>
      </div>
      <div className="h-2 rounded-full bg-[var(--surface-secondary)] overflow-hidden">
        <motion.div
          className="h-full rounded-full origin-left"
          initial={{ scaleX: 0 }}
          animate={{ scaleX: pct / 100 }}
          transition={{ type: "spring", stiffness: 120, damping: 20, delay: 0.15 }}
          style={{ backgroundColor: color, width: "100%" }}
        />
      </div>
    </div>
  );
}
