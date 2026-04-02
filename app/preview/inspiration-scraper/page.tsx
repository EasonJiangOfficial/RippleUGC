"use client";

import { GlassCard } from "@/components/ui/GlassCard";
import { motion } from "framer-motion";
import {
  Instagram,
  Eye,
  Heart,
  MessageCircle,
  Play,
  RefreshCw,
  Sparkles,
  TrendingUp,
} from "lucide-react";

const TikTokIcon = ({ className }: { className?: string }) => (
  <svg className={className} viewBox="0 0 448 512" fill="currentColor">
    <path d="M448,209.91a210.06,210.06,0,0,1-122.77-39.25V349.38A162.55,162.55,0,1,1,185,188.31V278.2a74.62,74.62,0,1,0,52.23,71.18V0l88,0a121.18,121.18,0,0,0,1.86,22.17h0A122.18,122.18,0,0,0,381,102.39a121.43,121.43,0,0,0,67,20.14Z" />
  </svg>
);

function fmtCount(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
  return String(n);
}

const inspirationVideos = [
  {
    platform: "TIKTOK" as const,
    thumbnail: "https://picsum.photos/seed/ugc1/400/700",
    caption: "POV: You try the viral sunscreen everyone's been talking about and it actually lives up to the hype 😍 #skincare #spf #ugc",
    views: 1240000,
    likes: 84200,
    comments: 3200,
    time: "2 days ago",
  },
  {
    platform: "TIKTOK" as const,
    thumbnail: "https://picsum.photos/seed/ugc2/400/700",
    caption: "The protein shake that doesn't taste like chalk 🥤 honest review from a gym rat",
    views: 890000,
    likes: 62100,
    comments: 1800,
    time: "3 days ago",
  },
  {
    platform: "INSTAGRAM" as const,
    thumbnail: "https://picsum.photos/seed/ugc3/400/700",
    caption: "3 outfits with one pair of sneakers 👟 spring edition #ootd #fashion #ugc",
    views: 0,
    likes: 12400,
    comments: 890,
    time: "1 day ago",
  },
  {
    platform: "TIKTOK" as const,
    thumbnail: "https://picsum.photos/seed/ugc4/400/700",
    caption: "Testing the cheapest vs most expensive pre-workout. The results will shock you 💪",
    views: 2100000,
    likes: 134000,
    comments: 8900,
    time: "5 days ago",
  },
  {
    platform: "TIKTOK" as const,
    thumbnail: "https://picsum.photos/seed/ugc5/400/700",
    caption: "This $15 face wash cleared my skin in 2 weeks — dermatologist approved ✨",
    views: 560000,
    likes: 41200,
    comments: 2100,
    time: "4 days ago",
  },
  {
    platform: "INSTAGRAM" as const,
    thumbnail: "https://picsum.photos/seed/ugc6/400/700",
    caption: "My morning routine as a UGC creator — from filming to editing in 2 hours #contentcreator",
    views: 0,
    likes: 8900,
    comments: 420,
    time: "6 days ago",
  },
  {
    platform: "TIKTOK" as const,
    thumbnail: "https://picsum.photos/seed/ugc7/400/700",
    caption: "Amazon finds that actually changed my desk setup 🖥️ work from home essentials",
    views: 3400000,
    likes: 198000,
    comments: 12400,
    time: "1 week ago",
  },
  {
    platform: "TIKTOK" as const,
    thumbnail: "https://picsum.photos/seed/ugc8/400/700",
    caption: "Why every UGC creator needs this lighting kit — before/after comparison",
    views: 445000,
    likes: 28900,
    comments: 1600,
    time: "3 days ago",
  },
  {
    platform: "INSTAGRAM" as const,
    thumbnail: "https://picsum.photos/seed/ugc9/400/700",
    caption: "Summer skincare haul — everything under $25 💰 #skincare #haul #budget",
    views: 0,
    likes: 15600,
    comments: 720,
    time: "2 days ago",
  },
];

export default function PreviewInspirationScraper() {
  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="text-3xl font-bold text-black dark:text-white">Summer Glow Campaign</h1>
          <p className="mt-2 text-themed-muted">Inspiration videos scraped from competitor accounts.</p>
        </div>
        <div className="flex items-center gap-3">
          <button className="flex items-center gap-2 px-4 py-2 rounded-xl bg-black/5 dark:bg-white/5 border border-themed text-sm text-themed-muted hover:text-themed transition-colors">
            <RefreshCw className="h-4 w-4" />
            Refresh
          </button>
          <span className="text-xs text-themed-dim">Last updated 2h ago</span>
        </div>
      </div>

      {/* Stats bar */}
      <div className="flex items-center gap-6">
        <div className="flex items-center gap-2 text-sm text-themed-muted">
          <Sparkles className="h-4 w-4 text-blue-500" />
          <span><strong className="text-themed">9</strong> inspiration videos</span>
        </div>
        <div className="flex items-center gap-2 text-sm text-themed-muted">
          <TrendingUp className="h-4 w-4 text-emerald-500" />
          <span><strong className="text-themed">8.6M</strong> combined views</span>
        </div>
        <div className="flex items-center gap-1 ml-auto rounded-lg bg-black/5 dark:bg-white/5 border border-themed p-1">
          <button className="px-3 py-1 text-xs font-medium rounded-md text-themed-muted">ALL</button>
          <button className="px-3 py-1 text-xs font-medium rounded-md bg-blue-600 text-white flex items-center gap-1">
            <TikTokIcon className="w-3 h-3" /> TikTok
          </button>
          <button className="px-3 py-1 text-xs font-medium rounded-md text-themed-muted flex items-center gap-1">
            <Instagram className="w-3 h-3" /> Instagram
          </button>
        </div>
      </div>

      {/* Video Grid */}
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
        {inspirationVideos.map((video, i) => (
          <motion.div
            key={i}
            initial={{ opacity: 0, scale: 0.95 }}
            animate={{ opacity: 1, scale: 1 }}
            transition={{ delay: i * 0.04 }}
          >
            <div className="rounded-xl bg-black/5 dark:bg-white/5 border border-black/8 dark:border-white/8 hover:border-blue-600/30 transition-colors group cursor-pointer">
              <div className="flex gap-4 p-4">
                {/* Thumbnail */}
                <div className="shrink-0 w-16 h-28 rounded-lg overflow-hidden bg-black/10 dark:bg-white/5 relative">
                  <div className="w-full h-full bg-gradient-to-br from-blue-500/30 to-purple-500/30" />
                  <div className="absolute inset-0 flex items-center justify-center bg-black/20 opacity-0 group-hover:opacity-100 transition-opacity">
                    <div className="w-8 h-8 rounded-full bg-white/90 flex items-center justify-center shadow-lg">
                      <Play className="w-4 h-4 text-gray-900 ml-0.5" fill="currentColor" />
                    </div>
                  </div>
                </div>

                {/* Content */}
                <div className="flex-1 min-w-0">
                  <p className="text-themed text-sm leading-relaxed line-clamp-2 mb-2">{video.caption}</p>
                  <div className="flex items-center gap-3 mb-2">
                    <div className="flex items-center gap-1 text-xs text-themed-muted">
                      {video.platform === "INSTAGRAM" ? (
                        <Instagram className="w-3.5 h-3.5 text-blue-400" />
                      ) : (
                        <TikTokIcon className="w-3 h-3 text-themed-muted" />
                      )}
                      <span>{video.platform === "INSTAGRAM" ? "Instagram" : "TikTok"}</span>
                    </div>
                    <span className="text-[10px] text-themed-dim">{video.time}</span>
                  </div>
                  <div className="flex items-center gap-3 text-xs text-themed-muted">
                    {video.views > 0 && (
                      <span className="flex items-center gap-1">
                        <Eye className="w-3 h-3" />
                        {fmtCount(video.views)}
                      </span>
                    )}
                    <span className="flex items-center gap-1">
                      <Heart className="w-3 h-3" />
                      {fmtCount(video.likes)}
                    </span>
                    <span className="flex items-center gap-1">
                      <MessageCircle className="w-3 h-3" />
                      {fmtCount(video.comments)}
                    </span>
                  </div>
                </div>
              </div>
            </div>
          </motion.div>
        ))}
      </div>
    </div>
  );
}
