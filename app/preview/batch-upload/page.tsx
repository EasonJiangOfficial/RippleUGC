"use client";

import { GlassCard } from "@/components/ui/GlassCard";
import { Button } from "@/components/ui/Button";
import { motion } from "framer-motion";
import {
  FolderOpen,
  Video as VideoIcon,
  Clock,
  CheckCircle2,
  Instagram,
  Link,
  Calendar,
  Zap,
} from "lucide-react";

const TikTokIcon = ({ className }: { className?: string }) => (
  <svg className={className} viewBox="0 0 448 512" fill="currentColor">
    <path d="M448,209.91a210.06,210.06,0,0,1-122.77-39.25V349.38A162.55,162.55,0,1,1,185,188.31V278.2a74.62,74.62,0,1,0,52.23,71.18V0l88,0a121.18,121.18,0,0,0,1.86,22.17h0A122.18,122.18,0,0,0,381,102.39a121.43,121.43,0,0,0,67,20.14Z" />
  </svg>
);

const scannedVideos = [
  { name: "spring-haul-pt1.mp4", size: "48.2 MB", duration: "0:58", time: "Apr 3, 9:00 AM", checked: true },
  { name: "spring-haul-pt2.mp4", size: "52.1 MB", duration: "1:02", time: "Apr 3, 12:00 PM", checked: true },
  { name: "makeup-tutorial.mp4", size: "65.8 MB", duration: "1:24", time: "Apr 3, 3:00 PM", checked: true },
  { name: "gym-routine-monday.mp4", size: "71.3 MB", duration: "1:32", time: "Apr 4, 9:00 AM", checked: true },
  { name: "protein-shake-recipe.mp4", size: "34.6 MB", duration: "0:42", time: "Apr 4, 12:00 PM", checked: true },
  { name: "desk-organization.mp4", size: "58.9 MB", duration: "1:08", time: "Apr 4, 3:00 PM", checked: false },
  { name: "skincare-night-routine.mp4", size: "44.2 MB", duration: "0:54", time: "Apr 5, 9:00 AM", checked: false },
  { name: "sneaker-review-nike.mp4", size: "39.7 MB", duration: "0:48", time: "Apr 5, 12:00 PM", checked: false },
];

const gradients = [
  "from-blue-500/30 to-purple-500/30",
  "from-emerald-500/30 to-cyan-500/30",
  "from-amber-500/30 to-orange-500/30",
  "from-pink-500/30 to-rose-500/30",
];

export default function PreviewBatchUpload() {
  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-3xl font-bold text-black dark:text-white">Batch Upload</h1>
        <p className="mt-2 text-themed-muted">Import videos from Google Drive and schedule in bulk.</p>
      </div>

      {/* Drive Link Input */}
      <GlassCard>
        <h2 className="text-lg font-semibold text-themed mb-4 flex items-center gap-2">
          <FolderOpen className="h-5 w-5 text-blue-500" />
          Google Drive Folder
        </h2>
        <div className="flex gap-3">
          <div className="flex-1 relative">
            <Link className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-themed-dim" />
            <input
              type="text"
              defaultValue="https://drive.google.com/drive/folders/1a2b3c4d5e6f7g8h9i0j"
              className="w-full pl-9 pr-4 py-3 bg-black/5 dark:bg-white/5 border border-themed rounded-xl text-sm text-themed focus:outline-none focus:ring-2 focus:ring-blue-500"
            />
          </div>
          <Button className="bg-blue-600 hover:bg-blue-700 text-white px-6">
            Scan Folder
          </Button>
        </div>
        <div className="flex items-center gap-2 mt-3 text-xs text-emerald-500">
          <CheckCircle2 className="h-3.5 w-3.5" />
          Found 8 videos in folder &quot;UGC April Batch&quot;
        </div>
      </GlassCard>

      {/* Schedule Settings */}
      <GlassCard>
        <h2 className="text-lg font-semibold text-themed mb-4 flex items-center gap-2">
          <Calendar className="h-5 w-5 text-blue-500" />
          Schedule Settings
        </h2>
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
          <div>
            <label className="block text-xs font-medium text-themed-muted mb-1.5">Start Date & Time</label>
            <input
              type="datetime-local"
              defaultValue="2026-04-03T09:00"
              className="w-full bg-black/5 dark:bg-white/5 border border-themed rounded-xl p-3 text-sm text-themed focus:outline-none focus:ring-2 focus:ring-blue-500"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-themed-muted mb-1.5">Spacing</label>
            <select className="w-full bg-black/5 dark:bg-white/5 border border-themed rounded-xl p-3 text-sm text-themed focus:outline-none focus:ring-2 focus:ring-blue-500">
              <option>Every 3 hours</option>
              <option>Every 6 hours</option>
              <option>Every 12 hours</option>
              <option>Once per day</option>
            </select>
          </div>
          <div>
            <label className="block text-xs font-medium text-themed-muted mb-1.5">Post to</label>
            <div className="flex items-center gap-2 p-3 bg-black/5 dark:bg-white/5 border border-themed rounded-xl">
              <Instagram className="h-4 w-4 text-blue-400" />
              <span className="text-sm text-themed">@glowwitheason</span>
              <span className="text-themed-dim mx-1">+</span>
              <TikTokIcon className="h-3.5 w-3.5 text-themed-muted" />
              <span className="text-sm text-themed">@easonugc</span>
            </div>
          </div>
        </div>
      </GlassCard>

      {/* Scanned Videos */}
      <GlassCard>
        <div className="flex items-center justify-between mb-4">
          <h2 className="text-lg font-semibold text-themed flex items-center gap-2">
            <Zap className="h-5 w-5 text-blue-500" />
            Scanned Videos
          </h2>
          <span className="text-xs text-themed-dim">5 of 8 selected</span>
        </div>

        <div className="space-y-2">
          {scannedVideos.map((video, i) => (
            <motion.div
              key={video.name}
              initial={{ opacity: 0, x: -10 }}
              animate={{ opacity: 1, x: 0 }}
              transition={{ delay: i * 0.04 }}
              className={`flex items-center gap-4 p-3 rounded-xl border transition-colors ${
                video.checked
                  ? "bg-blue-600/5 border-blue-600/20"
                  : "bg-black/5 dark:bg-white/5 border-themed"
              }`}
            >
              <input
                type="checkbox"
                defaultChecked={video.checked}
                className="w-4 h-4 rounded border-themed text-blue-600 focus:ring-blue-500"
              />
              <div className={`shrink-0 w-10 h-16 rounded-lg bg-gradient-to-br ${gradients[i % gradients.length]} flex items-center justify-center`}>
                <VideoIcon className="w-4 h-4 text-white/50" />
              </div>
              <div className="flex-1 min-w-0">
                <p className="text-sm font-medium text-themed truncate">{video.name}</p>
                <p className="text-xs text-themed-dim">{video.size} · {video.duration}</p>
              </div>
              <div className="shrink-0 text-right">
                <div className="flex items-center gap-1 text-xs text-themed-muted">
                  <Clock className="w-3 h-3" />
                  {video.time}
                </div>
                {video.checked && (
                  <div className="flex items-center gap-1 mt-1">
                    <Instagram className="w-3 h-3 text-blue-400" />
                    <TikTokIcon className="w-2.5 h-2.5 text-themed-muted" />
                  </div>
                )}
              </div>
            </motion.div>
          ))}
        </div>

        <Button className="w-full mt-4 py-3 bg-blue-600 hover:bg-blue-700 text-white font-semibold rounded-xl">
          Schedule 5 Videos
        </Button>
      </GlassCard>
    </div>
  );
}
