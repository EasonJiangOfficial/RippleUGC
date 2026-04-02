"use client";

import { GlassCard } from "@/components/ui/GlassCard";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { motion } from "framer-motion";
import {
  CalendarClock,
  CheckCircle2,
  AlertOctagon,
  Activity,
  Eye,
  DollarSign,
  TrendingUp,
  RefreshCw,
  Video as VideoIcon,
  Instagram,
} from "lucide-react";

const TikTokIcon = ({ className }: { className?: string }) => (
  <svg className={className} viewBox="0 0 448 512" fill="currentColor">
    <path d="M448,209.91a210.06,210.06,0,0,1-122.77-39.25V349.38A162.55,162.55,0,1,1,185,188.31V278.2a74.62,74.62,0,1,0,52.23,71.18V0l88,0a121.18,121.18,0,0,0,1.86,22.17h0A122.18,122.18,0,0,0,381,102.39a121.43,121.43,0,0,0,67,20.14Z" />
  </svg>
);

function fmtViews(n: number) {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
  return n.toLocaleString();
}

const statCards = [
  { title: "Total Posted", value: "47", icon: CheckCircle2, color: "text-emerald-500" },
  { title: "Scheduled", value: "12", icon: CalendarClock, color: "text-blue-500" },
  { title: "Total Views", value: "284,320", icon: Eye, color: "text-blue-600" },
  { title: "Earnings", value: "$1,847", icon: DollarSign, color: "text-amber-500" },
  { title: "This Week", value: "8", icon: TrendingUp, color: "text-cyan-500" },
  { title: "Failed", value: "1", icon: AlertOctagon, color: "text-red-500" },
];

const recentPosts = [
  {
    description: "This sunscreen changed my morning routine forever! SPF 50 and zero white cast ✨",
    status: "PUBLISHED",
    filename: "sunscreen-review-final.mp4",
    platforms: [
      { platform: "instagram", username: "glowwitheason", views: 12400 },
      { platform: "tiktok", username: "easonugc", views: 34200 },
    ],
  },
  {
    description: "3 ways to style this jacket for spring 🌸 Which look is your fave?",
    status: "SCHEDULED",
    filename: "jacket-styling-v2.mp4",
    platforms: [
      { platform: "instagram", username: "glowwitheason" },
      { platform: "tiktok", username: "easonugc" },
    ],
  },
  {
    description: "Honest review of the new protein powder everyone's been talking about 💪",
    status: "PUBLISHED",
    filename: "protein-review.mp4",
    platforms: [
      { platform: "tiktok", username: "easonugc", views: 8900 },
    ],
  },
  {
    description: "POV: You finally find headphones that don't fall out at the gym 🎧",
    status: "PUBLISHING",
    filename: "headphone-gym-test.mp4",
    platforms: [
      { platform: "instagram", username: "techbyeason" },
      { platform: "tiktok", username: "easonugc" },
    ],
  },
];

export default function PreviewDashboardStats() {
  return (
    <div className="space-y-8">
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
            <motion.div key={stat.title} initial={{ opacity: 0, y: 20 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: i * 0.05 }}>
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

      {/* Recent Activity */}
      <GlassCard>
        <div className="flex items-center gap-3 mb-6 pb-4 border-b border-themed">
          <Activity className="text-blue-600 dark:text-blue-500" />
          <h2 className="text-lg font-semibold text-themed">Recent Activity</h2>
        </div>
        <div className="space-y-3">
          {recentPosts.map((post, i) => {
            const totalViews = post.platforms.reduce((s, t) => s + ((t as { views?: number }).views ?? 0), 0);
            return (
              <div key={i} className="flex-1 flex gap-4 p-4 rounded-xl bg-black/5 dark:bg-white/5 border border-black/8 dark:border-white/8 transition-colors">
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
                          : "default"
                      }
                    >
                      {post.status === "PUBLISHING" && <span className="inline-block w-1.5 h-1.5 rounded-full bg-amber-400 animate-pulse mr-1.5" />}
                      {post.status}
                    </Badge>
                  </div>
                  <div className="flex items-center gap-4 flex-wrap">
                    <div className="flex items-center gap-1.5 text-xs text-themed-dim">
                      <VideoIcon className="w-3.5 h-3.5 text-blue-500/70" />
                      <span className="truncate max-w-[140px]">{post.filename}</span>
                    </div>
                    {post.platforms.map((p) => (
                      <div key={p.platform + p.username} className="flex items-center gap-1 text-xs text-themed-muted">
                        {p.platform === "instagram" ? <Instagram className="w-3.5 h-3.5 text-blue-400" /> : <TikTokIcon className="w-3 h-3 text-themed-muted" />}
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
          })}
        </div>
      </GlassCard>
    </div>
  );
}
