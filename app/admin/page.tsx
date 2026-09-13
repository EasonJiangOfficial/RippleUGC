"use client";

import { useState, useEffect, useCallback } from "react";
import Link from "next/link";
import { useSession } from "next-auth/react";
import { AnimatePresence } from "framer-motion";
import { RippleLoader } from "@/components/shadcn/ripple-loader";
import {
  Users,
  Settings,
  Shield,
  BarChart3,
  DollarSign,
  Sparkles,
  LayoutTemplate,
  AlertOctagon,
  Megaphone,
  Link2,
  GraduationCap,
  Map as MapIcon,
  Route as RouteIcon,
  FolderOpen,
  PhoneCall,
  Gift,
  FileText,
  Film,
} from "lucide-react";
import type {
  AdminStats,
  SiteSettingsData,
  UsageData,
} from "./components/AdminUI";
import AdminStatsTab from "./components/AdminStatsTab";
import AdminManageTab from "./components/AdminManageTab";
import AdminCampaignsTab from "./components/AdminCampaignsTab";
import AdminSettingsTab from "./components/AdminSettingsTab";
import AdminPayoutTreasuryCard from "./components/AdminPayoutTreasuryCard";
import AdminReferralsTab from "./components/AdminReferralsTab";
import AdminCostsTab from "./components/AdminCostsTab";
import AdminInvoicesTab from "./components/AdminInvoicesTab";
import AdminInspirationTab from "./components/AdminInspirationTab";
import AdminPortfolioBuilderTab from "./components/AdminPortfolioBuilderTab";
import AdminSystemHealthTab from "./components/AdminSystemHealthTab";
import AdminEditJobQueue from "./components/AdminEditJobQueue";
import AdminBoostedAccountsTab from "./components/AdminBoostedAccountsTab";
import AdminPartnerCallsTab from "./components/AdminPartnerCallsTab";
import { AdminAdminsTab } from "./components/AdminAdminsTab";
import {
  ADMIN_SURFACES,
  ADMIN_SURFACE_IDS,
  sanitizeGrants,
  scopedAdminTabs,
  type AdminGrant,
} from "@/lib/admin/surfaces";
import AdminEditorsTab from "./components/AdminEditorsTab";
import AdminEditorCourseTab from "./components/AdminEditorCourseTab";
import AdminEditorRoadmapTab from "./components/AdminEditorRoadmapTab";
import AdminCreatorRoadmapTab from "./components/AdminCreatorRoadmapTab";
import AdminEditorResourcesTab from "./components/AdminEditorResourcesTab";
import { PORTFOLIO_BUILDER_ENABLED } from "@/lib/portfolio/builder-enabled";
import { AdminNav, type AdminNavItem } from "./components/AdminNav";
import { useAdminTab } from "@/lib/hooks/useAdminTab";
import {
  readAdminApiResponse,
  describeAdminApiError,
} from "@/lib/admin/api-fetch";

// ─── Page ────────────────────────────────────────────────────────────────────

export default function AdminPage() {
  const { data: sessionData, status: sessionStatus } = useSession();
  const currentUserId = (sessionData?.user as { id?: string } | undefined)?.id ?? null;
  // ── SCOPED ADMINS (owner 2026-08-26) ────────────────────────────────────
  // A partner account is not a full admin and must not be shown forty tabs it
  // would only get a 403 from. VISIBILITY ONLY: every route behind every tab
  // re-checks with `requireAdmin(...)`, so this is usability, not security.
  const sessionAdminRole =
    (sessionData?.user as { adminRole?: string } | undefined)?.adminRole ?? null;
  const isFullAdmin = sessionAdminRole === "ADMIN";
  const rawGrants = (
    sessionData?.user as { adminCapabilities?: unknown } | undefined
  )?.adminCapabilities;
  const grants = sanitizeGrants(rawGrants);
  const allowedTabs = isFullAdmin ? null : scopedAdminTabs(rawGrants);
  /**
   * ── THE PASSWORD GATE IS GONE (owner 2026-08-27) ─────────────────────────
   * It made the whole scoped-admin feature unreachable. `authenticated` only
   * ever became true from a 200 on `GET /api/admin` (full admin only) or from
   * `POST /api/admin` — an endpoint that was DELETED and is a permanent 405.
   * So a partner passed middleware, landed here, and sat at "Invalid password"
   * forever while every line of the scoped-tab code below was dead.
   *
   * Access is now read off the session: full admin, or at least one grant.
   * This is VISIBILITY ONLY — middleware already redirected anyone else, and
   * every route re-checks with `requireAdmin(...)` against the row.
   */
  const canSeeAdmin = isFullAdmin || grants.length > 0;
  const can = (g: AdminGrant): boolean => isFullAdmin || grants.includes(g);

  const [stats, setStats] = useState<AdminStats | null>(null);
  const [settings, setSettings] = useState<SiteSettingsData | null>(null);
  const [settingsForm, setSettingsForm] = useState<SiteSettingsData | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveSuccess, setSaveSuccess] = useState(false);
  // Settings the server refused to write for this admin (see handleSaveSettings).
  const [droppedSettings, setDroppedSettings] = useState<string[]>([]);
  // Active tab is sourced from the URL (`?tab=<slug>`) so refreshes don't
  // bounce the user back to Stats. The hook owns the allowlist + history
  // strategy (router.replace, not push) — see lib/hooks/useAdminTab.ts.
  const [activeTab, setActiveTab] = useAdminTab();
  // A scoped admin's default tab is the first one they can actually use.
  // Without this they land on Stats and watch it 403 forever.
  const effectiveTab =
    allowedTabs && !allowedTabs.includes(activeTab)
      ? ((allowedTabs[0] as typeof activeTab | undefined) ?? activeTab)
      : activeTab;

  // Usage tracker
  const [usageData, setUsageData] = useState<UsageData | null>(null);
  const [usageRange, setUsageRange] = useState<"7" | "30" | "90">("30");
  const [usageLoading, setUsageLoading] = useState(false);

  // Delete confirmations
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [togglingPlanId, setTogglingPlanId] = useState<string | null>(null);
  const [togglingAdminRoleId, setTogglingAdminRoleId] = useState<string | null>(null);
  const [togglingOpsAlertsId, setTogglingOpsAlertsId] = useState<string | null>(null);

  // Admin "Log in as" (full act-as impersonation)
  const [loginAsId, setLoginAsId] = useState<string | null>(null);

  // Creator list for management
  const [creatorList, setCreatorList] = useState<{ id: string; email: string; name: string | null; plan: string; onboardingCompleted: boolean; role: string; createdAt: string; postCount: number }[]>([]);
  const [togglingOnboardingId, setTogglingOnboardingId] = useState<string | null>(null);




  // System Health alert counts — fed into the AdminNav badge so the
  // "System Health" tab surfaces the open-alert count. Polled every 30 s
  // when the admin page is mounted.
  const [systemAlertCounts, setSystemAlertCounts] = useState<{
    info: number;
    warn: number;
    error: number;
    critical: number;
    /** Open WARNs that are no longer transient — see lib/alerts/persistent-warn.ts. */
    persistentWarn?: number;
    total: number;
  } | null>(null);

  useEffect(() => {
    let cancelled = false;
    const tick = async (): Promise<void> => {
      // Skip while the tab is hidden (codex MEDIUM #12) — admin doesn't
      // need a count refresh on a backgrounded tab, and it cuts the
      // admin-only endpoint's idle load. Refresh once on visibility return
      // via the visibilitychange handler below.
      if (
        typeof document !== "undefined" &&
        document.visibilityState === "hidden"
      ) {
        return;
      }
      try {
        const res = await fetch("/api/admin/alerts/count");
        if (!res.ok) return;
        const json = (await res.json()) as {
          info: number;
          warn: number;
          error: number;
          critical: number;
          persistentWarn?: number;
          total: number;
        };
        if (!cancelled) setSystemAlertCounts(json);
      } catch {
        // Best-effort polling — ignore transient errors.
      }
    };
    void tick();
    const iv = window.setInterval(tick, 30_000);
    const onVisible = (): void => {
      if (document.visibilityState === "visible") void tick();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      cancelled = true;
      window.clearInterval(iv);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, []);

  // ─── Load usage data ───────────────────────────────────────────────────────

  const loadUsageData = useCallback(async (range?: string) => {
    setUsageLoading(true);
    try {
      const r = range ?? usageRange;
      const res = await fetch(`/api/admin/usage?range=${r}`);
      if (res.ok) {
        const data = await res.json();
        setUsageData(data);
      }
    } catch {
      // ignore
    } finally {
      setUsageLoading(false);
    }
  }, [usageRange]);

  // ─── Try loading stats on mount (checks if cookie is valid) ──────────────

  const loadStats = useCallback(async () => {
    try {
      const res = await fetch("/api/admin");
      if (res.ok) {
        const data = await res.json();
        setStats(data);
      }
      // A scoped admin without `page:stats` gets a 403 here and that is
      // correct — they simply have no stats. It is not an auth failure.
    } catch {
      // ignore
    }
  }, []);

  const loadSettings = useCallback(async () => {
    try {
      const res = await fetch("/api/admin/settings");
      if (res.ok) {
        const data = await res.json();
        setSettings(data);
        setSettingsForm(data);
      }
    } catch {
      // ignore
    }
  }, []);

  // Each loader is gated on the grant its route actually asks for, so a scoped
  // admin fires no 403-ing requests on mount.
  const canStats = can("page:stats");
  const canSettings = can("page:settings") || can("page:creator-roadmap");
  const canManage = can("page:manage");

  // `GET /api/admin` is `requireAdminAny(["page:stats", "page:manage"])`: the
  // Manage tab's brand and creator lists ride in the same response as the Stats
  // tiles (the money fields inside it are gated on `page:stats` server-side).
  // Gating the fetch on `page:stats` alone left a Support admin's Manage tab
  // permanently empty — it never asked for its own data.
  const canLoadStats = canStats || canManage;

  useEffect(() => {
    if (canLoadStats) loadStats();
  }, [canLoadStats, loadStats]);

  useEffect(() => {
    if (canSettings) loadSettings();
  }, [canSettings, loadSettings]);

  useEffect(() => {
    if (canStats) loadUsageData();
  }, [canStats, loadUsageData]);

  // Reload usage when range changes
  useEffect(() => {
    if (canStats) loadUsageData(usageRange);
  }, [usageRange, canStats, loadUsageData]);

  // ─── Settings save ─────────────────────────────────────────────────────────

  const handleSaveSettings = async () => {
    if (!settingsForm) return;
    setSaving(true);
    setSaveSuccess(false);

    try {
      const res = await fetch("/api/admin/settings", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(settingsForm),
      });

      if (res.ok) {
        const data = await res.json();
        setSettings(data);
        setSettingsForm(data);
        /**
         * The server STRIPS the settings this admin may not write rather than
         * refusing the whole form (the Save button PATCHes every field). Say so
         * out loud — a silent partial save is how an operator ends up believing
         * a payout rail is off when it is not.
         */
        const dropped = Array.isArray((data as { droppedKeys?: unknown }).droppedKeys)
          ? ((data as { droppedKeys: string[] }).droppedKeys)
          : [];
        setDroppedSettings(dropped);
        setSaveSuccess(true);
        setTimeout(() => setSaveSuccess(false), 3000);
      }
    } catch {
      // ignore
    } finally {
      setSaving(false);
    }
  };

  // Per-creator sync/delete moved to the consolidated "All creators" hub on
  // /inspiration (components/inspiration/AllCreatorsSection.tsx), which owns
  // its own request state. The handlers and their busy-id state are gone from
  // here rather than left dangling.


  // ─── Create brand (callback for ManageTab) ────────────────────────────────

  const handleCreateBrand = async (form: {
    email: string;
    password: string;
    brandName: string;
    brandWebsite: string;
    brandLogo: string;
    primaryColor: string;
    secondaryColor: string;
    orgType: "BRAND" | "COMMUNITY";
  }): Promise<{ success: boolean; error?: string; brandName?: string }> => {
    try {
      const res = await fetch("/api/admin/brands", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email: form.email,
          password: form.password,
          brandName: form.brandName,
          brandWebsite: form.brandWebsite || undefined,
          brandLogo: form.brandLogo || undefined,
          brandColors: { primary: form.primaryColor, secondary: form.secondaryColor },
          orgType: form.orgType,
        }),
      });
      const data = await res.json();
      if (!res.ok) return { success: false, error: data.error ?? "Failed to create brand" };
      return { success: true, brandName: data.brandName };
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : "Failed to create brand";
      return { success: false, error: msg };
    }
  };

  // ─── Delete brand ─────────────────────────────────────────────────────────

  const handleDeleteBrand = async (id: string) => {
    if (!confirm("Delete this brand and all their data? This cannot be undone.")) return;
    setDeletingId(id);
    try {
      const res = await fetch(`/api/admin/brands?id=${id}`, { method: "DELETE" });
      if (!res.ok) {
        const data = await res.json();
        alert(data.error ?? "Failed to delete brand");
        return;
      }
      loadStats();
    } finally {
      setDeletingId(null);
    }
  };

  // ─── Toggle plan ──────────────────────────────────────────────────────────

  /**
   * ═══ SET A PLAN — EXPLICITLY, AND WITH A CONFIRMATION ══════════════════
   *
   * This was `handleTogglePlan`, and it CYCLED: one click advanced the badge
   * through a hard-coded `{FREE:"PRO",PRO:"MAX",MAX:"ADMIN",ADMIN:"FREE"}`.
   * Three things were wrong with that and all three are gone:
   *
   *  · LITE was not in the map, so no control in the entire panel could put a
   *    user on Ripple V2's entry paid tier — the API has accepted it the whole
   *    time (the PATCH zod enum lists it).
   *  · Reaching a tier meant transiting the ones before it. MAX → LITE was
   *    four clicks, and each click is a live billing write that stamps the
   *    `admin-override` sentinel over `stripeSubscriptionId`.
   *  · There was NO confirm() on any of it, while every sibling handler in
   *    this same file confirms: self-demote, delete brand, restore trial,
   *    verify email. The one control that moves money was the one that asked
   *    nothing.
   *
   * The badge is a selector now (`AdminPlanControl`), so the caller states the
   * DESTINATION and there is no cycle order left to keep in sync.
   */
  const handleSetPlan = async (
    userId: string,
    currentPlan: string,
    newPlan: string,
    userLabel: string,
  ) => {
    if (newPlan === currentPlan) return;

    /**
     * ⛔ → FREE IS THE ONE THAT SPENDS MONEY, SO IT IS TYPED, NOT CLICKED.
     * It cancels the Stripe subscription IMMEDIATELY and `prorate: false`
     * (lib/plan.ts), and it is irreversible from this panel. A confirm() is
     * one keystroke away from a mis-click on a list of 500 rows; typing the
     * word is not. The server independently requires `confirmCancellation`
     * (app/api/admin/route.ts), so this prompt is the operator's warning, not
     * the security boundary.
     */
    if (newPlan === "FREE") {
      const typed = prompt(
        `Set ${userLabel} to FREE?\n\n` +
          `This CANCELS their Stripe subscription IMMEDIATELY and WITHOUT ` +
          `PRORATION (they are not refunded for the rest of the period), and ` +
          `clears their billing record and their trial.\n\n` +
          `Type CANCEL to confirm:`,
      );
      if (typed?.trim() !== "CANCEL") return;
    } else if (
      !confirm(
        `Move ${userLabel} from ${currentPlan} to ${newPlan}?\n\n` +
          `This is a billing tier change and takes effect immediately.`,
      )
    ) {
      return;
    }

    setTogglingPlanId(userId);
    try {
      const res = await fetch("/api/admin", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          userId,
          plan: newPlan,
          ...(newPlan === "FREE" ? { confirmCancellation: true } : {}),
        }),
      });
      if (!res.ok) {
        const data = await res.json();
        alert(data.error ?? "Failed to update plan");
        return;
      }
      setCreatorList((prev) =>
        prev.map((u) => (u.id === userId ? { ...u, plan: newPlan } : u))
      );
      loadStats();
    } finally {
      setTogglingPlanId(null);
    }
  };

  // Flip a user's adminRole between USER and ADMIN. Separate from plan —
  // adminRole controls /admin access AND the posting-gate bypass in
  // canPostForUser(). Lets us downgrade/promote without DB tooling.
  const handleToggleAdminRole = async (userId: string, currentRole: string) => {
    const nextRole = currentRole === "ADMIN" ? "USER" : "ADMIN";
    const isSelfDemote =
      userId === currentUserId && nextRole === "USER";
    if (
      isSelfDemote &&
      !confirm(
        "You're demoting your OWN account from ADMIN to USER. After this you'll lose access to the admin dashboard until you flip your role back via the database or the seed-reviewer script. Continue?",
      )
    ) {
      return;
    }
    setTogglingAdminRoleId(userId);
    try {
      const res = await fetch("/api/admin", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ userId, adminRole: nextRole }),
      });
      if (!res.ok) {
        const data = await res.json();
        alert(data.error ?? "Failed to update admin role");
        return;
      }
      setCreatorList((prev) =>
        prev.map((u) => (u.id === userId ? { ...u, adminRole: nextRole } : u))
      );
      loadStats();
    } finally {
      setTogglingAdminRoleId(null);
    }
  };

  const handleSetTrialDays = async (userId: string, days: number) => {
    try {
      const res = await fetch("/api/admin", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ userId, trialDays: days }),
      });
      if (!res.ok) {
        const data = await res.json();
        alert(data.error ?? "Failed to update trial");
        return;
      }
      loadStats();
    } catch {
      alert("Failed to update trial");
    }
  };


  const handleToggleOpsAlerts = async (userId: string, enabled: boolean) => {
    setTogglingOpsAlertsId(userId);
    try {
      const res = await fetch("/api/admin", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ userId, emailOnOpsAlerts: enabled }),
      });
      if (!res.ok) {
        const data = await res.json();
        alert(data.error ?? "Failed to update ops alert preference");
        return;
      }
      setStats((prev) =>
        prev
          ? {
              ...prev,
              posts: {
                ...prev.posts,
                allUsers: prev.posts.allUsers.map((u) =>
                  u.id === userId ? { ...u, emailOnOpsAlerts: enabled } : u,
                ),
                topUsers: prev.posts.topUsers.map((u) =>
                  u.id === userId ? { ...u, emailOnOpsAlerts: enabled } : u,
                ),
              },
            }
          : prev,
      );
    } finally {
      setTogglingOpsAlertsId(null);
    }
  };

  const handleToggleOnboarding = async (userId: string, currentValue: boolean) => {
    const newValue = !currentValue;
    setTogglingOnboardingId(userId);
    try {
      const res = await fetch("/api/admin", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ userId, onboardingCompleted: newValue }),
      });
      if (!res.ok) {
        const data = await res.json();
        alert(data.error ?? "Failed to update onboarding status");
        return;
      }
      setCreatorList((prev) =>
        prev.map((u) => (u.id === userId ? { ...u, onboardingCompleted: newValue } : u))
      );
      loadStats();
    } finally {
      setTogglingOnboardingId(null);
    }
  };

  // ─── Log in as (full act-as impersonation) ───────────────────────────────

  const handleLoginAs = async (id: string) => {
    if (loginAsId) return;
    setLoginAsId(id);
    try {
      const res = await fetch("/api/admin/impersonate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ userId: id }),
      });
      const data = await readAdminApiResponse<{ redirect?: string }>(res);
      // Full navigation so the freshly set httpOnly cookie is read by the
      // server and the app renders as the target from the first paint.
      window.location.assign(data?.redirect ?? "/dashboard");
    } catch (err) {
      alert(describeAdminApiError(err));
      setLoginAsId(null);
    }
  };

  const handleDeleteUser = async (id: string) => {
    if (!confirm("Delete this user and all their data? This cannot be undone.")) return;
    setDeletingId(id);
    try {
      const res = await fetch(`/api/admin/users?id=${id}`, { method: "DELETE" });
      if (!res.ok) {
        const data = await res.json();
        alert(data.error ?? "Failed to delete user");
        return;
      }
      loadStats();
      setCreatorList((prev) => prev.filter((u) => u.id !== id));
    } finally {
      setDeletingId(null);
    }
  };

  // Undo a false-positive anti-trial-recycle drop: restore the MAX trial and
  // re-point the user's social fingerprints to them (see lib/connected-account).
  const handleRestoreTrial = async (id: string) => {
    if (
      !confirm(
        "Restore this user's MAX trial and re-point their social-account fingerprints to them? Use this to undo a false-positive trial-recycle drop.",
      )
    )
      return;
    try {
      const res = await fetch("/api/admin/users", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ userId: id, action: "restore-trial" }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        alert(data.error ?? "Failed to restore trial");
        return;
      }
      // Only reflect a plan change when the server actually restored the trial
      // (the user was FREE). For any other plan the plan write is skipped, so
      // claiming "trial restored" / flipping the row to MAX would be a lie.
      if (data.trialRestored) {
        setCreatorList((prev) =>
          prev.map((u) => (u.id === id ? { ...u, plan: "MAX" } : u)),
        );
      }
      const fpMsg = `${data.fingerprintsRepointed ?? 0} fingerprint(s) re-pointed.`;
      alert(
        data.trialRestored
          ? `Trial restored. ${fpMsg}`
          : `Plan left unchanged (only a FREE recycle-drop is restored). ${fpMsg}`,
      );
    } catch {
      alert("Failed to restore trial");
    }
  };

  // ─── Load creator list ────────────────────────────────────────────────────

  const loadCreatorList = useCallback(async () => {
    if (!stats) return;
    try {
      const res = await fetch("/api/admin");
      if (res.ok) {
        const data = await res.json();
        setCreatorList(
          data.posts.topUsers.map((u: { id: string; email: string; name: string | null; plan: string; onboardingCompleted: boolean; postCount: number }) => ({
            ...u,
            role: "CREATOR",
            createdAt: "",
          }))
        );
      }
    } catch {
      // ignore
    }
  }, [stats]);

  useEffect(() => {
    if (canManage && effectiveTab === "manage") {
      loadCreatorList();
    }
  }, [canManage, effectiveTab, loadCreatorList]);

  // ─── Access ────────────────────────────────────────────────────────────────

  // Never flash the nav before the session resolves.
  if (sessionStatus === "loading") {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[var(--background)] p-4">
        <RippleLoader label="Loading admin panel" />
      </div>
    );
  }

  // Middleware already redirected anyone who may not be here; this is the
  // client-side belt to that braces.
  if (!canSeeAdmin) return null;

  // ─── Admin dashboard ───────────────────────────────────────────────────────

  // Single source of truth for the admin tab strip. Order is the visible
  // order in the navbar; the slug must match `lib/admin/admin-tabs.ts`.
  const navItems: AdminNavItem[] = [
    { id: "stats", label: "Stats", icon: BarChart3 },
    { id: "manage", label: "Manage", icon: Users },
    { id: "campaigns", label: "UGC Deals", icon: Megaphone },
    { id: "boosted-accounts", label: "Boosted Accounts", icon: Link2 },
    // Beside Boosted Accounts on purpose: a row in the partner-call queue is
    // resolved by attaching an account on that tab.
    { id: "partner-calls", label: "Partner Calls", icon: PhoneCall },
    { id: "admins", label: "Admins", icon: Shield },
    { id: "settings", label: "Settings", icon: Settings },
    { id: "referrals", label: "Referrals", icon: Gift },
    { id: "costs", label: "Costs", icon: DollarSign },
    { id: "invoices", label: "Invoices", icon: FileText },
    { id: "inspiration-content", label: "Inspiration", icon: Sparkles },
    // GATED ON THE KILL SWITCH. The old generated-static-site portfolio
    // builder is retired (lib/portfolio/builder-enabled.ts, owner 2026-08-27),
    // and the middleware 404s every one of its routes — so the tab was a live
    // button leading to a screen where every panel errors. Flip
    // PORTFOLIO_BUILDER_ENABLED back to true and the tab returns with it.
    ...(PORTFOLIO_BUILDER_ENABLED
      ? [{ id: "portfolio-builder" as const, label: "Portfolio Builder", icon: LayoutTemplate }]
      : []),
    // TOMBSTONE (2026-08-14): the `ultra-managed` "Managed Creators" tab was
    // deleted with the Ripple-operated managed-creator program (owner: "VA and
    // editor service should be on brand and community side not ripple side").
    // The VA/editor product itself lives on, org-side: /brand/team/va,
    // /community/team/va and the VA's own /va workspace. Do not re-add a
    // Ripple-run roster tab here.
    { id: "editors", label: "Editors", icon: Film },
    // Ripple's own editor-training course. The learner half is /editor/course.
    { id: "editor-course", label: "Editor Course", icon: GraduationCap },
    {
      id: "editor-roadmap",
      label: "Editor Roadmap",
      icon: MapIcon,
      hint: "Ripple editors",
    },
    {
      id: "creator-roadmap",
      label: "Creator Roadmap",
      icon: RouteIcon,
      hint: "Creator onboarding",
    },
    { id: "editor-resources", label: "Editor Resources", icon: FolderOpen },
    {
      id: "system-health",
      label: "System Health",
      icon: AlertOctagon,
      badge: systemAlertCounts?.total ?? 0,
      // Three rungs, deliberately: RED for an active failure (critical/error),
      // AMBER for a WARN that has stopped being transient (open >= 72 h or
      // >= 50 occurrences — lib/alerts/persistent-warn.ts), MUTED for routine
      // open warnings that clear themselves. Making every WARN red would put
      // the badge permanently in alarm and hide the real ones, which is exactly
      // how SCRAPE_PROVIDER_PAYMENT_REQUIRED got ignored 422 times.
      badgeTone:
        (systemAlertCounts?.critical ?? 0) > 0 || (systemAlertCounts?.error ?? 0) > 0
          ? "danger"
          : (systemAlertCounts?.persistentWarn ?? 0) > 0
            ? "warning"
            : "muted",
    },
    { id: "edit-jobs", label: "Edit jobs", icon: Film },
  ];

  const visibleNavItems = allowedTabs
    ? navItems.filter((item) => allowedTabs.includes(item.id))
    : navItems;

  /**
   * ── SURFACES THAT OWN A PATH AND NO TAB ─────────────────────────────────
   * Escrow is the only one: `ADMIN_SURFACES.escrow` has `tabs: []` and
   * `paths: ["/admin/escrow"]`, so it appears in NO tab strip and was linked
   * from nowhere in the whole app — you reached it by typing the URL.
   *
   * For a scoped admin granted ONLY `page:escrow` that was a dead end, not an
   * inconvenience: `allowedTabs` came back empty, the strip rendered with no
   * buttons, `effectiveTab` fell back to `activeTab` ("stats"), and the body
   * below rendered AdminStatsTab with `stats === null` — a permanent
   * "Loading stats…" for a screen that was never going to load. Nothing had
   * failed; there was simply nothing to click.
   */
  const pathOnlySurfaces = ADMIN_SURFACE_IDS.filter(
    (id) =>
      ADMIN_SURFACES[id].tabs.length === 0 &&
      ADMIN_SURFACES[id].paths.length > 0 &&
      (isFullAdmin || grants.includes(`page:${id}` as AdminGrant)),
  );
  // Every grant this admin holds is a path-only surface, so the strip is empty
  // and `effectiveTab` points at a tab they cannot use. Render the links, not
  // a tab body that can only spin.
  const stripIsEmpty = allowedTabs !== null && visibleNavItems.length === 0;

  const handleSelectTab: (next: typeof activeTab) => void = (next) => {
    setActiveTab(next);
  };

  return (
    <div className="min-h-screen bg-[var(--background)] px-4 py-6 sm:px-6 lg:px-8">
      <div className="mx-auto max-w-7xl space-y-6">
        {/* Header — stacks on narrow viewports, splits on wide. */}
        <div className="space-y-4 lg:flex lg:items-start lg:justify-between lg:gap-6 lg:space-y-0">
          <div className="min-w-0">
            <p className="text-micro flex items-center gap-1.5 uppercase text-themed-dim">
              <Shield className="h-3.5 w-3.5 shrink-0" aria-hidden />
              Platform
            </p>
            <h1 className="text-heading-2 mt-1.5 text-themed [&_em]:font-medium [&_em]:not-italic">
              <em>Admin</em> Panel
            </h1>
            <p className="text-caption mt-1.5 text-themed-muted">
              Platform overview, site settings, and operations
            </p>
          </div>
          {isFullAdmin && (
            <Link href="/admin/credits/calculator" className="inline-flex min-h-11 items-center text-control text-[var(--link)] hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
              Credit calculator
            </Link>
          )}
        </div>

        {/* Brand-aligned tab strip — single row, edge-faded scroll on narrow
            viewports. Replaces the old `flex-wrap` row that overflowed at
            1024px and produced jagged double-rows at 1280px. */}
        <AdminNav
          items={visibleNavItems}
          activeTab={effectiveTab}
          onSelect={handleSelectTab}
        />

        {pathOnlySurfaces.length > 0 && (
          <div
            className="flex flex-wrap items-center gap-x-4 gap-y-2"
            data-testid="admin-path-only-links"
          >
            <span className="text-caption text-themed-muted">Other pages:</span>
            {pathOnlySurfaces.map((id) => (
              <a
                key={id}
                href={ADMIN_SURFACES[id].paths[0]}
                className="text-caption font-medium text-[var(--color-primary)] hover:underline"
              >
                {ADMIN_SURFACES[id].label}
              </a>
            ))}
          </div>
        )}

        {droppedSettings.length > 0 && (
          <p
            role="status"
            data-testid="admin-settings-dropped"
            className="text-caption rounded-md border border-[color-mix(in_srgb,var(--color-danger)_30%,transparent)] bg-[color-mix(in_srgb,var(--color-danger)_12%,transparent)] px-3 py-2 text-[var(--color-danger)]"
          >
            Saved, but you do not have permission to change:{" "}
            {droppedSettings.join(", ")}. Those settings were left as they were.
          </p>
        )}

        {/* A partner admin sees a short strip and should know why, rather than
            wondering what happened to the other fifteen screens. */}
        {!isFullAdmin && (
          <p className="text-caption text-themed-muted">
            Partner admin: you see the screens you have permission for.
          </p>
        )}

        {stripIsEmpty && (
          <p className="text-caption text-themed-muted" data-testid="admin-no-tabs">
            None of your permissions have a tab.{" "}
            {pathOnlySurfaces.length > 0
              ? "Use the page links above."
              : "Ask a full admin to widen your access."}
          </p>
        )}

        <AnimatePresence mode="wait">
          {stripIsEmpty ? null : effectiveTab === "manage" ? (
            <AdminManageTab
              stats={stats}
              deletingId={deletingId}
              togglingPlanId={togglingPlanId}
              togglingAdminRoleId={togglingAdminRoleId}
              togglingOpsAlertsId={togglingOpsAlertsId}
              togglingOnboardingId={togglingOnboardingId}
              currentUserId={currentUserId}
              loginAsId={loginAsId}
              onLoginAs={handleLoginAs}
              onDeleteBrand={handleDeleteBrand}
              onDeleteUser={handleDeleteUser}
              onRestoreTrial={handleRestoreTrial}
              onSetPlan={handleSetPlan}
              onToggleAdminRole={handleToggleAdminRole}
              onToggleOpsAlerts={handleToggleOpsAlerts}
              onToggleOnboarding={handleToggleOnboarding}
              onSetTrialDays={handleSetTrialDays}
              onCreateBrand={handleCreateBrand}
              onLoadStats={loadStats}
              // The Create cards POST to a `manage.destructive` route.
              canCreateOrg={can("manage.destructive")}
            />
          ) : effectiveTab === "stats" ? (
            <AdminStatsTab
              stats={stats}
              usageData={usageData}
              usageRange={usageRange}
              usageLoading={usageLoading}
              deletingId={deletingId}
              togglingPlanId={togglingPlanId}
              togglingAdminRoleId={togglingAdminRoleId}
              togglingOnboardingId={togglingOnboardingId}
              currentUserId={currentUserId}
              onSetUsageRange={setUsageRange}
              onDeleteBrand={handleDeleteBrand}
              onSetPlan={handleSetPlan}
              onToggleAdminRole={handleToggleAdminRole}
              onToggleOnboarding={handleToggleOnboarding}
            />
          ) : effectiveTab === "campaigns" ? (
            <AdminCampaignsTab />
          ) : effectiveTab === "editors" ? (
            <AdminEditorsTab />
          ) : effectiveTab === "editor-course" ? (
            <AdminEditorCourseTab />
          ) : effectiveTab === "editor-roadmap" ? (
            <AdminEditorRoadmapTab />
          ) : effectiveTab === "creator-roadmap" ? (
            <AdminCreatorRoadmapTab />
          ) : effectiveTab === "editor-resources" ? (
            <AdminEditorResourcesTab />
          ) : effectiveTab === "boosted-accounts" ? (
            <AdminBoostedAccountsTab />
          ) : effectiveTab === "partner-calls" ? (
            <AdminPartnerCallsTab />
          ) : effectiveTab === "admins" ? (
            <AdminAdminsTab />
          ) : effectiveTab === "settings" ? (
            <>
              <AdminSettingsTab
                settingsForm={settingsForm}
                saving={saving}
                saveSuccess={saveSuccess}
                onSetSettingsForm={setSettingsForm}
                onSaveSettings={handleSaveSettings}
              />
              {/* Env-only, read-only status — deliberately its OWN component
                  with its OWN fetch/Verify actions rather than a SettingsGroup
                  batched into the staged settingsForm/Save flow above: it has
                  no field to stage (there is nothing to edit here at all). */}
              <div className="mt-6">
                <AdminPayoutTreasuryCard />
              </div>
            </>
          ) : effectiveTab === "referrals" ? (
            <AdminReferralsTab />
          ) : effectiveTab === "costs" ? (
            <AdminCostsTab />
          ) : effectiveTab === "invoices" ? (
            <AdminInvoicesTab />
          ) : effectiveTab === "inspiration-content" ? (
            <AdminInspirationTab />
          ) : effectiveTab === "portfolio-builder" ? (
            <AdminPortfolioBuilderTab />
          ) : effectiveTab === "system-health" ? (
            <AdminSystemHealthTab />
          ) : effectiveTab === "edit-jobs" ? (
            <AdminEditJobQueue />
          ) : null}
        </AnimatePresence>
      </div>
    </div>
  );
}
