"use client";

import { useState, useEffect } from "react";
import { motion, AnimatePresence, useMotionValue, useSpring } from "framer-motion";
import {
  LayoutDashboard,
  Folders,
  CalendarDays,
  DollarSign,
  ListVideo,
  Share2,
  CheckCircle2,
  CalendarClock,
  TrendingUp,
  AlertOctagon,
  Eye,
  Heart,
  MessageCircle,
  Instagram,
  Activity,
  Plus,
  Video,
  ChevronLeft,
  ChevronRight,
  Download,
  RefreshCw,
} from "lucide-react";

/* ─── Tab config ──────────────────────────────────────────────── */
const TABS = [
  { id: "dashboard", label: "Dashboard", icon: LayoutDashboard },
  { id: "campaigns", label: "Campaigns", icon: Folders },
  { id: "planner", label: "Post Planner", icon: ListVideo },
  { id: "calendar", label: "Calendar", icon: CalendarDays },
  { id: "finances", label: "Finances", icon: DollarSign },
] as const;

type TabId = (typeof TABS)[number]["id"];

const TAB_PATHS: Record<TabId, string> = {
  dashboard: "/dashboard",
  campaigns: "/campaigns",
  planner: "/posts/create",
  calendar: "/calendar",
  finances: "/finances",
};

/* ─── Fake TikTok icon ────────────────────────────────────────── */
function TikTokIcon({ className }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 448 512" fill="currentColor">
      <path d="M448,209.91a210.06,210.06,0,0,1-122.77-39.25V349.38A162.55,162.55,0,1,1,185,188.31V278.2a74.62,74.62,0,1,0,52.23,71.18V0l88,0a121.18,121.18,0,0,0,1.86,22.17h0A122.18,122.18,0,0,0,381,102.39a121.43,121.43,0,0,0,67,20.14Z" />
    </svg>
  );
}

/* ─── Mini stat bar (sparkline-style) ─────────────────────────── */
function MiniBar({ value, max, color }: { value: number; max: number; color: string }) {
  return (
    <div className="h-1.5 rounded-full bg-gray-100 overflow-hidden">
      <div className="h-full rounded-full" style={{ width: `${(value / max) * 100}%`, backgroundColor: color }} />
    </div>
  );
}

/* ════════════════════════════════════════════════════════════════
   DEMO PANELS — each mirrors the actual page's visual structure
   ════════════════════════════════════════════════════════════════ */

function DemoDashboard() {
  const stats = [
    { label: "Posted", value: "47", icon: CheckCircle2, color: "text-emerald-500" },
    { label: "Scheduled", value: "12", icon: CalendarClock, color: "text-blue-500" },
    { label: "This Week", value: "8", icon: TrendingUp, color: "text-cyan-500" },
    { label: "Videos", value: "156", icon: Video, color: "text-violet-500" },
    { label: "Earnings", value: "$2,840", icon: DollarSign, color: "text-amber-500" },
    { label: "Failed", value: "0", icon: AlertOctagon, color: "text-gray-400" },
  ];

  return (
    <div className="space-y-3">
      {/* Greeting */}
      <div>
        <h2 className="text-sm font-bold text-gray-900">
          Good morning, <span className="font-serif italic">Eason</span>
        </h2>
        <p className="text-[10px] text-gray-500">Here&apos;s your content performance overview.</p>
      </div>

      {/* Quick actions */}
      <div className="grid grid-cols-3 gap-1.5">
        {[
          { label: "Create Post", sub: "Schedule new content", color: "bg-blue-600/10 text-blue-600", icon: Plus },
          { label: "Campaigns", sub: "Manage campaigns", color: "bg-emerald-500/10 text-emerald-600", icon: Folders },
          { label: "Accounts", sub: "Connect social accounts", color: "bg-purple-500/10 text-purple-600", icon: Share2 },
        ].map((a) => (
          <div key={a.label} className="bg-white border border-gray-100 rounded-lg p-2 flex items-center gap-1.5">
            <div className={`rounded p-1 ${a.color}`}>
              <a.icon className="h-2.5 w-2.5" />
            </div>
            <div className="min-w-0">
              <p className="text-[9px] font-medium text-gray-900 truncate">{a.label}</p>
              <p className="text-[7px] text-gray-400 truncate">{a.sub}</p>
            </div>
          </div>
        ))}
      </div>

      {/* Stat strip */}
      <div className="bg-white border border-gray-100 rounded-lg overflow-hidden">
        <div className="grid grid-cols-6 divide-x divide-gray-100">
          {stats.map((s) => {
            const Icon = s.icon;
            return (
              <div key={s.label} className="flex items-center gap-1.5 p-2">
                <Icon className={`h-2.5 w-2.5 shrink-0 ${s.color}`} />
                <div className="min-w-0">
                  <p className="text-[7px] text-gray-400 truncate">{s.label}</p>
                  <p className="text-[10px] font-semibold text-gray-900 tabular-nums">{s.value}</p>
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* Charts row */}
      <div className="grid grid-cols-5 gap-2">
        {/* Views by Campaign chart */}
        <div className="col-span-3 bg-white border border-gray-100 rounded-lg p-2.5">
          <div className="flex items-center justify-between mb-2">
            <h3 className="text-[9px] font-semibold text-gray-900">Views by Campaign</h3>
            <div className="flex gap-0.5 bg-gray-50 rounded p-0.5">
              {["7d", "30d", "90d"].map((r, i) => (
                <span key={r} className={`text-[7px] px-1.5 py-0.5 rounded ${i === 1 ? "bg-blue-600 text-white" : "text-gray-400"}`}>{r}</span>
              ))}
            </div>
          </div>
          {/* Fake chart */}
          <div className="h-20 flex items-end gap-0.5 px-1">
            {[35, 52, 48, 65, 42, 78, 55, 82, 70, 60, 90, 75].map((v, i) => (
              <div key={i} className="flex-1 flex flex-col gap-0.5 items-center">
                <div className="w-full rounded-t bg-blue-500/80" style={{ height: `${v}%` }} />
                <div className="w-full rounded-t bg-pink-400/60" style={{ height: `${v * 0.4}%` }} />
              </div>
            ))}
          </div>
          <div className="flex items-center gap-3 mt-2 pt-1.5 border-t border-gray-50">
            <div className="flex items-center gap-1"><span className="w-1.5 h-1.5 rounded-full bg-blue-500" /><span className="text-[7px] text-gray-400">Summer Skincare</span></div>
            <div className="flex items-center gap-1"><span className="w-1.5 h-1.5 rounded-full bg-pink-400" /><span className="text-[7px] text-gray-400">Morning Routine</span></div>
          </div>
        </div>

        {/* Right column: Engagement + Platform */}
        <div className="col-span-2 space-y-2">
          <div className="bg-white border border-gray-100 rounded-lg p-2.5">
            <h3 className="text-[9px] font-semibold text-gray-900 mb-2">Engagement</h3>
            <div className="grid grid-cols-2 gap-1.5">
              {[
                { icon: Eye, label: "Views", val: "24.8K", color: "text-gray-400" },
                { icon: Heart, label: "Likes", val: "1,240", color: "text-gray-400" },
                { icon: MessageCircle, label: "Comments", val: "89", color: "text-gray-400" },
                { icon: DollarSign, label: "Earnings", val: "$2,840", color: "text-amber-500" },
              ].map((e) => (
                <div key={e.label} className="bg-gray-50 rounded p-1.5">
                  <div className="flex items-center gap-1 mb-0.5">
                    <e.icon className={`h-2 w-2 ${e.color}`} />
                    <span className="text-[7px] text-gray-400">{e.label}</span>
                  </div>
                  <p className="text-[10px] font-semibold text-gray-900">{e.val}</p>
                </div>
              ))}
            </div>
          </div>
          <div className="bg-white border border-gray-100 rounded-lg p-2.5">
            <h3 className="text-[9px] font-semibold text-gray-900 mb-2">Views by Platform</h3>
            <div className="space-y-1.5">
              <div className="flex items-center justify-between text-[8px]">
                <div className="flex items-center gap-1"><Instagram className="h-2.5 w-2.5 text-pink-500" /><span className="text-gray-700">Instagram</span></div>
                <span className="font-semibold text-gray-900">18.2K</span>
              </div>
              <MiniBar value={18200} max={24800} color="#E1306C" />
              <div className="flex items-center justify-between text-[8px] mt-1">
                <div className="flex items-center gap-1"><TikTokIcon className="h-2.5 w-2.5 text-gray-900" /><span className="text-gray-700">TikTok</span></div>
                <span className="font-semibold text-gray-900">6.6K</span>
              </div>
              <MiniBar value={6600} max={24800} color="#00f2ea" />
            </div>
          </div>
        </div>
      </div>

      {/* Recent activity */}
      <div className="bg-white border border-gray-100 rounded-lg p-2.5">
        <div className="flex items-center gap-1.5 mb-2">
          <Activity className="h-2.5 w-2.5 text-gray-400" />
          <h3 className="text-[9px] font-semibold text-gray-900">Recent Activity</h3>
        </div>
        <div className="space-y-1">
          {[
            { desc: "Morning routine GRWM #skincare", status: "PUBLISHED", time: "2h ago", platform: "ig" },
            { desc: "New serum review ✨", status: "SCHEDULED", time: "Tomorrow 9:00 AM", platform: "tt" },
            { desc: "Date night outfit haul", status: "PUBLISHED", time: "5h ago", platform: "ig" },
          ].map((p) => (
            <div key={p.desc} className="flex items-center gap-2 p-1.5 rounded bg-gray-50/50">
              <div className="w-5 h-5 rounded bg-gray-200 shrink-0" />
              <div className="flex-1 min-w-0">
                <p className="text-[8px] text-gray-900 font-medium truncate">{p.desc}</p>
                <p className="text-[7px] text-gray-400">{p.time}</p>
              </div>
              <div className="flex items-center gap-1">
                {p.platform === "ig" ? <Instagram className="h-2.5 w-2.5 text-pink-500" /> : <TikTokIcon className="h-2.5 w-2.5 text-gray-900" />}
                <span className={`text-[7px] px-1 py-0.5 rounded-full font-medium ${
                  p.status === "PUBLISHED" ? "bg-emerald-50 text-emerald-600" : "bg-blue-50 text-blue-600"
                }`}>{p.status.toLowerCase()}</span>
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

function DemoCampaigns() {
  const campaigns = [
    { name: "Summer Skincare", color: "#2563eb", posts: 24, accounts: [{ platform: "ig", name: "skincare_daily" }, { platform: "tt", name: "skincare_daily" }] },
    { name: "Morning Routine", color: "#8b5cf6", posts: 18, accounts: [{ platform: "ig", name: "morningroutine" }] },
    { name: "Product Reviews", color: "#10b981", posts: 12, accounts: [{ platform: "ig", name: "beauty_reviews" }, { platform: "tt", name: "beauty_reviews" }] },
    { name: "Date Night Looks", color: "#f59e0b", posts: 8, accounts: [{ platform: "ig", name: "datenight_style" }] },
  ];

  return (
    <div className="space-y-3">
      {/* Header */}
      <div className="flex items-center justify-between">
        <div>
          <h2 className="text-sm font-bold text-gray-900">Campaigns</h2>
          <p className="text-[10px] text-gray-500">Manage your content campaigns.</p>
        </div>
        <div className="flex items-center gap-1.5">
          <button className="text-[8px] px-2 py-1 rounded-lg bg-blue-600 text-white font-medium flex items-center gap-1">
            <Plus className="h-2.5 w-2.5" /> New Campaign
          </button>
        </div>
      </div>

      {/* Chart */}
      <div className="bg-white border border-gray-100 rounded-lg p-2.5">
        <div className="flex items-center justify-between mb-2">
          <h3 className="text-[9px] font-semibold text-gray-900">Posts Over Time</h3>
          <div className="flex gap-0.5 bg-gray-50 rounded p-0.5">
            {["7d", "30d", "90d"].map((r, i) => (
              <span key={r} className={`text-[7px] px-1.5 py-0.5 rounded ${i === 1 ? "bg-blue-600 text-white" : "text-gray-400"}`}>{r}</span>
            ))}
          </div>
        </div>
        <div className="h-14 flex items-end gap-0.5 px-1">
          {[20, 35, 28, 45, 32, 55, 40, 62, 50, 42, 68, 52].map((v, i) => (
            <div key={i} className="flex-1 flex flex-col gap-px items-center">
              <div className="w-full rounded-t bg-blue-400/60" style={{ height: `${v}%` }} />
              <div className="w-full rounded-t bg-purple-400/40" style={{ height: `${v * 0.3}%` }} />
            </div>
          ))}
        </div>
      </div>

      {/* Campaign cards grid */}
      <div className="grid grid-cols-2 gap-2">
        {campaigns.map((c) => (
          <div key={c.name} className="bg-white border border-gray-100 rounded-lg p-2.5 hover:border-gray-200 transition-colors cursor-pointer">
            <div className="w-full h-0.5 rounded-full mb-2.5 opacity-80" style={{ backgroundColor: c.color }} />
            <div className="flex items-start justify-between mb-1.5">
              <h3 className="text-[10px] font-bold text-gray-900">{c.name}</h3>
              <div className="w-2 h-2 rounded-full shrink-0" style={{ backgroundColor: c.color }} />
            </div>
            <div className="flex items-center gap-1 text-[8px] text-gray-500 mb-2">
              <CalendarClock className="w-2.5 h-2.5 text-blue-400" />
              <span>{c.posts} scheduled posts</span>
            </div>
            <div className="flex flex-wrap gap-1">
              {c.accounts.map((a) => (
                <div key={a.name} className="flex items-center gap-1 bg-gray-50 rounded-full px-1.5 py-0.5 text-[7px] text-gray-500">
                  {a.platform === "ig" ? <Instagram className="w-2 h-2 text-pink-500" /> : <TikTokIcon className="w-2 h-2 text-gray-900" />}
                  @{a.name}
                </div>
              ))}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

function DemoPostPlanner() {
  const videos = [
    { name: "Morning_Routine.mp4", size: "24.3 MB", campaign: "Morning Routine" },
    { name: "Serum_Review.mp4", size: "18.7 MB", campaign: "Summer Skincare" },
    { name: "GRWM_Date.mp4", size: "31.2 MB", campaign: "Date Night Looks" },
  ];

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between">
        <div>
          <h2 className="text-sm font-bold text-gray-900">Post Planner</h2>
          <p className="text-[10px] text-gray-500">Upload videos and schedule posts.</p>
        </div>
      </div>

      {/* Campaign selector */}
      <div className="bg-white border border-gray-100 rounded-lg p-2.5">
        <h3 className="text-[9px] font-semibold text-gray-900 mb-2">Campaign</h3>
        <div className="flex items-center gap-2 p-1.5 bg-gray-50 rounded-lg">
          <div className="w-2 h-2 rounded-full bg-blue-600" />
          <span className="text-[9px] text-gray-900 font-medium">Summer Skincare</span>
        </div>
      </div>

      {/* Upload zone */}
      <div className="border-2 border-dashed border-gray-200 rounded-lg p-4 text-center bg-gray-50/50">
        <Video className="h-4 w-4 text-gray-300 mx-auto mb-1" />
        <p className="text-[9px] text-gray-500 font-medium">Drag videos here or click to upload</p>
        <p className="text-[7px] text-gray-400">MP4, MOV, WebM — up to 500 MB</p>
      </div>

      {/* Video queue */}
      <div className="bg-white border border-gray-100 rounded-lg p-2.5">
        <h3 className="text-[9px] font-semibold text-gray-900 mb-2">Upload Queue</h3>
        <div className="space-y-1.5">
          {videos.map((v, i) => (
            <div key={v.name} className="flex items-center gap-2 p-1.5 rounded-lg bg-gray-50">
              <div className="w-8 h-6 rounded bg-gray-200 shrink-0 flex items-center justify-center">
                <Video className="h-2.5 w-2.5 text-gray-400" />
              </div>
              <div className="flex-1 min-w-0">
                <p className="text-[8px] text-gray-900 font-medium truncate">{v.name}</p>
                <p className="text-[7px] text-gray-400">{v.size} · {v.campaign}</p>
              </div>
              {i === 0 ? (
                <CheckCircle2 className="h-3 w-3 text-emerald-500 shrink-0" />
              ) : (
                <div className="h-3 w-3 rounded-full border-2 border-blue-400 border-t-transparent animate-spin shrink-0" />
              )}
            </div>
          ))}
        </div>
      </div>

      {/* Schedule settings */}
      <div className="bg-white border border-gray-100 rounded-lg p-2.5">
        <h3 className="text-[9px] font-semibold text-gray-900 mb-2">Schedule Settings</h3>
        <div className="grid grid-cols-2 gap-1.5">
          <div className="bg-gray-50 rounded-lg p-1.5">
            <p className="text-[7px] text-gray-400 mb-0.5">Accounts</p>
            <div className="flex gap-1">
              <Instagram className="h-2.5 w-2.5 text-pink-500" />
              <TikTokIcon className="h-2.5 w-2.5 text-gray-900" />
            </div>
          </div>
          <div className="bg-gray-50 rounded-lg p-1.5">
            <p className="text-[7px] text-gray-400 mb-0.5">Time</p>
            <p className="text-[8px] text-gray-900 font-medium">9:00 AM daily</p>
          </div>
        </div>
      </div>
    </div>
  );
}

function DemoCalendar() {
  const days = Array.from({ length: 35 }, (_, i) => {
    const dayNum = i - 2; // start from previous month
    return dayNum >= 1 && dayNum <= 30 ? dayNum : null;
  });

  const postsOnDay: Record<number, { color: string; platform: string }[]> = {
    3: [{ color: "#E1306C", platform: "ig" }],
    5: [{ color: "#E1306C", platform: "ig" }, { color: "#010101", platform: "tt" }],
    8: [{ color: "#010101", platform: "tt" }],
    10: [{ color: "#E1306C", platform: "ig" }],
    12: [{ color: "#E1306C", platform: "ig" }, { color: "#010101", platform: "tt" }],
    15: [{ color: "#E1306C", platform: "ig" }],
    17: [{ color: "#010101", platform: "tt" }],
    19: [{ color: "#E1306C", platform: "ig" }, { color: "#010101", platform: "tt" }],
    22: [{ color: "#E1306C", platform: "ig" }],
    24: [{ color: "#E1306C", platform: "ig" }],
    26: [{ color: "#010101", platform: "tt" }],
    28: [{ color: "#E1306C", platform: "ig" }, { color: "#010101", platform: "tt" }],
  };

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between">
        <div>
          <h2 className="text-sm font-bold text-gray-900">Calendar</h2>
          <p className="text-[10px] text-gray-500">View and manage your posting schedule.</p>
        </div>
        <div className="flex gap-1">
          {["Month", "Week", "Day"].map((v, i) => (
            <span key={v} className={`text-[7px] px-1.5 py-0.5 rounded ${i === 0 ? "bg-blue-600 text-white" : "bg-gray-50 text-gray-400"}`}>{v}</span>
          ))}
        </div>
      </div>

      <div className="bg-white border border-gray-100 rounded-lg p-2.5">
        {/* Month header */}
        <div className="flex items-center justify-between mb-2">
          <ChevronLeft className="h-3 w-3 text-gray-400 cursor-pointer" />
          <h3 className="text-[10px] font-semibold text-gray-900">April 2026</h3>
          <ChevronRight className="h-3 w-3 text-gray-400 cursor-pointer" />
        </div>

        {/* Day headers */}
        <div className="grid grid-cols-7 mb-1">
          {["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].map((d) => (
            <div key={d} className="text-[7px] text-gray-400 text-center font-medium py-0.5">{d}</div>
          ))}
        </div>

        {/* Calendar grid */}
        <div className="grid grid-cols-7 gap-px">
          {days.map((d, i) => (
            <div
              key={i}
              className={`aspect-square rounded p-0.5 text-[7px] flex flex-col items-center ${
                d === 5 ? "bg-blue-50 ring-1 ring-blue-200" : d ? "hover:bg-gray-50" : ""
              }`}
            >
              {d && (
                <>
                  <span className={`${d === 5 ? "text-blue-600 font-bold" : "text-gray-700"}`}>{d}</span>
                  {postsOnDay[d] && (
                    <div className="flex gap-px mt-auto">
                      {postsOnDay[d].map((p, pi) => (
                        <span key={pi} className="w-1 h-1 rounded-full" style={{ backgroundColor: p.color }} />
                      ))}
                    </div>
                  )}
                </>
              )}
            </div>
          ))}
        </div>
      </div>

      {/* Upcoming posts */}
      <div className="bg-white border border-gray-100 rounded-lg p-2.5">
        <h3 className="text-[9px] font-semibold text-gray-900 mb-2">Upcoming Posts</h3>
        <div className="space-y-1">
          {[
            { date: "Apr 5, 9:00 AM", desc: "Morning routine GRWM", platform: "ig" },
            { date: "Apr 5, 12:00 PM", desc: "Serum review ✨", platform: "tt" },
            { date: "Apr 7, 9:00 AM", desc: "Date night outfit haul", platform: "ig" },
          ].map((p) => (
            <div key={p.desc} className="flex items-center gap-2 p-1 rounded bg-gray-50/50">
              <div className="w-4 h-4 rounded bg-gray-200 shrink-0" />
              <div className="flex-1 min-w-0">
                <p className="text-[8px] text-gray-900 font-medium truncate">{p.desc}</p>
                <p className="text-[7px] text-gray-400">{p.date}</p>
              </div>
              {p.platform === "ig" ? <Instagram className="h-2.5 w-2.5 text-pink-500" /> : <TikTokIcon className="h-2.5 w-2.5 text-gray-900" />}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

function DemoFinances() {
  const stats = [
    { label: "Total Earned", value: "$2,840.00", icon: DollarSign, color: "text-emerald-400" },
    { label: "This Month", value: "$680.00", icon: CalendarDays, color: "text-blue-500" },
    { label: "Avg per Video", value: "$18.20", icon: TrendingUp, color: "text-blue-400" },
    { label: "Total Videos", value: "156", icon: Video, color: "text-blue-400" },
  ];

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between">
        <div>
          <h2 className="text-sm font-bold text-gray-900">Finances</h2>
          <p className="text-[10px] text-gray-500">Track your earnings across campaigns.</p>
        </div>
        <div className="flex gap-1">
          <button className="text-[7px] px-1.5 py-0.5 rounded bg-gray-50 text-gray-500 flex items-center gap-0.5"><RefreshCw className="h-2 w-2" /> Refresh</button>
          <button className="text-[7px] px-1.5 py-0.5 rounded bg-gray-50 text-gray-500 flex items-center gap-0.5"><Download className="h-2 w-2" /> Export</button>
        </div>
      </div>

      {/* Summary cards */}
      <div className="grid grid-cols-4 gap-1.5">
        {stats.map((s) => (
          <div key={s.label} className="bg-white border border-gray-100 rounded-lg p-2">
            <div className="flex items-center gap-1.5 mb-1.5">
              <div className={`p-1 rounded bg-gray-50 ${s.color}`}>
                <s.icon className="w-2 h-2" />
              </div>
              <span className="text-[7px] text-gray-400">{s.label}</span>
            </div>
            <p className="text-[11px] font-bold text-gray-900">{s.value}</p>
          </div>
        ))}
      </div>

      {/* Earnings chart */}
      <div className="bg-white border border-gray-100 rounded-lg p-2.5">
        <h3 className="text-[9px] font-semibold text-gray-900 mb-2">Earnings Over Time</h3>
        <div className="h-16 flex items-end gap-1 px-1">
          {[120, 180, 150, 220, 190, 280, 240, 320].map((v, i) => (
            <div key={i} className="flex-1 relative">
              <div className="w-full rounded-t" style={{ height: `${(v / 320) * 100}%`, background: "linear-gradient(to top, rgba(52,211,153,0.1), rgba(52,211,153,0.4))" }} />
              <div className="absolute top-0 left-0 right-0 h-0.5 rounded bg-emerald-400" style={{ top: `${100 - (v / 320) * 100}%` }} />
            </div>
          ))}
        </div>
      </div>

      {/* Earnings table */}
      <div className="bg-white border border-gray-100 rounded-lg p-2.5">
        <div className="flex items-center justify-between mb-2">
          <h3 className="text-[9px] font-semibold text-gray-900">Recent Earnings</h3>
          <div className="flex gap-1">
            <span className="text-[7px] px-1.5 py-0.5 rounded bg-blue-600 text-white">All Time</span>
            <span className="text-[7px] px-1.5 py-0.5 rounded bg-gray-50 text-gray-400">Most Recent</span>
          </div>
        </div>
        <div className="space-y-1">
          {[
            { desc: "Morning routine GRWM #skincare", campaign: "Summer Skincare", views: "4.2K", earned: "$32.00" },
            { desc: "New serum review ✨", campaign: "Summer Skincare", views: "2.8K", earned: "$24.50" },
            { desc: "Date night outfit haul", campaign: "Date Night", views: "6.1K", earned: "$45.00" },
            { desc: "Product comparison video", campaign: "Product Reviews", views: "1.9K", earned: "$18.00" },
          ].map((e) => (
            <div key={e.desc} className="flex items-center gap-2 p-1.5 rounded bg-gray-50/50">
              <div className="w-5 h-5 rounded bg-gray-200 shrink-0" />
              <div className="flex-1 min-w-0">
                <p className="text-[8px] text-gray-900 font-medium truncate">{e.desc}</p>
                <p className="text-[7px] text-gray-400">{e.campaign}</p>
              </div>
              <div className="text-right shrink-0">
                <p className="text-[8px] font-semibold text-emerald-600">{e.earned}</p>
                <p className="text-[7px] text-gray-400">{e.views} views</p>
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

/* ════════════════════════════════════════════════════════════════
   MAIN INTERACTIVE DEMO
   ════════════════════════════════════════════════════════════════ */

const SPRING_CONFIG = { stiffness: 150, damping: 20, mass: 0.5 };
const ZOOM_SPRING = { stiffness: 120, damping: 22, mass: 0.6 };

interface InteractiveDemoProps {
  mouseX?: number;
  mouseY?: number;
  onHoverChange?: (hovered: boolean) => void;
}

export function InteractiveDemo({ mouseX = 0, mouseY = 0, onHoverChange }: InteractiveDemoProps) {
  const [activeTab, setActiveTab] = useState<TabId>("dashboard");
  const [hovered, setHovered] = useState(false);

  const rotateX = useSpring(useMotionValue(0), SPRING_CONFIG);
  const rotateY = useSpring(useMotionValue(0), SPRING_CONFIG);
  const scale = useSpring(useMotionValue(1), ZOOM_SPRING);

  useEffect(() => {
    // Disable 3D tilt when zoomed in so it stays readable
    rotateX.set(hovered ? 0 : mouseY * -4);
    rotateY.set(hovered ? 0 : mouseX * 4);
  }, [mouseX, mouseY, rotateX, rotateY, hovered]);

  useEffect(() => {
    scale.set(hovered ? 1.35 : 1);
    onHoverChange?.(hovered);
  }, [hovered, scale, onHoverChange]);

  const panels: Record<TabId, React.ReactNode> = {
    dashboard: <DemoDashboard />,
    campaigns: <DemoCampaigns />,
    planner: <DemoPostPlanner />,
    calendar: <DemoCalendar />,
    finances: <DemoFinances />,
  };

  return (
    <motion.div
      className="relative z-30 mt-8 md:mt-12 w-full max-w-4xl mx-auto"
      style={{ perspective: 1200 }}
      initial={{ opacity: 0, y: 60 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.8, delay: 0.5, ease: [0.25, 0.4, 0.25, 1] }}
    >
      <motion.div
        style={{ rotateX, rotateY, scale, transformStyle: "preserve-3d", transformOrigin: "top center" }}
        onHoverStart={() => setHovered(true)}
        onHoverEnd={() => setHovered(false)}
        className="relative z-30"
      >
      {/* Reflection/glow under the browser */}
      <div
        className="absolute -bottom-8 left-[10%] right-[10%] h-32 rounded-full blur-3xl opacity-20"
        style={{ background: "linear-gradient(90deg, #3b82f6, #8b5cf6, #ec4899)" }}
      />
      {/* Browser chrome */}
      <div className="relative z-10 rounded-xl md:rounded-2xl border border-gray-200 shadow-2xl shadow-gray-400/30 overflow-hidden bg-gray-50">
        {/* Title bar */}
        <div className="flex items-center gap-1.5 md:gap-2 px-2.5 md:px-4 py-1.5 md:py-2.5 bg-gray-100/80 border-b border-gray-200">
          <div className="flex gap-1 md:gap-1.5">
            <span className="w-2 h-2 md:w-3 md:h-3 rounded-full bg-red-400" />
            <span className="w-2 h-2 md:w-3 md:h-3 rounded-full bg-yellow-400" />
            <span className="w-2 h-2 md:w-3 md:h-3 rounded-full bg-green-400" />
          </div>
          <div className="flex-1 mx-4 md:mx-8">
            <div className="bg-white rounded-md px-2 md:px-3 py-0.5 md:py-1 text-[9px] md:text-xs text-gray-400 text-center border border-gray-200 max-w-xs mx-auto">
              rippleugc.com{TAB_PATHS[activeTab]}
            </div>
          </div>
        </div>

        {/* App layout: sidebar + content */}
        <div className="flex h-[320px] md:h-[560px]">
          {/* Mini sidebar — icons only on mobile, full on md+ */}
          <div className="w-10 md:w-[140px] shrink-0 bg-white border-r border-gray-100 flex flex-col py-2 md:py-3 px-1 md:px-2">
            {/* Logo */}
            <div className="px-1 md:px-2 mb-3 md:mb-4 flex justify-center md:justify-start">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src="/Full-black-transparent.png" alt="RippleUGC logo" className="hidden md:block h-5" />
              <div className="md:hidden w-5 h-5 rounded-lg bg-blue-600 flex items-center justify-center">
                <span className="text-white text-[8px] font-bold">R</span>
              </div>
            </div>

            {/* Nav items */}
            <nav className="flex-1 space-y-0.5">
              {TABS.map((tab) => {
                const Icon = tab.icon;
                const isActive = activeTab === tab.id;
                return (
                  <button
                    key={tab.id}
                    onClick={() => setActiveTab(tab.id)}
                    className={`w-full flex items-center justify-center md:justify-start gap-2 px-1.5 md:px-2 py-1.5 rounded-lg text-left transition-colors ${
                      isActive
                        ? "bg-blue-50 text-blue-600"
                        : "text-gray-500 hover:text-gray-700 hover:bg-gray-50"
                    }`}
                  >
                    <Icon className={`h-3 w-3 shrink-0 ${isActive ? "text-blue-600" : "text-gray-400"}`} />
                    <span className={`hidden md:inline text-[10px] ${isActive ? "font-semibold" : "font-medium"}`}>{tab.label}</span>
                  </button>
                );
              })}
            </nav>

            {/* Bottom user */}
            <div className="mt-auto border-t border-gray-100 pt-2 px-0.5 md:px-2 flex justify-center md:justify-start">
              <div className="flex items-center gap-1.5">
                <div className="w-5 h-5 rounded-full bg-gradient-to-br from-blue-500 to-purple-500 flex items-center justify-center shrink-0">
                  <span className="text-white text-[7px] font-bold">E</span>
                </div>
                <div className="hidden md:block min-w-0">
                  <p className="text-[8px] font-medium text-gray-900 truncate">Eason</p>
                  <p className="text-[7px] text-gray-400 truncate">Pro Plan</p>
                </div>
              </div>
            </div>
          </div>

          {/* Main content area */}
          <div className="flex-1 overflow-y-auto p-4 bg-[#f7f7f8]">
            <AnimatePresence mode="wait">
              <motion.div
                key={activeTab}
                initial={{ opacity: 0, y: 8 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -8 }}
                transition={{ duration: 0.2, ease: "easeOut" }}
              >
                {panels[activeTab]}
              </motion.div>
            </AnimatePresence>
          </div>
        </div>
      </div>
      </motion.div>
    </motion.div>
  );
}
