"use client";

import { useState, useEffect, useRef, useCallback } from "react";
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
  { id: "planner", label: "Auto Poster", icon: ListVideo },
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

/* ─── Mini progress bar ───────────────────────────────────────── */
function MiniBar({ value, max, color }: { value: number; max: number; color: string }) {
  return (
    <div className="h-1.5 rounded-full bg-[var(--surface-secondary)] overflow-hidden">
      <div className="h-full rounded-full" style={{ width: `${(value / max) * 100}%`, backgroundColor: color }} />
    </div>
  );
}

/* ─── Mini area chart (SVG) ───────────────────────────────────── */
function MiniAreaChart({ data, color, gradientId, height = 64 }: { data: number[]; color: string; gradientId: string; height?: number }) {
  const max = Math.max(...data);
  const w = 200;
  const points = data.map((v, i) => ({
    x: (i / (data.length - 1)) * w,
    y: height - (v / max) * (height - 4),
  }));
  const linePath = points.map((p, i) => `${i === 0 ? "M" : "L"}${p.x},${p.y}`).join(" ");
  const areaPath = `${linePath} L${w},${height} L0,${height} Z`;

  return (
    <svg viewBox={`0 0 ${w} ${height}`} className="w-full" style={{ height }} preserveAspectRatio="none">
      <defs>
        <linearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1">
          <stop offset="5%" stopColor={color} stopOpacity={0.3} />
          <stop offset="95%" stopColor={color} stopOpacity={0} />
        </linearGradient>
      </defs>
      <path d={areaPath} fill={`url(#${gradientId})`} />
      <path d={linePath} fill="none" stroke={color} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

/* ─── Mini dual area chart ────────────────────────────────────── */
function MiniDualAreaChart({ data1, data2, color1, color2, height = 64 }: { data1: number[]; data2: number[]; color1: string; color2: string; height?: number }) {
  const max = Math.max(...data1, ...data2);
  const w = 200;
  const makePath = (data: number[]) => {
    const pts = data.map((v, i) => ({ x: (i / (data.length - 1)) * w, y: height - (v / max) * (height - 4) }));
    return pts.map((p, i) => `${i === 0 ? "M" : "L"}${p.x},${p.y}`).join(" ");
  };
  const line1 = makePath(data1);
  const line2 = makePath(data2);

  return (
    <svg viewBox={`0 0 ${w} ${height}`} className="w-full" style={{ height }} preserveAspectRatio="none">
      <defs>
        <linearGradient id="dg1" x1="0" y1="0" x2="0" y2="1">
          <stop offset="5%" stopColor={color1} stopOpacity={0.3} />
          <stop offset="95%" stopColor={color1} stopOpacity={0} />
        </linearGradient>
        <linearGradient id="dg2" x1="0" y1="0" x2="0" y2="1">
          <stop offset="5%" stopColor={color2} stopOpacity={0.3} />
          <stop offset="95%" stopColor={color2} stopOpacity={0} />
        </linearGradient>
      </defs>
      <path d={`${line1} L${w},${height} L0,${height} Z`} fill="url(#dg1)" />
      <path d={line1} fill="none" stroke={color1} strokeWidth="2" strokeLinecap="round" />
      <path d={`${line2} L${w},${height} L0,${height} Z`} fill="url(#dg2)" />
      <path d={line2} fill="none" stroke={color2} strokeWidth="2" strokeLinecap="round" />
    </svg>
  );
}

/* ════════════════════════════════════════════════════════════════
   DEMO PANELS — each mirrors the actual page's visual structure
   ════════════════════════════════════════════════════════════════ */

function DemoDashboard() {
  return (
    <div className="space-y-3">
      {/* Greeting — matches text-2xl font-bold + font-display italic */}
      <div>
        <div className="text-sm font-bold text-themed">
          Good morning, <span className="font-serif italic" style={{ fontSize: "1.12em" }}>Eason</span>
        </div>
        <p className="text-[10px] text-themed-dim mt-0.5">Here&apos;s your content performance overview.</p>
      </div>

      {/* Quick actions — surface-card with icon + text */}
      <div className="grid grid-cols-3 gap-1.5">
        {[
          { label: "Create Post", sub: "Schedule new content", color: "bg-[var(--accent-fill)]/10 text-[var(--link)]", icon: Plus },
          { label: "Campaigns", sub: "Manage campaigns", color: "bg-[var(--color-success)]/10 text-[var(--color-success)]", icon: Folders },
          { label: "Accounts", sub: "Connect social accounts", color: "bg-[var(--accent-fill)]/10 text-[var(--link)]", icon: Share2 },
        ].map((a) => (
          <div key={a.label} className="bg-[var(--surface)] border border-[var(--hairline)] rounded-[0.875rem] p-2.5 flex items-center gap-2 cursor-pointer hover:bg-[var(--surface-secondary)]/50 transition-colors">
            <div className={`rounded-lg p-1.5 ${a.color}`}>
              <a.icon className="h-2.5 w-2.5" />
            </div>
            <div className="min-w-0">
              <p className="text-[9px] font-medium text-themed">{a.label}</p>
              <p className="text-[7px] text-themed-muted">{a.sub}</p>
            </div>
          </div>
        ))}
      </div>

      {/* Stat strip — surface-card p-0, divided columns */}
      <div className="bg-[var(--surface)] border border-[var(--hairline)] rounded-[0.875rem] overflow-hidden">
        <div className="grid grid-cols-6 divide-x divide-[var(--hairline)]">
          {[
            { label: "Posted", value: "47", icon: CheckCircle2, color: "text-[var(--color-success)]" },
            { label: "Scheduled", value: "12", icon: CalendarClock, color: "text-[var(--link)]" },
            { label: "This Week", value: "8", icon: TrendingUp, color: "text-[var(--link)]" },
            { label: "Videos", value: "156", icon: Video, color: "text-[var(--link)]" },
            { label: "Earnings", value: "$2,840", icon: DollarSign, color: "text-[var(--color-warning)]" },
            { label: "Failed", value: "0", icon: AlertOctagon, color: "text-themed-muted" },
          ].map((s) => {
            const Icon = s.icon;
            return (
              <div key={s.label} className="flex items-center gap-1.5 p-2.5">
                <Icon className={`h-2.5 w-2.5 shrink-0 ${s.color}`} />
                <div className="min-w-0">
                  <p className="text-[7px] text-themed-muted">{s.label}</p>
                  <p className="text-[11px] font-semibold text-themed tabular-nums">{s.value}</p>
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* Charts row — 3:2 split like actual dashboard */}
      <div className="grid grid-cols-5 gap-2">
        {/* Views by Campaign — LineChart */}
        <div className="col-span-3 bg-[var(--surface)] border border-[var(--hairline)] rounded-[0.875rem] p-3">
          <div className="flex items-center justify-between mb-2">
            <div className="text-[9px] font-semibold text-themed">Views by Campaign</div>
            <div className="flex gap-0.5 bg-[var(--surface-secondary)] rounded-lg p-0.5">
              {["7d", "30d", "90d"].map((r, i) => (
                <span key={r} className={`text-[7px] px-1.5 py-0.5 rounded-md ${i === 1 ? "bg-[var(--accent-fill)] text-[var(--accent-fill-label)]" : "text-themed-muted"}`}>{r}</span>
              ))}
            </div>
          </div>
          <MiniDualAreaChart
            data1={[120, 180, 160, 240, 200, 300, 260, 340, 280, 320, 380, 350]}
            data2={[60, 90, 70, 120, 100, 140, 110, 160, 130, 150, 180, 160]}
            color1="#3b82f6"
            color2="#ec4899"
            height={72}
          />
          <div className="flex items-center gap-3 mt-2 pt-1.5 border-t border-[var(--hairline)]">
            <div className="flex items-center gap-1"><span className="w-1.5 h-1.5 rounded-full bg-[var(--accent-fill)]" /><span className="text-[7px] text-themed-muted">Summer Skincare</span></div>
            <div className="flex items-center gap-1"><span className="w-1.5 h-1.5 rounded-full bg-[var(--accent-fill)]" /><span className="text-[7px] text-themed-muted">Morning Routine</span></div>
          </div>
        </div>

        {/* Right column */}
        <div className="col-span-2 space-y-2">
          {/* Engagement — surface-secondary grid */}
          <div className="bg-[var(--surface)] border border-[var(--hairline)] rounded-[0.875rem] p-2.5">
            <div className="text-[9px] font-semibold text-themed mb-2">Engagement</div>
            <div className="grid grid-cols-2 gap-1.5">
              {[
                { icon: Eye, label: "Views", val: "24.8K" },
                { icon: Heart, label: "Likes", val: "1,240" },
                { icon: MessageCircle, label: "Comments", val: "89" },
                { icon: DollarSign, label: "Earnings", val: "$2,840", accent: true },
              ].map((e) => (
                <div key={e.label} className={`bg-[var(--surface-secondary)] rounded-lg p-1.5 ${e.accent ? "border border-[var(--color-warning)]/20" : ""}`}>
                  <div className="flex items-center gap-1 mb-0.5">
                    <e.icon className={`h-2 w-2 ${e.accent ? "text-[var(--color-warning)]" : "text-themed-muted"}`} />
                    <span className={`text-[7px] ${e.accent ? "text-[var(--color-warning)]" : "text-themed-muted"}`}>{e.label}</span>
                  </div>
                  <p className={`text-[11px] font-semibold tabular-nums ${e.accent ? "text-[var(--color-warning)]" : "text-themed"}`}>{e.val}</p>
                </div>
              ))}
            </div>
          </div>
          {/* Views by Platform — progress bars */}
          <div className="bg-[var(--surface)] border border-[var(--hairline)] rounded-[0.875rem] p-2.5">
            <div className="text-[9px] font-semibold text-themed mb-2">Views by Platform</div>
            <div className="space-y-1.5">
              <div className="flex items-center justify-between text-[8px]">
                <div className="flex items-center gap-1"><Instagram className="h-2.5 w-2.5 text-[var(--link)]" /><span className="text-themed">Instagram</span></div>
                <span className="font-semibold text-themed tabular-nums">18.2K</span>
              </div>
              <MiniBar value={18200} max={24800} color="#E1306C" />
              <div className="flex items-center justify-between text-[8px] mt-1">
                <div className="flex items-center gap-1"><TikTokIcon className="h-2.5 w-2.5 text-themed" /><span className="text-themed">TikTok</span></div>
                <span className="font-semibold text-themed tabular-nums">6.6K</span>
              </div>
              <MiniBar value={6600} max={24800} color="#00f2ea" />
            </div>
          </div>
        </div>
      </div>

      {/* Recent activity — GlassCard style */}
      <div className="bg-[var(--surface)] border border-[var(--hairline)] rounded-[0.875rem] p-3">
        <div className="flex items-center gap-1.5 mb-2">
          <Activity className="h-2.5 w-2.5 text-themed-muted" />
          <div className="text-[9px] font-semibold text-themed">Recent Activity</div>
        </div>
        <div className="space-y-1">
          {[
            { desc: "Morning routine GRWM #skincare", status: "PUBLISHED", time: "2h ago", platform: "ig" },
            { desc: "New serum review ✨", status: "SCHEDULED", time: "Tomorrow 9:00 AM", platform: "tt" },
            { desc: "Date night outfit haul", status: "PUBLISHED", time: "5h ago", platform: "ig" },
          ].map((p) => (
            <div key={p.desc} className="flex items-center gap-2 p-1.5 rounded-lg hover:bg-[var(--surface-secondary)] transition-colors">
              <div className="w-6 h-6 rounded bg-[var(--surface-secondary)] shrink-0" />
              <div className="flex-1 min-w-0">
                <p className="text-[8px] text-themed font-medium truncate">{p.desc}</p>
                <p className="text-[7px] text-themed-muted">{p.time}</p>
              </div>
              <div className="flex items-center gap-1">
                {p.platform === "ig" ? <Instagram className="h-2.5 w-2.5 text-[var(--link)]" /> : <TikTokIcon className="h-2.5 w-2.5 text-themed" />}
                <span className={`text-[7px] px-1.5 py-0.5 rounded-full font-medium ${
                  p.status === "PUBLISHED" ? "bg-[color-mix(in_srgb,var(--color-success)_10%,transparent)] text-[var(--color-success)]" : "bg-[color-mix(in_srgb,var(--link)_10%,transparent)] text-[var(--link)]"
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
  const igData = [2, 1, 3, 2, 4, 3, 5, 4, 6, 5, 7, 5];
  const ttData = [1, 2, 1, 3, 2, 4, 2, 3, 4, 3, 5, 4];

  const campaigns = [
    { name: "Summer Skincare", color: "#2563eb", posts: 8, accounts: [{ platform: "ig", name: "brandstudio" }, { platform: "tt", name: "brandstudio" }] },
    { name: "Morning Routine", color: "#8b5cf6", posts: 12, accounts: [{ platform: "ig", name: "myshop" }] },
    { name: "Product Reviews", color: "#10b981", posts: 5, accounts: [{ platform: "tt", name: "collab.co" }, { platform: "ig", name: "collab.co" }] },
  ];

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between">
        <div>
          <div className="text-sm font-bold text-themed">Campaigns</div>
          <p className="text-[9px] text-themed-muted mt-0.5">Track your posts and manage your campaigns.</p>
        </div>
        <button className="flex items-center gap-0.5 bg-[var(--accent-fill)] text-[var(--accent-fill-label)] rounded-lg px-2 py-1 text-[7px] font-medium">
          <Plus className="w-2 h-2" /> New Campaign
        </button>
      </div>

      <p className="text-[7px] text-themed-muted font-medium">3/5 campaigns used</p>

      {/* Analytics card */}
      <div className="bg-[var(--surface)] border border-[var(--hairline)] rounded-[0.875rem] p-2.5 space-y-2">
        <div className="grid grid-cols-4 gap-1">
          {[
            { label: "Total Videos", value: "62", icon: Video, color: "text-[var(--link)]" },
            { label: "Published", value: "47", icon: CheckCircle2, color: "text-[var(--color-success)]" },
            { label: "Instagram", value: "35", icon: Instagram, color: "text-[var(--link)]" },
            { label: "TikTok", value: "27", icon: TikTokIcon, color: "text-themed" },
          ].map((s) => {
            const Icon = s.icon as React.ComponentType<{ className?: string }>;
            return (
              <div key={s.label} className="bg-[var(--surface-secondary)] rounded-lg p-1.5 flex items-center gap-1">
                <Icon className={`w-2.5 h-2.5 shrink-0 ${s.color}`} />
                <div>
                  <p className="text-[7px] text-themed-muted">{s.label}</p>
                  <p className="text-[10px] font-semibold text-themed tabular-nums">{s.value}</p>
                </div>
              </div>
            );
          })}
        </div>
        <div className="flex items-center justify-between">
          <p className="text-[8px] font-semibold text-themed-dim uppercase tracking-wide">Post Activity</p>
          <div className="flex gap-1">
            <div className="flex gap-0.5 p-0.5 bg-[var(--surface-secondary)] rounded-md">
              {["All", "IG", "TT"].map((p, i) => (
                <span key={p} className={`px-1 py-0.5 rounded text-[7px] font-medium ${i === 0 ? "bg-[var(--surface)] text-themed shadow-sm" : "text-themed-muted"}`}>{p}</span>
              ))}
            </div>
            <div className="flex gap-0.5 p-0.5 bg-[var(--surface-secondary)] rounded-md">
              {["7d", "30d", "90d"].map((r, i) => (
                <span key={r} className={`px-1 py-0.5 rounded text-[7px] font-medium ${i === 1 ? "bg-[var(--surface)] text-themed shadow-sm" : "text-themed-muted"}`}>{r}</span>
              ))}
            </div>
          </div>
        </div>
        <MiniDualAreaChart data1={igData} data2={ttData} color1="#E1306C" color2="#00f2ea" height={48} />
        <div className="flex items-center gap-3 pt-1 border-t border-[var(--hairline)]">
          <div className="flex items-center gap-1"><span className="w-1.5 h-1.5 rounded-full bg-[#E1306C]" /><span className="text-[7px] text-themed-muted">Instagram</span></div>
          <div className="flex items-center gap-1"><span className="w-1.5 h-1.5 rounded-full bg-[#00f2ea]" /><span className="text-[7px] text-themed-muted">TikTok</span></div>
        </div>
      </div>

      {/* Campaign grid */}
      <div>
        <p className="text-[9px] font-semibold text-themed-dim mb-1.5">Your Campaigns</p>
        <div className="grid grid-cols-3 gap-1.5">
          {campaigns.map((c) => (
            <div key={c.name} className="bg-[var(--surface)] border border-[var(--hairline)] rounded-[0.875rem] p-2 cursor-pointer hover:border-[var(--hairline)] transition-colors">
              <div className="w-full h-0.5 rounded-full mb-2" style={{ backgroundColor: c.color }} />
              <p className="text-[9px] font-bold text-themed truncate">{c.name}</p>
              <div className="flex items-center gap-0.5 mt-1 mb-1.5">
                <CalendarClock className="w-2 h-2 text-[var(--link)]" />
                <span className="text-[7px] text-themed-muted">{c.posts} scheduled</span>
              </div>
              <div className="flex flex-wrap gap-0.5">
                {c.accounts.map((a) => (
                  <div key={a.name + a.platform} className="flex items-center gap-0.5 bg-[var(--surface-secondary)] rounded-full px-1 py-0.5">
                    {a.platform === "ig" ? <Instagram className="w-1.5 h-1.5 text-[var(--link)]" /> : <TikTokIcon className="w-1.5 h-1.5 text-themed" />}
                    <span className="text-[6px] text-themed-dim truncate max-w-[30px]">@{a.name}</span>
                  </div>
                ))}
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

function DemoPostPlanner() {
  const campaigns = [
    { name: "Summer Skincare", color: "#2563eb" },
    { name: "Morning Routine", color: "#8b5cf6" },
    { name: "Date Night Looks", color: "#f59e0b" },
  ];
  const days = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
  const grid: ("published" | "scheduled" | "empty")[][][] = [
    [["published", "published"], ["published", "scheduled"], ["scheduled", "empty"], ["scheduled", "scheduled"], ["empty", "empty"], ["scheduled", "empty"], ["empty", "empty"]],
    [["published"], ["published"], ["scheduled"], ["scheduled"], ["empty"], ["empty"], ["empty"]],
    [["published"], ["empty"], ["scheduled"], ["empty"], ["scheduled"], ["empty"], ["empty"]],
  ];

  return (
    <div className="space-y-3">
      <div>
        <div className="text-sm font-bold text-themed">Auto Poster</div>
        <p className="text-[10px] text-themed-dim">Plan your content calendar and schedule videos across platforms.</p>
      </div>

      {/* Upload counter */}
      <div className="bg-[var(--surface)] border border-[var(--hairline)] rounded-[0.875rem] p-2.5">
        <div className="flex items-center justify-between mb-1.5">
          <div className="flex items-center gap-1.5">
            <Video className="h-2.5 w-2.5 text-[var(--link)]" />
            <span className="text-[9px] font-medium text-themed">Videos today</span>
          </div>
          <span className="text-[10px] font-semibold text-themed tabular-nums">3<span className="text-themed-muted font-normal">/25</span></span>
        </div>
        <div className="h-1.5 rounded-full bg-[var(--surface-secondary)] overflow-hidden">
          <div className="h-full rounded-full bg-[var(--accent-fill)]" style={{ width: "12%" }} />
        </div>
      </div>

      {/* Performance chart */}
      <div className="bg-[var(--surface)] border border-[var(--hairline)] rounded-[0.875rem] p-2.5">
        <div className="flex items-center justify-between mb-1.5">
          <div className="text-[9px] font-semibold text-themed">Performance</div>
          <div className="flex gap-0.5 bg-[var(--surface-secondary)] rounded-lg p-0.5">
            {["7d", "30d", "90d"].map((r, i) => (
              <span key={r} className={`text-[7px] px-1.5 py-0.5 rounded-md ${i === 0 ? "bg-[var(--accent-fill)] text-[var(--accent-fill-label)]" : "text-themed-muted"}`}>{r}</span>
            ))}
          </div>
        </div>
        <MiniAreaChart data={[12, 18, 14, 22, 19, 28, 24, 31, 27, 35, 30, 38]} color="#10b981" gradientId="plannerPerf" height={48} />
        <div className="flex items-center gap-3 mt-1.5 pt-1.5 border-t border-[var(--hairline)]">
          <div className="flex items-center gap-1"><CheckCircle2 className="h-2 w-2 text-[var(--color-success)]" /><span className="text-[7px] text-themed-muted">38 published this week</span></div>
          <div className="flex items-center gap-1"><CalendarClock className="h-2 w-2 text-[var(--link)]" /><span className="text-[7px] text-themed-muted">12 scheduled</span></div>
        </div>
      </div>

      {/* Notion-style planner grid */}
      <div className="bg-[var(--surface)] border border-[var(--hairline)] rounded-[0.875rem] overflow-hidden">
        <div className="grid border-b border-[var(--hairline)]" style={{ gridTemplateColumns: "72px repeat(7, 1fr)" }}>
          <div className="px-2 py-1.5 border-r border-[var(--hairline)]"><span className="text-[7px] text-themed-muted font-medium">Campaign</span></div>
          {days.map((d) => (
            <div key={d} className="px-1 py-1.5 text-center border-r border-[var(--hairline)] last:border-r-0">
              <span className="text-[7px] font-medium text-themed-dim">{d}</span>
            </div>
          ))}
        </div>
        {campaigns.map((campaign, ci) => (
          <div key={campaign.name} className="grid border-b border-[var(--hairline)] last:border-b-0" style={{ gridTemplateColumns: "72px repeat(7, 1fr)" }}>
            <div className="px-2 py-2 border-r border-[var(--hairline)] flex items-center gap-1.5">
              <span className="w-1.5 h-1.5 rounded-full shrink-0" style={{ backgroundColor: campaign.color }} />
              <span className="text-[7px] font-medium text-themed truncate">{campaign.name}</span>
            </div>
            {days.map((d, di) => (
              <div key={d} className="px-0.5 py-1.5 border-r border-[var(--hairline)] last:border-r-0 flex flex-col gap-0.5 items-stretch justify-center min-h-[28px]">
                {grid[ci][di].map((status, si) =>
                  status === "published" ? (
                    <div key={si} className="rounded px-1 py-0.5 flex items-center gap-0.5" style={{ backgroundColor: `${campaign.color}20` }}>
                      <span className="w-1 h-1 rounded-full" style={{ backgroundColor: campaign.color }} />
                      <span className="text-[6px] font-medium" style={{ color: campaign.color }}>done</span>
                    </div>
                  ) : status === "scheduled" ? (
                    <div key={si} className="rounded px-1 py-0.5 flex items-center gap-0.5 border" style={{ borderColor: `${campaign.color}40`, backgroundColor: `${campaign.color}08` }}>
                      <span className="w-1 h-1 rounded-full opacity-50" style={{ backgroundColor: campaign.color }} />
                      <span className="text-[6px] opacity-70" style={{ color: campaign.color }}>sched</span>
                    </div>
                  ) : (
                    <div key={si} className="rounded px-1 py-0.5 flex items-center gap-0.5 border border-dashed border-[var(--hairline)]">
                      <Plus className="w-1.5 h-1.5 text-themed-muted" />
                    </div>
                  )
                )}
              </div>
            ))}
          </div>
        ))}
      </div>
    </div>
  );
}

function DemoCalendar() {
  const OFFSET = 3; // April 2026 starts on Wednesday
  const DAYS_IN_MONTH = 30;
  const totalCells = Math.ceil((OFFSET + DAYS_IN_MONTH) / 7) * 7;
  const cells: (number | null)[] = [
    ...Array(OFFSET).fill(null),
    ...Array.from({ length: DAYS_IN_MONTH }, (_, i) => i + 1),
    ...Array(totalCells - OFFSET - DAYS_IN_MONTH).fill(null),
  ];

  const postsByDay: Record<number, { status: string; platform: string }[]> = {
    2: [{ status: "PUBLISHED", platform: "ig" }],
    3: [{ status: "PUBLISHED", platform: "tt" }],
    5: [{ status: "SCHEDULED", platform: "ig" }, { status: "SCHEDULED", platform: "tt" }],
    7: [{ status: "PUBLISHED", platform: "ig" }],
    9: [{ status: "PUBLISHED", platform: "tt" }],
    10: [{ status: "FAILED", platform: "ig" }],
    12: [{ status: "PUBLISHED", platform: "ig" }, { status: "PUBLISHED", platform: "tt" }],
    14: [{ status: "SCHEDULED", platform: "ig" }],
    16: [{ status: "SCHEDULED", platform: "tt" }],
    17: [{ status: "PUBLISHED", platform: "ig" }],
    19: [{ status: "SCHEDULED", platform: "ig" }, { status: "SCHEDULED", platform: "tt" }],
    21: [{ status: "PUBLISHED", platform: "tt" }],
    23: [{ status: "SCHEDULED", platform: "ig" }],
    26: [{ status: "SCHEDULED", platform: "ig" }, { status: "SCHEDULED", platform: "tt" }],
    28: [{ status: "SCHEDULED", platform: "ig" }],
  };

  const STATUS_DOT: Record<string, string> = {
    PUBLISHED: "bg-[var(--color-success)]",
    SCHEDULED: "bg-[var(--accent-fill)]",
    FAILED: "bg-[var(--color-danger)]",
  };

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between">
        <div>
          <div className="text-sm font-bold text-themed">Calendar</div>
          <p className="text-[9px] text-themed-dim">View and manage your posting schedule.</p>
        </div>
        <div className="flex rounded-lg overflow-hidden border border-[var(--hairline)]">
          {["Month", "Week", "Day"].map((v, i) => (
            <span key={v} className={`text-[7px] px-1.5 py-0.5 font-medium ${i === 0 ? "bg-[color-mix(in_srgb,var(--link)_10%,transparent)] text-[var(--link)]" : "bg-[var(--surface)] text-themed-muted"}`}>{v}</span>
          ))}
        </div>
      </div>

      <div className="bg-[var(--surface)] border border-[var(--hairline)] rounded-[0.875rem] p-2.5">
        <div className="flex items-center justify-between mb-2">
          <ChevronLeft className="h-3 w-3 text-themed-muted" />
          <span className="text-[10px] font-semibold text-themed">April 2026</span>
          <ChevronRight className="h-3 w-3 text-themed-muted" />
        </div>
        <div className="grid grid-cols-7 mb-1">
          {["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].map((d) => (
            <div key={d} className="text-[7px] text-themed-muted text-center font-medium py-0.5">{d}</div>
          ))}
        </div>
        <div className="grid grid-cols-7 gap-px">
          {cells.map((day, i) => {
            const isToday = day === 5;
            const dayPosts = day ? (postsByDay[day] ?? []) : [];
            return (
              <div key={i} className={`aspect-square rounded flex flex-col items-center pt-0.5 ${isToday ? "bg-[color-mix(in_srgb,var(--link)_10%,transparent)] ring-1 ring-[color-mix(in_srgb,var(--link)_25%,transparent)]" : day ? "hover:bg-[var(--surface-secondary)]" : ""}`}>
                {day && (
                  <>
                    <span className={`text-[7px] leading-none ${isToday ? "text-[var(--link)] font-bold" : "text-themed"}`}>{day}</span>
                    {dayPosts.length > 0 && (
                      <div className="flex gap-px mt-auto mb-px">
                        {dayPosts.map((p, pi) => (
                          <span key={pi} className={`w-1 h-1 rounded-full ${STATUS_DOT[p.status] ?? "bg-[var(--accent-fill)]"}`} />
                        ))}
                      </div>
                    )}
                  </>
                )}
              </div>
            );
          })}
        </div>
        <div className="flex items-center gap-2.5 mt-2 pt-1.5 border-t border-[var(--hairline)]">
          {(["PUBLISHED", "SCHEDULED", "FAILED"] as const).map((s) => (
            <div key={s} className="flex items-center gap-1">
              <span className={`w-1.5 h-1.5 rounded-full ${STATUS_DOT[s]}`} />
              <span className="text-[7px] text-themed-muted capitalize">{s.toLowerCase()}</span>
            </div>
          ))}
        </div>
      </div>

      {/* Upcoming posts */}
      <div className="bg-[var(--surface)] border border-[var(--hairline)] rounded-[0.875rem] p-2.5">
        <div className="flex items-center gap-1 mb-2">
          <CalendarDays className="w-3 h-3 text-[var(--link)]" />
          <div className="text-[9px] font-semibold text-themed">Upcoming Posts</div>
        </div>
        <div className="space-y-1">
          {[
            { date: "Apr 5, 9:00 AM", desc: "Morning routine GRWM", platform: "ig", status: "SCHEDULED" },
            { date: "Apr 5, 12:00 PM", desc: "Serum review reel", platform: "tt", status: "SCHEDULED" },
            { date: "Apr 7, 10:00 AM", desc: "Date night outfit haul", platform: "ig", status: "SCHEDULED" },
          ].map((p) => (
            <div key={p.desc} className="flex items-center gap-1.5 p-1 rounded-lg bg-[var(--surface-secondary)]/70">
              <div className="w-4 h-4 rounded-md bg-[var(--accent-fill)]/10 border border-[var(--link)]/20 flex items-center justify-center shrink-0">
                <Video className="w-2 h-2 text-[var(--link)]" />
              </div>
              <div className="flex-1 min-w-0">
                <p className="text-[8px] font-medium text-themed truncate">{p.desc}</p>
                <p className="text-[7px] text-themed-muted">{p.date}</p>
              </div>
              <div className="flex items-center gap-1 shrink-0">
                <span className="text-[6px] px-1 py-px rounded font-medium bg-[var(--accent-fill)]/10 text-[var(--link)]">Scheduled</span>
                {p.platform === "ig" ? <Instagram className="w-2.5 h-2.5 text-[var(--link)]" /> : <TikTokIcon className="w-2.5 h-2.5 text-themed" />}
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

function DemoFinances() {
  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between">
        <div>
          <div className="text-sm font-bold text-themed">Finances</div>
          <p className="text-[9px] text-themed-muted mt-0.5">Track your earnings across campaigns.</p>
        </div>
        <div className="flex gap-1">
          <button className="text-[7px] px-1.5 py-0.5 rounded-md bg-[var(--surface-secondary)] border border-[var(--hairline)] text-themed-dim flex items-center gap-0.5"><RefreshCw className="h-2 w-2" /> Refresh Views</button>
          <button className="text-[7px] px-1.5 py-0.5 rounded-md bg-[var(--surface-secondary)] border border-[var(--hairline)] text-themed-dim flex items-center gap-0.5"><Download className="h-2 w-2" /> Export CSV</button>
        </div>
      </div>

      {/* Summary cards */}
      <div className="grid grid-cols-4 gap-1.5">
        {[
          { label: "Total Earned", value: "$2,840.00", icon: DollarSign, color: "text-[var(--color-success)]" },
          { label: "This Month", value: "$680.00", icon: CalendarDays, color: "text-[var(--link)]" },
          { label: "Avg per Video", value: "$18.20", icon: TrendingUp, color: "text-[var(--link)]" },
          { label: "Total Videos", value: "156", icon: Video, color: "text-[var(--link)]" },
        ].map((s) => (
          <div key={s.label} className="bg-[var(--surface)] border border-[var(--hairline)] rounded-[0.875rem] p-2">
            <div className="flex items-center gap-1 mb-1.5">
              <div className={`p-1 rounded-lg bg-[var(--surface-secondary)] ${s.color}`}>
                <s.icon className="w-2 h-2" />
              </div>
              <span className="text-[7px] text-themed-muted">{s.label}</span>
            </div>
            <p className="text-[11px] font-bold text-themed">{s.value}</p>
          </div>
        ))}
      </div>

      {/* Earnings chart — real SVG area chart */}
      <div className="bg-[var(--surface)] border border-[var(--hairline)] rounded-[0.875rem] p-2.5">
        <div className="text-[9px] font-semibold text-themed mb-2">Earnings Over Time</div>
        <MiniAreaChart data={[120, 180, 150, 220, 190, 280, 240, 320]} color="#34d399" gradientId="demoEarningsGrad" height={52} />
      </div>

      {/* Filters */}
      <div className="flex items-center gap-1.5">
        <div className="px-1.5 py-0.5 rounded-md bg-[var(--surface-secondary)] border border-[var(--hairline)]"><span className="text-[7px] text-themed-dim">All Campaigns</span></div>
        <div className="flex items-center gap-0.5 px-1.5 py-0.5 rounded-md bg-[var(--surface-secondary)] border border-[var(--hairline)]"><CalendarDays className="w-2 h-2 text-themed-muted" /><span className="text-[7px] text-themed-dim">All Time</span></div>
        <div className="px-1.5 py-0.5 rounded-md bg-[var(--surface-secondary)] border border-[var(--hairline)]"><span className="text-[7px] text-themed-dim">Most Recent</span></div>
      </div>

      {/* Earnings list */}
      <div className="bg-[var(--surface)] border border-[var(--hairline)] rounded-[0.875rem] p-2.5">
        <div className="text-[9px] font-semibold text-themed mb-2">Recent Earnings</div>
        <div className="space-y-1">
          {[
            { desc: "Morning routine GRWM #skincare", campaign: "Summer Skincare", views: "4.2K", earned: "$32.00", platform: "ig" },
            { desc: "New serum review ✨", campaign: "Summer Skincare", views: "2.8K", earned: "$24.50", platform: "tt" },
            { desc: "Date night outfit haul", campaign: "Date Night", views: "6.1K", earned: "$45.00", platform: "ig" },
            { desc: "Product comparison video", campaign: "Product Reviews", views: "1.9K", earned: "$18.00", platform: "tt" },
          ].map((e) => (
            <div key={e.desc} className="flex items-center gap-2 px-1.5 py-1 rounded-lg bg-[var(--surface-secondary)]/60">
              <div className="w-6 h-6 rounded-md bg-gradient-to-br from-[var(--surface-secondary)] to-[var(--border-strong)] shrink-0 flex items-center justify-center">
                {e.platform === "ig" ? <Instagram className="w-2.5 h-2.5 text-themed-dim" /> : <TikTokIcon className="w-2 h-2 text-themed-dim" />}
              </div>
              <div className="flex-1 min-w-0">
                <p className="text-[8px] text-themed font-medium truncate">{e.desc}</p>
                <p className="text-[7px] text-themed-muted">{e.campaign}</p>
              </div>
              <div className="text-right shrink-0">
                <p className="text-[9px] font-bold text-[var(--color-success)]">{e.earned}</p>
                <p className="text-[7px] text-themed-muted flex items-center gap-0.5 justify-end"><Eye className="w-1.5 h-1.5" />{e.views}</p>
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

/* ════════════════════════════════════════════════════════════════
   REEL WAVE — scroll-driven video cards flowing behind the demo
   ════════════════════════════════════════════════════════════════ */

// Two sets of cards — one per wave path
const REEL_CARDS_TOP = [
  { platform: "ig", color: "#E1306C", label: "Morning Routine", views: "24.8K" },
  { platform: "tt", color: "#6366f1", label: "GRWM Date Night", views: "102K" },
  { platform: "ig", color: "#E1306C", label: "Product Review", views: "58.3K" },
  { platform: "tt", color: "#6366f1", label: "Day in My Life", views: "312K" },
  { platform: "ig", color: "#E1306C", label: "Skincare Haul", views: "89.1K" },
  { platform: "tt", color: "#6366f1", label: "Study With Me", views: "47.2K" },
  { platform: "ig", color: "#E1306C", label: "Outfit Inspo", views: "156K" },
  { platform: "tt", color: "#6366f1", label: "Cooking Hack", views: "203K" },
];
const REEL_CARDS_BOTTOM = [
  { platform: "tt", color: "#6366f1", label: "Apartment Tour", views: "71.5K" },
  { platform: "ig", color: "#E1306C", label: "Get Ready", views: "445K" },
  { platform: "tt", color: "#6366f1", label: "Workout Vlog", views: "33.9K" },
  { platform: "ig", color: "#E1306C", label: "Unboxing", views: "267K" },
  { platform: "tt", color: "#6366f1", label: "Date Night", views: "189K" },
  { platform: "ig", color: "#E1306C", label: "Haul Video", views: "92.4K" },
  { platform: "tt", color: "#6366f1", label: "Room Tour", views: "341K" },
  { platform: "ig", color: "#E1306C", label: "Meal Prep", views: "78.6K" },
];

function ReelCard({ reel, elRef }: { reel: typeof REEL_CARDS_TOP[number]; elRef: (el: HTMLDivElement | null) => void }) {
  return (
    <div
      ref={elRef}
      className="absolute"
      style={{
        width: "12vw",
        minWidth: "140px",
        maxWidth: "220px",
        aspectRatio: "9/16",
        borderRadius: "clamp(10px, 1.2vw, 16px)",
        background: `linear-gradient(145deg, ${reel.platform === "ig" ? "#f9f0f3" : "#eef0ff"}, white)`,
        border: `1.5px solid ${reel.platform === "ig" ? "#f0c0d0" : "#c7c9f7"}`,
        boxShadow: "0 8px 32px rgba(0,0,0,0.12)",
        opacity: 0,
        willChange: "transform, opacity",
      }}
    >
      <div className="absolute top-[8%] left-[8%] w-[22%] aspect-square rounded-full flex items-center justify-center" style={{ backgroundColor: reel.color }}>
        {reel.platform === "ig" ? (
          <svg className="w-[60%] h-[60%] text-[var(--accent-fill-label)]" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5">
            <rect x="2" y="2" width="20" height="20" rx="5" /><circle cx="12" cy="12" r="5" /><circle cx="18" cy="6" r="1.5" fill="currentColor" stroke="none" />
          </svg>
        ) : (
          <svg className="w-[55%] h-[55%] fill-[var(--accent-fill-label)]" viewBox="0 0 448 512">
            <path d="M448,209.91a210.06,210.06,0,0,1-122.77-39.25V349.38A162.55,162.55,0,1,1,185,188.31V278.2a74.62,74.62,0,1,0,52.23,71.18V0l88,0a121.18,121.18,0,0,0,1.86,22.17h0A122.18,122.18,0,0,0,381,102.39a121.43,121.43,0,0,0,67,20.14Z" />
          </svg>
        )}
      </div>
      <div className="absolute inset-0 flex items-center justify-center opacity-15">
        <svg className="w-[30%] h-[30%]" viewBox="0 0 24 24" fill={reel.color}><polygon points="5,3 19,12 5,21" /></svg>
      </div>
      <div className="absolute bottom-0 inset-x-0 px-[10%] py-[5%]">
        <p className="font-semibold text-themed truncate" style={{ fontSize: "clamp(6px, 0.55vw, 10px)" }}>{reel.label}</p>
        <p className="text-themed-muted truncate" style={{ fontSize: "clamp(5px, 0.45vw, 8px)" }}>{reel.views} views</p>
      </div>
    </div>
  );
}

function ReelWave({ progress }: { progress: number }) {
  const topRefs = useRef<(HTMLDivElement | null)[]>([]);
  const botRefs = useRef<(HTMLDivElement | null)[]>([]);

  useEffect(() => {
    // Global fade: visible between 5% and 95% progress
    const progressFade = progress < 0.05 ? progress / 0.05 : progress > 0.9 ? (1 - progress) / 0.1 : 1;

    // Center of viewport
    const viewH = window.innerHeight;
    const demoCenter = viewH * 0.5;

    // --- Top wave: left → right, arcs above then through center ---
    const topTotal = REEL_CARDS_TOP.length;
    for (let i = 0; i < topTotal; i++) {
      const card = topRefs.current[i];
      if (!card) continue;
      const phase = i / topTotal;
      const t = (progress * 1.6 - 0.3) + phase * 0.4;
      // Center the path: -5vw to 105vw, symmetric around 50vw
      const x = -5 + t * 110;
      // Wave centered on viewport center, arcs above and below
      const waveY = demoCenter + Math.sin(t * Math.PI * 1.3) * (viewH * 0.3);
      const zDepth = Math.cos(t * Math.PI) * 100;
      const rotZ = Math.sin(t * Math.PI * 1.3) * 10;
      const rotY = (t - 0.5) * -18;
      const edgeFade = t < -0.05 ? 0 : t > 1.05 ? 0 : t < 0.08 ? (t + 0.05) / 0.13 : t > 0.92 ? (1.05 - t) / 0.13 : 1;
      const depthScale = 0.85 + (1 + Math.cos(t * Math.PI)) * 0.15;
      card.style.transform = `translate3d(${x}vw, ${waveY}px, ${zDepth}px) rotateZ(${rotZ}deg) rotateY(${rotY}deg) scale(${depthScale})`;
      card.style.opacity = String(Math.max(0, Math.min(1, edgeFade * progressFade)));
    }

    // --- Bottom wave: right → left, arcs below then through center ---
    const botTotal = REEL_CARDS_BOTTOM.length;
    for (let i = 0; i < botTotal; i++) {
      const card = botRefs.current[i];
      if (!card) continue;
      const phase = i / botTotal;
      const t = (progress * 1.6 - 0.3) + phase * 0.4;
      const x = 105 - t * 110;
      // Opposite wave phase — when top goes up, bottom goes down
      const waveY = demoCenter + Math.sin(t * Math.PI * 1.3 + Math.PI) * (viewH * 0.3);
      const zDepth = Math.cos(t * Math.PI + Math.PI * 0.5) * 100;
      const rotZ = -Math.sin(t * Math.PI * 1.3) * 10;
      const rotY = -(t - 0.5) * 18;
      const edgeFade = t < -0.05 ? 0 : t > 1.05 ? 0 : t < 0.08 ? (t + 0.05) / 0.13 : t > 0.92 ? (1.05 - t) / 0.13 : 1;
      const depthScale = 0.85 + (1 + Math.cos(t * Math.PI + Math.PI * 0.5)) * 0.15;
      card.style.transform = `translate3d(${x}vw, ${waveY}px, ${zDepth}px) rotateZ(${rotZ}deg) rotateY(${rotY}deg) scale(${depthScale})`;
      card.style.opacity = String(Math.max(0, Math.min(1, edgeFade * progressFade)));
    }
  }, [progress]);

  return (
    <div className="fixed inset-0 pointer-events-none" style={{ perspective: "1000px", zIndex: 20 }}>
      {/* Top wave: left to right */}
      {REEL_CARDS_TOP.map((reel, i) => (
        <ReelCard key={`top-${i}`} reel={reel} elRef={(el) => { topRefs.current[i] = el; }} />
      ))}
      {/* Bottom wave: right to left */}
      {REEL_CARDS_BOTTOM.map((reel, i) => (
        <ReelCard key={`bot-${i}`} reel={reel} elRef={(el) => { botRefs.current[i] = el; }} />
      ))}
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

  const rotateX = useSpring(useMotionValue(0), SPRING_CONFIG);
  const rotateY = useSpring(useMotionValue(0), SPRING_CONFIG);
  const scale = useSpring(useMotionValue(1), ZOOM_SPRING);
  const translateY = useSpring(useMotionValue(0), ZOOM_SPRING);
  const innerRef = useRef<HTMLDivElement>(null);
  const [reelProgress, setReelProgress] = useState(0);
  const [isMobile, setIsMobile] = useState(false);

  useEffect(() => {
    setIsMobile(window.innerWidth < 768);
  }, []);

  // ── Scroll-driven scale + tab cycling ──────────────────────
  const stickyRef = useRef<HTMLDivElement>(null);
  const lastTabIndexRef = useRef(0);

  const updateScroll = useCallback(() => {
    if (isMobile) return;
    const el = stickyRef.current;
    if (!el) return;
    const parent = el.parentElement;
    if (!parent) return;

    const parentRect = parent.getBoundingClientRect();
    const parentH = parent.offsetHeight;
    const viewH = window.innerHeight;

    // How far we've scrolled through the tall wrapper (0 → 1)
    const scrolled = Math.max(0, -parentRect.top);
    const maxScroll = parentH - viewH;
    const rawProgress = Math.max(0, Math.min(1, scrolled / maxScroll));

    // Small dead zone: first 10% of scroll does nothing
    const progress = Math.max(0, (rawProgress - 0.1) / 0.9);

    // Phases: 0-15% scale up, 15-85% hold + cycle tabs, 85-100% scale back down
    let scaleProgress: number;
    if (progress < 0.15) {
      scaleProgress = progress / 0.15;
    } else if (progress > 0.85) {
      scaleProgress = (1 - progress) / 0.15;
    } else {
      scaleProgress = 1;
    }
    // Scale up but never exceed viewport — leave 5vw padding on each side
    const vw = window.innerWidth;
    const demoW = innerRef.current?.offsetWidth ?? vw * 0.55;
    const maxSafeWidth = vw * 0.9; // 5vw padding each side
    const maxSafeScale = maxSafeWidth / demoW;
    const maxExtraScale = Math.min(maxSafeScale - 1, 0.35);
    const targetScale = 1 + scaleProgress * Math.max(0, maxExtraScale);
    scale.set(targetScale);

    // Vertically center the demo in the viewport as it scales up
    // With transformOrigin "center center", the demo's center stays at its natural position.
    // We need to translate so the center aligns with viewport center.
    if (innerRef.current) {
      const demoH = innerRef.current.offsetHeight;
      const stickyTop = viewH * 0.12; // matches top-[12vh]
      // Demo's natural center Y in viewport = stickyTop + demoH/2
      const currentCenterY = stickyTop + demoH / 2;
      // We want it at viewport center
      const targetCenterY = viewH / 2;
      const offsetY = targetCenterY - currentCenterY;
      const easedProgress = 1 - Math.pow(1 - scaleProgress, 3); // cubic ease-out
      translateY.set(easedProgress * offsetY);
    }

    // 3D tilt reduces as we scale up
    const tiltFactor = 1 - scaleProgress;
    rotateX.set(mouseY * -4 * tiltFactor);
    rotateY.set(mouseX * 4 * tiltFactor);

    // Tab cycling: use the middle 70% of scroll for tab changes
    const tabProgress = Math.max(0, Math.min(1, (progress - 0.15) / 0.7));
    const tabIndex = Math.min(TABS.length - 1, Math.floor(tabProgress * TABS.length));
    if (tabIndex !== lastTabIndexRef.current) {
      lastTabIndexRef.current = tabIndex;
      setActiveTab(TABS[tabIndex].id);
    }

    onHoverChange?.(scaleProgress > 0.3);
    setReelProgress(progress);
  }, [isMobile, scale, translateY, rotateX, rotateY, mouseX, mouseY, onHoverChange]);

  useEffect(() => {
    let raf = 0;
    const onScroll = () => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(updateScroll);
    };
    window.addEventListener("scroll", onScroll, { passive: true });
    updateScroll();
    return () => {
      window.removeEventListener("scroll", onScroll);
      cancelAnimationFrame(raf);
    };
  }, [updateScroll]);

  const panels: Record<TabId, React.ReactNode> = {
    dashboard: <DemoDashboard />,
    campaigns: <DemoCampaigns />,
    planner: <DemoPostPlanner />,
    calendar: <DemoCalendar />,
    finances: <DemoFinances />,
  };

  // Mobile: simple static demo, no effects
  if (isMobile) {
    return (
      <div
        className="relative z-30 mt-8 w-full mx-auto"
        style={{ maxWidth: "600px" }}
      >
        <div className="relative z-30">
  {/* Reflection/glow under the browser */}
  <div
    className="absolute -bottom-8 left-[10%] right-[10%] h-32 rounded-full blur-3xl opacity-20"
    style={{ background: "linear-gradient(90deg, #3b82f6, #8b5cf6, #ec4899)" }}
  />
  {/* Browser chrome */}
  <div className="relative z-10 rounded-xl border border-[var(--hairline)] shadow-2xl shadow-[color-mix(in_srgb,var(--elevated)_20%,transparent)]/30 overflow-hidden bg-[var(--surface-secondary)]">
    <div className="flex items-center gap-1.5 px-2.5 py-1.5 bg-[var(--surface-secondary)]/80 border-b border-[var(--hairline)]">
      <div className="flex gap-1">
        <span className="w-2 h-2 rounded-full bg-[var(--color-danger)]" />
        <span className="w-2 h-2 rounded-full bg-[var(--color-warning)]" />
        <span className="w-2 h-2 rounded-full bg-[var(--color-success)]" />
      </div>
      <div className="flex-1 mx-4">
        <div className="bg-[var(--surface)] rounded-md px-2 py-0.5 text-[9px] text-themed-muted text-center border border-[var(--hairline)] max-w-xs mx-auto">
          rippleugc.com{TAB_PATHS[activeTab]}
        </div>
      </div>
    </div>
    <div className="flex h-[320px]">
      <div className="w-10 shrink-0 bg-[var(--surface)] border-r border-[var(--hairline)] flex flex-col py-2 px-1">
        <div className="px-1 mb-3 flex justify-center">
          <div className="w-5 h-5 rounded-lg bg-[var(--accent-fill)] flex items-center justify-center">
            <span className="text-[var(--accent-fill-label)] text-[8px] font-bold">R</span>
          </div>
        </div>
        <nav className="flex-1 space-y-0.5">
          {TABS.map((tab) => {
            const Icon = tab.icon;
            const isActive = activeTab === tab.id;
            return (
              <button key={tab.id} onClick={() => setActiveTab(tab.id)}
                className={`w-full flex items-center justify-center px-1.5 py-1.5 rounded-lg transition-colors ${isActive ? "bg-[color-mix(in_srgb,var(--link)_10%,transparent)] text-[var(--link)]" : "text-themed-dim hover:bg-[var(--surface-secondary)]"}`}>
                <Icon className={`h-3 w-3 shrink-0 ${isActive ? "text-[var(--link)]" : "text-themed-muted"}`} />
              </button>
            );
          })}
        </nav>
      </div>
      <div className="flex-1 overflow-y-auto p-4 bg-[#f7f7f8] text-left">
        <AnimatePresence mode="wait">
          <motion.div key={activeTab} initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -8 }} transition={{ duration: 0.2, ease: "easeOut" }}>
            {panels[activeTab]}
          </motion.div>
        </AnimatePresence>
      </div>
    </div>
  </div>
        </div>
      </div>
    );
  }

  return (
    <div className="relative mt-8 md:mt-12 w-full" style={{ height: "280vh" }}>
      <div ref={stickyRef} className="sticky top-[12vh] z-30 w-full">
    {/* Reel wave effect behind the demo — full width */}
    <ReelWave progress={reelProgress} />
    <motion.div
      className="mx-auto px-6"
      style={{ width: "clamp(500px, 55vw, 950px)" }}
    >
    <motion.div
      className="relative z-30 w-full"
      style={{ perspective: 1200 }}
      initial={{ opacity: 0, y: 60 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.8, delay: 0.5, ease: [0.25, 0.4, 0.25, 1] }}
    >
      <motion.div
        ref={innerRef}
        style={{ rotateX, rotateY, scale, y: translateY, transformStyle: "preserve-3d", transformOrigin: "center center" }}
        className="relative z-30"
      >
      {/* Reflection/glow under the browser */}
      <div
        className="absolute -bottom-8 left-[10%] right-[10%] h-32 rounded-full blur-3xl opacity-20"
        style={{ background: "linear-gradient(90deg, #3b82f6, #8b5cf6, #ec4899)" }}
      />
      {/* Browser chrome */}
      <div className="relative z-10 rounded-xl md:rounded-2xl border border-[var(--hairline)] shadow-2xl shadow-[color-mix(in_srgb,var(--elevated)_20%,transparent)]/30 overflow-hidden bg-[var(--surface-secondary)]">
        {/* Title bar */}
        <div className="flex items-center gap-1.5 md:gap-2 px-2.5 md:px-4 py-1.5 md:py-2.5 bg-[var(--surface-secondary)]/80 border-b border-[var(--hairline)]">
          <div className="flex gap-1 md:gap-1.5">
            <span className="w-2 h-2 md:w-3 md:h-3 rounded-full bg-[var(--color-danger)]" />
            <span className="w-2 h-2 md:w-3 md:h-3 rounded-full bg-[var(--color-warning)]" />
            <span className="w-2 h-2 md:w-3 md:h-3 rounded-full bg-[var(--color-success)]" />
          </div>
          <div className="flex-1 mx-4 md:mx-8">
            <div className="bg-[var(--surface)] rounded-md px-2 md:px-3 py-0.5 md:py-1 text-[9px] md:text-xs text-themed-muted text-center border border-[var(--hairline)] max-w-xs mx-auto">
              rippleugc.com{TAB_PATHS[activeTab]}
            </div>
          </div>
        </div>

        {/* App layout: sidebar + content */}
        <div className="flex h-[45vw] min-h-[320px] max-h-[550px]">
          {/* Mini sidebar — icons only on mobile, full on md+ */}
          <div className="w-10 md:w-[140px] shrink-0 bg-[var(--surface)] border-r border-[var(--hairline)] flex flex-col py-2 md:py-3 px-1 md:px-2">
            {/* Logo */}
            <div className="px-1 md:px-2 mb-3 md:mb-4 flex justify-center md:justify-start">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src="/logo-black.webp" alt="RippleUGC logo" className="hidden md:block h-5" />
              <div className="md:hidden w-5 h-5 rounded-lg bg-[var(--accent-fill)] flex items-center justify-center">
                <span className="text-[var(--accent-fill-label)] text-[8px] font-bold">R</span>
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
                        ? "bg-[color-mix(in_srgb,var(--link)_10%,transparent)] text-[var(--link)]"
                        : "text-themed-dim hover:text-themed hover:bg-[var(--surface-secondary)]"
                    }`}
                  >
                    <Icon className={`h-3 w-3 shrink-0 ${isActive ? "text-[var(--link)]" : "text-themed-muted"}`} />
                    <span className={`hidden md:inline text-[10px] ${isActive ? "font-semibold" : "font-medium"}`}>{tab.label}</span>
                  </button>
                );
              })}
            </nav>

            {/* Bottom user */}
            <div className="mt-auto border-t border-[var(--hairline)] pt-2 px-0.5 md:px-2 flex justify-center md:justify-start">
              <div className="flex items-center gap-1.5">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src="/profile-picture.webp" alt="Eason" width={20} height={20} className="w-5 h-5 rounded-full object-cover border border-[var(--hairline)] shrink-0" />
                <div className="hidden md:block min-w-0">
                  <p className="text-[8px] font-medium text-themed truncate">Eason</p>
                  <p className="text-[7px] text-themed-muted truncate">Pro Plan</p>
                </div>
              </div>
            </div>
          </div>

          {/* Main content area */}
          <div className="flex-1 overflow-y-auto p-4 bg-[#f7f7f8] text-left">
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
    </motion.div>
      </div>
    </div>
  );
}
