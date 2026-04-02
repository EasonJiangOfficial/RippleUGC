"use client";

import { GlassCard } from "@/components/ui/GlassCard";
import { motion } from "framer-motion";
import {
  AreaChart,
  Area,
  LineChart,
  Line,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ResponsiveContainer,
} from "recharts";
import {
  CalendarClock,
  CheckCircle2,
  AlertOctagon,
  Activity,
  Eye,
  DollarSign,
  TrendingUp,
  RefreshCw,
  PlusCircle,
  Folders,
  Share2,
  Instagram,
  Video as VideoIcon,
} from "lucide-react";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";

const TikTokIcon = ({ className }: { className?: string }) => (
  <svg className={className} viewBox="0 0 448 512" fill="currentColor">
    <path d="M448,209.91a210.06,210.06,0,0,1-122.77-39.25V349.38A162.55,162.55,0,1,1,185,188.31V278.2a74.62,74.62,0,1,0,52.23,71.18V0l88,0a121.18,121.18,0,0,0,1.86,22.17h0A122.18,122.18,0,0,0,381,102.39a121.43,121.43,0,0,0,67,20.14Z" />
  </svg>
);

const statCards = [
  { title: "Total Posted", value: "47", icon: CheckCircle2, color: "text-emerald-500" },
  { title: "Scheduled", value: "12", icon: CalendarClock, color: "text-blue-500" },
  { title: "Total Views", value: "284,320", icon: Eye, color: "text-blue-600" },
  { title: "Earnings", value: "$1,847", icon: DollarSign, color: "text-amber-500" },
  { title: "This Week", value: "8", icon: TrendingUp, color: "text-cyan-500" },
  { title: "Failed", value: "1", icon: AlertOctagon, color: "text-red-500" },
];

const campaignViewData = [
  { date: "Mar 3", "Summer Glow": 1200, "Fitness Fuel": 800, "Tech Review": 400 },
  { date: "Mar 8", "Summer Glow": 2400, "Fitness Fuel": 1600, "Tech Review": 900 },
  { date: "Mar 13", "Summer Glow": 3100, "Fitness Fuel": 2200, "Tech Review": 1500 },
  { date: "Mar 18", "Summer Glow": 5200, "Fitness Fuel": 3100, "Tech Review": 2800 },
  { date: "Mar 23", "Summer Glow": 7800, "Fitness Fuel": 4500, "Tech Review": 3200 },
  { date: "Mar 28", "Summer Glow": 9400, "Fitness Fuel": 5800, "Tech Review": 4100 },
  { date: "Apr 2", "Summer Glow": 12100, "Fitness Fuel": 7200, "Tech Review": 5400 },
];

const campaigns = [
  { name: "Summer Glow", color: "#2563eb" },
  { name: "Fitness Fuel", color: "#10b981" },
  { name: "Tech Review", color: "#f59e0b" },
];

const recentPosts = [
  {
    id: "1",
    description: "This sunscreen changed my morning routine forever! SPF 50 and zero white cast ✨ #skincare #ugc #spf",
    status: "PUBLISHED",
    video: { filename: "sunscreen-review-final.mp4" },
    platforms: [
      { platform: "instagram", username: "glowwitheason", views: 12400 },
      { platform: "tiktok", username: "easonugc", views: 34200 },
    ],
  },
  {
    id: "2",
    description: "3 ways to style this jacket for spring 🌸 Which look is your fave?",
    status: "SCHEDULED",
    video: { filename: "jacket-styling-v2.mp4" },
    platforms: [
      { platform: "instagram", username: "glowwitheason" },
      { platform: "tiktok", username: "easonugc" },
    ],
  },
  {
    id: "3",
    description: "Honest review of the new protein powder everyone's been talking about 💪",
    status: "PUBLISHED",
    video: { filename: "protein-review.mp4" },
    platforms: [
      { platform: "tiktok", username: "easonugc", views: 8900 },
    ],
  },
  {
    id: "4",
    description: "POV: You finally find headphones that don't fall out at the gym 🎧",
    status: "PUBLISHING",
    video: { filename: "headphone-gym-test.mp4" },
    platforms: [
      { platform: "instagram", username: "techbyeason" },
      { platform: "tiktok", username: "easonugc" },
    ],
  },
  {
    id: "5",
    description: "Morning routine with this new vitamin C serum — 2 week results inside",
    status: "PUBLISHED",
    video: { filename: "vitaminc-results.mp4" },
    platforms: [
      { platform: "instagram", username: "glowwitheason", views: 5600 },
    ],
  },
];

function fmtViews(n: number) {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
  return n.toLocaleString();
}

function FakePostCard({ post }: { post: typeof recentPosts[0] }) {
  const totalViews = post.platforms.reduce((s, t) => s + ((t as { views?: number }).views ?? 0), 0);
  return (
    <div className="flex-1 flex gap-4 p-4 rounded-xl bg-black/5 dark:bg-white/5 border border-black/8 dark:border-white/8 transition-colors">
      <div className="shrink-0 w-16 h-28 rounded-lg bg-gradient-to-br from-blue-500/20 to-purple-500/20 border border-themed flex items-center justify-center">
        <VideoIcon className="w-5 h-5 text-blue-500/70" />
      </div>
      <div className="flex-1 min-w-0">
        <div className="flex items-start justify-between gap-3 mb-3">
          <p className="text-themed text-sm leading-relaxed line-clamp-2">{post.description}</p>
          <Badge
            variant={
              post.status === "PUBLISHED" ? "success"
                : post.status === "FAILED" ? "error"
                : post.status === "PUBLISHING" ? "warning"
                : post.status === "SCHEDULED" ? "default"
                : "glass"
            }
          >
            {post.status === "PUBLISHING" && (
              <span className="inline-block w-1.5 h-1.5 rounded-full bg-amber-400 animate-pulse mr-1.5" />
            )}
            {post.status}
          </Badge>
        </div>
        <div className="flex items-center gap-4 flex-wrap">
          <div className="flex items-center gap-1.5 text-xs text-themed-dim">
            <VideoIcon className="w-3.5 h-3.5 text-blue-500/70" />
            <span className="truncate max-w-[140px]">{post.video.filename}</span>
          </div>
          {post.platforms.map((p) => (
            <div key={p.platform + p.username} className="flex items-center gap-1 text-xs text-themed-muted">
              {p.platform === "instagram" ? (
                <Instagram className="w-3.5 h-3.5 text-blue-400" />
              ) : (
                <TikTokIcon className="w-3 h-3 text-themed-muted" />
              )}
              <span>@{p.username}</span>
              {(p as { views?: number }).views != null && (
                <span className="text-themed-dim ml-1 flex items-center gap-0.5">
                  <Eye className="w-3 h-3" />{fmtViews((p as { views?: number }).views!)}
                </span>
              )}
            </div>
          ))}
          {totalViews > 0 && (
            <div className="flex items-center gap-1 text-xs text-emerald-400/80 ml-auto">
              <TrendingUp className="w-3.5 h-3.5" />
              <span>{fmtViews(totalViews)} total views</span>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

export default function PreviewHeroDashboard() {
  return (
    <div className="space-y-8">
      {/* Greeting */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="text-3xl font-bold text-black dark:text-white">Good morning, Eason</h1>
          <p className="mt-2 text-themed-muted">Here&apos;s your content performance at a glance.</p>
        </div>
        <div className="flex items-center gap-3">
          <Button variant="ghost" size="sm" className="border border-themed">
            <RefreshCw className="h-4 w-4 mr-2" />
            Refresh Views
          </Button>
          <span className="text-xs text-themed-dim">4/5 remaining</span>
        </div>
      </div>

      {/* Stat Cards */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {statCards.map((stat, i) => {
          const Icon = stat.icon;
          return (
            <motion.div
              key={stat.title}
              initial={{ opacity: 0, y: 20 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ delay: i * 0.05 }}
            >
              <GlassCard className="flex items-center gap-5 p-5">
                <div className={`rounded-xl p-3 bg-black/5 dark:bg-white/5 border border-themed ${stat.color}`}>
                  <Icon className="h-6 w-6" />
                </div>
                <div>
                  <p className="text-sm font-medium text-themed-muted">{stat.title}</p>
                  <p className="mt-0.5 text-2xl font-bold tracking-tight text-themed">{stat.value}</p>
                </div>
              </GlassCard>
            </motion.div>
          );
        })}
      </div>

      {/* Charts Row */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* Views by Platform */}
        <GlassCard>
          <div className="flex items-center gap-3 mb-6 pb-4 border-b border-themed">
            <Eye className="text-blue-600 dark:text-blue-500 h-5 w-5" />
            <h2 className="text-lg font-semibold text-themed">Views by Platform</h2>
          </div>
          <div className="flex items-center gap-8 mb-6">
            <div className="flex items-center gap-3">
              <div className="flex items-center gap-2">
                <Instagram className="h-4 w-4 text-blue-500" />
                <span className="text-sm text-themed-muted">Instagram</span>
              </div>
              <span className="text-xl font-bold text-themed">124,800</span>
            </div>
            <div className="flex items-center gap-3">
              <div className="flex items-center gap-2">
                <TikTokIcon className="h-4 w-4 text-themed" />
                <span className="text-sm text-themed-muted">TikTok</span>
              </div>
              <span className="text-xl font-bold text-themed">159,520</span>
            </div>
          </div>
          <ResponsiveContainer width="100%" height={200}>
            <AreaChart data={[
              { name: "Instagram", views: 124800 },
              { name: "TikTok", views: 159520 },
            ]}>
              <defs>
                <linearGradient id="viewGrad" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="5%" stopColor="#2563eb" stopOpacity={0.3} />
                  <stop offset="95%" stopColor="#2563eb" stopOpacity={0} />
                </linearGradient>
              </defs>
              <CartesianGrid strokeDasharray="3 3" stroke="var(--glass-border)" />
              <XAxis dataKey="name" tick={{ fill: "var(--glass-text-muted)", fontSize: 12 }} axisLine={{ stroke: "var(--glass-border)" }} />
              <YAxis tick={{ fill: "var(--glass-text-muted)", fontSize: 12 }} axisLine={{ stroke: "var(--glass-border)" }} />
              <Area type="monotone" dataKey="views" stroke="#2563eb" fill="url(#viewGrad)" strokeWidth={2} />
            </AreaChart>
          </ResponsiveContainer>
        </GlassCard>

        {/* Engagement Summary */}
        <GlassCard>
          <div className="flex items-center gap-3 mb-6 pb-4 border-b border-themed">
            <TrendingUp className="text-cyan-500 h-5 w-5" />
            <h2 className="text-lg font-semibold text-themed">Engagement Summary</h2>
          </div>
          <div className="grid grid-cols-2 gap-4">
            <div className="rounded-xl bg-black/5 dark:bg-white/5 border border-themed p-4 text-center">
              <p className="text-2xl font-bold text-themed">284,320</p>
              <p className="text-xs text-themed-dim mt-1">Total Views</p>
            </div>
            <div className="rounded-xl bg-black/5 dark:bg-white/5 border border-themed p-4 text-center">
              <p className="text-2xl font-bold text-themed">18,240</p>
              <p className="text-xs text-themed-dim mt-1">Total Likes</p>
            </div>
            <div className="rounded-xl bg-black/5 dark:bg-white/5 border border-themed p-4 text-center">
              <p className="text-2xl font-bold text-themed">2,156</p>
              <p className="text-xs text-themed-dim mt-1">Total Comments</p>
            </div>
            <div className="rounded-xl bg-black/5 dark:bg-white/5 border border-themed p-4 text-center">
              <p className="text-2xl font-bold text-themed">47</p>
              <p className="text-xs text-themed-dim mt-1">Unique Videos</p>
            </div>
          </div>
          <div className="mt-4 rounded-xl bg-gradient-to-r from-amber-500/10 to-orange-500/10 border border-amber-500/20 p-4 text-center">
            <p className="text-sm text-themed-muted">Total Earnings</p>
            <p className="text-3xl font-bold text-amber-500 mt-1">$1,847</p>
          </div>
        </GlassCard>
      </div>

      {/* Views by Campaign */}
      <GlassCard>
        <div className="flex items-center justify-between mb-6 pb-4 border-b border-themed">
          <div className="flex items-center gap-3">
            <Folders className="text-blue-500 h-5 w-5" />
            <h2 className="text-lg font-semibold text-themed">Views by Campaign</h2>
          </div>
          <div className="flex items-center gap-1 rounded-lg bg-black/5 dark:bg-white/5 border border-themed p-1">
            <button className="px-3 py-1 text-xs font-medium rounded-md text-themed-muted hover:text-themed">7d</button>
            <button className="px-3 py-1 text-xs font-medium rounded-md bg-blue-600 text-white">30d</button>
            <button className="px-3 py-1 text-xs font-medium rounded-md text-themed-muted hover:text-themed">90d</button>
          </div>
        </div>
        <ResponsiveContainer width="100%" height={250}>
          <LineChart data={campaignViewData}>
            <CartesianGrid strokeDasharray="3 3" stroke="var(--glass-border)" />
            <XAxis dataKey="date" tick={{ fill: "var(--glass-text-muted)", fontSize: 12 }} axisLine={{ stroke: "var(--glass-border)" }} />
            <YAxis tick={{ fill: "var(--glass-text-muted)", fontSize: 12 }} axisLine={{ stroke: "var(--glass-border)" }} />
            <Tooltip contentStyle={{ background: "var(--glass-bg)", border: "1px solid var(--glass-border)", borderRadius: "0.75rem", color: "var(--glass-text)" }} />
            <Line type="monotone" dataKey="Summer Glow" stroke="#2563eb" strokeWidth={2} dot={false} />
            <Line type="monotone" dataKey="Fitness Fuel" stroke="#10b981" strokeWidth={2} dot={false} />
            <Line type="monotone" dataKey="Tech Review" stroke="#f59e0b" strokeWidth={2} dot={false} />
          </LineChart>
        </ResponsiveContainer>
        <div className="flex flex-wrap items-center gap-4 mt-4 pt-4 border-t border-themed">
          {campaigns.map((c) => (
            <div key={c.name} className="flex items-center gap-2">
              <span className="inline-block h-3 w-3 rounded-full" style={{ backgroundColor: c.color }} />
              <span className="text-xs text-themed-muted">{c.name}</span>
            </div>
          ))}
        </div>
      </GlassCard>

      {/* Recent Activity */}
      <GlassCard>
        <div className="flex items-center gap-3 mb-6 pb-4 border-b border-themed">
          <Activity className="text-blue-600 dark:text-blue-500" />
          <h2 className="text-lg font-semibold text-themed">Recent Activity</h2>
        </div>
        <div className="space-y-3">
          {recentPosts.map((post) => (
            <FakePostCard key={post.id} post={post} />
          ))}
        </div>
      </GlassCard>

      {/* Quick Actions */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <GlassCard className="flex items-center gap-4 p-5">
          <div className="rounded-xl p-3 bg-blue-600/10 border border-blue-600/20 text-blue-600">
            <PlusCircle className="h-5 w-5" />
          </div>
          <div>
            <p className="font-medium text-themed">Create Post</p>
            <p className="text-xs text-themed-dim">Schedule a new post</p>
          </div>
        </GlassCard>
        <GlassCard className="flex items-center gap-4 p-5">
          <div className="rounded-xl p-3 bg-blue-500/10 border border-blue-500/20 text-blue-500">
            <Folders className="h-5 w-5" />
          </div>
          <div>
            <p className="font-medium text-themed">Campaigns</p>
            <p className="text-xs text-themed-dim">Manage your campaigns</p>
          </div>
        </GlassCard>
        <GlassCard className="flex items-center gap-4 p-5">
          <div className="rounded-xl p-3 bg-blue-500/10 border border-blue-500/20 text-blue-500">
            <Share2 className="h-5 w-5" />
          </div>
          <div>
            <p className="font-medium text-themed">Accounts</p>
            <p className="text-xs text-themed-dim">Connect social accounts</p>
          </div>
        </GlassCard>
      </div>
    </div>
  );
}
