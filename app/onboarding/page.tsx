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
  Heart,
  MessageCircle,
  Download,
  Calendar,
  ArrowUpDown,
  ChevronLeft,
  Pencil,
  Zap,
  UserPlus,
  Link2,
  Play,
  Monitor,
  Layers,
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
  Legend,
} from "recharts";
import { completeTutorialWithCleanup, PHASE_ORDER, TOTAL_PHASES, PHASE_LABELS } from "@/lib/tutorial-state";
import { resolveOnboardingHome, type OnboardingSessionUser } from "@/lib/onboarding/home";
import { appendSkipToPopover } from "@/lib/onboarding/popover-skip";
import { formatNumber, formatCurrency, chartTooltipStyle } from "@/lib/format";
import { TikTokIcon } from "@/components/ui/PlatformIcon";
import { Spinner } from "@/components/ui/Spinner";
import { GlassCard } from "@/components/ui/GlassCard";
import { Button } from "@/components/ui/Button";

// ─── Types ────────────────────────────────────────────────────────────────

type DemoPhase = "dashboard" | "campaigns" | "campaign-detail" | "inspiration" | "create-post" | "finances" | "engagement";

const DEMO_PHASES: DemoPhase[] = ["dashboard", "campaigns", "campaign-detail", "inspiration", "create-post", "finances", "engagement"];

const PHASE_DISPLAY_NAMES: Record<DemoPhase, string> = {
  dashboard: "Dashboard",
  campaigns: "Campaigns",
  "campaign-detail": "Campaign Detail",
  inspiration: "Inspiration",
  "create-post": "Post Planner",
  finances: "Finances",
  engagement: "Engagement",
};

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

const demoCampaignPostActivityData = Array.from({ length: 30 }, (_, i) => ({
  date: `Mar ${i + 1}`,
  instagram: Math.max(0, Math.round(Math.sin(i * 0.5) * 2 + 3)),
  tiktok: Math.max(0, Math.round(Math.cos(i * 0.4) * 1.5 + 2)),
}));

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
  instagram: Math.floor(Math.random() * 3) + (i > 7 ? 1 : 0),
  tiktok: Math.floor(Math.random() * 2) + (i > 10 ? 1 : 0),
}));

const demoEarningsData = Array.from({ length: 12 }, (_, i) => ({
  week: `W${i + 1}`,
  earnings: Math.floor(800 + Math.random() * 600 + i * 100),
}));

const demoPostActivityData = Array.from({ length: 14 }, (_, i) => ({
  date: `Mar ${i + 1}`,
  posts: Math.floor(Math.random() * 5) + (i > 4 ? 1 : 0),
}));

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

    case "inspiration":
      return [
        {
          popover: {
            title: "Find What's Working",
            description: progressHtml("The Inspiration page surfaces proven content formats and the creators crushing your niche — so you never start from a blank page."),
            side: "over" as const,
            align: "center" as const,
          },
        },
        {
          element: '[data-tutorial="inspiration-niche"]',
          popover: {
            title: "Filter by Niche",
            description: progressHtml("Pick your niche to see formats and creators tuned to your audience. Add creators in the admin tools and we auto-enrich their videos."),
            side: "bottom" as const,
            align: "center" as const,
          },
        },
        {
          element: '[data-tutorial="inspiration-formats"]',
          popover: {
            title: "Proven Formats",
            description: progressHtml("Each card is a content format that's trending now — with example videos to model. 'Working now' shows the niches it's hot in."),
            side: "top" as const,
            align: "center" as const,
          },
        },
        {
          element: '[data-tutorial="inspiration-research"]',
          popover: {
            title: "Research Agent (Max)",
            description: progressHtml("On the Max plan, ask the research agent anything — it digs through trending videos and tells you exactly what to make next."),
            side: "top" as const,
            align: "center" as const,
          },
        },
      ];

    case "create-post":
      return [
        {
          popover: {
            title: "Plan Your Content",
            description: progressHtml("The Post Planner is your content command center — a Notion-style board where every video moves through stages from idea to posted. Nothing posts during this tour!"),
            side: "over" as const,
            align: "center" as const,
          },
        },
        {
          element: '[data-tutorial="planner-phases"]',
          popover: {
            title: "Stages, not a calendar",
            description: progressHtml("Every video lives in a stage — Not started, Filming, Editing, Feedback, Posted. Drag a card to move it forward as you work."),
            side: "bottom" as const,
            align: "center" as const,
          },
        },
        {
          element: '[data-tutorial="planner-placeholder"]',
          popover: {
            title: "Daily slots, auto-filled",
            description: progressHtml("Each morning the planner drops in empty slots matching your campaign's daily video target — so you always know how many to make. Click one to start a draft."),
            side: "bottom" as const,
            align: "start" as const,
          },
        },
        {
          element: '[data-tutorial="planner-status"]',
          popover: {
            title: "One post, every platform",
            description: progressHtml("A row publishes to Instagram, TikTok & YouTube at once — that counts as ONE post toward your daily limit. The status chip tracks publish state."),
            side: "left" as const,
            align: "start" as const,
          },
        },
        {
          element: '[data-tutorial="planner-add"]',
          popover: {
            title: "Add & schedule",
            description: progressHtml("Add a video to any stage, pick a time, and it's queued. In the real app this sends it to the publishing queue — here it's just a tour."),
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

    case "engagement":
      return [
        {
          popover: {
            title: "Engagement Warmup Bot",
            description: progressHtml("RippleUGC's warmup bot automatically engages with content on Instagram and TikTok before and after your posts go live — boosting your account's algorithmic reach."),
            side: "over" as const,
            align: "center" as const,
          },
        },
        {
          element: '[data-tutorial="engagement-explainer"]',
          popover: {
            title: "How It Works",
            description: progressHtml("The bot watches videos, likes, comments, follows, and shares — mimicking real user behavior. It runs automatically around your scheduled posts to warm up the algorithm."),
            side: "bottom" as const,
            align: "start" as const,
          },
        },
        {
          element: '[data-tutorial="engagement-stats"]',
          popover: {
            title: "Session Analytics",
            description: progressHtml("Track total warmup sessions, videos watched, average session duration, and this week's activity. All automated, zero manual effort."),
            side: "bottom" as const,
            align: "start" as const,
          },
        },
        {
          element: '[data-tutorial="engagement-sessions"]',
          popover: {
            title: "Session History",
            description: progressHtml("Every warmup session is logged with detailed action counts — watches, likes, comments, follows. You can even watch recordings of each session."),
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
  { name: "Inspiration", icon: Sparkles, phase: "inspiration" as DemoPhase },
  { name: "Post Planner", icon: ListVideo, phase: "create-post" as DemoPhase },
  { name: "Calendar", icon: CalendarDays, phase: null },
  { name: "Accounts", icon: Share2, phase: null },
  { name: "Finances", icon: DollarSign, phase: "finances" as DemoPhase },
  { name: "Engagement", icon: Zap, phase: "engagement" as DemoPhase },
];

function DemoSidebar({ currentPhase }: { currentPhase: DemoPhase }) {
  return (
    <div
      data-tutorial="demo-sidebar"
      className="hidden md:flex w-56 flex-col bg-[var(--surface)] border-r border-[var(--glass-border)]"
    >
      <div className="flex h-16 shrink-0 items-center px-5">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src="/logo-black.webp" alt="RippleUGC logo" className="h-8 dark:hidden" />
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src="/logo-white.webp" className="h-8 hidden dark:block" />
      </div>
      <nav className="flex-1 px-4 pt-4 pb-8 space-y-2">
        {SIDEBAR_ITEMS.map((item) => {
          const active =
            item.phase === currentPhase ||
            (item.phase === "campaigns" && currentPhase === "campaign-detail");
          return (
            <div
              key={item.name}
              className={cn(
                "group relative flex items-center gap-x-3 rounded-lg p-2.5 text-sm font-medium transition-colors duration-150 cursor-default",
                active ? "bg-blue-600/10 text-themed" : "text-themed-muted"
              )}
            >
              <item.icon
                className={cn(
                  "h-[18px] w-[18px] shrink-0 transition-colors",
                  active ? "text-blue-600" : "text-themed-dim"
                )}
              />
              {item.name}
            </div>
          );
        })}
      </nav>
      <div className="p-4 mt-auto">
        <div className="flex items-center gap-3 rounded-xl p-3">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src="/profile-picture.webp"
            className="h-8 w-8 rounded-lg object-cover border border-[var(--glass-border)]"
          />
          <div className="flex-1 min-w-0">
            <p className="truncate text-sm font-medium text-themed">Eason Jiang</p>
            <p className="truncate text-xs text-themed-dim">eason@rippleugc.com</p>
          </div>
        </div>
      </div>
    </div>
  );
}

// ─── Phase views ──────────────────────────────────────────────────────────

function DashboardView() {
  return (
    <div className="space-y-6">
      {/* Greeting + Actions */}
      <div className="flex flex-col sm:flex-row sm:items-end sm:justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-themed">
            Good afternoon, <span className="font-display italic text-[1.12em]">Jess</span>
          </h1>
          <p className="mt-1 text-sm text-themed-muted">
            Here&apos;s your content performance overview.
          </p>
        </div>
        <div className="flex items-center gap-3">
          <Button variant="ghost" size="sm" className="border border-themed">
            <RefreshCw className="h-4 w-4 mr-2" />
            Refresh
          </Button>
          <span className="text-xs text-themed-dim">3/3 left</span>
        </div>
      </div>

      {/* Quick Actions — above stat strip for discoverability */}
      <div data-tutorial="quick-actions" className="grid grid-cols-1 sm:grid-cols-3 gap-3">
        <motion.div whileHover={{ y: -2 }} whileTap={{ scale: 0.98 }} transition={{ type: "spring", stiffness: 400, damping: 25 }}>
          <div className="surface-card flex items-center gap-3 p-4 hover:bg-[var(--surface-hover)] transition-colors cursor-pointer">
            <div className="rounded-lg p-2 bg-blue-600/10 text-blue-600 dark:text-blue-400">
              <PlusCircle className="h-4 w-4" />
            </div>
            <div>
              <p className="text-sm font-medium text-themed">Create Post</p>
              <p className="text-xs text-themed-dim">Schedule new content</p>
            </div>
          </div>
        </motion.div>
        <motion.div whileHover={{ y: -2 }} whileTap={{ scale: 0.98 }} transition={{ type: "spring", stiffness: 400, damping: 25 }}>
          <div className="surface-card flex items-center gap-3 p-4 hover:bg-[var(--surface-hover)] transition-colors cursor-pointer">
            <div className="rounded-lg p-2 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400">
              <Folders className="h-4 w-4" />
            </div>
            <div>
              <p className="text-sm font-medium text-themed">Campaigns</p>
              <p className="text-xs text-themed-dim">Manage campaigns</p>
            </div>
          </div>
        </motion.div>
        <motion.div whileHover={{ y: -2 }} whileTap={{ scale: 0.98 }} transition={{ type: "spring", stiffness: 400, damping: 25 }}>
          <div className="surface-card flex items-center gap-3 p-4 hover:bg-[var(--surface-hover)] transition-colors cursor-pointer">
            <div className="rounded-lg p-2 bg-purple-500/10 text-purple-600 dark:text-purple-400">
              <Share2 className="h-4 w-4" />
            </div>
            <div>
              <p className="text-sm font-medium text-themed">Accounts</p>
              <p className="text-xs text-themed-dim">Connect social accounts</p>
            </div>
          </div>
        </motion.div>
      </div>

      {/* Compact Stat Strip */}
      <div data-tutorial="stat-cards" className="surface-card p-0 overflow-hidden">
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 divide-x divide-[var(--glass-border)]">
          {[
            { label: "Posted", value: DEMO_STATS.totalPosted, icon: CheckCircle2, color: "text-emerald-500" },
            { label: "Scheduled", value: DEMO_STATS.scheduled, icon: CalendarClock, color: "text-blue-500" },
            { label: "This Week", value: DEMO_STATS.publishedThisWeek, icon: TrendingUp, color: "text-cyan-500" },
            { label: "Videos", value: DEMO_STATS.platformPostCount, icon: VideoIcon, color: "text-violet-500" },
            { label: "Earnings", value: DEMO_STATS.earnings, icon: DollarSign, color: "text-amber-500", prefix: "$" },
            { label: "Failed", value: DEMO_STATS.failed, icon: AlertOctagon, color: DEMO_STATS.failed > 0 ? "text-red-500" : "text-themed-dim" },
          ].map((stat, i) => {
            const Icon = stat.icon;
            return (
              <motion.div
                key={stat.label}
                className="flex items-center gap-3 p-4"
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                transition={{ delay: i * 0.04 }}
              >
                <Icon className={`h-4 w-4 shrink-0 ${stat.color}`} />
                <div className="min-w-0">
                  <p className="text-xs text-themed-dim truncate">{stat.label}</p>
                  <p className="text-lg font-semibold text-themed tabular-nums">
                    {stat.prefix ?? ""}{stat.value.toLocaleString()}
                  </p>
                </div>
              </motion.div>
            );
          })}
        </div>
      </div>

      {/* Charts Row — 5-col grid */}
      <div className="grid grid-cols-1 lg:grid-cols-5 gap-4">
        {/* Views by Campaign — wider */}
        <motion.div
          data-tutorial="views-by-campaign"
          className="lg:col-span-3"
          initial={{ opacity: 0, y: 12 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ delay: 0.15 }}
        >
          <GlassCard>
            <div className="flex items-center justify-between mb-5">
              <h2 className="text-sm font-semibold text-themed">Views by Campaign</h2>
              <div className="flex items-center gap-1 surface-secondary rounded-lg p-1">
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
            <ResponsiveContainer width="100%" height={220}>
              <LineChart data={demoCampaignViewsData} margin={{ top: 4, right: 4, left: -20, bottom: 0 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="var(--glass-border)" />
                <XAxis dataKey="date" tick={{ fill: "var(--glass-text-dim)", fontSize: 11 }} axisLine={false} tickLine={false} interval={6} />
                <YAxis tick={{ fill: "var(--glass-text-dim)", fontSize: 11 }} axisLine={false} tickLine={false} tickFormatter={(v) => `${(v / 1000).toFixed(0)}K`} />
                <Tooltip contentStyle={chartTooltipStyle} />
                {DEMO_CAMPAIGNS.map((campaign) => (
                  <Line key={campaign.id} type="monotone" dataKey={campaign.name} stroke={campaign.color} strokeWidth={2} dot={false} />
                ))}
              </LineChart>
            </ResponsiveContainer>
            <div className="flex flex-wrap items-center gap-3 mt-3 pt-3 border-t border-themed">
              {DEMO_CAMPAIGNS.map((campaign) => (
                <div key={campaign.id} className="flex items-center gap-1.5">
                  <span className="inline-block h-2 w-2 rounded-full" style={{ backgroundColor: campaign.color }} />
                  <span className="text-xs text-themed-muted">{campaign.name}</span>
                </div>
              ))}
            </div>
          </GlassCard>
        </motion.div>

        {/* Engagement + Platform split — narrower */}
        <motion.div
          className="lg:col-span-2 space-y-4"
          initial={{ opacity: 0, y: 12 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ delay: 0.2 }}
        >
          {/* Engagement summary */}
          <GlassCard className="p-5">
            <h2 className="text-sm font-semibold text-themed mb-4">Engagement</h2>
            <div className="grid grid-cols-2 gap-3">
              <div className="surface-secondary p-3 rounded-lg">
                <div className="flex items-center gap-1.5 mb-1">
                  <Eye className="h-3.5 w-3.5 text-themed-dim" />
                  <span className="text-xs text-themed-dim">Views</span>
                </div>
                <p className="text-xl font-semibold text-themed tabular-nums">{formatNumber(DEMO_STATS.totalViews)}</p>
              </div>
              <div className="surface-secondary p-3 rounded-lg">
                <div className="flex items-center gap-1.5 mb-1">
                  <Heart className="h-3.5 w-3.5 text-themed-dim" />
                  <span className="text-xs text-themed-dim">Likes</span>
                </div>
                <p className="text-xl font-semibold text-themed tabular-nums">{formatNumber(DEMO_STATS.totalLikes)}</p>
              </div>
              <div className="surface-secondary p-3 rounded-lg">
                <div className="flex items-center gap-1.5 mb-1">
                  <MessageCircle className="h-3.5 w-3.5 text-themed-dim" />
                  <span className="text-xs text-themed-dim">Comments</span>
                </div>
                <p className="text-xl font-semibold text-themed tabular-nums">{formatNumber(DEMO_STATS.totalComments)}</p>
              </div>
              <div className="surface-secondary p-3 rounded-lg border border-amber-500/20">
                <div className="flex items-center gap-1.5 mb-1">
                  <DollarSign className="h-3.5 w-3.5 text-amber-500" />
                  <span className="text-xs text-amber-600 dark:text-amber-400">Earnings</span>
                </div>
                <p className="text-xl font-semibold text-amber-600 dark:text-amber-400 tabular-nums">${DEMO_STATS.earnings.toLocaleString()}</p>
              </div>
            </div>
          </GlassCard>

          {/* Platform split */}
          <GlassCard data-tutorial="views-chart" className="p-5">
            <h2 className="text-sm font-semibold text-themed mb-4">Views by Platform</h2>
            <div className="space-y-3">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <Instagram className="h-4 w-4 text-pink-500" />
                  <span className="text-sm text-themed">Instagram</span>
                </div>
                <span className="text-sm font-semibold text-themed tabular-nums">{DEMO_STATS.instagramViews.toLocaleString()}</span>
              </div>
              <div className="h-2 rounded-full bg-[var(--surface-secondary)] overflow-hidden">
                <motion.div
                  className="h-full rounded-full bg-pink-500 origin-left"
                  initial={{ scaleX: 0 }}
                  animate={{ scaleX: DEMO_STATS.instagramViews / DEMO_STATS.totalViews }}
                  transition={{ type: "spring", stiffness: 120, damping: 20, delay: 0.3 }}
                />
              </div>
              <div className="flex items-center justify-between mt-2">
                <div className="flex items-center gap-2">
                  <TikTokIcon className="h-4 w-4 text-themed" />
                  <span className="text-sm text-themed">TikTok</span>
                </div>
                <span className="text-sm font-semibold text-themed tabular-nums">{DEMO_STATS.tiktokViews.toLocaleString()}</span>
              </div>
              <div className="h-2 rounded-full bg-[var(--surface-secondary)] overflow-hidden">
                <motion.div
                  className="h-full rounded-full bg-cyan-400 origin-left"
                  initial={{ scaleX: 0 }}
                  animate={{ scaleX: DEMO_STATS.tiktokViews / DEMO_STATS.totalViews }}
                  transition={{ type: "spring", stiffness: 120, damping: 20, delay: 0.3 }}
                />
              </div>
            </div>
          </GlassCard>
        </motion.div>
      </div>

      {/* Recent Activity */}
      <motion.div
        data-tutorial="recent-activity"
        initial={{ opacity: 0, y: 12 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ delay: 0.25 }}
      >
        <GlassCard>
          <div className="flex items-center gap-2 mb-4">
            <Activity className="text-themed-muted h-4 w-4" />
            <h2 className="text-sm font-semibold text-themed">Recent Activity</h2>
          </div>
          <div className="space-y-2">
            {DEMO_RECENT_POSTS.map((post) => (
              <div key={post.id} className="flex items-center justify-between p-3 rounded-xl hover:bg-[var(--surface-hover)] transition-colors">
                <div className="flex items-center gap-3">
                  <div className="h-10 w-10 rounded-xl surface-secondary border border-themed flex items-center justify-center shrink-0">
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
      </motion.div>
    </div>
  );
}

const CampaignsCustomTooltip = ({ active, payload, label }: any) => {
  if (!active || !payload?.length) return null;
  return (
    <div className="bg-[var(--surface)] border border-themed rounded-lg p-3 text-sm shadow-lg">
      <p className="text-themed-muted mb-2 text-xs">{label}</p>
      {payload.map((entry: any) => (
        <div key={entry.name} className="flex items-center gap-2">
          <div className="w-2 h-2 rounded-full" style={{ backgroundColor: entry.color }} />
          <span className="text-themed capitalize">{entry.name}</span>
          <span className="text-themed font-semibold ml-1">{entry.value}</span>
        </div>
      ))}
    </div>
  );
};

function CampaignsView() {
  const totalVideos = 38;
  const totalPublished = 34;
  const igPosts = 22;
  const ttPosts = 16;

  const [chartPlatform, setChartPlatform] = useState<"ALL" | "instagram" | "tiktok">("ALL");
  const [timeRange, setTimeRange] = useState<"7d" | "30d" | "90d">("30d");

  const chartData = (() => {
    const days = timeRange === "7d" ? 7 : timeRange === "30d" ? 30 : 90;
    const slice = demoCampaignPostActivityData.slice(-days);
    if (chartPlatform === "instagram") return slice.map((d) => ({ ...d, tiktok: 0 }));
    if (chartPlatform === "tiktok") return slice.map((d) => ({ ...d, instagram: 0 }));
    return slice;
  })();

  return (
    <div className="space-y-8">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-themed">Campaigns</h1>
          <p className="mt-2 text-themed-muted">Track your posts and manage your campaigns.</p>
        </div>
        <Button data-tutorial="new-campaign-btn" variant="primary">
          <Plus className="w-4 h-4 mr-2" />
          New Campaign
        </Button>
      </div>

      {/* Campaign count */}
      <div className="flex items-center gap-2 text-xs text-themed-muted">
        <span className="font-medium">3/5 campaigns used</span>
      </div>

      {/* Analytics Section */}
      <GlassCard className="p-6 space-y-6">
        {/* Stats row */}
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
          {[
            { label: "Total Videos", value: totalVideos, color: "text-violet-500", icon: VideoIcon },
            { label: "Published", value: totalPublished, color: "text-emerald-500", icon: CheckCircle2 },
            { label: "Instagram", value: igPosts, color: "text-pink-500", icon: Instagram },
            { label: "TikTok", value: ttPosts, color: "text-themed", icon: TikTokIcon },
          ].map((stat) => {
            const Icon = stat.icon as any;
            return (
              <div key={stat.label} className="surface-secondary rounded-lg p-4 flex items-center gap-3">
                <div className={`shrink-0 ${stat.color}`}>
                  <Icon className="w-4 h-4" />
                </div>
                <div>
                  <p className="text-xs text-themed-dim">{stat.label}</p>
                  <p className="text-xl font-semibold text-themed tabular-nums">{stat.value}</p>
                </div>
              </div>
            );
          })}
        </div>

        {/* Chart controls */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <h2 className="text-sm font-semibold text-themed-muted uppercase tracking-wider">Post Activity</h2>
          <div className="flex gap-2">
            {/* Platform filter */}
            <div className="flex gap-1 p-1 surface-secondary rounded-lg">
              {(["ALL", "instagram", "tiktok"] as const).map((p) => (
                <button
                  key={p}
                  onClick={() => setChartPlatform(p)}
                  className={`px-3 py-2.5 rounded-md text-xs font-medium transition-all min-h-[44px] ${
                    chartPlatform === p
                      ? "bg-[var(--surface)] text-themed shadow-sm"
                      : "text-themed-dim hover:text-themed-muted"
                  }`}
                >
                  {p === "ALL" ? "All" : p.charAt(0).toUpperCase() + p.slice(1)}
                </button>
              ))}
            </div>
            {/* Time range */}
            <div className="flex gap-1 p-1 surface-secondary rounded-lg">
              {(["7d", "30d", "90d"] as const).map((r) => (
                <button
                  key={r}
                  onClick={() => setTimeRange(r)}
                  className={`px-3 py-2.5 rounded-md text-xs font-medium transition-all min-h-[44px] ${
                    timeRange === r
                      ? "bg-[var(--surface)] text-themed shadow-sm"
                      : "text-themed-dim hover:text-themed-muted"
                  }`}
                >
                  {r}
                </button>
              ))}
            </div>
          </div>
        </div>

        {/* Chart */}
        <div className="h-52">
          <ResponsiveContainer width="100%" height="100%">
            <AreaChart data={chartData} margin={{ top: 4, right: 4, left: -20, bottom: 0 }}>
              <defs>
                <linearGradient id="demoCampaignIgGrad" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="5%" stopColor="#E1306C" stopOpacity={0.3} />
                  <stop offset="95%" stopColor="#E1306C" stopOpacity={0} />
                </linearGradient>
                <linearGradient id="demoCampaignTtGrad" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="5%" stopColor="#6366f1" stopOpacity={0.3} />
                  <stop offset="95%" stopColor="#6366f1" stopOpacity={0} />
                </linearGradient>
              </defs>
              <CartesianGrid strokeDasharray="3 3" stroke="var(--glass-border)" />
              <XAxis
                dataKey="date"
                tick={{ fill: "var(--glass-text-muted)", fontSize: 11 }}
                axisLine={false}
                tickLine={false}
                interval={timeRange === "7d" ? 0 : 4}
              />
              <YAxis
                allowDecimals={false}
                tick={{ fill: "var(--glass-text-muted)", fontSize: 11 }}
                axisLine={false}
                tickLine={false}
              />
              <Tooltip content={<CampaignsCustomTooltip />} />
              {(chartPlatform === "ALL" || chartPlatform === "instagram") && (
                <Area
                  type="monotone"
                  dataKey="instagram"
                  stroke="#E1306C"
                  strokeWidth={2}
                  fill="url(#demoCampaignIgGrad)"
                  dot={false}
                  activeDot={{ r: 4, fill: "#E1306C" }}
                />
              )}
              {(chartPlatform === "ALL" || chartPlatform === "tiktok") && (
                <Area
                  type="monotone"
                  dataKey="tiktok"
                  stroke="#6366f1"
                  strokeWidth={2}
                  fill="url(#demoCampaignTtGrad)"
                  dot={false}
                  activeDot={{ r: 4, fill: "#6366f1" }}
                />
              )}
              {chartPlatform === "ALL" && (
                <Legend
                  wrapperStyle={{ paddingTop: 12, fontSize: 12, color: "var(--glass-text-muted)" }}
                />
              )}
            </AreaChart>
          </ResponsiveContainer>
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
                        <div key={account.id} className="flex items-center gap-1.5 surface-secondary rounded-full px-2.5 py-1 text-xs text-themed-muted">
                          {account.platform === "instagram" ? (
                            <Instagram className="w-3 h-3 text-pink-500" />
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
            <h1 className="text-2xl font-bold text-themed">{d.name}</h1>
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
                <div className={`p-3 rounded-xl ${stat.bg} border border-themed`}>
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
            <div className="flex gap-1 p-1 surface-secondary border border-themed rounded-xl">
              {["All", "Instagram", "TikTok"].map((p) => (
                <button key={p} className={`px-3 py-1 rounded-lg text-xs font-medium transition-all ${p === "All" ? "bg-[var(--surface)] text-themed shadow-sm" : "text-themed-dim hover:text-themed-muted"}`}>
                  {p}
                </button>
              ))}
            </div>
            <div className="flex gap-1 p-1 surface-secondary border border-themed rounded-xl">
              {["7d", "30d", "90d"].map((r) => (
                <button key={r} className={`px-3 py-1 rounded-lg text-xs font-medium transition-all ${r === "30d" ? "bg-[var(--surface)] text-themed shadow-sm" : "text-themed-dim hover:text-themed-muted"}`}>
                  {r}
                </button>
              ))}
            </div>
          </div>
        </div>
        <div className="h-52">
          <ResponsiveContainer width="100%" height="100%">
            <AreaChart data={demoActivityData} margin={{ top: 4, right: 4, left: -20, bottom: 0 }}>
              <defs>
                <linearGradient id="demoIgGrad" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="5%" stopColor="#E1306C" stopOpacity={0.3} />
                  <stop offset="95%" stopColor="#E1306C" stopOpacity={0} />
                </linearGradient>
                <linearGradient id="demoTtGrad" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="5%" stopColor="#6366f1" stopOpacity={0.3} />
                  <stop offset="95%" stopColor="#6366f1" stopOpacity={0} />
                </linearGradient>
              </defs>
              <CartesianGrid strokeDasharray="3 3" stroke="var(--glass-border)" />
              <XAxis dataKey="date" tick={{ fill: "var(--glass-text-muted)", fontSize: 11 }} axisLine={false} tickLine={false} interval={4} />
              <YAxis allowDecimals={false} tick={{ fill: "var(--glass-text-muted)", fontSize: 11 }} axisLine={false} tickLine={false} />
              <Tooltip contentStyle={chartTooltipStyle} />
              <Area type="monotone" dataKey="instagram" stroke="#E1306C" strokeWidth={2} fill="url(#demoIgGrad)" dot={false} />
              <Area type="monotone" dataKey="tiktok" stroke="#6366f1" strokeWidth={2} fill="url(#demoTtGrad)" dot={false} />
            </AreaChart>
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
                <div className="h-10 w-10 rounded-xl surface-secondary border border-themed flex items-center justify-center">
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
          <div className="bg-black/[0.03] dark:bg-white/[0.03] border border-themed rounded-xl p-4 space-y-3">
            <h3 className="text-xs text-themed-dim uppercase tracking-wider mb-3">Earnings breakdown</h3>
            <div className="space-y-2">
              <div className="flex justify-between items-center text-sm">
                <div className="flex items-center gap-2 text-themed-muted">
                  <span className="text-xs px-2 py-0.5 rounded-md surface-secondary border border-themed font-medium">Base</span>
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
              <div key={a.id} className="p-3 rounded-xl surface-secondary border border-themed">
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
              <div className="p-2 rounded-xl surface-secondary border border-themed">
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
              <div key={a.id} className="p-3 rounded-xl surface-secondary border border-themed">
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

function InspirationView() {
  const niches = ["All", "Study", "Fitness", "Dating", "Finance"];
  const formats = [
    {
      name: "Would You Rather",
      desc: "Pose two contrasting options on-screen and react — viewers comment their pick. High completion + comment rate.",
      working: ["Study", "Dating"],
      experimental: ["Finance"],
      thumbs: [248, 244, 119],
    },
    {
      name: "AI Detector Reactions",
      desc: "Run your work through an 'AI detector' on camera and react to the score. Native, surprising, repeatable.",
      working: ["Study"],
      experimental: ["Fitness"],
      thumbs: [312, 188, 96],
    },
  ];

  return (
    <div className="space-y-6">
      {/* Header */}
      <div>
        <div className="flex items-center gap-2">
          <Sparkles className="w-5 h-5 text-violet-500" />
          <h1 className="text-2xl font-bold text-themed">Inspiration</h1>
        </div>
        <p className="mt-2 text-themed-muted">
          Proven content formats and the creators winning your niche — so you
          always know what to make next.
        </p>
      </div>

      {/* Niche bar */}
      <div data-tutorial="inspiration-niche" className="flex items-center gap-2 flex-wrap">
        {niches.map((n, i) => (
          <span
            key={n}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-medium border transition-colors ${
              i === 0
                ? "bg-violet-600 text-white border-violet-600"
                : "surface-secondary text-themed-muted border-themed"
            }`}
          >
            {i !== 0 && <Hash className="w-3 h-3" />}
            {n}
          </span>
        ))}
      </div>

      {/* Trending formats */}
      <div data-tutorial="inspiration-formats" className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        {formats.map((f) => (
          <GlassCard key={f.name} className="p-5 flex flex-col gap-4">
            <div>
              <h3 className="text-base font-semibold text-themed">{f.name}</h3>
              <p className="mt-1 text-sm leading-relaxed text-themed-muted">{f.desc}</p>
            </div>
            <div className="flex flex-col gap-2 border-t border-themed pt-3">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-[10px] font-semibold uppercase tracking-wider text-themed-dim">
                  Working now
                </span>
                {f.working.map((w) => (
                  <span
                    key={w}
                    className="inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-medium bg-emerald-500/15 text-emerald-700 dark:text-emerald-300"
                  >
                    {w}
                  </span>
                ))}
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="inline-flex items-center gap-1 text-[10px] font-semibold uppercase tracking-wider text-themed-dim">
                  Experimental
                </span>
                {f.experimental.map((e) => (
                  <span
                    key={e}
                    className="inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-medium bg-amber-500/15 text-amber-700 dark:text-amber-300"
                  >
                    {e}
                  </span>
                ))}
              </div>
            </div>
            <div className="grid grid-cols-3 gap-1.5">
              {f.thumbs.map((views, i) => (
                <div
                  key={i}
                  className="aspect-[9/16] rounded-lg surface-secondary border border-themed relative overflow-hidden flex items-end"
                >
                  <div className="absolute inset-0 bg-gradient-to-br from-violet-500/10 to-blue-500/10" />
                  <div className="relative flex items-center gap-1 px-2 py-1.5 text-[10px] text-themed-muted">
                    <Eye className="w-3 h-3" />
                    {views}K
                  </div>
                </div>
              ))}
            </div>
          </GlassCard>
        ))}
      </div>

      {/* Research agent (Max) */}
      <GlassCard
        data-tutorial="inspiration-research"
        className="p-5 border-violet-500/30 relative overflow-hidden"
      >
        <div className="absolute inset-0 bg-gradient-to-br from-violet-500/5 to-transparent pointer-events-none" />
        <div className="relative">
          <div className="flex items-center gap-2 mb-3">
            <Sparkles className="w-4 h-4 text-violet-500" />
            <h3 className="text-sm font-semibold text-themed">Research Agent</h3>
            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-violet-600 text-white">
              Max
            </span>
          </div>
          <div className="rounded-xl surface-secondary border border-themed p-3 text-sm text-themed-muted mb-3">
            &ldquo;What hook should I use for a study-routine video this week?&rdquo;
          </div>
          <div className="rounded-xl bg-violet-500/10 border border-violet-500/20 p-3 text-sm text-themed leading-relaxed">
            Based on 142 trending study videos this week, open with a
            pattern-interrupt: &ldquo;POV: it&apos;s 2am and you have a final in 6
            hours.&rdquo; That hook is up 38% in completion vs generic intros.
          </div>
        </div>
      </GlassCard>
    </div>
  );
}

function CreatePostView() {
  const demoCampaigns = DEMO_CAMPAIGNS;
  const demoAccounts = DEMO_CAMPAIGN_DETAIL.accounts;

  // Creative-phase sections — mirrors the real PostPlannerTable model
  // (Not started → Filming → Editing → Feedback → Posted).
  const PHASES = [
    { key: "NOT_STARTED", label: "Not started", pill: "bg-black/5 text-themed-muted dark:bg-white/10" },
    { key: "FILMING", label: "Filming", pill: "bg-blue-500/15 text-blue-700 dark:text-blue-300" },
    { key: "EDITING", label: "Editing", pill: "bg-purple-500/15 text-purple-700 dark:text-purple-300" },
    { key: "FEEDBACK", label: "Feedback", pill: "bg-amber-500/15 text-amber-700 dark:text-amber-300" },
    { key: "POSTED", label: "Posted", pill: "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300" },
  ] as const;

  type PhaseKey = (typeof PHASES)[number]["key"];
  type PlannerRow = {
    name: string;
    platforms: ("ig" | "tt" | "yt")[];
    status: "Draft" | "Scheduled" | "Published";
    date: string;
  };
  // 2 placeholders/day in NOT_STARTED to show the "auto-filled daily slots".
  const plannerRows: Record<PhaseKey, PlannerRow[]> = {
    NOT_STARTED: [
      { name: "5 study hacks that changed my GPA", platforms: ["ig", "tt", "yt"], status: "Draft", date: "Today" },
    ],
    FILMING: [
      { name: "My exact morning routine before exams", platforms: ["ig", "tt"], status: "Draft", date: "Today" },
    ],
    EDITING: [
      { name: "Note-taking methods, ranked", platforms: ["ig", "tt", "yt"], status: "Draft", date: "Tomorrow" },
    ],
    FEEDBACK: [
      { name: "Dorm room glow-up on a budget", platforms: ["ig", "tt"], status: "Scheduled", date: "Wed 2:00 PM" },
    ],
    POSTED: [
      { name: "How I stay focused for 4 hours straight", platforms: ["ig", "tt", "yt"], status: "Published", date: "Mon 9:00 AM" },
    ],
  };

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-themed">Post Planner</h1>
          <p className="mt-2 text-themed-muted">Plan your content calendar and schedule videos across platforms.</p>
        </div>
        {/* Daily upload counter */}
        <div className="shrink-0 flex items-center gap-4 surface-secondary border border-themed rounded-xl px-5 py-2">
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
            <div className="flex gap-1 p-1 surface-secondary border border-themed rounded-xl">
              {["7d", "30d", "90d"].map((r) => (
                <button key={r} className={`px-3 py-1 rounded-lg text-xs font-medium transition-all ${r === "30d" ? "bg-[var(--surface)] text-themed shadow-sm" : "text-themed-dim hover:text-themed-muted"}`}>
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

      {/* Creative-phase planner board (matches the real PostPlannerTable) */}
      <div data-tutorial="planner-phases" className="space-y-4">
        {/* Planner header: phase legend + view toggle */}
        <div className="flex items-center justify-between flex-wrap gap-3">
          <div className="flex items-center gap-2 text-xs text-themed-dim">
            <Layers className="w-4 h-4" />
            <span>5 stages · drag a card to move it forward</span>
          </div>
          <div className="flex rounded-lg border border-themed overflow-hidden text-xs font-medium">
            <button className="flex items-center gap-1.5 px-3 py-1.5 bg-blue-600 text-white">
              <Layers className="w-3 h-3" />
              Board
            </button>
            <button className="flex items-center gap-1.5 px-3 py-1.5 surface-secondary text-themed-muted">
              <CalendarClock className="w-3 h-3" />
              Calendar
            </button>
          </div>
        </div>

        {PHASES.map((phase, phaseIdx) => {
          const rows = plannerRows[phase.key];
          const placeholders = phase.key === "NOT_STARTED" ? 2 : 0;
          return (
            <motion.div
              key={phase.key}
              initial={{ opacity: 0, y: 12 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ delay: phaseIdx * 0.04 }}
            >
              {/* Phase header */}
              <div className="flex items-center gap-2 mb-2">
                <span className={cn("text-[11px] font-semibold px-2 py-0.5 rounded-full", phase.pill)}>
                  {phase.label}
                </span>
                <span className="text-xs text-themed-dim">{rows.length + placeholders}</span>
                <div className="flex-1 h-px bg-black/5 dark:bg-white/5" />
              </div>

              <div className="space-y-1.5">
                {/* Real rows */}
                {rows.map((row) => (
                  <div
                    key={row.name}
                    className="flex items-center gap-3 px-3 py-2.5 rounded-xl surface-secondary border border-themed"
                  >
                    <div className="w-9 h-9 rounded-lg bg-black/5 dark:bg-white/10 shrink-0 flex items-center justify-center">
                      <VideoIcon className="w-4 h-4 text-themed-dim" />
                    </div>
                    <span className="text-sm text-themed font-medium truncate flex-1 min-w-0">
                      {row.name}
                    </span>
                    {/* Platforms */}
                    <div className="hidden sm:flex items-center gap-1.5 shrink-0">
                      {row.platforms.map((p) => (
                        <span key={p} className="w-5 h-5 flex items-center justify-center">
                          {p === "ig" && <Instagram className="w-4 h-4 text-[#E1306C]" />}
                          {p === "tt" && <TikTokIcon className="w-4 h-4 text-themed" />}
                          {p === "yt" && <Play className="w-4 h-4 text-red-500" />}
                        </span>
                      ))}
                    </div>
                    {/* Status chip */}
                    <span
                      data-tutorial={phase.key === "POSTED" ? "planner-status" : undefined}
                      className={cn(
                        "text-[10px] px-2 py-0.5 rounded-full font-medium shrink-0",
                        row.status === "Published"
                          ? "bg-emerald-500/15 text-emerald-600 dark:text-emerald-400"
                          : row.status === "Scheduled"
                            ? "bg-blue-500/15 text-blue-600 dark:text-blue-400"
                            : "bg-black/5 dark:bg-white/10 text-themed-muted"
                      )}
                    >
                      {row.status}
                    </span>
                    <span className="text-[11px] text-themed-dim w-20 text-right shrink-0 hidden md:block">
                      {row.date}
                    </span>
                  </div>
                ))}

                {/* Auto-filled daily placeholders (NOT_STARTED only) */}
                {Array.from({ length: placeholders }).map((_, i) => (
                  <div
                    key={`ph-${i}`}
                    data-tutorial={i === 0 ? "planner-placeholder" : undefined}
                    className="flex items-center gap-3 px-3 py-2.5 rounded-xl border border-dashed border-themed cursor-pointer"
                  >
                    <div className="w-9 h-9 rounded-lg bg-black/[0.03] dark:bg-white/[0.04] shrink-0 flex items-center justify-center">
                      <Plus className="w-4 h-4 text-themed-dim" />
                    </div>
                    <span className="text-sm italic text-themed-dim flex-1">Click to fill slot</span>
                    <span className="text-[10px] text-themed-dim">Today</span>
                  </div>
                ))}

                {/* Add row */}
                <button
                  data-tutorial={phase.key === "NOT_STARTED" ? "planner-add" : undefined}
                  className="w-full flex items-center justify-center gap-2 px-3 py-2 text-xs text-themed-dim border border-dashed border-themed rounded-xl hover:text-blue-500 transition-colors"
                >
                  <Plus className="w-3.5 h-3.5" />
                  New page
                </button>
              </div>
            </motion.div>
          );
        })}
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
          <h1 className="text-2xl font-bold text-themed">Finances</h1>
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
                <div className={`p-2 rounded-xl surface-secondary ${stat.color}`}>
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

function EngagementView() {
  const demoSessions = [
    { id: "s1", platform: "INSTAGRAM" as const, username: "studywithjess", type: "pre-post", status: "COMPLETED", duration: 342000, actions: { watched: 24, liked: 8, commented: 3, followed: 1, reshared: 0, copied: 0 }, date: "2026-04-03T13:45:00Z", recording: true },
    { id: "s2", platform: "TIKTOK" as const, username: "studyjess", type: "pre-post", status: "COMPLETED", duration: 285000, actions: { watched: 31, liked: 12, commented: 5, followed: 2, reshared: 1, copied: 0 }, date: "2026-04-03T13:50:00Z", recording: true },
    { id: "s3", platform: "INSTAGRAM" as const, username: "studywithjess", type: "post-post", status: "COMPLETED", duration: 198000, actions: { watched: 15, liked: 6, commented: 2, followed: 0, reshared: 0, copied: 1 }, date: "2026-04-02T15:30:00Z", recording: false },
    { id: "s4", platform: "TIKTOK" as const, username: "studyjess", type: "manual", status: "RUNNING", duration: 120000, actions: { watched: 8, liked: 3, commented: 1, followed: 0, reshared: 0, copied: 0 }, date: "2026-04-04T09:00:00Z", recording: false },
  ];

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold text-themed">Engagement</h1>
          <p className="mt-1 text-sm text-themed-muted">Warmup bot session history and analytics</p>
        </div>
        <Button variant="primary">
          <Play className="w-4 h-4 mr-2" />
          Start Warmup
        </Button>
      </div>

      {/* Explainer */}
      <div data-tutorial="engagement-explainer">
        <GlassCard className="p-6">
          <div className="flex items-start gap-4">
            <div className="p-3 rounded-xl bg-blue-600/10 border border-blue-600/20 shrink-0">
              <Zap className="w-6 h-6 text-blue-600" />
            </div>
            <div>
              <h2 className="text-base font-semibold text-themed mb-2">How Engagement Warmup Works</h2>
              <p className="text-sm text-themed-muted leading-relaxed mb-4">
                RippleUGC&apos;s warmup bot automatically engages with content on Instagram and TikTok before and after your posts go live.
                This mimics natural user behavior and signals to the algorithm that your account is active — boosting your reach and engagement rates.
              </p>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                {[
                  { icon: Clock, title: "Pre-Post Warmup", desc: "30 min before your post, the bot watches, likes, and comments on trending content" },
                  { icon: Activity, title: "Post-Post Boost", desc: "After posting, the bot continues engaging to keep your account active in the algorithm" },
                  { icon: Monitor, title: "Session Recording", desc: "Every session is recorded so you can review exactly what actions were taken" },
                ].map((item) => (
                  <div key={item.title} className="surface-secondary rounded-xl p-3">
                    <item.icon className="w-4 h-4 text-blue-500 mb-2" />
                    <p className="text-xs font-semibold text-themed mb-1">{item.title}</p>
                    <p className="text-xs text-themed-dim leading-relaxed">{item.desc}</p>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </GlassCard>
      </div>

      {/* Stats strip */}
      <div data-tutorial="engagement-stats" className="surface-card p-0 overflow-hidden">
        <div className="grid grid-cols-2 lg:grid-cols-4 divide-x divide-[var(--glass-border)]">
          {[
            { label: "Total Sessions", value: "48", icon: Zap, color: "text-blue-500" },
            { label: "Videos Watched", value: "1,247", icon: Eye, color: "text-cyan-500" },
            { label: "Avg Duration", value: "5m 42s", icon: Clock, color: "text-violet-500" },
            { label: "This Week", value: "12", icon: Calendar, color: "text-emerald-400" },
          ].map((stat, i) => {
            const Icon = stat.icon;
            return (
              <motion.div
                key={stat.label}
                className="flex items-center gap-3 p-4"
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                transition={{ delay: i * 0.04 }}
              >
                <Icon className={`h-4 w-4 shrink-0 ${stat.color}`} />
                <div className="min-w-0">
                  <p className="text-xs text-themed-dim truncate">{stat.label}</p>
                  <p className="text-lg font-semibold text-themed tabular-nums">{stat.value}</p>
                </div>
              </motion.div>
            );
          })}
        </div>
      </div>

      {/* Session History Table */}
      <div data-tutorial="engagement-sessions">
        <GlassCard className="overflow-hidden">
          <div className="px-6 py-4 border-b border-themed">
            <h2 className="text-lg font-semibold text-themed">Session History</h2>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-themed">
                  <th className="text-left px-4 py-3 text-xs text-themed-dim font-medium">Date / Time</th>
                  <th className="text-left px-4 py-3 text-xs text-themed-dim font-medium">Platform</th>
                  <th className="text-left px-4 py-3 text-xs text-themed-dim font-medium">Type</th>
                  <th className="text-right px-4 py-3 text-xs text-themed-dim font-medium">Duration</th>
                  <th className="text-left px-4 py-3 text-xs text-themed-dim font-medium">Actions</th>
                  <th className="text-center px-4 py-3 text-xs text-themed-dim font-medium">Recording</th>
                  <th className="text-center px-4 py-3 text-xs text-themed-dim font-medium">Status</th>
                </tr>
              </thead>
              <tbody>
                {demoSessions.map((s, i) => (
                  <motion.tr
                    key={s.id}
                    initial={{ opacity: 0 }}
                    animate={{ opacity: 1 }}
                    transition={{ delay: i * 0.03 }}
                    className="border-b border-themed last:border-0 hover:bg-[var(--surface-hover)] transition-colors"
                  >
                    <td className="px-4 py-3 text-themed-muted whitespace-nowrap">
                      <div className="flex flex-col">
                        <span>{new Date(s.date).toLocaleDateString("en-US", { month: "short", day: "numeric" })}</span>
                        <span className="text-xs text-themed-dim">{new Date(s.date).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" })}</span>
                      </div>
                    </td>
                    <td className="px-4 py-3">
                      <div className="flex items-center gap-2">
                        {s.platform === "INSTAGRAM" ? (
                          <Instagram className="w-4 h-4 text-[var(--color-instagram)]" />
                        ) : (
                          <TikTokIcon className="w-4 h-4 text-themed" />
                        )}
                        <span className="text-themed text-xs">@{s.username}</span>
                      </div>
                    </td>
                    <td className="px-4 py-3">
                      <span className="text-xs px-2 py-1 rounded-md surface-secondary text-themed-muted">
                        {s.type === "pre-post" ? "Pre-post" : s.type === "post-post" ? "Post-post" : "Manual"}
                      </span>
                    </td>
                    <td className="px-4 py-3 text-right text-themed tabular-nums">
                      {Math.floor(s.duration / 60000)}m {Math.floor((s.duration % 60000) / 1000)}s
                    </td>
                    <td className="px-4 py-3">
                      <div className="flex flex-wrap items-center gap-1.5">
                        {s.actions.watched > 0 && (
                          <span className="inline-flex items-center gap-1 text-xs text-themed-muted surface-secondary rounded-md px-1.5 py-0.5">
                            <Eye className="w-3 h-3" />{s.actions.watched}
                          </span>
                        )}
                        {s.actions.liked > 0 && (
                          <span className="inline-flex items-center gap-1 text-xs text-themed-muted surface-secondary rounded-md px-1.5 py-0.5">
                            <Heart className="w-3 h-3" />{s.actions.liked}
                          </span>
                        )}
                        {s.actions.commented > 0 && (
                          <span className="inline-flex items-center gap-1 text-xs text-themed-muted surface-secondary rounded-md px-1.5 py-0.5">
                            <MessageCircle className="w-3 h-3" />{s.actions.commented}
                          </span>
                        )}
                        {s.actions.followed > 0 && (
                          <span className="inline-flex items-center gap-1 text-xs text-themed-muted surface-secondary rounded-md px-1.5 py-0.5">
                            <UserPlus className="w-3 h-3" />{s.actions.followed}
                          </span>
                        )}
                        {s.actions.reshared > 0 && (
                          <span className="inline-flex items-center gap-1 text-xs text-themed-muted surface-secondary rounded-md px-1.5 py-0.5">
                            <Share2 className="w-3 h-3" />{s.actions.reshared}
                          </span>
                        )}
                        {s.actions.copied > 0 && (
                          <span className="inline-flex items-center gap-1 text-xs text-themed-muted surface-secondary rounded-md px-1.5 py-0.5">
                            <Link2 className="w-3 h-3" />{s.actions.copied}
                          </span>
                        )}
                      </div>
                    </td>
                    <td className="px-4 py-3 text-center">
                      {s.recording ? (
                        <span className="inline-flex items-center gap-1 text-xs text-blue-400">
                          <Play className="w-3 h-3" /> Watch
                        </span>
                      ) : (
                        <span className="text-xs text-themed-dim">&mdash;</span>
                      )}
                    </td>
                    <td className="px-4 py-3 text-center">
                      <span className={cn(
                        "text-xs font-semibold px-2.5 py-1 rounded-full",
                        s.status === "COMPLETED" && "bg-emerald-500/20 text-emerald-500",
                        s.status === "RUNNING" && "bg-blue-500/20 text-blue-500",
                        s.status === "FAILED" && "bg-red-500/20 text-red-500",
                      )}>
                        {s.status === "RUNNING" && <span className="inline-block w-1.5 h-1.5 rounded-full bg-blue-400 animate-pulse mr-1.5" />}
                        {s.status.charAt(0) + s.status.slice(1).toLowerCase()}
                      </span>
                    </td>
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
    case "inspiration":
      return <InspirationView />;
    case "create-post":
      return <CreatePostView />;
    case "finances":
      return <FinancesView />;
    case "engagement":
      return <EngagementView />;
    default:
      return null;
  }
}

// ─── Main onboarding page ─────────────────────────────────────────────────

export default function OnboardingPage() {
  const router = useRouter();
  const { data: session, status } = useSession();
  const [currentPhaseIndex, setCurrentPhaseIndex] = useState(0);
  const [isSkipping, setIsSkipping] = useState(false);
  const [isFinishing, setIsFinishing] = useState(false);
  const driverRef = useRef<Driver | null>(null);
  // Guards against double-fire when both a popover "Skip for now" and the
  // chrome pill (or a fast double-click) trigger the teardown. Ref, not
  // state, so the in-flight handlers keep a stable identity.
  const endingRef = useRef(false);

  const currentPhase = DEMO_PHASES[currentPhaseIndex];

  // Redirect unauthenticated users
  useEffect(() => {
    if (status === "unauthenticated") {
      router.push("/login");
    }
  }, [status, router]);

  const destroyDriver = useCallback(() => {
    if (driverRef.current) {
      try { driverRef.current.destroy(); } catch { /* noop */ }
      driverRef.current = null;
    }
  }, []);

  // Shared teardown for both skip and finish: destroy the active driver, mark
  // the tutorial complete (PATCH /api/user/onboarding-complete + tutorial
  // data cleanup), then route. If the user arrived via a brand invite link,
  // auto-accept it and route to /campaigns; otherwise go to the session's
  // post-onboarding home (lib/onboarding/home.ts — /dashboard for creators).
  const finishTutorialAndRoute = useCallback(async () => {
    destroyDriver();
    await completeTutorialWithCleanup();

    let pendingInviteToken: string | null = null;
    try {
      pendingInviteToken = window.localStorage.getItem(
        "pendingBrandInviteToken",
      );
    } catch {
      pendingInviteToken = null;
    }
    if (pendingInviteToken) {
      try {
        window.localStorage.removeItem("pendingBrandInviteToken");
      } catch {
        /* noop */
      }
      try {
        await fetch(`/api/invites/${pendingInviteToken}/accept`, {
          method: "POST",
        });
      } catch {
        /* best effort — still route to /campaigns */
      }
      router.push("/campaigns");
      return;
    }

    router.push(
      resolveOnboardingHome(
        session?.user as OnboardingSessionUser | undefined,
      ),
    );
  }, [destroyDriver, router, session]);

  const handleSkip = useCallback(async () => {
    if (endingRef.current) return;
    endingRef.current = true;
    setIsSkipping(true);
    await finishTutorialAndRoute();
  }, [finishTutorialAndRoute]);

  const handleFinish = useCallback(async () => {
    if (endingRef.current) return;
    endingRef.current = true;
    setIsFinishing(true);
    await finishTutorialAndRoute();
  }, [finishTutorialAndRoute]);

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
        // Every popover gets a ghost "Skip for now" button — the popover is
        // the only surface driver.js keeps interactive while a step is shown
        // (everything else gets pointer-events: none), so the skip control
        // must live on each step. See lib/onboarding/popover-skip.ts.
        onPopoverRender: (popover) => {
          appendSkipToPopover(popover, handleSkip);
        },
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
      <div className="min-h-screen flex items-center justify-center bg-gray-50 dark:bg-[var(--background)]">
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
    <div className="min-h-screen bg-gray-50 dark:bg-[var(--background)] flex">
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

      {/* Skip button — fixed bottom-right. `onboarding-skip-chrome` keeps it
          clickable + above driver.js's dimming overlay while a tour step is
          active (see app/tutorial.css); the per-step popover button is the
          primary skip affordance, this pill is the persistent fallback. */}
      <button
        type="button"
        onClick={handleSkip}
        disabled={isSkipping}
        className={cn(
          "onboarding-skip-chrome fixed bottom-6 right-6 z-[100] flex items-center gap-2 px-4 py-2.5 rounded-full text-sm font-medium transition-all",
          "bg-black/40 dark:bg-white/10 backdrop-blur-md text-white/80 hover:text-white hover:bg-black/60 dark:hover:bg-white/20",
          "border border-white/10 shadow-lg",
          isSkipping && "opacity-50 cursor-not-allowed",
        )}
      >
        {isSkipping ? "Finishing..." : "Skip for now"} <ChevronRight className="h-4 w-4" />
      </button>
    </div>
  );
}
