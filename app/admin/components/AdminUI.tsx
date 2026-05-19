"use client";

import { useState, useEffect } from "react";

// ─── Types (shared across admin tabs) ───────────────────────────────────────

export interface AdminStats {
  users: {
    total: number;
    free: number;
    pro: number;
    active7d: number;
    newToday: number;
    newThisWeek: number;
    newThisMonth: number;
    signupTrend: { date: string; count: number }[];
  };
  posts: {
    total: number;
    scheduled: number;
    published: number;
    failed: number;
    avgPerUser: number;
    topUsers: {
      id: string;
      email: string;
      name: string | null;
      plan: string;
      adminRole: string; // "USER" | "ADMIN" — separate from plan
      onboardingCompleted: boolean;
      postCount: number;
      trialUser: boolean;
      trialDaysLeft: number | null;
      trialEndsAt: string | null;
    }[];
    /** Full creator list (newest first, capped at 500). Same shape as
     *  topUsers — used by the Manage tab's "Creators" section so the
     *  reviewer / brand-new users surface without needing post activity. */
    allUsers: {
      id: string;
      email: string;
      name: string | null;
      plan: string;
      adminRole: string;
      onboardingCompleted: boolean;
      postCount: number;
      trialUser: boolean;
      trialDaysLeft: number | null;
      trialEndsAt: string | null;
    }[];
  };
  bot: {
    totalSessions: number;
    completed: number;
    failed: number;
  };
  revenue: {
    activeSubscriptions: number;
    mrr: number;
  };
  brands: {
    total: number;
    brandList: {
      id: string;
      email: string;
      brandName: string | null;
      createdAt: string;
      onboardingCompleted: boolean;
      campaignCount: number;
      campaigns: {
        id: string;
        name: string;
        postCount: number;
      }[];
    }[];
    payments: {
      total: number;
      sent: number;
      pending: number;
      totalVolume: number;
      sentVolume: number;
    };
  };
}

export interface SiteSettingsData {
  prePostScrollMin: number;
  postPostScrollMin: number;
  maxFreeRefreshes: number;
  maxProRefreshes: number;
  viewFreezeDays: number;
  maintenanceMode: boolean;
  inspirationAutoRefresh: boolean;
  inspirationRefreshHour: number;
  inspirationMaxScrapePerRun: number;
  autoRefreshEnabled: boolean;
  autoRefreshHour: number;
}

export interface InspirationStats {
  stats: {
    totalCreators: number;
    totalVideos: number;
    recentlyScraped: number;
    withErrors: number;
    igCreators: number;
    ttCreators: number;
    campaignsUsingInspiration: number;
  };
  creators: {
    id: string;
    platform: string;
    username: string;
    lastScrapedAt: string | null;
    scrapeError: string | null;
    videoCount: number;
    usedByCampaigns: number;
  }[];
}

export interface DebugRequestItem {
  id: string;
  userId: string;
  userEmail: string;
  userName: string | null;
  userPlan: string;
  userAgent: string | null;
  pageUrl: string;
  errorMessage: string;
  userNote: string | null;
  errorLogs: { timestamp: string; type: string; message: string; stack?: string; url?: string; status?: number }[] | null;
  status: "OPEN" | "IN_PROGRESS" | "RESOLVED" | "DISMISSED";
  adminNote: string | null;
  totalPosts: number;
  totalVideos: number;
  connectedAccounts: number;
  totalCampaigns: number;
  accountAge: number;
  occurredAt: string;
  createdAt: string;
}

export interface DebugRequestsData {
  requests: DebugRequestItem[];
  total: number;
  page: number;
  limit: number;
  summary: {
    open: number;
    inProgress: number;
    resolved: number;
    dismissed: number;
    total: number;
  };
}

export interface UsageData {
  range: number;
  services: {
    s3: { videoCount: number; estimatedStorageGB: number; estimatedCost: number };
    stripe: { proUsers: number; estimatedRevenue: number };
    database: {
      totalRows: number;
      breakdown: { users: number; posts: number; videos: number; campaigns: number; connectedAccounts: number };
      estimatedTier: string;
      estimatedCost: number;
    };
    redis: { queuedJobs: number; estimatedCost: number };
    email: { usersWithFailedPosts: number; estimatedCost: number };
  };
  apiCalls: { instagram: number; tiktok: number; youtube?: number; total: number };
  activeUsers: { last7d: number; last30d: number };
  totalMonthlyCost: number;
  stripeRevenue: number;
  usageOverTime: { date: string; posts: number; videos: number }[];
  platformBreakdown: { platform: string; posts: number }[];
  userGrowth: { date: string; newUsers: number; totalUsers: number }[];
}

// ─── Animated Number ────────────────────────────────────────────────────────

export function AnimatedNumber({ value }: { value: number }) {
  const [display, setDisplay] = useState(0);

  useEffect(() => {
    if (value === 0) {
      setDisplay(0);
      return;
    }
    const duration = 800;
    const steps = 30;
    const increment = value / steps;
    let current = 0;
    const timer = setInterval(() => {
      current += increment;
      if (current >= value) {
        setDisplay(value);
        clearInterval(timer);
      } else {
        setDisplay(Math.floor(current));
      }
    }, duration / steps);
    return () => clearInterval(timer);
  }, [value]);

  return <>{display.toLocaleString()}</>;
}

// ─── Stat Card ──────────────────────────────────────────────────────────────

export function StatCard({
  label,
  value,
  icon: Icon,
  color = "primary",
  suffix,
}: {
  label: string;
  value: number | string;
  icon: React.ElementType;
  color?: string;
  suffix?: string;
}) {
  const colors: Record<string, { card: string; icon: string; iconBg: string }> = {
    primary: { card: "bg-blue-50 dark:bg-blue-950/40 border-blue-200 dark:border-blue-800/50", icon: "text-white", iconBg: "bg-blue-600" },
    secondary: { card: "bg-blue-50 dark:bg-blue-950/40 border-blue-200 dark:border-blue-800/50", icon: "text-white", iconBg: "bg-blue-500" },
    green: { card: "bg-emerald-50 dark:bg-emerald-950/40 border-emerald-200 dark:border-emerald-800/50", icon: "text-white", iconBg: "bg-emerald-600" },
    blue: { card: "bg-blue-50 dark:bg-blue-950/40 border-blue-200 dark:border-blue-800/50", icon: "text-white", iconBg: "bg-blue-500" },
    amber: { card: "bg-amber-50 dark:bg-amber-950/40 border-amber-200 dark:border-amber-800/50", icon: "text-white", iconBg: "bg-amber-500" },
    red: { card: "bg-red-50 dark:bg-red-950/40 border-red-200 dark:border-red-800/50", icon: "text-white", iconBg: "bg-red-500" },
  };

  const c = colors[color] ?? colors.primary;

  return (
    <div className={`rounded-xl border p-4 ${c.card}`}>
      <div className="flex items-center justify-between mb-2">
        <span className="text-xs font-medium text-themed-muted uppercase tracking-wide">
          {label}
        </span>
        <div className={`w-8 h-8 rounded-lg flex items-center justify-center ${c.iconBg}`}>
          <Icon className={`w-4 h-4 ${c.icon}`} />
        </div>
      </div>
      <p className="text-2xl font-bold text-themed">
        {value}
        {suffix && (
          <span className="text-sm font-normal text-themed-muted ml-1">
            {suffix}
          </span>
        )}
      </p>
    </div>
  );
}

// ─── Setting Field ──────────────────────────────────────────────────────────

export function SettingField({
  label,
  value,
  onChange,
}: {
  label: string;
  value: number;
  onChange: (v: number) => void;
}) {
  return (
    <div>
      <label className="block text-xs text-themed-muted mb-1.5">{label}</label>
      <input
        type="number"
        value={value}
        onChange={(e) => {
          const n = parseInt(e.target.value, 10);
          if (!isNaN(n)) onChange(n);
        }}
        className="glass-input w-full h-10 px-3 text-sm"
        min={0}
      />
    </div>
  );
}

// ─── Debug Context Pill ─────────────────────────────────────────────────────

export function DebugContextPill({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-lg surface-secondary border border-themed px-2.5 py-1.5">
      <span className="block text-[10px] text-themed-dim uppercase">{label}</span>
      <span className="text-xs text-themed font-medium truncate block">{value}</span>
    </div>
  );
}

// ─── Recharts tooltip style ─────────────────────────────────────────────────

export const chartTooltipStyle = {
  background: "var(--glass-bg)",
  border: "1px solid var(--glass-border)",
  borderRadius: "0.75rem",
  backdropFilter: "blur(12px)",
  color: "var(--glass-text)",
};
