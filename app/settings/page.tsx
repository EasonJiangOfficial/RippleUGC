"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { signOut, useSession } from "next-auth/react";
import { GlassCard } from "@/components/ui/GlassCard";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { Badge } from "@/components/ui/Badge";
import { Spinner } from "@/components/ui/Spinner";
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
  Puzzle,
  Copy,
  Check,
  RefreshCw,
  Key,
} from "lucide-react";
import dayjs from "dayjs";
import { resetTutorial } from "@/lib/tutorial-state";

interface UserProfile {
  id: string;
  name: string | null;
  email: string;
  image: string | null;
  plan: string;
  createdAt: string;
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

  // Extension API key
  const [extensionApiKey, setExtensionApiKey] = useState<string | null>(null);
  const [isGeneratingKey, setIsGeneratingKey] = useState(false);
  const [keyCopied, setKeyCopied] = useState(false);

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
        signOut({ callbackUrl: "/" });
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

  const handleGenerateApiKey = async () => {
    setIsGeneratingKey(true);
    try {
      const res = await fetch("/api/engagement/token", { method: "POST" });
      const data = await res.json();
      if (res.ok) {
        setExtensionApiKey(data.apiKey);
        toast.success("API key generated");
      } else {
        toast.error(data.error ?? "Failed to generate API key");
      }
    } catch (err) {
      console.error("[Settings] Failed to generate API key:", err);
      toast.error("Failed to generate API key");
    } finally {
      setIsGeneratingKey(false);
    }
  };

  const handleCopyApiKey = async () => {
    if (!extensionApiKey) return;
    try {
      await navigator.clipboard.writeText(extensionApiKey);
      setKeyCopied(true);
      setTimeout(() => setKeyCopied(false), 2000);
    } catch {
      toast.error("Failed to copy to clipboard");
    }
  };

  const handleAvatarUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (!["image/jpeg", "image/png", "image/webp"].includes(file.type)) {
      toast.error("Only JPEG, PNG, and WebP images are allowed");
      return;
    }
    if (file.size > 5 * 1024 * 1024) {
      toast.error("Image must be under 5 MB");
      return;
    }
    setIsUploadingAvatar(true);
    try {
      const res = await fetch("/api/user/avatar", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ contentType: file.type }),
      });
      const data = await res.json();
      if (!res.ok) { toast.error(data.error ?? "Upload failed"); return; }

      // Upload directly to S3
      const uploadRes = await fetch(data.uploadUrl, {
        method: "PUT",
        headers: { "Content-Type": file.type },
        body: file,
      });
      if (!uploadRes.ok) {
        console.error("[Settings] S3 upload failed:", uploadRes.status, uploadRes.statusText);
        toast.error("Failed to upload image");
        return;
      }

      setProfile((prev) => prev ? { ...prev, image: data.imageUrl } : prev);
      await updateSession({});
      toast.success("Profile picture updated");
    } catch (err) {
      console.error("[Settings] Failed to upload image:", err);
      toast.error("Failed to upload image");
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
        <h1 className="text-3xl font-bold text-black dark:text-white">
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
                  <div className="flex h-16 w-16 items-center justify-center rounded-full bg-gradient-to-br from-blue-600/30 to-cyan-500/30 border-2 border-themed text-lg font-bold text-themed">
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
                    accept="image/jpeg,image/png,image/webp"
                    className="hidden"
                    onChange={handleAvatarUpload}
                    disabled={isUploadingAvatar}
                  />
                </label>
              </div>
              <div className="space-y-1">
                <p className="text-xs text-themed-dim">
                  JPEG, PNG, or WebP. Max 5 MB.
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
                  ? dayjs(profile.createdAt).format("MMMM D, YYYY")
                  : "--"}
              </span>
            </div>
          </div>
        </div>
      </GlassCard>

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
              className={`flex h-8 w-8 items-center justify-center rounded-full bg-gradient-to-br from-blue-600 to-cyan-500 shadow-md transition-transform duration-300 ${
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
              variant={profile?.plan === "PRO" ? "success" : "default"}
            >
              {profile?.plan ?? "FREE"}
            </Badge>
            <span className="text-sm text-themed-muted">
              {profile?.plan === "PRO"
                ? "You have full access to all features."
                : "Upgrade to PRO for unlimited features."}
            </span>
          </div>
          {profile?.plan === "PRO" ? (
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
          <div className="p-2.5 rounded-xl bg-green-500/10 border border-themed text-green-500 dark:text-green-400">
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
                className="flex items-center justify-between p-3 rounded-xl bg-black/5 dark:bg-white/5 border border-themed"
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

      {/* ── Engagement Extension ──────────────────────────────── */}
      <GlassCard className={profile?.plan !== "PRO" ? "opacity-60 pointer-events-none" : ""}>
        <div className="flex items-center gap-3 mb-6">
          <div className="p-2.5 rounded-xl bg-purple-500/10 border border-themed text-purple-500 dark:text-purple-400">
            <Puzzle className="h-5 w-5" />
          </div>
          <h2 className="text-lg font-semibold text-themed">
            Engagement Extension
          </h2>
          <Badge variant="success">PRO</Badge>
        </div>

        <p className="text-sm text-themed-muted mb-4">
          Connect the RippleUGC Chrome extension to automate engagement sessions before
          and after your scheduled posts.
        </p>

        {profile?.plan !== "PRO" ? (
          <Button
            variant="primary"
            size="sm"
            className="pointer-events-auto"
            onClick={() => router.push("/pricing")}
          >
            <Crown className="h-4 w-4 mr-1.5" />
            Upgrade to PRO
          </Button>
        ) : extensionApiKey ? (
          <div className="space-y-3">
            <div>
              <label className="text-sm text-themed-muted mb-1.5 block">
                Your API Key
              </label>
              <div className="flex gap-2">
                <div className="flex-1 flex items-center gap-2 h-12 px-4 glass-input rounded-xl font-mono text-sm text-themed-muted overflow-hidden">
                  <Key className="h-4 w-4 text-themed-dim shrink-0" />
                  <span className="truncate select-all">
                    {extensionApiKey}
                  </span>
                </div>
                <Button
                  variant="secondary"
                  size="sm"
                  className="shrink-0 h-12"
                  onClick={handleCopyApiKey}
                >
                  {keyCopied ? (
                    <Check className="h-4 w-4 text-green-500" />
                  ) : (
                    <Copy className="h-4 w-4" />
                  )}
                </Button>
              </div>
              <p className="text-xs text-themed-dim mt-1.5">
                Copy this key and paste it into the extension. It will not be shown again.
              </p>
            </div>

            <Button
              variant="secondary"
              size="sm"
              onClick={handleGenerateApiKey}
              isLoading={isGeneratingKey}
            >
              <RefreshCw className="h-4 w-4 mr-1.5" />
              Regenerate Key
            </Button>
          </div>
        ) : (
          <Button
            variant="primary"
            size="sm"
            onClick={handleGenerateApiKey}
            isLoading={isGeneratingKey}
          >
            <Key className="h-4 w-4 mr-1.5" />
            Generate API Key
          </Button>
        )}
      </GlassCard>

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
