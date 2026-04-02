"use client";

import { useState } from "react";
import { GlassCard } from "@/components/ui/GlassCard";
import { Button } from "@/components/ui/Button";
import { motion } from "framer-motion";
import {
  UploadCloud,
  CheckCircle2,
  Clock,
  Video as VideoIcon,
  Instagram,
  ChevronDown,
  Folders,
  Hash,
  MessageSquare,
  Zap,
  Calendar,
  Sparkles,
} from "lucide-react";

const TikTokIcon = ({ className }: { className?: string }) => (
  <svg className={className} viewBox="0 0 448 512" fill="currentColor">
    <path d="M448,209.91a210.06,210.06,0,0,1-122.77-39.25V349.38A162.55,162.55,0,1,1,185,188.31V278.2a74.62,74.62,0,1,0,52.23,71.18V0l88,0a121.18,121.18,0,0,0,1.86,22.17h0A122.18,122.18,0,0,0,381,102.39a121.43,121.43,0,0,0,67,20.14Z" />
  </svg>
);

const fakeAccounts = [
  { id: "1", platform: "instagram", username: "glowwitheason", checked: true },
  { id: "2", platform: "tiktok", username: "easonugc", checked: true },
  { id: "3", platform: "instagram", username: "techbyeason", checked: false },
  { id: "4", platform: "tiktok", username: "easonfitness", checked: false },
];

const quickSchedules = [
  { label: "In 1 hour", value: "" },
  { label: "In 3 hours", value: "" },
  { label: "Tomorrow 9 AM", value: "" },
  { label: "Tomorrow 6 PM", value: "" },
];

export default function PreviewScheduleForm() {
  const [selectedAccounts, setSelectedAccounts] = useState<Record<string, boolean>>({
    "1": true,
    "2": true,
    "3": false,
    "4": false,
  });

  return (
    <div className="space-y-8">
      <div>
        <h1 className="text-3xl font-bold text-black dark:text-white">Create Post</h1>
        <p className="mt-2 text-themed-muted">Schedule a video across your connected accounts.</p>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-8">
        {/* Left: Form */}
        <div className="lg:col-span-2 space-y-6">
          {/* Video Upload */}
          <GlassCard>
            <h2 className="text-lg font-semibold text-themed mb-4 flex items-center gap-2">
              <VideoIcon className="h-5 w-5 text-blue-500" />
              Video
            </h2>
            <div className="flex items-center gap-4 p-4 rounded-xl bg-emerald-500/5 border border-emerald-500/20">
              <div className="shrink-0 w-20 h-36 rounded-lg bg-gradient-to-br from-blue-500/30 to-purple-500/30 border border-themed flex items-center justify-center">
                <VideoIcon className="w-8 h-8 text-blue-500/70" />
              </div>
              <div className="flex-1">
                <div className="flex items-center gap-2 mb-1">
                  <CheckCircle2 className="h-4 w-4 text-emerald-500" />
                  <p className="text-sm font-medium text-themed">sunscreen-review-final.mp4</p>
                </div>
                <p className="text-xs text-themed-dim">42.3 MB · 0:48 · 1080×1920</p>
              </div>
            </div>
          </GlassCard>

          {/* Caption */}
          <GlassCard>
            <h2 className="text-lg font-semibold text-themed mb-4 flex items-center gap-2">
              <MessageSquare className="h-5 w-5 text-blue-500" />
              Caption
            </h2>
            <div className="relative">
              <textarea
                className="w-full h-32 bg-black/5 dark:bg-white/5 border border-themed rounded-xl p-4 text-sm text-themed resize-none focus:outline-none focus:ring-2 focus:ring-blue-500"
                defaultValue="This sunscreen changed my morning routine forever! SPF 50 and zero white cast ✨ Lightweight, no greasy feel, and it works under makeup. Seriously the best $18 I've ever spent.

#skincare #ugc #spf #sunscreen #morningroutine #glowup"
              />
              <div className="absolute bottom-3 right-3 flex items-center gap-2">
                <button className="flex items-center gap-1 px-2 py-1 rounded-lg bg-blue-600/10 text-blue-500 text-xs font-medium hover:bg-blue-600/20 transition-colors">
                  <Sparkles className="h-3 w-3" />
                  AI Rewrite
                </button>
                <span className="text-xs text-themed-dim">247/2200</span>
              </div>
            </div>
            <div className="flex items-center gap-2 mt-3">
              <Hash className="h-4 w-4 text-themed-dim" />
              <div className="flex flex-wrap gap-1.5">
                {["skincare", "ugc", "spf", "sunscreen", "morningroutine", "glowup"].map((tag) => (
                  <span key={tag} className="px-2 py-0.5 rounded-full bg-blue-600/10 text-blue-500 text-xs">#{tag}</span>
                ))}
              </div>
            </div>
          </GlassCard>

          {/* Accounts */}
          <GlassCard>
            <h2 className="text-lg font-semibold text-themed mb-4 flex items-center gap-2">
              <Zap className="h-5 w-5 text-blue-500" />
              Post to Accounts
            </h2>
            <div className="space-y-3">
              {fakeAccounts.map((acc) => (
                <label
                  key={acc.id}
                  className={`flex items-center gap-4 p-3 rounded-xl border transition-colors cursor-pointer ${
                    selectedAccounts[acc.id]
                      ? "bg-blue-600/5 border-blue-600/30"
                      : "bg-black/5 dark:bg-white/5 border-themed"
                  }`}
                >
                  <input
                    type="checkbox"
                    checked={selectedAccounts[acc.id]}
                    onChange={() =>
                      setSelectedAccounts((prev) => ({ ...prev, [acc.id]: !prev[acc.id] }))
                    }
                    className="w-4 h-4 rounded border-themed text-blue-600 focus:ring-blue-500"
                  />
                  {acc.platform === "instagram" ? (
                    <Instagram className="h-5 w-5 text-blue-400" />
                  ) : (
                    <TikTokIcon className="h-4 w-4 text-themed" />
                  )}
                  <div>
                    <p className="text-sm font-medium text-themed">@{acc.username}</p>
                    <p className="text-xs text-themed-dim capitalize">{acc.platform}</p>
                  </div>
                </label>
              ))}
            </div>
          </GlassCard>

          {/* Schedule */}
          <GlassCard>
            <h2 className="text-lg font-semibold text-themed mb-4 flex items-center gap-2">
              <Calendar className="h-5 w-5 text-blue-500" />
              Schedule
            </h2>
            <div className="flex flex-wrap gap-2 mb-4">
              {quickSchedules.map((qs) => (
                <button
                  key={qs.label}
                  className="px-3 py-1.5 rounded-lg bg-black/5 dark:bg-white/5 border border-themed text-xs text-themed-muted hover:border-blue-600/30 hover:text-themed transition-colors"
                >
                  <Clock className="inline h-3 w-3 mr-1" />
                  {qs.label}
                </button>
              ))}
            </div>
            <input
              type="datetime-local"
              defaultValue="2026-04-03T09:00"
              className="w-full bg-black/5 dark:bg-white/5 border border-themed rounded-xl p-3 text-sm text-themed focus:outline-none focus:ring-2 focus:ring-blue-500"
            />
          </GlassCard>

          {/* Submit */}
          <Button className="w-full py-4 text-base font-semibold bg-blue-600 hover:bg-blue-700 text-white rounded-xl">
            Schedule Post to 2 Accounts
          </Button>
        </div>

        {/* Right: Preview sidebar */}
        <div className="space-y-6">
          <GlassCard>
            <h3 className="text-sm font-semibold text-themed mb-4">Preview</h3>
            <div className="rounded-xl bg-black/5 dark:bg-white/5 border border-themed overflow-hidden">
              <div className="w-full aspect-[9/16] bg-gradient-to-br from-blue-500/20 to-purple-500/20 flex items-center justify-center">
                <VideoIcon className="w-12 h-12 text-blue-500/50" />
              </div>
            </div>
            <p className="mt-3 text-xs text-themed-dim leading-relaxed line-clamp-3">
              This sunscreen changed my morning routine forever! SPF 50 and zero white cast...
            </p>
          </GlassCard>

          <GlassCard>
            <h3 className="text-sm font-semibold text-themed mb-3">Campaign</h3>
            <div className="flex items-center gap-3 p-3 rounded-xl bg-black/5 dark:bg-white/5 border border-themed">
              <div className="w-3 h-3 rounded-full bg-blue-600" />
              <div>
                <p className="text-sm font-medium text-themed">Summer Glow</p>
                <p className="text-xs text-themed-dim">12 posts · 3 accounts</p>
              </div>
              <ChevronDown className="ml-auto h-4 w-4 text-themed-dim" />
            </div>
          </GlassCard>

          <GlassCard>
            <h3 className="text-sm font-semibold text-themed mb-3">Posting to</h3>
            <div className="space-y-2">
              <div className="flex items-center gap-2 text-sm text-themed">
                <Instagram className="h-4 w-4 text-blue-400" />
                @glowwitheason
              </div>
              <div className="flex items-center gap-2 text-sm text-themed">
                <TikTokIcon className="h-3.5 w-3.5 text-themed-muted" />
                @easonugc
              </div>
            </div>
          </GlassCard>
        </div>
      </div>
    </div>
  );
}
