"use client";

import Link from "next/link";
import { GlassCard } from "@/components/ui/GlassCard";
import {
  LayoutDashboard,
  ListVideo,
  DollarSign,
  BarChart3,
  CalendarDays,
  Sparkles,
  Film,
  FolderOpen,
  MessageSquare,
  CreditCard,
} from "lucide-react";

const pages = [
  {
    href: "/preview/hero-dashboard",
    title: "Hero Dashboard",
    desc: "Full dashboard with stats, charts, and recent activity",
    icon: LayoutDashboard,
    screenshot: "hero-dashboard.png",
    size: "2400×1400",
  },
  {
    href: "/preview/schedule-form",
    title: "Schedule Form",
    desc: "Post creation form with video, caption, accounts, and scheduling",
    icon: ListVideo,
    screenshot: "features/schedule-form.png",
    size: "1200×900",
  },
  {
    href: "/preview/earnings-detail",
    title: "Earnings Detail",
    desc: "Finances page with earnings chart and per-video breakdown",
    icon: DollarSign,
    screenshot: "features/earnings-detail.png",
    size: "1200×1000",
  },
  {
    href: "/preview/dashboard-stats",
    title: "Dashboard Stats",
    desc: "Stat cards and recent activity section only",
    icon: BarChart3,
    screenshot: "features/dashboard-stats.png",
    size: "1200×900",
  },
  {
    href: "/preview/content-calendar",
    title: "Content Calendar",
    desc: "Month view calendar with scheduled posts",
    icon: CalendarDays,
    screenshot: "features/content-calendar.png",
    size: "800×500",
  },
  {
    href: "/preview/inspiration-scraper",
    title: "Inspiration Scraper",
    desc: "Competitor video grid with views, likes, and engagement",
    icon: Sparkles,
    screenshot: "features/inspiration-scraper.png",
    size: "800×500",
  },
  {
    href: "/preview/video-library",
    title: "Video Library",
    desc: "Grid of uploaded videos with metadata",
    icon: Film,
    screenshot: "features/video-library.png",
    size: "800×500",
  },
  {
    href: "/preview/batch-upload",
    title: "Batch Upload",
    desc: "Google Drive import with auto-spaced scheduling",
    icon: FolderOpen,
    screenshot: "features/batch-upload.png",
    size: "800×500",
  },
  {
    href: "/preview/discord-feedback",
    title: "Discord Feedback",
    desc: "Discord bot notifications for post status",
    icon: MessageSquare,
    screenshot: "features/discord-feedback.png",
    size: "800×500",
  },
  {
    href: "/preview/stripe-payments",
    title: "Stripe Payments",
    desc: "Pricing/subscription page with plan comparison",
    icon: CreditCard,
    screenshot: "features/stripe-payments.png",
    size: "800×500",
  },
];

export default function PreviewIndex() {
  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-3xl font-bold text-black dark:text-white">Screenshot Preview Pages</h1>
        <p className="mt-2 text-themed-muted">Navigate to each page and take a screenshot for the landing page.</p>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        {pages.map((page) => {
          const Icon = page.icon;
          return (
            <Link key={page.href} href={page.href}>
              <GlassCard className="flex items-start gap-4 p-5 cursor-pointer hover:bg-black/[0.02] dark:hover:bg-white/[0.02] transition-colors">
                <div className="rounded-xl p-3 bg-[color-mix(in_srgb,var(--link)_10%,transparent)] border border-[color-mix(in_srgb,var(--link)_20%,transparent)] text-[var(--link)] shrink-0">
                  <Icon className="h-5 w-5" />
                </div>
                <div className="flex-1 min-w-0">
                  <p className="font-semibold text-themed">{page.title}</p>
                  <p className="text-xs text-themed-dim mt-0.5">{page.desc}</p>
                  <div className="flex items-center gap-3 mt-2 text-[10px] text-themed-dim">
                    <code className="px-1.5 py-0.5 rounded bg-black/5 dark:bg-white/5">{page.screenshot}</code>
                    <span>{page.size}</span>
                  </div>
                </div>
              </GlassCard>
            </Link>
          );
        })}
      </div>
    </div>
  );
}
