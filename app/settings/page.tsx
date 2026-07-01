"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { useSession } from "next-auth/react";
import { fullLogout } from "@/lib/auth/logout";
import { GlassCard } from "@/components/ui/GlassCard";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { Badge } from "@/components/ui/Badge";
import { Spinner } from "@/components/ui/Spinner";
import { PasswordSection } from "@/components/settings/PasswordSection";
import { ConnectPayoutsCard } from "@/components/creator/ConnectPayoutsCard";
import { useToast } from "@/lib/toast-context";
import { useTheme } from "@/lib/theme-context";
import {
  User,
  Mail,
  Shield,
  Trash2,
  Instagram,
  Share2,
  Crown,
  CalendarDays,
  Sun,
  Moon,
  Camera,
  X,
  RotateCcw,
  Bell,
  Sparkles,
} from "lucide-react";
import { format } from "date-fns";
import { resetTutorial } from "@/lib/tutorial-state";

interface UserProfile {
  id: string;
  name: string | null;
  email: string;
  image: string | null;
  plan: string;
  role: string;
  createdAt: string;
  emailOnPostSuccess: boolean;
  emailOnPostFailure: boolean;
  emailOnPostReminder: boolean;
  emailOnCreatorAlerts: boolean;
  emailOnPerformance: boolean;
  autoLoadTrendingFormats: boolean;
  _count: {
    connectedAccounts: number;
    scheduledPosts: number;
    campaigns: number;
  };
}

interface ConnectedAccount {
  id: string;
  platform: string;
  username: string;
  platformUserId: string;
  tokenExpiresAt: string | null;
  createdAt: string;
  tokenExpired: boolean;
  tokenExpiresInDays: number | null;
}

export default function SettingsPage() {
  const router = useRouter();
  const { update: updateSession } = useSession();
  const toast = useToast();
  const { theme, toggle } = useTheme();

  const [profile, setProfile] = useState<UserProfile | null>(null);
  const [accounts, setAccounts] = useState<ConnectedAccount[]>([]);
  const [isLoading, setIsLoading] = useState(true);

  // Profile editing
  const [editName, setEditName] = useState("");
  const [isSavingName, setIsSavingName] = useState(false);

  // Avatar
  const [isUploadingAvatar, setIsUploadingAvatar] = useState(false);

  // Delete account
  const [deleteConfirm, setDeleteConfirm] = useState("");
  const [isDeleting, setIsDeleting] = useState(false);

  // Per-channel email opt-outs plus the auto-load-formats automation pref.
  // `savingPref` flips for the row currently being persisted so the user
  // gets immediate visual feedback without disabling both toggles at once.
  const [savingPref, setSavingPref] = useState<
    | "emailOnPostSuccess"
    | "emailOnPostFailure"
    | "emailOnPostReminder"
    | "emailOnCreatorAlerts"
    | "emailOnPerformance"
    | "autoLoadTrendingFormats"
    | null
  >(null);

  useEffect(() => {
    const fetchSettings = () => {
      Promise.all([
        fetch("/api/user/profile").then(async (r) => {
          if (!r.ok) throw new Error(`Profile API ${r.status}: ${await r.text()}`);
          return r.json();
        }),
        fetch("/api/accounts").then(async (r) => {
          if (!r.ok) throw new Error(`Accounts API ${r.status}: ${await r.text()}`);
          return r.json();
        }),
      ])
        .then(([profileData, accountsData]) => {
          setProfile(profileData);
          setEditName(profileData.name ?? "");
          if (Array.isArray(accountsData)) setAccounts(accountsData);
        })
        .catch((err) => {
          console.error("[Settings] Failed to load:", err);
          toast.error("Failed to load settings");
        })
        .finally(() => setIsLoading(false));
    };

    fetchSettings();

    const handleVisibilityChange = () => {
      if (document.visibilityState === "visible") {
        fetchSettings();
      }
    };

    document.addEventListener("visibilitychange", handleVisibilityChange);
    return () => document.removeEventListener("visibilitychange", handleVisibilityChange);
  }, []);

  const handleSaveName = async () => {
    if (!editName.trim()) return;
    setIsSavingName(true);
    try {
      const res = await fetch("/api/user/profile", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: editName.trim() }),
      });
      if (res.ok) {
        const updated = await res.json();
        setProfile((prev) => (prev ? { ...prev, name: updated.name } : prev));
        // Refresh the NextAuth session so sidebar shows the new name
        await updateSession({ name: updated.name });
        toast.success("Name updated");
      } else {
        const data = await res.json();
        toast.error(data.error ?? "Failed to update name");
      }
    } catch (err) {
      console.error("[Settings] Failed to update name:", err);
      toast.error("Failed to update name");
    } finally {
      setIsSavingName(false);
    }
  };

  // Shared by the email-notification checkboxes and the auto-load-formats
  // automation toggle — all persist through the same PATCH /api/user/profile.
  const handleTogglePref = async (
    key:
      | "emailOnPostSuccess"
      | "emailOnPostFailure"
      | "emailOnPostReminder"
      | "emailOnCreatorAlerts"
      | "emailOnPerformance"
      | "autoLoadTrendingFormats",
    next: boolean,
  ) => {
    if (!profile) return;
    // Optimistic update — the toggle flips immediately. On failure we roll
    // back to the prior value and surface a toast so the user knows the
    // server didn't take the change.
    const prev = profile[key];
    // Functional update so a concurrent toggle of a different key can't
    // clobber this one by overwriting with a stale `profile` snapshot —
    // mirrors the rollback paths below.
    setProfile((p) => (p ? { ...p, [key]: next } : p));
    setSavingPref(key);
    try {
      const res = await fetch("/api/user/profile", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ [key]: next }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        toast.error(data.error ?? "Failed to update preference");
        setProfile((p) => (p ? { ...p, [key]: prev } : p));
      }
    } catch (err) {
      console.error("[Settings] Failed to update preference:", err);
      toast.error("Failed to update preference");
      setProfile((p) => (p ? { ...p, [key]: prev } : p));
    } finally {
      setSavingPref(null);
    }
  };

  const handleDeleteAccount = async () => {
    if (deleteConfirm !== "DELETE") return;
    setIsDeleting(true);
    try {
      const res = await fetch("/api/user/delete", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ confirm: "DELETE" }),
      });
      if (res.ok) {
        toast.success("Account deleted");
        fullLogout({ callbackUrl: "/" });
      } else {
        const data = await res.json();
        toast.error(data.error ?? "Failed to delete account");
      }
    } catch (err) {
      console.error("[Settings] Failed to delete account:", err);
      toast.error("Failed to delete account");
    } finally {
      setIsDeleting(false);
    }
  };

  const handleDisconnect = async (id: string) => {
    if (!confirm("Disconnect this account?")) return;
    try {
      const res = await fetch(`/api/accounts/${id}`, { method: "DELETE" });
      if (res.ok) {
        setAccounts((prev) => prev.filter((a) => a.id !== id));
        toast.success("Account disconnected");
      }
    } catch (err) {
      console.error("[Settings] Failed to disconnect account:", err);
      toast.error("Failed to disconnect");
    }
  };

  const handleAvatarUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    if (file.size > 10 * 1024 * 1024) {
      toast.error("Image must be under 10 MB");
      return;
    }

    setIsUploadingAvatar(true);
    try {
      // Resize to 512px max and convert to JPEG — handles HEIC, PNG, WebP, etc.
      // Uses createImageBitmap which decodes HEIC natively on iOS Safari
      let uploadBlob: Blob;
      try {
        const bitmap = await createImageBitmap(file);
        const maxSize = 512;
        const scale = Math.min(maxSize / bitmap.width, maxSize / bitmap.height, 1);
        const canvas = document.createElement("canvas");
        canvas.width = Math.round(bitmap.width * scale);
        canvas.height = Math.round(bitmap.height * scale);
        const ctx = canvas.getContext("2d")!;
        ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
        bitmap.close();
        uploadBlob = await new Promise<Blob>((resolve, reject) =>
          canvas.toBlob((b) => b ? resolve(b) : reject(new Error("Conversion failed")), "image/jpeg", 0.85)
        );
      } catch {
        toast.error("Could not process this image. Please try a different photo.");
        return;
      }

      // Upload directly to server (server handles S3 — no CORS issues)
      const formData = new FormData();
      formData.append("file", new File([uploadBlob], "profile.jpg", { type: "image/jpeg" }));

      const res = await fetch("/api/user/avatar", {
        method: "POST",
        body: formData,
      });

      let data;
      try { data = await res.json(); } catch { data = {}; }

      if (!res.ok) {
        toast.error(data.error ?? "Upload failed");
        return;
      }

      setProfile((prev) => prev ? { ...prev, image: data.imageUrl } : prev);
      await updateSession({});
      toast.success("Profile picture updated");
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : "Unknown error";
      console.error("[Settings] Avatar upload failed:", msg);
      toast.error("Failed to upload image. Try a different photo.");
    } finally {
      setIsUploadingAvatar(false);
      e.target.value = "";
    }
  };

  const handleRemoveAvatar = async () => {
    try {
      const res = await fetch("/api/user/avatar", { method: "DELETE" });
      if (res.ok) {
        setProfile((prev) => prev ? { ...prev, image: null } : prev);
        await updateSession({});
        toast.success("Profile picture removed");
      }
    } catch (err) {
      console.error("[Settings] Failed to remove avatar:", err);
      toast.error("Failed to remove picture");
    }
  };

  if (isLoading) {
    return (
      <div className="flex h-[50vh] items-center justify-center">
        <Spinner size="lg" />
      </div>
    );
  }

  return (
    <div className="space-y-8 animate-in fade-in slide-in-from-bottom-4 duration-500 max-w-3xl">
      <div>
        <h1 className="text-2xl font-bold text-themed">
          Settings
        </h1>
        <p className="mt-2 text-themed-muted">
          Manage your profile, plan, and connected accounts.
        </p>
      </div>

      {/* ── Profile ─────────────────────────────────────────── */}
      <GlassCard data-tutorial="settings-profile">
        <div className="flex items-center gap-3 mb-6">
          <div className="p-2.5 rounded-xl bg-blue-600/10 border border-themed text-blue-600 dark:text-blue-500">
            <User className="h-5 w-5" />
          </div>
          <h2 className="text-lg font-semibold text-themed">Profile</h2>
        </div>

        <div className="space-y-4">
          {/* Avatar */}
          <div>
            <label className="text-sm text-themed-muted mb-1.5 block">Profile Picture</label>
            <div className="flex items-center gap-4">
              <div className="relative group">
                {profile?.image ? (
                  <img
                    src={profile.image}
                    alt="Profile"
                    className="h-16 w-16 rounded-full object-cover border-2 border-themed"
                  />
                ) : (
                  <div className="flex h-16 w-16 items-center justify-center rounded-full bg-blue-600/20 dark:bg-blue-500/20 border-2 border-themed text-lg font-bold text-themed">
                    {(profile?.name ?? profile?.email ?? "U")
                      .split(" ")
                      .map((w) => w[0])
                      .join("")
                      .toUpperCase()
                      .slice(0, 2)}
                  </div>
                )}
                <label className="absolute inset-0 flex items-center justify-center rounded-full bg-black/50 opacity-0 group-hover:opacity-100 cursor-pointer transition-opacity">
                  {isUploadingAvatar ? (
                    <Spinner size="sm" />
                  ) : (
                    <Camera className="h-5 w-5 text-white" />
                  )}
                  <input
                    type="file"
                    accept="image/*"
                    className="hidden"
                    onChange={handleAvatarUpload}
                    disabled={isUploadingAvatar}
                  />
                </label>
              </div>
              <div className="space-y-1">
                <p className="text-xs text-themed-dim">
                  JPEG, PNG, or WebP. Max 10 MB.
                </p>
                {profile?.image && (
                  <button
                    onClick={handleRemoveAvatar}
                    className="flex items-center gap-1 text-xs text-red-500 hover:text-red-400 transition-colors"
                  >
                    <X className="h-3 w-3" />
                    Remove
                  </button>
                )}
              </div>
            </div>
          </div>

          <div>
            <label className="text-sm text-themed-muted mb-1.5 block">Name</label>
            <div className="flex gap-3">
              <Input
                value={editName}
                onChange={(e) => setEditName(e.target.value)}
                placeholder="Your name"
              />
              <Button
                variant="secondary"
                size="sm"
                className="shrink-0 h-12"
                onClick={handleSaveName}
                isLoading={isSavingName}
                disabled={editName.trim() === (profile?.name ?? "")}
              >
                Save
              </Button>
            </div>
          </div>

          <div>
            <label className="text-sm text-themed-muted mb-1.5 block">Email</label>
            <div className="flex items-center gap-3 h-12 px-4 glass-input rounded-xl">
              <Mail className="h-4 w-4 text-themed-dim" />
              <span className="text-sm text-themed-muted">{profile?.email}</span>
            </div>
          </div>

          <div>
            <label className="text-sm text-themed-muted mb-1.5 block">
              Member since
            </label>
            <div className="flex items-center gap-3 h-12 px-4 glass-input rounded-xl">
              <CalendarDays className="h-4 w-4 text-themed-dim" />
              <span className="text-sm text-themed-muted">
                {profile?.createdAt
                  ? format(new Date(profile.createdAt), "MMMM d, yyyy")
                  : "--"}
              </span>
            </div>
          </div>
        </div>
      </GlassCard>

      {/* ── Password ────────────────────────────────────────── */}
      <PasswordSection />

      {/* ── Appearance ──────────────────────────────────────── */}
      <GlassCard data-tutorial="settings-appearance">
        <div className="flex items-center gap-3 mb-6">
          <div className="p-2.5 rounded-xl bg-blue-500/10 border border-themed text-blue-500 dark:text-blue-400">
            {theme === "dark" ? <Moon className="h-5 w-5" /> : <Sun className="h-5 w-5" />}
          </div>
          <h2 className="text-lg font-semibold text-themed">Appearance</h2>
        </div>

        <div className="flex items-center justify-between">
          <div>
            <p className="text-sm font-medium text-themed">Theme</p>
            <p className="text-xs text-themed-muted mt-0.5">
              Switch between light and dark mode.
            </p>
          </div>
          <button
            onClick={toggle}
            className="relative flex h-10 w-20 items-center rounded-full border border-themed bg-blue-600/10 p-1 transition-colors"
          >
            <div
              className={`flex h-8 w-8 items-center justify-center rounded-full bg-blue-600 dark:bg-blue-500 shadow-md transition-transform duration-300 ${
                theme === "light" ? "translate-x-0" : "translate-x-10"
              }`}
            >
              {theme === "dark" ? (
                <Moon className="h-4 w-4 text-white" />
              ) : (
                <Sun className="h-4 w-4 text-white" />
              )}
            </div>
          </button>
        </div>
      </GlassCard>

      {/* ── Email Notifications ─────────────────────────────── */}
      <GlassCard data-tutorial="settings-email-notifications">
        <div className="flex items-center gap-3 mb-6">
          <div className="p-2.5 rounded-xl bg-blue-500/10 border border-themed text-blue-500 dark:text-blue-400">
            <Bell className="h-5 w-5" />
          </div>
          <h2 className="text-lg font-semibold text-themed">Email notifications</h2>
        </div>

        <div className="space-y-4">
          <div className="flex items-center justify-between gap-4">
            <div>
              <p className="text-sm font-medium text-themed">
                Email me when a post is successfully published
              </p>
              <p className="text-xs text-themed-muted mt-0.5">
                Sent once every target in a scheduled post lands live.
              </p>
            </div>
            <input
              type="checkbox"
              checked={profile?.emailOnPostSuccess ?? true}
              disabled={savingPref === "emailOnPostSuccess"}
              onChange={(e) =>
                handleTogglePref("emailOnPostSuccess", e.target.checked)
              }
              aria-label="Email on post success"
              className="h-5 w-5 shrink-0 cursor-pointer accent-blue-600 disabled:opacity-50"
            />
          </div>

          <div className="flex items-center justify-between gap-4">
            <div>
              <p className="text-sm font-medium text-themed">
                Email me when a post fails to publish
              </p>
              <p className="text-xs text-themed-muted mt-0.5">
                Sent when at least one target fails or the post is only
                partially published.
              </p>
            </div>
            <input
              type="checkbox"
              checked={profile?.emailOnPostFailure ?? true}
              disabled={savingPref === "emailOnPostFailure"}
              onChange={(e) =>
                handleTogglePref("emailOnPostFailure", e.target.checked)
              }
              aria-label="Email on post failure"
              className="h-5 w-5 shrink-0 cursor-pointer accent-blue-600 disabled:opacity-50"
            />
          </div>

          <div className="flex items-center justify-between gap-4">
            <div>
              <p className="text-sm font-medium text-themed">
                Remind me to warm up my accounts before a post goes live
              </p>
              <p className="text-xs text-themed-muted mt-0.5">
                Sent about 5 minutes before a scheduled post publishes, listing
                the accounts to open and warm up first.
              </p>
            </div>
            <input
              type="checkbox"
              checked={profile?.emailOnPostReminder ?? true}
              disabled={savingPref === "emailOnPostReminder"}
              onChange={(e) =>
                handleTogglePref("emailOnPostReminder", e.target.checked)
              }
              aria-label="Email warm-up reminder before a post goes live"
              className="h-5 w-5 shrink-0 cursor-pointer accent-blue-600 disabled:opacity-50"
            />
          </div>

          {/* Org accounts only: the creator-alert digest goes to the org
              account email plus its team. A creator never receives it, so
              the toggle would be a confusing no-op for them. */}
          {profile?.role === "BRAND" && (
            <div className="flex items-center justify-between gap-4">
              <div>
                <p className="text-sm font-medium text-themed">
                  Creator alert emails
                </p>
                <p className="text-xs text-themed-muted mt-0.5">
                  A daily digest when performance alerts fire for creators in
                  your workspace. Team members control their own copy on the
                  team page.
                </p>
              </div>
              <input
                type="checkbox"
                checked={profile?.emailOnCreatorAlerts ?? true}
                disabled={savingPref === "emailOnCreatorAlerts"}
                onChange={(e) =>
                  handleTogglePref("emailOnCreatorAlerts", e.target.checked)
                }
                aria-label="Creator alert emails"
                className="h-5 w-5 shrink-0 cursor-pointer accent-blue-600 disabled:opacity-50"
              />
            </div>
          )}
          <div className="flex items-center justify-between gap-4">
            <div>
              <p className="text-sm font-medium text-themed">
                Performance check-ins and milestone celebrations
              </p>
              <p className="text-xs text-themed-muted mt-0.5">
                A weekly coaching email when your numbers dip, plus a congrats
                email when a post crosses a big view milestone.
              </p>
            </div>
            <input
              type="checkbox"
              checked={profile?.emailOnPerformance ?? true}
              disabled={savingPref === "emailOnPerformance"}
              onChange={(e) =>
                handleTogglePref("emailOnPerformance", e.target.checked)
              }
              aria-label="Email performance check-ins and milestone celebrations"
              className="h-5 w-5 shrink-0 cursor-pointer accent-blue-600 disabled:opacity-50"
            />
          </div>
        </div>
      </GlassCard>

      {/* ── Automation ──────────────────────────────────────── */}
      <GlassCard>
        <div className="flex items-center gap-3 mb-6">
          <div className="p-2.5 rounded-xl bg-blue-500/10 border border-themed text-blue-500 dark:text-blue-400">
            <Sparkles className="h-5 w-5" />
          </div>
          <h2 className="text-lg font-semibold text-themed">Automation</h2>
        </div>

        <div className="flex items-center justify-between gap-4">
          <div>
            <p className="text-sm font-medium text-themed">
              Auto-load trending formats
            </p>
            <p className="text-xs text-themed-muted mt-0.5">
              Ripple drops trending formats into your planner automatically
              (Ultra). Turn off to opt out.
            </p>
          </div>
          <input
            type="checkbox"
            checked={profile?.autoLoadTrendingFormats ?? true}
            disabled={savingPref === "autoLoadTrendingFormats"}
            onChange={(e) =>
              handleTogglePref("autoLoadTrendingFormats", e.target.checked)
            }
            aria-label="Auto-load trending formats"
            className="h-5 w-5 shrink-0 cursor-pointer accent-blue-600 disabled:opacity-50"
          />
        </div>
      </GlassCard>

      {/* ── Plan & Billing ──────────────────────────────────── */}
      <GlassCard>
        <div className="flex items-center gap-3 mb-6">
          <div className="p-2.5 rounded-xl bg-yellow-500/10 border border-themed text-yellow-500 dark:text-yellow-400">
            <Crown className="h-5 w-5" />
          </div>
          <h2 className="text-lg font-semibold text-themed">
            Plan & Billing
          </h2>
        </div>

        <div className="flex items-center justify-between">
          <div className="flex items-center gap-3">
            <Badge
              variant={
                profile?.plan === "PRO" ||
                profile?.plan === "MAX" ||
                profile?.plan === "ADMIN"
                  ? "success"
                  : "default"
              }
            >
              {profile?.plan ?? "FREE"}
            </Badge>
            <span className="text-sm text-themed-muted">
              {profile?.plan === "ADMIN"
                ? "Admin: unlimited access to all features."
                : profile?.plan === "PRO" || profile?.plan === "MAX"
                ? "You have full access to all features."
                : "Upgrade to PRO for unlimited features."}
            </span>
          </div>
          {/* Manage-billing button: a MAX subscriber has a Stripe portal too —
              the old PRO|ADMIN check hid it from them (same bug family as the
              sidebar's missing-MAX gate). */}
          {profile?.plan === "PRO" ||
          profile?.plan === "MAX" ||
          profile?.plan === "ADMIN" ? (
            <Button
              variant="secondary"
              size="sm"
              onClick={async () => {
                try {
                  const res = await fetch("/api/stripe/portal", {
                    method: "POST",
                  });
                  const data = await res.json();
                  if (data.url) {
                    window.open(data.url, "_blank");
                  } else {
                    toast.error(data.error || "Could not open billing portal");
                  }
                } catch (err) {
                  console.error("[Settings] Billing portal error:", err);
                  toast.error("Could not open billing portal");
                }
              }}
            >
              Manage Subscription
            </Button>
          ) : (
            <Button
              variant="primary"
              size="sm"
              onClick={() => router.push("/pricing")}
            >
              Upgrade to PRO
            </Button>
          )}
        </div>

        <div className="mt-4 grid grid-cols-3 gap-4">
          <div className="glass-input rounded-xl p-4 text-center">
            <p className="text-2xl font-bold text-themed">
              {profile?._count.campaigns ?? 0}
            </p>
            <p className="text-xs text-themed-dim mt-1">Campaigns</p>
          </div>
          <div className="glass-input rounded-xl p-4 text-center">
            <p className="text-2xl font-bold text-themed">
              {profile?._count.scheduledPosts ?? 0}
            </p>
            <p className="text-xs text-themed-dim mt-1">Posts</p>
          </div>
          <div className="glass-input rounded-xl p-4 text-center">
            <p className="text-2xl font-bold text-themed">
              {profile?._count.connectedAccounts ?? 0}
            </p>
            <p className="text-xs text-themed-dim mt-1">Accounts</p>
          </div>
        </div>
      </GlassCard>

      {/* ── Connected Accounts ──────────────────────────────── */}
      <GlassCard>
        <div className="flex items-center gap-3 mb-6">
          <div className="p-2.5 rounded-xl bg-emerald-500/10 border border-themed text-emerald-600 dark:text-emerald-400">
            <Share2 className="h-5 w-5" />
          </div>
          <h2 className="text-lg font-semibold text-themed">
            Connected Accounts
          </h2>
        </div>

        {accounts.length === 0 ? (
          <p className="text-sm text-themed-dim">
            No accounts connected yet.{" "}
            <a href="/accounts" className="text-blue-600 dark:text-blue-500 hover:underline">
              Connect one
            </a>
            .
          </p>
        ) : (
          <div className="space-y-3">
            {accounts.map((account) => (
              <div
                key={account.id}
                className="flex items-center justify-between p-3 rounded-xl surface-secondary border border-themed"
              >
                <div className="flex items-center gap-3">
                  <div
                    className={`p-2 rounded-lg ${
                      account.platform.toUpperCase() === "INSTAGRAM"
                        ? "text-blue-500 bg-blue-500/10"
                        : "text-themed bg-black/5 dark:bg-white/10"
                    }`}
                  >
                    {account.platform.toUpperCase() === "INSTAGRAM" ? (
                      <Instagram className="h-4 w-4" />
                    ) : (
                      <svg
                        className="h-4 w-4 fill-current"
                        viewBox="0 0 448 512"
                        xmlns="http://www.w3.org/2000/svg"
                      >
                        <path d="M448,209.91a210.06,210.06,0,0,1-122.77-39.25V349.38A162.55,162.55,0,1,1,185,188.31V278.2a74.62,74.62,0,1,0,52.23,71.18V0l88,0a121.18,121.18,0,0,0,1.86,22.17h0A122.18,122.18,0,0,0,381,102.39a121.43,121.43,0,0,0,67,20.14Z" />
                      </svg>
                    )}
                  </div>
                  <div>
                    <p className="text-sm font-medium text-themed">
                      @{account.username || account.platformUserId}
                    </p>
                    <p className="text-xs text-themed-dim">
                      {account.platform.charAt(0) +
                        account.platform.slice(1).toLowerCase()}
                    </p>
                  </div>
                </div>
                <Button
                  variant="danger"
                  size="sm"
                  className="h-8 px-3"
                  onClick={() => handleDisconnect(account.id)}
                >
                  Disconnect
                </Button>
              </div>
            ))}
          </div>
        )}
      </GlassCard>

      {/* ── Payouts (Stripe Connect) ────────────────────────────
          Self-gating: renders nothing unless STRIPE_CONNECT_ENABLED is on
          (the endpoint 404s otherwise). Skipped for BRAND/org accounts —
          payouts are a creator surface; brands fund cycles on the payments
          page. */}
      {profile?.role !== "BRAND" && <ConnectPayoutsCard />}

      {/* ── Tutorial ────────────────────────────────────────── */}
      <GlassCard data-tutorial="replay-tutorial">
        <div className="flex items-center gap-3 mb-6">
          <div className="p-2.5 rounded-xl bg-blue-500/10 border border-themed text-blue-500 dark:text-blue-400">
            <RotateCcw className="h-5 w-5" />
          </div>
          <h2 className="text-lg font-semibold text-themed">Tutorial</h2>
        </div>
        <div className="flex items-center justify-between">
          <div>
            <p className="text-sm font-medium text-themed">Replay Tutorial</p>
            <p className="text-xs text-themed-muted mt-0.5">
              Walk through the guided tour of all features again.
            </p>
          </div>
          <Button
            variant="secondary"
            size="sm"
            onClick={() => {
              resetTutorial();
              // Mark onboarding as incomplete so the demo runs again
              fetch("/api/user/onboarding-complete", {
                method: "PATCH",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ completed: false }),
              }).catch(() => {});
              router.push("/onboarding");
            }}
          >
            <RotateCcw className="h-4 w-4 mr-2" />
            Replay
          </Button>
        </div>
      </GlassCard>

      {/* ── Danger Zone ─────────────────────────────────────── */}
      <GlassCard className="border-red-500/20">
        <div className="flex items-center gap-3 mb-6">
          <div className="p-2.5 rounded-xl bg-red-500/10 border border-red-500/20 text-red-500 dark:text-red-400">
            <Shield className="h-5 w-5" />
          </div>
          <h2 className="text-lg font-semibold text-red-500 dark:text-red-300/90">
            Danger Zone
          </h2>
        </div>

        <p className="text-sm text-themed-muted mb-4">
          Permanently delete your account and all associated data. This action
          cannot be undone.
        </p>

        <div className="flex gap-3">
          <Input
            value={deleteConfirm}
            onChange={(e) => setDeleteConfirm(e.target.value)}
            placeholder='Type "DELETE" to confirm'
          />
          <Button
            variant="danger"
            size="sm"
            className="shrink-0 h-12"
            onClick={handleDeleteAccount}
            isLoading={isDeleting}
            disabled={deleteConfirm !== "DELETE"}
          >
            <Trash2 className="h-4 w-4 mr-1.5" />
            Delete Account
          </Button>
        </div>
      </GlassCard>
    </div>
  );
}
