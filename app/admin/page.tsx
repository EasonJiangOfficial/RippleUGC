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
  Bug,
  DollarSign,
  MessageSquare,
  Building2,
  Sparkles,
  LayoutTemplate,
} from "lucide-react";
import type {
  AdminStats,
  SiteSettingsData,
  InspirationStats,
  DebugRequestsData,
  UsageData,
} from "./components/AdminUI";
import AdminStatsTab from "./components/AdminStatsTab";
import AdminManageTab from "./components/AdminManageTab";
import AdminSettingsTab from "./components/AdminSettingsTab";
import AdminDebugTab from "./components/AdminDebugTab";
import AdminCostsTab from "./components/AdminCostsTab";
import AdminFeedbackTab from "./components/AdminFeedbackTab";
import AdminBrandBillingTab from "./components/AdminBrandBillingTab";
import AdminInspirationTab from "./components/AdminInspirationTab";
import AdminPortfolioBuilderTab from "./components/AdminPortfolioBuilderTab";
import { useAdminTab } from "@/lib/hooks/useAdminTab";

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

  // Debug Requests
  const [debugData, setDebugData] = useState<DebugRequestsData | null>(null);
  const [debugFilter, setDebugFilter] = useState<string>("");
  const [debugPage, setDebugPage] = useState(1);
  const [updatingDebugId, setUpdatingDebugId] = useState<string | null>(null);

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

  const loadDebugRequests = useCallback(async (filter?: string, page?: number) => {
    try {
      const params = new URLSearchParams();
      const f = filter ?? debugFilter;
      const p = page ?? debugPage;
      if (f) params.set("status", f);
      params.set("page", String(p));
      params.set("limit", "20");
      const res = await fetch(`/api/admin/debug-requests?${params}`);
      if (res.ok) {
        const data = await res.json();
        setDebugData(data);
      }
    } catch {
      // ignore
    }
  }, [debugFilter, debugPage]);

  useEffect(() => {
    if (authenticated) {
      loadSettings();
      loadInspirationStats();
      loadDebugRequests();
      loadUsageData();
    }
  }, [authenticated, loadSettings, loadInspirationStats, loadDebugRequests, loadUsageData]);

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
      const data = await res.json();
      setRefreshResult(data.message ?? "Refresh complete");
      loadInspirationStats();
      setTimeout(() => setRefreshResult(null), 8000);
    } catch {
      setRefreshResult("Refresh failed — network error");
    } finally {
      setRefreshingCreators(false);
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
      const data = await res.json();
      if (!res.ok) {
        setRefreshResult(`Error: ${data.error ?? "Failed to add creator"}`);
      } else {
        const cr = data.creator;
        setRefreshResult(
          `Added @${cr.username} (${cr.platform}) — ${cr.videoCount} videos scraped${data.refreshResult?.error ? ` (scrape warning: ${data.refreshResult.error})` : ""}`
        );
        setAddCreatorUsername("");
        loadInspirationStats();
      }
      setTimeout(() => setRefreshResult(null), 8000);
    } catch {
      setRefreshResult("Failed to add creator — network error");
    } finally {
      setAddingCreator(false);
    }
  };

  // ─── Sync single creator ──────────────────────────────────────────────────

  const handleSyncCreator = async (creatorId: string) => {
    setSyncingCreatorId(creatorId);
    try {
      const res = await fetch("/api/admin/inspiration", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ creatorId }),
      });
      const data = await res.json();
      if (!res.ok) {
        setRefreshResult(`Sync error: ${data.error ?? "Unknown error"}`);
      } else {
        const r = data.result;
        setRefreshResult(
          `Synced @${r.username}: ${r.videosFound} videos${r.error ? ` (error: ${r.error})` : ""}`
        );
        loadInspirationStats();
      }
      setTimeout(() => setRefreshResult(null), 8000);
    } catch {
      setRefreshResult("Sync failed — network error");
    } finally {
      setSyncingCreatorId(null);
    }
  };

  // ─── Delete single creator ────────────────────────────────────────────────

  const handleDeleteCreator = async (creatorId: string) => {
    setDeletingCreatorId(creatorId);
    try {
      const res = await fetch("/api/admin/inspiration", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ creatorId }),
      });
      const data = await res.json();
      if (!res.ok) {
        setRefreshResult(`Delete error: ${data.error ?? "Unknown error"}`);
      } else {
        setRefreshResult(data.message);
        loadInspirationStats();
      }
      setTimeout(() => setRefreshResult(null), 8000);
    } catch {
      setRefreshResult("Delete failed — network error");
    } finally {
      setDeletingCreatorId(null);
    }
  };

  const handleUpdateDebugRequest = async (
    id: string,
    update: { status?: string; adminNote?: string }
  ) => {
    setUpdatingDebugId(id);
    try {
      const res = await fetch("/api/admin/debug-requests", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id, ...update }),
      });
      if (res.ok) {
        loadDebugRequests();
      }
    } catch {
      // ignore
    } finally {
      setUpdatingDebugId(null);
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
    const planCycle: Record<string, string> = { FREE: "PRO", PRO: "ADMIN", ADMIN: "FREE" };
    const newPlan = planCycle[currentPlan] ?? "FREE";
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
      <div className="min-h-screen flex items-center justify-center p-4 bg-zinc-50 dark:bg-zinc-950">
        <motion.div
          initial={{ opacity: 0, y: 20 }}
          animate={{ opacity: 1, y: 0 }}
          className="w-full max-w-sm"
        >
          <div className="glass-panel p-8 rounded-2xl">
            <div className="flex flex-col items-center mb-6">
              <div className="w-14 h-14 rounded-full bg-blue-600/20 flex items-center justify-center mb-4">
                <Shield className="w-7 h-7 text-blue-500" />
              </div>
              <h1 className="text-xl font-bold text-themed">Admin Panel</h1>
              <p className="text-sm text-themed-muted mt-1">
                Enter admin password to continue
              </p>
            </div>

            <form onSubmit={handleLogin} className="space-y-4">
              <div className="relative">
                <Lock className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-themed-muted" />
                <input
                  type="password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="Password"
                  className="glass-input w-full pl-10 h-12 text-sm"
                  autoFocus
                />
              </div>

              {authError && (
                <p className="text-sm text-red-400 text-center">{authError}</p>
              )}

              <button
                type="submit"
                disabled={authLoading || !password}
                className="w-full h-11 rounded-xl bg-blue-700 hover:bg-blue-600 text-white font-medium text-sm transition-colors disabled:opacity-50"
              >
                {authLoading ? "Verifying..." : "Unlock"}
              </button>
            </form>
          </div>
        </motion.div>
      </div>
    );
  }

  // ─── Admin dashboard ───────────────────────────────────────────────────────

  return (
    <div className="min-h-screen bg-zinc-50 dark:bg-zinc-950 p-6">
      <div className="max-w-7xl mx-auto space-y-6">
        {/* Header */}
        <div className="flex items-center justify-between">
          <div>
            <h1 className="text-2xl font-bold text-themed flex items-center gap-2">
              <Shield className="w-6 h-6 text-blue-500" />
              Admin Panel
            </h1>
            <p className="text-sm text-themed-muted mt-1">
              Platform overview and site settings
            </p>
          </div>

          {/* Tab switcher */}
          <div className="flex flex-wrap gap-1 surface-secondary rounded-xl p-1">
            <button
              onClick={() => setActiveTab("stats")}
              className={`px-4 py-2 rounded-lg text-sm font-medium transition-all ${
                activeTab === "stats"
                  ? "bg-blue-600/20 text-blue-400"
                  : "text-themed-muted hover:text-themed"
              }`}
            >
              <BarChart3 className="w-4 h-4 inline mr-1.5" />
              Stats
            </button>
            <button
              onClick={() => setActiveTab("manage")}
              className={`px-4 py-2 rounded-lg text-sm font-medium transition-all ${
                activeTab === "manage"
                  ? "bg-blue-600/20 text-blue-400"
                  : "text-themed-muted hover:text-themed"
              }`}
            >
              <Users className="w-4 h-4 inline mr-1.5" />
              Manage
            </button>
            <button
              onClick={() => setActiveTab("settings")}
              className={`px-4 py-2 rounded-lg text-sm font-medium transition-all ${
                activeTab === "settings"
                  ? "bg-blue-600/20 text-blue-400"
                  : "text-themed-muted hover:text-themed"
              }`}
            >
              <Settings className="w-4 h-4 inline mr-1.5" />
              Settings
            </button>
            <button
              onClick={() => { setActiveTab("debug"); loadDebugRequests(); }}
              className={`px-4 py-2 rounded-lg text-sm font-medium transition-all relative ${
                activeTab === "debug"
                  ? "bg-red-600/20 text-red-400"
                  : "text-themed-muted hover:text-themed"
              }`}
            >
              <Bug className="w-4 h-4 inline mr-1.5" />
              Debug
              {debugData && debugData.summary.open > 0 && (
                <span className="absolute -top-1 -right-1 w-5 h-5 rounded-full bg-red-500 text-white text-[10px] font-bold flex items-center justify-center">
                  {debugData.summary.open}
                </span>
              )}
            </button>
            <button
              onClick={() => setActiveTab("feedback")}
              className={`px-4 py-2 rounded-lg text-sm font-medium transition-all ${
                activeTab === "feedback"
                  ? "bg-purple-600/20 text-purple-400"
                  : "text-themed-muted hover:text-themed"
              }`}
            >
              <MessageSquare className="w-4 h-4 inline mr-1.5" />
              Feedback
            </button>
            <button
              onClick={() => setActiveTab("costs")}
              className={`px-4 py-2 rounded-lg text-sm font-medium transition-all ${
                activeTab === "costs"
                  ? "bg-emerald-600/20 text-emerald-400"
                  : "text-themed-muted hover:text-themed"
              }`}
            >
              <DollarSign className="w-4 h-4 inline mr-1.5" />
              Costs
            </button>
            <button
              onClick={() => setActiveTab("brand-billing")}
              className={`px-4 py-2 rounded-lg text-sm font-medium transition-all ${
                activeTab === "brand-billing"
                  ? "bg-blue-600/20 text-blue-400"
                  : "text-themed-muted hover:text-themed"
              }`}
            >
              <Building2 className="w-4 h-4 inline mr-1.5" />
              Brand Billing
            </button>
            <button
              onClick={() => setActiveTab("inspiration-content")}
              className={`px-4 py-2 rounded-lg text-sm font-medium transition-all ${
                activeTab === "inspiration-content"
                  ? "bg-amber-600/20 text-amber-400"
                  : "text-themed-muted hover:text-themed"
              }`}
            >
              <Sparkles className="w-4 h-4 inline mr-1.5" />
              Inspiration
            </button>
            <button
              onClick={() => setActiveTab("portfolio-builder")}
              className={`px-4 py-2 rounded-lg text-sm font-medium transition-all ${
                activeTab === "portfolio-builder"
                  ? "bg-blue-600/20 text-blue-400"
                  : "text-themed-muted hover:text-themed"
              }`}
            >
              <LayoutTemplate className="w-4 h-4 inline mr-1.5" />
              Portfolio Builder
            </button>
          </div>
        </div>

        <AnimatePresence mode="wait">
          {activeTab === "manage" ? (
            <AdminManageTab
              stats={stats}
              deletingId={deletingId}
              togglingPlanId={togglingPlanId}
              togglingAdminRoleId={togglingAdminRoleId}
              togglingOnboardingId={togglingOnboardingId}
              currentUserId={currentUserId}
              onDeleteBrand={handleDeleteBrand}
              onDeleteUser={handleDeleteUser}
              onTogglePlan={handleTogglePlan}
              onToggleAdminRole={handleToggleAdminRole}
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
          ) : activeTab === "settings" ? (
            <AdminSettingsTab
              settingsForm={settingsForm}
              saving={saving}
              saveSuccess={saveSuccess}
              onSetSettingsForm={setSettingsForm}
              onSaveSettings={handleSaveSettings}
            />
          ) : activeTab === "debug" ? (
            <AdminDebugTab
              debugData={debugData}
              onLoadDebugRequests={loadDebugRequests}
              onUpdateDebugRequest={handleUpdateDebugRequest}
              updatingDebugId={updatingDebugId}
            />
          ) : activeTab === "feedback" ? (
            <AdminFeedbackTab />
          ) : activeTab === "costs" ? (
            <AdminCostsTab />
          ) : activeTab === "brand-billing" ? (
            <AdminBrandBillingTab />
          ) : activeTab === "inspiration-content" ? (
            <AdminInspirationTab />
          ) : activeTab === "portfolio-builder" ? (
            <AdminPortfolioBuilderTab />
          ) : null}
        </AnimatePresence>
      </div>
    </div>
  );
}
