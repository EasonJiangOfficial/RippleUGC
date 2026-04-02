"use client";

import { GlassCard } from "@/components/ui/GlassCard";
import { Button } from "@/components/ui/Button";
import { motion } from "framer-motion";
import {
  Video as VideoIcon,
  UploadCloud,
  Search,
  Clock,
  HardDrive,
  Film,
  MoreVertical,
} from "lucide-react";

const videos = [
  { name: "sunscreen-review-final.mp4", size: "42.3 MB", duration: "0:48", uploaded: "Apr 1, 2026", used: 2 },
  { name: "jacket-styling-v2.mp4", size: "38.1 MB", duration: "0:52", uploaded: "Mar 30, 2026", used: 1 },
  { name: "protein-review.mp4", size: "55.7 MB", duration: "1:12", uploaded: "Mar 28, 2026", used: 1 },
  { name: "headphone-gym-test.mp4", size: "61.2 MB", duration: "1:05", uploaded: "Mar 25, 2026", used: 1 },
  { name: "vitaminc-results.mp4", size: "44.8 MB", duration: "0:56", uploaded: "Mar 22, 2026", used: 1 },
  { name: "resistance-bands-full.mp4", size: "72.4 MB", duration: "1:28", uploaded: "Mar 20, 2026", used: 2 },
  { name: "preworkout-comparison.mp4", size: "68.9 MB", duration: "1:18", uploaded: "Mar 18, 2026", used: 1 },
  { name: "moisturizer-night.mp4", size: "35.6 MB", duration: "0:42", uploaded: "Mar 15, 2026", used: 1 },
  { name: "sneaker-unboxing.mp4", size: "48.2 MB", duration: "0:58", uploaded: "Mar 12, 2026", used: 0 },
  { name: "desk-setup-tour.mp4", size: "82.1 MB", duration: "1:45", uploaded: "Mar 10, 2026", used: 0 },
  { name: "yoga-mat-review.mp4", size: "41.3 MB", duration: "0:50", uploaded: "Mar 8, 2026", used: 0 },
  { name: "face-mask-review.mp4", size: "39.7 MB", duration: "0:44", uploaded: "Mar 5, 2026", used: 0 },
];

const gradients = [
  "from-blue-500/30 to-purple-500/30",
  "from-emerald-500/30 to-cyan-500/30",
  "from-amber-500/30 to-orange-500/30",
  "from-pink-500/30 to-rose-500/30",
  "from-indigo-500/30 to-blue-500/30",
  "from-teal-500/30 to-emerald-500/30",
];

export default function PreviewVideoLibrary() {
  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="text-3xl font-bold text-black dark:text-white">Video Library</h1>
          <p className="mt-2 text-themed-muted">All your uploaded videos in one place.</p>
        </div>
        <Button className="bg-blue-600 hover:bg-blue-700 text-white">
          <UploadCloud className="h-4 w-4 mr-2" />
          Upload Video
        </Button>
      </div>

      {/* Stats */}
      <div className="flex items-center gap-6">
        <div className="flex items-center gap-2 text-sm text-themed-muted">
          <Film className="h-4 w-4 text-blue-500" />
          <span><strong className="text-themed">12</strong> videos</span>
        </div>
        <div className="flex items-center gap-2 text-sm text-themed-muted">
          <HardDrive className="h-4 w-4 text-emerald-500" />
          <span><strong className="text-themed">600.3 MB</strong> used</span>
        </div>
        <div className="relative ml-auto">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-themed-dim" />
          <input
            type="text"
            placeholder="Search videos..."
            className="pl-9 pr-4 py-2 bg-black/5 dark:bg-white/5 border border-themed rounded-xl text-sm text-themed focus:outline-none focus:ring-2 focus:ring-blue-500 w-64"
          />
        </div>
      </div>

      {/* Video Grid */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-4">
        {videos.map((video, i) => (
          <motion.div
            key={video.name}
            initial={{ opacity: 0, scale: 0.95 }}
            animate={{ opacity: 1, scale: 1 }}
            transition={{ delay: i * 0.03 }}
          >
            <div className="rounded-xl bg-black/5 dark:bg-white/5 border border-black/8 dark:border-white/8 hover:border-blue-600/30 transition-colors group cursor-pointer overflow-hidden">
              {/* Thumbnail */}
              <div className={`w-full aspect-[9/16] bg-gradient-to-br ${gradients[i % gradients.length]} relative flex items-center justify-center`}>
                <VideoIcon className="w-10 h-10 text-white/40" />
                {/* Duration badge */}
                <div className="absolute bottom-2 right-2 bg-black/70 text-white text-[10px] font-medium px-1.5 py-0.5 rounded">
                  {video.duration}
                </div>
                {/* Hover overlay */}
                <div className="absolute inset-0 bg-black/30 opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center">
                  <div className="w-10 h-10 rounded-full bg-white/90 flex items-center justify-center shadow-lg">
                    <VideoIcon className="w-5 h-5 text-gray-900" />
                  </div>
                </div>
              </div>
              {/* Info */}
              <div className="p-3">
                <div className="flex items-start justify-between gap-1">
                  <p className="text-xs font-medium text-themed truncate">{video.name}</p>
                  <MoreVertical className="w-3.5 h-3.5 text-themed-dim shrink-0" />
                </div>
                <div className="flex items-center gap-3 mt-1.5 text-[10px] text-themed-dim">
                  <span>{video.size}</span>
                  <span className="flex items-center gap-0.5">
                    <Clock className="w-2.5 h-2.5" />
                    {video.uploaded}
                  </span>
                </div>
                {video.used > 0 && (
                  <div className="mt-1.5 text-[10px] text-blue-500">
                    Used in {video.used} post{video.used > 1 ? "s" : ""}
                  </div>
                )}
              </div>
            </div>
          </motion.div>
        ))}
      </div>
    </div>
  );
}
