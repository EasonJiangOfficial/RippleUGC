"use client";

import React, { useEffect, useState, useCallback, useRef } from "react";
import { useRouter } from "next/navigation";
import { useSession } from "next-auth/react";
import { driver, type Driver } from "driver.js";
import "driver.js/dist/driver.css";
import "@/app/tutorial.css";
import { motion, AnimatePresence } from "framer-motion";
import { cn } from "@/lib/utils";
import {
  LayoutDashboard,
  Folders,
  ListVideo,
  CalendarDays,
  DollarSign,
  Share2,
  CalendarClock,
  CheckCircle2,
  Eye,
  TrendingUp,
  Instagram,
  Upload,
  Hash,
  Clock,
  ChevronRight,
  Sparkles,
  AlertOctagon,
  Activity,
  PlusCircle,
  Plus,
  RefreshCw,
  Video as VideoIcon,
  Download,
  Calendar,
  ArrowUpDown,
  ChevronLeft,
  Pencil,
} from "lucide-react";
import {
  AreaChart,
  Area,
  BarChart,
  Bar,
  LineChart,
  Line,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ResponsiveContainer,
} from "recharts";
import { completeTutorialWithCleanup, PHASE_ORDER, TOTAL_PHASES, PHASE_LABELS } from "@/lib/tutorial-state";
import { Spinner } from "@/components/ui/Spinner";
import { GlassCard } from "@/components/ui/GlassCard";
import { Button } from "@/components/ui/Button";

// ─── Types ────────────────────────────────────────────────────────────────

type DemoPhase = "dashboard" | "campaigns" | "campaign-detail" | "create-post" | "finances";

const DEMO_PHASES: DemoPhase[] = ["dashboard", "campaigns", "campaign-detail", "create-post", "finances"];

const PHASE_DISPLAY_NAMES: Record<DemoPhase, string> = {
  dashboard: "Dashboard",
  campaigns: "Campaigns",
  "campaign-detail": "Campaign Detail",
  "create-post": "Create Post",
  finances: "Finances",
};

// ─── TikTok icon ─────────────────────────────────────────────────────────

const TikTokIcon = ({ className }: { className?: string }) => (
  <svg className={className} viewBox="0 0 448 512" fill="currentColor">
    <path d="M448,209.91a210.06,210.06,0,0,1-122.77-39.25V349.38A162.55,162.55,0,1,1,185,188.31V278.2a74.62,74.62,0,1,0,52.23,71.18V0l88,0a121.18,121.18,0,0,0,1.86,22.17h0A122.18,122.18,0,0,0,381,102.39a121.43,121.43,0,0,0,67,20.14Z" />
  </svg>
);

// ─── Demo data ────────────────────────────────────────────────────────────

const DEMO_STATS = {
  totalPosted: 847,
  scheduled: 12,
  totalViews: 2_400_000,
  earnings: 18_725,
  publishedThisWeek: 23,
  failed: 1,
  instagramViews: 1_300_000,
  tiktokViews: 1_100_000,
  totalLikes: 184_200,
  totalComments: 12_800,
  platformPostCount: 847,
};

const DEMO_CAMPAIGNS = [
  { id: "1", name: "Study Content", color: "#6366f1", accounts: 3, scheduledPosts: 5, description: "Study tips and academic content" },
  { id: "2", name: "Productivity", color: "#10b981", accounts: 2, scheduledPosts: 4, description: "Productivity hacks and routines" },
  { id: "3", name: "Campus Life", color: "#f59e0b", accounts: 2, scheduledPosts: 3, description: "Day-in-the-life college content" },
];

const DEMO_CAMPAIGN_ACCOUNTS = [
  { id: "1-ig", campaignId: "1", platform: "instagram", username: "studywithjess" },
  { id: "1-tt", campaignId: "1", platform: "tiktok", username: "studyjess" },
  { id: "1-ig2", campaignId: "1", platform: "instagram", username: "jessacademics" },
  { id: "2-ig", campaignId: "2", platform: "instagram", username: "prodwithjess" },
  { id: "2-tt", campaignId: "2", platform: "tiktok", username: "jessprod" },
  { id: "3-ig", campaignId: "3", platform: "instagram", username: "campusjess" },
  { id: "3-tt", campaignId: "3", platform: "tiktok", username: "jessoncampus" },
];

const DEMO_RECENT_POSTS = [
  { id: "1", caption: "5 study hacks that changed my GPA forever! Which one are you trying first?", platform: "instagram", status: "PUBLISHED", views: 340_000, scheduledAt: "2026-04-01T14:00:00Z" },
  { id: "2", caption: "Morning routine that boosted my productivity by 3x", platform: "tiktok", status: "PUBLISHED", views: 280_000, scheduledAt: "2026-04-01T10:00:00Z" },
  { id: "3", caption: "My dorm room transformation on a budget", platform: "instagram", status: "SCHEDULED", views: 0, scheduledAt: "2026-04-03T16:00:00Z" },
  { id: "4", caption: "Best apps every college student needs in 2026", platform: "tiktok", status: "SCHEDULED", views: 0, scheduledAt: "2026-04-04T12:00:00Z" },
  { id: "5", caption: "Finals week survival guide - from a 4.0 student", platform: "instagram", status: "FAILED", views: 0, scheduledAt: "2026-04-02T08:00:00Z" },
];

const DEMO_CAMPAIGN_DETAIL = {
  id: "1",
  name: "Study Content",
  color: "#6366f1",
  description: "Study tips and academic content",
  defaultHashtags: "#study #college #productivity",
  dailyVideos: 2,
  paymentPerVideo: 45,
  viewBonusTiers: [
    { views: 50_000, bonus: 65 },
    { views: 100_000, bonus: 100 },
    { views: 500_000, bonus: 250 },
  ],
  accounts: [
    { id: "a1", platform: "instagram", username: "studywithjess" },
    { id: "a2", platform: "tiktok", username: "studyjess" },
  ],
  publishedCount: 18,
  scheduledCount: 5,
  failedCount: 0,
  grandTotal: 2_340,
};

const DEMO_EARNINGS = [
  { id: "e1", video: "5 study hacks that changed my GPA", campaign: "Study Content", basePay: 45, views: 340_000, bonus: 100, total: 145, date: "2026-03-28" },
  { id: "e2", video: "Morning routine for max productivity", campaign: "Productivity", basePay: 45, views: 280_000, bonus: 100, total: 145, date: "2026-03-25" },
  { id: "e3", video: "Note-taking methods ranked", campaign: "Study Content", basePay: 45, views: 520_000, bonus: 250, total: 295, date: "2026-03-20" },
  { id: "e4", video: "Dorm room glow up on a budget", campaign: "Campus Life", basePay: 45, views: 180_000, bonus: 65, total: 110, date: "2026-03-15" },
  { id: "e5", video: "Best productivity apps 2026", campaign: "Productivity", basePay: 45, views: 410_000, bonus: 100, total: 145, date: "2026-03-10" },
];

// ─── Format helpers ───────────────────────────────────────────────────────

function formatNumber(n: number): string {
  if (n >= 1_000_000) return (n / 1_000_000).toFixed(1) + "M";
  if (n >= 1_000) return (n / 1_000).toFixed(1) + "K";
  return n.toString();
}

function formatCurrency(n: number): string {
  return "$" + n.toLocaleString("en-US", { minimumFractionDigits: 0, maximumFractionDigits: 0 });
}

// ─── Demo chart data ────────────────────────────────────────────────────────

const demoViewsData = Array.from({ length: 30 }, (_, i) => ({
  date: `Mar ${i + 1}`,
  instagram: Math.floor(30000 + Math.random() * 20000 + i * 1000),
  tiktok: Math.floor(25000 + Math.random() * 18000 + i * 800),
}));

const demoCampaignViewsData = Array.from({ length: 30 }, (_, i) => ({
  date: `Mar ${i + 1}`,
  "Study Content": Math.floor(8000 + Math.random() * 6000 + i * 300),
  Productivity: Math.floor(5000 + Math.random() * 4000 + i * 200),
  "Campus Life": Math.floor(3000 + Math.random() * 3000 + i * 150),
}));

const demoActivityData = Array.from({ length: 30 }, (_, i) => ({
  date: `Mar ${i + 1}`,
  posts: Math.floor(Math.random() * 4) + (i > 7 ? 1 : 0),
}));

const demoEarningsData = Array.from({ length: 12 }, (_, i) => ({
  week: `W${i + 1}`,
  earnings: Math.floor(800 + Math.random() * 600 + i * 100),
}));

const demoPostActivityData = Array.from({ length: 14 }, (_, i) => ({
  date: `Mar ${i + 1}`,
  posts: Math.floor(Math.random() * 5) + (i > 4 ? 1 : 0),
}));

const chartTooltipStyle = {
  background: "var(--glass-bg)",
  border: "1px solid var(--glass-border)",
  borderRadius: "0.75rem",
  backdropFilter: "blur(12px)",
  color: "var(--glass-text)",
};

// ─── Driver.js step definitions per phase ─────────────────────────────────

function getDemoSteps(phase: DemoPhase, phaseIndex: number) {
  const progressHtml = (desc: string) =>
    `<div style="margin-bottom:8px">${desc}</div><div style="display:flex;align-items:center;gap:8px;margin-top:12px;padding-top:8px;border-top:1px solid rgba(255,255,255,0.1)"><div style="flex:1;height:4px;border-radius:2px;background:rgba(255,255,255,0.1);overflow:hidden"><div style="height:100%;border-radius:2px;background:linear-gradient(to right,#2563eb,#06b6d4);width:${((phaseIndex + 1) / TOTAL_PHASES) * 100}%"></div></div><span style="font-size:11px;color:rgba(255,255,255,0.4);white-space:nowrap">Step ${phaseIndex + 1} of ${TOTAL_PHASES}: ${PHASE_DISPLAY_NAMES[phase]}</span></div>`;

  switch (phase) {
    case "dashboard":
      return [
        {
          popover: {
            title: "Welcome to Ripple UGC!",
            description: progressHtml("Let's take a quick tour of your dashboard. We've set up demo data so you can explore everything. You'll be posting in minutes!"),
            side: "over" as const,
            align: "center" as const,
          },
        },
        {
          element: '[data-tutorial="demo-sidebar"]',
          popover: {
            title: "Your Navigation",
            description: progressHtml("This sidebar is your main menu. Quick access to Dashboard, Campaigns, Post Creator, Calendar, and more."),
            side: "right" as const,
            align: "start" as const,
          },
        },
        {
          element: '[data-tutorial="stat-cards"]',
          popover: {
            title: "Key Metrics at a Glance",
            description: progressHtml("Track your scheduled posts, published content, total views, and earnings — all updated in real time."),
            side: "bottom" as const,
            align: "start" as const,
          },
        },
        {
          element: '[data-tutorial="recent-activity"]',
          popover: {
            title: "Recent Activity",
            description: progressHtml("Your latest scheduled and published posts appear here. Click any post to see full details."),
            side: "top" as const,
            align: "start" as const,
          },
        },
      ];

    case "campaigns":
      return [
        {
          popover: {
            title: "Your Campaigns",
            description: progressHtml("Campaigns group your social accounts, videos, and posts together. Let's take a look at your campaigns!"),
            side: "over" as const,
            align: "center" as const,
          },
        },
        {
          element: '[data-tutorial="new-campaign-btn"]',
          popover: {
            title: "Create New Campaigns",
            description: progressHtml('Click "New Campaign" to create additional campaigns. Give each a name and pick a color to keep things organized.'),
            side: "bottom" as const,
            align: "end" as const,
          },
        },
        {
          element: '[data-tutorial="campaign-list"]',
          popover: {
            title: "Campaign Cards",
            description: progressHtml("Each campaign card shows connected accounts, scheduled post counts, and performance stats. Click a campaign to dive into its details!"),
            side: "top" as const,
            align: "start" as const,
          },
        },
      ];

    case "campaign-detail":
      return [
        {
          popover: {
            title: "Campaign Details",
            description: progressHtml("This is your campaign's command center. Everything about this campaign — accounts, videos, posts, earnings — lives here."),
            side: "over" as const,
            align: "center" as const,
          },
        },
        {
          element: '[data-tutorial="campaign-accounts"]',
          popover: {
            title: "Connected Accounts",
            description: progressHtml("These are the social accounts linked to this campaign. Posts scheduled here will go out to all these accounts."),
            side: "bottom" as const,
            align: "start" as const,
          },
        },
        {
          element: '[data-tutorial="campaign-posts"]',
          popover: {
            title: "Campaign Posts",
            description: progressHtml("All posts for this campaign appear here with their status — scheduled, published, or failed."),
            side: "top" as const,
            align: "start" as const,
          },
        },
        {
          element: '[data-tutorial="campaign-stats"]',
          popover: {
            title: "Campaign Performance",
            description: progressHtml("Track views, earnings, and engagement for this specific campaign. View bonuses are calculated automatically based on tier thresholds."),
            side: "bottom" as const,
            align: "center" as const,
          },
        },
      ];

    case "create-post":
      return [
        {
          popover: {
            title: "Create Your First Post!",
            description: progressHtml("This is where the magic happens. Let's walk through scheduling a post. Don't worry, nothing will actually post!"),
            side: "over" as const,
            align: "center" as const,
          },
        },
        {
          element: '[data-tutorial="post-video-upload"]',
          popover: {
            title: "Upload Your Video",
            description: progressHtml("Drag and drop or click to upload your video. Supports MP4 up to 500MB."),
            side: "bottom" as const,
            align: "center" as const,
          },
        },
        {
          element: '[data-tutorial="post-caption"]',
          popover: {
            title: "Write Your Caption",
            description: progressHtml("Write an engaging caption for your post. It'll be used across all platforms."),
            side: "right" as const,
            align: "start" as const,
          },
        },
        {
          element: '[data-tutorial="post-accounts"]',
          popover: {
            title: "Choose Accounts",
            description: progressHtml("Select which connected accounts to post to. You can post to multiple accounts across Instagram and TikTok simultaneously!"),
            side: "left" as const,
            align: "start" as const,
          },
        },
        {
          element: '[data-tutorial="post-schedule"]',
          popover: {
            title: "Pick a Time",
            description: progressHtml("Set when you want the post to go live. Pro tip: schedule during peak hours (12-2pm or 6-9pm) for maximum engagement."),
            side: "left" as const,
            align: "start" as const,
          },
        },
        {
          element: '[data-tutorial="post-submit"]',
          popover: {
            title: "Schedule It!",
            description: progressHtml("Hit Schedule to queue up your post. In the real app, this sends it to the publishing queue!"),
            side: "top" as const,
            align: "center" as const,
          },
        },
      ];

    case "finances":
      return [
        {
          popover: {
            title: "Track Your Earnings",
            description: progressHtml("See exactly how much you've earned across all campaigns. Base pay plus view bonuses — automatically calculated."),
            side: "over" as const,
            align: "center" as const,
          },
        },
        {
          element: '[data-tutorial="earnings-summary"]',
          popover: {
            title: "Earnings Summary",
            description: progressHtml("Total earnings, this month's revenue, average pay per video, and total videos posted. View bonuses are added automatically when you hit tier thresholds."),
            side: "bottom" as const,
            align: "start" as const,
          },
        },
        {
          element: '[data-tutorial="earnings-table"]',
          popover: {
            title: "Earnings Breakdown",
            description: progressHtml("A detailed table showing earnings per video — base pay, bonus, views, and campaign info. Export to CSV anytime."),
            side: "top" as const,
            align: "start" as const,
          },
        },
      ];

    default:
      return [];
  }
}

// ─── Mini sidebar for demo ────────────────────────────────────────────────

const SIDEBAR_ITEMS = [
  { name: "Dashboard", icon: LayoutDashboard, phase: "dashboard" as DemoPhase },
  { name: "Campaigns", icon: Folders, phase: "campaigns" as DemoPhase },
  { name: "Post Planner", icon: ListVideo, phase: "create-post" as DemoPhase },
  { name: "Calendar", icon: CalendarDays, phase: null },
  { name: "Accounts", icon: Share2, phase: null },
  { name: "Finances", icon: DollarSign, phase: "finances" as DemoPhase },
];

function DemoSidebar({ currentPhase }: { currentPhase: DemoPhase }) {
  return (
    <div
      data-tutorial="demo-sidebar"
      className="hidden md:flex w-56 flex-col border-r border-white/10 dark:border-white/5 bg-white/50 dark:bg-zinc-900/50 backdrop-blur-xl"
    >
      <div className="px-5 py-6">
        <h1 className="text-lg font-bold text-themed flex items-center gap-2">
          <Sparkles className="h-5 w-5 text-blue-500" />
          Ripple UGC
        </h1>
      </div>
      <nav className="flex-1 px-3 space-y-1">
        {SIDEBAR_ITEMS.map((item) => {
          const active = item.phase === currentPhase ||
            (item.phase === "campaigns" && currentPhase === "campaign-detail");
          return (
            <div
              key={item.name}
              className={cn(
                "flex items-center gap-3 px-3 py-2.5 rounded-xl text-sm font-medium transition-colors cursor-default",
                active
                  ? "bg-blue-500/10 text-blue-600 dark:text-blue-400"
                  : "text-themed-muted"
              )}
            >
              <item.icon className="h-4.5 w-4.5" />
              {item.name}
            </div>
          );
        })}
      </nav>
      <div className="p-4 border-t border-white/10 dark:border-white/5">
        <div className="flex items-center gap-3 px-2">
          <div className="h-8 w-8 rounded-full bg-gradient-to-br from-blue-500 to-cyan-400 flex items-center justify-center text-white text-xs font-bold">
            JD
          </div>
          <div className="text-xs">
            <div className="font-medium text-themed">Jane Doe</div>
            <div className="text-themed-muted">Demo Account</div>
          </div>
        </div>
      </div>
    </div>
  );
}

// ─── Phase views ──────────────────────────────────────────────────────────

function DashboardView() {
  const statCards = [
    { title: "Total Posted", value: DEMO_STATS.totalPosted, icon: CheckCircle2, color: "text-emerald-500 dark:text-emerald-400" },
    { title: "Scheduled", value: DEMO_STATS.scheduled, icon: CalendarClock, color: "text-blue-500 dark:text-blue-400" },
    { title: "Total Views", value: DEMO_STATS.totalViews, icon: Eye, color: "text-blue-600 dark:text-blue-500" },
    { title: "Earnings", value: DEMO_STATS.earnings, icon: DollarSign, color: "text-amber-500 dark:text-amber-400", prefix: "$" },
    { title: "This Week", value: DEMO_STATS.publishedThisWeek, icon: TrendingUp, color: "text-cyan-500 dark:text-cyan-400" },
    { title: "Failed", value: DEMO_STATS.failed, icon: AlertOctagon, color: "text-red-500 dark:text-red-400" },
  ];

  return (
    <div className="space-y-8">
      {/* Greeting Banner */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="text-3xl font-bold text-black dark:text-white">
            Good afternoon, Jess
          </h1>
          <p className="mt-2 text-themed-muted">
            Here&apos;s your content performance at a glance.
          </p>
        </div>
        <div className="flex items-center gap-3">
          <Button variant="ghost" size="sm" className="border border-themed">
            <RefreshCw className="h-4 w-4 mr-2" />
            Refresh Views
          </Button>
          <span className="text-xs text-themed-dim">3/3 remaining</span>
        </div>
      </div>

      {/* Stat Cards */}
      <div data-tutorial="stat-cards" className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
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
                  <p className="mt-0.5 text-2xl font-bold tracking-tight text-themed">
                    {stat.prefix ?? ""}{stat.value.toLocaleString()}
                  </p>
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
              <span className="text-xl font-bold text-themed">{DEMO_STATS.instagramViews.toLocaleString()}</span>
            </div>
            <div className="flex items-center gap-3">
              <div className="flex items-center gap-2">
                <TikTokIcon className="h-4 w-4 text-themed" />
                <span className="text-sm text-themed-muted">TikTok</span>
              </div>
              <span className="text-xl font-bold text-themed">{DEMO_STATS.tiktokViews.toLocaleString()}</span>
            </div>
          </div>
          <ResponsiveContainer width="100%" height={200}>
            <AreaChart data={demoViewsData}>
              <defs>
                <linearGradient id="demoIgGrad" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="5%" stopColor="#2563eb" stopOpacity={0.3} />
                  <stop offset="95%" stopColor="#2563eb" stopOpacity={0} />
                </linearGradient>
                <linearGradient id="demoTtGrad" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="5%" stopColor="#06b6d4" stopOpacity={0.3} />
                  <stop offset="95%" stopColor="#06b6d4" stopOpacity={0} />
                </linearGradient>
              </defs>
              <CartesianGrid strokeDasharray="3 3" stroke="var(--glass-border)" />
              <XAxis dataKey="date" tick={{ fill: "var(--glass-text-muted)", fontSize: 11 }} axisLine={false} tickLine={false} interval={6} />
              <YAxis tick={{ fill: "var(--glass-text-muted)", fontSize: 11 }} axisLine={false} tickLine={false} tickFormatter={(v) => `${(v / 1000).toFixed(0)}K`} />
              <Tooltip contentStyle={chartTooltipStyle} />
              <Area type="monotone" dataKey="instagram" stroke="#2563eb" fill="url(#demoIgGrad)" strokeWidth={2} dot={false} />
              <Area type="monotone" dataKey="tiktok" stroke="#06b6d4" fill="url(#demoTtGrad)" strokeWidth={2} dot={false} />
            </AreaChart>
          </ResponsiveContainer>
        </GlassCard>

        {/* Engagement Summary */}
        <GlassCard>
          <div className="flex items-center gap-3 mb-6 pb-4 border-b border-themed">
            <TrendingUp className="text-cyan-500 dark:text-cyan-400 h-5 w-5" />
            <h2 className="text-lg font-semibold text-themed">Engagement Summary</h2>
          </div>
          <div className="grid grid-cols-2 gap-4">
            {[
              { label: "Total Views", value: formatNumber(DEMO_STATS.totalViews) },
              { label: "Total Likes", value: formatNumber(DEMO_STATS.totalLikes) },
              { label: "Total Comments", value: formatNumber(DEMO_STATS.totalComments) },
              { label: "Unique Videos", value: formatNumber(DEMO_STATS.platformPostCount) },
            ].map((item) => (
              <div key={item.label} className="rounded-xl bg-black/5 dark:bg-white/5 border border-themed p-4 text-center">
                <p className="text-2xl font-bold text-themed">{item.value}</p>
                <p className="text-xs text-themed-dim mt-1">{item.label}</p>
              </div>
            ))}
          </div>
          <div className="mt-4 rounded-xl bg-gradient-to-r from-amber-500/10 to-orange-500/10 border border-amber-500/20 p-4 text-center">
            <p className="text-sm text-themed-muted">Total Earnings</p>
            <p className="text-3xl font-bold text-amber-500 dark:text-amber-400 mt-1">
              ${DEMO_STATS.earnings.toLocaleString()}
            </p>
          </div>
        </GlassCard>
      </div>

      {/* Views by Campaign */}
      <GlassCard>
        <div className="flex items-center justify-between mb-6 pb-4 border-b border-themed">
          <div className="flex items-center gap-3">
            <Folders className="text-blue-500 dark:text-blue-400 h-5 w-5" />
            <h2 className="text-lg font-semibold text-themed">Views by Campaign</h2>
          </div>
          <div className="flex items-center gap-1 rounded-lg bg-black/5 dark:bg-white/5 border border-themed p-1">
            {["7d", "30d", "90d"].map((range) => (
              <button
                key={range}
                className={`px-3 py-1 text-xs font-medium rounded-md transition-colors ${
                  range === "30d" ? "bg-blue-600 text-white" : "text-themed-muted hover:text-themed"
                }`}
              >
                {range}
              </button>
            ))}
          </div>
        </div>
        <ResponsiveContainer width="100%" height={250}>
          <LineChart data={demoCampaignViewsData}>
            <CartesianGrid strokeDasharray="3 3" stroke="var(--glass-border)" />
            <XAxis dataKey="date" tick={{ fill: "var(--glass-text-muted)", fontSize: 11 }} axisLine={false} tickLine={false} interval={6} />
            <YAxis tick={{ fill: "var(--glass-text-muted)", fontSize: 11 }} axisLine={false} tickLine={false} tickFormatter={(v) => `${(v / 1000).toFixed(0)}K`} />
            <Tooltip contentStyle={chartTooltipStyle} />
            {DEMO_CAMPAIGNS.map((campaign) => (
              <Line key={campaign.id} type="monotone" dataKey={campaign.name} stroke={campaign.color} strokeWidth={2} dot={false} />
            ))}
          </LineChart>
        </ResponsiveContainer>
        <div className="flex flex-wrap items-center gap-4 mt-4 pt-4 border-t border-themed">
          {DEMO_CAMPAIGNS.map((campaign) => (
            <div key={campaign.id} className="flex items-center gap-2">
              <span className="inline-block h-3 w-3 rounded-full" style={{ backgroundColor: campaign.color }} />
              <span className="text-xs text-themed-muted">{campaign.name}</span>
            </div>
          ))}
        </div>
      </GlassCard>

      {/* Recent Activity */}
      <div data-tutorial="recent-activity">
        <GlassCard>
          <div className="flex items-center gap-3 mb-6 pb-4 border-b border-themed">
            <Activity className="text-blue-600 dark:text-blue-500" />
            <h2 className="text-lg font-semibold text-themed">Recent Activity</h2>
          </div>
          <div className="space-y-3">
            {DEMO_RECENT_POSTS.map((post) => (
              <div key={post.id} className="flex items-center justify-between p-3 rounded-xl bg-black/[0.02] dark:bg-white/[0.02] border border-themed hover:bg-black/[0.04] dark:hover:bg-white/[0.04] transition-colors">
                <div className="flex items-center gap-3">
                  <div className="h-10 w-10 rounded-xl bg-black/5 dark:bg-white/5 border border-themed flex items-center justify-center">
                    <VideoIcon className="h-4 w-4 text-themed-muted" />
                  </div>
                  <div className="min-w-0">
                    <p className="text-sm font-medium text-themed truncate max-w-[220px] lg:max-w-[350px]">{post.caption}</p>
                    <div className="flex items-center gap-2 mt-0.5">
                      {post.platform === "instagram" ? (
                        <Instagram className="h-3 w-3 text-blue-400" />
                      ) : (
                        <TikTokIcon className="h-3 w-3 text-themed-muted" />
                      )}
                      <span className="text-xs text-themed-dim">{new Date(post.scheduledAt).toLocaleDateString()}</span>
                      {post.views > 0 && (
                        <span className="text-xs text-themed-dim flex items-center gap-1">
                          <Eye className="h-3 w-3" />{formatNumber(post.views)}
                        </span>
                      )}
                    </div>
                  </div>
                </div>
                <span className={cn(
                  "text-xs font-semibold px-2.5 py-1 rounded-full shrink-0",
                  post.status === "PUBLISHED" && "bg-emerald-500/20 text-emerald-500",
                  post.status === "SCHEDULED" && "bg-blue-500/20 text-blue-500",
                  post.status === "FAILED" && "bg-red-500/20 text-red-500",
                )}>
                  {post.status}
                </span>
              </div>
            ))}
          </div>
        </GlassCard>
      </div>

      {/* Quick Actions */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <GlassCard className="flex items-center gap-4 p-5 cursor-pointer hover:bg-black/[0.03] dark:hover:bg-white/[0.03] transition-colors">
          <div className="rounded-xl p-3 bg-blue-600/10 border border-blue-600/20 text-blue-600 dark:text-blue-500">
            <PlusCircle className="h-5 w-5" />
          </div>
          <div>
            <p className="font-medium text-themed">Create Post</p>
            <p className="text-xs text-themed-dim">Schedule a new post</p>
          </div>
        </GlassCard>
        <GlassCard className="flex items-center gap-4 p-5 cursor-pointer hover:bg-black/[0.03] dark:hover:bg-white/[0.03] transition-colors">
          <div className="rounded-xl p-3 bg-blue-500/10 border border-blue-500/20 text-blue-500 dark:text-blue-400">
            <Folders className="h-5 w-5" />
          </div>
          <div>
            <p className="font-medium text-themed">Campaigns</p>
            <p className="text-xs text-themed-dim">Manage your campaigns</p>
          </div>
        </GlassCard>
        <GlassCard className="flex items-center gap-4 p-5 cursor-pointer hover:bg-black/[0.03] dark:hover:bg-white/[0.03] transition-colors">
          <div className="rounded-xl p-3 bg-blue-500/10 border border-blue-500/20 text-blue-500 dark:text-blue-400">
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

function CampaignsView() {
  const totalVideos = 38;
  const totalPublished = 34;
  const igPosts = 22;
  const ttPosts = 16;

  return (
    <div className="space-y-8">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="text-3xl font-bold text-black dark:text-white">Campaigns</h1>
          <p className="mt-2 text-themed-muted">Track your posts and manage your campaigns.</p>
        </div>
        <Button data-tutorial="new-campaign-btn" variant="primary">
          <Plus className="w-4 h-4 mr-2" />
          New Campaign
        </Button>
      </div>

      {/* Campaign count bar */}
      <div className="flex items-center gap-3 px-4 py-2 rounded-xl bg-blue-500/10 border border-blue-500/20 w-fit">
        <span className="text-xs font-semibold whitespace-nowrap text-blue-600 dark:text-blue-400">
          3/5 campaigns
        </span>
        <div className="w-28 h-1 rounded-full bg-black/10 dark:bg-white/10 overflow-hidden">
          <div className="h-full rounded-full bg-blue-500 transition-all duration-300" style={{ width: "60%" }} />
        </div>
      </div>

      {/* Analytics Section */}
      <GlassCard className="p-6 space-y-6">
        {/* Stats row */}
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
          {([
            { label: "Total Videos", value: totalVideos, color: "text-blue-500", renderIcon: () => <VideoIcon className="w-4 h-4" /> },
            { label: "Published", value: totalPublished, color: "text-emerald-400", renderIcon: () => <CheckCircle2 className="w-4 h-4" /> },
            { label: "Instagram", value: igPosts, color: "text-blue-400", renderIcon: () => <Instagram className="w-4 h-4" /> },
            { label: "TikTok", value: ttPosts, color: "text-themed", renderIcon: () => <TikTokIcon className="w-4 h-4" /> },
          ] as const).map((stat) => (
            <div key={stat.label} className="bg-black/5 dark:bg-white/5 border border-black/5 dark:border-white/5 rounded-xl p-4 flex items-center gap-3">
              <div className={`shrink-0 ${stat.color}`}>
                {stat.renderIcon()}
              </div>
              <div>
                <p className="text-xs text-themed-dim">{stat.label}</p>
                <p className="text-2xl font-bold text-themed">{stat.value}</p>
              </div>
            </div>
          ))}
        </div>

        {/* Chart controls */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <h2 className="text-sm font-semibold text-themed-muted uppercase tracking-wider">Post Activity</h2>
          <div className="flex gap-2">
            <div className="flex gap-1 p-1 bg-black/5 dark:bg-white/5 border border-black/5 dark:border-white/5 rounded-xl">
              {["All", "Instagram", "TikTok"].map((p) => (
                <button key={p} className={`px-3 py-1 rounded-lg text-xs font-medium transition-all ${p === "All" ? "bg-black/10 dark:bg-white/10 text-themed" : "text-themed-dim hover:text-themed-muted"}`}>
                  {p}
                </button>
              ))}
            </div>
            <div className="flex gap-1 p-1 bg-black/5 dark:bg-white/5 border border-black/5 dark:border-white/5 rounded-xl">
              {["7d", "30d", "90d"].map((r) => (
                <button key={r} className={`px-3 py-1 rounded-lg text-xs font-medium transition-all ${r === "30d" ? "bg-black/10 dark:bg-white/10 text-themed" : "text-themed-dim hover:text-themed-muted"}`}>
                  {r}
                </button>
              ))}
            </div>
          </div>
        </div>

        {/* Placeholder chart */}
        <div className="h-52 flex items-end justify-around gap-1 px-2">
          {Array.from({ length: 30 }, (_, i) => {
            const igH = Math.max(4, Math.sin(i * 0.5) * 25 + 35);
            const ttH = Math.max(4, Math.cos(i * 0.4) * 20 + 25);
            return (
              <div key={i} className="flex-1 flex flex-col gap-0.5 items-stretch">
                <div className="rounded-t-sm bg-blue-500/40" style={{ height: `${igH}%` }} />
                <div className="rounded-b-sm bg-blue-400/25" style={{ height: `${ttH}%` }} />
              </div>
            );
          })}
        </div>
      </GlassCard>

      {/* Campaign grid */}
      <div>
        <h2 className="text-lg font-semibold text-themed-muted mb-4">Your Campaigns</h2>
        <div data-tutorial="campaign-list" className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
          {DEMO_CAMPAIGNS.map((campaign, i) => {
            const accounts = DEMO_CAMPAIGN_ACCOUNTS.filter((a) => a.campaignId === campaign.id);
            return (
              <motion.div
                key={campaign.id}
                initial={{ opacity: 0, scale: 0.95 }}
                animate={{ opacity: 1, scale: 1 }}
                transition={{ delay: i * 0.05 }}
              >
                <GlassCard className="h-full flex flex-col p-6 hover:border-black/20 hover:dark:border-white/20 transition-colors cursor-pointer">
                  <div className="w-full h-1 rounded-full mb-5 opacity-80" style={{ backgroundColor: campaign.color }} />
                  <div className="flex items-start justify-between mb-4">
                    <div>
                      <h3 className="text-lg font-bold text-themed">{campaign.name}</h3>
                      {campaign.description && (
                        <p className="text-sm text-themed-dim mt-1 line-clamp-2">{campaign.description}</p>
                      )}
                    </div>
                    <div className="w-3 h-3 rounded-full shrink-0 mt-1.5" style={{ backgroundColor: campaign.color }} />
                  </div>
                  <div className="flex-1 space-y-3">
                    <div className="flex items-center gap-2 text-sm text-themed-muted">
                      <CalendarClock className="w-4 h-4 text-blue-400" />
                      <span>{campaign.scheduledPosts} scheduled posts</span>
                    </div>
                    <div className="flex flex-wrap gap-2">
                      {accounts.map((account) => (
                        <div key={account.id} className="flex items-center gap-1.5 bg-black/5 dark:bg-white/5 border border-themed rounded-full px-2.5 py-1 text-xs text-themed-muted">
                          {account.platform === "instagram" ? (
                            <Instagram className="w-3 h-3 text-blue-400" />
                          ) : (
                            <TikTokIcon className="w-3 h-3" />
                          )}
                          @{account.username}
                        </div>
                      ))}
                    </div>
                  </div>
                </GlassCard>
              </motion.div>
            );
          })}
        </div>
      </div>
    </div>
  );
}

function CampaignDetailView() {
  const d = DEMO_CAMPAIGN_DETAIL;
  const accentColor = d.color;

  return (
    <div className="space-y-8">
      {/* Header */}
      <div>
        <div className="inline-flex items-center gap-1.5 text-sm text-themed-dim mb-4">
          <ChevronLeft className="w-4 h-4" />
          Campaigns
        </div>
        <div className="flex items-center gap-4">
          <div className="w-4 h-12 rounded-full shrink-0" style={{ backgroundColor: accentColor }} />
          <div>
            <h1 className="text-3xl font-bold text-black dark:text-white">{d.name}</h1>
            <p className="mt-1 text-themed-dim">{d.description}</p>
          </div>
        </div>
      </div>

      {/* Default Hashtags */}
      <GlassCard className="p-4">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Hash className="w-4 h-4 text-blue-500" />
            <span className="text-sm font-medium text-themed-muted">Default Hashtags</span>
          </div>
          <span className="text-xs text-themed-dim flex items-center gap-1 cursor-pointer">
            <Pencil className="w-3 h-3" /> Edit
          </span>
        </div>
        <p className="mt-1 text-sm text-themed-dim">{d.defaultHashtags}</p>
      </GlassCard>

      {/* Daily Video Target */}
      <GlassCard className="p-4">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <CalendarClock className="w-4 h-4 text-blue-500" />
            <span className="text-sm font-medium text-themed-muted">Daily Video Target</span>
          </div>
          <span className="text-xs text-themed-dim flex items-center gap-1 cursor-pointer">
            <Pencil className="w-3 h-3" /> Edit
          </span>
        </div>
        <p className="mt-1 text-sm text-themed-dim">{d.dailyVideos} videos per day</p>
      </GlassCard>

      {/* Stats */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4" data-tutorial="campaign-stats">
        {[
          { label: "Published", value: d.publishedCount, icon: CheckCircle2, color: "text-emerald-400", bg: "bg-emerald-400/10" },
          { label: "Scheduled", value: d.scheduledCount, icon: CalendarClock, color: "text-blue-400", bg: "bg-blue-400/10" },
          { label: "Failed", value: d.failedCount, icon: AlertOctagon, color: "text-red-400", bg: "bg-red-400/10" },
          { label: "Total Earnings", value: `$${d.grandTotal.toLocaleString()}`, icon: DollarSign, color: "text-emerald-400", bg: "bg-emerald-400/10" },
        ].map((stat, i) => {
          const Icon = stat.icon;
          return (
            <motion.div key={stat.label} initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: i * 0.07 }}>
              <GlassCard className="flex items-center gap-4 p-5">
                <div className={`p-3 rounded-xl ${stat.bg} border border-black/5 dark:border-white/5`}>
                  <Icon className={`w-5 h-5 ${stat.color}`} />
                </div>
                <div>
                  <p className="text-xs text-themed-dim">{stat.label}</p>
                  <p className="text-2xl font-bold text-themed">{stat.value}</p>
                </div>
              </GlassCard>
            </motion.div>
          );
        })}
      </div>

      {/* Activity Chart */}
      <GlassCard className="p-6 space-y-5">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <h2 className="text-base font-semibold text-themed">Post Activity</h2>
          <div className="flex gap-2">
            <div className="flex gap-1 p-1 bg-black/5 dark:bg-white/5 border border-black/5 dark:border-white/5 rounded-xl">
              {["All", "Instagram", "TikTok"].map((p) => (
                <button key={p} className={`px-3 py-1 rounded-lg text-xs font-medium transition-all ${p === "All" ? "bg-black/10 dark:bg-white/10 text-themed" : "text-themed-dim hover:text-themed-muted"}`}>
                  {p}
                </button>
              ))}
            </div>
            <div className="flex gap-1 p-1 bg-black/5 dark:bg-white/5 border border-black/5 dark:border-white/5 rounded-xl">
              {["7d", "30d", "90d"].map((r) => (
                <button key={r} className={`px-3 py-1 rounded-lg text-xs font-medium transition-all ${r === "30d" ? "bg-black/10 dark:bg-white/10 text-themed" : "text-themed-dim hover:text-themed-muted"}`}>
                  {r}
                </button>
              ))}
            </div>
          </div>
        </div>
        <div className="h-52">
          <ResponsiveContainer width="100%" height="100%">
            <BarChart data={demoActivityData}>
              <defs>
                <linearGradient id="demoActivityGrad" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="5%" stopColor="#6366f1" stopOpacity={0.6} />
                  <stop offset="95%" stopColor="#6366f1" stopOpacity={0.1} />
                </linearGradient>
              </defs>
              <CartesianGrid strokeDasharray="3 3" stroke="var(--glass-border)" />
              <XAxis dataKey="date" tick={{ fill: "var(--glass-text-muted)", fontSize: 11 }} axisLine={false} tickLine={false} interval={6} />
              <YAxis tick={{ fill: "var(--glass-text-muted)", fontSize: 11 }} axisLine={false} tickLine={false} allowDecimals={false} />
              <Tooltip contentStyle={chartTooltipStyle} />
              <Bar dataKey="posts" fill="url(#demoActivityGrad)" radius={[4, 4, 0, 0]} />
            </BarChart>
          </ResponsiveContainer>
        </div>
      </GlassCard>

      {/* Scheduled Posts */}
      <div data-tutorial="campaign-posts">
        <h2 className="text-xl font-bold text-themed mb-5">Scheduled Posts</h2>
        <div className="space-y-3">
          {DEMO_RECENT_POSTS.map((post) => (
            <div key={post.id} className="flex items-center justify-between p-3 rounded-xl bg-black/[0.02] dark:bg-white/[0.02] border border-themed hover:bg-black/[0.04] dark:hover:bg-white/[0.04] transition-colors">
              <div className="flex items-center gap-3">
                <div className="h-10 w-10 rounded-xl bg-black/5 dark:bg-white/5 border border-themed flex items-center justify-center">
                  <VideoIcon className="h-4 w-4 text-themed-muted" />
                </div>
                <div className="min-w-0">
                  <p className="text-sm font-medium text-themed truncate max-w-[220px] lg:max-w-[350px]">{post.caption}</p>
                  <div className="flex items-center gap-2 mt-0.5">
                    {post.platform === "instagram" ? (
                      <Instagram className="h-3 w-3 text-blue-400" />
                    ) : (
                      <TikTokIcon className="h-3 w-3 text-themed-muted" />
                    )}
                    <span className="text-xs text-themed-dim">{new Date(post.scheduledAt).toLocaleDateString()}</span>
                    {post.views > 0 && (
                      <span className="text-xs text-themed-dim flex items-center gap-1">
                        <Eye className="h-3 w-3" />{formatNumber(post.views)}
                      </span>
                    )}
                  </div>
                </div>
              </div>
              <span className={cn(
                "text-xs font-semibold px-2.5 py-1 rounded-full shrink-0",
                post.status === "PUBLISHED" && "bg-emerald-500/20 text-emerald-500",
                post.status === "SCHEDULED" && "bg-blue-500/20 text-blue-500",
                post.status === "FAILED" && "bg-red-500/20 text-red-500",
              )}>
                {post.status}
              </span>
            </div>
          ))}
        </div>
      </div>

      {/* Revenue Tracking */}
      <GlassCard className="p-6">
        <div className="flex items-center justify-between mb-5">
          <div className="flex items-center gap-3">
            <div className="p-2 rounded-xl bg-emerald-500/10 border border-emerald-500/20">
              <DollarSign className="w-5 h-5 text-emerald-400" />
            </div>
            <h2 className="text-base font-semibold text-themed">Revenue Tracking</h2>
          </div>
          <span className="flex items-center gap-1.5 text-xs text-themed-muted border border-themed rounded-lg px-3 py-1.5 cursor-pointer">
            <Pencil className="w-3.5 h-3.5" /> Edit
          </span>
        </div>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
          {/* Settings */}
          <div className="space-y-4">
            <div>
              <label className="text-xs text-themed-dim mb-1.5 block">Base pay per video</label>
              <p className="text-2xl font-bold text-themed">${d.paymentPerVideo.toFixed(2)}</p>
            </div>
            <div>
              <label className="text-xs text-themed-dim mb-2 block">View pay tiers</label>
              <div className="space-y-1.5">
                {d.viewBonusTiers.map((tier, i) => (
                  <div key={i} className="flex items-center gap-3 text-sm">
                    <div className="flex items-center gap-1.5 text-themed-muted">
                      <Eye className="w-3.5 h-3.5 text-blue-500" />
                      <span>{formatNumber(tier.views)} views</span>
                    </div>
                    <span className="text-themed-dim">&rarr;</span>
                    <span className="text-emerald-400 font-medium">${tier.bonus.toFixed(2)}</span>
                  </div>
                ))}
              </div>
            </div>
          </div>
          {/* Earnings breakdown */}
          <div className="bg-black/[0.03] dark:bg-white/[0.03] border border-black/5 dark:border-white/5 rounded-xl p-4 space-y-3">
            <h3 className="text-xs text-themed-dim uppercase tracking-wider mb-3">Earnings breakdown</h3>
            <div className="space-y-2">
              <div className="flex justify-between items-center text-sm">
                <div className="flex items-center gap-2 text-themed-muted">
                  <span className="text-xs px-2 py-0.5 rounded-md bg-black/5 dark:bg-white/5 border border-themed font-medium">Base</span>
                  <span>6 videos x $45.00</span>
                </div>
                <span className="text-themed font-medium">$270.00</span>
              </div>
              <div className="flex justify-between items-center text-sm">
                <div className="flex items-center gap-2 text-themed-muted">
                  <span className="text-xs px-2 py-0.5 rounded-md bg-emerald-500/10 border border-emerald-500/20 text-emerald-400 font-medium">100K+</span>
                  <span>8 videos x $100.00</span>
                </div>
                <span className="text-emerald-400 font-medium">$800.00</span>
              </div>
              <div className="flex justify-between items-center text-sm">
                <div className="flex items-center gap-2 text-themed-muted">
                  <span className="text-xs px-2 py-0.5 rounded-md bg-emerald-500/10 border border-emerald-500/20 text-emerald-400 font-medium">500K+</span>
                  <span>4 videos x $250.00</span>
                </div>
                <span className="text-emerald-400 font-medium">$1,000.00</span>
              </div>
            </div>
            <div className="border-t border-themed pt-3 flex justify-between">
              <span className="font-semibold text-themed-muted">Total Earned</span>
              <span className="font-bold text-xl text-emerald-400">${d.grandTotal.toLocaleString()}.00</span>
            </div>
          </div>
        </div>
      </GlassCard>

      {/* Connected Accounts */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4" data-tutorial="campaign-accounts">
        {/* Instagram */}
        <GlassCard className="p-5">
          <div className="flex items-center justify-between mb-4">
            <div className="flex items-center gap-3">
              <div className="p-2 rounded-xl bg-gradient-to-br from-blue-600/20 to-blue-500/20 border border-themed">
                <Instagram className="w-5 h-5 text-blue-400" />
              </div>
              <h3 className="font-semibold text-themed">Instagram</h3>
            </div>
            <span className="flex items-center gap-1.5 text-xs text-blue-400 border border-blue-500/20 rounded-lg px-2.5 py-1.5 cursor-pointer">
              <Plus className="w-3.5 h-3.5" /> Connect
            </span>
          </div>
          <div className="space-y-2">
            {d.accounts.filter((a) => a.platform === "instagram").map((a) => (
              <div key={a.id} className="p-3 rounded-xl bg-black/5 dark:bg-white/5 border border-black/5 dark:border-white/5">
                <div className="flex items-center gap-2">
                  <div className="w-1.5 h-1.5 rounded-full bg-emerald-400" />
                  <span className="text-sm text-themed-muted">@{a.username}</span>
                </div>
              </div>
            ))}
          </div>
        </GlassCard>

        {/* TikTok */}
        <GlassCard className="p-5">
          <div className="flex items-center justify-between mb-4">
            <div className="flex items-center gap-3">
              <div className="p-2 rounded-xl bg-black/5 dark:bg-white/5 border border-themed">
                <TikTokIcon className="w-5 h-5 text-themed" />
              </div>
              <h3 className="font-semibold text-themed">TikTok</h3>
            </div>
            <span className="flex items-center gap-1.5 text-xs text-blue-400 border border-blue-500/20 rounded-lg px-2.5 py-1.5 cursor-pointer">
              <Plus className="w-3.5 h-3.5" /> Connect
            </span>
          </div>
          <div className="space-y-2">
            {d.accounts.filter((a) => a.platform === "tiktok").map((a) => (
              <div key={a.id} className="p-3 rounded-xl bg-black/5 dark:bg-white/5 border border-black/5 dark:border-white/5">
                <div className="flex items-center gap-2">
                  <div className="w-1.5 h-1.5 rounded-full bg-emerald-400" />
                  <span className="text-sm text-themed-muted">@{a.username}</span>
                </div>
              </div>
            ))}
          </div>
        </GlassCard>
      </div>
    </div>
  );
}

function CreatePostView() {
  const demoCampaigns = DEMO_CAMPAIGNS;
  const demoAccounts = DEMO_CAMPAIGN_DETAIL.accounts;

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex items-start justify-between gap-4">
        <div>
          <h1 className="text-3xl font-bold text-black dark:text-white">Post Planner</h1>
          <p className="mt-2 text-themed-muted">Plan your content calendar and schedule videos across platforms.</p>
        </div>
        {/* Daily upload counter */}
        <div className="shrink-0 flex items-center gap-4 bg-black/5 dark:bg-white/5 border border-themed rounded-xl px-5 py-2">
          <span className="text-xs text-themed-muted whitespace-nowrap">Videos today</span>
          <div className="w-32 h-1 rounded-full bg-black/10 dark:bg-white/10 overflow-hidden">
            <div className="h-full rounded-full bg-blue-500 transition-all duration-300" style={{ width: "20%" }} />
          </div>
          <span className="text-xs font-semibold tabular-nums text-themed">1/5</span>
        </div>
      </div>

      {/* Performance Graph */}
      <GlassCard className="p-5">
        <div className="flex items-center justify-between mb-4">
          <h2 className="text-sm font-semibold text-themed-muted uppercase tracking-wider">Post Activity</h2>
          <div className="flex gap-2">
            <div className="flex gap-1 p-1 bg-black/5 dark:bg-white/5 border border-black/5 dark:border-white/5 rounded-xl">
              {["7d", "30d", "90d"].map((r) => (
                <button key={r} className={`px-3 py-1 rounded-lg text-xs font-medium transition-all ${r === "30d" ? "bg-black/10 dark:bg-white/10 text-themed" : "text-themed-dim hover:text-themed-muted"}`}>
                  {r}
                </button>
              ))}
            </div>
          </div>
        </div>
        <div className="h-32">
          <ResponsiveContainer width="100%" height="100%">
            <AreaChart data={demoPostActivityData}>
              <defs>
                <linearGradient id="demoPostGrad" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="5%" stopColor="#2563eb" stopOpacity={0.3} />
                  <stop offset="95%" stopColor="#2563eb" stopOpacity={0} />
                </linearGradient>
              </defs>
              <CartesianGrid strokeDasharray="3 3" stroke="var(--glass-border)" />
              <XAxis dataKey="date" tick={{ fill: "var(--glass-text-muted)", fontSize: 10 }} axisLine={false} tickLine={false} interval={3} />
              <YAxis tick={{ fill: "var(--glass-text-muted)", fontSize: 10 }} axisLine={false} tickLine={false} allowDecimals={false} />
              <Tooltip contentStyle={chartTooltipStyle} />
              <Area type="monotone" dataKey="posts" stroke="#2563eb" fill="url(#demoPostGrad)" strokeWidth={2} dot={false} />
            </AreaChart>
          </ResponsiveContainer>
        </div>
      </GlassCard>

      {/* Post creation form - 3-column layout */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        {/* Left column - Video upload */}
        <div data-tutorial="post-video-upload">
          <GlassCard className="p-6 h-full">
            <h3 className="text-sm font-semibold text-themed mb-4 flex items-center gap-2">
              <VideoIcon className="w-4 h-4 text-blue-500" />
              Upload Video
            </h3>
            <div className="border-2 border-dashed border-black/10 dark:border-white/10 rounded-xl p-8 text-center hover:border-blue-500/30 transition-colors cursor-pointer">
              <Upload className="h-10 w-10 text-themed-muted mx-auto mb-3" />
              <p className="text-sm font-medium text-themed">Drag & drop your video here</p>
              <p className="text-xs text-themed-muted mt-1">MP4, MOV, up to 500MB</p>
              <button className="mt-4 text-sm text-blue-500 font-semibold hover:text-blue-400 transition-colors">
                Browse Files
              </button>
            </div>
            <div className="mt-4 flex items-center gap-3 text-xs text-themed-dim">
              <div className="flex-1 h-px bg-themed" />
              <span>or</span>
              <div className="flex-1 h-px bg-themed" />
            </div>
            <button className="mt-3 w-full text-sm text-themed-muted border border-themed rounded-xl py-2.5 flex items-center justify-center gap-2 hover:border-blue-500/30 transition-colors">
              <Sparkles className="w-4 h-4" />
              Paste Google Drive link
            </button>
          </GlassCard>
        </div>

        {/* Center column - Post details */}
        <div data-tutorial="post-caption" className="space-y-4">
          <GlassCard className="p-5">
            <label className="text-sm font-semibold text-themed block mb-2 flex items-center gap-2">
              Caption
            </label>
            <div className="bg-black/5 dark:bg-white/5 border border-themed rounded-xl p-3 text-sm text-themed min-h-[100px]">
              5 study hacks that changed my GPA forever! Which one are you trying first? 🔥
            </div>
            <div className="flex items-center justify-between mt-2">
              <span className="text-xs text-themed-dim">72 / 2,200</span>
            </div>
          </GlassCard>

          <GlassCard className="p-5">
            <label className="text-sm font-semibold text-themed block mb-2 flex items-center gap-2">
              <Hash className="w-4 h-4 text-blue-500" />
              Hashtags
            </label>
            <div className="bg-black/5 dark:bg-white/5 border border-themed rounded-xl p-3 text-sm text-themed-muted">
              #study #college #productivity #studytips #gpa
            </div>
            <span className="text-xs text-themed-dim mt-2 block">5 / 5 hashtags</span>
          </GlassCard>
        </div>

        {/* Right column - Schedule + Campaign */}
        <div className="space-y-4">
          {/* Campaign selector */}
          <div data-tutorial="post-accounts">
            <GlassCard className="p-5">
              <label className="text-sm font-semibold text-themed block mb-3">Campaign</label>
              <div className="bg-black/5 dark:bg-white/5 border border-themed rounded-xl p-3 flex items-center justify-between cursor-pointer">
                <div className="flex items-center gap-2">
                  <div className="w-3 h-3 rounded-full" style={{ backgroundColor: "#6366f1" }} />
                  <span className="text-sm text-themed">Study Content</span>
                </div>
                <ChevronRight className="w-4 h-4 text-themed-dim rotate-90" />
              </div>

              <label className="text-sm font-semibold text-themed block mt-4 mb-3">Post To</label>
              <div className="space-y-2">
                {demoAccounts.map((acc) => (
                  <div key={acc.id} className="flex items-center gap-3 p-2.5 rounded-xl bg-blue-500/10 border border-blue-500/20">
                    <div className="h-5 w-5 rounded border-2 border-blue-500 bg-blue-500 flex items-center justify-center">
                      <CheckCircle2 className="h-3 w-3 text-white" />
                    </div>
                    <div className="flex items-center gap-1.5 flex-1">
                      {acc.platform === "instagram" ? (
                        <Instagram className="w-3.5 h-3.5 text-blue-400" />
                      ) : (
                        <TikTokIcon className="w-3.5 h-3.5 text-themed-muted" />
                      )}
                      <span className="text-sm text-themed">@{acc.username}</span>
                    </div>
                    <span className="text-xs text-themed-muted capitalize">{acc.platform}</span>
                  </div>
                ))}
              </div>
            </GlassCard>
          </div>

          {/* Schedule */}
          <div data-tutorial="post-schedule">
            <GlassCard className="p-5">
              <label className="text-sm font-semibold text-themed block mb-3">Schedule</label>
              <div className="flex items-center gap-3 p-3 rounded-xl bg-black/5 dark:bg-white/5 border border-themed">
                <Clock className="h-4 w-4 text-blue-500" />
                <span className="text-sm text-themed">April 5, 2026 at 2:00 PM</span>
              </div>
              <div className="flex flex-wrap gap-2 mt-3">
                {["In 1 hour", "In 3 hours", "Tomorrow 9 AM", "Tomorrow 6 PM"].map((preset) => (
                  <button key={preset} className="text-xs text-themed-muted border border-themed rounded-lg px-2.5 py-1.5 hover:border-blue-500/30 transition-colors">
                    {preset}
                  </button>
                ))}
              </div>
            </GlassCard>
          </div>

          {/* Submit */}
          <Button
            data-tutorial="post-submit"
            variant="primary"
            className="w-full py-3 text-sm font-semibold"
          >
            <CalendarClock className="h-4 w-4 mr-2" />
            Schedule Post
          </Button>
        </div>
      </div>
    </div>
  );
}

function FinancesView() {
  const stats = [
    { label: "Total Earned", value: "$18,725", icon: DollarSign, color: "text-emerald-400" },
    { label: "This Month", value: "$4,230", icon: Calendar, color: "text-blue-500" },
    { label: "Avg per Video", value: "$22.12", icon: TrendingUp, color: "text-blue-400" },
    { label: "Total Videos", value: "847", icon: VideoIcon, color: "text-blue-400" },
  ];

  return (
    <div className="space-y-8">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="text-3xl font-bold text-black dark:text-white">Finances</h1>
          <p className="mt-2 text-themed-muted">Track your earnings across campaigns.</p>
        </div>
        <div className="flex items-center gap-2">
          <Button variant="secondary" size="sm">
            <RefreshCw className="w-4 h-4 mr-2" />
            Refresh Views
          </Button>
          <Button variant="secondary" size="sm">
            <Download className="w-4 h-4 mr-2" />
            Export CSV
          </Button>
        </div>
      </div>

      {/* Summary Cards */}
      <div data-tutorial="earnings-summary" className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        {stats.map((stat, i) => (
          <motion.div
            key={stat.label}
            initial={{ opacity: 0, y: 12 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ delay: i * 0.08 }}
          >
            <GlassCard className="p-5">
              <div className="flex items-center gap-3 mb-3">
                <div className={`p-2 rounded-xl bg-black/5 dark:bg-white/5 ${stat.color}`}>
                  <stat.icon className="w-4 h-4" />
                </div>
                <span className="text-xs text-themed-dim">{stat.label}</span>
              </div>
              <p className="text-2xl font-bold text-themed">{stat.value}</p>
            </GlassCard>
          </motion.div>
        ))}
      </div>

      {/* Earnings Chart */}
      <GlassCard className="p-6">
        <h2 className="text-lg font-semibold text-themed mb-4">Earnings Over Time</h2>
        <div className="h-52">
          <ResponsiveContainer width="100%" height="100%">
            <AreaChart data={demoEarningsData} margin={{ top: 4, right: 4, left: -20, bottom: 0 }}>
              <defs>
                <linearGradient id="demoEarningsGrad" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="5%" stopColor="#34d399" stopOpacity={0.4} />
                  <stop offset="95%" stopColor="#34d399" stopOpacity={0} />
                </linearGradient>
              </defs>
              <CartesianGrid strokeDasharray="3 3" stroke="var(--glass-border)" />
              <XAxis dataKey="week" tick={{ fill: "var(--glass-text-muted)", fontSize: 11 }} axisLine={false} tickLine={false} />
              <YAxis tick={{ fill: "var(--glass-text-muted)", fontSize: 11 }} axisLine={false} tickLine={false} tickFormatter={(v) => `$${v}`} />
              <Tooltip contentStyle={chartTooltipStyle} formatter={(value) => [`$${Number(value).toFixed(2)}`, "Earnings"]} />
              <Area type="monotone" dataKey="earnings" stroke="#34d399" strokeWidth={2} fill="url(#demoEarningsGrad)" dot={false} />
            </AreaChart>
          </ResponsiveContainer>
        </div>
      </GlassCard>

      {/* Filters */}
      <div className="flex flex-wrap items-center gap-3">
        <button className="flex items-center gap-2 px-4 py-2 rounded-xl glass-panel text-sm text-themed">
          All Campaigns
          <ChevronRight className="w-3.5 h-3.5 text-themed-dim rotate-90" />
        </button>
        <button className="flex items-center gap-2 px-4 py-2 rounded-xl glass-panel text-sm text-themed">
          <Calendar className="w-3.5 h-3.5 text-themed-dim" />
          All Time
          <ChevronRight className="w-3.5 h-3.5 text-themed-dim rotate-90" />
        </button>
        <button className="flex items-center gap-2 px-4 py-2 rounded-xl glass-panel text-sm text-themed">
          <ArrowUpDown className="w-3.5 h-3.5 text-themed-dim" />
          Most Recent
          <ChevronRight className="w-3.5 h-3.5 text-themed-dim rotate-90" />
        </button>
      </div>

      {/* Earnings Table */}
      <div data-tutorial="earnings-table">
        <GlassCard className="overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-themed">
                  <th className="text-left px-4 py-3 text-xs text-themed-dim font-medium">Date</th>
                  <th className="text-left px-4 py-3 text-xs text-themed-dim font-medium">Video</th>
                  <th className="text-left px-4 py-3 text-xs text-themed-dim font-medium">Campaign</th>
                  <th className="text-right px-4 py-3 text-xs text-themed-dim font-medium">Views</th>
                  <th className="text-right px-4 py-3 text-xs text-themed-dim font-medium">Base</th>
                  <th className="text-right px-4 py-3 text-xs text-themed-dim font-medium">Bonus</th>
                  <th className="text-right px-4 py-3 text-xs text-themed-dim font-medium">Total</th>
                </tr>
              </thead>
              <tbody>
                {DEMO_EARNINGS.map((e, i) => (
                  <motion.tr
                    key={e.id}
                    initial={{ opacity: 0 }}
                    animate={{ opacity: 1 }}
                    transition={{ delay: i * 0.02 }}
                    className="border-b border-themed last:border-0 hover:bg-black/[0.02] dark:hover:bg-white/[0.02] transition-colors cursor-pointer"
                  >
                    <td className="px-4 py-3 text-themed-muted whitespace-nowrap">
                      {new Date(e.date).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })}
                    </td>
                    <td className="px-4 py-3">
                      <div className="flex items-center gap-2">
                        <VideoIcon className="w-3.5 h-3.5 text-blue-500/70 shrink-0" />
                        <span className="text-themed truncate max-w-[180px]">{e.video}</span>
                      </div>
                    </td>
                    <td className="px-4 py-3 text-themed-muted">{e.campaign}</td>
                    <td className="px-4 py-3 text-right text-themed">
                      <span className="flex items-center justify-end gap-1">
                        <Eye className="w-3 h-3 text-themed-dim" />
                        {formatNumber(e.views)}
                      </span>
                    </td>
                    <td className="px-4 py-3 text-right text-themed-muted">${e.basePay.toFixed(2)}</td>
                    <td className="px-4 py-3 text-right">
                      {e.bonus > 0 ? (
                        <span className="text-emerald-400">${e.bonus.toFixed(2)}</span>
                      ) : (
                        <span className="text-themed-dim">&mdash;</span>
                      )}
                    </td>
                    <td className="px-4 py-3 text-right font-semibold text-themed">${e.total.toFixed(2)}</td>
                  </motion.tr>
                ))}
              </tbody>
            </table>
          </div>
        </GlassCard>
      </div>
    </div>
  );
}

// ─── Phase content renderer ───────────────────────────────────────────────

function PhaseContent({ phase }: { phase: DemoPhase }) {
  switch (phase) {
    case "dashboard":
      return <DashboardView />;
    case "campaigns":
      return <CampaignsView />;
    case "campaign-detail":
      return <CampaignDetailView />;
    case "create-post":
      return <CreatePostView />;
    case "finances":
      return <FinancesView />;
    default:
      return null;
  }
}

// ─── Main onboarding page ─────────────────────────────────────────────────

export default function OnboardingPage() {
  const router = useRouter();
  const { status } = useSession();
  const [currentPhaseIndex, setCurrentPhaseIndex] = useState(0);
  const [isSkipping, setIsSkipping] = useState(false);
  const [isFinishing, setIsFinishing] = useState(false);
  const driverRef = useRef<Driver | null>(null);

  const currentPhase = DEMO_PHASES[currentPhaseIndex];

  // Redirect unauthenticated users
  useEffect(() => {
    if (status === "unauthenticated") {
      router.push("/login");
    }
  }, [status, router]);

  const handleSkip = useCallback(async () => {
    setIsSkipping(true);
    // Destroy any active driver
    if (driverRef.current) {
      try { driverRef.current.destroy(); } catch { /* noop */ }
      driverRef.current = null;
    }
    await completeTutorialWithCleanup();
    router.push("/dashboard");
  }, [router]);

  const handleFinish = useCallback(async () => {
    setIsFinishing(true);
    if (driverRef.current) {
      try { driverRef.current.destroy(); } catch { /* noop */ }
      driverRef.current = null;
    }
    await completeTutorialWithCleanup();
    router.push("/dashboard");
  }, [router]);

  const advanceToNextPhase = useCallback(() => {
    const nextIndex = currentPhaseIndex + 1;
    if (nextIndex >= DEMO_PHASES.length) {
      handleFinish();
    } else {
      setCurrentPhaseIndex(nextIndex);
    }
  }, [currentPhaseIndex, handleFinish]);

  // Start driver.js for current phase after DOM renders
  useEffect(() => {
    if (status !== "authenticated") return;

    const timer = setTimeout(() => {
      const steps = getDemoSteps(currentPhase, currentPhaseIndex);
      if (steps.length === 0) return;

      // Destroy previous instance
      if (driverRef.current) {
        try { driverRef.current.destroy(); } catch { /* noop */ }
      }

      const isLastPhase = currentPhaseIndex === DEMO_PHASES.length - 1;

      const driverObj = driver({
        showProgress: true,
        animate: true,
        allowClose: false,
        overlayClickNext: false,
        overlayColor: "rgba(0, 0, 0, 0.75)",
        stagePadding: 8,
        stageRadius: 12,
        popoverClass: "tutorial-popover tutorial-popover-multi",
        showButtons: ["next", "previous"],
        nextBtnText: "Next",
        prevBtnText: "Back",
        doneBtnText: isLastPhase ? "Finish Tour" : "Next Section",
        progressText: "{{current}} / {{total}}",
        steps,
        onNextClick: () => {
          if (driverObj.isLastStep()) {
            driverObj.destroy();
            driverRef.current = null;
            advanceToNextPhase();
          } else {
            driverObj.moveNext();
          }
        },
        onPrevClick: () => {
          driverObj.movePrevious();
        },
        onDestroyStarted: () => {
          // Prevent closing — user must use Skip button or finish
          return false;
        },
      });

      driverRef.current = driverObj;
      driverObj.drive();
    }, 500);

    return () => {
      clearTimeout(timer);
    };
    // advanceToNextPhase and handleSkip are stable via useCallback
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentPhaseIndex, status]);

  // Cleanup on unmount
  useEffect(() => {
    return () => {
      if (driverRef.current) {
        try { driverRef.current.destroy(); } catch { /* noop */ }
      }
    };
  }, []);

  if (status === "loading") {
    return (
      <div className="min-h-screen flex items-center justify-center bg-gray-50 dark:bg-[#09090b]">
        <div className="text-center">
          <Spinner size="lg" />
          <p className="mt-4 text-themed-muted text-sm animate-pulse">
            Preparing your demo...
          </p>
        </div>
      </div>
    );
  }

  if (status === "unauthenticated") {
    return null;
  }

  return (
    <div className="min-h-screen bg-gray-50 dark:bg-[#09090b] flex">
      {/* Demo sidebar */}
      <DemoSidebar currentPhase={currentPhase} />

      {/* Main content */}
      <div className="flex-1 flex flex-col min-h-screen overflow-hidden">
        {/* Top bar with progress */}
        <div className="sticky top-0 z-[50] flex items-center justify-between px-4 sm:px-6 py-3 border-b border-white/5"
          style={{
            background: "linear-gradient(135deg, rgba(37,99,235,0.9) 0%, rgba(124,58,237,0.9) 50%, rgba(6,182,212,0.9) 100%)",
          }}
        >
          <div className="flex items-center gap-4 flex-1">
            <span className="text-white text-sm font-semibold hidden sm:inline">Tutorial Mode</span>

            {/* Progress dots */}
            <div className="flex items-center gap-2">
              {DEMO_PHASES.map((phase, i) => (
                <div key={phase} className="flex items-center gap-2">
                  <div
                    className={cn(
                      "h-2.5 w-2.5 rounded-full transition-all",
                      i < currentPhaseIndex && "bg-white",
                      i === currentPhaseIndex && "bg-white ring-2 ring-white/50 ring-offset-1 ring-offset-transparent",
                      i > currentPhaseIndex && "bg-white/30",
                    )}
                  />
                  {i < DEMO_PHASES.length - 1 && (
                    <div className={cn(
                      "h-0.5 w-4 sm:w-6 rounded-full transition-all",
                      i < currentPhaseIndex ? "bg-white/60" : "bg-white/20",
                    )} />
                  )}
                </div>
              ))}
            </div>

            <span className="text-white/70 text-xs hidden sm:inline">
              Step {currentPhaseIndex + 1} of {DEMO_PHASES.length}: {PHASE_DISPLAY_NAMES[currentPhase]}
            </span>
          </div>
        </div>

        {/* Phase content */}
        <div className="flex-1 overflow-y-auto">
          <div className="mx-auto max-w-5xl px-4 sm:px-6 lg:px-8 py-8">
            <AnimatePresence mode="wait">
              <motion.div
                key={currentPhase}
                initial={{ opacity: 0, y: 20 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -20 }}
                transition={{ duration: 0.3 }}
              >
                <PhaseContent phase={currentPhase} />
              </motion.div>
            </AnimatePresence>
          </div>
        </div>
      </div>

      {/* Skip button — fixed bottom-right */}
      <button
        onClick={handleSkip}
        disabled={isSkipping}
        className={cn(
          "fixed bottom-6 right-6 z-[100] flex items-center gap-2 px-4 py-2.5 rounded-full text-sm font-medium transition-all",
          "bg-black/40 dark:bg-white/10 backdrop-blur-md text-white/80 hover:text-white hover:bg-black/60 dark:hover:bg-white/20",
          "border border-white/10 shadow-lg",
          isSkipping && "opacity-50 cursor-not-allowed",
        )}
      >
        {isSkipping ? "Finishing..." : "Skip Tutorial"} <ChevronRight className="h-4 w-4" />
      </button>
    </div>
  );
}
