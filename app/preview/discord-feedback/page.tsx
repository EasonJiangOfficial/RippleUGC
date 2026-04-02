"use client";

import { GlassCard } from "@/components/ui/GlassCard";
import { motion } from "framer-motion";
import {
  MessageSquare,
  CheckCircle2,
  AlertTriangle,
  Instagram,
  Bell,
  Hash,
  Settings,
} from "lucide-react";

const TikTokIcon = ({ className }: { className?: string }) => (
  <svg className={className} viewBox="0 0 448 512" fill="currentColor">
    <path d="M448,209.91a210.06,210.06,0,0,1-122.77-39.25V349.38A162.55,162.55,0,1,1,185,188.31V278.2a74.62,74.62,0,1,0,52.23,71.18V0l88,0a121.18,121.18,0,0,0,1.86,22.17h0A122.18,122.18,0,0,0,381,102.39a121.43,121.43,0,0,0,67,20.14Z" />
  </svg>
);

// Simulated Discord messages
const discordMessages = [
  {
    type: "success",
    time: "Today at 9:02 AM",
    title: "Post Published Successfully",
    description: "sunscreen-review-final.mp4",
    platforms: [
      { name: "Instagram", username: "@glowwitheason" },
      { name: "TikTok", username: "@easonugc" },
    ],
    campaign: "Summer Glow",
  },
  {
    type: "success",
    time: "Today at 8:45 AM",
    title: "Post Published Successfully",
    description: "protein-review.mp4",
    platforms: [
      { name: "TikTok", username: "@easonugc" },
    ],
    campaign: "Fitness Fuel",
  },
  {
    type: "failure",
    time: "Yesterday at 3:15 PM",
    title: "Post Failed — Retry Scheduled",
    description: "headphone-gym-test.mp4",
    error: "Instagram API timeout — automatic retry in 15 minutes",
    platforms: [
      { name: "Instagram", username: "@techbyeason" },
    ],
    campaign: "Tech Review",
  },
  {
    type: "success",
    time: "Yesterday at 12:00 PM",
    title: "Post Published Successfully",
    description: "jacket-styling-v2.mp4",
    platforms: [
      { name: "Instagram", username: "@glowwitheason" },
      { name: "TikTok", username: "@easonugc" },
    ],
    campaign: "Summer Glow",
  },
  {
    type: "success",
    time: "Yesterday at 9:00 AM",
    title: "Post Published Successfully",
    description: "resistance-bands-full.mp4",
    platforms: [
      { name: "Instagram", username: "@glowwitheason" },
      { name: "TikTok", username: "@easonfitness" },
    ],
    campaign: "Fitness Fuel",
  },
  {
    type: "milestone",
    time: "Mar 31 at 2:00 PM",
    title: "View Milestone Reached! 🎉",
    description: "pre-workout comparison video hit 30K views on TikTok",
    campaign: "Fitness Fuel",
  },
];

function DiscordBotAvatar() {
  return (
    <div className="w-10 h-10 rounded-full bg-blue-600 flex items-center justify-center text-white font-bold text-sm shrink-0">
      R
    </div>
  );
}

export default function PreviewDiscordFeedback() {
  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-3xl font-bold text-black dark:text-white">Discord Notifications</h1>
        <p className="mt-2 text-themed-muted">Real-time post status updates sent to your Discord server.</p>
      </div>

      {/* Connection Status */}
      <GlassCard>
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-4">
            <div className="w-12 h-12 rounded-xl bg-[#5865F2]/10 border border-[#5865F2]/20 flex items-center justify-center">
              <MessageSquare className="w-6 h-6 text-[#5865F2]" />
            </div>
            <div>
              <h3 className="text-sm font-semibold text-themed">Discord Connected</h3>
              <p className="text-xs text-themed-dim">Sending to <span className="text-themed-muted font-medium">#ugc-notifications</span> in <span className="text-themed-muted font-medium">Eason&apos;s Workspace</span></p>
            </div>
          </div>
          <div className="flex items-center gap-3">
            <span className="flex items-center gap-1.5 text-xs text-emerald-500">
              <span className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse" />
              Connected
            </span>
            <button className="p-2 rounded-lg bg-black/5 dark:bg-white/5 border border-themed text-themed-muted hover:text-themed transition-colors">
              <Settings className="w-4 h-4" />
            </button>
          </div>
        </div>
      </GlassCard>

      {/* Notification Settings */}
      <GlassCard>
        <h3 className="text-sm font-semibold text-themed mb-4 flex items-center gap-2">
          <Bell className="w-4 h-4 text-blue-500" />
          Notification Types
        </h3>
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          {[
            { label: "Post Published", desc: "When a scheduled post goes live", enabled: true, color: "emerald" },
            { label: "Post Failed", desc: "When a post fails to publish", enabled: true, color: "red" },
            { label: "View Milestones", desc: "When a post hits 10K, 50K, 100K views", enabled: true, color: "blue" },
          ].map((n) => (
            <div key={n.label} className="flex items-start gap-3 p-3 rounded-xl bg-black/5 dark:bg-white/5 border border-themed">
              <div className={`mt-0.5 w-8 h-5 rounded-full relative cursor-pointer ${n.enabled ? "bg-blue-600" : "bg-black/20 dark:bg-white/20"}`}>
                <div className={`absolute top-0.5 w-4 h-4 rounded-full bg-white shadow transition-transform ${n.enabled ? "translate-x-3.5" : "translate-x-0.5"}`} />
              </div>
              <div>
                <p className="text-xs font-medium text-themed">{n.label}</p>
                <p className="text-[10px] text-themed-dim">{n.desc}</p>
              </div>
            </div>
          ))}
        </div>
      </GlassCard>

      {/* Simulated Discord Channel */}
      <GlassCard className="p-0 overflow-hidden">
        {/* Channel header */}
        <div className="flex items-center gap-2 px-5 py-3 bg-[#2b2d31] border-b border-[#1e1f22]">
          <Hash className="w-5 h-5 text-[#80848e]" />
          <span className="text-white font-semibold text-sm">ugc-notifications</span>
          <span className="text-[#80848e] text-xs ml-2">RippleUGC bot notifications</span>
        </div>

        {/* Messages */}
        <div className="bg-[#313338] p-4 space-y-5 min-h-[400px]">
          {discordMessages.map((msg, i) => (
            <motion.div
              key={i}
              initial={{ opacity: 0, y: 10 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ delay: i * 0.06 }}
              className="flex gap-3"
            >
              <DiscordBotAvatar />
              <div className="flex-1">
                <div className="flex items-center gap-2 mb-1">
                  <span className="text-sm font-semibold text-blue-400">RippleUGC</span>
                  <span className="bg-blue-600 text-white text-[9px] font-bold px-1 py-0.5 rounded">BOT</span>
                  <span className="text-[11px] text-[#80848e]">{msg.time}</span>
                </div>

                {/* Embed */}
                <div className={`rounded-lg border-l-4 p-3 max-w-md ${
                  msg.type === "success"
                    ? "bg-[#2b2d31] border-emerald-500"
                    : msg.type === "failure"
                    ? "bg-[#2b2d31] border-red-500"
                    : "bg-[#2b2d31] border-blue-500"
                }`}>
                  <div className="flex items-center gap-1.5 mb-1">
                    {msg.type === "success" && <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400" />}
                    {msg.type === "failure" && <AlertTriangle className="w-3.5 h-3.5 text-red-400" />}
                    {msg.type === "milestone" && <span className="text-sm">🎉</span>}
                    <span className={`text-sm font-semibold ${
                      msg.type === "success" ? "text-emerald-400"
                        : msg.type === "failure" ? "text-red-400"
                        : "text-blue-400"
                    }`}>{msg.title}</span>
                  </div>
                  <p className="text-[13px] text-[#dbdee1] mb-2">{msg.description}</p>
                  {msg.error && (
                    <p className="text-[12px] text-red-400/80 mb-2">{msg.error}</p>
                  )}
                  {msg.platforms && (
                    <div className="flex items-center gap-3 text-[12px] text-[#80848e]">
                      {msg.platforms.map((p) => (
                        <span key={p.username} className="flex items-center gap-1">
                          {p.name === "Instagram" ? <Instagram className="w-3 h-3" /> : <TikTokIcon className="w-2.5 h-2.5" />}
                          {p.username}
                        </span>
                      ))}
                    </div>
                  )}
                  <div className="mt-2 text-[11px] text-[#80848e]">
                    Campaign: {msg.campaign}
                  </div>
                </div>
              </div>
            </motion.div>
          ))}
        </div>
      </GlassCard>
    </div>
  );
}
