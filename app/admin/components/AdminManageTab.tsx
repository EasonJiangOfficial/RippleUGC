"use client";

import { useState } from "react";
import { motion } from "framer-motion";
import { GlassCard } from "@/components/ui/GlassCard";
import { Badge } from "@/components/ui/Badge";
import { COMMUNITY_ORG_TYPE } from "@/lib/community/constants";
import {
  Users,
  Building2,
  Users2,
  Plus,
  Trash2,
  Loader2,
  Globe,
  Image,
  Palette,
  Eye,
  EyeOff,
} from "lucide-react";
import type { AdminStats } from "./AdminUI";

type OrgTypeOption = "BRAND" | "COMMUNITY";

// ─── Props ──────────────────────────────────────────────────────────────────

interface AdminManageTabProps {
  stats: AdminStats | null;
  deletingId: string | null;
  togglingPlanId: string | null;
  togglingAdminRoleId: string | null;
  togglingOnboardingId: string | null;
  currentUserId: string | null;
  onDeleteBrand: (id: string) => void;
  onDeleteUser: (id: string) => void;
  onTogglePlan: (userId: string, currentPlan: string) => void;
  onToggleAdminRole: (userId: string, currentRole: string) => void;
  onToggleOnboarding: (userId: string, currentValue: boolean) => void;
  onSetTrialDays: (userId: string, days: number) => void;
  onCreateBrand: (form: {
    email: string;
    password: string;
    brandName: string;
    brandWebsite: string;
    brandLogo: string;
    primaryColor: string;
    secondaryColor: string;
    orgType: OrgTypeOption;
  }) => Promise<{ success: boolean; error?: string; brandName?: string }>;
  onLoadStats: () => void;
}

// ─── Component ──────────────────────────────────────────────────────────────

export default function AdminManageTab({
  stats,
  deletingId,
  togglingPlanId,
  togglingAdminRoleId,
  togglingOnboardingId,
  currentUserId,
  onDeleteBrand,
  onDeleteUser,
  onTogglePlan,
  onToggleAdminRole,
  onToggleOnboarding,
  onSetTrialDays,
  onCreateBrand,
  onLoadStats,
}: AdminManageTabProps) {
  // Brand creation local state
  const [showCreateBrand, setShowCreateBrand] = useState(false);
  const [brandForm, setBrandForm] = useState<{
    email: string;
    password: string;
    brandName: string;
    brandWebsite: string;
    brandLogo: string;
    primaryColor: string;
    secondaryColor: string;
    orgType: OrgTypeOption;
  }>({
    email: "",
    password: "",
    brandName: "",
    brandWebsite: "",
    brandLogo: "",
    primaryColor: "#3B82F6",
    secondaryColor: "#06B6D4",
    orgType: "BRAND",
  });
  const [creatingBrand, setCreatingBrand] = useState(false);
  const [brandCreateMsg, setBrandCreateMsg] = useState<{ type: "success" | "error"; text: string } | null>(null);
  const [showBrandPassword, setShowBrandPassword] = useState(false);

  const isCommunity = brandForm.orgType === COMMUNITY_ORG_TYPE;
  const accountNoun = isCommunity ? "Community" : "Brand";

  const handleCreateBrand = async () => {
    if (!brandForm.email || !brandForm.password || !brandForm.brandName) {
      setBrandCreateMsg({ type: "error", text: `Email, password, and ${accountNoun.toLowerCase()} name are required.` });
      return;
    }
    setCreatingBrand(true);
    setBrandCreateMsg(null);
    try {
      const result = await onCreateBrand(brandForm);
      if (!result.success) {
        setBrandCreateMsg({ type: "error", text: result.error ?? `Failed to create ${accountNoun.toLowerCase()}` });
      } else {
        setBrandCreateMsg({ type: "success", text: `${accountNoun} "${result.brandName}" created successfully.` });
        // Keep the chosen org type so creating several of the same kind in a
        // row doesn't reset the toggle back to Brand each time.
        setBrandForm({ email: "", password: "", brandName: "", brandWebsite: "", brandLogo: "", primaryColor: "#3B82F6", secondaryColor: "#06B6D4", orgType: brandForm.orgType });
        setShowBrandPassword(false);
        onLoadStats();
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : `Failed to create ${accountNoun.toLowerCase()}`;
      setBrandCreateMsg({ type: "error", text: msg });
    } finally {
      setCreatingBrand(false);
    }
  };

  return (
    <motion.div
      key="manage"
      initial={{ opacity: 0, y: 10 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, y: -10 }}
      className="space-y-6"
    >
      {/* ── Create Brand / Community ──────────────────────────── */}
      <GlassCard className="max-w-2xl">
        <div className="flex items-center justify-between mb-4">
          <h2 className="text-lg font-semibold text-themed flex items-center gap-2">
            {isCommunity ? (
              <Users2 className="w-5 h-5 text-violet-400" />
            ) : (
              <Building2 className="w-5 h-5 text-blue-400" />
            )}
            Create {accountNoun} Account
          </h2>
          <button
            onClick={() => { setShowCreateBrand(!showCreateBrand); setBrandCreateMsg(null); }}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-blue-600/20 hover:bg-blue-600/30 text-blue-400 text-xs font-medium transition-colors"
          >
            <Plus className="w-3.5 h-3.5" />
            {showCreateBrand ? "Cancel" : `New ${accountNoun}`}
          </button>
        </div>

        {showCreateBrand && (
          <div className="space-y-4">
            {/* Account type toggle — Brand vs Community. A Community is still a
                BRAND-role user flagged metrics-only via orgType=COMMUNITY. */}
            <div>
              <label className="block text-xs text-themed-muted mb-1.5">Account Type</label>
              <div className="inline-flex rounded-lg border border-themed p-0.5">
                {(["BRAND", "COMMUNITY"] as const).map((opt) => {
                  const active = brandForm.orgType === opt;
                  const Icon = opt === "COMMUNITY" ? Users2 : Building2;
                  return (
                    <button
                      key={opt}
                      type="button"
                      onClick={() => { setBrandForm({ ...brandForm, orgType: opt }); setBrandCreateMsg(null); }}
                      className={`flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-medium transition-colors ${
                        active
                          ? "bg-blue-600/20 text-blue-400"
                          : "text-themed-muted hover:text-themed"
                      }`}
                    >
                      <Icon className="w-3.5 h-3.5" />
                      {opt === "COMMUNITY" ? "Community" : "Brand"}
                    </button>
                  );
                })}
              </div>
              <p className="mt-1.5 text-[11px] text-themed-dim">
                {isCommunity
                  ? "Metrics-only leader org (no posting, payouts, or pay-cycles)."
                  : "Full brand suite — campaigns, posting, and creator payouts."}
              </p>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label className="block text-xs text-themed-muted mb-1.5">{accountNoun} Name *</label>
                <input
                  value={brandForm.brandName}
                  onChange={(e) => setBrandForm({ ...brandForm, brandName: e.target.value })}
                  className="glass-input w-full h-10 px-3 text-sm"
                  placeholder={isCommunity ? "Creator Catalyst" : "Acme Corp"}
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
              {creatingBrand ? "Creating..." : `Create ${accountNoun} Account`}
            </button>
          </div>
        )}
      </GlassCard>

      {/* ── Brand / Community Lists ───────────────────────────── */}
      {stats && stats.brands.brandList.length > 0 && (() => {
        // Split the single list into Communities (orgType=COMMUNITY) and
        // Brands (everything else) so each type gets its own labelled section.
        const communities = stats.brands.brandList.filter((b) => b.orgType === COMMUNITY_ORG_TYPE);
        const brandsOnly = stats.brands.brandList.filter((b) => b.orgType !== COMMUNITY_ORG_TYPE);

        const renderRow = (b: AdminStats["brands"]["brandList"][number]) => {
          const community = b.orgType === COMMUNITY_ORG_TYPE;
          return (
            <div key={b.id} className="flex items-center justify-between p-3 rounded-lg border border-themed hover:bg-black/[0.03] dark:hover:bg-white/[0.03] transition-colors">
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="text-sm font-medium text-themed">{b.brandName || "Unnamed"}</span>
                  <Badge variant={community ? "default" : "glass"} className={community ? "bg-violet-500/20 text-violet-600 dark:text-violet-300 border-violet-500/30" : undefined}>
                    {community ? "Community" : "Brand"}
                  </Badge>
                  <span className="text-xs text-themed-dim">{b.campaignCount} campaign{b.campaignCount !== 1 ? "s" : ""}</span>
                </div>
                <span className="text-xs text-themed-dim">{b.email}</span>
              </div>
              <div className="flex items-center gap-2">
                <button
                  onClick={() => onToggleOnboarding(b.id, b.onboardingCompleted)}
                  disabled={togglingOnboardingId === b.id}
                  className={`px-2 py-0.5 rounded-full text-xs font-medium cursor-pointer hover:opacity-80 transition-opacity disabled:opacity-50 ${
                    b.onboardingCompleted ? "bg-green-500/20 text-green-400" : "bg-orange-500/20 text-orange-400"
                  }`}
                  title={`Onboarding ${b.onboardingCompleted ? "completed" : "not completed"} — click to ${b.onboardingCompleted ? "reset" : "mark complete"}`}
                >
                  {togglingOnboardingId === b.id ? "..." : b.onboardingCompleted ? "Onboarded" : "Onboarding"}
                </button>
                <button
                  onClick={() => onDeleteBrand(b.id)}
                  disabled={deletingId === b.id}
                  className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-red-400/70 hover:text-red-400 hover:bg-red-500/10 text-xs font-medium transition-colors disabled:opacity-50"
                >
                  {deletingId === b.id ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Trash2 className="w-3.5 h-3.5" />}
                  Delete
                </button>
              </div>
            </div>
          );
        };

        return (
          <>
            {brandsOnly.length > 0 && (
              <GlassCard>
                <h2 className="text-lg font-semibold text-themed mb-4 flex items-center gap-2">
                  <Building2 className="w-5 h-5 text-blue-400" />
                  Brands ({brandsOnly.length})
                </h2>
                <div className="space-y-3">{brandsOnly.map(renderRow)}</div>
              </GlassCard>
            )}

            {communities.length > 0 && (
              <GlassCard>
                <h2 className="text-lg font-semibold text-themed mb-4 flex items-center gap-2">
                  <Users2 className="w-5 h-5 text-violet-400" />
                  Communities ({communities.length})
                </h2>
                <div className="space-y-3">{communities.map(renderRow)}</div>
              </GlassCard>
            )}
          </>
        );
      })()}

      {/* ── Creator List ──────────────────────────────────────── */}
      {stats && stats.posts.topUsers.length > 0 && (
        <GlassCard>
          <h2 className="text-lg font-semibold text-themed mb-4 flex items-center gap-2">
            <Users className="w-5 h-5 text-blue-400" />
            Creators ({stats.posts.allUsers.length})
          </h2>
          <div className="space-y-2">
            {stats.posts.allUsers.map((u) => (
              <div key={u.id} className="flex items-center gap-3 p-2.5 rounded-lg hover:bg-black/[0.03] dark:hover:bg-white/[0.03] transition-colors">
                <span className="flex-1 text-sm text-themed truncate">
                  {u.name || u.email}
                </span>
                <span className="text-xs text-themed-dim">{u.email}</span>
                <button
                  onClick={() => onTogglePlan(u.id, u.plan)}
                  disabled={togglingPlanId === u.id}
                  className={`px-2 py-0.5 rounded-full text-xs font-medium cursor-pointer hover:opacity-80 transition-opacity disabled:opacity-50 ${
                    u.plan === "ADMIN" ? "bg-red-500/20 text-red-300" : u.plan === "MAX" ? "bg-violet-500/20 text-violet-300" : u.plan === "PRO" ? "bg-amber-500/20 text-amber-300" : "bg-zinc-500/20 text-themed-muted"
                  }`}
                  title={`Plan (billing tier) — click to cycle: ${u.plan} → ${u.plan === "FREE" ? "PRO" : u.plan === "PRO" ? "ADMIN" : "FREE"}`}
                >
                  {togglingPlanId === u.id ? "..." : u.trialUser ? "TRIAL" : u.plan}
                </button>
                <button
                  onClick={() => onToggleAdminRole(u.id, u.adminRole)}
                  disabled={togglingAdminRoleId === u.id}
                  className={`px-2 py-0.5 rounded-full text-xs font-medium cursor-pointer hover:opacity-80 transition-opacity disabled:opacity-50 ${
                    u.adminRole === "ADMIN"
                      ? "bg-purple-500/20 text-purple-300"
                      : "bg-zinc-500/20 text-themed-dim"
                  }`}
                  title={`Admin role (platform permission, separate from plan) — click to flip ${u.adminRole} → ${u.adminRole === "ADMIN" ? "USER" : "ADMIN"}${u.id === currentUserId ? ". WARNING: this is YOUR account — demoting locks you out of /admin." : ""}`}
                >
                  {togglingAdminRoleId === u.id ? "..." : u.adminRole === "ADMIN" ? "★ ADMIN" : "user"}
                </button>
                <button
                  onClick={() => {
                    const input = prompt(
                      `Set trial days for ${u.name || u.email}\nCurrent: ${u.trialUser ? u.trialDaysLeft + " days left" : u.trialEndsAt ? "expired" : "no trial"}\n\nEnter number of days (0 to expire):`,
                      String(u.trialDaysLeft ?? 7)
                    );
                    if (input === null) return;
                    const days = parseInt(input, 10);
                    if (isNaN(days) || days < 0) return;
                    onSetTrialDays(u.id, days);
                  }}
                  className={`px-1.5 py-0.5 rounded-full text-[10px] font-medium cursor-pointer hover:opacity-80 transition-opacity ${
                    u.trialUser ? "bg-emerald-500/20 text-emerald-400" : "bg-zinc-500/20 text-themed-dim"
                  }`}
                  title="Click to set trial days"
                >
                  {u.trialUser ? `${u.trialDaysLeft}d trial` : "Set trial"}
                </button>
                <button
                  onClick={() => onToggleOnboarding(u.id, u.onboardingCompleted)}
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
                  onClick={() => onDeleteUser(u.id)}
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
  );
}
