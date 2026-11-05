"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { useSession } from "next-auth/react";
import { driver, type Driver, type Side, type Alignment } from "driver.js";
import "driver.js/dist/driver.css";
import "@/app/tutorial.css";
import { motion, AnimatePresence } from "framer-motion";
import {
  LayoutDashboard,
  DollarSign,
  BarChart3,
  Users,
  ChevronRight,
  ChevronLeft,
  ChevronDown,
  ChevronUp,
  Eye,
  Video,
  Clock,
  Activity,
  UserPlus,
  Check,
  TrendingUp,
  Trophy,
  Instagram,
  Calendar,
  Send,
  Mail,
  ArrowLeft,
  Share2,
  MessageSquare,
  Save,
  Settings,
  Copy,
  RefreshCw,
  Building2,
  Globe,
  Image as ImageIcon,
  Palette,
  Shield,
  Hash,
  User,
  CreditCard,
  ArrowRightLeft,
  Plus,
  Trash2,
  Lock,
  Download,
  AlertOctagon,
  CheckCircle2,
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
import { formatNumber, formatCurrency, chartTooltipStyle } from "@/lib/format";
import { resolveOnboardingHome, type OnboardingSessionUser } from "@/lib/onboarding/home";
import { appendSkipToPopover } from "@/lib/onboarding/popover-skip";
import { TikTokIcon } from "@/components/ui/PlatformIcon";
import { RippleLoader } from "@/components/shadcn/ripple-loader";
import { Button } from "@/components/ui/Button";
import { formatHandle } from "@/lib/platform-display";
import { Avatar } from "@/components/ui/Avatar";
import { PageHeader } from "@/components/ui/PageHeader";
import { StatCard, statToneClass, type StatTone } from "@/components/ui/StatCard";
import { INVITE_STATUS_TAG_CLASS } from "@/components/org/OrgInviteCreatorsCard";
import { Tabs } from "@/components/ui/Tabs";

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
    description: "Check out our new sunscreen line! Perfect for the beach days ahead: lightweight, reef-safe, and smells amazing.",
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

function formatDate(iso: string): string {
  return new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
}

function formatDateTime(iso: string): string {
  return new Date(iso).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}

// ─── Shared demo chrome ────────────────────────────────────────────────────
// The tour mocked the same three shapes over and over — a compact stat strip
// (4 copies), a card header rule (20 copies) and a status tag. They are one
// each now, on the Wave 0 primitives, so the demo can't drift from the real
// product it is advertising.

interface DemoStat {
  readonly label: string;
  readonly value: React.ReactNode;
  readonly icon: React.ComponentType<React.SVGProps<SVGSVGElement>>;
  /** Status tint for the icon only — a grid of these stays quiet. */
  readonly tone?: StatTone;
}

/**
 * The compact stat strip. `ui/StatCard` in `layout="row"` + `bare` is exactly
 * the case that primitive documents: tiles inside an already-framed divided
 * strip. The per-tile mount stagger is gone with it — motion is an event, not
 * an ambience, and a strip of five fading in is ambience.
 */
function DemoStatStrip({
  stats,
  columns,
  tutorialId,
}: {
  readonly stats: readonly DemoStat[];
  /** Responsive column classes for the strip's grid. */
  readonly columns: string;
  readonly tutorialId?: string;
}) {
  return (
    <div data-tutorial={tutorialId} className="surface-card p-0 overflow-hidden">
      <div className={cn("grid divide-x divide-[var(--hairline)]", columns)}>
        {stats.map((s) => (
          <StatCard
            key={s.label}
            layout="row"
            bare
            label={s.label}
            value={s.value}
            icon={s.icon}
            tone={s.tone}
          />
        ))}
      </div>
    </div>
  );
}

/** The card header: icon in the one pigment, `heading-3` title, hairline rule. */
function DemoCardHeader({
  icon: Icon,
  title,
  sub,
  tone = "accent",
  titleClassName,
  right,
}: {
  readonly icon: React.ComponentType<React.SVGProps<SVGSVGElement>>;
  readonly title: string;
  /** Second line under the title — the chart cards' "last 90 days" caption. */
  readonly sub?: string;
  readonly tone?: StatTone;
  /** Only the danger zone overrides the title ink; everything else is `themed`. */
  readonly titleClassName?: string;
  readonly right?: React.ReactNode;
}) {
  return (
    <div
      className={cn(
        "flex items-center gap-3 pb-4 border-b border-[var(--hairline)]",
        sub ? "mb-4" : "mb-6",
      )}
    >
      <Icon className={cn("h-5 w-5 shrink-0", statToneClass(tone))} />
      <div className="min-w-0">
        <h2 className={cn("text-heading-3 text-themed", titleClassName)}>{title}</h2>
        {sub && (
          <p className="mt-0.5 text-[11px] font-semibold uppercase tracking-[0.14em] text-themed-muted">{sub}</p>
        )}
      </div>
      {right}
    </div>
  );
}

/** Status: 1px current-colour border, 2px radius, transparent fill. Never a pill. */
const DEMO_TAG_CLASS =
  "inline-flex items-center rounded-sm border border-current px-2 py-0.5 text-[11px] font-semibold uppercase tracking-[0.14em]";

/** Field label + read-only identifier field — the same pair the real shared
 *  invite card (components/org/OrgInviteCreatorsCard) renders. */
const DEMO_FIELD_LABEL =
  "mb-1.5 block text-[11px] font-semibold uppercase tracking-[0.14em] text-themed-muted";
const DEMO_FIELD =
  "min-w-0 flex-1 truncate border border-themed bg-[var(--surface-secondary)] px-4 py-2.5 font-mono text-body-sm";

// ─── Driver.js steps per phase ─────────────────────────────────────────────

interface BrandDriveStep {
  element?: string;
  popover: {
    title: string;
    description: string;
    // driver.js 1.8 dropped "over" from `Side` — centering for steps with no
    // `element` is now automatic (driven by the dummy-element fallback
    // internally), not by an explicit popover.side value. See the intro
    // step of each phase below, which previously passed side: "over" and
    // has no `element`.
    side?: Side;
    align: Alignment;
  };
}

function getBrandSteps(phase: BrandTutorialPhase, phaseIndex: number): BrandDriveStep[] {
  const progressHtml = (desc: string): string => {
    const pct = ((phaseIndex + 1) / BRAND_TOTAL_PHASES) * 100;
    // Inline styles, because driver.js injects this HTML into a popover that
    // lives outside the React tree (and outside Tailwind's scan). It is NOT
    // outside the cascade though — driver.js appends to <body>, a child of the
    // <html> the tokens are declared on — so these are var() references, not
    // copies. The popover is a display surface: --loud-hairline for the rail
    // and the rule, --loud-muted for the caption (7.90:1 on the fill), both
    // theme-stable, and the rail is square like every other edge in the
    // language. The caption used to be a literal #A3AABF and the rule a
    // literal rgba(230,232,238,0.16); they happened to still be right, which is
    // exactly how a copy survives long enough to go wrong.
    //
    // The progress fill is --loud-link: the lifted Klein (6.69:1 on the
    // display fill). It cannot be --link, which is #0B62C4 in Day and only
    // 3.10:1 here. This was a #7C96FF literal until that token was added.
    return `<div style="margin-bottom:8px">${desc}</div><div style="display:flex;align-items:center;gap:8px;margin-top:12px;padding-top:8px;border-top:1px solid var(--loud-hairline)"><div style="flex:1;height:4px;background:var(--loud-hairline);overflow:hidden"><div style="height:100%;background:var(--loud-link);width:${pct}%"></div></div><span style="font-family:var(--font-inter),Inter,ui-sans-serif,system-ui,sans-serif;font-size:11px;font-weight:600;letter-spacing:0.14em;text-transform:uppercase;color:var(--loud-muted);white-space:nowrap">Step ${phaseIndex + 1} of ${BRAND_TOTAL_PHASES}: ${BRAND_PHASE_LABELS[phase]}</span></div>`;
  };

  switch (phase) {
    case "brand-dashboard":
      return [
        {
          popover: {
            title: "Welcome to your Brand Dashboard!",
            description: progressHtml("This is your command center: track creators, views, spending, and payments at a glance. We've populated it with demo data so you can see how everything works."),
            align: "center",
          },
        },
        {
          element: '[data-tutorial="stat-cards"]',
          popover: {
            title: "Key Metrics",
            description: progressHtml("Creator count, videos posted, views, spending, and pending payments: your headline KPIs at a glance."),
            side: "bottom",
            align: "start",
          },
        },
        {
          element: '[data-tutorial="dashboard-charts"]',
          popover: {
            title: "90-day Trends",
            description: progressHtml("Views, videos posted, engagement, and payments sent, each plotted for the last 90 days so you can spot patterns fast."),
            side: "top",
            align: "start",
          },
        },
        {
          element: '[data-tutorial="creator-performance"]',
          popover: {
            title: "Creator Performance",
            description: progressHtml("Every creator's videos, views, earnings, and payment status, sortable by any column."),
            side: "top",
            align: "start",
          },
        },
        {
          element: '[data-tutorial="recent-activity"]',
          popover: {
            title: "Recent Activity",
            description: progressHtml("A live feed of newly-published creator posts, with view counts as soon as they're tracked."),
            side: "top",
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
            align: "center",
          },
        },
        {
          element: '[data-tutorial="creators-stat-cards"]',
          popover: {
            title: "Program Overview",
            description: progressHtml("Total creators, videos, views, and amount paid across your entire program."),
            side: "bottom",
            align: "start",
          },
        },
        {
          element: '[data-tutorial="creators-leaderboard"]',
          popover: {
            title: "Program Leaderboard",
            description: progressHtml("Creators ranked by total views across every UGC deal. Toggle between the Creators and Videos views, and click any row to open their full profile."),
            side: "top",
            align: "start",
          },
        },
        {
          element: '[data-tutorial="invite-creators-card"]',
          popover: {
            title: "Invite Creators",
            description: progressHtml("Share an invite code or link, or send an email invite, to bring creators into your program. Sent invites are listed underneath with their status, so you can see who hasn't joined yet."),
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
            description: progressHtml("The full creator profile: identity, payout method, 90-day view trend, platform split, monthly earnings, post frequency, and top videos."),
            align: "center",
          },
        },
        {
          element: '[data-tutorial="creator-payout"]',
          popover: {
            title: "Payout Info",
            description: progressHtml("See (with redacted details) how this creator receives payments (PayPal or Wise) so you know where their next payout will land."),
            side: "bottom",
            align: "start",
          },
        },
        {
          element: '[data-tutorial="creator-charts"]',
          popover: {
            title: "Performance Charts",
            description: progressHtml("Everything you need to understand this creator at a glance: 90-day views, Instagram vs TikTok split, monthly earnings, and post frequency. Scroll through to spot breakout posts, which platform they dominate, and how consistently they post."),
            side: "top",
            align: "center",
          },
        },
        {
          element: '[data-tutorial="top-videos"]',
          popover: {
            title: "Top Videos",
            description: progressHtml("Their highest-performing content with platform, views, and publish dates. Great for spotting what works and giving feedback."),
            side: "top",
            align: "start",
          },
        },
      ];

    case "brand-payments":
      return [
        {
          popover: {
            title: "Creator Payments",
            description: progressHtml("Manage pay cycles and creator payouts from one dashboard: PayPal, Wise, wire, and manual. Everything your finance team needs in one spot."),
            align: "center",
          },
        },
        {
          element: '[data-tutorial="payment-integrations"]',
          popover: {
            title: "Payment Integrations",
            description: progressHtml("Connect PayPal and Wise once; every payout you trigger uses these providers. Encrypted at rest, never shared with creators."),
            side: "bottom",
            align: "start",
          },
        },
        {
          element: '[data-tutorial="payments-stats"]',
          popover: {
            title: "Payout Overview",
            description: progressHtml("Total paid, pending, failed, and the number of open pay cycles: your payout state of play."),
            side: "bottom",
            align: "start",
          },
        },
        {
          element: '[data-tutorial="payment-settings"]',
          popover: {
            title: "Payment Settings",
            description: progressHtml("Set a base pay per video, a minimum view threshold, and optional view-bonus tiers (add-on or replace). Everything scales automatically."),
            side: "top",
            align: "start",
          },
        },
        {
          element: '[data-tutorial="payments-tabs"]',
          popover: {
            title: "Pay Cycles & Payments",
            description: progressHtml("Switch between pay cycles (batched periods that aggregate each creator's earnings) and individual payment records."),
            side: "bottom",
            align: "start",
          },
        },
        {
          element: '[data-tutorial="pay-cycles-list"]',
          popover: {
            title: "Pay Cycles",
            description: progressHtml("Each cycle covers a date range. Expand any row to see per-creator videos, views, base pay, and bonuses. Close a cycle to generate individual payments."),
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
            description: progressHtml("Invite teammates to help manage UGC deals, approve content, and run pay cycles."),
            align: "center",
          },
        },
        {
          element: '[data-tutorial="team-invite"]',
          popover: {
            title: "Invite Teammates",
            description: progressHtml("Send an email invite to add a new teammate. They'll get access with Manager permissions by default."),
            side: "bottom",
            align: "start",
          },
        },
        {
          element: '[data-tutorial="team-list"]',
          popover: {
            title: "Your Team",
            description: progressHtml("Every teammate with their role: Owner or Manager. Owners can promote, demote, or remove anyone."),
            side: "top",
            align: "start",
          },
        },
      ];

    case "brand-settings":
      return [
        {
          popover: {
            title: "Brand Settings",
            description: progressHtml("Final stop. This is where you fine-tune your brand identity: profile, logo, colors, and program defaults."),
            align: "center",
          },
        },
        {
          element: '[data-tutorial="settings-program"]',
          popover: {
            title: "Program Details",
            description: progressHtml("Your brand name, contact, website, logo, description, default hashtags, and daily video target. These drive how creators see your program."),
            side: "bottom",
            align: "start",
          },
        },
        {
          element: '[data-tutorial="settings-colors"]',
          popover: {
            title: "Brand Colors",
            description: progressHtml("Pick a primary and secondary color. They flow through the sidebar, buttons, and every creator-facing surface. Live preview updates as you change them."),
            side: "top",
            align: "start",
          },
        },
        {
          element: '[data-tutorial="settings-danger"]',
          popover: {
            title: "Danger Zone",
            description: progressHtml("Permanently delete your brand and every creator relationship, UGC deal, and payment record. You're all set. Let's finish the tour!"),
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
  { name: "Creator Payments", icon: DollarSign, phase: "brand-payments" },
  { name: "Team", icon: UserPlus, phase: "brand-team" },
  { name: "Settings", icon: Settings, phase: "brand-settings" },
];

// Map the creator-detail phase to Creators sidebar item for highlighting.
function sidebarPhaseFor(phase: BrandTutorialPhase): BrandTutorialPhase {
  return phase === "brand-creator-detail" ? "brand-creators" : phase;
}

function BrandDemoSidebar({ currentPhase }: { currentPhase: BrandTutorialPhase }) {
  return (
    <div
      data-tutorial="brand-demo-sidebar"
      className="hidden md:flex w-60 flex-col bg-[var(--surface)] border-r border-[var(--hairline)]"
    >
      <div className="flex h-16 shrink-0 items-center gap-2 px-5 border-b border-[var(--hairline)]">
        <Avatar src={DEMO_BRAND.logo} name={DEMO_BRAND.name} size={28} />
        <span className="text-body-sm font-medium text-themed">{DEMO_BRAND.name}</span>
      </div>
      <nav className="flex-1 px-4 pt-4 pb-8 space-y-1">
        {SIDEBAR_ITEMS.map((item) => {
          const active = item.phase === sidebarPhaseFor(currentPhase);
          return (
            <div
              key={item.name}
              className={cn(
                // Selection is the spec's row treatment: the `sel` tint plus a
                // 2px Klein edge inset on the leading side. No pill, no fill.
                "group relative flex items-center gap-x-3 p-2.5 text-body-sm font-medium transition-colors duration-state ease-state cursor-default",
                active
                  ? "bg-[var(--sel)] text-themed shadow-[inset_2px_0_0_var(--color-primary)]"
                  : "text-themed-muted",
              )}
            >
              <item.icon
                className={cn(
                  "h-[18px] w-[18px] shrink-0 transition-colors duration-state ease-state",
                  active ? "text-[var(--color-primary)]" : "text-themed-dim",
                )}
              />
              {item.name}
            </div>
          );
        })}
      </nav>
      <div className="p-4 mt-auto border-t border-[var(--hairline)]">
        <div className="flex items-center gap-3 p-3">
          <Avatar name="Test Brand" size={32} />
          <div className="flex-1 min-w-0">
            <p className="truncate text-body-sm font-medium text-themed">Test Brand</p>
            <p className="truncate text-micro text-themed-muted">
              testbrand@rippleugc.com
            </p>
          </div>
        </div>
      </div>
    </div>
  );
}

// ─── Phase: Dashboard ──────────────────────────────────────────────────────

// 90-day synthetic time series for the dashboard charts, mirrors the real
// `DashboardCharts` payload shape (views / videos / engagements / paymentAmount).
const DASHBOARD_TIME_SERIES = Array.from({ length: 90 }, (_, i) => {
  const d = new Date(2026, 0, 15 + i);
  const base = 4500 + Math.abs(Math.sin(i * 0.2)) * 6500 + i * 90;
  return {
    date: d.toISOString().slice(0, 10),
    dateLabel: d.toLocaleDateString("en-US", { month: "short", day: "numeric" }),
    views: Math.floor(base),
    videos: i % 11 === 0 ? 0 : i % 6 === 0 ? 3 : i % 3 === 0 ? 2 : 1,
    engagements: Math.floor(120 + Math.abs(Math.cos(i * 0.25)) * 340 + i * 3),
    paymentCount: i % 14 === 0 ? 1 : 0,
    paymentAmount: i % 14 === 0 ? 400 + (i % 5) * 80 : 0,
  };
});

function BrandDashboardView() {
  const totalVideos = DEMO_CREATORS.reduce((s, c) => s + c.videos, 0);
  const totalViews = DEMO_CREATORS.reduce((s, c) => s + c.views, 0);
  const totalSpent = DEMO_CREATORS.reduce((s, c) => s + c.earnings, 0);
  const pendingPayments = DEMO_CREATORS.reduce((s, c) => s + c.pendingPayment, 0);

  const sortedByViews = [...DEMO_CREATORS].sort((a, b) => b.views - a.views);

  // Matches the real compact-strip stats exactly: Creators / Videos / Views / Spent / Pending
  const stats: readonly DemoStat[] = [
    { label: "Creators", value: String(DEMO_CREATORS.length), icon: Users, tone: "accent" },
    { label: "Videos", value: String(totalVideos), icon: Video, tone: "accent" },
    { label: "Views", value: totalViews.toLocaleString(), icon: Eye, tone: "accent" },
    { label: "Spent", value: formatCurrency(totalSpent), icon: DollarSign, tone: "ok" },
    { label: "Pending", value: formatCurrency(pendingPayments), icon: Clock, tone: "warn" },
  ];

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-end sm:justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-themed">
            Your <span className="font-display italic text-[var(--color-primary)]">command center</span>
          </h1>
          <p className="mt-1 text-sm text-themed-muted">
            1 active UGC deal across {DEMO_CREATORS.length} creators
          </p>
        </div>
        <Button variant="ghost" size="sm" className="border border-themed">
          <Activity className="h-4 w-4 mr-2" />
          Refresh
        </Button>
      </div>

      {/* Compact Stat Strip — matches real surface-card + divide-x */}
      <DemoStatStrip
        tutorialId="stat-cards"
        stats={stats}
        columns="grid-cols-2 sm:grid-cols-3 lg:grid-cols-5"
      />

      {/* 90-day charts — mirrors the real DashboardCharts (Views / Videos /
          Engagement / Payments), 2-column grid on large screens. */}
      <div data-tutorial="dashboard-charts" className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <div className="surface-card p-5">
          <DemoCardHeader
            icon={Eye}
            title="Views over time"
            sub="Platform views, last 90 days"
          />
          <div className="h-[220px]">
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart data={DASHBOARD_TIME_SERIES} margin={{ top: 8, right: 12, bottom: 0, left: 0 }}>
                <defs>
                  <linearGradient id="demoViewsFill" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="5%" stopColor="var(--chart-views)" stopOpacity={0.4} />
                    <stop offset="95%" stopColor="var(--chart-views)" stopOpacity={0} />
                  </linearGradient>
                </defs>
                <CartesianGrid stroke="var(--chart-grid)" strokeDasharray="3 3" vertical={false} />
                <XAxis dataKey="dateLabel" tick={{ fill: "var(--chart-axis)", fontSize: 11 }} axisLine={false} tickLine={false} interval={14} />
                <YAxis tick={{ fill: "var(--chart-axis)", fontSize: 11 }} axisLine={false} tickLine={false} tickFormatter={(v: number) => formatNumber(v)} width={44} />
                <Tooltip contentStyle={chartTooltipStyle} formatter={(v) => [Number(v ?? 0).toLocaleString(), "Views"]} />
                <Area type="monotone" dataKey="views" stroke="var(--chart-views)" strokeWidth={2} fill="url(#demoViewsFill)" />
              </AreaChart>
            </ResponsiveContainer>
          </div>
        </div>

        <div className="surface-card p-5">
          <DemoCardHeader
            icon={Video}
            title="Videos posted"
            sub="New videos per day, last 90 days"
          />
          <div className="h-[220px]">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={DASHBOARD_TIME_SERIES} margin={{ top: 8, right: 12, bottom: 0, left: 0 }}>
                <CartesianGrid stroke="var(--chart-grid)" strokeDasharray="3 3" vertical={false} />
                <XAxis dataKey="dateLabel" tick={{ fill: "var(--chart-axis)", fontSize: 11 }} axisLine={false} tickLine={false} interval={14} />
                <YAxis tick={{ fill: "var(--chart-axis)", fontSize: 11 }} axisLine={false} tickLine={false} allowDecimals={false} width={30} />
                <Tooltip contentStyle={chartTooltipStyle} formatter={(v) => [Number(v ?? 0), "Videos"]} />
                <Bar dataKey="videos" fill="var(--chart-videos)"  />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>

        <div className="surface-card p-5">
          <DemoCardHeader
            icon={MessageSquare}
            title="Engagement"
            sub="Post comments, last 90 days"
          />
          <div className="h-[220px]">
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart data={DASHBOARD_TIME_SERIES} margin={{ top: 8, right: 12, bottom: 0, left: 0 }}>
                <defs>
                  <linearGradient id="demoEngagementFill" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="5%" stopColor="var(--chart-1)" stopOpacity={0.4} />
                    <stop offset="95%" stopColor="var(--chart-1)" stopOpacity={0} />
                  </linearGradient>
                </defs>
                <CartesianGrid stroke="var(--chart-grid)" strokeDasharray="3 3" vertical={false} />
                <XAxis dataKey="dateLabel" tick={{ fill: "var(--chart-axis)", fontSize: 11 }} axisLine={false} tickLine={false} interval={14} />
                <YAxis tick={{ fill: "var(--chart-axis)", fontSize: 11 }} axisLine={false} tickLine={false} allowDecimals={false} width={30} />
                <Tooltip contentStyle={chartTooltipStyle} formatter={(v) => [Number(v ?? 0), "Engagements"]} />
                <Area type="monotone" dataKey="engagements" stroke="var(--chart-1)" strokeWidth={2} fill="url(#demoEngagementFill)" />
              </AreaChart>
            </ResponsiveContainer>
          </div>
        </div>

        <div className="surface-card p-5">
          <DemoCardHeader
            icon={TrendingUp}
            title="Payments sent"
            sub="Amount paid per day, last 90 days"
            tone="ok"
          />
          <div className="h-[220px]">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={DASHBOARD_TIME_SERIES} margin={{ top: 8, right: 12, bottom: 0, left: 0 }}>
                <CartesianGrid stroke="var(--chart-grid)" strokeDasharray="3 3" vertical={false} />
                <XAxis dataKey="dateLabel" tick={{ fill: "var(--chart-axis)", fontSize: 11 }} axisLine={false} tickLine={false} interval={14} />
                <YAxis tick={{ fill: "var(--chart-axis)", fontSize: 11 }} axisLine={false} tickLine={false} tickFormatter={(v: number) => `$${formatNumber(v)}`} width={50} />
                <Tooltip contentStyle={chartTooltipStyle} formatter={(v) => [formatCurrency(Number(v ?? 0)), "Paid"]} />
                <Bar dataKey="paymentAmount" fill="var(--chart-positive)"  />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>
      </div>

      {/* Creator Performance Table — matches real columns: Creator, Videos, Total Views, Avg Views, Earnings, Payment Status */}
      <motion.div
        initial={{ opacity: 0, y: 12 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.35, ease: "easeOut", delay: 0.1 }}
        data-tutorial="creator-performance"
      >
        <div className="surface-card p-5">
          <DemoCardHeader
            icon={Users}
            title="Creator Performance"
            right={
              <span className={cn("ml-auto", DEMO_TAG_CLASS, "text-themed-muted")}>
                {DEMO_CREATORS.length} creators
              </span>
            }
          />
          <div className="overflow-x-auto -mx-6">
            <table className="w-full min-w-[700px]">
              <thead>
                <tr className="border-b border-[var(--hairline)]">
                  {["Creator", "Videos", "Total Views", "Avg Views", "Earnings", "Payment Status"].map((label) => (
                    <th
                      key={label}
                      className="px-4 py-3 text-left text-[11px] font-semibold uppercase tracking-[0.14em] text-themed-muted"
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
                      className="border-b border-[var(--hairline)] last:border-0 hover:bg-[var(--surface-hover)] transition-colors"
                    >
                      <td className="px-4 py-3 text-sm">
                        <span className="font-medium text-themed">{c.name}</span>
                      </td>
                      <td className="px-4 py-3 text-mono-data tabular-nums text-themed-muted">
                        {c.videos}
                      </td>
                      <td className="px-4 py-3 text-mono-data tabular-nums text-themed-muted">
                        {c.views.toLocaleString()}
                      </td>
                      <td className="px-4 py-3 text-mono-data tabular-nums text-themed-muted">
                        {avg.toLocaleString()}
                      </td>
                      <td className="px-4 py-3 text-mono-data tabular-nums text-themed">
                        {formatCurrency(c.earnings)}
                      </td>
                      <td className="px-4 py-3">
                        {c.pendingPayment > 0 ? (
                          <span className={cn(DEMO_TAG_CLASS, "text-[var(--color-warning)]")}>
                            {formatCurrency(c.pendingPayment)} pending
                          </span>
                        ) : (
                          <span className={cn(DEMO_TAG_CLASS, "text-[var(--color-success)]")}>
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
        </div>
      </motion.div>

      {/* Recent Creator Activity — matches real layout (campaign · time + views) */}
      <motion.div
        initial={{ opacity: 0, y: 12 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.35, ease: "easeOut", delay: 0.15 }}
        data-tutorial="recent-activity"
      >
        <div className="surface-card p-5">
          <DemoCardHeader icon={Activity} title="Recent Creator Activity" />
          <div className="space-y-2">
            {[
              { creator: "Sarah Mitchell", campaign: "Acme Corp UGC Program", time: "2 hours ago", views: 12_400 },
              { creator: "Jake Park", campaign: "Acme Corp UGC Program", time: "5 hours ago", views: 0 },
              { creator: "Maya Chen", campaign: "Acme Corp UGC Program", time: "1 day ago", views: 52_000 },
              { creator: "Alex Rivera", campaign: "Acme Corp UGC Program", time: "2 days ago", views: 0 },
            ].map((item, i) => (
              <div
                key={i}
                className="flex items-center justify-between border border-[var(--hairline)] p-4 surface-secondary hover:bg-[var(--surface-hover)] transition-colors duration-state ease-state"
              >
                <div className="flex items-start gap-4 flex-1 min-w-0">
                  <div className="p-2 border border-[var(--hairline)] text-[var(--color-success)]">
                    <Video className="h-4 w-4" />
                  </div>
                  <div className="flex-1 min-w-0">
                    <p className="text-body-sm font-medium text-themed truncate">
                      {item.creator}
                    </p>
                    <div className="mt-1 flex items-center gap-2 text-body-sm text-themed-muted flex-wrap">
                      <span>{item.campaign}</span>
                      <span>·</span>
                      <span>{item.time}</span>
                    </div>
                  </div>
                </div>
                {item.views > 0 && (
                  <div className="flex items-center gap-1.5 text-themed-muted">
                    <Eye className="h-4 w-4" />
                    <span className="text-mono-data tabular-nums">{formatNumber(item.views)}</span>
                  </div>
                )}
              </div>
            ))}
          </div>
        </div>
      </motion.div>
    </div>
  );
}

// ─── Phase: Creators ───────────────────────────────────────────────────────

const LEADERBOARD_TABS = [
  { id: "creators", label: "Creators", icon: Users },
  { id: "videos", label: "Videos", icon: Video },
] as const;

function BrandCreatorsView() {
  const [leaderboardExpanded, setLeaderboardExpanded] = useState(true);
  const [leaderboardView, setLeaderboardView] = useState<"creators" | "videos">("creators");
  const totalCreators = DEMO_CREATORS.length;
  const totalVideos = DEMO_CREATORS.reduce((s, c) => s + c.videos, 0);
  const totalViews = DEMO_CREATORS.reduce((s, c) => s + c.views, 0);
  const totalPaid = DEMO_CREATORS.reduce((s, c) => s + c.earnings, 0);

  // Matches the compact-stat strip on the real /brand/creators page:
  // Total Creators / Total Videos / Total Views / Total Paid.
  const stats: readonly DemoStat[] = [
    { label: "Total Creators", value: totalCreators, icon: Users, tone: "accent" },
    { label: "Total Videos", value: totalVideos, icon: Video, tone: "accent" },
    { label: "Total Views", value: formatNumber(totalViews), icon: Eye, tone: "accent" },
    { label: "Total Paid", value: formatCurrency(totalPaid), icon: DollarSign, tone: "ok" },
  ];

  const leaderboard = [...DEMO_CREATORS]
    .sort((a, b) => b.views - a.views)
    .slice(0, 5);

  return (
    <div className="space-y-6">
      {/* Header — matches real /brand/creators headline */}
      <PageHeader
        title="Your creators"
        description="Manage the creators in your UGC program."
      />

      {/* Compact Stat Strip — matches real page exactly (surface-card + divide-x, stats first) */}
      <DemoStatStrip
        tutorialId="creators-stat-cards"
        stats={stats}
        columns="grid-cols-2 lg:grid-cols-4"
      />

      {/* Program Leaderboard — 1:1 mirror of CampaignLeaderboard in detailed
          mode. Header with Trophy icon + "Leaderboard" title + expand chevron.
          Toggle for Creators / Videos. Grid header row + rows with columns
          (rank, avatar, Creator, Accounts, Videos, Total Views, Total Paid). */}
      <motion.div
        initial={{ opacity: 0, y: 12 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ type: "spring", damping: 25, stiffness: 300, delay: 0.05 }}
        data-tutorial="creators-leaderboard"
      >
        <div className="surface-card p-0 overflow-hidden">
          <button
            type="button"
            onClick={() => setLeaderboardExpanded((v) => !v)}
            className="w-full px-5 py-4 border-b border-[var(--hairline)] flex items-center gap-2"
            aria-expanded={leaderboardExpanded}
          >
            <Trophy className="w-4 h-4 text-[var(--color-warning)]" />
            <h3 className="text-heading-3 text-themed flex-1 text-left">Leaderboard</h3>
            <ChevronDown
              className={`w-4 h-4 text-themed-dim transition-transform ${
                leaderboardExpanded ? "rotate-180" : ""
              }`}
            />
          </button>

          {leaderboardExpanded && (
            <>
              {/* View toggle */}
              <div className="px-5 pt-4 pb-2 flex gap-2">
                <Tabs
                  items={LEADERBOARD_TABS}
                  value={leaderboardView}
                  onChange={setLeaderboardView}
                  variant="segmented"
                  label="Leaderboard view"
                />
              </div>

              {leaderboardView === "creators" ? (
                <div className="overflow-x-auto">
                  <ul className="divide-y divide-[var(--hairline)]">
                    <li className="min-w-[680px] grid grid-cols-[28px_36px_minmax(160px,1.4fr)_repeat(4,minmax(80px,1fr))] items-center gap-3 px-5 py-2.5 whitespace-nowrap text-[11px] font-semibold uppercase tracking-[0.14em] text-themed-muted">
                      <span />
                      <span />
                      <span>Creator</span>
                      <span>Accounts</span>
                      <span>Videos</span>
                      <span>Total Views</span>
                      <span>Total Paid</span>
                    </li>
                    {[...DEMO_CREATORS].sort((a, b) => b.views - a.views).map((c, i) => {
                      const rank = i + 1;
                      const accountCount = i === 0 ? 2 : i === 1 ? 2 : 1;
                      return (
                        <li key={c.id}>
                          <div className="w-full min-w-[680px] grid grid-cols-[28px_36px_minmax(160px,1.4fr)_repeat(4,minmax(80px,1fr))] items-center gap-3 px-5 py-3 hover:bg-themed-hover transition-colors text-left">
                            {rank === 1 ? (
                              <span className="text-lg" title="1st">🥇</span>
                            ) : rank === 2 ? (
                              <span className="text-lg" title="2nd">🥈</span>
                            ) : rank === 3 ? (
                              <span className="text-lg" title="3rd">🥉</span>
                            ) : (
                              <span className="w-7 h-7 border border-[var(--hairline)] surface-secondary flex items-center justify-center text-micro tabular-nums text-themed-muted">
                                {rank}
                              </span>
                            )}
                            <Avatar name={c.name} size={36} />
                            <div className="min-w-0">
                              <p className="text-body-sm font-medium text-themed truncate">
                                {c.name}
                              </p>
                            </div>
                            <div className="flex items-center gap-1.5 text-mono-data tabular-nums text-themed-muted">
                              <Users className="w-3 h-3 text-themed-dim" />
                              {accountCount}
                            </div>
                            <div className="flex items-center gap-1.5 text-mono-data tabular-nums text-themed">
                              <Video className="w-3.5 h-3.5 text-themed-dim" />
                              {c.videos}
                            </div>
                            <div className="flex items-center gap-1.5 text-mono-data font-semibold tabular-nums text-themed">
                              <Eye className="w-3.5 h-3.5 text-themed-dim" />
                              {formatNumber(c.views)}
                            </div>
                            <div className="flex items-center gap-1.5 text-mono-data tabular-nums text-themed">
                              <DollarSign className="w-3.5 h-3.5 text-[var(--color-success)]" />
                              {formatCurrency(c.earnings)}
                            </div>
                          </div>
                        </li>
                      );
                    })}
                  </ul>
                </div>
              ) : (
                /* Videos tab — top individual videos across creators */
                <ul className="divide-y divide-[var(--hairline)]">
                  {[
                    { rank: 1, creator: DEMO_CREATORS[0], caption: "Unboxing the new summer drop: honest review", platform: "INSTAGRAM" as const, views: 185_400, date: "Apr 2" },
                    { rank: 2, creator: DEMO_CREATORS[1], caption: "3 ways to style this bag for under $50", platform: "TIKTOK" as const, views: 142_800, date: "Apr 5" },
                    { rank: 3, creator: DEMO_CREATORS[0], caption: "Morning routine using @acme skincare", platform: "INSTAGRAM" as const, views: 98_200, date: "Apr 1" },
                    { rank: 4, creator: DEMO_CREATORS[2], caption: "POV: you finally found the perfect match", platform: "TIKTOK" as const, views: 87_600, date: "Mar 30" },
                    { rank: 5, creator: DEMO_CREATORS[3], caption: "Acme reset with me ✨ #grwm", platform: "INSTAGRAM" as const, views: 64_100, date: "Mar 28" },
                  ].map((v) => (
                    <li key={v.rank}>
                      <div className="flex items-center gap-3 px-5 py-3 hover:bg-themed-hover transition-colors">
                        {v.rank === 1 ? (
                          <span className="text-lg" title="1st">🥇</span>
                        ) : v.rank === 2 ? (
                          <span className="text-lg" title="2nd">🥈</span>
                        ) : v.rank === 3 ? (
                          <span className="text-lg" title="3rd">🥉</span>
                        ) : (
                          <span className="w-7 h-7 border border-[var(--hairline)] surface-secondary flex items-center justify-center text-micro tabular-nums text-themed-muted">
                            {v.rank}
                          </span>
                        )}
                        <div className="relative h-14 w-20 shrink-0 overflow-hidden border border-[var(--hairline)] surface-secondary flex items-center justify-center">
                          <Video className="h-5 w-5 text-themed-dim" />
                          <div className="absolute bottom-1 right-1 bg-[var(--loud)] px-1 py-0.5 text-[var(--loud-text)]">
                            {v.platform === "TIKTOK" ? (
                              <TikTokIcon className="w-3 h-3" />
                            ) : (
                              <Instagram className="w-3 h-3" />
                            )}
                          </div>
                        </div>
                        <div className="flex-1 min-w-0">
                          <p className="text-body-sm font-medium text-themed line-clamp-2">{v.caption}</p>
                          <p className="mt-0.5 text-micro text-themed-muted truncate">
                            {v.creator.name} · {v.creator.username} · {v.date}
                          </p>
                        </div>
                        <div className="flex items-center gap-1 text-mono-data font-semibold text-themed shrink-0">
                          <Eye className="w-3.5 h-3.5 text-themed-dim" />
                          {formatNumber(v.views)}
                        </div>
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </>
          )}
        </div>
      </motion.div>

      {/* Invite Creators — a STATIC tour prop, not the real surface, but a
          1:1 mirror of what /brand/creators actually renders today: the shared
          components/org/OrgInviteCreatorsCard. That means ALWAYS OPEN (no
          accordion), an inline email form (the old InviteCreatorModal is gone)
          and a sent-invites list — the retired brand fork had none of the
          three, so the tour was teaching a screen that no longer exists.

          The `data-tutorial="invite-creators-card"` hook stays on this wrapper
          and now spans BOTH cards, exactly as the real surface is two stacked
          cards inside one section.

          Regenerate is shown because the tour audience is the brand OWNER (a
          first-run brand account is its own org owner); on the real surface a
          MANAGER does not get that control — the server is requireBrandOwner.
          The demo is static: nothing here fetches or mutates. */}
      <motion.div
        initial={{ opacity: 0, y: 12 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ type: "spring", damping: 25, stiffness: 300, delay: 0.1 }}
        data-tutorial="invite-creators-card"
        className="space-y-6"
      >
        <div className="surface-card p-5">
          <DemoCardHeader icon={UserPlus} title="Invite creators" />

          <div>
            <label className={DEMO_FIELD_LABEL}>Invite Code</label>
            <div className="flex flex-wrap items-center gap-2">
              <code className={cn(DEMO_FIELD, "text-themed")}>
                ACME-SUMMER-2026
              </code>
              <Button size="sm" variant="secondary">
                <Copy size={14} />
                <span className="ml-1.5">Copy</span>
              </Button>
              <Button size="sm" variant="ghost">
                <RefreshCw size={14} className="mr-1.5" />
                Regenerate
              </Button>
            </div>
            <p className="mt-1.5 text-body-sm text-themed-dim">
              Share this code or the link below. Creators who join with it land
              in this program&apos;s roster. Regenerating invalidates the
              current code: creators with the old code won&apos;t be able to
              join.
            </p>
          </div>

          <div className="mt-4">
            <label className={DEMO_FIELD_LABEL}>Invite Link</label>
            <div className="flex flex-wrap items-center gap-2">
              <div className={cn(DEMO_FIELD, "text-themed-muted")}>
                https://rippleugc.com/invite/ACME-SUMMER-2026
              </div>
              <Button size="sm" variant="ghost">
                <Copy size={14} />
              </Button>
            </div>
          </div>

          {/* Email invite — inline on the real surface, not behind a modal. */}
          <div className="mt-5 border-t border-[var(--hairline)] pt-5">
            <label className={DEMO_FIELD_LABEL}>Or invite by email</label>
            <div className="flex flex-wrap gap-3">
              <div className="glass-input flex h-10 min-w-0 flex-1 items-center px-3 text-body-sm text-themed-dim">
                creator@example.com
              </div>
              <Button size="sm">
                <Mail size={14} className="mr-1.5" />
                Send invite
              </Button>
            </div>
            <p className="mt-2 text-body-sm text-themed-dim">
              Invites expire in 7 days. If the creator doesn&apos;t have an
              account yet, they&apos;ll be prompted to sign up.
            </p>
          </div>
        </div>

        {/* Sent invites — the retired brand card showed none at all, so a
            brand owner could not see or chase a pending invite.

            The status tags below carry the SAME `label`/`className` the real
            card's `inviteStatusBadge` returns; the tour guard compares them,
            so restyling one side forces the other along. */}
        <div className="surface-card p-5">
          <DemoCardHeader icon={Users} title="Invites" />
          <div className="space-y-2">
            {[
              {
                email: "maya@example.com",
                sent: "Apr 4, 2026",
                label: "Pending",
                // Kept byte-identical to inviteStatusBadge() in
                // components/org/OrgInviteCreatorsCard.tsx — the demo drifting
                // from the real card is what invite-tour-card.test.tsx guards.
                className:
                  "bg-[color-mix(in_srgb,var(--color-warning)_12%,transparent)] text-[var(--color-warning)]",
                Icon: Clock,
              },
              {
                email: "devon@example.com",
                sent: "Apr 1, 2026",
                label: "Accepted",
                className:
                  "bg-[color-mix(in_srgb,var(--color-success)_12%,transparent)] text-[var(--color-success)]",
                Icon: CheckCircle2,
              },
            ].map((inv) => (
              <div
                key={inv.email}
                className="flex flex-wrap items-center gap-4 border border-[var(--hairline)] bg-[var(--surface-secondary)] p-3"
              >
                <div className="flex h-10 w-10 shrink-0 items-center justify-center border border-[var(--accent-fill-border)] bg-[var(--accent-fill)] text-body-sm font-medium text-[var(--accent-fill-label)]">
                  {inv.email[0]?.toUpperCase()}
                </div>
                <div className="min-w-0 flex-1">
                  <p className="truncate text-body-sm font-medium text-themed">
                    {inv.email}
                  </p>
                  <p className="text-mono-data tabular-nums text-themed-muted">
                    Invited {inv.sent}
                  </p>
                </div>
                <span className={cn(INVITE_STATUS_TAG_CLASS, inv.className)}>
                  <inv.Icon className="h-3.5 w-3.5" />
                  {inv.label}
                </span>
              </div>
            ))}
          </div>
        </div>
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
    { name: "Instagram", views: 287_000, fill: "var(--color-instagram)" },
    { name: "TikTok", views: 171_000, fill: "var(--color-tiktok-accent)" },
  ];

  const topVideoDates = ["Apr 3, 2026", "Mar 28, 2026", "Mar 21, 2026", "Mar 14, 2026"];

  const stats: readonly DemoStat[] = [
    { label: "Total Views", value: formatNumber(creator.totalViews), icon: Eye, tone: "accent" },
    { label: "Total Videos", value: formatNumber(creator.videoCount), icon: Video, tone: "accent" },
    { label: "Total Paid", value: formatCurrency(creator.totalPaid), icon: DollarSign, tone: "ok" },
    { label: "Platforms", value: String(creator.platforms.length), icon: Share2, tone: "accent" },
  ];

  return (
    <div className="space-y-6">
      {/* Back button */}
      <button
        type="button"
        className="flex items-center gap-2 text-body-sm text-themed-muted hover:text-themed transition-colors"
      >
        <ArrowLeft size={16} />
        Back to Creators
      </button>

      {/* Creator header */}
      <div className="surface-card p-5">
        <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex items-center gap-4">
            <div className="flex h-16 w-16 items-center justify-center rounded-full bg-[color-mix(in_srgb,var(--color-primary)_15%,transparent)] border border-themed text-lg font-bold text-themed">
              SM
            </div>
            <div>
              <h1 className="text-2xl font-bold tracking-tight text-themed">
                {creator.name}
              </h1>
              <p className="mt-1 text-sm text-themed-muted">
                {formatHandle(creator.username)}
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
      </div>

      {/* Payout Info */}
      <div data-tutorial="creator-payout">
        <div className="surface-card p-5">
          <DemoCardHeader
            icon={DollarSign}
            title="Payout Info"
            tone="ok"
          />
          <div className="space-y-2">
            <div className="flex items-center gap-2">
              <span className={cn(DEMO_TAG_CLASS, "text-themed-muted")}>
                PayPal
              </span>
            </div>
            <p className="text-body-sm text-themed-muted">s••••@gmail.com</p>
          </div>
        </div>
      </div>

      {/* Compact Stat Strip */}
      <DemoStatStrip stats={stats} columns="grid-cols-2 lg:grid-cols-4" />

      {/* Performance charts — single tutorial step covers all 4 */}
      <div data-tutorial="creator-charts" className="space-y-6">
      {/* Chart 1: Views Over Time (last 90 days) */}
      <motion.div
        initial={{ opacity: 0, y: 20 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ type: "spring", damping: 25, stiffness: 300, delay: 0.1 }}
      >
        <div className="surface-card p-5">
          <DemoCardHeader
            icon={BarChart3}
            title="Views Over Time (last 90 days)"
          />
          <ResponsiveContainer width="100%" height={280}>
            <AreaChart data={viewsOverTime90d}>
              <defs>
                <linearGradient id="demoCreatorViewsGradient" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="5%" stopColor="var(--chart-views)" stopOpacity={0.3} />
                  <stop offset="95%" stopColor="var(--chart-views)" stopOpacity={0} />
                </linearGradient>
              </defs>
              <CartesianGrid strokeDasharray="3 3" stroke="var(--chart-grid)" />
              <XAxis
                dataKey="date"
                tick={{ fill: "var(--chart-axis)", fontSize: 11 }}
                tickFormatter={(v: string) => v.slice(5)}
              />
              <YAxis
                tick={{ fill: "var(--chart-axis)", fontSize: 11 }}
                tickFormatter={(v: number) => formatNumber(v)}
              />
              <Tooltip
                contentStyle={chartTooltipStyle}
                formatter={(value) => [formatNumber(Number(value ?? 0)), "Views"]}
              />
              <Area
                type="monotone"
                dataKey="views"
                stroke="var(--chart-views)"
                fill="url(#demoCreatorViewsGradient)"
                strokeWidth={2}
              />
            </AreaChart>
          </ResponsiveContainer>
        </div>
      </motion.div>

      {/* Chart 2: Views Per Platform */}
      <motion.div
        initial={{ opacity: 0, y: 20 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ type: "spring", damping: 25, stiffness: 300, delay: 0.15 }}
      >
        <div className="surface-card p-5">
          <DemoCardHeader
            icon={Share2}
            title="Views Per Platform"
          />
          <ResponsiveContainer width="100%" height={240}>
            <BarChart data={platformViews}>
              <CartesianGrid strokeDasharray="3 3" stroke="var(--chart-grid)" />
              <XAxis
                dataKey="name"
                tick={{ fill: "var(--chart-axis)", fontSize: 12 }}
              />
              <YAxis
                tick={{ fill: "var(--chart-axis)", fontSize: 11 }}
                tickFormatter={(v: number) => formatNumber(v)}
              />
              <Tooltip
                contentStyle={chartTooltipStyle}
                formatter={(value) => [formatNumber(Number(value ?? 0)), "Views"]}
              />
              <Bar dataKey="views"  />
            </BarChart>
          </ResponsiveContainer>
        </div>
      </motion.div>

      {/* Chart 3: Earnings Per Month (last 12 months) */}
      <motion.div
        initial={{ opacity: 0, y: 20 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ type: "spring", damping: 25, stiffness: 300, delay: 0.2 }}
      >
        <div className="surface-card p-5">
          <DemoCardHeader
            icon={TrendingUp}
            title="Earnings Per Month (last 12 months)"
            tone="warn"
          />
          <ResponsiveContainer width="100%" height={280}>
            <BarChart data={earnings12m}>
              <CartesianGrid strokeDasharray="3 3" stroke="var(--chart-grid)" />
              <XAxis
                dataKey="month"
                tick={{ fill: "var(--chart-axis)", fontSize: 11 }}
              />
              <YAxis
                tick={{ fill: "var(--chart-axis)", fontSize: 11 }}
                tickFormatter={(v: number) => `$${formatNumber(v)}`}
              />
              <Tooltip
                contentStyle={chartTooltipStyle}
                formatter={(value) => [formatCurrency(Number(value ?? 0)), "Earnings"]}
              />
              <Bar dataKey="earnings" fill="var(--chart-earnings)"  />
            </BarChart>
          </ResponsiveContainer>
        </div>
      </motion.div>

      {/* Chart 4: Post Frequency (last 90 days) */}
      <motion.div
        initial={{ opacity: 0, y: 20 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ type: "spring", damping: 25, stiffness: 300, delay: 0.25 }}
      >
        <div className="surface-card p-5">
          <DemoCardHeader
            icon={Calendar}
            title="Post Frequency (last 90 days)"
            tone="ok"
          />
          <ResponsiveContainer width="100%" height={240}>
            <BarChart data={postFrequency90d}>
              <CartesianGrid strokeDasharray="3 3" stroke="var(--chart-grid)" />
              <XAxis
                dataKey="date"
                tick={{ fill: "var(--chart-axis)", fontSize: 11 }}
                tickFormatter={(v: string) => v.slice(5)}
              />
              <YAxis
                allowDecimals={false}
                tick={{ fill: "var(--chart-axis)", fontSize: 11 }}
              />
              <Tooltip
                contentStyle={chartTooltipStyle}
                formatter={(value) => [String(value ?? 0), "Posts"]}
              />
              <Bar dataKey="posts" fill="var(--chart-2)"  />
            </BarChart>
          </ResponsiveContainer>
        </div>
      </motion.div>
      </div>

      {/* Top Videos */}
      <motion.div
        initial={{ opacity: 0, y: 20 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ type: "spring", damping: 25, stiffness: 300, delay: 0.3 }}
        data-tutorial="top-videos"
      >
        <div className="surface-card p-5">
          <DemoCardHeader
            icon={Video}
            title="Top Videos"
            tone="ok"
          />
          <div className="overflow-x-auto -mx-6">
            <table className="w-full">
              <thead>
                <tr className="border-b border-[var(--hairline)]">
                  <th className="px-4 py-3 text-left text-[11px] font-semibold uppercase tracking-[0.14em] text-themed-muted">
                    Video
                  </th>
                  <th className="px-4 py-3 text-left text-[11px] font-semibold uppercase tracking-[0.14em] text-themed-muted">
                    Platform
                  </th>
                  <th className="px-4 py-3 text-right text-[11px] font-semibold uppercase tracking-[0.14em] text-themed-muted">
                    Views
                  </th>
                  <th className="px-4 py-3 text-right text-[11px] font-semibold uppercase tracking-[0.14em] text-themed-muted">
                    Published
                  </th>
                </tr>
              </thead>
              <tbody>
                {DEMO_TOP_VIDEOS.map((v, i) => (
                  <tr
                    key={v.postId}
                    className="border-b border-[var(--hairline)] last:border-b-0 hover:bg-[var(--surface-hover)] transition-colors"
                  >
                    <td className="px-4 py-3">
                      <div className="flex items-center gap-3">
                        <span className="text-body-sm text-themed-muted w-6 text-right nums">
                          #{i + 1}
                        </span>
                        <div className="w-10 h-10 border border-[var(--hairline)] surface-secondary flex items-center justify-center overflow-hidden shrink-0">
                          <Video className="w-4 h-4 text-themed-dim" />
                        </div>
                        <span className="text-body-sm text-themed truncate max-w-[240px]">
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
                    <td className="px-4 py-3 text-right text-mono-data tabular-nums text-themed">
                      {formatNumber(v.views)}
                    </td>
                    <td className="px-4 py-3 text-right text-mono-data tabular-nums text-themed-muted">
                      {topVideoDates[i] ?? ""}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </motion.div>
    </div>
  );
}


// ─── Phase: Team ───────────────────────────────────────────────────────────

function BrandTeamView() {
  return (
    <div className="space-y-6">
      {/* Header — matches real /brand/team headline + copy */}
      <PageHeader
        title="Your team"
        description="Manage who has access to your brand account."
      />

      {/* Invite Team Member — mirrors the real page: single email input + Invite button */}
      <motion.div
        initial={{ opacity: 0, y: 20 }}
        animate={{ opacity: 1, y: 0 }}
        data-tutorial="team-invite"
      >
        <div className="surface-card p-5">
          <DemoCardHeader
            icon={UserPlus}
            title="Invite Team Member"
          />
          <div className="flex gap-3">
            <div className="flex-1 flex items-center gap-2 px-3 h-10 surface-secondary border border-[var(--border-strong)]">
              <Mail className="h-4 w-4 text-themed-dim shrink-0" />
              <span className="text-body-sm text-themed-muted flex-1">team@example.com</span>
            </div>
            <Button size="sm">Invite</Button>
          </div>
        </div>
      </motion.div>

      {/* Team Members — mirrors real list-row layout with role pill + remove action */}
      <motion.div
        initial={{ opacity: 0, y: 20 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ delay: 0.15 }}
        data-tutorial="team-list"
      >
        <div className="surface-card p-5">
          <DemoCardHeader
            icon={Users}
            title="Team Members"
          />
          <div className="space-y-2">
            {DEMO_TEAM.map((member) => (
              <div
                key={member.id}
                className="flex items-center gap-4 border border-[var(--hairline)] p-3 surface-secondary"
              >
                <div className="w-10 h-10 rounded-full bg-[color-mix(in_srgb,var(--color-primary)_15%,transparent)] border border-themed flex items-center justify-center text-sm font-medium text-themed shrink-0">
                  {member.name.charAt(0).toUpperCase()}
                </div>
                <div className="flex-1 min-w-0">
                  <p className="text-body-sm font-medium text-themed truncate">{member.name}</p>
                  <p className="text-micro text-themed-muted truncate">{member.email}</p>
                </div>
                <span
                  className={cn(
                    DEMO_TAG_CLASS,
                    "shrink-0",
                    member.role === "OWNER" && "text-[var(--color-warning)]",
                    member.role === "MANAGER" && "text-[var(--color-primary)]",
                    member.role === "VIEWER" && "text-themed-muted",
                  )}
                >
                  {member.role}
                </span>
              </div>
            ))}
          </div>
        </div>
      </motion.div>
    </div>
  );
}

// ─── Phase: Payments ───────────────────────────────────────────────────────

interface DemoPayCycleEntry {
  id: string;
  creator: string;
  videos: number;
  views: number;
  basePay: number;
  bonusPay: number;
}

interface DemoPayCycle {
  id: string;
  campaign: string;
  color: string;
  start: string;
  end: string;
  status: "OPEN" | "CLOSED" | "PAID";
  entries: readonly DemoPayCycleEntry[];
}

const DEMO_PAY_CYCLES: readonly DemoPayCycle[] = [
  {
    id: "pc1",
    campaign: "Acme Corp UGC Program",
    color: "#3B82F6",
    start: "Apr 1, 2026",
    end: "Apr 30, 2026",
    status: "OPEN",
    entries: [
      { id: "e1", creator: "Sarah Mitchell", videos: 8, views: 142_000, basePay: 400, bonusPay: 160 },
      { id: "e2", creator: "Jake Park", videos: 6, views: 96_000, basePay: 300, bonusPay: 80 },
      { id: "e3", creator: "Maya Chen", videos: 5, views: 71_000, basePay: 250, bonusPay: 40 },
    ],
  },
  {
    id: "pc2",
    campaign: "Acme Corp UGC Program",
    color: "#3B82F6",
    start: "Mar 1, 2026",
    end: "Mar 31, 2026",
    status: "PAID",
    entries: [
      { id: "e4", creator: "Sarah Mitchell", videos: 7, views: 124_000, basePay: 350, bonusPay: 120 },
      { id: "e5", creator: "Alex Rivera", videos: 4, views: 58_000, basePay: 200, bonusPay: 40 },
    ],
  },
];

const PAYMENTS_TABS = [
  { id: "cycles", label: "Pay Cycles" },
  { id: "payments", label: "Payments" },
] as const;

function BrandPaymentsView() {
  const [expandedId, setExpandedId] = useState<string | null>("pc1");
  const [activeTab, setActiveTab] = useState<"cycles" | "payments">("cycles");

  const totalPaid = 3820;
  const totalPending = 1230;
  const totalFailed = 0;
  const openCyclesCount = DEMO_PAY_CYCLES.filter((c) => c.status === "OPEN").length;

  const stats: readonly DemoStat[] = [
    { label: "Total Paid", value: formatCurrency(totalPaid), icon: DollarSign, tone: "ok" },
    { label: "Total Pending", value: formatCurrency(totalPending), icon: Clock, tone: "warn" },
    { label: "Total Failed", value: formatCurrency(totalFailed), icon: AlertOctagon, tone: "neutral" },
    { label: "Open Cycles", value: String(openCyclesCount), icon: Calendar, tone: "accent" },
  ];

  return (
    <div className="space-y-6">
      {/* Header — matches real /brand/payments headline */}
      <PageHeader
        title="Creator payments"
        description="Manage pay cycles and creator payouts."
        actions={
          <>
            <Button size="sm">
              <Plus className="w-4 h-4 mr-2" />
              New Pay Cycle
            </Button>
            <Button variant="secondary" size="sm">
              <RefreshCw className="h-4 w-4 mr-2" />
              Refresh
            </Button>
          </>
        }
      />

      {/* Payment Integrations Card — mirrors PaymentIntegrationsCard */}
      <div data-tutorial="payment-integrations">
        <div className="surface-card p-5">
          <DemoCardHeader
            icon={CreditCard}
            title="Payment Integrations"
            right={
              <span className="ml-auto text-body-sm text-themed-muted">Connect your payout providers</span>
            }
          />
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="border border-[var(--hairline)] surface-secondary p-4 flex items-start gap-3">
              <div className="h-10 w-10 border border-[var(--hairline)] flex items-center justify-center shrink-0">
                <CreditCard className="h-5 w-5 text-[var(--color-primary)]" />
              </div>
              <div className="flex-1 min-w-0">
                <div className="flex items-center gap-2">
                  <p className="text-body-sm font-medium text-themed">PayPal</p>
                  <span className={cn(DEMO_TAG_CLASS, "text-[var(--color-success)]")}>
                    Connected
                  </span>
                </div>
                <p className="text-body-sm text-themed-muted mt-0.5">
                  finance@acme.com
                </p>
                <Button variant="ghost" size="sm" className="mt-3 border border-[var(--hairline)]">Manage</Button>
              </div>
            </div>
            <div className="border border-[var(--hairline)] surface-secondary p-4 flex items-start gap-3">
              <div className="h-10 w-10 border border-[var(--hairline)] flex items-center justify-center shrink-0">
                <ArrowRightLeft className="h-5 w-5 text-[var(--color-primary)]" />
              </div>
              <div className="flex-1 min-w-0">
                <p className="text-body-sm font-medium text-themed">Wise</p>
                <p className="text-body-sm text-themed-muted mt-0.5">
                  Not connected. International payouts require Wise.
                </p>
                <Button variant="secondary" size="sm" className="mt-3">Connect Wise</Button>
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* Compact Stat Strip — 4 stats: Paid / Pending / Failed / Open Cycles */}
      <DemoStatStrip
        tutorialId="payments-stats"
        stats={stats}
        columns="grid-cols-2 md:grid-cols-4"
      />

      {/* Payment Settings — Pay Cycle + Payment Structure side-by-side */}
      <div data-tutorial="payment-settings" className="space-y-4">
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          <div className="surface-card p-5">
            <DemoCardHeader
              icon={Calendar}
              title="Pay Cycle"
            />
            <div className="space-y-4">
              <div>
                <label className="block text-[11px] font-semibold uppercase tracking-[0.14em] text-themed-muted mb-1.5">
                  Frequency
                </label>
                <div className="glass-input w-full px-4 py-2.5 text-sm flex items-center justify-between">
                  <span className="text-themed">Monthly</span>
                  <ChevronDown className="h-3 w-3 text-themed-dim" />
                </div>
              </div>
              <p className="text-body-sm text-themed-muted">
                Auto pay cycles aggregate each creator&apos;s earnings into periodic payouts.
              </p>
            </div>
          </div>

          <div className="surface-card p-5">
            <DemoCardHeader
              icon={DollarSign}
              title="Payment Structure"
              tone="warn"
            />
            <div className="space-y-5">
              <div className="grid gap-4 md:grid-cols-2">
                <div>
                  <label className="block text-[11px] font-semibold uppercase tracking-[0.14em] text-themed-muted mb-1.5">
                    Base Pay per Video ($)
                  </label>
                  <div className="glass-input w-full px-4 py-2.5 text-sm text-themed">
                    50.00
                  </div>
                </div>
                <div>
                  <label className="block text-[11px] font-semibold uppercase tracking-[0.14em] text-themed-muted mb-1.5">
                    Min Views for Base Pay
                  </label>
                  <div className="glass-input w-full px-4 py-2.5 text-sm text-themed">
                    1000
                  </div>
                </div>
              </div>

              <div>
                <label className="block text-[11px] font-semibold uppercase tracking-[0.14em] text-themed-muted mb-2">
                  View Bonus Mode
                </label>
                <div className="flex flex-wrap gap-3">
                  <label className="flex items-center gap-2">
                    <input type="radio" name="demo-bonus-mode" readOnly className="accent-[var(--color-primary)]" />
                    <span className="text-sm text-themed">Replace base pay</span>
                  </label>
                  <label className="flex items-center gap-2">
                    <input type="radio" name="demo-bonus-mode" defaultChecked readOnly className="accent-[var(--color-primary)]" />
                    <span className="text-sm text-themed">Add onto base pay</span>
                  </label>
                </div>
              </div>

              <div>
                <label className="block text-[11px] font-semibold uppercase tracking-[0.14em] text-themed-muted mb-2">
                  View Bonus Tiers
                </label>
                <div className="flex flex-col gap-2">
                  <div className="flex items-center gap-2">
                    <div className="flex-1 glass-input px-3 py-2 text-sm text-themed">10,000 views</div>
                    <div className="flex-1 glass-input px-3 py-2 text-sm text-themed">$25 bonus</div>
                    <Button size="icon" variant="ghost" aria-label="Remove tier">
                      <Trash2 size={16} className="text-[var(--color-danger)]" />
                    </Button>
                  </div>
                  <div className="flex items-center gap-2">
                    <div className="flex-1 glass-input px-3 py-2 text-sm text-themed">50,000 views</div>
                    <div className="flex-1 glass-input px-3 py-2 text-sm text-themed">$75 bonus</div>
                    <Button size="icon" variant="ghost" aria-label="Remove tier">
                      <Trash2 size={16} className="text-[var(--color-danger)]" />
                    </Button>
                  </div>
                  <Button size="sm" variant="ghost" className="self-start">
                    <Plus size={14} className="mr-1" />
                    Add Tier
                  </Button>
                </div>
              </div>
            </div>
          </div>
        </div>
        <div className="flex justify-end">
          <Button>
            <Save size={16} className="mr-1.5" />
            Save Payment Settings
          </Button>
        </div>
      </div>

      {/* Tab navigation — Pay Cycles / Payments */}
      <div data-tutorial="payments-tabs">
        <Tabs
          items={PAYMENTS_TABS}
          value={activeTab}
          onChange={setActiveTab}
          label="Payments view"
        />
      </div>

      {/* Pay Cycles tab content — expandable accordion rows */}
      {activeTab === "cycles" && (
        <div data-tutorial="pay-cycles-list" className="space-y-4">
          {DEMO_PAY_CYCLES.map((cycle) => {
            const totalAmount = cycle.entries.reduce(
              (s, e) => s + e.basePay + e.bonusPay,
              0,
            );
            const expanded = expandedId === cycle.id;
            return (
              <div key={cycle.id} className="surface-card p-0 overflow-hidden">
                <button
                  type="button"
                  onClick={() => setExpandedId(expanded ? null : cycle.id)}
                  className="w-full flex items-center justify-between px-5 py-4 text-left hover:bg-[var(--surface-hover)] transition-colors"
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <div
                      className="h-[7px] w-[7px] shrink-0"
                      style={{ backgroundColor: cycle.color }}
                    />
                    <div className="min-w-0">
                      <p className="text-body-sm font-medium text-themed truncate">
                        {cycle.campaign}
                      </p>
                      <p className="text-micro text-themed-muted">
                        {cycle.start} to {cycle.end}
                      </p>
                    </div>
                  </div>
                  <div className="flex items-center gap-3">
                    <span
                      className={cn(
                        DEMO_TAG_CLASS,
                        cycle.status === "OPEN" && "text-[var(--color-warning)]",
                        cycle.status === "CLOSED" && "text-[var(--color-primary)]",
                        cycle.status === "PAID" && "text-[var(--color-success)]",
                      )}
                    >
                      {cycle.status === "OPEN" ? "Open" : cycle.status === "CLOSED" ? "Closed" : "Paid"}
                    </span>
                    <span className="text-mono-data font-semibold tabular-nums text-themed">
                      {formatCurrency(totalAmount)}
                    </span>
                    <span className="flex items-center gap-1 text-micro nums text-themed-muted">
                      <Users className="w-3 h-3" />
                      {cycle.entries.length}
                    </span>
                    {expanded ? (
                      <ChevronUp className="w-4 h-4 text-themed-dim" />
                    ) : (
                      <ChevronDown className="w-4 h-4 text-themed-dim" />
                    )}
                  </div>
                </button>

                {expanded && (
                  <div className="overflow-x-auto border-t border-[var(--hairline)]">
                    <table className="w-full text-body-sm">
                      <thead>
                        <tr className="border-b border-[var(--hairline)] text-[11px] font-semibold uppercase tracking-[0.14em] text-themed-muted">
                          <th className="text-left px-4 py-3">Creator</th>
                          <th className="text-right px-4 py-3">Videos</th>
                          <th className="text-right px-4 py-3">Views</th>
                          <th className="text-right px-4 py-3">Base</th>
                          <th className="text-right px-4 py-3">Bonus</th>
                          <th className="text-right px-4 py-3">Total</th>
                        </tr>
                      </thead>
                      <tbody>
                        {cycle.entries.map((entry) => (
                          <tr
                            key={entry.id}
                            className="border-b border-[var(--hairline)] last:border-0"
                          >
                            <td className="px-4 py-3">
                              <div className="flex items-center gap-2">
                                <Avatar name={entry.creator} size={24} />
                                <span className="text-themed">{entry.creator}</span>
                              </div>
                            </td>
                            <td className="px-4 py-3 text-right tabular-nums text-themed-muted">
                              {entry.videos}
                            </td>
                            <td className="px-4 py-3 text-right tabular-nums text-themed">
                              {formatNumber(entry.views)}
                            </td>
                            <td className="px-4 py-3 text-right tabular-nums text-themed-muted">
                              {formatCurrency(entry.basePay)}
                            </td>
                            <td className="px-4 py-3 text-right tabular-nums text-[var(--color-success)]">
                              {formatCurrency(entry.bonusPay)}
                            </td>
                            <td className="px-4 py-3 text-right font-semibold tabular-nums text-themed">
                              {formatCurrency(entry.basePay + entry.bonusPay)}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                    <div className="flex items-center justify-end gap-2 px-5 py-3 border-t border-[var(--hairline)]">
                      {cycle.status === "OPEN" && (
                        <Button size="sm" variant="secondary">
                          <Lock className="w-3.5 h-3.5 mr-1.5" />
                          Close Cycle
                        </Button>
                      )}
                      <Button size="sm" variant="ghost">
                        <Download className="w-3.5 h-3.5 mr-1.5" />
                        Export CSV
                      </Button>
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {activeTab === "payments" && (
        <div className="surface-card p-5">
          <DemoCardHeader
            icon={DollarSign}
            title="All Payments"
            right={
              <span className={cn("ml-auto", DEMO_TAG_CLASS, "text-themed-muted")}>
                2 payments
              </span>
            }
          />
          <div className="overflow-x-auto -mx-6">
            <table className="w-full min-w-[900px]">
              <thead>
                <tr className="border-b border-themed">
                  {["Creator", "UGC Deal", "Amount", "Method", "Status", "Date", "Actions"].map((h) => (
                    <th
                      key={h}
                      className="px-4 py-3 text-left text-[11px] font-semibold uppercase tracking-[0.14em] text-themed-muted"
                    >
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {[
                  { creator: "Sarah Mitchell", amount: 560, method: "PayPal", status: "SENT", date: "Apr 2, 2026" },
                  { creator: "Jake Park", amount: 380, method: "PayPal", status: "PENDING", date: "Apr 2, 2026" },
                ].map((p) => (
                  <tr
                    key={p.creator}
                    className="border-b border-[var(--hairline)] last:border-0 hover:bg-[var(--surface-hover)] transition-colors"
                  >
                    <td className="px-4 py-3 text-body-sm font-medium text-themed">{p.creator}</td>
                    <td className="px-4 py-3 text-body-sm text-themed-muted">Acme Corp UGC Program</td>
                    <td className="px-4 py-3 text-mono-data font-semibold tabular-nums text-themed">
                      {formatCurrency(p.amount)}
                    </td>
                    <td className="px-4 py-3">
                      <div className="flex items-center gap-2 text-themed-muted">
                        <CreditCard className="h-4 w-4" />
                        <span className="text-body-sm">{p.method}</span>
                      </div>
                    </td>
                    <td className="px-4 py-3">
                      <span
                        className={cn(
                          DEMO_TAG_CLASS,
                          p.status === "SENT" && "text-[var(--color-success)]",
                          p.status === "PENDING" && "text-[var(--color-warning)]",
                        )}
                      >
                        {p.status}
                      </span>
                    </td>
                    <td className="px-4 py-3 text-body-sm text-themed-muted">{p.date}</td>
                    <td className="px-4 py-3">
                      {p.status === "PENDING" ? (
                        <div className="flex items-center gap-2">
                          <Button variant="secondary" size="sm">
                            <CheckCircle2 className="h-3.5 w-3.5 mr-1.5" />
                            Approve
                          </Button>
                          <Button variant="primary" size="sm">
                            <Send className="h-3 w-3 mr-1" />
                            Pay Now
                          </Button>
                        </div>
                      ) : (
                        <span className="text-[11px] font-semibold uppercase tracking-[0.14em] text-[var(--color-success)]">
                          Complete
                        </span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}

// ─── Phase: Settings ───────────────────────────────────────────────────────

function BrandSettingsView() {
  return (
    <div className="space-y-6">
      {/* Header — matches real /brand/settings headline */}
      <PageHeader
        title="Brand settings"
        description="Manage your brand profile and colors."
      />

      {/* Program Details — mirrors Program Details card on real page */}
      <div data-tutorial="settings-program">
        <div className="surface-card p-5">
          <DemoCardHeader
            icon={Building2}
            title="Program Details"
          />
          <div className="space-y-4">
            <div>
              <label className="block text-[11px] font-semibold uppercase tracking-[0.14em] text-themed-muted mb-1.5">Brand Name</label>
              <div className="glass-input w-full px-4 py-2.5 text-sm flex items-center gap-2 text-themed">
                <Building2 className="h-4 w-4 text-themed-dim" />
                Acme Corp
              </div>
            </div>
            <div>
              <label className="block text-[11px] font-semibold uppercase tracking-[0.14em] text-themed-muted mb-1.5">Contact Name</label>
              <div className="glass-input w-full px-4 py-2.5 text-sm flex items-center gap-2 text-themed">
                <User className="h-4 w-4 text-themed-dim" />
                Jane Doe
              </div>
            </div>
            <div>
              <label className="block text-[11px] font-semibold uppercase tracking-[0.14em] text-themed-muted mb-1.5">Website URL</label>
              <div className="glass-input w-full px-4 py-2.5 text-sm flex items-center gap-2 text-themed">
                <Globe className="h-4 w-4 text-themed-dim" />
                https://acme.example.com
              </div>
            </div>

            {/* Logo Upload */}
            <div>
              <label className="block text-[11px] font-semibold uppercase tracking-[0.14em] text-themed-muted mb-1.5">Brand Logo</label>
              <div className="flex items-center gap-4">
                <div className="h-20 w-20 overflow-hidden border border-[var(--hairline)] surface-secondary flex items-center justify-center">
                  <ImageIcon className="h-8 w-8 text-themed-dim" />
                </div>
                <div className="flex-1">
                  <p className="text-body-sm text-themed-muted">
                    JPEG, PNG, or WebP. Transparent PNG recommended.
                  </p>
                  <p className="text-body-sm text-themed-muted mt-1">
                    Recommended: at least 256px on the longest side. Max 10 MB.
                  </p>
                </div>
              </div>
            </div>

            <div>
              <label className="block text-[11px] font-semibold uppercase tracking-[0.14em] text-themed-muted mb-1.5">Description</label>
              <div className="glass-input w-full px-4 py-3 text-sm text-themed min-h-[80px]">
                Acme Corp is building clean, reef-safe skincare for outdoor people. We want real creators making real reviews: no scripts, just your honest take.
              </div>
            </div>

            <div>
              <label className="block text-[11px] font-semibold uppercase tracking-[0.14em] text-themed-muted mb-1.5">Default Hashtags &amp; @mentions</label>
              <div className="glass-input w-full px-4 py-2.5 text-sm flex items-center gap-2 text-themed">
                <Hash className="h-4 w-4 text-themed-dim" />
                #acme #ugc #skincare
              </div>
              <p className="mt-1 text-body-sm text-themed-muted">
                3/5 hashtags · @mentions don&apos;t count · used on every creator post in this program
              </p>
            </div>

            <div>
              <label className="block text-[11px] font-semibold uppercase tracking-[0.14em] text-themed-muted mb-1.5">Daily Video Target</label>
              <div className="glass-input w-full px-4 py-2.5 text-sm text-themed">
                1
              </div>
            </div>

            <div className="pt-2">
              <Button variant="primary" size="sm">
                <Save className="h-4 w-4 mr-1.5" />
                Save Program Details
              </Button>
            </div>
          </div>
        </div>
      </div>

      {/* Brand Colors — mirrors Brand Colors card on real page */}
      <div data-tutorial="settings-colors">
        <div className="surface-card p-5">
          <DemoCardHeader
            icon={Palette}
            title="Brand Colors"
          />
          <div className="space-y-5">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label className="block text-[11px] font-semibold uppercase tracking-[0.14em] text-themed-muted mb-1.5">Primary Color</label>
                <div className="flex items-center gap-3">
                  <div
                    className="h-12 w-12 border border-[var(--border-strong)]"
                    style={{ backgroundColor: DEMO_BRAND.colors.primary }}
                  />
                  <div className="glass-input flex-1 px-3 py-2.5 text-sm font-mono text-themed">
                    {DEMO_BRAND.colors.primary}
                  </div>
                </div>
              </div>
              <div>
                <label className="block text-[11px] font-semibold uppercase tracking-[0.14em] text-themed-muted mb-1.5">Secondary Color</label>
                <div className="flex items-center gap-3">
                  <div
                    className="h-12 w-12 border border-[var(--border-strong)]"
                    style={{ backgroundColor: DEMO_BRAND.colors.secondary }}
                  />
                  <div className="glass-input flex-1 px-3 py-2.5 text-sm font-mono text-themed">
                    {DEMO_BRAND.colors.secondary}
                  </div>
                </div>
              </div>
            </div>
            <div>
              <label className="block text-[11px] font-semibold uppercase tracking-[0.14em] text-themed-muted mb-2">Preview</label>
              <div className="flex items-center gap-4 p-4 border border-[var(--hairline)] surface-secondary">
                <div
                  className="h-10 w-10 border border-[var(--border-strong)]"
                  style={{ backgroundColor: DEMO_BRAND.colors.primary }}
                />
                <div
                  className="h-10 w-10 border border-[var(--border-strong)]"
                  style={{ backgroundColor: DEMO_BRAND.colors.secondary }}
                />
                <div
                  className="h-10 flex-1 border border-[var(--border-strong)]"
                  style={{
                    background: `linear-gradient(135deg, ${DEMO_BRAND.colors.primary}, ${DEMO_BRAND.colors.secondary})`,
                  }}
                />
              </div>
            </div>
            <div className="pt-1">
              <Button variant="primary" size="sm">
                <Save className="h-4 w-4 mr-1.5" />
                Save Colors
              </Button>
            </div>
          </div>
        </div>
      </div>

      {/* Danger Zone — mirrors the red-outlined delete card */}
      <div data-tutorial="settings-danger">
        <div className="surface-card p-5">
          <DemoCardHeader
            icon={Shield}
            title="Danger Zone"
            tone="danger"
            titleClassName="text-[var(--color-danger)]"
          />
          <p className="text-body-sm text-themed-muted mb-4">
            Permanently delete your brand account and all associated data including
            UGC deals, payment history, and creator relationships. This action cannot
            be undone.
          </p>
          <div className="flex gap-3">
            <div className="glass-input flex-1 px-4 py-2.5 text-body-sm text-themed-muted">
              Type &quot;DELETE&quot; to confirm
            </div>
            <Button variant="danger" size="sm" className="shrink-0 h-12">
              <Trash2 className="h-4 w-4 mr-1.5" />
              Delete Account
            </Button>
          </div>
        </div>
      </div>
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
    case "brand-payments":
      return <BrandPaymentsView />;
    case "brand-team":
      return <BrandTeamView />;
    case "brand-settings":
      return <BrandSettingsView />;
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
  // Guards against double-fire when both a popover "Skip for now" and the
  // top-bar control (or skip + finish racing) trigger the teardown. Ref, not
  // state, so the in-flight handlers keep a stable identity.
  const endingRef = useRef(false);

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

  // Shared teardown for both skip and finish: destroy the active driver,
  // persist completion (PATCH /api/user/onboarding-complete — idempotent),
  // then route to the session's org home. Community org accounts (role=BRAND,
  // orgType=COMMUNITY) go straight to /community/dashboard instead of
  // bouncing off the /brand layout guard (lib/onboarding/home.ts).
  const endTourAndRoute = useCallback(async () => {
    destroyDriver();
    await completeBrandTutorialWithCleanup();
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
    await endTourAndRoute();
  }, [endTourAndRoute]);

  const handleFinish = useCallback(async () => {
    if (endingRef.current) return;
    endingRef.current = true;
    setIsFinishing(true);
    await endTourAndRoute();
  }, [endTourAndRoute]);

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
        // The spec's modal scrim, and a square highlight cutout — the tour
        // must not be the last place in the product with a 12px radius.
        overlayColor: "rgba(0, 0, 0, 0.6)",
        stagePadding: 8,
        stageRadius: 0,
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
      <div className="relative min-h-screen flex items-center justify-center bg-[var(--background)]">
        <RippleLoader variant="drop" label="Preparing your brand demo…" className="absolute" />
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
    <div className="min-h-screen bg-[var(--background)] flex">
      {/* Demo sidebar */}
      <BrandDemoSidebar currentPhase={currentPhase} />

      {/* Main content */}
      <div className="flex-1 flex flex-col min-h-screen overflow-hidden">
        {/* Top bar with progress. `onboarding-skip-chrome` keeps the bar (and
            its skip control) clickable + above driver.js's dimming overlay
            while a tour step is active (see app/tutorial.css); the per-step
            popover button is the primary skip affordance. */}
        {/* The tour's own chrome is a DISPLAY SURFACE (`--loud`), not a wash of
            the accent: Klein is action/selection/focus, and a full-bleed
            accent bar spends it on neither. Chalk on the display fill measures
            14.95:1, the readout 7.90:1, the progress fill 6.69:1. */}
        <div className="onboarding-skip-chrome surface-display sticky top-0 z-[50] flex items-center justify-between px-4 sm:px-6 py-3 border-b border-[var(--loud-hairline)]">
          <div className="flex items-center gap-4 flex-1 min-w-0">
            {/* Brand badge */}
            <div className="hidden sm:flex items-center gap-2 shrink-0">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={DEMO_BRAND.logo} alt="" className="h-6 w-6" />
              <span className="text-body-sm font-medium text-[var(--loud-text)]">
                Brand Demo - {DEMO_BRAND.name}
              </span>
            </div>

            {/* Progress */}
            <div className="flex-1 max-w-md flex items-center gap-3">
              <div className="flex-1 h-1.5 bg-[var(--loud-hairline)] overflow-hidden">
                <motion.div
                  className="h-full origin-left bg-[var(--loud-link)]"
                  initial={false}
                  animate={{ scaleX: progressPct / 100 }}
                  transition={{ type: "spring", stiffness: 120, damping: 20 }}
                  style={{ transformOrigin: "left" }}
                />
              </div>
              <span className="nums text-[11px] font-semibold uppercase tracking-[0.14em] whitespace-nowrap text-[var(--loud-muted)]">
                {currentPhaseIndex + 1} / {BRAND_TOTAL_PHASES} - {BRAND_PHASE_LABELS[currentPhase]}
              </span>
            </div>
          </div>

          <button
            type="button"
            onClick={handleSkip}
            disabled={isSkipping || isFinishing}
            className={cn(
              "shrink-0 ml-4 px-3 py-1.5 text-control transition-colors duration-state ease-state",
              "border border-[var(--loud-hairline)] text-[var(--loud-muted)] hover:text-[var(--loud-text)]",
              (isSkipping || isFinishing) && "opacity-50 cursor-not-allowed",
            )}
          >
            {isSkipping ? "Finishing..." : "Skip for now"}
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
        <div className="sticky bottom-0 z-[40] flex items-center justify-between gap-3 px-4 sm:px-6 py-3 border-t border-themed bg-[var(--surface)]">
          <Button
            variant="secondary"
            size="sm"
            onClick={goToPreviousPhase}
            disabled={isFirstPhase || isFinishing}
          >
            <ChevronLeft className="h-4 w-4 mr-1" />
            Previous
          </Button>
          <span className="text-[11px] font-semibold uppercase tracking-[0.14em] text-themed-muted hidden sm:inline">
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
