"use client";

/**
 * CREATOR / account facet group for the unified settings page (feature #71).
 *
 * Moved verbatim from the old app/settings/page.tsx (composition/reflow, NOT a
 * rewrite): profile, password, appearance, email notifications, plan & billing,
 * connected accounts, editor roster, creator payouts, setup guide, and the
 * account danger zone.
 * The unified page (app/settings/page.tsx) decides WHETHER to mount this group
 * (creator-role OR creator-enabled users); this component renders the same cards
 * a pure creator saw before.
 *
 * Two changes vs the original page, both to avoid duplication on the unified
 * page — no section a creator saw before was dropped:
 *  - the page <h1>Settings</h1> header moved up to the composer (one title for
 *    the whole page), and
 *  - the org-only inline "Creator alert emails" toggle was removed from the
 *    Email Notifications card (see EmailNotificationsCard for why).
 */
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { useSession } from "next-auth/react";
import { fullLogout } from "@/lib/auth/logout";
import { Card } from "@/components/shadcn/card";
import { RippleLoader } from "@/components/shadcn/ripple-loader";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { Spinner } from "@/components/ui/Spinner";
import { PasswordSection } from "@/components/settings/PasswordSection";
import {
  EmailNotificationsCard,
  type EmailPrefKey,
} from "@/components/settings/EmailNotificationsCard";
import { MyDashboardVisibilityCard } from "@/components/settings/MyDashboardVisibilityCard";
import { ConnectPayoutsCard } from "@/components/creator/ConnectPayoutsCard";
import { CreatorEditorRoster } from "@/components/editor/CreatorEditorRoster";
import { useToast } from "@/lib/toast-context";
import { useTheme } from "@/lib/theme-context";
import { safeJson } from "@/lib/safe-json";
import { ACCOUNTS_SURFACE_PATH } from "@/lib/accounts-surface";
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
  Pencil,
} from "lucide-react";
import { format } from "date-fns";

interface UserProfile {
  id: string;
  name: string | null;
  email: string;
  image: string | null;
  /**
   * ⚠️ THE RAW COLUMN — registration writes "MAX" for every signup, so this is
   * NOT an entitlement. Never render it as one; read `effectivePlan` /
   * `proFeaturesAvailable` below. Kept on the type because it is still what the
   * PATCH response echoes back.
   */
  plan: string;
  /** The plan the server's own gates enforce (a lapsed trial reads FREE). */
  effectivePlan?: string;
  /** May this account use the PRO/MAX feature set? Excludes a trial. */
  proFeaturesAvailable?: boolean;
  /**
   * May this account use the SOFTWARE feature set — every SOLD tier including
   * LITE, still excluding a trial? This, not `proFeaturesAvailable`, is what
   * separates "paying" from "trialing": since 2026-08-15 a paying LITE
   * subscriber has `proFeaturesAvailable === false`, so the old test read them
   * as a trial user and told them they were on a free trial.
   */
  softwareFeaturesAvailable?: boolean;
  /** Is there a Stripe customer for `POST /api/stripe/portal` to open? */
  hasBillingAccount?: boolean;
  role: string;
  createdAt: string;
  creatorHeadline: string | null;
  creatorBio: string | null;
  /** SELF-ONLY marketplace About source for the "Use my marketplace bio" prefill. */
  marketplaceAbout: { headline: string | null; bio: string | null } | null;
  emailOnPostSuccess: boolean;
  emailOnPostFailure: boolean;
  emailOnPostReminder: boolean;
  emailOnCreatorAlerts: boolean;
  emailOnPerformance: boolean;
  /** Creator self-hide preferences for the two /dashboard blocks (reversible). */
  hideDashboardRoadmap: boolean;
  hideDashboardTodos: boolean;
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

export function CreatorSettingsSections() {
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

  // Creator "About you" (headline + bio) — creator-owned, self-edited. Surfaced
  // on the community leader's creator-list card grid (Feature 1).
  const [aboutHeadline, setAboutHeadline] = useState("");
  const [aboutBio, setAboutBio] = useState("");
  const [isSavingAbout, setIsSavingAbout] = useState(false);

  // Avatar
  const [isUploadingAvatar, setIsUploadingAvatar] = useState(false);

  // Delete account
  const [deleteConfirm, setDeleteConfirm] = useState("");
  const [isDeleting, setIsDeleting] = useState(false);

  // Per-channel email opt-outs. `savingPref` flips for the row currently
  // being persisted so the user gets immediate visual feedback without
  // disabling both toggles at once.
  const [savingPref, setSavingPref] = useState<EmailPrefKey | null>(null);

  useEffect(() => {
    const fetchSettings = () => {
      Promise.all([
        fetch("/api/user/profile").then(async (r) => {
          if (!r.ok) throw new Error(`Profile API ${r.status}: ${await r.text()}`);
          const data = await safeJson<UserProfile>(r);
          if (data === null) throw new Error("Profile API returned an empty/invalid body");
          return data;
        }),
        fetch("/api/accounts").then(async (r) => {
          if (!r.ok) throw new Error(`Accounts API ${r.status}: ${await r.text()}`);
          const data = await safeJson<ConnectedAccount[]>(r);
          if (data === null) throw new Error("Accounts API returned an empty/invalid body");
          return data;
        }),
      ])
        .then(([profileData, accountsData]) => {
          setProfile(profileData);
          setEditName(profileData.name ?? "");
          setAboutHeadline(profileData.creatorHeadline ?? "");
          setAboutBio(profileData.creatorBio ?? "");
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
        const updated = await safeJson<{ name: string | null }>(res);
        if (updated === null) {
          toast.error("Name update returned an unexpected response");
          return;
        }
        setProfile((prev) => (prev ? { ...prev, name: updated.name } : prev));
        // Refresh the NextAuth session so sidebar shows the new name
        await updateSession({ name: updated.name });
        toast.success("Name updated");
      } else {
        const data = await safeJson<{ error?: string }>(res);
        toast.error(data?.error ?? `Failed to update name (HTTP ${res.status}).`);
      }
    } catch (err) {
      console.error("[Settings] Failed to update name:", err);
      toast.error("Failed to update name");
    } finally {
      setIsSavingName(false);
    }
  };

  const handleSaveAbout = async () => {
    setIsSavingAbout(true);
    try {
      const res = await fetch("/api/user/profile", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        // Send trimmed values; the server normalizes "" → null so a cleared
        // field never persists as an empty string.
        body: JSON.stringify({
          creatorHeadline: aboutHeadline.trim(),
          creatorBio: aboutBio.trim(),
        }),
      });
      if (res.ok) {
        const updated = await safeJson<{
          creatorHeadline: string | null;
          creatorBio: string | null;
        }>(res);
        setProfile((prev) =>
          prev
            ? {
                ...prev,
                creatorHeadline: updated?.creatorHeadline ?? null,
                creatorBio: updated?.creatorBio ?? null,
              }
            : prev,
        );
        toast.success("About updated");
      } else {
        const data = await safeJson<{ error?: string }>(res);
        toast.error(data?.error ?? `Failed to update About (HTTP ${res.status}).`);
      }
    } catch (err) {
      console.error("[Settings] Failed to update About:", err);
      toast.error("Failed to update About");
    } finally {
      setIsSavingAbout(false);
    }
  };

  const handleUseMarketplaceBio = () => {
    const market = profile?.marketplaceAbout;
    if (!market || (!market.headline && !market.bio)) {
      toast.error("No marketplace bio to import yet");
      return;
    }
    if (market.headline) setAboutHeadline(market.headline);
    if (market.bio) setAboutBio(market.bio);
  };

  const handleToggleEmailPref = async (key: EmailPrefKey, next: boolean) => {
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
      console.error("[Settings] Failed to update email preference:", err);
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

  // ─── Plan & Billing, read from the SERVER'S answers ───────────────────────
  // Every value here is transported, not computed: see the drift note on the
  // Plan & Billing card. The only local logic is the fallback for an OLDER
  // BUNDLE / an in-flight profile — `effectivePlan` absent means "we do not
  // know yet", and the honest render for that is the least-entitled one
  // (FREE, no Pro claim), never the raw `plan` column that started this bug.
  const shownPlan = profile?.effectivePlan ?? "FREE";
  const softwareFeaturesAvailable =
    profile?.softwareFeaturesAvailable === true;
  const planIsAdmin = shownPlan === "ADMIN";
  const planIsLite = shownPlan === "LITE";
  /**
   * Trial-funded: the server resolved a paid-tier plan (an ACTIVE trial reads
   * MAX) yet withheld the feature set. That pairing is what a trial IS — and it
   * is exactly the state the old badge rendered as "full access".
   *
   * ⚠️ 2026-08-15 — TESTED ON `softwareFeaturesAvailable`, NOT
   * `proFeaturesAvailable`. A paying LITE subscriber now has
   * `proFeaturesAvailable === false` (that field narrowed to the VA seats), so
   * the old test classified every LITE payer as trialing and showed them
   * "Free trial: auto-posting, auto-warmup and auto-editing" — a sentence that
   * is wrong in both directions for someone who has paid. The software field
   * is false for exactly one non-FREE cohort: a genuine trial.
   */
  const planIsTrial =
    !planIsAdmin && shownPlan !== "FREE" && !softwareFeaturesAvailable;

  if (isLoading) {
    return (
      <div className="relative flex h-[50vh] items-center justify-center">
        <RippleLoader variant="drop" className="absolute" />
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* ── Profile ─────────────────────────────────────────── */}
      <Card className="p-5" data-tutorial="settings-profile">
        <div className="flex items-center gap-3 mb-6">
          <div className="p-2.5 rounded-xl bg-[color-mix(in_srgb,var(--color-primary)_10%,transparent)] border border-themed text-[var(--color-primary)]">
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
                  <div className="flex h-16 w-16 items-center justify-center rounded-full bg-[color-mix(in_srgb,var(--color-primary)_20%,transparent)] dark:bg-[color-mix(in_srgb,var(--color-primary)_20%,transparent)] border-2 border-themed text-lg font-bold text-themed">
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
                    className="flex items-center gap-1 text-xs text-[var(--color-danger)] transition-colors"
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
      </Card>

      {/* ── About you (creator-written, shown on the community roster) ───── */}
      <Card className="p-5">
        <div className="mb-6 flex items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="rounded-xl border border-themed bg-[color-mix(in_srgb,var(--color-primary)_10%,transparent)] p-2.5 text-[var(--color-primary)]">
              <Pencil className="h-5 w-5" />
            </div>
            <div>
              <h2 className="text-lg font-semibold text-themed">About you</h2>
              <p className="text-xs text-themed-dim">
                Shown to community leaders on your creator card.
              </p>
            </div>
          </div>
          {profile?.marketplaceAbout &&
            (profile.marketplaceAbout.headline || profile.marketplaceAbout.bio) && (
              <button
                type="button"
                onClick={handleUseMarketplaceBio}
                className="shrink-0 text-xs font-medium text-[var(--color-primary)] transition hover:underline"
              >
                Use my marketplace bio
              </button>
            )}
        </div>

        <div className="space-y-4">
          <div>
            <label className="mb-1.5 block text-sm text-themed-muted">
              Headline
            </label>
            <Input
              value={aboutHeadline}
              maxLength={160}
              onChange={(e) => setAboutHeadline(e.target.value)}
              placeholder="e.g. UGC creator for beauty & wellness brands"
            />
            <p className="mt-1 text-right text-xs text-themed-dim tabular-nums">
              {aboutHeadline.length}/160
            </p>
          </div>

          <div>
            <label className="mb-1.5 block text-sm text-themed-muted">Bio</label>
            <textarea
              value={aboutBio}
              maxLength={1000}
              rows={4}
              onChange={(e) => setAboutBio(e.target.value)}
              placeholder="A short description of who you are and the content you make."
              className="glass-input w-full resize-y rounded-xl px-4 py-3 text-sm text-themed"
            />
            <p className="mt-1 text-right text-xs text-themed-dim tabular-nums">
              {aboutBio.length}/1000
            </p>
          </div>

          {!aboutHeadline.trim() && !aboutBio.trim() && (
            <p className="text-xs italic text-themed-dim">
              Add a headline and bio so leaders know who you are at a glance.
            </p>
          )}

          <div className="flex justify-end">
            <Button
              variant="secondary"
              size="sm"
              onClick={handleSaveAbout}
              isLoading={isSavingAbout}
              disabled={
                aboutHeadline.trim() === (profile?.creatorHeadline ?? "") &&
                aboutBio.trim() === (profile?.creatorBio ?? "")
              }
            >
              Save
            </Button>
          </div>
        </div>
      </Card>

      {/* ── Password ────────────────────────────────────────── */}
      <PasswordSection />

      {/* ── Appearance ──────────────────────────────────────── */}
      <Card className="p-5" data-tutorial="settings-appearance">
        <div className="flex items-center gap-3 mb-6">
          <div className="p-2.5 rounded-xl bg-[color-mix(in_srgb,var(--color-primary)_10%,transparent)] border border-themed text-[var(--color-primary)]">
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
            className="relative flex h-10 w-20 items-center rounded-full border border-themed bg-[color-mix(in_srgb,var(--color-primary)_10%,transparent)] p-1 transition-colors"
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
      </Card>

      {/* ── Email Notifications ─────────────────────────────── */}
      <EmailNotificationsCard
        prefs={{
          emailOnPostSuccess: profile?.emailOnPostSuccess ?? true,
          emailOnPostFailure: profile?.emailOnPostFailure ?? true,
          emailOnPostReminder: profile?.emailOnPostReminder ?? true,
          emailOnPerformance: profile?.emailOnPerformance ?? true,
        }}
        savingPref={savingPref}
        onToggle={handleToggleEmailPref}
      />

      {/* ── My dashboard (reversible self-hide for the roadmap / to-dos
          blocks — the un-hide side of the CreatorWorkspaceHub affordance) ── */}
      <MyDashboardVisibilityCard
        hideRoadmap={profile?.hideDashboardRoadmap ?? false}
        hideTodos={profile?.hideDashboardTodos ?? false}
      />

      {/* ── Plan & Billing ──────────────────────────────────── */}
      <Card className="p-5">
        <div className="flex items-center gap-3 mb-6">
          <div className="p-2.5 rounded-xl bg-[color-mix(in_srgb,var(--color-primary)_10%,transparent)] border border-themed text-[var(--color-primary)]">
            <Crown className="h-5 w-5" />
          </div>
          <h2 className="text-lg font-semibold text-themed">
            Plan & Billing
          </h2>
        </div>

        {/* ⛳ THE SEVENTH ENTITLEMENT-DRIFT SURFACE, CLOSED (2026-08-14).
            ─────────────────────────────────────────────────────────────────
            This block read the RAW `profile.plan` column. Registration writes
            `plan: "MAX"` for EVERY signup (app/api/auth/register/route.ts),
            so every trialing creator — and every creator whose trial had
            lapsed undecided — was shown a green "MAX · full access to all
            features" badge while `proFeaturesAvailable` correctly said false
            on all six surfaces fixed in ba532a40. The badge was the loudest
            statement of entitlement in the product and the only one still
            lying.

            THE RULE IS NOT RE-DERIVED HERE. `effectivePlan` and
            `proFeaturesAvailable` are computed by the SERVER, from the same
            `lib/plan.ts` / `lib/plan-entitlement.ts` helpers every route guard
            uses, and served on GET /api/user/profile. A local
            `plan === "MAX" || isTrialing` would be a seventh copy of the rule
            and therefore the eighth drift.

            DESIGN (docs/design/ripple-v2-visual-spec.md): status is
            TYPOGRAPHIC — a 7px SQUARE dot plus a micro mono caps label in the
            status colour, never a filled pill (the old <Badge> was a filled
            `rounded-full` pill, which the spec explicitly rules out). Same
            recipe as `components/posts/BoostedMark.tsx`, so the two read as
            one system. NOT COLOUR-ALONE: the plan word and the sentence beside
            it carry the whole meaning in greyscale. */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-3">
            <span
              data-testid="settings-plan-mark"
              className={`inline-flex items-center gap-1.5 text-micro font-mono uppercase ${
                planIsAdmin
                  ? "text-[var(--color-primary)]"
                  : softwareFeaturesAvailable
                    ? "text-[var(--color-success)]"
                    : planIsTrial
                      ? "text-[var(--color-warning)]"
                      : "text-themed-muted"
              }`}
            >
              <span
                aria-hidden="true"
                className="h-[7px] w-[7px] shrink-0 bg-current"
              />
              {shownPlan}
            </span>
            <span className="text-sm text-themed-muted">
              {planIsAdmin
                ? "Admin: unlimited access to all features."
                : planIsLite
                  ? // ⬅️ 2026-08-15. LITE used to fall into the trial branch
                    // below and be told it was on a free trial. It has every
                    // software feature and no credits, and saying both is the
                    // only honest sentence — "full access" would over-promise
                    // boosted campaigns and editing it cannot buy.
                    "Lite: every feature except boosted campaigns. Upgrade for credits to run editing and premium posting."
                  : softwareFeaturesAvailable
                    ? "You have full access to all features."
                    : planIsTrial
                      ? "Free trial: auto-posting, auto-warmup and auto-editing. Choose a plan to unlock the paid features."
                      : "Choose a plan to unlock every feature."}
            </span>
          </div>
          {/* ⛳ GATED ON A REAL STRIPE CUSTOMER, not on the plan.
              `POST /api/stripe/portal` answers 404 "No billing account found"
              for anyone without a `stripeCustomerId` — and since registration
              stores MAX for everyone, the old plan check offered "Manage
              Subscription" to every creator who had never paid a cent. The
              button's only possible outcome for them was an error toast.
              `hasBillingAccount` is the server's boolean answer to exactly the
              question the route asks. Anyone without one gets the action that
              DOES work: pick a plan. */}
          {profile?.hasBillingAccount ? (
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
              Manage subscription
            </Button>
          ) : (
            <Button
              variant="primary"
              size="sm"
              data-testid="settings-choose-plan"
              onClick={() => router.push("/pricing")}
            >
              Choose a plan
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
      </Card>

      {/* ── Connected Accounts ──────────────────────────────── */}
      <Card className="p-5">
        <div className="flex items-center gap-3 mb-6">
          <div className="p-2.5 rounded-xl bg-[color-mix(in_srgb,var(--color-primary)_10%,transparent)] border border-themed text-[var(--color-primary)]">
            <Share2 className="h-5 w-5" />
          </div>
          <h2 className="text-lg font-semibold text-themed">
            Connected Accounts
          </h2>
        </div>

        {accounts.length === 0 ? (
          <p className="text-sm text-themed-dim">
            No accounts connected yet.{" "}
            <a href={ACCOUNTS_SURFACE_PATH} className="text-[var(--color-primary)] hover:underline">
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
                        ? "text-[var(--color-primary)] bg-[color-mix(in_srgb,var(--color-primary)_10%,transparent)]"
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
      </Card>

      {/* Org editor queue + avg time. Self-hides when the creator has none. */}
      <CreatorEditorRoster />

      {/* ── Payouts (Stripe Connect) ────────────────────────────
          Self-gating: renders nothing unless STRIPE_CONNECT_ENABLED is on
          (the endpoint 404s otherwise). Skipped for BRAND/org accounts —
          payouts are a creator surface; brands fund cycles on the payments
          page. */}
      {profile?.role !== "BRAND" && <ConnectPayoutsCard />}

      {/* ── Setup guide ─────────────────────────────────────── */}
      <Card className="p-5" data-tutorial="replay-tutorial">
        <div className="flex items-center gap-3 mb-6">
          <div className="p-2.5 rounded-xl bg-[color-mix(in_srgb,var(--color-primary)_10%,transparent)] border border-themed text-[var(--color-primary)]">
            <RotateCcw className="h-5 w-5" />
          </div>
          <h2 className="text-lg font-semibold text-themed">Setup Guide</h2>
        </div>
        <div className="flex items-center justify-between">
          <div>
            <p className="text-sm font-medium text-themed">Replay Setup Guide</p>
            <p className="text-xs text-themed-muted mt-0.5">
              Walk through the guided campaign setup again.
            </p>
          </div>
          <Button
            variant="secondary"
            size="sm"
            onClick={async () => {
              // Re-arm the flag BEFORE routing — the wizard bounces
              // already-onboarded visitors home, so this must land first.
              await fetch("/api/user/onboarding-complete", {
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
      </Card>

      {/* ── Danger Zone ─────────────────────────────────────── */}
      <Card className="p-5 border-[color-mix(in_srgb,var(--color-danger)_20%,transparent)]">
        <div className="flex items-center gap-3 mb-6">
          <div className="p-2.5 rounded-xl bg-[color-mix(in_srgb,var(--color-danger)_10%,transparent)] border border-[color-mix(in_srgb,var(--color-danger)_20%,transparent)] text-[var(--color-danger)]">
            <Shield className="h-5 w-5" />
          </div>
          <h2 className="text-lg font-semibold text-[var(--color-danger)] dark:text-[color-mix(in_srgb,var(--color-danger)_90%,transparent)]">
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
      </Card>
    </div>
  );
}
