"use client";

import { useState, useEffect, useId, type ReactNode } from "react";
import { Card } from "@/components/shadcn/card";
import type { PlanTier } from "@/lib/plan-tiers";

// ─── Types (shared across admin tabs) ───────────────────────────────────────

export interface AdminStats {
  users: {
    total: number;
    /**
     * Head count per tier, keyed by the canonical `PlanTier` union.
     *
     * ⛳ REPLACED THE SCALAR `free` / `pro` / `admin` COUNTS (2026-09-10).
     * There was no LITE count anywhere in the route, so Ripple V2's entry paid
     * tier was invisible on the panel and the user cards stopped summing to
     * `total` by exactly the number of Lite subscribers. This record is built
     * from a `groupBy` seeded with every tier, so it is total by construction
     * and an empty tier still renders a 0 rather than disappearing.
     */
    byPlan: Record<PlanTier, number>;
    /** On a SOLD tier (LITE/PRO/MAX) WITH a subscription id — genuinely committed. */
    paying: number;
    /**
     * On a sold tier with NO subscription id — trials and cleared comps.
     * ⛳ RENAMED FROM `nonPayingMax`: the query was always `PRO, MAX`, so
     * non-paying PRO rows were counted and then labelled MAX on the card.
     */
    nonPayingPaidTier: number;
    active7d: number;
    newToday: number;
    newThisWeek: number;
    newThisMonth: number;
    signupTrend: { date: string; count: number }[];
    /**
     * Trial → paid, own card only. Leaves out Catalyst cover, org-paid
     * seats, and admin-comped plans. Optional so an old cached payload
     * still renders.
     */
    trialConversion?: {
      started: number;
      converted: number;
      ratePercent: number;
      stillTrial: number;
      notConverted: number;
      excludedCatalyst: number;
      excludedOrgPaid: number;
      excludedManual: number;
    };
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
      planDisplay: string;
      adminRole: string; // "USER" | "ADMIN" — separate from plan
      emailOnOpsAlerts: boolean;
      onboardingCompleted: boolean;
      postCount: number;
      trialUser: boolean;
      /**
       * Free trial edits left, or null when there is no live trial (or the
       * caller may not read the rows). See `mapUserRow` in
       * app/api/admin/route.ts.
       */
      trialEditsRemaining: number | null;
      trialEndsAt: string | null;
      /** Row holds a real Stripe `sub_` — paid-tier writes 409 (never the id itself). */
      hasRealSubscription: boolean;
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
      planDisplay: string;
      adminRole: string;
      emailOnOpsAlerts: boolean;
      onboardingCompleted: boolean;
      postCount: number;
      trialUser: boolean;
      /** See `topUsers.trialEditsRemaining` — THE TWO SHAPES MOVE TOGETHER. */
      trialEditsRemaining: number | null;
      trialEndsAt: string | null;
      /** See `topUsers.hasRealSubscription`. */
      hasRealSubscription: boolean;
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
    /** Subscribers inside `mrr` priced at the PRE-V2 LEGACY plan price
     *  (lib/pricing-legacy.ts) rather than at a V2 list price that is not
     *  live yet. Optional so a stale/cached response renders without them. */
    mrrLegacySubscribers?: number;
    /** Dollars of `mrr` those legacy subscribers contribute. */
    mrrLegacyAmount?: number;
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
  // Edited videos a month included in each editing plan. null = unlimited,
  // 0 = editing paused (SiteSettings.pro/maxMonthlyEditLimit).
  proMonthlyEditLimit: number | null;
  maxMonthlyEditLimit: number | null;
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
  // Discord trending-drops PLATFORM kill switch (SiteSettings.trendingDropsEnabled,
  // U6 of tmp/PLAN-discord-trending-drops.md). Default OFF, fail-closed on an
  // absent row — the OPPOSITE posture from the PayPal switch above: skipping one
  // trending-video drop costs nothing, so the safe direction is closed. See
  // lib/site-settings.ts's getTrendingDropsEnabled.
  trendingDropsEnabled: boolean;
  // MCP connector rollout + kill switch (SiteSettings.mcpConnectorMode,
  // docs/plans/mcp-connector-spec.md C15). OFF | ADMIN | ALL; absent = OFF.
  mcpConnectorMode?: "OFF" | "ADMIN" | "ALL";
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
  // Creator PARTNER ONBOARDING CALL booking link (owner 2026-08-08) — a
  // SIBLING of brandCalendlyUrl, not the same meeting: that one books a brand
  // demo, this one books the call where a Ripple partner attaches a PRO/MAX
  // creator's social accounts. Seeded (never null in practice) because an
  // empty value makes the onboarding gate skip itself entirely.
  partnerCallBookingUrl: string | null;
}

export interface InspirationStats {
  stats: {
    totalCreators: number;
    totalVideos: number;
    recentlyScraped: number;
    withErrors: number;
    igCreators: number;
    ttCreators: number;
    ytCreators: number;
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
    stripe: {
      /**
       * EVERY active Stripe subscription, not only PRO — the list call filters
       * on `status`, never on tier. The card's caption says so now.
       */
      proUsers: number;
      estimatedRevenue: number;
      /** Stripe said `has_more`: the two figures above are a FLOOR, not a total. */
      truncated?: boolean;
      error?: string;
    };
    database: {
      totalRows: number;
      breakdown: { users: number; posts: number; videos: number; campaigns: number; connectedAccounts: number };
      estimatedTier: string;
      estimatedCost: number;
    };
    redis: { queuedJobs: number; estimatedCost: number };
    email: { usersWithFailedPosts: number; estimatedCost: number };
  };
  apiCalls: { instagram: number; tiktok: number; facebook?: number; snapchat?: number; youtube?: number; total: number };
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
 * StatCard — the metric tile every admin tab opens with.
 *
 * RIPPLE x LINEAR redesign: the number was set at 28px in the MONO face.
 * Spec §3 keeps mono for IDs, shortcuts and technical metadata, and the type
 * scale has no 28px rung, so the figure now reads at the 24px heading role in
 * Inter with tabular lining numerals (`.nums`) — still a data sheet, but in
 * the same voice as the rest of the product. Padding drops 20 -> 16 and the
 * gaps tighten, which is what "compact everywhere" means for a tile that
 * appears eight-across.
 *
 * `color` still only ever tints the ICON, and only for a real status
 * (red / amber / green). It is never a decorative per-card accent, so a grid
 * of these stays one quiet row.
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
  // A status tint on a ZERO is a false alarm: "Open Critical 0" rendered a red
  // glyph, so the strip read as five live problems on a healthy platform.
  // Colour is earned by a non-zero count; everything else is neutral ink.
  const live = typeof value === "number" ? value > 0 : Boolean(value);
  const iconTone = (live && STATUS_ICON[color]) || "text-themed-dim";
  return (
    <Card className="flex flex-col gap-3 p-4">
      <div className="flex items-center justify-between gap-2">
        <span className="text-micro uppercase text-themed-muted">{label}</span>
        <Icon className={`h-3.5 w-3.5 shrink-0 ${iconTone}`} aria-hidden />
      </div>
      <p className="nums text-heading-3 leading-none text-themed">
        {value}
        {suffix && (
          <span className="text-caption ml-1.5 text-themed-muted">{suffix}</span>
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
      <label className="text-label mb-1.5 block text-themed-muted">{label}</label>
      <input
        type="number"
        value={value}
        onChange={(e) => {
          const n = parseInt(e.target.value, 10);
          if (!isNaN(n)) onChange(n);
        }}
        className="glass-input text-control h-9 w-full px-3 focus:outline-none"
        min={0}
      />
    </div>
  );
}

// ─── Setting Nullable Number Field ──────────────────────────────────────────

// Number input where empty means null ("Unlimited") and 0 is a real value.
export function SettingNullableField({
  label,
  value,
  onChange,
  placeholder = "Unlimited",
}: {
  label: string;
  value: number | null;
  onChange: (v: number | null) => void;
  placeholder?: string;
}) {
  const id = useId();
  return (
    <div>
      <label htmlFor={id} className="text-label mb-1.5 block text-themed-muted">{label}</label>
      <input
        id={id}
        type="number"
        value={value ?? ""}
        placeholder={placeholder}
        onChange={(e) => {
          if (e.target.value === "") return onChange(null);
          const n = parseInt(e.target.value, 10);
          if (!isNaN(n)) onChange(n);
        }}
        className="glass-input text-control h-9 w-full px-3 focus:outline-none"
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
      <label className="text-label mb-1.5 block text-themed-muted">{label}</label>
      <input
        type="text"
        value={value}
        placeholder={placeholder}
        onChange={(e) => onChange(e.target.value)}
        className="glass-input text-control h-9 w-full px-3 focus:outline-none"
      />
    </div>
  );
}

// ─── Debug Context Pill ─────────────────────────────────────────────────────

/**
 * `value` is a ReactNode, not a string: the Plan pill inside the Debug archive
 * renders `AdminPlanBadge` so that a tier looks the same everywhere in the
 * panel. Every other caller passes a string and is unchanged.
 */
export function DebugContextPill({ label, value }: { label: string; value: ReactNode }) {
  return (
    <div className="rounded-md border border-themed bg-[var(--surface-secondary)] px-2.5 py-1.5">
      <span className="text-micro block uppercase text-themed-dim">{label}</span>
      <span className="text-label block truncate text-themed">{value}</span>
    </div>
  );
}

// ─── Recharts tooltip style ─────────────────────────────────────────────────

// Flat editorial tooltip — solid surface + 1px border, no glass blur.
export const chartTooltipStyle = {
  background: "var(--surface-secondary)",
  border: "1px solid var(--glass-border)",
  borderRadius: "var(--radius-control)",
  boxShadow: "var(--shadow-overlay)",
  color: "var(--foreground)",
  fontSize: "12px",
};
