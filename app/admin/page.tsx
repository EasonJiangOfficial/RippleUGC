"use client";

import { useState, useEffect, useCallback } from "react";
import { useSession } from "next-auth/react";
import { motion, AnimatePresence } from "framer-motion";
import {
  Lock,
  Users,
  Settings,
  Shield,
  BarChart3,
  DollarSign,
  Sparkles,
  LayoutTemplate,
  AlertOctagon,
  Megaphone,
  Gift,
  Crown,
  FileText,
} from "lucide-react";
import type {
  AdminStats,
  SiteSettingsData,
  InspirationStats,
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
import AdminUltraTab from "./components/AdminUltraTab";
import { AdminNav, type AdminNavItem } from "./components/AdminNav";
import { useAdminTab } from "@/lib/hooks/useAdminTab";
import {
  readAdminApiResponse,
  describeAdminApiError,
} from "@/lib/admin/api-fetch";

// ─── Page ────────────────────────────────────────────────────────────────────

export default function AdminPage() {
  const { data: sessionData } = useSession();
  const currentUserId = (sessionData?.user as { id?: string } | undefined)?.id ?? null;
  const [authenticated, setAuthenticated] = useState(false);
  const [password, setPassword] = useState("");
  const [authError, setAuthError] = useState("");
  const [authLoading, setAuthLoading] = useState(false);

  const [stats, setStats] = useState<AdminStats | null>(null);
  const [settings, setSettings] = useState<SiteSettingsData | null>(null);
  const [settingsForm, setSettingsForm] = useState<SiteSettingsData | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveSuccess, setSaveSuccess] = useState(false);
  // Active tab is sourced from the URL (`?tab=<slug>`) so refreshes don't
  // bounce the user back to Stats. The hook owns the allowlist + history
  // strategy (router.replace, not push) — see lib/hooks/useAdminTab.ts.
  const [activeTab, setActiveTab] = useAdminTab();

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

  // Inspiration
  const [inspirationStats, setInspirationStats] = useState<InspirationStats | null>(null);
  const [refreshingCreators, setRefreshingCreators] = useState(false);
  const [refreshResult, setRefreshResult] = useState<string | null>(null);

  // Add/sync/delete creators
  const [addCreatorPlatform, setAddCreatorPlatform] = useState<"INSTAGRAM" | "TIKTOK">("INSTAGRAM");
  const [addCreatorUsername, setAddCreatorUsername] = useState("");
  const [addingCreator, setAddingCreator] = useState(false);
  const [syncingCreatorId, setSyncingCreatorId] = useState<string | null>(null);
  const [deletingCreatorId, setDeletingCreatorId] = useState<string | null>(null);


  // System Health alert counts — fed into the AdminNav badge so the
  // "System Health" tab surfaces the open-alert count. Polled every 30 s
  // when the admin page is mounted.
  const [systemAlertCounts, setSystemAlertCounts] = useState<{
    info: number;
    warn: number;
    error: number;
    critical: number;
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
        setAuthenticated(true);
      }
    } catch {
      // Not authenticated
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

  useEffect(() => {
    loadStats();
  }, [loadStats]);

  const loadInspirationStats = useCallback(async () => {
    try {
      const res = await fetch("/api/admin/inspiration");
      if (res.ok) {
        const data = await res.json();
        setInspirationStats(data);
      }
    } catch {
      // ignore
    }
  }, []);


  useEffect(() => {
    if (authenticated) {
      loadSettings();
      loadInspirationStats();
      loadUsageData();
    }
  }, [authenticated, loadSettings, loadInspirationStats, loadUsageData]);

  // Reload usage when range changes
  useEffect(() => {
    if (authenticated) {
      loadUsageData(usageRange);
    }
  }, [usageRange, authenticated, loadUsageData]);

  // ─── Login handler ─────────────────────────────────────────────────────────

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setAuthError("");
    setAuthLoading(true);

    try {
      const res = await fetch("/api/admin", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ password }),
      });

      if (!res.ok) {
        setAuthError("Invalid password");
        return;
      }

      setAuthenticated(true);
      setPassword("");
      loadStats();
    } catch {
      setAuthError("Connection error");
    } finally {
      setAuthLoading(false);
    }
  };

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
        setSaveSuccess(true);
        setTimeout(() => setSaveSuccess(false), 3000);
      }
    } catch {
      // ignore
    } finally {
      setSaving(false);
    }
  };

  // ─── Bulk refresh creators ─────────────────────────────────────────────────

  const handleBulkRefresh = async () => {
    setRefreshingCreators(true);
    setRefreshResult(null);
    try {
      const res = await fetch("/api/admin/inspiration", { method: "POST" });
      const data = await readAdminApiResponse<{ message?: string }>(res);
      setRefreshResult(data?.message ?? "Refresh queued");
      loadInspirationStats();
    } catch (err) {
      // Previously this catch swallowed all errors (including TypeErrors
      // from reading missing response fields) and labelled them "network
      // error". Now we surface the real backend message — see
      // lib/admin/api-fetch.ts.
      setRefreshResult(`Refresh failed: ${describeAdminApiError(err)}`);
    } finally {
      setRefreshingCreators(false);
      setTimeout(() => setRefreshResult(null), 8000);
    }
  };

  // ─── Add creator ───────────────────────────────────────────────────────────

  const handleAddCreator = async () => {
    const trimmed = addCreatorUsername.toLowerCase().trim().replace(/^@/, "");
    if (!trimmed) return;

    setAddingCreator(true);
    setRefreshResult(null);
    try {
      const res = await fetch("/api/admin/inspiration", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ platform: addCreatorPlatform, username: trimmed }),
      });
      // The PUT endpoint enqueues an async scrape job (IG/TikTok) — it does
      // NOT scrape synchronously. Old copy said "X videos scraped" which was
      // misleading because the count reflected pre-existing videos, not work
      // the click had just performed.
      const data = await readAdminApiResponse<{
        creator?: { username?: string; platform?: string };
        queued?: boolean;
        note?: string;
      }>(res);
      const cr = data?.creator;
      const handle = cr?.username ?? trimmed;
      const platform = cr?.platform ?? addCreatorPlatform;
      const note = data?.note ? ` Note: ${data.note}` : "";
      setRefreshResult(
        data?.queued
          ? `Queued scrape for @${handle} (${platform}). Videos will appear in a couple of minutes.${note}`
          : `Saved @${handle} (${platform}).${note}`,
      );
      setAddCreatorUsername("");
      loadInspirationStats();
    } catch (err) {
      setRefreshResult(`Failed to add creator: ${describeAdminApiError(err)}`);
    } finally {
      setAddingCreator(false);
      setTimeout(() => setRefreshResult(null), 8000);
    }
  };

  // ─── Sync single creator ──────────────────────────────────────────────────

  const handleSyncCreator = async (creatorId: string) => {
    setSyncingCreatorId(creatorId);
    setRefreshResult(null);
    // Look up the username from the already-loaded list so we can show
    // "Sync queued for @foo" without depending on a response field that the
    // PATCH endpoint never returned.
    const creator = inspirationStats?.creators.find((c) => c.id === creatorId);
    const label = creator ? `@${creator.username}` : "creator";
    try {
      const res = await fetch("/api/admin/inspiration", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ creatorId }),
      });
      // The PATCH endpoint ONLY enqueues a BullMQ job. It returns
      // `{ queued: true, creatorId }` — there is no `result.username` or
      // `result.videosFound`. The previous code read `data.result.username`,
      // which threw a TypeError on every successful click. That TypeError
      // landed in the catch below and surfaced as "Sync failed — network
      // error", masking the real (working!) behaviour.
      await readAdminApiResponse<{ queued?: boolean; creatorId?: string }>(res);
      setRefreshResult(
        `Sync queued for ${label}. Scrape runs in the background. Check back in a couple of minutes.`,
      );
      loadInspirationStats();
    } catch (err) {
      setRefreshResult(
        `Sync failed for ${label}: ${describeAdminApiError(err)}`,
      );
    } finally {
      setSyncingCreatorId(null);
      setTimeout(() => setRefreshResult(null), 8000);
    }
  };

  // ─── Delete single creator ────────────────────────────────────────────────

  const handleDeleteCreator = async (creatorId: string) => {
    setDeletingCreatorId(creatorId);
    setRefreshResult(null);
    try {
      const res = await fetch("/api/admin/inspiration", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ creatorId }),
      });
      const data = await readAdminApiResponse<{ message?: string }>(res);
      setRefreshResult(data?.message ?? "Creator deleted.");
      loadInspirationStats();
    } catch (err) {
      setRefreshResult(`Delete failed: ${describeAdminApiError(err)}`);
    } finally {
      setDeletingCreatorId(null);
      setTimeout(() => setRefreshResult(null), 8000);
    }
  };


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

  const handleTogglePlan = async (userId: string, currentPlan: string) => {
    // FREE → PRO → MAX → ADMIN → FREE. MAX was previously skipped, so admins
    // could never set a user to MAX (the API already accepts it).
    // ULTRA sits between MAX and ADMIN. Unknown plans ABORT instead of the
    // old destructive ?? "FREE" fallback — one stray click on a paid tier
    // must never silently downgrade (and cancel a real Stripe sub).
    const planCycle: Record<string, string> = { FREE: "PRO", PRO: "MAX", MAX: "ULTRA", ULTRA: "ADMIN", ADMIN: "FREE" };
    const newPlan = planCycle[currentPlan];
    if (!newPlan) {
      alert(`Unknown plan "${currentPlan}" — not cycling.`);
      return;
    }
    setTogglingPlanId(userId);
    try {
      const res = await fetch("/api/admin", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ userId, plan: newPlan }),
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
    if (authenticated && activeTab === "manage") {
      loadCreatorList();
    }
  }, [authenticated, activeTab, loadCreatorList]);

  // ─── Password gate ─────────────────────────────────────────────────────────

  if (!authenticated) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[var(--background)] p-4">
        <motion.div
          initial={{ opacity: 0, y: 20 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ type: "spring", stiffness: 400, damping: 30 }}
          className="w-full max-w-sm"
        >
          <div className="rounded-2xl border border-themed bg-[var(--surface)] p-8">
            <div className="mb-6 flex flex-col items-center text-center">
              <span className="mb-4 flex h-14 w-14 items-center justify-center rounded-2xl bg-[var(--surface-secondary)]">
                <Shield className="h-7 w-7 text-themed" />
              </span>
              <h1 className="text-xl font-bold text-themed [&_em]:font-display [&_em]:italic [&_em]:font-normal">
                <em>Admin</em> Panel
              </h1>
              <p className="mt-1 text-sm text-themed-muted">
                Enter the admin password to continue
              </p>
            </div>

            <form onSubmit={handleLogin} className="space-y-4">
              <div className="relative">
                <Lock className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-themed-muted" />
                <input
                  type="password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="Password"
                  className="h-12 w-full rounded-lg border border-themed bg-[var(--surface-secondary)] px-3 py-2 pl-10 text-sm text-themed"
                  autoFocus
                />
              </div>

              {authError && (
                <p
                  role="alert"
                  className="rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-center text-sm text-red-600 dark:text-red-300"
                >
                  {authError}
                </p>
              )}

              <button
                type="submit"
                disabled={authLoading || !password}
                className="glass-button-primary h-11 w-full rounded-xl text-sm font-semibold transition-colors disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600/60 focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--background)]"
              >
                {authLoading ? "Verifying…" : "Unlock"}
              </button>
            </form>
          </div>
        </motion.div>
      </div>
    );
  }

  // ─── Admin dashboard ───────────────────────────────────────────────────────

  // Single source of truth for the admin tab strip. Order is the visible
  // order in the navbar; the slug must match `lib/admin/admin-tabs.ts`.
  const navItems: AdminNavItem[] = [
    { id: "stats", label: "Stats", icon: BarChart3 },
    { id: "manage", label: "Manage", icon: Users },
    { id: "campaigns", label: "Campaigns", icon: Megaphone },
    { id: "settings", label: "Settings", icon: Settings },
    { id: "referrals", label: "Referrals", icon: Gift },
    { id: "costs", label: "Costs", icon: DollarSign },
    { id: "invoices", label: "Invoices", icon: FileText },
    { id: "inspiration-content", label: "Inspiration", icon: Sparkles },
    { id: "portfolio-builder", label: "Portfolio Builder", icon: LayoutTemplate },
    { id: "ultra-managed", label: "Ultra Managed", icon: Crown },
    {
      id: "system-health",
      label: "System Health",
      icon: AlertOctagon,
      badge: systemAlertCounts?.total ?? 0,
      badgeTone:
        (systemAlertCounts?.critical ?? 0) > 0 || (systemAlertCounts?.error ?? 0) > 0
          ? "danger"
          : "muted",
    },
  ];

  const handleSelectTab: (next: typeof activeTab) => void = (next) => {
    setActiveTab(next);
  };

  return (
    <div className="min-h-screen bg-[var(--background)] px-4 py-6 sm:px-6 lg:px-8">
      <div className="mx-auto max-w-7xl space-y-6">
        {/* Header — stacks on narrow viewports, splits on wide. */}
        <div className="space-y-4 lg:flex lg:items-start lg:justify-between lg:gap-6 lg:space-y-0">
          <div className="flex items-start gap-3">
            <span className="mt-0.5 flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[var(--surface-secondary)]">
              <Shield className="h-5 w-5 text-themed" />
            </span>
            <div className="min-w-0">
              <h1 className="text-2xl font-bold text-themed [&_em]:font-display [&_em]:italic [&_em]:font-normal">
                <em>Admin</em> Panel
              </h1>
              <p className="mt-1 text-sm text-themed-muted">
                Platform overview, site settings, and operations
              </p>
            </div>
          </div>
        </div>

        {/* Brand-aligned tab strip — single row, edge-faded scroll on narrow
            viewports. Replaces the old `flex-wrap` row that overflowed at
            1024px and produced jagged double-rows at 1280px. */}
        <AdminNav
          items={navItems}
          activeTab={activeTab}
          onSelect={handleSelectTab}
        />

        <AnimatePresence mode="wait">
          {activeTab === "manage" ? (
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
              onTogglePlan={handleTogglePlan}
              onToggleAdminRole={handleToggleAdminRole}
              onToggleOpsAlerts={handleToggleOpsAlerts}
              onToggleOnboarding={handleToggleOnboarding}
              onSetTrialDays={handleSetTrialDays}
              onCreateBrand={handleCreateBrand}
              onLoadStats={loadStats}
            />
          ) : activeTab === "stats" ? (
            <AdminStatsTab
              stats={stats}
              usageData={usageData}
              usageRange={usageRange}
              usageLoading={usageLoading}
              inspirationStats={inspirationStats}
              refreshingCreators={refreshingCreators}
              refreshResult={refreshResult}
              addCreatorPlatform={addCreatorPlatform}
              addCreatorUsername={addCreatorUsername}
              addingCreator={addingCreator}
              syncingCreatorId={syncingCreatorId}
              deletingCreatorId={deletingCreatorId}
              deletingId={deletingId}
              togglingPlanId={togglingPlanId}
              togglingAdminRoleId={togglingAdminRoleId}
              togglingOnboardingId={togglingOnboardingId}
              currentUserId={currentUserId}
              onSetUsageRange={setUsageRange}
              onSetAddCreatorPlatform={setAddCreatorPlatform}
              onSetAddCreatorUsername={setAddCreatorUsername}
              onBulkRefresh={handleBulkRefresh}
              onAddCreator={handleAddCreator}
              onSyncCreator={handleSyncCreator}
              onDeleteCreator={handleDeleteCreator}
              onDeleteBrand={handleDeleteBrand}
              onTogglePlan={handleTogglePlan}
              onToggleAdminRole={handleToggleAdminRole}
              onToggleOnboarding={handleToggleOnboarding}
            />
          ) : activeTab === "campaigns" ? (
            <AdminCampaignsTab />
          ) : activeTab === "settings" ? (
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
          ) : activeTab === "referrals" ? (
            <AdminReferralsTab />
          ) : activeTab === "costs" ? (
            <AdminCostsTab />
          ) : activeTab === "invoices" ? (
            <AdminInvoicesTab />
          ) : activeTab === "inspiration-content" ? (
            <AdminInspirationTab />
          ) : activeTab === "portfolio-builder" ? (
            <AdminPortfolioBuilderTab />
          ) : activeTab === "ultra-managed" ? (
            <AdminUltraTab />
          ) : activeTab === "system-health" ? (
            <AdminSystemHealthTab />
          ) : null}
        </AnimatePresence>
      </div>
    </div>
  );
}
