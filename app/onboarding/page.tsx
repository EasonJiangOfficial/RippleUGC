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
  Play,
  Users,
  BarChart3,
  Sparkles,
} from "lucide-react";
import { completeTutorialWithCleanup, PHASE_ORDER, TOTAL_PHASES, PHASE_LABELS } from "@/lib/tutorial-state";
import { Spinner } from "@/components/ui/Spinner";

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

// ─── Demo data ────────────────────────────────────────────────────────────

const DEMO_STATS = {
  scheduled: 12,
  publishedToday: 4,
  totalViews: 2_400_000,
  earnings: 18_700,
};

const DEMO_CAMPAIGNS = [
  { id: "1", name: "Study Content", color: "#2563eb", accounts: 3, posts: 18, views: 1_200_000, earnings: 8400 },
  { id: "2", name: "Productivity", color: "#7c3aed", accounts: 2, posts: 12, views: 800_000, earnings: 6200 },
  { id: "3", name: "Campus Life", color: "#06b6d4", accounts: 2, posts: 8, views: 400_000, earnings: 4100 },
];

const DEMO_RECENT_POSTS = [
  { id: "1", caption: "5 study hacks that actually work...", platform: "instagram", status: "PUBLISHED", views: 340_000, scheduledAt: "2026-04-01T14:00:00Z" },
  { id: "2", caption: "Morning routine for productivity", platform: "tiktok", status: "PUBLISHED", views: 280_000, scheduledAt: "2026-04-01T10:00:00Z" },
  { id: "3", caption: "My dorm room transformation", platform: "instagram", status: "SCHEDULED", views: 0, scheduledAt: "2026-04-03T16:00:00Z" },
  { id: "4", caption: "Best apps for college students", platform: "tiktok", status: "SCHEDULED", views: 0, scheduledAt: "2026-04-04T12:00:00Z" },
  { id: "5", caption: "Finals week survival guide", platform: "instagram", status: "FAILED", views: 0, scheduledAt: "2026-04-02T08:00:00Z" },
];

const DEMO_CAMPAIGN_DETAIL = {
  name: "Study Content",
  color: "#2563eb",
  accounts: [
    { id: "a1", platform: "instagram", username: "@studywithjane", status: "ACTIVE" },
    { id: "a2", platform: "tiktok", username: "@janestudies", status: "ACTIVE" },
  ],
  posts: DEMO_RECENT_POSTS.slice(0, 5),
  totalViews: 1_200_000,
  totalEarnings: 8_400,
  basePay: 50,
  bonusTiers: ["100K views = $25 bonus", "500K views = $100 bonus", "1M views = $250 bonus"],
};

const DEMO_EARNINGS = [
  { video: "5 study hacks that actually work", campaign: "Study Content", basePay: 50, views: 340_000, bonus: 100, total: 150, date: "2026-03-28" },
  { video: "Morning routine for productivity", campaign: "Productivity", basePay: 50, views: 280_000, bonus: 100, total: 150, date: "2026-03-25" },
  { video: "Note-taking methods compared", campaign: "Study Content", basePay: 50, views: 520_000, bonus: 250, total: 300, date: "2026-03-20" },
  { video: "My dorm room transformation", campaign: "Campus Life", basePay: 50, views: 180_000, bonus: 25, total: 75, date: "2026-03-15" },
  { video: "Best productivity apps 2026", campaign: "Productivity", basePay: 50, views: 410_000, bonus: 100, total: 150, date: "2026-03-10" },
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
  const stats = [
    { label: "Scheduled", value: DEMO_STATS.scheduled, icon: CalendarClock, color: "text-blue-500" },
    { label: "Published Today", value: DEMO_STATS.publishedToday, icon: CheckCircle2, color: "text-emerald-500" },
    { label: "Total Views", value: formatNumber(DEMO_STATS.totalViews), icon: Eye, color: "text-purple-500" },
    { label: "Earnings", value: formatCurrency(DEMO_STATS.earnings), icon: TrendingUp, color: "text-amber-500" },
  ];

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-2xl font-bold text-themed">Dashboard</h2>
        <p className="text-themed-muted text-sm mt-1">Welcome back, Jane! Here is your overview.</p>
      </div>

      {/* Stat cards */}
      <div data-tutorial="stat-cards" className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        {stats.map((stat) => (
          <div
            key={stat.label}
            className="glass-panel p-4 rounded-xl"
          >
            <div className="flex items-center justify-between mb-2">
              <span className="text-xs text-themed-muted font-medium">{stat.label}</span>
              <stat.icon className={cn("h-4 w-4", stat.color)} />
            </div>
            <div className="text-2xl font-bold text-themed">{stat.value}</div>
          </div>
        ))}
      </div>

      {/* Recent posts */}
      <div data-tutorial="recent-activity" className="glass-panel p-5 rounded-xl">
        <h3 className="text-sm font-semibold text-themed mb-4">Recent Activity</h3>
        <div className="space-y-3">
          {DEMO_RECENT_POSTS.map((post) => (
            <div key={post.id} className="flex items-center justify-between py-2 border-b border-white/5 last:border-0">
              <div className="flex items-center gap-3">
                <div className={cn(
                  "h-8 w-8 rounded-lg flex items-center justify-center",
                  post.platform === "instagram" ? "bg-pink-500/20" : "bg-cyan-500/20"
                )}>
                  {post.platform === "instagram" ? (
                    <Instagram className="h-4 w-4 text-pink-500" />
                  ) : (
                    <Play className="h-4 w-4 text-cyan-500" />
                  )}
                </div>
                <div>
                  <p className="text-sm font-medium text-themed truncate max-w-[200px] lg:max-w-[300px]">{post.caption}</p>
                  <p className="text-xs text-themed-muted">{new Date(post.scheduledAt).toLocaleDateString()}</p>
                </div>
              </div>
              <div className={cn(
                "text-xs font-semibold px-2 py-1 rounded-full",
                post.status === "PUBLISHED" && "bg-emerald-500/20 text-emerald-500",
                post.status === "SCHEDULED" && "bg-blue-500/20 text-blue-500",
                post.status === "FAILED" && "bg-red-500/20 text-red-500",
              )}>
                {post.status}
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

function CampaignsView() {
  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <h2 className="text-2xl font-bold text-themed">Campaigns</h2>
          <p className="text-themed-muted text-sm mt-1">Manage your content campaigns</p>
        </div>
        <button
          data-tutorial="new-campaign-btn"
          className="glass-button-primary text-white text-sm font-semibold px-4 py-2.5 rounded-xl flex items-center gap-2"
        >
          <Folders className="h-4 w-4" />
          New Campaign
        </button>
      </div>

      <div data-tutorial="campaign-list" className="grid gap-4">
        {DEMO_CAMPAIGNS.map((campaign) => (
          <div key={campaign.id} className="glass-panel p-5 rounded-xl">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-3">
                <div
                  className="h-10 w-10 rounded-xl flex items-center justify-center"
                  style={{ backgroundColor: campaign.color + "20" }}
                >
                  <Folders className="h-5 w-5" style={{ color: campaign.color }} />
                </div>
                <div>
                  <h3 className="font-semibold text-themed">{campaign.name}</h3>
                  <p className="text-xs text-themed-muted">{campaign.accounts} accounts connected</p>
                </div>
              </div>
              <div className="flex items-center gap-6 text-sm">
                <div className="text-center">
                  <div className="font-semibold text-themed">{campaign.posts}</div>
                  <div className="text-xs text-themed-muted">Posts</div>
                </div>
                <div className="text-center">
                  <div className="font-semibold text-themed">{formatNumber(campaign.views)}</div>
                  <div className="text-xs text-themed-muted">Views</div>
                </div>
                <div className="text-center">
                  <div className="font-semibold text-themed">{formatCurrency(campaign.earnings)}</div>
                  <div className="text-xs text-themed-muted">Earned</div>
                </div>
                <ChevronRight className="h-4 w-4 text-themed-muted" />
              </div>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

function CampaignDetailView() {
  const d = DEMO_CAMPAIGN_DETAIL;
  return (
    <div className="space-y-6">
      <div className="flex items-center gap-3">
        <div
          className="h-10 w-10 rounded-xl flex items-center justify-center"
          style={{ backgroundColor: d.color + "20" }}
        >
          <Folders className="h-5 w-5" style={{ color: d.color }} />
        </div>
        <div>
          <h2 className="text-2xl font-bold text-themed">{d.name}</h2>
          <p className="text-themed-muted text-sm">Campaign Details</p>
        </div>
      </div>

      {/* Stats row */}
      <div data-tutorial="campaign-stats" className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        {[
          { label: "Total Views", value: formatNumber(d.totalViews), icon: Eye },
          { label: "Total Earnings", value: formatCurrency(d.totalEarnings), icon: DollarSign },
          { label: "Base Pay", value: formatCurrency(d.basePay) + "/video", icon: TrendingUp },
          { label: "Posts", value: d.posts.length.toString(), icon: ListVideo },
        ].map((s) => (
          <div key={s.label} className="glass-panel p-4 rounded-xl">
            <div className="flex items-center justify-between mb-1">
              <span className="text-xs text-themed-muted">{s.label}</span>
              <s.icon className="h-4 w-4 text-blue-500" />
            </div>
            <div className="text-xl font-bold text-themed">{s.value}</div>
          </div>
        ))}
      </div>

      {/* Connected accounts */}
      <div data-tutorial="campaign-accounts" className="glass-panel p-5 rounded-xl">
        <h3 className="text-sm font-semibold text-themed mb-3">Connected Accounts</h3>
        <div className="space-y-2">
          {d.accounts.map((acc) => (
            <div key={acc.id} className="flex items-center justify-between py-2">
              <div className="flex items-center gap-3">
                <div className={cn(
                  "h-8 w-8 rounded-lg flex items-center justify-center",
                  acc.platform === "instagram" ? "bg-pink-500/20" : "bg-cyan-500/20"
                )}>
                  {acc.platform === "instagram" ? (
                    <Instagram className="h-4 w-4 text-pink-500" />
                  ) : (
                    <Play className="h-4 w-4 text-cyan-500" />
                  )}
                </div>
                <div>
                  <p className="text-sm font-medium text-themed">{acc.username}</p>
                  <p className="text-xs text-themed-muted capitalize">{acc.platform}</p>
                </div>
              </div>
              <span className="text-xs font-semibold px-2 py-1 rounded-full bg-emerald-500/20 text-emerald-500">
                {acc.status}
              </span>
            </div>
          ))}
        </div>
      </div>

      {/* Posts */}
      <div data-tutorial="campaign-posts" className="glass-panel p-5 rounded-xl">
        <h3 className="text-sm font-semibold text-themed mb-3">Campaign Posts</h3>
        <div className="space-y-2">
          {d.posts.map((post) => (
            <div key={post.id} className="flex items-center justify-between py-2 border-b border-white/5 last:border-0">
              <div className="flex items-center gap-3">
                <div className={cn(
                  "h-8 w-8 rounded-lg flex items-center justify-center",
                  post.platform === "instagram" ? "bg-pink-500/20" : "bg-cyan-500/20"
                )}>
                  {post.platform === "instagram" ? (
                    <Instagram className="h-4 w-4 text-pink-500" />
                  ) : (
                    <Play className="h-4 w-4 text-cyan-500" />
                  )}
                </div>
                <p className="text-sm text-themed truncate max-w-[250px]">{post.caption}</p>
              </div>
              <div className={cn(
                "text-xs font-semibold px-2 py-1 rounded-full",
                post.status === "PUBLISHED" && "bg-emerald-500/20 text-emerald-500",
                post.status === "SCHEDULED" && "bg-blue-500/20 text-blue-500",
                post.status === "FAILED" && "bg-red-500/20 text-red-500",
              )}>
                {post.status}
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

function CreatePostView() {
  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-2xl font-bold text-themed">Create Post</h2>
        <p className="text-themed-muted text-sm mt-1">Schedule a new post to your social accounts</p>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* Left column */}
        <div className="space-y-4">
          {/* Video upload */}
          <div data-tutorial="post-video-upload" className="glass-panel p-6 rounded-xl">
            <div className="border-2 border-dashed border-white/10 dark:border-white/10 rounded-xl p-8 text-center">
              <Upload className="h-10 w-10 text-themed-muted mx-auto mb-3" />
              <p className="text-sm font-medium text-themed">Drag & drop your video here</p>
              <p className="text-xs text-themed-muted mt-1">MP4, up to 500MB</p>
              <button className="mt-4 text-sm text-blue-500 font-semibold hover:text-blue-400 transition-colors">
                Browse Files
              </button>
            </div>
          </div>

          {/* Caption */}
          <div data-tutorial="post-caption" className="glass-panel p-5 rounded-xl">
            <label className="text-sm font-semibold text-themed block mb-2">Caption</label>
            <div className="bg-black/5 dark:bg-white/5 rounded-lg p-3 text-sm text-themed-muted min-h-[80px]">
              5 study hacks that changed my GPA forever! Which one are you trying first? #StudyTips #College
            </div>
          </div>
        </div>

        {/* Right column */}
        <div className="space-y-4">
          {/* Accounts */}
          <div data-tutorial="post-accounts" className="glass-panel p-5 rounded-xl">
            <label className="text-sm font-semibold text-themed block mb-3">Post To</label>
            <div className="space-y-2">
              {DEMO_CAMPAIGN_DETAIL.accounts.map((acc) => (
                <div key={acc.id} className="flex items-center gap-3 p-2 rounded-lg bg-blue-500/10 border border-blue-500/20">
                  <div className="h-5 w-5 rounded border-2 border-blue-500 bg-blue-500 flex items-center justify-center">
                    <CheckCircle2 className="h-3 w-3 text-white" />
                  </div>
                  <span className="text-sm text-themed">{acc.username}</span>
                  <span className="text-xs text-themed-muted capitalize ml-auto">{acc.platform}</span>
                </div>
              ))}
            </div>
          </div>

          {/* Schedule */}
          <div data-tutorial="post-schedule" className="glass-panel p-5 rounded-xl">
            <label className="text-sm font-semibold text-themed block mb-3">Schedule</label>
            <div className="flex items-center gap-3 p-3 rounded-lg bg-black/5 dark:bg-white/5">
              <Clock className="h-4 w-4 text-blue-500" />
              <span className="text-sm text-themed">April 5, 2026 at 2:00 PM</span>
            </div>
            <p className="text-xs text-themed-muted mt-2">Peak engagement hours: 12-2pm, 6-9pm</p>
          </div>

          {/* Submit */}
          <button
            data-tutorial="post-submit"
            className="w-full glass-button-primary text-white font-semibold py-3 rounded-xl text-sm flex items-center justify-center gap-2"
          >
            <CalendarClock className="h-4 w-4" />
            Schedule Post
          </button>
        </div>
      </div>
    </div>
  );
}

function FinancesView() {
  const summaryCards = [
    { label: "Total Earnings", value: "$18,700", sub: "All time" },
    { label: "This Month", value: "$4,250", sub: "March 2026" },
    { label: "Avg Per Video", value: "$165", sub: "Across 38 posts" },
    { label: "Total Videos", value: "38", sub: "12 campaigns" },
  ];

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-2xl font-bold text-themed">Finances</h2>
        <p className="text-themed-muted text-sm mt-1">Track your earnings and view bonuses</p>
      </div>

      {/* Summary */}
      <div data-tutorial="earnings-summary" className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        {summaryCards.map((card) => (
          <div key={card.label} className="glass-panel p-4 rounded-xl">
            <span className="text-xs text-themed-muted">{card.label}</span>
            <div className="text-2xl font-bold text-themed mt-1">{card.value}</div>
            <span className="text-xs text-themed-muted">{card.sub}</span>
          </div>
        ))}
      </div>

      {/* Table */}
      <div data-tutorial="earnings-table" className="glass-panel rounded-xl overflow-hidden">
        <div className="p-4 border-b border-white/5">
          <h3 className="text-sm font-semibold text-themed">Earnings Breakdown</h3>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-white/5 text-themed-muted text-xs">
                <th className="text-left p-3 font-medium">Video</th>
                <th className="text-left p-3 font-medium">Campaign</th>
                <th className="text-right p-3 font-medium">Base Pay</th>
                <th className="text-right p-3 font-medium">Views</th>
                <th className="text-right p-3 font-medium">Bonus</th>
                <th className="text-right p-3 font-medium">Total</th>
              </tr>
            </thead>
            <tbody>
              {DEMO_EARNINGS.map((row, i) => (
                <tr key={i} className="border-b border-white/5 last:border-0">
                  <td className="p-3 text-themed font-medium truncate max-w-[180px]">{row.video}</td>
                  <td className="p-3 text-themed-muted">{row.campaign}</td>
                  <td className="p-3 text-themed text-right">{formatCurrency(row.basePay)}</td>
                  <td className="p-3 text-themed text-right">{formatNumber(row.views)}</td>
                  <td className="p-3 text-emerald-500 text-right font-medium">+{formatCurrency(row.bonus)}</td>
                  <td className="p-3 text-themed font-semibold text-right">{formatCurrency(row.total)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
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
        overlayColor: "rgba(0, 0, 0, 0.75)",
        stagePadding: 8,
        stageRadius: 12,
        popoverClass: "tutorial-popover tutorial-popover-multi",
        showButtons: ["next", "previous", "close"],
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
          // User clicked close (X) — skip the tutorial
          driverObj.destroy();
          driverRef.current = null;
          handleSkip();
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
