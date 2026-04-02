"use client";

import { GlassCard } from "@/components/ui/GlassCard";
import { Button } from "@/components/ui/Button";
import { motion } from "framer-motion";
import {
  AreaChart,
  Area,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ResponsiveContainer,
} from "recharts";
import {
  DollarSign,
  TrendingUp,
  Video as VideoIcon,
  Download,
  Eye,
  Instagram,
  ArrowUpDown,
} from "lucide-react";

const TikTokIcon = ({ className }: { className?: string }) => (
  <svg className={className} viewBox="0 0 448 512" fill="currentColor">
    <path d="M448,209.91a210.06,210.06,0,0,1-122.77-39.25V349.38A162.55,162.55,0,1,1,185,188.31V278.2a74.62,74.62,0,1,0,52.23,71.18V0l88,0a121.18,121.18,0,0,0,1.86,22.17h0A122.18,122.18,0,0,0,381,102.39a121.43,121.43,0,0,0,67,20.14Z" />
  </svg>
);

const chartData = [
  { month: "Oct", base: 120, bonus: 45 },
  { month: "Nov", base: 180, bonus: 95 },
  { month: "Dec", base: 240, bonus: 130 },
  { month: "Jan", base: 200, bonus: 160 },
  { month: "Feb", base: 320, bonus: 210 },
  { month: "Mar", base: 280, bonus: 340 },
  { month: "Apr", base: 150, bonus: 120 },
];

const earningsData = [
  {
    description: "SPF 50 sunscreen review — zero white cast test",
    campaign: "Summer Glow",
    campaignColor: "#2563eb",
    date: "Apr 1, 2026",
    views: 46600,
    base: 50,
    bonus: 93.20,
    total: 143.20,
    tier: "10K+",
    platforms: [
      { platform: "instagram", username: "glowwitheason", views: 12400 },
      { platform: "tiktok", username: "easonugc", views: 34200 },
    ],
  },
  {
    description: "Protein powder honest review — taste test & macros",
    campaign: "Fitness Fuel",
    campaignColor: "#10b981",
    date: "Mar 28, 2026",
    views: 8900,
    base: 40,
    bonus: 17.80,
    total: 57.80,
    tier: "5K+",
    platforms: [
      { platform: "tiktok", username: "easonugc", views: 8900 },
    ],
  },
  {
    description: "Vitamin C serum 2-week results before/after",
    campaign: "Summer Glow",
    campaignColor: "#2563eb",
    date: "Mar 25, 2026",
    views: 5600,
    base: 50,
    bonus: 11.20,
    total: 61.20,
    tier: "5K+",
    platforms: [
      { platform: "instagram", username: "glowwitheason", views: 5600 },
    ],
  },
  {
    description: "Wireless earbuds gym test — do they actually stay in?",
    campaign: "Tech Review",
    campaignColor: "#f59e0b",
    date: "Mar 22, 2026",
    views: 22300,
    base: 35,
    bonus: 66.90,
    total: 101.90,
    tier: "10K+",
    platforms: [
      { platform: "instagram", username: "techbyeason", views: 9100 },
      { platform: "tiktok", username: "easonugc", views: 13200 },
    ],
  },
  {
    description: "Pre-workout energy drink comparison — 3 brands tested",
    campaign: "Fitness Fuel",
    campaignColor: "#10b981",
    date: "Mar 19, 2026",
    views: 31200,
    base: 40,
    bonus: 93.60,
    total: 133.60,
    tier: "10K+",
    platforms: [
      { platform: "tiktok", username: "easonugc", views: 31200 },
    ],
  },
  {
    description: "Moisturizer night routine — dry skin edition",
    campaign: "Summer Glow",
    campaignColor: "#2563eb",
    date: "Mar 15, 2026",
    views: 4200,
    base: 50,
    bonus: 0,
    total: 50.00,
    tier: "Base",
    platforms: [
      { platform: "instagram", username: "glowwitheason", views: 4200 },
    ],
  },
  {
    description: "Resistance bands full body workout — 15 min",
    campaign: "Fitness Fuel",
    campaignColor: "#10b981",
    date: "Mar 12, 2026",
    views: 18700,
    base: 40,
    bonus: 37.40,
    total: 77.40,
    tier: "10K+",
    platforms: [
      { platform: "instagram", username: "glowwitheason", views: 6200 },
      { platform: "tiktok", username: "easonfitness", views: 12500 },
    ],
  },
];

function fmtViews(n: number) {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
  return n.toLocaleString();
}

export default function PreviewEarningsDetail() {
  return (
    <div className="space-y-8">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="text-3xl font-bold text-black dark:text-white">Finances</h1>
          <p className="mt-2 text-themed-muted">Track your earnings across all campaigns and videos.</p>
        </div>
        <Button variant="ghost" size="sm" className="border border-themed">
          <Download className="h-4 w-4 mr-2" />
          Export CSV
        </Button>
      </div>

      {/* Summary Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        {[
          { label: "Total Earned", value: "$1,847.10", icon: DollarSign, color: "text-amber-500" },
          { label: "This Month", value: "$625.10", icon: TrendingUp, color: "text-emerald-500" },
          { label: "Avg per Video", value: "$39.30", icon: DollarSign, color: "text-blue-500" },
          { label: "Total Videos", value: "47", icon: VideoIcon, color: "text-cyan-500" },
        ].map((stat, i) => {
          const Icon = stat.icon;
          return (
            <motion.div key={stat.label} initial={{ opacity: 0, y: 20 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: i * 0.05 }}>
              <GlassCard className="flex items-center gap-4 p-5">
                <div className={`rounded-xl p-3 bg-black/5 dark:bg-white/5 border border-themed ${stat.color}`}>
                  <Icon className="h-5 w-5" />
                </div>
                <div>
                  <p className="text-xs font-medium text-themed-muted">{stat.label}</p>
                  <p className="text-xl font-bold text-themed">{stat.value}</p>
                </div>
              </GlassCard>
            </motion.div>
          );
        })}
      </div>

      {/* Earnings Chart */}
      <GlassCard>
        <div className="flex items-center justify-between mb-6 pb-4 border-b border-themed">
          <div className="flex items-center gap-3">
            <TrendingUp className="text-blue-500 h-5 w-5" />
            <h2 className="text-lg font-semibold text-themed">Earnings Over Time</h2>
          </div>
          <div className="flex items-center gap-1 rounded-lg bg-black/5 dark:bg-white/5 border border-themed p-1">
            <button className="px-3 py-1 text-xs font-medium rounded-md text-themed-muted">Week</button>
            <button className="px-3 py-1 text-xs font-medium rounded-md bg-blue-600 text-white">Month</button>
            <button className="px-3 py-1 text-xs font-medium rounded-md text-themed-muted">Year</button>
          </div>
        </div>
        <ResponsiveContainer width="100%" height={280}>
          <AreaChart data={chartData}>
            <defs>
              <linearGradient id="baseGrad" x1="0" y1="0" x2="0" y2="1">
                <stop offset="5%" stopColor="#2563eb" stopOpacity={0.3} />
                <stop offset="95%" stopColor="#2563eb" stopOpacity={0} />
              </linearGradient>
              <linearGradient id="bonusGrad" x1="0" y1="0" x2="0" y2="1">
                <stop offset="5%" stopColor="#f59e0b" stopOpacity={0.3} />
                <stop offset="95%" stopColor="#f59e0b" stopOpacity={0} />
              </linearGradient>
            </defs>
            <CartesianGrid strokeDasharray="3 3" stroke="var(--glass-border)" />
            <XAxis dataKey="month" tick={{ fill: "var(--glass-text-muted)", fontSize: 12 }} axisLine={{ stroke: "var(--glass-border)" }} />
            <YAxis tick={{ fill: "var(--glass-text-muted)", fontSize: 12 }} axisLine={{ stroke: "var(--glass-border)" }} tickFormatter={(v) => `$${v}`} />
            <Tooltip contentStyle={{ background: "var(--glass-bg)", border: "1px solid var(--glass-border)", borderRadius: "0.75rem", color: "var(--glass-text)" }} />
            <Area type="monotone" dataKey="base" stackId="1" stroke="#2563eb" fill="url(#baseGrad)" strokeWidth={2} />
            <Area type="monotone" dataKey="bonus" stackId="1" stroke="#f59e0b" fill="url(#bonusGrad)" strokeWidth={2} />
          </AreaChart>
        </ResponsiveContainer>
        <div className="flex items-center gap-6 mt-4 pt-4 border-t border-themed">
          <div className="flex items-center gap-2">
            <span className="inline-block h-3 w-3 rounded-full bg-blue-600" />
            <span className="text-xs text-themed-muted">Base Pay</span>
          </div>
          <div className="flex items-center gap-2">
            <span className="inline-block h-3 w-3 rounded-full bg-amber-500" />
            <span className="text-xs text-themed-muted">View Bonus</span>
          </div>
        </div>
      </GlassCard>

      {/* Earnings Table */}
      <GlassCard>
        <div className="flex items-center justify-between mb-6 pb-4 border-b border-themed">
          <h2 className="text-lg font-semibold text-themed">Video Earnings</h2>
          <div className="flex items-center gap-2">
            <select className="bg-black/5 dark:bg-white/5 border border-themed rounded-lg px-3 py-1.5 text-xs text-themed">
              <option>All Campaigns</option>
              <option>Summer Glow</option>
              <option>Fitness Fuel</option>
              <option>Tech Review</option>
            </select>
            <button className="flex items-center gap-1 px-3 py-1.5 rounded-lg bg-black/5 dark:bg-white/5 border border-themed text-xs text-themed-muted">
              <ArrowUpDown className="h-3 w-3" />
              Sort
            </button>
          </div>
        </div>

        <div className="space-y-3">
          {earningsData.map((row, i) => (
            <motion.div
              key={i}
              initial={{ opacity: 0, y: 10 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ delay: i * 0.03 }}
              className="flex items-center gap-4 p-4 rounded-xl bg-black/5 dark:bg-white/5 border border-black/8 dark:border-white/8"
            >
              <div className="shrink-0 w-12 h-20 rounded-lg bg-gradient-to-br from-blue-500/20 to-purple-500/20 border border-themed flex items-center justify-center">
                <VideoIcon className="w-4 h-4 text-blue-500/70" />
              </div>
              <div className="flex-1 min-w-0">
                <p className="text-sm text-themed line-clamp-1 mb-1">{row.description}</p>
                <div className="flex items-center gap-3 text-xs text-themed-muted">
                  <span className="flex items-center gap-1">
                    <span className="w-2 h-2 rounded-full" style={{ backgroundColor: row.campaignColor }} />
                    {row.campaign}
                  </span>
                  <span>{row.date}</span>
                  {row.platforms.map((p) => (
                    <span key={p.platform + p.username} className="flex items-center gap-1">
                      {p.platform === "instagram" ? <Instagram className="w-3 h-3 text-blue-400" /> : <TikTokIcon className="w-2.5 h-2.5" />}
                      @{p.username}
                    </span>
                  ))}
                </div>
              </div>
              <div className="shrink-0 text-right">
                <div className="flex items-center gap-1 text-xs text-themed-dim mb-1">
                  <Eye className="w-3 h-3" />
                  {fmtViews(row.views)}
                </div>
                <p className="text-lg font-bold text-themed">${row.total.toFixed(2)}</p>
                <p className="text-[10px] text-themed-dim">
                  ${row.base} base {row.bonus > 0 && `+ $${row.bonus.toFixed(2)} bonus`}
                </p>
              </div>
            </motion.div>
          ))}
        </div>
      </GlassCard>
    </div>
  );
}
