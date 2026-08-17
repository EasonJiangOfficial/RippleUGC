"use client";

import { useState, useEffect } from "react";
import { Card } from "@/components/shadcn/card";

// ─── Types (shared across admin tabs) ───────────────────────────────────────

export interface AdminStats {
  users: {
    total: number;
    free: number;
    pro: number;
    nonPayingMax: number;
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
      emailOnOpsAlerts: boolean;
      onboardingCompleted: boolean;
      postCount: number;
      trialUser: boolean;
      trialDaysLeft: number | null;
      trialEndsAt: string | null;
      /** Names of COMMUNITY orgs this account belongs to / leads. */
      communities: string[];
      /** Names of BRAND orgs this account belongs to / leads. */
      brands: string[];
      /** Org names where this account holds a team seat (staff). */
      staff: string[];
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
      emailOnOpsAlerts: boolean;
      onboardingCompleted: boolean;
      postCount: number;
      trialUser: boolean;
      trialDaysLeft: number | null;
      trialEndsAt: string | null;
      communities: string[];
      brands: string[];
      staff: string[];
    }[];
  };
  /** Publishing health — currently the TikTok app-level posting-cap hit rate. */
  publishing?: {
    tiktokCapFailures24h: number;
    tiktokCapFailures7d: number;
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
      /** Platform admin role — act-as must be disabled for ADMIN rows. */
      adminRole: string;
      /** Org sub-type — "COMMUNITY" for metrics-only orgs, otherwise "BRAND". */
      orgType: string;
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
  maxMaxRefreshes: number;
  viewFreezeDays: number;
  // Pay stack 3 (cycle payout maturity window) — platform default a campaign
  // inherits when it has no per-campaign override.
  cyclePayoutMode: string;
  maturityWindowDays: number;
  maintenanceMode: boolean;
  // Master switch for automatic Stripe Connect creator payouts (default ON).
  stripeConnectEnabled: boolean;
  // Wise-launch switches (spec 3.1), CANONICAL Prisma field names (the GET returns these):
  //   • wiseAutoBatchEnabled — the AUTOMATIC Wise batch lane only.
  //   • wiseAllSendsEnabled  — the GLOBAL emergency stop for EVERY Wise send incl. manual.
  //   • payoutLaunchAllowlist — per-brand launch allowlist (empty ⇒ nobody launched).
  wiseAutoBatchEnabled: boolean;
  wiseAllSendsEnabled: boolean;
  payoutLaunchAllowlist: string[];
  // PayPal EMERGENCY STOP (SiteSettings.paypalAllSendsEnabled) — the PayPal analogue of
  // wiseAllSendsEnabled, but the INVERSE posture: it is a BRAKE for an already-live rail,
  // seeded ON (`@default(true)`), not a launch gate. `false` halts every
  // brand-credentialed PayPal send within one payment. See lib/site-settings.ts
  // getPayPalAllSendsEnabled for the read semantics.
  paypalAllSendsEnabled: boolean;
  inspirationAutoRefresh: boolean;
  inspirationRefreshHour: number;
  inspirationMaxScrapePerRun: number;
  autoRefreshEnabled: boolean;
  autoRefreshHour: number;
  refreshOrchestratorHour: number | null;
  // Ops-alert recipients — comma-separated override (task #183). Nullable: the
  // GET returns null when unset (fall back to ADMIN_ALERT_EMAILS env → admins).
  opsAlertEmails: string | null;
  // Brand billing defaults (relocated off the retired Brand Billing tab — the
  // GET /api/admin/settings response already includes these; the money value
  // is pre-serialized server-side via `toNum`, so this is a plain number here).
  brandSeatPriceUsd: number;
  brandCalendlyUrl: string | null;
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

/**
 * StatCard — editorial metric tile (admin "clean editorial / mono" system).
 *
 * Flat bordered card (no glass, no gradient), a mono-tracked uppercase label,
 * and the number set LARGE in a monospace face with tabular figures — reads
 * like a printed data sheet, not an AI candy-card. The neutral surface is the
 * default; `color` is used ONLY for a meaningful status tint on the icon
 * (red / amber / green), never as decorative per-card accent — a grid of these
 * stays a quiet, intentional row.
 */

export type StatCardColor =
  | "primary"
  | "secondary"
  | "blue"
  | "green"
  | "amber"
  | "red"
  | "violet"
  | "cyan";

// Only true status colors tint the icon; everything else is neutral ink.
const STATUS_ICON: Partial<Record<StatCardColor, string>> = {
  red: "text-[var(--color-danger)]",
  amber: "text-[var(--color-warning)]",
  green: "text-[var(--color-success)]",
};

export function StatCard({
  label,
  value,
  icon: Icon,
  color = "primary",
  suffix,
}: {
  label: string;
  value: number | string;
  icon: React.ComponentType<React.SVGProps<SVGSVGElement>>;
  color?: StatCardColor;
  suffix?: string;
}) {
  return (
    <Card className="flex flex-col gap-3.5 p-5">
      <div className="flex items-center justify-between">
        <span className="font-mono text-[10px] font-medium uppercase tracking-[0.18em] text-themed-muted">
          {label}
        </span>
        <Icon className={`h-4 w-4 ${STATUS_ICON[color] ?? "text-themed-dim"}`} aria-hidden />
      </div>
      <p className="font-mono text-[28px] font-semibold leading-none tabular-nums tracking-tight text-themed">
        {value}
        {suffix && (
          <span className="ml-1.5 font-sans text-sm font-normal text-themed-muted">
            {suffix}
          </span>
        )}
      </p>
    </Card>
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
        className="w-full rounded-lg border border-themed bg-[var(--surface-secondary)] h-10 px-3 text-sm text-themed"
        min={0}
      />
    </div>
  );
}

// ─── Setting Text Field ──────────────────────────────────────────────────────

// String-valued sibling of SettingField (e.g. the ops-alert recipients list).
// Same themed input styling so the settings form stays visually consistent.
export function SettingTextField({
  label,
  value,
  onChange,
  placeholder,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
}) {
  return (
    <div>
      <label className="block text-xs text-themed-muted mb-1.5">{label}</label>
      <input
        type="text"
        value={value}
        placeholder={placeholder}
        onChange={(e) => onChange(e.target.value)}
        className="w-full rounded-lg border border-themed bg-[var(--surface-secondary)] h-10 px-3 text-sm text-themed"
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

// Flat editorial tooltip — solid surface + 1px border, no glass blur.
export const chartTooltipStyle = {
  background: "var(--surface)",
  border: "1px solid var(--input-border)",
  borderRadius: "0.5rem",
  color: "var(--foreground)",
  fontSize: "12px",
};
