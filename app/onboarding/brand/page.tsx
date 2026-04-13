"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { useSession } from "next-auth/react";
import { driver, type Driver } from "driver.js";
import "driver.js/dist/driver.css";
import "@/app/tutorial.css";
import { motion, AnimatePresence } from "framer-motion";
import {
  LayoutDashboard,
  CheckSquare,
  DollarSign,
  BarChart3,
  Users,
  ChevronRight,
  ChevronLeft,
  Eye,
  Video,
  Clock,
  Activity,
  UserPlus,
  Check,
  X,
  TrendingUp,
  Crown,
  Instagram,
  Filter,
  Calendar,
  Send,
  Shield,
  Mail,
  ArrowLeft,
  Share2,
} from "lucide-react";
import {
  AreaChart,
  Area,
  BarChart,
  Bar,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ResponsiveContainer,
} from "recharts";
import { cn } from "@/lib/utils";
import {
  completeBrandTutorialWithCleanup,
  BRAND_PHASE_ORDER,
  BRAND_TOTAL_PHASES,
  BRAND_PHASE_LABELS,
  type BrandTutorialPhase,
} from "@/lib/brand-tutorial-state";
import { Spinner } from "@/components/ui/Spinner";
import { GlassCard } from "@/components/ui/GlassCard";
import { Button } from "@/components/ui/Button";

// ─── TikTok icon ─────────────────────────────────────────────────────────

const TikTokIcon = ({ className }: { className?: string }) => (
  <svg className={className} viewBox="0 0 448 512" fill="currentColor">
    <path d="M448,209.91a210.06,210.06,0,0,1-122.77-39.25V349.38A162.55,162.55,0,1,1,185,188.31V278.2a74.62,74.62,0,1,0,52.23,71.18V0l88,0a121.18,121.18,0,0,0,1.86,22.17h0A122.18,122.18,0,0,0,381,102.39a121.43,121.43,0,0,0,67,20.14Z" />
  </svg>
);

// ─── Demo data ────────────────────────────────────────────────────────────

const DEMO_BRAND = {
  name: "Acme Corp",
  logo: "/icon.png",
  colors: { primary: "#3B82F6", secondary: "#06B6D4" },
} as const;

interface DemoCreator {
  id: string;
  name: string;
  username: string;
  videos: number;
  views: number;
  earnings: number;
  pendingPayment: number;
}

const DEMO_CREATORS: readonly DemoCreator[] = [
  { id: "c1", name: "Sarah Mitchell", username: "@sarahm", videos: 24, views: 458_000, earnings: 2400, pendingPayment: 480 },
  { id: "c2", name: "Jake Park", username: "@jakepark", videos: 18, views: 312_000, earnings: 1850, pendingPayment: 260 },
  { id: "c3", name: "Maya Chen", username: "@mayac", videos: 15, views: 289_000, earnings: 1620, pendingPayment: 320 },
  { id: "c4", name: "Alex Rivera", username: "@alexr", videos: 12, views: 198_000, earnings: 1180, pendingPayment: 180 },
  { id: "c5", name: "Luna Kim", username: "@lunak", videos: 9, views: 142_000, earnings: 890, pendingPayment: 0 },
] as const;

interface DemoPendingPost {
  id: string;
  creatorName: string;
  creatorUsername: string;
  campaignName: string;
  campaignColor: string;
  description: string;
  scheduledAt: string;
  platform: "INSTAGRAM" | "TIKTOK";
}

const DEMO_PENDING_POSTS: readonly DemoPendingPost[] = [
  {
    id: "p1",
    creatorName: "Sarah Mitchell",
    creatorUsername: "@sarahm",
    campaignName: "Summer Launch 2026",
    campaignColor: "#3B82F6",
    description: "Check out our new sunscreen line! Perfect for the beach days ahead — lightweight, reef-safe, and smells amazing.",
    scheduledAt: "2026-04-15T14:00:00Z",
    platform: "INSTAGRAM",
  },
  {
    id: "p2",
    creatorName: "Jake Park",
    creatorUsername: "@jakepark",
    campaignName: "Brand Awareness Q2",
    campaignColor: "#10B981",
    description: "Just received the Acme care package and I'm obsessed. Swipe to see everything inside!",
    scheduledAt: "2026-04-15T18:30:00Z",
    platform: "TIKTOK",
  },
  {
    id: "p3",
    creatorName: "Maya Chen",
    creatorUsername: "@mayac",
    campaignName: "Summer Launch 2026",
    campaignColor: "#3B82F6",
    description: "3 products you NEED from @acme this summer. Number 2 completely changed my morning routine.",
    scheduledAt: "2026-04-16T09:00:00Z",
    platform: "INSTAGRAM",
  },
] as const;

const DEMO_ANALYTICS_VIEWS = Array.from({ length: 30 }, (_, i) => ({
  date: new Date(2026, 2, i + 1).toISOString().slice(5, 10),
  views: Math.floor(35000 + Math.sin(i * 0.3) * 8000 + i * 1500),
}));

interface DemoTopVideo {
  postId: string;
  creatorName: string;
  caption: string;
  views: number;
  platform: "INSTAGRAM" | "TIKTOK";
}

const DEMO_TOP_VIDEOS: readonly DemoTopVideo[] = [
  { postId: "v1", creatorName: "Sarah Mitchell", caption: "Summer haul featuring the new sunscreen line", views: 128_000, platform: "INSTAGRAM" },
  { postId: "v2", creatorName: "Jake Park", caption: "Unboxing the Acme spring collection", views: 97_000, platform: "TIKTOK" },
  { postId: "v3", creatorName: "Maya Chen", caption: "3 products you NEED from @acme this summer", views: 82_000, platform: "INSTAGRAM" },
  { postId: "v4", creatorName: "Alex Rivera", caption: "Trying Acme's new routine for 30 days", views: 64_000, platform: "TIKTOK" },
];

// ─── Creator detail demo data ─────────────────────────────────────────────

const CREATOR_DETAIL_VIEWS = Array.from({ length: 30 }, (_, i) => ({
  date: new Date(2026, 3, i + 1).toISOString().slice(5, 10),
  views: Math.floor(8000 + Math.abs(Math.sin(i * 0.4)) * 12000 + i * 600),
}));

const CREATOR_EARNINGS_MONTHLY = [
  { month: "Jan", earnings: 420 },
  { month: "Feb", earnings: 580 },
  { month: "Mar", earnings: 640 },
  { month: "Apr", earnings: 760 },
];

const CREATOR_POST_FREQUENCY = Array.from({ length: 30 }, (_, i) => ({
  date: new Date(2026, 3, i + 1).toISOString().slice(5, 10),
  posts: i % 7 === 0 ? 0 : i % 5 === 0 ? 3 : i % 3 === 0 ? 2 : 1,
}));

interface CreatorTopVideo {
  id: string;
  platform: "INSTAGRAM" | "TIKTOK";
  caption: string;
  views: number;
  date: string;
}

const CREATOR_TOP_VIDEOS: readonly CreatorTopVideo[] = [
  { id: "tv1", platform: "INSTAGRAM", caption: "Summer haul featuring the new sunscreen line", views: 128_000, date: "Apr 3, 2026" },
  { id: "tv2", platform: "TIKTOK", caption: "Unboxing the Acme spring collection", views: 97_000, date: "Mar 28, 2026" },
  { id: "tv3", platform: "INSTAGRAM", caption: "3 products you NEED from @acme this summer", views: 82_000, date: "Mar 21, 2026" },
  { id: "tv4", platform: "TIKTOK", caption: "My morning routine with Acme basics", views: 64_000, date: "Mar 14, 2026" },
  { id: "tv5", platform: "INSTAGRAM", caption: "Trying Acme's reef-safe line for a week", views: 51_000, date: "Mar 7, 2026" },
];

const CREATOR_PLATFORM_SPLIT = [
  { platform: "Instagram", views: 287_000 },
  { platform: "TikTok", views: 171_000 },
];

interface DemoTeamMember {
  id: string;
  name: string;
  email: string;
  role: "OWNER" | "MANAGER" | "VIEWER";
  isOwner: boolean;
}

const DEMO_TEAM: readonly DemoTeamMember[] = [
  { id: "t1", name: "You (Owner)", email: "testbrand@rippleugc.com", role: "OWNER", isOwner: true },
  { id: "t2", name: "Dana Wright", email: "dana@acme.com", role: "MANAGER", isOwner: false },
];

// ─── Helpers ───────────────────────────────────────────────────────────────

function formatNumber(n: number): string {
  if (n >= 1_000_000) return (n / 1_000_000).toFixed(1) + "M";
  if (n >= 1_000) return (n / 1_000).toFixed(1) + "K";
  return n.toString();
}

function formatCurrency(n: number): string {
  return "$" + n.toLocaleString("en-US", { minimumFractionDigits: 0, maximumFractionDigits: 0 });
}

function formatDate(iso: string): string {
  return new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
}

function formatDateTime(iso: string): string {
  return new Date(iso).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}

const chartTooltipStyle = {
  background: "var(--glass-bg)",
  border: "1px solid var(--glass-border)",
  borderRadius: "0.75rem",
  backdropFilter: "blur(12px)",
  color: "var(--glass-text)",
} as const;

// ─── Driver.js steps per phase ─────────────────────────────────────────────

interface BrandDriveStep {
  element?: string;
  popover: {
    title: string;
    description: string;
    side: "over" | "bottom" | "top" | "left" | "right";
    align: "start" | "center" | "end";
  };
}

function getBrandSteps(phase: BrandTutorialPhase, phaseIndex: number): BrandDriveStep[] {
  const progressHtml = (desc: string): string => {
    const pct = ((phaseIndex + 1) / BRAND_TOTAL_PHASES) * 100;
    return `<div style="margin-bottom:8px">${desc}</div><div style="display:flex;align-items:center;gap:8px;margin-top:12px;padding-top:8px;border-top:1px solid rgba(255,255,255,0.1)"><div style="flex:1;height:4px;border-radius:2px;background:rgba(255,255,255,0.1);overflow:hidden"><div style="height:100%;border-radius:2px;background:linear-gradient(to right,#2563eb,#06b6d4);width:${pct}%"></div></div><span style="font-size:11px;color:rgba(255,255,255,0.4);white-space:nowrap">Step ${phaseIndex + 1} of ${BRAND_TOTAL_PHASES}: ${BRAND_PHASE_LABELS[phase]}</span></div>`;
  };

  switch (phase) {
    case "brand-dashboard":
      return [
        {
          popover: {
            title: "Welcome to your Brand Dashboard!",
            description: progressHtml("This is your command center — track creators, views, spending, and payments at a glance. We've populated it with demo data so you can see how everything works."),
            side: "over",
            align: "center",
          },
        },
        {
          element: '[data-tutorial="stat-cards"]',
          popover: {
            title: "Key Metrics",
            description: progressHtml("See your creator count, videos posted, views, spending, and pending payments. These update in real-time as creators publish content."),
            side: "bottom",
            align: "start",
          },
        },
        {
          element: '[data-tutorial="creator-performance"]',
          popover: {
            title: "Creator Performance",
            description: progressHtml("Rank your creators by videos posted, views, or earnings. Click column headers to sort — click any creator to see their full profile."),
            side: "top",
            align: "start",
          },
        },
        {
          element: '[data-tutorial="creator-leaderboard"]',
          popover: {
            title: "Leaderboard",
            description: progressHtml("Your top creators by views, showcased with gold/silver/bronze medals. A simple motivator for your creator roster."),
            side: "left",
            align: "start",
          },
        },
      ];

    case "brand-creators":
      return [
        {
          popover: {
            title: "Your Creators",
            description: progressHtml("Manage every creator in your UGC program from one place. Track their performance, see how much you've paid, and invite new creators."),
            side: "over",
            align: "center",
          },
        },
        {
          element: '[data-tutorial="creators-stat-cards"]',
          popover: {
            title: "Creator Overview",
            description: progressHtml("See total creators, active this week, videos produced, and combined views."),
            side: "bottom",
            align: "start",
          },
        },
        {
          element: '[data-tutorial="invite-creator-button"]',
          popover: {
            title: "Invite Creators",
            description: progressHtml("Send email invites to bring creators into your program. They'll get a magic link to join with one click."),
            side: "left",
            align: "start",
          },
        },
        {
          element: '[data-tutorial="creators-table"]',
          popover: {
            title: "Creator Performance",
            description: progressHtml("Every creator's stats at a glance. Click any row to see their full profile with detailed charts."),
            side: "top",
            align: "start",
          },
        },
      ];

    case "brand-creator-detail":
      return [
        {
          popover: {
            title: "Deep-dive Creator Analytics",
            description: progressHtml("Everything you need to know about a creator — views, earnings, post frequency, and top videos."),
            side: "over",
            align: "center",
          },
        },
        {
          element: '[data-tutorial="creator-views-chart"]',
          popover: {
            title: "Views Over Time",
            description: progressHtml("See how their content is performing over time. Spot trends, identify top posts."),
            side: "top",
            align: "center",
          },
        },
        {
          element: '[data-tutorial="platform-split"]',
          popover: {
            title: "Platform Performance",
            description: progressHtml("Compare Instagram vs TikTok. Know which platform this creator crushes on."),
            side: "top",
            align: "start",
          },
        },
        {
          element: '[data-tutorial="top-videos"]',
          popover: {
            title: "Top Videos",
            description: progressHtml("Their highest-performing content. Great for spotting what works and giving feedback."),
            side: "top",
            align: "start",
          },
        },
      ];

    case "brand-approval":
      return [
        {
          popover: {
            title: "Content Approval",
            description: progressHtml("Review every piece of creator content BEFORE it goes live. Green-light on-brand work, reject anything off-brand."),
            side: "over",
            align: "center",
          },
        },
        {
          element: '[data-tutorial="approval-filter"]',
          popover: {
            title: "Filter Queue",
            description: progressHtml("Narrow the queue by creator, campaign, or status. Stay focused on what's pending right now."),
            side: "bottom",
            align: "start",
          },
        },
        {
          element: '[data-tutorial="approval-queue"]',
          popover: {
            title: "Pending Posts",
            description: progressHtml("Every scheduled post waits here for your decision. Approve to publish, reject with feedback. Creators are notified instantly."),
            side: "top",
            align: "start",
          },
        },
      ];

    case "brand-analytics":
      return [
        {
          popover: {
            title: "Analytics",
            description: progressHtml("Roll-up performance across every campaign and creator. Spot what's working, double down on what's not."),
            side: "over",
            align: "center",
          },
        },
        {
          element: '[data-tutorial="analytics-stats"]',
          popover: {
            title: "Headline Metrics",
            description: progressHtml("Total views, total videos, total creators — your top-line KPIs at a glance."),
            side: "bottom",
            align: "start",
          },
        },
        {
          element: '[data-tutorial="analytics-chart"]',
          popover: {
            title: "Views Over Time",
            description: progressHtml("Daily view totals across all campaigns. Great for spotting trends, viral hits, and content that underperforms."),
            side: "top",
            align: "center",
          },
        },
        {
          element: '[data-tutorial="top-videos"]',
          popover: {
            title: "Top Performing Videos",
            description: progressHtml("Your highest-performing content. Study what makes these work — the creators, hooks, and formats driving reach."),
            side: "top",
            align: "start",
          },
        },
      ];

    case "brand-team":
      return [
        {
          popover: {
            title: "Team",
            description: progressHtml("Invite teammates to help manage campaigns, approve content, and run pay cycles."),
            side: "over",
            align: "center",
          },
        },
        {
          element: '[data-tutorial="team-invite"]',
          popover: {
            title: "Invite Teammates",
            description: progressHtml("Send email invites and assign roles. Managers can do everything; Viewers can only see analytics."),
            side: "bottom",
            align: "start",
          },
        },
        {
          element: '[data-tutorial="team-list"]',
          popover: {
            title: "Your Team",
            description: progressHtml("All team members show here with their role. Owners can remove or promote anyone. You're all set — let's finish the tour!"),
            side: "top",
            align: "start",
          },
        },
      ];
  }
}

// ─── Mini sidebar for demo ─────────────────────────────────────────────────

const SIDEBAR_ITEMS: { name: string; icon: typeof LayoutDashboard; phase: BrandTutorialPhase }[] = [
  { name: "Dashboard", icon: LayoutDashboard, phase: "brand-dashboard" },
  { name: "Creators", icon: Users, phase: "brand-creators" },
  { name: "Content Approval", icon: CheckSquare, phase: "brand-approval" },
  { name: "Analytics", icon: BarChart3, phase: "brand-analytics" },
  { name: "Team", icon: Users, phase: "brand-team" },
];

// Map the creator-detail phase to Creators sidebar item for highlighting.
function sidebarPhaseFor(phase: BrandTutorialPhase): BrandTutorialPhase {
  return phase === "brand-creator-detail" ? "brand-creators" : phase;
}

function BrandDemoSidebar({ currentPhase }: { currentPhase: BrandTutorialPhase }) {
  return (
    <div
      data-tutorial="brand-demo-sidebar"
      className="hidden md:flex w-60 flex-col bg-[var(--surface)] border-r border-[var(--glass-border)]"
    >
      <div className="flex h-16 shrink-0 items-center gap-2 px-5">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={DEMO_BRAND.logo} alt="Acme Corp logo" className="h-7 w-7 rounded-lg" />
        <span className="text-sm font-semibold text-themed">{DEMO_BRAND.name}</span>
      </div>
      <nav className="flex-1 px-4 pt-4 pb-8 space-y-1">
        {SIDEBAR_ITEMS.map((item) => {
          const active = item.phase === sidebarPhaseFor(currentPhase);
          return (
            <div
              key={item.name}
              className={cn(
                "group relative flex items-center gap-x-3 rounded-lg p-2.5 text-sm font-medium transition-colors duration-150 cursor-default",
                active ? "bg-blue-600/10 text-themed" : "text-themed-muted",
              )}
            >
              <item.icon
                className={cn(
                  "h-[18px] w-[18px] shrink-0 transition-colors",
                  active ? "text-blue-600" : "text-themed-dim",
                )}
              />
              {item.name}
            </div>
          );
        })}
      </nav>
      <div className="p-4 mt-auto">
        <div className="flex items-center gap-3 rounded-xl p-3">
          <div className="h-8 w-8 rounded-lg bg-gradient-to-br from-blue-500 to-cyan-400 flex items-center justify-center text-white text-xs font-bold">
            A
          </div>
          <div className="flex-1 min-w-0">
            <p className="truncate text-sm font-medium text-themed">Test Brand</p>
            <p className="truncate text-xs text-themed-dim">testbrand@rippleugc.com</p>
          </div>
        </div>
      </div>
    </div>
  );
}

// ─── Phase: Dashboard ──────────────────────────────────────────────────────

function BrandDashboardView() {
  const totalVideos = DEMO_CREATORS.reduce((s, c) => s + c.videos, 0);
  const totalViews = DEMO_CREATORS.reduce((s, c) => s + c.views, 0);
  const totalSpent = DEMO_CREATORS.reduce((s, c) => s + c.earnings, 0);
  const pendingPayments = DEMO_CREATORS.reduce((s, c) => s + c.pendingPayment, 0);

  const sortedByViews = [...DEMO_CREATORS].sort((a, b) => b.views - a.views);

  // Matches the real compact-strip stats exactly: Creators / Videos / Views / Spent / Pending
  const stats = [
    { label: "Creators", value: String(DEMO_CREATORS.length), icon: Users, color: "text-blue-500" },
    { label: "Videos", value: String(totalVideos), icon: Video, color: "text-violet-500" },
    { label: "Views", value: totalViews.toLocaleString(), icon: Eye, color: "text-cyan-500" },
    { label: "Spent", value: formatCurrency(totalSpent), icon: DollarSign, color: "text-emerald-500" },
    { label: "Pending", value: formatCurrency(pendingPayments), icon: Clock, color: "text-amber-500" },
  ];

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-end sm:justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-themed">
            Your <span className="font-display italic text-blue-600 dark:text-blue-400">command center</span>
          </h1>
          <p className="mt-1 text-sm text-themed-muted">
            1 active campaign across {DEMO_CREATORS.length} creators
          </p>
        </div>
        <Button variant="ghost" size="sm" className="border border-themed">
          <Activity className="h-4 w-4 mr-2" />
          Refresh
        </Button>
      </div>

      {/* Compact Stat Strip — matches real surface-card + divide-x */}
      <div data-tutorial="stat-cards" className="surface-card p-0 overflow-hidden">
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 divide-x divide-[var(--glass-border)]">
          {stats.map((stat, i) => {
            const Icon = stat.icon;
            return (
              <motion.div
                key={stat.label}
                className="flex items-center gap-3 p-4 2xl:p-5"
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                transition={{ delay: i * 0.04 }}
              >
                <Icon className={`h-4 w-4 shrink-0 ${stat.color}`} />
                <div className="min-w-0">
                  <p className="text-xs text-themed-dim truncate">{stat.label}</p>
                  <p className="text-lg font-semibold text-themed tabular-nums">
                    {stat.value}
                  </p>
                </div>
              </motion.div>
            );
          })}
        </div>
      </div>

      {/* Creator Performance Table — matches real columns: Creator, Videos, Total Views, Avg Views, Earnings, Payment Status */}
      <motion.div
        initial={{ opacity: 0, y: 12 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.35, ease: "easeOut", delay: 0.1 }}
        data-tutorial="creator-performance"
      >
        <GlassCard>
          <div className="flex items-center gap-3 mb-6 pb-4 border-b border-themed">
            <Users className="h-5 w-5 text-blue-500 dark:text-blue-400" />
            <h2 className="text-base font-semibold text-themed">
              Creator Performance
            </h2>
            <span className="ml-auto inline-flex items-center rounded-full border border-themed bg-themed-hover px-2.5 py-0.5 text-[11px] font-medium text-themed-muted">
              {DEMO_CREATORS.length} creators
            </span>
          </div>
          <div className="overflow-x-auto -mx-6">
            <table className="w-full min-w-[700px]">
              <thead>
                <tr className="border-b border-themed">
                  {["Creator", "Videos", "Total Views", "Avg Views", "Earnings", "Payment Status"].map((label) => (
                    <th
                      key={label}
                      className="px-4 py-3 text-left text-xs font-medium text-themed-dim uppercase tracking-wide"
                    >
                      {label}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {sortedByViews.map((c) => {
                  const avg = Math.round(c.views / Math.max(1, c.videos));
                  return (
                    <tr
                      key={c.id}
                      className="border-b border-themed last:border-0 hover:bg-[var(--surface-hover)] transition-colors"
                    >
                      <td className="px-4 py-3 text-sm">
                        <span className="font-medium text-themed">{c.name}</span>
                      </td>
                      <td className="px-4 py-3 text-sm text-themed-muted tabular-nums">
                        {c.videos}
                      </td>
                      <td className="px-4 py-3 text-sm text-themed-muted tabular-nums">
                        {c.views.toLocaleString()}
                      </td>
                      <td className="px-4 py-3 text-sm text-themed-muted tabular-nums">
                        {avg.toLocaleString()}
                      </td>
                      <td className="px-4 py-3 text-sm font-medium text-themed tabular-nums">
                        {formatCurrency(c.earnings)}
                      </td>
                      <td className="px-4 py-3">
                        {c.pendingPayment > 0 ? (
                          <span className="inline-flex items-center rounded-full bg-amber-500/10 border border-amber-500/20 px-2 py-0.5 text-[11px] font-medium text-amber-600 dark:text-amber-300">
                            {formatCurrency(c.pendingPayment)} pending
                          </span>
                        ) : (
                          <span className="inline-flex items-center rounded-full bg-emerald-500/10 border border-emerald-500/20 px-2 py-0.5 text-[11px] font-medium text-emerald-600 dark:text-emerald-300">
                            Paid
                          </span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </GlassCard>
      </motion.div>

      {/* Recent Creator Activity — matches real layout (campaign · time + views) */}
      <motion.div
        initial={{ opacity: 0, y: 12 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.35, ease: "easeOut", delay: 0.15 }}
      >
        <GlassCard>
          <div className="flex items-center gap-3 mb-6 pb-4 border-b border-themed">
            <Activity className="h-5 w-5 text-blue-500 dark:text-blue-400" />
            <h2 className="text-base font-semibold text-themed">
              Recent Creator Activity
            </h2>
          </div>
          <div className="space-y-2">
            {[
              { creator: "Sarah Mitchell", campaign: "Acme Corp UGC Program", time: "2 hours ago", views: 12_400 },
              { creator: "Jake Park", campaign: "Acme Corp UGC Program", time: "5 hours ago", views: 0 },
              { creator: "Maya Chen", campaign: "Acme Corp UGC Program", time: "1 day ago", views: 52_000 },
              { creator: "Alex Rivera", campaign: "Acme Corp UGC Program", time: "2 days ago", views: 0 },
            ].map((item, i) => (
              <div
                key={i}
                className="flex items-center justify-between rounded-lg p-4 surface-secondary hover:bg-[var(--surface-hover)] transition-colors"
              >
                <div className="flex items-start gap-4 flex-1 min-w-0">
                  <div className="rounded-lg p-2 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400">
                    <Video className="h-4 w-4" />
                  </div>
                  <div className="flex-1 min-w-0">
                    <p className="text-sm font-medium text-themed truncate">
                      {item.creator}
                    </p>
                    <div className="mt-1 flex items-center gap-2 text-xs text-themed-dim flex-wrap">
                      <span>{item.campaign}</span>
                      <span>·</span>
                      <span>{item.time}</span>
                    </div>
                  </div>
                </div>
                {item.views > 0 && (
                  <div className="flex items-center gap-1.5 text-themed-muted">
                    <Eye className="h-4 w-4" />
                    <span className="text-sm font-medium tabular-nums">{formatNumber(item.views)}</span>
                  </div>
                )}
              </div>
            ))}
          </div>
        </GlassCard>
      </motion.div>
    </div>
  );
}

// ─── Phase: Creators ───────────────────────────────────────────────────────

function BrandCreatorsView() {
  const totalCreators = DEMO_CREATORS.length;
  const totalVideos = DEMO_CREATORS.reduce((s, c) => s + c.videos, 0);
  const totalViews = DEMO_CREATORS.reduce((s, c) => s + c.views, 0);
  const totalPaid = DEMO_CREATORS.reduce((s, c) => s + c.earnings, 0);

  // Matches the compact-stat strip on the real /brand/creators page:
  // Total Creators / Total Videos / Total Views / Total Paid.
  const stats = [
    { label: "Total Creators", value: totalCreators, icon: Users, color: "text-blue-500" },
    { label: "Total Videos", value: totalVideos, icon: Video, color: "text-blue-600" },
    { label: "Total Views", value: formatNumber(totalViews), icon: Eye, color: "text-cyan-500" },
    { label: "Total Paid", value: formatCurrency(totalPaid), icon: DollarSign, color: "text-emerald-500" },
  ];

  const leaderboard = [...DEMO_CREATORS]
    .sort((a, b) => b.views - a.views)
    .slice(0, 5);

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold tracking-tight text-themed">
          Your <span className="font-display italic text-blue-600 dark:text-blue-400">creators</span>
        </h1>
        <p className="mt-1 text-sm text-themed-muted">
          Manage the creators in your UGC program.
        </p>
      </div>

      {/* Invite Creators (collapsed preview — mirrors InviteCreatorsCard) */}
      <motion.div
        initial={{ opacity: 0, y: 12 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ type: "spring", damping: 25, stiffness: 300 }}
        data-tutorial="invite-creators-card"
      >
        <GlassCard>
          <div className="flex items-center gap-3">
            <Mail className="h-5 w-5 text-cyan-500 dark:text-cyan-400" />
            <h2 className="text-base font-semibold text-themed flex-1">
              Invite Creators
            </h2>
            <ChevronRight className="h-4 w-4 text-themed-dim rotate-90" />
          </div>
        </GlassCard>
      </motion.div>

      {/* Program Leaderboard — mirrors CampaignLeaderboard */}
      <motion.div
        initial={{ opacity: 0, y: 12 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ type: "spring", damping: 25, stiffness: 300, delay: 0.05 }}
        data-tutorial="creators-leaderboard"
      >
        <GlassCard className="p-0 overflow-hidden">
          <div className="px-5 py-4 border-b border-themed flex items-center gap-2">
            <Crown className="w-4 h-4 text-amber-500" />
            <h3 className="text-sm font-semibold text-themed flex-1 text-left">
              Leaderboard
            </h3>
            <ChevronRight className="w-4 h-4 text-themed-dim rotate-90" />
          </div>
          <div className="px-5 pt-4 pb-2 flex gap-2">
            <div className="flex items-center gap-1.5 text-xs font-medium px-3 py-1.5 rounded-lg border border-themed bg-themed-hover text-themed">
              <Users className="w-3.5 h-3.5" />
              Creators
            </div>
            <div className="flex items-center gap-1.5 text-xs font-medium px-3 py-1.5 rounded-lg border border-transparent text-themed-muted">
              <Video className="w-3.5 h-3.5" />
              Videos
            </div>
          </div>
          <ul className="divide-y divide-themed">
            {leaderboard.map((c, i) => (
              <li
                key={c.id}
                className="flex items-center gap-3 px-5 py-3"
              >
                {i === 0 ? (
                  <span className="text-lg">🥇</span>
                ) : i === 1 ? (
                  <span className="text-lg">🥈</span>
                ) : i === 2 ? (
                  <span className="text-lg">🥉</span>
                ) : (
                  <span className="w-7 h-7 rounded-full surface-secondary flex items-center justify-center text-xs font-bold text-themed-muted">
                    {i + 1}
                  </span>
                )}
                <div className="h-8 w-8 rounded-full bg-gradient-to-br from-blue-400 to-cyan-400 flex items-center justify-center text-white text-xs font-bold">
                  {c.name.charAt(0)}
                </div>
                <div className="flex-1 min-w-0">
                  <p className="text-sm font-medium text-themed truncate">
                    {c.name}
                  </p>
                  <div className="flex items-center gap-1 text-[11px] text-themed-dim">
                    <Instagram className="w-3 h-3" />
                    {c.username}
                  </div>
                </div>
                <div className="flex flex-col items-end">
                  <div className="flex items-center gap-1 text-sm font-semibold text-themed">
                    <Eye className="w-3.5 h-3.5 text-themed-dim" />
                    {formatNumber(c.views)}
                  </div>
                  <span className="text-[11px] text-themed-dim">
                    {c.videos} videos
                  </span>
                </div>
              </li>
            ))}
          </ul>
        </GlassCard>
      </motion.div>

      {/* Compact Stat Strip — matches real page (surface-card + divide-x) */}
      <div
        data-tutorial="creators-stat-cards"
        className="surface-card p-0 overflow-hidden"
      >
        <div className="grid grid-cols-2 lg:grid-cols-4 divide-x divide-[var(--glass-border)]">
          {stats.map((stat, i) => {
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
                    {stat.value}
                  </p>
                </div>
              </motion.div>
            );
          })}
        </div>
      </div>

      {/* Creators table — matches real columns: Creator / Accounts / Videos / Total Views / Total Paid / Joined */}
      <motion.div
        initial={{ opacity: 0, y: 20 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ delay: 0.2 }}
        data-tutorial="creators-table"
      >
        <GlassCard className="overflow-hidden !p-0">
          <div className="overflow-x-auto">
            <table className="w-full min-w-[640px]">
              <thead>
                <tr className="border-b border-themed text-left text-xs font-medium text-themed-dim uppercase tracking-wide">
                  <th className="px-4 py-3">Creator</th>
                  <th className="px-4 py-3">Accounts</th>
                  <th className="px-4 py-3">Videos</th>
                  <th className="px-4 py-3">Total Views</th>
                  <th className="px-4 py-3">Total Paid</th>
                  <th className="px-4 py-3">Joined</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-themed">
                {DEMO_CREATORS.map((c) => (
                  <tr
                    key={c.id}
                    className="hover:bg-[var(--surface-hover)] transition-colors cursor-pointer"
                  >
                    <td className="px-4 py-3">
                      <div className="flex items-center gap-3">
                        <div className="h-9 w-9 rounded-full bg-gradient-to-br from-blue-600/30 to-cyan-500/30 border border-themed flex items-center justify-center text-xs font-bold text-themed">
                          {c.name.charAt(0)}
                        </div>
                        <div>
                          <p className="text-sm font-medium text-themed">{c.name}</p>
                          <p className="text-xs text-themed-dim">{c.username}</p>
                        </div>
                      </div>
                    </td>
                    <td className="px-4 py-3">
                      <div className="flex items-center gap-1.5">
                        <Instagram className="h-3.5 w-3.5 text-pink-500" />
                        <TikTokIcon className="h-3.5 w-3.5 text-themed" />
                      </div>
                    </td>
                    <td className="px-4 py-3 text-sm text-themed-muted tabular-nums">{c.videos}</td>
                    <td className="px-4 py-3 text-sm text-themed-muted tabular-nums">
                      {formatNumber(c.views)}
                    </td>
                    <td className="px-4 py-3 text-sm font-medium text-themed tabular-nums">
                      {formatCurrency(c.earnings)}
                    </td>
                    <td className="px-4 py-3 text-sm text-themed-dim">2 weeks ago</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </GlassCard>
      </motion.div>
    </div>
  );
}

// ─── Phase: Creator Detail ─────────────────────────────────────────────────

function BrandCreatorDetailView() {
  // Mock data tailored to the real /brand/creators/[id] page shape.
  const creator = {
    name: "Sarah Mitchell",
    username: "sarahm",
    joinedAt: "Mar 28, 2026",
    totalViews: 458_000,
    videoCount: 24,
    totalPaid: 2400,
    platforms: ["INSTAGRAM", "TIKTOK"] as const,
  };

  const viewsOverTime90d = Array.from({ length: 90 }, (_, i) => {
    const d = new Date(2026, 0, 12 + i);
    return {
      date: d.toISOString().slice(0, 10),
      views: Math.floor(3200 + Math.abs(Math.sin(i * 0.18)) * 9000 + i * 90),
    };
  });

  const earnings12m = [
    { month: "May", earnings: 120 },
    { month: "Jun", earnings: 180 },
    { month: "Jul", earnings: 240 },
    { month: "Aug", earnings: 210 },
    { month: "Sep", earnings: 320 },
    { month: "Oct", earnings: 280 },
    { month: "Nov", earnings: 360 },
    { month: "Dec", earnings: 410 },
    { month: "Jan", earnings: 420 },
    { month: "Feb", earnings: 580 },
    { month: "Mar", earnings: 640 },
    { month: "Apr", earnings: 760 },
  ];

  const postFrequency90d = Array.from({ length: 90 }, (_, i) => {
    const d = new Date(2026, 0, 12 + i);
    return {
      date: d.toISOString().slice(0, 10),
      posts: i % 9 === 0 ? 0 : i % 6 === 0 ? 3 : i % 3 === 0 ? 2 : 1,
    };
  });

  const platformViews = [
    { name: "Instagram", views: 287_000, fill: "#E1306C" },
    { name: "TikTok", views: 171_000, fill: "#6366f1" },
  ];

  const topVideoDates = ["Apr 3, 2026", "Mar 28, 2026", "Mar 21, 2026", "Mar 14, 2026"];

  const stats = [
    { label: "Total Views", value: formatNumber(creator.totalViews), icon: Eye, color: "text-cyan-500" },
    { label: "Total Videos", value: formatNumber(creator.videoCount), icon: Video, color: "text-violet-500" },
    { label: "Total Paid", value: formatCurrency(creator.totalPaid), icon: DollarSign, color: "text-emerald-500" },
    { label: "Platforms", value: String(creator.platforms.length), icon: Share2, color: "text-blue-500" },
  ];

  return (
    <div className="space-y-6">
      {/* Back button */}
      <button
        type="button"
        className="flex items-center gap-2 text-sm text-themed-muted hover:text-themed transition-colors"
      >
        <ArrowLeft size={16} />
        Back to Creators
      </button>

      {/* Creator header */}
      <GlassCard>
        <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex items-center gap-4">
            <div className="flex h-16 w-16 items-center justify-center rounded-full bg-gradient-to-br from-blue-600/30 to-cyan-500/30 border border-themed text-lg font-bold text-themed">
              SM
            </div>
            <div>
              <h1 className="text-2xl font-bold tracking-tight text-themed">
                {creator.name}
              </h1>
              <p className="mt-1 text-sm text-themed-muted">
                @{creator.username}
                <span className="mx-2 text-themed-dim">•</span>
                Joined {creator.joinedAt}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <Instagram className="h-5 w-5 text-[var(--color-instagram)]" />
            <TikTokIcon className="h-5 w-5 text-themed" />
          </div>
        </div>
      </GlassCard>

      {/* Payout Info */}
      <GlassCard>
        <div className="flex items-center gap-3 mb-6 pb-4 border-b border-themed">
          <DollarSign className="h-5 w-5 text-emerald-500 dark:text-emerald-400" />
          <h2 className="text-base font-semibold text-themed">Payout Info</h2>
        </div>
        <div className="space-y-2">
          <div className="flex items-center gap-2">
            <span className="inline-flex items-center rounded-full bg-[var(--surface-secondary)] px-2.5 py-0.5 text-xs font-medium text-themed">
              PayPal
            </span>
          </div>
          <p className="text-sm text-themed-muted">s••••@gmail.com</p>
        </div>
      </GlassCard>

      {/* Compact Stat Strip */}
      <div className="surface-card p-0 overflow-hidden">
        <div className="grid grid-cols-2 lg:grid-cols-4 divide-x divide-[var(--glass-border)]">
          {stats.map((stat, i) => {
            const Icon = stat.icon;
            return (
              <motion.div
                key={stat.label}
                className="flex items-center gap-3 p-4"
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                transition={{ delay: i * 0.04 }}
              >
                <Icon className={cn("h-4 w-4 shrink-0", stat.color)} />
                <div className="min-w-0">
                  <p className="text-xs text-themed-dim truncate">{stat.label}</p>
                  <p className="text-lg font-semibold text-themed tabular-nums">
                    {stat.value}
                  </p>
                </div>
              </motion.div>
            );
          })}
        </div>
      </div>

      {/* Chart 1: Views Over Time (last 90 days) */}
      <motion.div
        initial={{ opacity: 0, y: 20 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ type: "spring", damping: 25, stiffness: 300, delay: 0.1 }}
        data-tutorial="creator-views-chart"
      >
        <GlassCard>
          <div className="flex items-center gap-3 mb-6 pb-4 border-b border-themed">
            <BarChart3 className="h-5 w-5 text-blue-500 dark:text-blue-400" />
            <h2 className="text-base font-semibold text-themed">Views Over Time (last 90 days)</h2>
          </div>
          <ResponsiveContainer width="100%" height={280}>
            <AreaChart data={viewsOverTime90d}>
              <defs>
                <linearGradient id="demoCreatorViewsGradient" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="5%" stopColor="#3b82f6" stopOpacity={0.3} />
                  <stop offset="95%" stopColor="#3b82f6" stopOpacity={0} />
                </linearGradient>
              </defs>
              <CartesianGrid strokeDasharray="3 3" stroke="var(--glass-border)" />
              <XAxis
                dataKey="date"
                tick={{ fill: "var(--glass-text-dim)", fontSize: 11 }}
                tickFormatter={(v: string) => v.slice(5)}
              />
              <YAxis
                tick={{ fill: "var(--glass-text-dim)", fontSize: 11 }}
                tickFormatter={(v: number) => formatNumber(v)}
              />
              <Tooltip
                contentStyle={chartTooltipStyle}
                formatter={(value) => [formatNumber(Number(value ?? 0)), "Views"]}
              />
              <Area
                type="monotone"
                dataKey="views"
                stroke="#3b82f6"
                fill="url(#demoCreatorViewsGradient)"
                strokeWidth={2}
              />
            </AreaChart>
          </ResponsiveContainer>
        </GlassCard>
      </motion.div>

      {/* Chart 2: Views Per Platform */}
      <motion.div
        initial={{ opacity: 0, y: 20 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ type: "spring", damping: 25, stiffness: 300, delay: 0.15 }}
        data-tutorial="platform-split"
      >
        <GlassCard>
          <div className="flex items-center gap-3 mb-6 pb-4 border-b border-themed">
            <Share2 className="h-5 w-5 text-pink-500 dark:text-pink-400" />
            <h2 className="text-base font-semibold text-themed">Views Per Platform</h2>
          </div>
          <ResponsiveContainer width="100%" height={240}>
            <BarChart data={platformViews}>
              <CartesianGrid strokeDasharray="3 3" stroke="var(--glass-border)" />
              <XAxis
                dataKey="name"
                tick={{ fill: "var(--glass-text-dim)", fontSize: 12 }}
              />
              <YAxis
                tick={{ fill: "var(--glass-text-dim)", fontSize: 11 }}
                tickFormatter={(v: number) => formatNumber(v)}
              />
              <Tooltip
                contentStyle={chartTooltipStyle}
                formatter={(value) => [formatNumber(Number(value ?? 0)), "Views"]}
              />
              <Bar dataKey="views" radius={[8, 8, 0, 0]} />
            </BarChart>
          </ResponsiveContainer>
        </GlassCard>
      </motion.div>

      {/* Chart 3: Earnings Per Month (last 12 months) */}
      <motion.div
        initial={{ opacity: 0, y: 20 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ type: "spring", damping: 25, stiffness: 300, delay: 0.2 }}
      >
        <GlassCard>
          <div className="flex items-center gap-3 mb-6 pb-4 border-b border-themed">
            <TrendingUp className="h-5 w-5 text-amber-500 dark:text-amber-400" />
            <h2 className="text-base font-semibold text-themed">Earnings Per Month (last 12 months)</h2>
          </div>
          <ResponsiveContainer width="100%" height={280}>
            <BarChart data={earnings12m}>
              <CartesianGrid strokeDasharray="3 3" stroke="var(--glass-border)" />
              <XAxis
                dataKey="month"
                tick={{ fill: "var(--glass-text-dim)", fontSize: 11 }}
              />
              <YAxis
                tick={{ fill: "var(--glass-text-dim)", fontSize: 11 }}
                tickFormatter={(v: number) => `$${formatNumber(v)}`}
              />
              <Tooltip
                contentStyle={chartTooltipStyle}
                formatter={(value) => [formatCurrency(Number(value ?? 0)), "Earnings"]}
              />
              <Bar dataKey="earnings" fill="#f59e0b" radius={[8, 8, 0, 0]} />
            </BarChart>
          </ResponsiveContainer>
        </GlassCard>
      </motion.div>

      {/* Chart 4: Post Frequency (last 90 days) */}
      <motion.div
        initial={{ opacity: 0, y: 20 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ type: "spring", damping: 25, stiffness: 300, delay: 0.25 }}
      >
        <GlassCard>
          <div className="flex items-center gap-3 mb-6 pb-4 border-b border-themed">
            <Calendar className="h-5 w-5 text-emerald-500 dark:text-emerald-400" />
            <h2 className="text-base font-semibold text-themed">Post Frequency (last 90 days)</h2>
          </div>
          <ResponsiveContainer width="100%" height={240}>
            <BarChart data={postFrequency90d}>
              <CartesianGrid strokeDasharray="3 3" stroke="var(--glass-border)" />
              <XAxis
                dataKey="date"
                tick={{ fill: "var(--glass-text-dim)", fontSize: 11 }}
                tickFormatter={(v: string) => v.slice(5)}
              />
              <YAxis
                allowDecimals={false}
                tick={{ fill: "var(--glass-text-dim)", fontSize: 11 }}
              />
              <Tooltip
                contentStyle={chartTooltipStyle}
                formatter={(value) => [String(value ?? 0), "Posts"]}
              />
              <Bar dataKey="posts" fill="#10b981" radius={[4, 4, 0, 0]} />
            </BarChart>
          </ResponsiveContainer>
        </GlassCard>
      </motion.div>

      {/* Top Videos */}
      <motion.div
        initial={{ opacity: 0, y: 20 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ type: "spring", damping: 25, stiffness: 300, delay: 0.3 }}
        data-tutorial="top-videos"
      >
        <GlassCard>
          <div className="flex items-center gap-3 mb-6 pb-4 border-b border-themed">
            <Video className="h-5 w-5 text-emerald-500 dark:text-emerald-400" />
            <h2 className="text-base font-semibold text-themed">Top Videos</h2>
          </div>
          <div className="overflow-x-auto -mx-6">
            <table className="w-full">
              <thead>
                <tr className="border-b border-themed">
                  <th className="px-4 py-3 text-left text-xs font-medium text-themed-dim uppercase tracking-wide">
                    Video
                  </th>
                  <th className="px-4 py-3 text-left text-xs font-medium text-themed-dim uppercase tracking-wide">
                    Platform
                  </th>
                  <th className="px-4 py-3 text-right text-xs font-medium text-themed-dim uppercase tracking-wide">
                    Views
                  </th>
                  <th className="px-4 py-3 text-right text-xs font-medium text-themed-dim uppercase tracking-wide">
                    Published
                  </th>
                </tr>
              </thead>
              <tbody>
                {DEMO_TOP_VIDEOS.map((v, i) => (
                  <tr
                    key={v.postId}
                    className="border-b border-themed last:border-b-0 hover:bg-[var(--surface-hover)] transition-colors"
                  >
                    <td className="px-4 py-3">
                      <div className="flex items-center gap-3">
                        <span className="text-xs text-themed-dim w-6 text-right font-mono">
                          #{i + 1}
                        </span>
                        <div className="w-10 h-10 rounded-lg surface-secondary flex items-center justify-center overflow-hidden shrink-0">
                          <Video className="w-4 h-4 text-themed-dim" />
                        </div>
                        <span className="text-sm text-themed truncate max-w-[240px]">
                          {v.caption}
                        </span>
                      </div>
                    </td>
                    <td className="px-4 py-3">
                      {v.platform === "INSTAGRAM" ? (
                        <Instagram className="h-4 w-4 text-[var(--color-instagram)]" />
                      ) : (
                        <TikTokIcon className="h-4 w-4 text-themed" />
                      )}
                    </td>
                    <td className="px-4 py-3 text-right text-sm text-themed tabular-nums">
                      {formatNumber(v.views)}
                    </td>
                    <td className="px-4 py-3 text-right text-xs text-themed-dim tabular-nums">
                      {topVideoDates[i] ?? ""}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </GlassCard>
      </motion.div>
    </div>
  );
}


// ─── Phase: Content Approval ───────────────────────────────────────────────

function BrandApprovalView() {
  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold tracking-tight text-themed">
          Content <span className="font-display italic text-blue-600 dark:text-blue-400">approval</span>
        </h1>
        <p className="mt-1 text-sm text-themed-muted">
          Review and approve creator content before it goes live.
        </p>
      </div>

      {/* Approval Settings — mirrors the real approval-settings card */}
      <GlassCard>
        <div className="flex items-center gap-3 mb-6 pb-4 border-b border-themed">
          <CheckSquare className="h-5 w-5 text-emerald-500 dark:text-emerald-400" />
          <h2 className="text-base font-semibold text-themed">Approval Settings</h2>
        </div>
        <div className="space-y-5">
          <label className="flex items-center gap-3 cursor-pointer">
            <input
              type="checkbox"
              defaultChecked
              className="h-4 w-4 accent-blue-500"
              readOnly
            />
            <span className="text-sm text-themed">
              Require approval before publishing creator posts
            </span>
          </label>
          <div>
            <label className="block text-sm font-medium text-themed-muted mb-2">
              Approval Channel
            </label>
            <div className="flex flex-wrap gap-3">
              {[
                { value: "ON_SITE", label: "On-site", checked: true },
                { value: "DISCORD", label: "Discord", checked: false },
                { value: "SLACK", label: "Slack", checked: false },
              ].map((ch) => (
                <label key={ch.value} className="flex items-center gap-2 cursor-pointer">
                  <input
                    type="radio"
                    name="demo-approval-mode"
                    defaultChecked={ch.checked}
                    className="accent-blue-500"
                    readOnly
                  />
                  <span className="text-sm text-themed">{ch.label}</span>
                </label>
              ))}
            </div>
          </div>
          <div className="flex justify-end pt-2">
            <Button size="sm" variant="primary">
              <Check size={14} className="mr-1.5" />
              Save settings
            </Button>
          </div>
        </div>
      </GlassCard>

      {/* Filters — real page uses <select> chips once there are posts */}
      <div data-tutorial="approval-filter" className="flex flex-wrap items-center gap-3">
        <Filter className="h-4 w-4 text-themed-dim" />
        <div className="surface-card rounded-lg px-3 py-2 text-sm text-themed border border-themed">
          All Creators
        </div>
        <div className="surface-card rounded-lg px-3 py-2 text-sm text-themed border border-themed">
          All Campaigns
        </div>
        <div className="ml-auto text-sm text-themed-muted">
          {DEMO_PENDING_POSTS.length} pending
        </div>
      </div>

      {/* Queue */}
      <div data-tutorial="approval-queue" className="space-y-4">
        {DEMO_PENDING_POSTS.map((post, i) => (
          <motion.div
            key={post.id}
            initial={{ opacity: 0, y: 20 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ type: "spring", damping: 25, stiffness: 300, delay: i * 0.06 }}
          >
            <GlassCard className="p-5">
              <div className="flex flex-col md:flex-row gap-5">
                {/* Thumbnail placeholder */}
                <div className="relative w-full md:w-40 h-48 md:h-28 rounded-lg bg-gradient-to-br from-slate-700 to-slate-900 flex items-center justify-center shrink-0 overflow-hidden">
                  <Video className="h-8 w-8 text-white/40" />
                  <div className="absolute top-2 left-2 bg-black/60 backdrop-blur-sm rounded px-2 py-0.5 text-xs text-white flex items-center gap-1">
                    {post.platform === "INSTAGRAM" ? (
                      <Instagram className="h-3 w-3" />
                    ) : (
                      <TikTokIcon className="h-3 w-3" />
                    )}
                    <span>{post.platform === "INSTAGRAM" ? "Reel" : "TikTok"}</span>
                  </div>
                </div>

                <div className="flex-1 min-w-0">
                  <div className="flex items-start justify-between gap-3 mb-2">
                    <div>
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="text-sm font-semibold text-themed">{post.creatorName}</span>
                        <span className="text-xs text-themed-dim">{post.creatorUsername}</span>
                      </div>
                      <div className="flex items-center gap-1.5 mt-1">
                        <span
                          className="inline-block h-2 w-2 rounded-full"
                          style={{ backgroundColor: post.campaignColor }}
                        />
                        <span className="text-xs text-themed-muted">{post.campaignName}</span>
                      </div>
                    </div>
                    <div className="flex items-center gap-1.5 text-xs text-themed-dim shrink-0">
                      <Calendar className="h-3 w-3" />
                      {formatDateTime(post.scheduledAt)}
                    </div>
                  </div>

                  <p className="text-sm text-themed-muted mb-4 line-clamp-2">{post.description}</p>

                  <div className="flex items-center gap-2 flex-wrap">
                    <Button variant="primary" size="sm">
                      <Check className="h-4 w-4 mr-1.5" />
                      Approve
                    </Button>
                    <Button variant="ghost" size="sm" className="border border-themed">
                      <X className="h-4 w-4 mr-1.5" />
                      Reject
                    </Button>
                    <Button variant="ghost" size="sm" className="ml-auto text-themed-muted">
                      View full post
                      <ChevronRight className="h-4 w-4 ml-1" />
                    </Button>
                  </div>
                </div>
              </div>
            </GlassCard>
          </motion.div>
        ))}
      </div>
    </div>
  );
}

// ─── Phase: Analytics ──────────────────────────────────────────────────────

function BrandAnalyticsView() {
  const totalVideos = DEMO_CREATORS.reduce((s, c) => s + c.videos, 0);
  const totalViews = DEMO_CREATORS.reduce((s, c) => s + c.views, 0);
  const instagramShare = 0.62;
  const tiktokShare = 0.38;

  const stats = [
    { label: "Total Views", value: formatNumber(totalViews), icon: Eye },
    { label: "Total Videos", value: totalVideos, icon: Video },
    { label: "Total Creators", value: DEMO_CREATORS.length, icon: Users },
  ];

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold tracking-tight text-themed">
          Program <span className="font-display italic text-blue-600 dark:text-blue-400">analytics</span>
        </h1>
        <p className="mt-1 text-sm text-themed-muted">
          Performance roll-up across every campaign and creator.
        </p>
      </div>

      {/* Stats */}
      <div data-tutorial="analytics-stats" className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        {stats.map((stat, i) => {
          const Icon = stat.icon;
          return (
            <motion.div
              key={stat.label}
              initial={{ opacity: 0, y: 20 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ type: "spring", damping: 25, stiffness: 300, delay: i * 0.05 }}
            >
              <GlassCard className="p-5">
                <div className="flex items-center justify-between mb-3">
                  <p className="text-xs font-medium uppercase tracking-wide text-themed-muted">
                    {stat.label}
                  </p>
                  <Icon className="h-4 w-4 text-themed-dim" />
                </div>
                <p className="text-lg font-semibold text-themed tabular-nums">{stat.value}</p>
              </GlassCard>
            </motion.div>
          );
        })}
      </div>

      {/* Views Chart */}
      <motion.div
        initial={{ opacity: 0, y: 20 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ delay: 0.2 }}
        data-tutorial="analytics-chart"
      >
        <GlassCard className="p-6">
          <div className="flex items-center gap-3 mb-5">
            <TrendingUp className="h-5 w-5 text-blue-500" />
            <h2 className="text-base font-semibold text-themed">Views Over Time</h2>
          </div>
          <ResponsiveContainer width="100%" height={260}>
            <AreaChart data={DEMO_ANALYTICS_VIEWS} margin={{ top: 4, right: 4, left: -12, bottom: 0 }}>
              <defs>
                <linearGradient id="brandViewsGrad" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="5%" stopColor="#3B82F6" stopOpacity={0.35} />
                  <stop offset="95%" stopColor="#3B82F6" stopOpacity={0} />
                </linearGradient>
              </defs>
              <CartesianGrid strokeDasharray="3 3" stroke="var(--glass-border)" />
              <XAxis
                dataKey="date"
                tick={{ fill: "var(--glass-text-dim)", fontSize: 11 }}
                axisLine={false}
                tickLine={false}
                interval={4}
              />
              <YAxis
                tick={{ fill: "var(--glass-text-dim)", fontSize: 11 }}
                axisLine={false}
                tickLine={false}
                tickFormatter={(v) => `${(v / 1000).toFixed(0)}K`}
              />
              <Tooltip contentStyle={chartTooltipStyle} />
              <Area type="monotone" dataKey="views" stroke="#3B82F6" strokeWidth={2} fill="url(#brandViewsGrad)" />
            </AreaChart>
          </ResponsiveContainer>
        </GlassCard>
      </motion.div>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        {/* Top Videos */}
        <motion.div
          className="lg:col-span-2"
          initial={{ opacity: 0, y: 20 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ delay: 0.3 }}
          data-tutorial="top-videos"
        >
          <GlassCard>
            <div className="flex items-center gap-3 mb-6 pb-4 border-b border-themed">
              <Crown className="text-amber-500 h-5 w-5" />
              <h2 className="text-base font-semibold text-themed">Top Performing Videos</h2>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full min-w-[450px]">
                <thead>
                  <tr className="text-left text-xs font-medium text-themed-dim uppercase tracking-wide">
                    <th className="px-4 py-3">Rank</th>
                    <th className="px-4 py-3">Video</th>
                    <th className="px-4 py-3">Creator</th>
                    <th className="px-4 py-3 text-right">Views</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-themed">
                  {DEMO_TOP_VIDEOS.map((v, i) => (
                    <tr key={v.postId}>
                      <td className="px-4 py-3 text-sm font-semibold text-themed tabular-nums">#{i + 1}</td>
                      <td className="px-4 py-3">
                        <div className="flex items-center gap-2">
                          {v.platform === "INSTAGRAM" ? (
                            <Instagram className="h-3.5 w-3.5 text-pink-500 shrink-0" />
                          ) : (
                            <TikTokIcon className="h-3.5 w-3.5 text-themed shrink-0" />
                          )}
                          <span className="text-sm text-themed truncate max-w-[260px]">{v.caption}</span>
                        </div>
                      </td>
                      <td className="px-4 py-3 text-sm text-themed-muted">{v.creatorName}</td>
                      <td className="px-4 py-3 text-sm font-semibold text-themed text-right tabular-nums">
                        {formatNumber(v.views)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </GlassCard>
        </motion.div>

        {/* Platform Split */}
        <motion.div
          initial={{ opacity: 0, y: 20 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ delay: 0.4 }}
        >
          <GlassCard className="p-6">
            <h2 className="text-sm font-semibold text-themed mb-5">Platform Split</h2>
            <div className="space-y-4">
              <div>
                <div className="flex items-center justify-between mb-2">
                  <div className="flex items-center gap-2">
                    <Instagram className="h-4 w-4 text-pink-500" />
                    <span className="text-sm text-themed">Instagram</span>
                  </div>
                  <span className="text-sm font-semibold text-themed tabular-nums">
                    {formatNumber(Math.round(totalViews * instagramShare))}
                  </span>
                </div>
                <div className="h-2 rounded-full bg-[var(--surface-secondary)] overflow-hidden">
                  <motion.div
                    className="h-full rounded-full bg-pink-500 origin-left"
                    initial={{ scaleX: 0 }}
                    animate={{ scaleX: instagramShare }}
                    transition={{ type: "spring", stiffness: 120, damping: 20, delay: 0.3 }}
                  />
                </div>
              </div>
              <div>
                <div className="flex items-center justify-between mb-2">
                  <div className="flex items-center gap-2">
                    <TikTokIcon className="h-4 w-4 text-themed" />
                    <span className="text-sm text-themed">TikTok</span>
                  </div>
                  <span className="text-sm font-semibold text-themed tabular-nums">
                    {formatNumber(Math.round(totalViews * tiktokShare))}
                  </span>
                </div>
                <div className="h-2 rounded-full bg-[var(--surface-secondary)] overflow-hidden">
                  <motion.div
                    className="h-full rounded-full bg-cyan-400 origin-left"
                    initial={{ scaleX: 0 }}
                    animate={{ scaleX: tiktokShare }}
                    transition={{ type: "spring", stiffness: 120, damping: 20, delay: 0.4 }}
                  />
                </div>
              </div>
            </div>
          </GlassCard>
        </motion.div>
      </div>
    </div>
  );
}

// ─── Phase: Team ───────────────────────────────────────────────────────────

function BrandTeamView() {
  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold tracking-tight text-themed">
          Your <span className="font-display italic text-blue-600 dark:text-blue-400">team</span>
        </h1>
        <p className="mt-1 text-sm text-themed-muted">
          Invite teammates and assign roles to help manage your brand.
        </p>
      </div>

      {/* Invite Form */}
      <motion.div
        initial={{ opacity: 0, y: 20 }}
        animate={{ opacity: 1, y: 0 }}
        data-tutorial="team-invite"
      >
        <GlassCard className="p-6">
          <div className="flex items-center gap-3 mb-5 pb-4 border-b border-themed">
            <UserPlus className="text-blue-500 h-5 w-5" />
            <h2 className="text-base font-semibold text-themed">Invite Team Member</h2>
          </div>
          <div className="flex flex-col sm:flex-row gap-3">
            <div className="flex-1 flex items-center gap-2 px-4 py-2.5 rounded-lg bg-black/5 dark:bg-white/5 border border-themed">
              <Mail className="h-4 w-4 text-themed-dim shrink-0" />
              <span className="text-sm text-themed-dim flex-1">teammate@acme.com</span>
            </div>
            <div className="surface-secondary rounded-lg px-4 py-2.5 border border-themed flex items-center gap-2 text-sm">
              <Shield className="h-4 w-4 text-themed-dim" />
              <span className="text-themed">Manager</span>
            </div>
            <Button variant="primary">
              <Send className="h-4 w-4 mr-2" />
              Send Invite
            </Button>
          </div>
          <p className="text-xs text-themed-dim mt-3">
            Managers can approve content, manage campaigns, and run pay cycles. Viewers can only see analytics.
          </p>
        </GlassCard>
      </motion.div>

      {/* Team List */}
      <motion.div
        initial={{ opacity: 0, y: 20 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ delay: 0.15 }}
        data-tutorial="team-list"
      >
        <GlassCard>
          <div className="flex items-center gap-3 mb-6 pb-4 border-b border-themed">
            <Users className="text-blue-600 h-5 w-5" />
            <h2 className="text-base font-semibold text-themed">Team Members</h2>
            <span className="ml-auto text-sm text-themed-muted">
              {DEMO_TEAM.length} member{DEMO_TEAM.length === 1 ? "" : "s"}
            </span>
          </div>
          <div className="space-y-3">
            {DEMO_TEAM.map((member) => (
              <div
                key={member.id}
                className="flex items-center gap-4 p-4 rounded-xl bg-black/5 dark:bg-white/5 border border-themed"
              >
                <div className="h-10 w-10 rounded-full bg-gradient-to-br from-blue-500 to-cyan-400 flex items-center justify-center text-white text-sm font-bold shrink-0">
                  {member.name.charAt(0)}
                </div>
                <div className="flex-1 min-w-0">
                  <p className="text-sm font-semibold text-themed truncate">{member.name}</p>
                  <p className="text-xs text-themed-dim truncate">{member.email}</p>
                </div>
                <span
                  className={cn(
                    "text-xs font-semibold px-2.5 py-1 rounded-full shrink-0",
                    member.role === "OWNER" && "bg-amber-500/10 text-amber-600 dark:text-amber-400",
                    member.role === "MANAGER" && "bg-blue-500/10 text-blue-600 dark:text-blue-400",
                    member.role === "VIEWER" && "bg-slate-500/10 text-slate-600 dark:text-slate-400",
                  )}
                >
                  {member.role}
                </span>
              </div>
            ))}
          </div>
        </GlassCard>
      </motion.div>
    </div>
  );
}

// ─── Phase content dispatcher ──────────────────────────────────────────────

function PhaseContent({ phase }: { phase: BrandTutorialPhase }) {
  switch (phase) {
    case "brand-dashboard":
      return <BrandDashboardView />;
    case "brand-creators":
      return <BrandCreatorsView />;
    case "brand-creator-detail":
      return <BrandCreatorDetailView />;
    case "brand-approval":
      return <BrandApprovalView />;
    case "brand-analytics":
      return <BrandAnalyticsView />;
    case "brand-team":
      return <BrandTeamView />;
  }
}

// ─── Main onboarding page ──────────────────────────────────────────────────

export default function BrandOnboardingPage() {
  const router = useRouter();
  const { data: session, status } = useSession();
  const [currentPhaseIndex, setCurrentPhaseIndex] = useState(0);
  const [isSkipping, setIsSkipping] = useState(false);
  const [isFinishing, setIsFinishing] = useState(false);
  const driverRef = useRef<Driver | null>(null);

  const currentPhase = BRAND_PHASE_ORDER[currentPhaseIndex];

  // Redirect non-BRAND users
  useEffect(() => {
    if (status === "unauthenticated") {
      router.push("/login");
      return;
    }
    if (status !== "authenticated") return;

    // Ensure user is a brand — otherwise send them to creator onboarding
    fetch("/api/user/profile")
      .then((r) => (r.ok ? r.json() : null))
      .then((profile) => {
        if (!profile) return;
        if (profile.role !== "BRAND") {
          router.push("/onboarding");
        }
      })
      .catch(() => {});
  }, [status, router]);

  const destroyDriver = useCallback(() => {
    if (driverRef.current) {
      try {
        driverRef.current.destroy();
      } catch {
        /* noop */
      }
      driverRef.current = null;
    }
  }, []);

  const handleSkip = useCallback(async () => {
    setIsSkipping(true);
    destroyDriver();
    await completeBrandTutorialWithCleanup();
    router.push("/brand/dashboard");
  }, [destroyDriver, router]);

  const handleFinish = useCallback(async () => {
    setIsFinishing(true);
    destroyDriver();
    await completeBrandTutorialWithCleanup();
    router.push("/brand/dashboard");
  }, [destroyDriver, router]);

  const advanceToNextPhase = useCallback(() => {
    const nextIndex = currentPhaseIndex + 1;
    if (nextIndex >= BRAND_TOTAL_PHASES) {
      handleFinish();
    } else {
      setCurrentPhaseIndex(nextIndex);
    }
  }, [currentPhaseIndex, handleFinish]);

  const goToPreviousPhase = useCallback(() => {
    if (currentPhaseIndex === 0) return;
    setCurrentPhaseIndex(currentPhaseIndex - 1);
  }, [currentPhaseIndex]);

  // Start driver.js for current phase after DOM renders
  useEffect(() => {
    if (status !== "authenticated") return;

    const timer = window.setTimeout(() => {
      const steps = getBrandSteps(currentPhase, currentPhaseIndex);
      if (steps.length === 0) return;

      destroyDriver();

      const isLastPhase = currentPhaseIndex === BRAND_TOTAL_PHASES - 1;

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
        onDestroyStarted: () => false,
      });

      driverRef.current = driverObj;
      driverObj.drive();
    }, 500);

    return () => {
      window.clearTimeout(timer);
    };
    // advanceToNextPhase is stable via useCallback
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentPhaseIndex, status]);

  // Cleanup on unmount
  useEffect(() => {
    return () => {
      destroyDriver();
    };
  }, [destroyDriver]);

  if (status === "loading") {
    return (
      <div className="min-h-screen flex items-center justify-center bg-gray-50 dark:bg-[var(--background)]">
        <div className="text-center">
          <Spinner size="lg" />
          <p className="mt-4 text-themed-muted text-sm animate-pulse">
            Preparing your brand demo...
          </p>
        </div>
      </div>
    );
  }

  if (status === "unauthenticated") {
    return null;
  }

  const progressPct = ((currentPhaseIndex + 1) / BRAND_TOTAL_PHASES) * 100;
  const isFirstPhase = currentPhaseIndex === 0;
  const isLastPhase = currentPhaseIndex === BRAND_TOTAL_PHASES - 1;

  return (
    <div className="min-h-screen bg-gray-50 dark:bg-[var(--background)] flex">
      {/* Demo sidebar */}
      <BrandDemoSidebar currentPhase={currentPhase} />

      {/* Main content */}
      <div className="flex-1 flex flex-col min-h-screen overflow-hidden">
        {/* Top bar with progress */}
        <div
          className="sticky top-0 z-[50] flex items-center justify-between px-4 sm:px-6 py-3 border-b border-white/5"
          style={{
            background:
              "linear-gradient(135deg, rgba(37,99,235,0.92) 0%, rgba(6,182,212,0.92) 100%)",
          }}
        >
          <div className="flex items-center gap-4 flex-1 min-w-0">
            {/* Brand badge */}
            <div className="hidden sm:flex items-center gap-2 shrink-0">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={DEMO_BRAND.logo} alt="" className="h-6 w-6 rounded" />
              <span className="text-white text-sm font-semibold">
                Brand Demo - {DEMO_BRAND.name}
              </span>
            </div>

            {/* Progress */}
            <div className="flex-1 max-w-md flex items-center gap-3">
              <div className="flex-1 h-1.5 rounded-full bg-white/20 overflow-hidden">
                <motion.div
                  className="h-full rounded-full bg-white origin-left"
                  initial={false}
                  animate={{ scaleX: progressPct / 100 }}
                  transition={{ type: "spring", stiffness: 120, damping: 20 }}
                  style={{ transformOrigin: "left" }}
                />
              </div>
              <span className="text-white/90 text-xs font-medium whitespace-nowrap">
                {currentPhaseIndex + 1} / {BRAND_TOTAL_PHASES} - {BRAND_PHASE_LABELS[currentPhase]}
              </span>
            </div>
          </div>

          <button
            type="button"
            onClick={handleSkip}
            disabled={isSkipping || isFinishing}
            className={cn(
              "shrink-0 ml-4 px-3 py-1.5 rounded-full text-xs font-medium transition-all",
              "text-white/80 hover:text-white hover:bg-white/10",
              (isSkipping || isFinishing) && "opacity-50 cursor-not-allowed",
            )}
          >
            {isSkipping ? "Finishing..." : "Skip Tour"}
          </button>
        </div>

        {/* Phase content */}
        <div className="flex-1 overflow-y-auto">
          <div className="mx-auto max-w-6xl px-4 sm:px-6 lg:px-8 py-8">
            <AnimatePresence mode="wait">
              <motion.div
                key={currentPhase}
                initial={{ opacity: 0, y: 20 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -20 }}
                transition={{ type: "spring", damping: 25, stiffness: 300 }}
              >
                <PhaseContent phase={currentPhase} />
              </motion.div>
            </AnimatePresence>
          </div>
        </div>

        {/* Bottom nav — manual prev/next in case user wants to skip driver popover */}
        <div className="sticky bottom-0 z-[40] flex items-center justify-between gap-3 px-4 sm:px-6 py-3 border-t border-themed bg-[var(--surface)]/80 backdrop-blur-md">
          <Button
            variant="ghost"
            size="sm"
            onClick={goToPreviousPhase}
            disabled={isFirstPhase || isFinishing}
            className="border border-themed"
          >
            <ChevronLeft className="h-4 w-4 mr-1" />
            Previous
          </Button>
          <span className="text-xs text-themed-dim hidden sm:inline">
            Use the popover below to walk through each section
          </span>
          <Button
            variant="primary"
            size="sm"
            onClick={advanceToNextPhase}
            disabled={isFinishing}
          >
            {isLastPhase ? (isFinishing ? "Finishing..." : "Finish Tour") : "Next Section"}
            <ChevronRight className="h-4 w-4 ml-1" />
          </Button>
        </div>
      </div>
    </div>
  );
}
