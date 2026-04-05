"use client";

import { useState, useEffect, useCallback } from "react";
import { motion, AnimatePresence } from "framer-motion";
import { GlassCard } from "@/components/ui/GlassCard";
import {
  AreaChart,
  Area,
  LineChart,
  Line,
  BarChart,
  Bar,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ResponsiveContainer,
} from "recharts";
import {
  Lock,
  Users,
  Send,
  Bot,
  DollarSign,
  TrendingUp,
  AlertTriangle,
  CheckCircle2,
  Settings,
  Save,
  Shield,
  BarChart3,
  Activity,
  Crown,
  Building2,
  CreditCard,
  Sparkles,
  RefreshCw,
  Instagram,
  Loader2,
  Plus,
  Trash2,
  Globe,
  Image,
  Palette,
  Eye,
  EyeOff,
  Bug,
  Clock,
  ExternalLink,
  ChevronDown,
  HardDrive,
  Database,
  Mail,
  Server,
  Zap,
} from "lucide-react";

// ─── Types ───────────────────────────────────────────────────────────────────

interface AdminStats {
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
      onboardingCompleted: boolean;
      postCount: number;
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

interface SiteSettingsData {
  prePostScrollMin: number;
  postPostScrollMin: number;
  maxFreeRefreshes: number;
  maxProRefreshes: number;
  viewFreezeDays: number;
  maintenanceMode: boolean;
  inspirationAutoRefresh: boolean;
  inspirationRefreshHour: number;
  inspirationMaxScrapePerRun: number;
}

interface InspirationStats {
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

interface DebugRequestItem {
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

interface DebugRequestsData {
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

interface UsageData {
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
  apiCalls: { instagram: number; tiktok: number; total: number };
  activeUsers: { last7d: number; last30d: number };
  totalMonthlyCost: number;
  stripeRevenue: number;
  usageOverTime: { date: string; posts: number; videos: number }[];
  platformBreakdown: { platform: string; posts: number }[];
  userGrowth: { date: string; newUsers: number; totalUsers: number }[];
}

// ─── Animated Number ────────────────────────────────────────────────────────

function AnimatedNumber({ value }: { value: number }) {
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

// ─── Stat Card (legacy — kept for existing sections) ────────────────────────

function StatCard({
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

// ─── TikTok Icon ────────────────────────────────────────────────────────────

function TikTokIcon({ className }: { className?: string }) {
  return (
    <svg
      className={className}
      viewBox="0 0 448 512"
      xmlns="http://www.w3.org/2000/svg"
      fill="currentColor"
    >
      <path d="M448,209.91a210.06,210.06,0,0,1-122.77-39.25V349.38A162.55,162.55,0,1,1,185,188.31V278.2a74.62,74.62,0,1,0,52.23,71.18V0l88,0a121.18,121.18,0,0,0,1.86,22.17h0A122.18,122.18,0,0,0,381,102.39a121.43,121.43,0,0,0,67,20.14Z" />
    </svg>
  );
}

// ─── Recharts tooltip style ─────────────────────────────────────────────────

const chartTooltipStyle = {
  background: "var(--glass-bg)",
  border: "1px solid var(--glass-border)",
  borderRadius: "0.75rem",
  backdropFilter: "blur(12px)",
  color: "var(--glass-text)",
};

// ─── Page ────────────────────────────────────────────────────────────────────

export default function AdminPage() {
  const [authenticated, setAuthenticated] = useState(false);
  const [password, setPassword] = useState("");
  const [authError, setAuthError] = useState("");
  const [authLoading, setAuthLoading] = useState(false);

  const [stats, setStats] = useState<AdminStats | null>(null);
  const [settings, setSettings] = useState<SiteSettingsData | null>(null);
  const [settingsForm, setSettingsForm] = useState<SiteSettingsData | null>(
    null
  );
  const [saving, setSaving] = useState(false);
  const [saveSuccess, setSaveSuccess] = useState(false);
  const [activeTab, setActiveTab] = useState<"stats" | "settings" | "manage" | "debug">("stats");

  // Usage tracker
  const [usageData, setUsageData] = useState<UsageData | null>(null);
  const [usageRange, setUsageRange] = useState<"7" | "30" | "90">("30");
  const [usageLoading, setUsageLoading] = useState(false);

  // Brand creation
  const [showCreateBrand, setShowCreateBrand] = useState(false);
  const [brandForm, setBrandForm] = useState({ email: "", password: "", brandName: "", brandWebsite: "", brandLogo: "", primaryColor: "#3B82F6", secondaryColor: "#06B6D4" });
  const [creatingBrand, setCreatingBrand] = useState(false);
  const [brandCreateMsg, setBrandCreateMsg] = useState<{ type: "success" | "error"; text: string } | null>(null);
  const [showBrandPassword, setShowBrandPassword] = useState(false);

  // Delete confirmations
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [togglingPlanId, setTogglingPlanId] = useState<string | null>(null);

  // Creator list for management
  const [creatorList, setCreatorList] = useState<{ id: string; email: string; name: string | null; plan: string; onboardingCompleted: boolean; role: string; createdAt: string; postCount: number }[]>([]);
  const [togglingOnboardingId, setTogglingOnboardingId] = useState<string | null>(null);

  // Inspiration
  const [inspirationStats, setInspirationStats] =
    useState<InspirationStats | null>(null);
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
  const [expandedDebugId, setExpandedDebugId] = useState<string | null>(null);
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

  // ─── Create brand ──────────────────────────────────────────────────────────

  const handleCreateBrand = async () => {
    if (!brandForm.email || !brandForm.password || !brandForm.brandName) {
      setBrandCreateMsg({ type: "error", text: "Email, password, and brand name are required." });
      return;
    }
    setCreatingBrand(true);
    setBrandCreateMsg(null);
    try {
      const res = await fetch("/api/admin/brands", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email: brandForm.email,
          password: brandForm.password,
          brandName: brandForm.brandName,
          brandWebsite: brandForm.brandWebsite || undefined,
          brandLogo: brandForm.brandLogo || undefined,
          brandColors: { primary: brandForm.primaryColor, secondary: brandForm.secondaryColor },
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Failed to create brand");
      setBrandCreateMsg({ type: "success", text: `Brand "${data.brandName}" created successfully.` });
      setBrandForm({ email: "", password: "", brandName: "", brandWebsite: "", brandLogo: "", primaryColor: "#3B82F6", secondaryColor: "#06B6D4" });
      setShowBrandPassword(false);
      loadStats();
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : "Failed to create brand";
      setBrandCreateMsg({ type: "error", text: msg });
    } finally {
      setCreatingBrand(false);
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

  // ─── Delete user (creator) ────────────────────────────────────────────────

  const handleTogglePlan = async (userId: string, currentPlan: string) => {
    const newPlan = currentPlan === "PRO" ? "FREE" : "PRO";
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
      // Update local state
      setCreatorList((prev) =>
        prev.map((u) => (u.id === userId ? { ...u, plan: newPlan } : u))
      );
      loadStats();
    } finally {
      setTogglingPlanId(null);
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
      // Update local state
      setCreatorList((prev) =>
        prev.map((u) => (u.id === userId ? { ...u, onboardingCompleted: newValue } : u))
      );
      // Also update stats so the second user list reflects the change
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

  // ─── Service cost cards for usage tracker ─────────────────────────────────

  const costCards = usageData
    ? [
        {
          title: "S3 Storage",
          value: `$${usageData.services.s3.estimatedCost.toFixed(2)}`,
          detail: `${usageData.services.s3.estimatedStorageGB.toFixed(1)} GB (${usageData.services.s3.videoCount} videos)`,
          icon: HardDrive,
          gradient: "from-blue-600/20 to-blue-700/10",
          iconBg: "bg-gradient-to-br from-blue-500 to-blue-700",
        },
        {
          title: "Stripe Revenue (est.)",
          value: `$${usageData.services.stripe.estimatedRevenue.toLocaleString()}/mo`,
          detail: `${usageData.services.stripe.proUsers} active PRO subscriber${usageData.services.stripe.proUsers !== 1 ? "s" : ""}`,
          icon: CreditCard,
          gradient: "from-emerald-500/20 to-emerald-600/10",
          iconBg: "bg-gradient-to-br from-emerald-500 to-emerald-700",
        },
        {
          title: "Database",
          value: `${usageData.services.database.totalRows.toLocaleString()} rows`,
          detail: usageData.services.database.estimatedTier,
          icon: Database,
          gradient: "from-purple-500/20 to-purple-600/10",
          iconBg: "bg-gradient-to-br from-purple-500 to-purple-700",
        },
        {
          title: "Redis Queue",
          value: `${usageData.services.redis.queuedJobs}`,
          detail: "Pending + Scheduled jobs",
          icon: Server,
          gradient: "from-amber-500/20 to-amber-600/10",
          iconBg: "bg-gradient-to-br from-amber-500 to-amber-700",
        },
        {
          title: "SMTP / Email",
          value: `$${usageData.services.email.estimatedCost.toFixed(4)}`,
          detail: `${usageData.services.email.usersWithFailedPosts} failure notifications`,
          icon: Mail,
          gradient: "from-red-500/20 to-red-600/10",
          iconBg: "bg-gradient-to-br from-red-500 to-red-700",
        },
        {
          title: "Total Monthly Cost",
          value: `$${usageData.totalMonthlyCost.toFixed(2)}`,
          detail: `Revenue: $${usageData.stripeRevenue.toLocaleString()}`,
          icon: Zap,
          gradient: "from-cyan-500/20 to-cyan-600/10",
          iconBg: "bg-gradient-to-br from-cyan-500 to-cyan-700",
        },
      ]
    : [];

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
          <div className="flex gap-1 bg-black/5 dark:bg-white/5 rounded-xl p-1">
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
          </div>
        </div>

        <AnimatePresence mode="wait">
          {activeTab === "manage" ? (
            <motion.div
              key="manage"
              initial={{ opacity: 0, y: 10 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -10 }}
              className="space-y-6"
            >
              {/* ── Create Brand ──────────────────────────────────────── */}
              <GlassCard className="max-w-2xl">
                <div className="flex items-center justify-between mb-4">
                  <h2 className="text-lg font-semibold text-themed flex items-center gap-2">
                    <Building2 className="w-5 h-5 text-blue-400" />
                    Create Brand Account
                  </h2>
                  <button
                    onClick={() => { setShowCreateBrand(!showCreateBrand); setBrandCreateMsg(null); }}
                    className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-blue-600/20 hover:bg-blue-600/30 text-blue-400 text-xs font-medium transition-colors"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    {showCreateBrand ? "Cancel" : "New Brand"}
                  </button>
                </div>

                {showCreateBrand && (
                  <div className="space-y-4">
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                      <div>
                        <label className="block text-xs text-themed-muted mb-1.5">Brand Name *</label>
                        <input
                          value={brandForm.brandName}
                          onChange={(e) => setBrandForm({ ...brandForm, brandName: e.target.value })}
                          className="glass-input w-full h-10 px-3 text-sm"
                          placeholder="Acme Corp"
                        />
                      </div>
                      <div>
                        <label className="block text-xs text-themed-muted mb-1.5">Email *</label>
                        <input
                          type="email"
                          value={brandForm.email}
                          onChange={(e) => setBrandForm({ ...brandForm, email: e.target.value })}
                          className="glass-input w-full h-10 px-3 text-sm"
                          placeholder="brand@example.com"
                        />
                      </div>
                    </div>

                    <div>
                      <label className="block text-xs text-themed-muted mb-1.5">Password *</label>
                      <div className="relative">
                        <input
                          type={showBrandPassword ? "text" : "password"}
                          value={brandForm.password}
                          onChange={(e) => setBrandForm({ ...brandForm, password: e.target.value })}
                          className="glass-input w-full h-10 px-3 pr-10 text-sm"
                          placeholder="Min 8 characters"
                        />
                        <button
                          type="button"
                          onClick={() => setShowBrandPassword(!showBrandPassword)}
                          className="absolute right-3 top-1/2 -translate-y-1/2 text-themed-dim hover:text-themed-muted"
                        >
                          {showBrandPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                        </button>
                      </div>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                      <div>
                        <label className="block text-xs text-themed-muted mb-1.5">
                          <Globe className="w-3 h-3 inline mr-1" />
                          Website URL
                        </label>
                        <input
                          value={brandForm.brandWebsite}
                          onChange={(e) => setBrandForm({ ...brandForm, brandWebsite: e.target.value })}
                          className="glass-input w-full h-10 px-3 text-sm"
                          placeholder="https://example.com"
                        />
                      </div>
                      <div>
                        <label className="block text-xs text-themed-muted mb-1.5">
                          <Image className="w-3 h-3 inline mr-1" />
                          Logo URL
                        </label>
                        <input
                          value={brandForm.brandLogo}
                          onChange={(e) => setBrandForm({ ...brandForm, brandLogo: e.target.value })}
                          className="glass-input w-full h-10 px-3 text-sm"
                          placeholder="https://example.com/logo.png"
                        />
                      </div>
                    </div>

                    <div>
                      <label className="block text-xs text-themed-muted mb-1.5">
                        <Palette className="w-3 h-3 inline mr-1" />
                        Brand Colors
                      </label>
                      <div className="flex items-center gap-4">
                        <div className="flex items-center gap-2">
                          <input
                            type="color"
                            value={brandForm.primaryColor}
                            onChange={(e) => setBrandForm({ ...brandForm, primaryColor: e.target.value })}
                            className="h-10 w-10 cursor-pointer rounded-lg border border-themed bg-transparent p-0.5"
                          />
                          <span className="text-xs text-themed-dim">Primary</span>
                        </div>
                        <div className="flex items-center gap-2">
                          <input
                            type="color"
                            value={brandForm.secondaryColor}
                            onChange={(e) => setBrandForm({ ...brandForm, secondaryColor: e.target.value })}
                            className="h-10 w-10 cursor-pointer rounded-lg border border-themed bg-transparent p-0.5"
                          />
                          <span className="text-xs text-themed-dim">Secondary</span>
                        </div>
                        <div
                          className="h-10 flex-1 rounded-lg border border-white/10"
                          style={{ background: `linear-gradient(135deg, ${brandForm.primaryColor}, ${brandForm.secondaryColor})` }}
                        />
                      </div>
                    </div>

                    {brandCreateMsg && (
                      <div className={`px-3 py-2 rounded-lg text-sm ${
                        brandCreateMsg.type === "success"
                          ? "bg-emerald-500/10 text-emerald-400"
                          : "bg-red-500/10 text-red-400"
                      }`}>
                        {brandCreateMsg.text}
                      </div>
                    )}

                    <button
                      onClick={handleCreateBrand}
                      disabled={creatingBrand}
                      className="px-6 py-2.5 rounded-xl bg-blue-700 hover:bg-blue-600 text-white text-sm font-medium transition-colors disabled:opacity-50 flex items-center gap-2"
                    >
                      {creatingBrand ? <Loader2 className="w-4 h-4 animate-spin" /> : <Plus className="w-4 h-4" />}
                      {creatingBrand ? "Creating..." : "Create Brand Account"}
                    </button>
                  </div>
                )}
              </GlassCard>

              {/* ── Brand List ────────────────────────────────────────── */}
              {stats && stats.brands.brandList.length > 0 && (
                <GlassCard>
                  <h2 className="text-lg font-semibold text-themed mb-4 flex items-center gap-2">
                    <Building2 className="w-5 h-5 text-blue-400" />
                    Brands ({stats.brands.total})
                  </h2>
                  <div className="space-y-3">
                    {stats.brands.brandList.map((b) => (
                      <div key={b.id} className="flex items-center justify-between p-3 rounded-lg border border-themed hover:bg-black/[0.03] dark:hover:bg-white/[0.03] transition-colors">
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-2">
                            <span className="text-sm font-medium text-themed">{b.brandName || "Unnamed"}</span>
                            <span className="text-xs text-themed-dim">{b.campaignCount} campaign{b.campaignCount !== 1 ? "s" : ""}</span>
                          </div>
                          <span className="text-xs text-themed-dim">{b.email}</span>
                        </div>
                        <button
                          onClick={() => handleDeleteBrand(b.id)}
                          disabled={deletingId === b.id}
                          className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-red-400/70 hover:text-red-400 hover:bg-red-500/10 text-xs font-medium transition-colors disabled:opacity-50"
                        >
                          {deletingId === b.id ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Trash2 className="w-3.5 h-3.5" />}
                          Delete
                        </button>
                      </div>
                    ))}
                  </div>
                </GlassCard>
              )}

              {/* ── Creator List ──────────────────────────────────────── */}
              {stats && stats.posts.topUsers.length > 0 && (
                <GlassCard>
                  <h2 className="text-lg font-semibold text-themed mb-4 flex items-center gap-2">
                    <Users className="w-5 h-5 text-blue-400" />
                    Creators (Top {stats.posts.topUsers.length})
                  </h2>
                  <div className="space-y-2">
                    {stats.posts.topUsers.map((u) => (
                      <div key={u.id} className="flex items-center gap-3 p-2.5 rounded-lg hover:bg-black/[0.03] dark:hover:bg-white/[0.03] transition-colors">
                        <span className="flex-1 text-sm text-themed truncate">
                          {u.name || u.email}
                        </span>
                        <span className="text-xs text-themed-dim">{u.email}</span>
                        <button
                          onClick={() => handleTogglePlan(u.id, u.plan)}
                          disabled={togglingPlanId === u.id}
                          className={`px-2 py-0.5 rounded-full text-xs font-medium cursor-pointer hover:opacity-80 transition-opacity disabled:opacity-50 ${
                            u.plan === "PRO" ? "bg-amber-500/20 text-amber-300" : "bg-zinc-500/20 text-themed-muted"
                          }`}
                          title={`Click to set ${u.plan === "PRO" ? "FREE" : "PRO"}`}
                        >
                          {togglingPlanId === u.id ? "..." : u.plan}
                        </button>
                        <button
                          onClick={() => handleToggleOnboarding(u.id, u.onboardingCompleted)}
                          disabled={togglingOnboardingId === u.id}
                          className={`px-2 py-0.5 rounded-full text-xs font-medium cursor-pointer hover:opacity-80 transition-opacity disabled:opacity-50 ${
                            u.onboardingCompleted ? "bg-green-500/20 text-green-400" : "bg-orange-500/20 text-orange-400"
                          }`}
                          title={`Onboarding ${u.onboardingCompleted ? "completed" : "not completed"} — click to ${u.onboardingCompleted ? "reset" : "mark complete"}`}
                        >
                          {togglingOnboardingId === u.id ? "..." : u.onboardingCompleted ? "Onboarded" : "Not onboarded"}
                        </button>
                        <span className="text-xs text-themed-muted tabular-nums">{u.postCount} posts</span>
                        <button
                          onClick={() => handleDeleteUser(u.id)}
                          disabled={deletingId === u.id}
                          className="flex items-center gap-1 px-2.5 py-1 rounded-lg text-red-400/70 hover:text-red-400 hover:bg-red-500/10 text-xs font-medium transition-colors disabled:opacity-50"
                        >
                          {deletingId === u.id ? <Loader2 className="w-3 h-3 animate-spin" /> : <Trash2 className="w-3 h-3" />}
                          Delete
                        </button>
                      </div>
                    ))}
                  </div>
                </GlassCard>
              )}
            </motion.div>
          ) : activeTab === "stats" ? (
            <motion.div
              key="stats"
              initial={{ opacity: 0, y: 10 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -10 }}
              className="space-y-8"
            >
              {/* ════════════════════════════════════════════════════════════════
                  SERVICE / USAGE TRACKER (new section at top)
                  ════════════════════════════════════════════════════════════ */}

              {/* Section header with range toggle */}
              <div className="flex items-center justify-between">
                <div>
                  <h2 className="text-xl font-bold text-themed flex items-center gap-2">
                    <Zap className="w-5 h-5 text-cyan-500" />
                    Service &amp; API Usage
                  </h2>
                  <p className="text-sm text-themed-muted mt-1">
                    Infrastructure costs, API calls, and growth metrics
                  </p>
                </div>
                <div className="flex items-center gap-1 rounded-lg bg-black/5 dark:bg-white/5 border border-themed p-1">
                  {(["7", "30", "90"] as const).map((range) => (
                    <button
                      key={range}
                      onClick={() => setUsageRange(range)}
                      className={`px-3 py-1 text-xs font-medium rounded-md transition-colors ${
                        usageRange === range
                          ? "bg-blue-600 text-white"
                          : "text-themed-muted hover:text-themed"
                      }`}
                    >
                      {range}d
                    </button>
                  ))}
                </div>
              </div>

              {/* Service Cost Cards */}
              {usageLoading && !usageData ? (
                <div className="flex items-center justify-center py-12">
                  <Loader2 className="w-6 h-6 animate-spin text-themed-muted" />
                </div>
              ) : usageData ? (
                <>
                  <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
                    {costCards.map((card, i) => {
                      const Icon = card.icon;
                      return (
                        <motion.div
                          key={card.title}
                          initial={{ opacity: 0, y: 20 }}
                          animate={{ opacity: 1, y: 0 }}
                          transition={{ delay: i * 0.05 }}
                        >
                          <GlassCard className="flex items-center gap-5 p-5">
                            <div
                              className={`rounded-xl p-3 ${card.iconBg} text-white`}
                            >
                              <Icon className="h-6 w-6" />
                            </div>
                            <div>
                              <p className="text-sm font-medium text-themed-muted">
                                {card.title}
                              </p>
                              <p className="mt-0.5 text-2xl font-bold tracking-tight text-themed">
                                {card.value}
                              </p>
                              <p className="text-xs text-themed-dim mt-0.5">
                                {card.detail}
                              </p>
                            </div>
                          </GlassCard>
                        </motion.div>
                      );
                    })}
                  </div>

                  {/* Charts Row: Usage Over Time + Platform Breakdown */}
                  <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                    {/* Usage Over Time (AreaChart) */}
                    <motion.div
                      initial={{ opacity: 0, y: 20 }}
                      animate={{ opacity: 1, y: 0 }}
                      transition={{ delay: 0.3 }}
                    >
                      <GlassCard>
                        <div className="flex items-center gap-3 mb-6 pb-4 border-b border-themed">
                          <Activity className="text-blue-600 dark:text-blue-500 h-5 w-5" />
                          <h3 className="text-lg font-semibold text-themed">
                            Usage Over Time
                          </h3>
                        </div>
                        {usageData.usageOverTime.length > 0 ? (
                          <ResponsiveContainer width="100%" height={250}>
                            <AreaChart data={usageData.usageOverTime}>
                              <defs>
                                <linearGradient id="postGrad" x1="0" y1="0" x2="0" y2="1">
                                  <stop offset="5%" stopColor="#2563eb" stopOpacity={0.3} />
                                  <stop offset="95%" stopColor="#2563eb" stopOpacity={0} />
                                </linearGradient>
                                <linearGradient id="videoGradAdmin" x1="0" y1="0" x2="0" y2="1">
                                  <stop offset="5%" stopColor="#10b981" stopOpacity={0.3} />
                                  <stop offset="95%" stopColor="#10b981" stopOpacity={0} />
                                </linearGradient>
                              </defs>
                              <CartesianGrid strokeDasharray="3 3" stroke="var(--glass-border)" />
                              <XAxis
                                dataKey="date"
                                tick={{ fill: "var(--glass-text-muted)", fontSize: 11 }}
                                axisLine={{ stroke: "var(--glass-border)" }}
                                tickFormatter={(v: string) => v.slice(5)}
                              />
                              <YAxis
                                tick={{ fill: "var(--glass-text-muted)", fontSize: 11 }}
                                axisLine={{ stroke: "var(--glass-border)" }}
                              />
                              <Tooltip contentStyle={chartTooltipStyle} />
                              <Area type="monotone" dataKey="posts" stroke="#2563eb" fill="url(#postGrad)" strokeWidth={2} name="Posts" />
                              <Area type="monotone" dataKey="videos" stroke="#10b981" fill="url(#videoGradAdmin)" strokeWidth={2} name="Videos" />
                            </AreaChart>
                          </ResponsiveContainer>
                        ) : (
                          <div className="h-[250px] flex items-center justify-center text-themed-dim text-sm">
                            No activity data for this range
                          </div>
                        )}
                        <div className="flex items-center gap-6 mt-4 pt-4 border-t border-themed">
                          <div className="flex items-center gap-2">
                            <span className="inline-block h-3 w-3 rounded-full bg-blue-600" />
                            <span className="text-xs text-themed-muted">Posts Created</span>
                          </div>
                          <div className="flex items-center gap-2">
                            <span className="inline-block h-3 w-3 rounded-full bg-emerald-500" />
                            <span className="text-xs text-themed-muted">Videos Uploaded</span>
                          </div>
                        </div>
                      </GlassCard>
                    </motion.div>

                    {/* Platform Breakdown (BarChart) */}
                    <motion.div
                      initial={{ opacity: 0, y: 20 }}
                      animate={{ opacity: 1, y: 0 }}
                      transition={{ delay: 0.35 }}
                    >
                      <GlassCard>
                        <div className="flex items-center gap-3 mb-6 pb-4 border-b border-themed">
                          <BarChart3 className="text-amber-500 dark:text-amber-400 h-5 w-5" />
                          <h3 className="text-lg font-semibold text-themed">
                            Platform Breakdown
                          </h3>
                          <span className="text-xs text-themed-dim ml-auto">
                            Last {usageRange}d
                          </span>
                        </div>
                        {usageData.apiCalls.total > 0 ? (
                          <>
                            <ResponsiveContainer width="100%" height={250}>
                              <BarChart data={usageData.platformBreakdown} barGap={16}>
                                <CartesianGrid strokeDasharray="3 3" stroke="var(--glass-border)" />
                                <XAxis
                                  dataKey="platform"
                                  tick={{ fill: "var(--glass-text-muted)", fontSize: 12 }}
                                  axisLine={{ stroke: "var(--glass-border)" }}
                                />
                                <YAxis
                                  tick={{ fill: "var(--glass-text-muted)", fontSize: 12 }}
                                  axisLine={{ stroke: "var(--glass-border)" }}
                                />
                                <Tooltip contentStyle={chartTooltipStyle} />
                                <Bar dataKey="posts" fill="#6366f1" radius={[6, 6, 0, 0]} name="Posts" />
                              </BarChart>
                            </ResponsiveContainer>
                            <div className="grid grid-cols-2 gap-4 mt-4 pt-4 border-t border-themed">
                              <div className="rounded-xl bg-black/5 dark:bg-white/5 border border-themed p-3 text-center">
                                <div className="flex items-center justify-center gap-2 mb-1">
                                  <Instagram className="h-4 w-4 text-blue-500" />
                                  <span className="text-xs text-themed-muted">Instagram</span>
                                </div>
                                <p className="text-xl font-bold text-themed">{usageData.apiCalls.instagram}</p>
                              </div>
                              <div className="rounded-xl bg-black/5 dark:bg-white/5 border border-themed p-3 text-center">
                                <div className="flex items-center justify-center gap-2 mb-1">
                                  <TikTokIcon className="h-4 w-4 text-themed" />
                                  <span className="text-xs text-themed-muted">TikTok</span>
                                </div>
                                <p className="text-xl font-bold text-themed">{usageData.apiCalls.tiktok}</p>
                              </div>
                            </div>
                          </>
                        ) : (
                          <div className="h-[250px] flex items-center justify-center text-themed-dim text-sm">
                            No platform posts in this range
                          </div>
                        )}
                      </GlassCard>
                    </motion.div>
                  </div>

                  {/* User Growth Chart (LineChart) */}
                  <motion.div
                    initial={{ opacity: 0, y: 20 }}
                    animate={{ opacity: 1, y: 0 }}
                    transition={{ delay: 0.4 }}
                  >
                    <GlassCard>
                      <div className="flex items-center gap-3 mb-6 pb-4 border-b border-themed">
                        <Users className="text-emerald-500 dark:text-emerald-400 h-5 w-5" />
                        <h3 className="text-lg font-semibold text-themed">
                          User Growth
                        </h3>
                        <div className="ml-auto flex items-center gap-4">
                          <div className="rounded-lg bg-black/5 dark:bg-white/5 border border-themed px-3 py-1.5">
                            <span className="text-xs text-themed-dim">Active 7d: </span>
                            <span className="text-sm font-bold text-themed">{usageData.activeUsers.last7d}</span>
                          </div>
                          <div className="rounded-lg bg-black/5 dark:bg-white/5 border border-themed px-3 py-1.5">
                            <span className="text-xs text-themed-dim">Active 30d: </span>
                            <span className="text-sm font-bold text-themed">{usageData.activeUsers.last30d}</span>
                          </div>
                        </div>
                      </div>
                      {usageData.userGrowth.length > 0 ? (
                        <ResponsiveContainer width="100%" height={250}>
                          <LineChart data={usageData.userGrowth}>
                            <CartesianGrid strokeDasharray="3 3" stroke="var(--glass-border)" />
                            <XAxis
                              dataKey="date"
                              tick={{ fill: "var(--glass-text-muted)", fontSize: 11 }}
                              axisLine={{ stroke: "var(--glass-border)" }}
                              tickFormatter={(v: string) => v.slice(5)}
                            />
                            <YAxis
                              yAxisId="left"
                              tick={{ fill: "var(--glass-text-muted)", fontSize: 11 }}
                              axisLine={{ stroke: "var(--glass-border)" }}
                            />
                            <YAxis
                              yAxisId="right"
                              orientation="right"
                              tick={{ fill: "var(--glass-text-muted)", fontSize: 11 }}
                              axisLine={{ stroke: "var(--glass-border)" }}
                            />
                            <Tooltip contentStyle={chartTooltipStyle} />
                            <Line
                              yAxisId="left"
                              type="monotone"
                              dataKey="newUsers"
                              stroke="#10b981"
                              strokeWidth={2}
                              dot={false}
                              name="New Users"
                            />
                            <Line
                              yAxisId="right"
                              type="monotone"
                              dataKey="totalUsers"
                              stroke="#6366f1"
                              strokeWidth={2}
                              dot={false}
                              name="Total Users"
                              strokeDasharray="5 5"
                            />
                          </LineChart>
                        </ResponsiveContainer>
                      ) : (
                        <div className="h-[250px] flex items-center justify-center text-themed-dim text-sm">
                          No user data for this range
                        </div>
                      )}
                      <div className="flex items-center gap-6 mt-4 pt-4 border-t border-themed">
                        <div className="flex items-center gap-2">
                          <span className="inline-block h-3 w-3 rounded-full bg-emerald-500" />
                          <span className="text-xs text-themed-muted">New Users / Day</span>
                        </div>
                        <div className="flex items-center gap-2">
                          <span className="inline-block h-0.5 w-5 bg-indigo-500" style={{ borderBottom: "2px dashed #6366f1" }} />
                          <span className="text-xs text-themed-muted">Total Users (cumulative)</span>
                        </div>
                      </div>
                    </GlassCard>
                  </motion.div>

                  {/* DB breakdown detail */}
                  <motion.div
                    initial={{ opacity: 0, y: 20 }}
                    animate={{ opacity: 1, y: 0 }}
                    transition={{ delay: 0.45 }}
                  >
                    <GlassCard>
                      <div className="flex items-center gap-3 mb-4 pb-4 border-b border-themed">
                        <Database className="text-purple-500 dark:text-purple-400 h-5 w-5" />
                        <h3 className="text-lg font-semibold text-themed">
                          Database Breakdown
                        </h3>
                      </div>
                      <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
                        {Object.entries(usageData.services.database.breakdown).map(([table, count]) => (
                          <div key={table} className="rounded-xl bg-black/5 dark:bg-white/5 border border-themed p-3 text-center">
                            <p className="text-lg font-bold text-themed">{count.toLocaleString()}</p>
                            <p className="text-xs text-themed-dim mt-0.5 capitalize">{table}</p>
                          </div>
                        ))}
                      </div>
                    </GlassCard>
                  </motion.div>
                </>
              ) : null}

              {/* ════════════════════════════════════════════════════════════════
                  EXISTING STATS SECTIONS (preserved below usage tracker)
                  ════════════════════════════════════════════════════════════ */}

              {/* Divider */}
              <div className="border-t border-themed pt-4">
                <h2 className="text-xl font-bold text-themed flex items-center gap-2 mb-2">
                  <BarChart3 className="w-5 h-5 text-blue-500" />
                  Platform Analytics
                </h2>
                <p className="text-sm text-themed-muted">Detailed user, post, and engagement data</p>
              </div>

              {!stats ? (
                <div className="text-center py-20 text-themed-muted">
                  Loading stats...
                </div>
              ) : (
                <>
                  {/* User Analytics */}
                  <div>
                    <h2 className="text-lg font-semibold text-themed mb-3 flex items-center gap-2">
                      <Users className="w-5 h-5 text-blue-500" />
                      User Analytics
                    </h2>
                    <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
                      <StatCard label="Total Users" value={stats.users.total} icon={Users} color="primary" />
                      <StatCard label="Free Users" value={stats.users.free} icon={Users} color="blue" />
                      <StatCard label="Pro Users" value={stats.users.pro} icon={Crown} color="amber" />
                      <StatCard label="Active (7d)" value={stats.users.active7d} icon={Activity} color="green" />
                    </div>

                    <div className="grid grid-cols-3 gap-4 mt-4">
                      <StatCard label="New Today" value={stats.users.newToday} icon={TrendingUp} color="green" />
                      <StatCard label="New This Week" value={stats.users.newThisWeek} icon={TrendingUp} color="blue" />
                      <StatCard label="New This Month" value={stats.users.newThisMonth} icon={TrendingUp} color="primary" />
                    </div>

                    {/* Signup Trend */}
                    {stats.users.signupTrend.length > 0 && (
                      <motion.div
                        initial={{ opacity: 0, y: 20 }}
                        animate={{ opacity: 1, y: 0 }}
                        transition={{ delay: 0.5 }}
                        className="mt-4"
                      >
                        <GlassCard>
                          <h3 className="text-sm font-medium text-themed-muted mb-3">
                            Signups (last 30 days)
                          </h3>
                          <div className="flex items-end gap-1 h-24">
                            {stats.users.signupTrend.map((d) => {
                              const max = Math.max(
                                ...stats.users.signupTrend.map((x) => x.count),
                                1
                              );
                              const pct = (d.count / max) * 100;
                              return (
                                <div
                                  key={d.date}
                                  className="flex-1 bg-blue-600/30 rounded-t hover:bg-blue-600/50 transition-colors relative group"
                                  style={{ height: `${Math.max(pct, 4)}%` }}
                                  title={`${d.date}: ${d.count}`}
                                >
                                  <div className="absolute -top-6 left-1/2 -translate-x-1/2 hidden group-hover:block text-xs text-themed bg-zinc-800 px-1.5 py-0.5 rounded whitespace-nowrap">
                                    {d.count}
                                  </div>
                                </div>
                              );
                            })}
                          </div>
                        </GlassCard>
                      </motion.div>
                    )}
                  </div>

                  {/* Posting Analytics */}
                  <div>
                    <h2 className="text-lg font-semibold text-themed mb-3 flex items-center gap-2">
                      <Send className="w-5 h-5 text-blue-400" />
                      Posting Analytics
                    </h2>
                    <div className="grid grid-cols-2 md:grid-cols-5 gap-4">
                      <StatCard label="Total Posts" value={stats.posts.total} icon={Send} color="blue" />
                      <StatCard label="Scheduled" value={stats.posts.scheduled} icon={Send} color="primary" />
                      <StatCard label="Published" value={stats.posts.published} icon={CheckCircle2} color="green" />
                      <StatCard label="Failed" value={stats.posts.failed} icon={AlertTriangle} color="red" />
                      <StatCard label="Avg / User" value={stats.posts.avgPerUser} icon={TrendingUp} color="amber" />
                    </div>

                    {/* Top Users */}
                    {stats.posts.topUsers.length > 0 && (
                      <motion.div
                        initial={{ opacity: 0, y: 20 }}
                        animate={{ opacity: 1, y: 0 }}
                        transition={{ delay: 0.55 }}
                        className="mt-4"
                      >
                        <GlassCard>
                          <h3 className="text-sm font-medium text-themed-muted mb-3">
                            Top 10 Most Active Users
                          </h3>
                          <div className="space-y-2">
                            {stats.posts.topUsers.map((u, i) => (
                              <div key={u.id} className="flex items-center gap-3 text-sm">
                                <span className="w-6 text-right text-themed-dim font-mono">#{i + 1}</span>
                                <span className="flex-1 text-themed truncate">{u.name || u.email}</span>
                                <button
                                  onClick={() => handleTogglePlan(u.id, u.plan)}
                                  disabled={togglingPlanId === u.id}
                                  className={`px-2 py-0.5 rounded-full text-xs font-medium cursor-pointer hover:opacity-80 transition-opacity disabled:opacity-50 ${
                                    u.plan === "PRO" ? "bg-amber-500/20 text-amber-300" : "bg-zinc-500/20 text-themed-muted"
                                  }`}
                                  title={`Click to set ${u.plan === "PRO" ? "FREE" : "PRO"}`}
                                >
                                  {togglingPlanId === u.id ? "..." : u.plan}
                                </button>
                                <button
                                  onClick={() => handleToggleOnboarding(u.id, u.onboardingCompleted)}
                                  disabled={togglingOnboardingId === u.id}
                                  className={`px-2 py-0.5 rounded-full text-xs font-medium cursor-pointer hover:opacity-80 transition-opacity disabled:opacity-50 ${
                                    u.onboardingCompleted ? "bg-green-500/20 text-green-400" : "bg-orange-500/20 text-orange-400"
                                  }`}
                                  title={`Onboarding ${u.onboardingCompleted ? "completed" : "not completed"} — click to ${u.onboardingCompleted ? "reset" : "mark complete"}`}
                                >
                                  {togglingOnboardingId === u.id ? "..." : u.onboardingCompleted ? "Onboarded" : "Not onboarded"}
                                </button>
                                <span className="text-themed-muted tabular-nums">{u.postCount} posts</span>
                              </div>
                            ))}
                          </div>
                        </GlassCard>
                      </motion.div>
                    )}
                  </div>

                  {/* Bot Analytics */}
                  <div>
                    <h2 className="text-lg font-semibold text-themed mb-3 flex items-center gap-2">
                      <Bot className="w-5 h-5 text-green-400" />
                      Engagement Bot
                    </h2>
                    <div className="grid grid-cols-3 gap-4">
                      <StatCard label="Total Sessions" value={stats.bot.totalSessions} icon={Bot} color="green" />
                      <StatCard label="Completed" value={stats.bot.completed} icon={CheckCircle2} color="blue" />
                      <StatCard label="Failed" value={stats.bot.failed} icon={AlertTriangle} color="red" />
                    </div>
                  </div>

                  {/* Revenue */}
                  <div>
                    <h2 className="text-lg font-semibold text-themed mb-3 flex items-center gap-2">
                      <DollarSign className="w-5 h-5 text-amber-400" />
                      Revenue
                    </h2>
                    <div className="grid grid-cols-2 gap-4">
                      <StatCard label="Active Subscriptions" value={stats.revenue.activeSubscriptions} icon={Crown} color="amber" />
                      <StatCard label="MRR" value={`$${stats.revenue.mrr}`} icon={DollarSign} color="green" />
                    </div>
                  </div>

                  {/* Brand Analytics */}
                  <div>
                    <h2 className="text-lg font-semibold text-themed mb-3 flex items-center gap-2">
                      <Building2 className="w-5 h-5 text-blue-400" />
                      Brand Analytics
                    </h2>
                    <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
                      <StatCard label="Total Brands" value={stats.brands.total} icon={Building2} color="secondary" />
                      <StatCard label="Total Payments" value={stats.brands.payments.total} icon={CreditCard} color="primary" />
                      <StatCard label="Pending Payments" value={stats.brands.payments.pending} icon={AlertTriangle} color="amber" />
                      <StatCard label="Sent Payments" value={stats.brands.payments.sent} icon={CheckCircle2} color="green" />
                    </div>

                    <div className="grid grid-cols-2 gap-4 mt-4">
                      <StatCard label="Total Payment Volume" value={`$${stats.brands.payments.totalVolume.toLocaleString()}`} icon={DollarSign} color="blue" />
                      <StatCard label="Sent Volume" value={`$${stats.brands.payments.sentVolume.toLocaleString()}`} icon={DollarSign} color="green" />
                    </div>

                    {/* Brand List */}
                    {stats.brands.brandList.length > 0 && (
                      <motion.div
                        initial={{ opacity: 0, y: 20 }}
                        animate={{ opacity: 1, y: 0 }}
                        transition={{ delay: 0.6 }}
                        className="mt-4"
                      >
                        <GlassCard>
                          <h3 className="text-sm font-medium text-themed-muted mb-3">Brands</h3>
                          <div className="space-y-3">
                            {stats.brands.brandList.map((b) => (
                              <div key={b.id} className="border border-themed rounded-lg p-3">
                                <div className="flex items-center justify-between mb-1">
                                  <span className="text-sm font-medium text-themed">{b.brandName || b.email}</span>
                                  <div className="flex items-center gap-2">
                                    <span className="text-xs text-themed-muted">{b.campaignCount} campaign{b.campaignCount !== 1 ? "s" : ""}</span>
                                    <button
                                      onClick={() => handleDeleteBrand(b.id)}
                                      disabled={deletingId === b.id}
                                      className="p-1 rounded-md text-red-400/60 hover:text-red-400 hover:bg-red-500/10 transition-colors disabled:opacity-50"
                                      title="Delete brand"
                                    >
                                      <Trash2 className="w-3.5 h-3.5" />
                                    </button>
                                  </div>
                                </div>
                                <span className="text-xs text-themed-dim">{b.email}</span>
                                {b.campaigns.length > 0 && (
                                  <div className="mt-2 flex flex-wrap gap-2">
                                    {b.campaigns.map((c) => (
                                      <span key={c.id} className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-blue-500/10 text-blue-300 text-xs">
                                        {c.name}
                                        <span className="text-blue-400/60">({c.postCount})</span>
                                      </span>
                                    ))}
                                  </div>
                                )}
                              </div>
                            ))}
                          </div>
                        </GlassCard>
                      </motion.div>
                    )}
                  </div>

                  {/* Inspiration / Public Creators */}
                  <div>
                    <div className="flex items-center justify-between mb-3">
                      <h2 className="text-lg font-semibold text-themed flex items-center gap-2">
                        <Sparkles className="w-5 h-5 text-amber-400" />
                        Public Creators (Inspiration)
                      </h2>
                      <button
                        onClick={handleBulkRefresh}
                        disabled={refreshingCreators}
                        className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-amber-600/20 hover:bg-amber-600/30 text-amber-400 text-xs font-medium transition-colors disabled:opacity-50"
                      >
                        {refreshingCreators ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        ) : (
                          <RefreshCw className="w-3.5 h-3.5" />
                        )}
                        Refresh All Creators
                      </button>
                    </div>

                    {refreshResult && (
                      <div className="mb-4 px-3 py-2 rounded-lg bg-emerald-500/10 text-emerald-400 text-sm">
                        {refreshResult}
                      </div>
                    )}

                    {/* Add Creator Form */}
                    <GlassCard className="mb-4">
                      <h3 className="text-sm font-medium text-themed-muted mb-3">Add Public Creator</h3>
                      <div className="flex items-center gap-3">
                        {/* Platform toggle */}
                        <div className="flex rounded-lg overflow-hidden border border-white/10">
                          <button
                            type="button"
                            onClick={() => setAddCreatorPlatform("INSTAGRAM")}
                            className={`flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium transition-colors ${
                              addCreatorPlatform === "INSTAGRAM"
                                ? "bg-blue-500/30 text-blue-300"
                                : "bg-white/5 text-themed-muted hover:bg-white/10"
                            }`}
                          >
                            <Instagram className="w-3.5 h-3.5" />
                            IG
                          </button>
                          <button
                            type="button"
                            onClick={() => setAddCreatorPlatform("TIKTOK")}
                            className={`flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium transition-colors ${
                              addCreatorPlatform === "TIKTOK"
                                ? "bg-zinc-400/30 text-zinc-200"
                                : "bg-white/5 text-themed-muted hover:bg-white/10"
                            }`}
                          >
                            <Activity className="w-3.5 h-3.5" />
                            TT
                          </button>
                        </div>
                        {/* Username input */}
                        <input
                          type="text"
                          placeholder="username"
                          value={addCreatorUsername}
                          onChange={(e) => setAddCreatorUsername(e.target.value.toLowerCase())}
                          onKeyDown={(e) => {
                            if (e.key === "Enter") handleAddCreator();
                          }}
                          className="flex-1 px-3 py-1.5 rounded-lg bg-white/5 border border-white/10 text-sm text-themed placeholder:text-themed-dim focus:outline-none focus:border-blue-500/50"
                        />
                        {/* Add button */}
                        <button
                          onClick={handleAddCreator}
                          disabled={addingCreator || !addCreatorUsername.trim()}
                          className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-600/20 hover:bg-emerald-600/30 text-emerald-400 text-xs font-medium transition-colors disabled:opacity-50"
                        >
                          {addingCreator ? (
                            <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          ) : (
                            <Plus className="w-3.5 h-3.5" />
                          )}
                          Add
                        </button>
                      </div>
                    </GlassCard>

                    {inspirationStats ? (
                      <>
                        <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
                          <StatCard label="Total Creators" value={inspirationStats.stats.totalCreators} icon={Users} color="amber" />
                          <StatCard label="Total Videos" value={inspirationStats.stats.totalVideos} icon={Sparkles} color="blue" />
                          <StatCard label="Scraped (24h)" value={inspirationStats.stats.recentlyScraped} icon={CheckCircle2} color="green" />
                          <StatCard label="With Errors" value={inspirationStats.stats.withErrors} icon={AlertTriangle} color="red" />
                        </div>

                        <div className="grid grid-cols-3 gap-4 mt-4">
                          <StatCard label="Instagram Creators" value={inspirationStats.stats.igCreators} icon={Instagram} color="secondary" />
                          <StatCard label="TikTok Creators" value={inspirationStats.stats.ttCreators} icon={Activity} color="primary" />
                          <StatCard label="Campaigns Using" value={inspirationStats.stats.campaignsUsingInspiration} icon={BarChart3} color="green" />
                        </div>

                        {/* Creator list */}
                        {inspirationStats.creators.length > 0 && (
                          <motion.div
                            initial={{ opacity: 0, y: 20 }}
                            animate={{ opacity: 1, y: 0 }}
                            transition={{ delay: 0.65 }}
                            className="mt-4"
                          >
                            <GlassCard>
                              <h3 className="text-sm font-medium text-themed-muted mb-3">
                                Public Creators ({inspirationStats.creators.length})
                              </h3>
                              <div className="space-y-2 max-h-80 overflow-y-auto">
                                {inspirationStats.creators.map((c) => (
                                  <div key={c.id} className="flex items-center gap-3 text-sm py-1.5">
                                    <span className={`px-1.5 py-0.5 rounded text-[10px] font-bold uppercase ${
                                      c.platform === "INSTAGRAM" ? "bg-blue-500/20 text-blue-300" : "bg-zinc-500/20 text-themed-muted"
                                    }`}>
                                      {c.platform === "INSTAGRAM" ? "IG" : "TT"}
                                    </span>
                                    <span className="text-themed flex-1 truncate">@{c.username}</span>
                                    <span className="text-themed-muted tabular-nums text-xs">{c.videoCount} videos</span>
                                    <span className="text-themed-dim text-xs">{c.usedByCampaigns} campaign{c.usedByCampaigns !== 1 ? "s" : ""}</span>
                                    {c.scrapeError ? (
                                      <span title={c.scrapeError ?? undefined}>
                                        <AlertTriangle className="w-3.5 h-3.5 text-red-400 flex-shrink-0" />
                                      </span>
                                    ) : c.lastScrapedAt ? (
                                      <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 flex-shrink-0" />
                                    ) : (
                                      <span className="w-3.5 h-3.5 rounded-full bg-zinc-600 flex-shrink-0" />
                                    )}
                                    {/* Sync button */}
                                    <button
                                      onClick={() => handleSyncCreator(c.id)}
                                      disabled={syncingCreatorId === c.id}
                                      className="p-1 rounded hover:bg-white/10 text-themed-muted hover:text-blue-400 transition-colors disabled:opacity-50"
                                      title="Sync this creator"
                                    >
                                      {syncingCreatorId === c.id ? (
                                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                      ) : (
                                        <RefreshCw className="w-3.5 h-3.5" />
                                      )}
                                    </button>
                                    {/* Delete button */}
                                    <button
                                      onClick={() => {
                                        if (confirm(`Delete @${c.username} (${c.platform})? This will remove all their videos and inspiration links.`)) {
                                          handleDeleteCreator(c.id);
                                        }
                                      }}
                                      disabled={deletingCreatorId === c.id}
                                      className="p-1 rounded hover:bg-white/10 text-themed-muted hover:text-red-400 transition-colors disabled:opacity-50"
                                      title="Delete this creator"
                                    >
                                      {deletingCreatorId === c.id ? (
                                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                      ) : (
                                        <Trash2 className="w-3.5 h-3.5" />
                                      )}
                                    </button>
                                  </div>
                                ))}
                              </div>
                            </GlassCard>
                          </motion.div>
                        )}
                      </>
                    ) : (
                      <div className="text-sm text-themed-muted">
                        Loading inspiration stats...
                      </div>
                    )}
                  </div>
                </>
              )}
            </motion.div>
          ) : activeTab === "settings" ? (
            <motion.div
              key="settings"
              initial={{ opacity: 0, y: 10 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -10 }}
              className="space-y-6"
            >
              {!settingsForm ? (
                <div className="text-center py-20 text-themed-muted">
                  Loading settings...
                </div>
              ) : (
                <GlassCard className="max-w-2xl">
                  <h2 className="text-lg font-semibold text-themed mb-6 flex items-center gap-2">
                    <Settings className="w-5 h-5 text-blue-500" />
                    Site-Wide Settings
                  </h2>

                  <div className="space-y-5">
                    {/* Engagement Bot Timing */}
                    <div className="space-y-3">
                      <h3 className="text-sm font-medium text-themed-muted uppercase tracking-wide">
                        Engagement Bot
                      </h3>
                      <div className="grid grid-cols-2 gap-4">
                        <SettingField
                          label="Pre-post scroll (min)"
                          value={settingsForm.prePostScrollMin}
                          onChange={(v) => setSettingsForm({ ...settingsForm, prePostScrollMin: v })}
                        />
                        <SettingField
                          label="Post-post scroll (min)"
                          value={settingsForm.postPostScrollMin}
                          onChange={(v) => setSettingsForm({ ...settingsForm, postPostScrollMin: v })}
                        />
                      </div>
                    </div>

                    {/* Dashboard Refreshes */}
                    <div className="space-y-3">
                      <h3 className="text-sm font-medium text-themed-muted uppercase tracking-wide">
                        Dashboard Refreshes
                      </h3>
                      <div className="grid grid-cols-2 gap-4">
                        <SettingField
                          label="Free plan max/day"
                          value={settingsForm.maxFreeRefreshes}
                          onChange={(v) => setSettingsForm({ ...settingsForm, maxFreeRefreshes: v })}
                        />
                        <SettingField
                          label="Pro plan max/day"
                          value={settingsForm.maxProRefreshes}
                          onChange={(v) => setSettingsForm({ ...settingsForm, maxProRefreshes: v })}
                        />
                      </div>
                    </div>

                    {/* View Freeze */}
                    <div className="space-y-3">
                      <h3 className="text-sm font-medium text-themed-muted uppercase tracking-wide">
                        View Tracking
                      </h3>
                      <SettingField
                        label="Freeze views after (days)"
                        value={settingsForm.viewFreezeDays}
                        onChange={(v) => setSettingsForm({ ...settingsForm, viewFreezeDays: v })}
                      />
                    </div>

                    {/* Inspiration Settings */}
                    <div className="space-y-3">
                      <h3 className="text-sm font-medium text-themed-muted uppercase tracking-wide">
                        Inspiration (Public Creators)
                      </h3>
                      <label className="flex items-center gap-3 cursor-pointer">
                        <div
                          className={`w-11 h-6 rounded-full transition-colors relative ${
                            settingsForm.inspirationAutoRefresh ? "bg-emerald-500" : "bg-zinc-600"
                          }`}
                          onClick={() => setSettingsForm({ ...settingsForm, inspirationAutoRefresh: !settingsForm.inspirationAutoRefresh })}
                        >
                          <div className={`absolute top-0.5 w-5 h-5 rounded-full bg-white transition-transform ${
                            settingsForm.inspirationAutoRefresh ? "translate-x-[22px]" : "translate-x-0.5"
                          }`} />
                        </div>
                        <span className="text-sm text-themed">Daily auto-refresh</span>
                      </label>
                      <div className="grid grid-cols-2 gap-4">
                        <SettingField
                          label="Refresh hour (0-23)"
                          value={settingsForm.inspirationRefreshHour}
                          onChange={(v) => setSettingsForm({ ...settingsForm, inspirationRefreshHour: Math.max(0, Math.min(23, v)) })}
                        />
                        <SettingField
                          label="Max creators per run"
                          value={settingsForm.inspirationMaxScrapePerRun}
                          onChange={(v) => setSettingsForm({ ...settingsForm, inspirationMaxScrapePerRun: v })}
                        />
                      </div>
                    </div>

                    {/* Maintenance Mode */}
                    <div className="space-y-3">
                      <h3 className="text-sm font-medium text-themed-muted uppercase tracking-wide">
                        System
                      </h3>
                      <label className="flex items-center gap-3 cursor-pointer">
                        <div
                          className={`w-11 h-6 rounded-full transition-colors relative ${
                            settingsForm.maintenanceMode ? "bg-red-500" : "bg-zinc-600"
                          }`}
                          onClick={() => setSettingsForm({ ...settingsForm, maintenanceMode: !settingsForm.maintenanceMode })}
                        >
                          <div className={`absolute top-0.5 w-5 h-5 rounded-full bg-white transition-transform ${
                            settingsForm.maintenanceMode ? "translate-x-[22px]" : "translate-x-0.5"
                          }`} />
                        </div>
                        <span className="text-sm text-themed">Maintenance Mode</span>
                        {settingsForm.maintenanceMode && (
                          <span className="text-xs text-red-400 font-medium">Bot sessions disabled</span>
                        )}
                      </label>
                    </div>
                  </div>

                  {/* Save button */}
                  <div className="mt-8 flex items-center gap-3">
                    <button
                      onClick={handleSaveSettings}
                      disabled={saving}
                      className="px-6 py-2.5 rounded-xl bg-blue-700 hover:bg-blue-600 text-white text-sm font-medium transition-colors disabled:opacity-50 flex items-center gap-2"
                    >
                      <Save className="w-4 h-4" />
                      {saving ? "Saving..." : "Save Settings"}
                    </button>
                    {saveSuccess && (
                      <motion.span
                        initial={{ opacity: 0, x: -10 }}
                        animate={{ opacity: 1, x: 0 }}
                        className="text-sm text-emerald-400 flex items-center gap-1"
                      >
                        <CheckCircle2 className="w-4 h-4" />
                        Saved
                      </motion.span>
                    )}
                  </div>
                </GlassCard>
              )}
            </motion.div>
          ) : activeTab === "debug" ? (
            <motion.div
              key="debug"
              initial={{ opacity: 0, y: 10 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -10 }}
              className="space-y-6"
            >
              {/* Summary cards */}
              {debugData && (
                <div className="grid grid-cols-2 md:grid-cols-5 gap-4">
                  <StatCard label="Total" value={debugData.summary.total} icon={Bug} color="primary" />
                  <StatCard label="Open" value={debugData.summary.open} icon={AlertTriangle} color="red" />
                  <StatCard label="In Progress" value={debugData.summary.inProgress} icon={Clock} color="amber" />
                  <StatCard label="Resolved" value={debugData.summary.resolved} icon={CheckCircle2} color="green" />
                  <StatCard label="Dismissed" value={debugData.summary.dismissed} icon={EyeOff} color="blue" />
                </div>
              )}

              {/* Filter bar */}
              <div className="flex items-center gap-2">
                {["", "OPEN", "IN_PROGRESS", "RESOLVED", "DISMISSED"].map((f) => (
                  <button
                    key={f}
                    onClick={() => { setDebugFilter(f); setDebugPage(1); loadDebugRequests(f, 1); }}
                    className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-all ${
                      debugFilter === f
                        ? "bg-blue-600/20 text-blue-400"
                        : "text-themed-muted hover:text-themed hover:bg-white/5"
                    }`}
                  >
                    {f === "" ? "All" : f === "IN_PROGRESS" ? "In Progress" : f.charAt(0) + f.slice(1).toLowerCase()}
                  </button>
                ))}
                <button
                  onClick={() => loadDebugRequests()}
                  className="ml-auto flex items-center gap-1 px-3 py-1.5 rounded-lg bg-blue-600/20 hover:bg-blue-600/30 text-blue-400 text-xs font-medium transition-colors"
                >
                  <RefreshCw className="w-3 h-3" />
                  Refresh
                </button>
              </div>

              {/* Request list */}
              {!debugData ? (
                <div className="text-center py-20 text-themed-muted">Loading debug requests...</div>
              ) : debugData.requests.length === 0 ? (
                <div className="text-center py-20">
                  <Bug className="w-10 h-10 text-themed-dim mx-auto mb-3" />
                  <p className="text-themed-muted">No debug requests found</p>
                </div>
              ) : (
                <div className="space-y-3">
                  {debugData.requests.map((dr) => {
                    const isExpanded = expandedDebugId === dr.id;
                    const isUpdating = updatingDebugId === dr.id;
                    const statusColors: Record<string, string> = {
                      OPEN: "bg-red-500/15 text-red-400 border-red-500/30",
                      IN_PROGRESS: "bg-amber-500/15 text-amber-400 border-amber-500/30",
                      RESOLVED: "bg-emerald-500/15 text-emerald-400 border-emerald-500/30",
                      DISMISSED: "bg-zinc-500/15 text-themed-muted border-zinc-500/30",
                    };

                    return (
                      <GlassCard key={dr.id} className="!p-0 overflow-hidden">
                        {/* Header row */}
                        <button
                          onClick={() => setExpandedDebugId(isExpanded ? null : dr.id)}
                          className="w-full text-left px-4 py-3 flex items-center gap-3 hover:bg-black/[0.03] dark:hover:bg-white/[0.03] transition-colors"
                        >
                          <ChevronDown className={`w-4 h-4 text-themed-dim shrink-0 transition-transform ${isExpanded ? "rotate-180" : ""}`} />
                          <div className="flex-1 min-w-0">
                            <p className="text-sm text-themed truncate">{dr.errorMessage}</p>
                            <div className="flex items-center gap-3 mt-1 text-xs text-themed-dim">
                              <span>{dr.userEmail}</span>
                              <span>{new Date(dr.occurredAt).toLocaleString()}</span>
                              <span className={`px-1.5 py-0.5 rounded text-[10px] font-bold uppercase ${dr.userPlan === "PRO" ? "bg-amber-500/20 text-amber-300" : "bg-zinc-500/20 text-themed-muted"}`}>
                                {dr.userPlan}
                              </span>
                            </div>
                          </div>
                          <span className={`shrink-0 px-2 py-1 rounded-lg border text-xs font-medium ${statusColors[dr.status] ?? ""}`}>
                            {dr.status === "IN_PROGRESS" ? "In Progress" : dr.status.charAt(0) + dr.status.slice(1).toLowerCase()}
                          </span>
                        </button>

                        {/* Expanded details */}
                        {isExpanded && (
                          <div className="border-t border-themed px-4 py-4 space-y-4">
                            <div className="rounded-lg bg-red-500/5 border border-red-500/15 p-3">
                              <span className="block text-[10px] font-medium text-red-400/80 uppercase mb-1">Error Message</span>
                              <p className="text-sm text-themed break-all">{dr.errorMessage}</p>
                            </div>

                            {dr.userNote && (
                              <div className="rounded-lg bg-blue-500/5 border border-blue-500/15 p-3">
                                <span className="block text-[10px] font-medium text-blue-400/80 uppercase mb-1">User Description</span>
                                <p className="text-sm text-themed">{dr.userNote}</p>
                              </div>
                            )}

                            <div>
                              <span className="block text-[10px] font-medium text-themed-dim uppercase mb-2">User Context</span>
                              <div className="grid grid-cols-2 md:grid-cols-4 gap-2">
                                <DebugContextPill label="User" value={dr.userName ?? dr.userEmail} />
                                <DebugContextPill label="Plan" value={dr.userPlan} />
                                <DebugContextPill label="Account Age" value={`${dr.accountAge}d`} />
                                <DebugContextPill label="Posts" value={String(dr.totalPosts)} />
                                <DebugContextPill label="Videos" value={String(dr.totalVideos)} />
                                <DebugContextPill label="Accounts" value={String(dr.connectedAccounts)} />
                                <DebugContextPill label="Campaigns" value={String(dr.totalCampaigns)} />
                                <DebugContextPill label="Occurred" value={new Date(dr.occurredAt).toLocaleString()} />
                              </div>
                            </div>

                            <div className="grid grid-cols-1 gap-2">
                              <div className="flex items-center gap-2 text-xs text-themed-dim">
                                <ExternalLink className="w-3 h-3 shrink-0" />
                                <span className="truncate">{dr.pageUrl}</span>
                              </div>
                              {dr.userAgent && (
                                <div className="text-xs text-themed-dim truncate">{dr.userAgent}</div>
                              )}
                            </div>

                            {Array.isArray(dr.errorLogs) && dr.errorLogs.length > 0 && (
                              <div>
                                <span className="block text-[10px] font-medium text-red-400/80 uppercase mb-2">
                                  Error Log ({dr.errorLogs.length} entries)
                                </span>
                                <div className="rounded-lg bg-black/20 dark:bg-black/40 border border-themed overflow-hidden max-h-64 overflow-y-auto">
                                  {(dr.errorLogs as { timestamp: string; type: string; message: string; stack?: string; url?: string; status?: number }[]).map((log, i) => {
                                    const typeColors: Record<string, string> = {
                                      fetch: "text-amber-400 bg-amber-500/10",
                                      console: "text-red-400 bg-red-500/10",
                                      error: "text-red-400 bg-red-500/10",
                                      rejection: "text-purple-400 bg-purple-500/10",
                                    };
                                    return (
                                      <div key={i} className="px-3 py-2 border-b border-themed last:border-0 text-xs">
                                        <div className="flex items-center gap-2 mb-1">
                                          <span className={`px-1.5 py-0.5 rounded text-[10px] font-bold uppercase ${typeColors[log.type] ?? "text-themed-muted bg-white/5"}`}>
                                            {log.type}
                                          </span>
                                          {log.status && <span className="text-amber-400 font-mono">{log.status}</span>}
                                          {log.url && <span className="text-themed-dim font-mono truncate">{log.url}</span>}
                                          <span className="text-themed-dim ml-auto shrink-0">{new Date(log.timestamp).toLocaleTimeString()}</span>
                                        </div>
                                        <p className="text-themed-muted font-mono break-all">{log.message}</p>
                                        {log.stack && (
                                          <pre className="mt-1 text-[10px] text-themed-dim font-mono whitespace-pre-wrap break-all max-h-24 overflow-y-auto">
                                            {log.stack}
                                          </pre>
                                        )}
                                      </div>
                                    );
                                  })}
                                </div>
                              </div>
                            )}

                            <div>
                              <label className="block text-[10px] font-medium text-themed-dim uppercase mb-1">Admin Note</label>
                              <textarea
                                defaultValue={dr.adminNote ?? ""}
                                rows={2}
                                placeholder="Add internal notes about this issue..."
                                className="glass-input w-full px-3 py-2 text-sm resize-none"
                                onBlur={(e) => {
                                  const val = e.target.value.trim();
                                  if (val !== (dr.adminNote ?? "")) {
                                    handleUpdateDebugRequest(dr.id, { adminNote: val });
                                  }
                                }}
                              />
                            </div>

                            <div className="flex items-center gap-2 pt-1">
                              <span className="text-xs text-themed-dim mr-1">Set status:</span>
                              {(["OPEN", "IN_PROGRESS", "RESOLVED", "DISMISSED"] as const).map((s) => (
                                <button
                                  key={s}
                                  disabled={dr.status === s || isUpdating}
                                  onClick={() => handleUpdateDebugRequest(dr.id, { status: s })}
                                  className={`px-2.5 py-1 rounded-lg text-xs font-medium transition-all disabled:opacity-30 ${
                                    dr.status === s
                                      ? statusColors[s]
                                      : "text-themed-muted hover:bg-white/5 border border-themed"
                                  }`}
                                >
                                  {isUpdating ? "..." : s === "IN_PROGRESS" ? "In Progress" : s.charAt(0) + s.slice(1).toLowerCase()}
                                </button>
                              ))}
                            </div>
                          </div>
                        )}
                      </GlassCard>
                    );
                  })}

                  {/* Pagination */}
                  {debugData.total > debugData.limit && (
                    <div className="flex items-center justify-center gap-3 pt-4">
                      <button
                        disabled={debugData.page <= 1}
                        onClick={() => { const p = debugData.page - 1; setDebugPage(p); loadDebugRequests(undefined, p); }}
                        className="px-3 py-1.5 rounded-lg text-sm text-themed-muted hover:text-themed hover:bg-white/5 disabled:opacity-30"
                      >
                        Previous
                      </button>
                      <span className="text-xs text-themed-dim">
                        Page {debugData.page} of {Math.ceil(debugData.total / debugData.limit)}
                      </span>
                      <button
                        disabled={debugData.page >= Math.ceil(debugData.total / debugData.limit)}
                        onClick={() => { const p = debugData.page + 1; setDebugPage(p); loadDebugRequests(undefined, p); }}
                        className="px-3 py-1.5 rounded-lg text-sm text-themed-muted hover:text-themed hover:bg-white/5 disabled:opacity-30"
                      >
                        Next
                      </button>
                    </div>
                  )}
                </div>
              )}
            </motion.div>
          ) : null}
        </AnimatePresence>
      </div>
    </div>
  );
}

// ─── Debug Context Pill ─────────────────────────────────────────────────────

function DebugContextPill({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-lg bg-black/5 dark:bg-white/5 border border-themed px-2.5 py-1.5">
      <span className="block text-[10px] text-themed-dim uppercase">{label}</span>
      <span className="text-xs text-themed font-medium truncate block">{value}</span>
    </div>
  );
}

// ─── Setting Field Component ─────────────────────────────────────────────────

function SettingField({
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
