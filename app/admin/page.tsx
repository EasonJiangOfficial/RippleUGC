"use client";

import { useState, useEffect, useCallback } from "react";
import { useSession } from "next-auth/react";
import { AnimatePresence } from "framer-motion";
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
  Film,
  GraduationCap,
  Map as MapIcon,
  Route as RouteIcon,
  FolderOpen,
  Link2,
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
import AdminBoostedAccountsTab from "./components/AdminBoostedAccountsTab";
import AdminSettingsTab from "./components/AdminSettingsTab";
import AdminPayoutTreasuryCard from "./components/AdminPayoutTreasuryCard";
import AdminReferralsTab from "./components/AdminReferralsTab";
import AdminCostsTab from "./components/AdminCostsTab";
import AdminInvoicesTab from "./components/AdminInvoicesTab";
import AdminInspirationTab from "./components/AdminInspirationTab";
import AdminPortfolioBuilderTab from "./components/AdminPortfolioBuilderTab";
import AdminSystemHealthTab from "./components/AdminSystemHealthTab";
import AdminEditorsTab from "./components/AdminEditorsTab";
import AdminEditorCourseTab from "./components/AdminEditorCourseTab";
import AdminEditorRoadmapTab from "./components/AdminEditorRoadmapTab";
import AdminCreatorRoadmapTab from "./components/AdminCreatorRoadmapTab";
import AdminEditorResourcesTab from "./components/AdminEditorResourcesTab";
import { AdminNav, type AdminNavItem } from "./components/AdminNav";
import { PageHeader } from "@/components/ui/PageHeader";
import { RippleLoader } from "@/components/shadcn/ripple-loader";
import { useAdminTab } from "@/lib/hooks/useAdminTab";
import { nextAdminPlan } from "@/app/admin/plan-cycle";
import {
  readAdminApiResponse,
  describeAdminApiError,
} from "@/lib/admin/api-fetch";

// ─── Page ────────────────────────────────────────────────────────────────────

export default function AdminPage() {
  const { data: sessionData } = useSession();
  const currentUserId = (sessionData?.user as { id?: string } | undefined)?.id ?? null;
  const [authenticated, setAuthenticated] = useState(false);
  // Distinguishes "still asking the server" from "asked, and you are not an
  // admin" — the retired password form conflated the two and flashed a login
  // box at every legitimate admin on first paint.
  const [authChecked, setAuthChecked] = useState(false);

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

  // ─── Try loading stats on mount (checks the ADMIN session) ───────────────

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
    } finally {
      setAuthChecked(true);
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

  // ─── Login handler ────────────────────────────────────────────────────────
  //
  // DELETED (redesign unit 6.1). It POSTed a password to /api/admin, and that
  // endpoint exports GET and PATCH only — the password-login route was removed
  // when admin access moved to `User.adminRole = "ADMIN"` over the normal
  // NextAuth session (see the header comment in app/api/admin/route.ts). Every
  // submit therefore 405'd and rendered "Invalid password", so the form could
  // not let anyone in and told everyone who tried that their password was
  // wrong. The gate below states the real requirement instead.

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

  const handleTogglePlan = async (userId: string, currentPlan: string) => {
    // The cycle (and the tooltip that describes it) now live in ONE place —
    // lib/admin/plan-cycle.ts. They used to be separate literals here and in
    // AdminManageTab, and they drifted: this handler already cycled through MAX
    // while the badge still promised the old pre-MAX order.
    //
    // LITE (Ripple V2's entry paid tier) is now in the cycle. It was reachable
    // by no admin control at all before — absent from the cycle, from the PATCH
    // route's enum, and from every badge colour map.
    //
    // Unknown plans still ABORT rather than falling back to FREE: one stray
    // click on a legacy row (e.g. a surviving ULTRA, deleted by spec Q17) must
    // never silently downgrade a paying customer and cancel their Stripe sub.
    const newPlan = nextAdminPlan(currentPlan);
    if (!newPlan) {
      alert(`Unknown plan "${currentPlan}", not cycling.`);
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
  // adminRole controls /admin access AND (as REVIEWER) direct Meta/TikTok
  // provider routing at OAuth-connect time. It is NOT a posting gate: the
  // old user-level `canPostForUser` gate is gone and posting is enabled for
  // everyone. Lets us downgrade/promote without DB tooling.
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

  // ─── Access gate ───────────────────────────────────────────────────────────

  if (!authenticated) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[var(--background)] p-4">
        {/* No entrance animation: motion is an event, never an ambience
            (visual spec § Motion), and a spring on first paint is ambience. */}
        <div className="w-full max-w-sm">
          {/* The frame — a 1px load-bearing border plus a second hairline at
              outline-offset, the technical-drawing registration mark the spec
              gives modals. This is the panel's one moment of ceremony. */}
          <div className="border border-[var(--border-strong)] bg-[var(--surface)] p-8 text-center outline outline-1 -outline-offset-[6px] outline-[var(--hairline)]">
            {authChecked ? (
              <>
                <Lock
                  className="mx-auto mb-4 h-7 w-7 text-[var(--color-danger)]"
                  aria-hidden
                />
                <h1 className="text-heading-2 text-themed">Admin only</h1>
                <p className="mt-2 text-body-sm text-themed-muted">
                  This panel needs an account with the ADMIN role. Sign in with
                  one, or ask an admin to grant yours.
                </p>
              </>
            ) : (
              <>
                <Shield
                  className="mx-auto mb-4 h-7 w-7 text-[var(--color-primary)]"
                  aria-hidden
                />
                <h1 className="text-heading-2 text-themed">Admin Panel</h1>
                <p
                  className="mt-2 flex items-center justify-center gap-2 text-body-sm text-themed-muted"
                  role="status"
                >
                  <RippleLoader
                    variant="inline"
                    hideLabel
                    color="current"
                    label="Checking access"
                    size={14}
                  />
                  Checking access…
                </p>
              </>
            )}
          </div>
        </div>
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
    { id: "boosted-accounts", label: "Boosted Accounts", icon: Link2 },
    { id: "settings", label: "Settings", icon: Settings },
    { id: "referrals", label: "Referrals", icon: Gift },
    { id: "costs", label: "Costs", icon: DollarSign },
    { id: "invoices", label: "Invoices", icon: FileText },
    { id: "inspiration-content", label: "Inspiration", icon: Sparkles },
    { id: "portfolio-builder", label: "Portfolio Builder", icon: LayoutTemplate },
    // TOMBSTONE (2026-08-14): the `ultra-managed` "Managed Creators" tab was
    // deleted with the Ripple-operated managed-creator program (owner: "VA and
    // editor service should be on brand and community side not ripple side").
    // The VA/editor product itself lives on, org-side: /brand/team/va,
    // /community/team/va and the VA's own /va workspace. Do not re-add a
    // Ripple-run roster tab here.
    { id: "editors", label: "Editors", icon: Film },
    // Ripple's own editor-training course. The learner half is /editor/course.
    { id: "editor-course", label: "Editor Course", icon: GraduationCap },
    // ═══ THESE TWO ARE NOT THE SAME THING, AND THE NAMES DO NOT SAY SO ═══════
    // "Editor Roadmap" and "Creator Roadmap" read almost identically, sit side
    // by side, and are opposite mechanisms. The owner has landed on the wrong
    // one, so each carries a `hint` — see `AdminNavItem.hint` for what that is
    // and why it renders inline rather than as a second line.
    //
    // Ripple's own editor onboarding roadmap. The learner half is
    // /editor/roadmap. A full org-scoped CMS: add, reorder and delete steps,
    // weeks and linked lessons.
    {
      id: "editor-roadmap",
      label: "Editor Roadmap",
      icon: MapIcon,
      hint: "Ripple editors",
    },
    // The creator half of the same request. Sits beside the editor roadmap
    // because the owner asked for both together; it is a different mechanism
    // (see AdminCreatorRoadmapTab), not a second copy of the one above — a
    // FIXED, code-owned set of steps whose completion is a live query, so this
    // tab edits their wording, order and gating and can never add a step.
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
        {/* The one page title block in the product (ui/PageHeader). Replaces a
            hand-rolled <h1> + icon chip + subtitle that only this page had. */}
        <PageHeader
          icon={Shield}
          title="Admin Panel"
          description="Platform overview, site settings, and operations"
        />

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
              onDeleteBrand={handleDeleteBrand}
              onTogglePlan={handleTogglePlan}
              onToggleAdminRole={handleToggleAdminRole}
              onToggleOnboarding={handleToggleOnboarding}
            />
          ) : activeTab === "campaigns" ? (
            <AdminCampaignsTab />
          ) : activeTab === "boosted-accounts" ? (
            <AdminBoostedAccountsTab />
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
          ) : activeTab === "editors" ? (
            <AdminEditorsTab />
          ) : activeTab === "editor-course" ? (
            <AdminEditorCourseTab />
          ) : activeTab === "editor-roadmap" ? (
            <AdminEditorRoadmapTab />
          ) : activeTab === "creator-roadmap" ? (
            <AdminCreatorRoadmapTab />
          ) : activeTab === "editor-resources" ? (
            <AdminEditorResourcesTab />
          ) : activeTab === "system-health" ? (
            <AdminSystemHealthTab />
          ) : null}
        </AnimatePresence>
      </div>
    </div>
  );
}
