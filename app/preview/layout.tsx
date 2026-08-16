"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { cn } from "@/lib/utils";
import {
  LayoutDashboard,
  Share2,
  ListVideo,
  Folders,
  CalendarDays,
  DollarSign,
  ChevronUp,
  Sparkles,
} from "lucide-react";

const navigation = [
  { name: "Dashboard", href: "/preview/hero-dashboard", icon: LayoutDashboard },
  { name: "Campaigns", href: "/preview/inspiration-scraper", icon: Folders },
  { name: "Auto Poster", href: "/preview/schedule-form", icon: ListVideo },
  { name: "Calendar", href: "/preview/content-calendar", icon: CalendarDays },
  { name: "Accounts", href: "/preview/video-library", icon: Share2 },
  { name: "Finances", href: "/preview/earnings-detail", icon: DollarSign },
];

function PreviewSidebar() {
  const pathname = usePathname();

  return (
    <div className="flex h-full w-64 flex-col glass-panel rounded-none border-t-0 border-b-0 border-l-0 border-themed relative z-20">
      <div className="flex h-20 shrink-0 items-center justify-center px-4">
        <Link href="/preview/hero-dashboard" className="flex items-center justify-center">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/logo-black.webp" alt="RippleUGC logo" className="h-12 dark:hidden" />
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/logo-white.webp" alt="RippleUGC logo" className="h-12 hidden dark:block" />
        </Link>
      </div>

      <nav className="flex flex-1 flex-col px-4 pt-4 pb-8 space-y-2 relative">
        {navigation.map((item) => {
          const isActive = pathname === item.href;
          return (
            <Link
              key={item.href}
              href={item.href}
              className={cn(
                "group flex items-center gap-x-3 rounded-xl p-3 text-sm font-medium transition-all duration-200",
                isActive
                  ? "bg-[var(--sel)] text-themed shadow-[inset_2px_0_0_var(--color-primary)]"
                  : "text-themed-muted hover:bg-themed-hover hover:text-themed"
              )}
            >
              <item.icon
                className={cn(
                  "h-5 w-5 shrink-0 transition-colors",
                  isActive ? "text-[var(--color-primary)]" : "text-themed-dim group-hover:text-themed-muted"
                )}
              />
              {item.name}
            </Link>
          );
        })}
      </nav>

      {/* Trial banner — a STATIC design mock, not driven by planData. Kept in
          sync with the real one (components/layout/Sidebar.tsx) by hand, because
          a mock that shows a retired UI is what a reviewer copies from.
          ⚠️ Was a hardcoded "5 days left in free trial" + a 71% bar. The trial
          has no clock (owner, 2026-08-15); it is 5 posted videos, so the mock
          counts videos and the bar shows 3 of 5 left. */}
      <div className="mx-4 mb-3 border border-[color-mix(in_srgb,var(--color-success)_20%,transparent)] bg-[color-mix(in_srgb,var(--color-success)_10%,transparent)] p-3">
        <div className="flex items-center justify-between mb-2">
          <span className="text-xs font-medium text-[var(--color-success)]">
            3 of your 5 free videos left
          </span>
        </div>
        <div className="h-1.5 bg-[color-mix(in_srgb,var(--color-success)_10%,transparent)] overflow-hidden">
          <div
            className="h-full bg-[var(--color-success)]"
            style={{ width: "60%" }}
          />
        </div>
        <span className="mt-2 flex items-center gap-1 text-xs font-medium text-[var(--color-primary)]">
          <Sparkles className="h-3 w-3" />
          Subscribe to Pro
        </span>
      </div>

      {/* User section */}
      <div className="p-4 mt-auto">
        <div className="flex w-full items-center gap-3 rounded-xl p-3 text-sm font-medium text-themed-muted">
          <div className="flex h-8 w-8 items-center justify-center border border-themed bg-[var(--sel)] text-xs font-bold text-themed">
            EJ
          </div>
          <div className="flex-1 text-left min-w-0">
            <p className="truncate text-sm font-medium text-themed">Eason Jiang</p>
            <p className="truncate text-xs text-themed-dim">eason@rippleugc.com</p>
          </div>
          <ChevronUp className="h-4 w-4 text-themed-dim" />
        </div>
      </div>
    </div>
  );
}

export default function PreviewLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex h-screen overflow-hidden flex-col">
      <div className="flex flex-1 overflow-hidden">
        <PreviewSidebar />
        <main className="flex-1 overflow-y-auto relative z-10">
          <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8 py-8">
            {children}
          </div>
        </main>
      </div>
    </div>
  );
}
