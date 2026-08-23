"use client";

/**
 * CREATOR / account facet group for the unified settings page (feature #71).
 *
 * Moved verbatim from the old app/settings/page.tsx (composition/reflow, NOT a
 * rewrite): profile, password, appearance, email notifications, plan & billing,
 * connected accounts, creator payouts, setup guide, and the account danger zone.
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
import { Badge } from "@/components/ui/Badge";
import { Spinner } from "@/components/ui/Spinner";
import { ImageWithFallback } from "@/components/ui/ImageWithFallback";
import { platformLabel } from "@/lib/community/platform-labels";
import { PasswordSection } from "@/components/settings/PasswordSection";
import {
  EmailNotificationsCard,
  type EmailPrefKey,
} from "@/components/settings/EmailNotificationsCard";
import { MyDashboardVisibilityCard } from "@/components/settings/MyDashboardVisibilityCard";
import { AutoEditingCard } from "@/components/settings/AutoEditingCard";
import { ConnectPayoutsCard } from "@/components/creator/ConnectPayoutsCard";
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
import { formatHandle } from "@/lib/platform-display";

interface UserProfile {
  id: string;
  name: string | null;
  email: string;
  image: string | null;
  plan: string;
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
  /** The creator's own auto-editing switch. Defaults ON. */
  autoEditingEnabled: boolean;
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

  if (isLoading) {
    return (
      <div className="relative flex h-[50vh] items-center justify-center">
        <RippleLoader variant="drop" className="absolute" />
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
      {/* ── Profile ─────────────────────────────────────────── */}
      <Card className="p-4" data-tutorial="settings-profile">
        <div className="flex items-center gap-3 mb-6">
          <div className="p-2.5 rounded-md border border-themed bg-[var(--surface-secondary)] text-themed-muted">
            <User className="h-5 w-5" />
          </div>
          <h2 className="text-body-sm font-medium text-themed">Profile</h2>
        </div>

        <div className="space-y-4">
          {/* Avatar */}
          <div>
            <label className="text-sm text-themed-muted mb-1.5 block">Profile Picture</label>
            <div className="flex items-center gap-4">
              <div className="relative group">
                {/* A dead avatar URL used to paint its ALT TEXT ("Profile")
                    out of the circle — see ImageWithFallback. The initials
                    frame is the same 64px the image occupies, so the hover
                    overlay lands on the same box either way. */}
                <ImageWithFallback
                  src={profile?.image}
                  alt="Profile"
                  className="h-16 w-16 overflow-hidden rounded-full border-2 border-themed object-cover"
                  fallback={
                    <div className="flex h-16 w-16 items-center justify-center rounded-full border border-themed bg-[var(--surface-secondary)] text-body-sm font-medium text-themed-body">
                      {(profile?.name ?? profile?.email ?? "U")
                        .split(" ")
                        .map((w) => w[0])
                        .join("")
                        .toUpperCase()
                        .slice(0, 2)}
                    </div>
                  }
                />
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
                    className="relative flex min-h-11 items-center gap-1 text-label font-medium text-[var(--color-danger)] transition-colors duration-state ease-state hover:underline sm:min-h-0"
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
                variant="primary"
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
      <Card className="p-4">
        <div className="mb-6 flex items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="rounded-md border border-themed bg-[var(--surface-secondary)] p-2.5 text-themed-muted">
              <Pencil className="h-5 w-5" />
            </div>
            <div>
              <h2 className="text-body-sm font-medium text-themed">About you</h2>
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
                className="shrink-0 text-label font-medium text-[var(--link)] transition-colors duration-state ease-state hover:underline"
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
              variant="primary"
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
      </div>

      {/* ── HOW THIS PAGE IS LAID OUT (2026-08-23, owner: "theres weird
          spacing gaps on the settings page") ─────────────────────────────
          Three rules, and they are about WHICH cards share a row, never about
          stretching a short card to match a tall one (that is ruled out — a
          400px-tall card holding one toggle is worse than the gap):

           1. FULL WIDTH when the card's content is horizontal or list-shaped:
              a row list, a stat strip, an inline field + button. Plan &
              Billing, Payouts, Connected Accounts, Danger Zone.
           2. A PAIRED ROW only between cards of the same height class. Form
              cards (a vertical stack of fields) pair with form cards:
              Profile | About you, Password | Email notifications. A form card
              never sits beside a single switch — that was the 400px void
              beside Password, and the one beside Auto editing.
           3. SHORT PREFERENCE CARDS (one row: a label, a description and one
              control) sit together in ONE FLEX ROW that SHARES ITS WIDTH:
              Appearance, Auto editing, Setup Guide. Every card grows to take
              an equal share of whatever is left, so the row always ends flush
              — with three cards, with two, with one.

          ── WHY NOT MASONRY (2026-08-23, second report) ───────────────────
          The first attempt put all four short cards in a two-column masonry
          block. Masonry survives Auto editing rendering null (see below) but
          it BALANCES BY TOTAL HEIGHT, so one card much taller than the rest
          still ends one column early: 105px of dead column with Auto editing
          present, 302px without it — the void the owner measured at "about
          250px". Balancing was never going to fix it, because the block did
          not hold peers.

          Two changes make them peers, and remove the rag entirely:
            - My dashboard carries two nested toggle cards and is twice the
              height of any other preference card. It is not a peer, so it
              goes FULL WIDTH under rule 1 (two toggle rows = list-shaped).
              Full width also lets its own two-column inner grid breathe, so
              the card gets SHORTER, not taller.
            - The three remaining cards are one flex row with a per-card
              basis and grow, not fixed columns. A card that renders null
              leaves NO cell behind — the survivors simply take its share —
              which is the same property masonry was chosen for, without the
              ragged bottom.

          Heights are NOT equalised: `items-start` keeps every card at its own
          content height (a 400px card holding one toggle is worse than a gap).
          Only the WIDTH is shared.

          Density is untouched: same gap-4, same p-4, no new padding. */}

      {/* ── Password | Email notifications — rule 2, two form cards ── */}
      <div className="grid items-start grid-cols-1 gap-4 lg:grid-cols-2">
      <PasswordSection />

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
      </div>

      {/* ── My dashboard — rule 1, full width. Two toggle ROWS, i.e.
          list-shaped, and by far the tallest preference card; beside a
          one-row card it is what left the column short. Its own inner grid
          is already two-up, so the extra width makes it shorter. ── */}
      <MyDashboardVisibilityCard
        hideRoadmap={profile?.hideDashboardRoadmap ?? false}
        hideTodos={profile?.hideDashboardTodos ?? false}
      />

      {/* ── Preferences — rule 3. One flex row of equal shares. `basis-72`
          is the width below which a card wraps to the next line and the
          line's cards re-share the full width; there is never an empty
          cell. ── */}
      <div className="flex flex-wrap items-start gap-4 [&>*]:min-w-0 [&>*]:flex-1 [&>*]:basis-72">
      {/* ── Appearance ──────────────────────────────────────── */}
      <Card className="p-4" data-tutorial="settings-appearance">
        <div className="flex items-center gap-3 mb-6">
          <div className="p-2.5 rounded-md border border-themed bg-[var(--surface-secondary)] text-themed-muted">
            {theme === "dark" ? <Moon className="h-5 w-5" /> : <Sun className="h-5 w-5" />}
          </div>
          <h2 className="text-body-sm font-medium text-themed">Appearance</h2>
        </div>

        <div className="flex items-center justify-between">
          <div>
            <p className="text-sm font-medium text-themed">Theme</p>
            <p className="text-xs text-themed-muted mt-0.5">
              Switch between light and dark mode.
            </p>
          </div>
          {/* Neutral, like every other switch. This is a PREFERENCE that is
              merely set, not the focal action of the page — it wore the accent
              on both the track and the knob and was the loudest object in the
              right-hand column, louder than any Save. Same neutral
              foreground/background pair the canonical Toggle now uses. */}
          <button
            onClick={toggle}
            aria-label="Switch between light and dark mode"
            className="relative flex h-10 w-20 items-center rounded-full border border-themed bg-[var(--surface-secondary)] p-1 transition-colors duration-state ease-state focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-primary)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--background)]"
          >
            <div
              className={`flex h-8 w-8 items-center justify-center rounded-full bg-[var(--foreground)] text-[var(--background)] transition-transform duration-300 ${
                theme === "light" ? "translate-x-0" : "translate-x-10"
              }`}
            >
              {theme === "dark" ? (
                <Moon className="h-4 w-4" />
              ) : (
                <Sun className="h-4 w-4" />
              )}
            </div>
          </button>
        </div>
      </Card>

      {/* ── Auto editing (owner 2026-08-18) — default ON; off removes the
          clips hand-off from every composer and planner surface. ── */}
      <AutoEditingCard
        autoEditingEnabled={profile?.autoEditingEnabled ?? true}
      />

      {/* ── Setup guide ─────────────────────────────────────── */}
      <Card className="p-4" data-tutorial="replay-tutorial">
        <div className="flex items-center gap-3 mb-6">
          <div className="p-2.5 rounded-md border border-themed bg-[var(--surface-secondary)] text-themed-muted">
            <RotateCcw className="h-5 w-5" />
          </div>
          <h2 className="text-body-sm font-medium text-themed">Setup Guide</h2>
        </div>
        <div className="flex items-center justify-between gap-3">
          <div className="min-w-0">
            <p className="text-sm font-medium text-themed">Replay Setup Guide</p>
            <p className="text-xs text-themed-muted mt-0.5">
              Walk through the guided campaign setup again.
            </p>
          </div>
          <Button
            variant="secondary"
            size="sm"
            className="shrink-0"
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
            {/* shrink-0: the card is now one of three sharing a row, and a
                flex icon with no floor squashes to an ellipse there. */}
            <RotateCcw className="h-4 w-4 mr-2 shrink-0" />
            Replay
          </Button>
        </div>
      </Card>
      </div>

      {/* ── Plan & Billing ──────────────────────────────────── */}
      <Card className="p-4">
        <div className="flex items-center gap-3 mb-6">
          <div className="p-2.5 rounded-md border border-themed bg-[var(--surface-secondary)] text-themed-muted">
            <Crown className="h-5 w-5" />
          </div>
          <h2 className="text-body-sm font-medium text-themed">
            Plan & Billing
          </h2>
        </div>

        {/* A right-aligned action beside left-aligned text is the shape that
            clips at 390: the label is `whitespace-nowrap`, so flex shrinking
            the button does not reflow it, it CUTS IT OFF — the owner's
            "anage Subscriptio", 27px lost. `shrink-0` stops the squeeze;
            `flex-wrap` decides WHERE the width comes from. With shrink-0
            alone the sentence gives it all up and ribbons into four one-word
            lines; wrapping drops the button onto its own line instead and is
            both easier to read AND 13px SHORTER at 390 (5117px -> 5104px).
            Nothing changes at 1440, where both already fit on one line.
            The Setup Guide row below does NOT wrap — its label is short
            enough that wrapping only adds height. */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex min-w-0 items-center gap-3">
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
              variant="primary"
              size="sm"
              className="shrink-0"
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
              className="shrink-0"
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
      </Card>

      {/* ── Payouts (Stripe Connect) ────────────────────────────
          Self-gating: renders nothing unless STRIPE_CONNECT_ENABLED is on
          (the endpoint 404s otherwise). Skipped for BRAND/org accounts —
          payouts are a creator surface; brands fund cycles on the payments
          page. */}
      {profile?.role !== "BRAND" && <ConnectPayoutsCard />}

      {/* ── Connected Accounts ──────────────────────────────── */}
      <Card className="p-4" data-testid="connected-accounts-card">
        <div className="mb-3 flex items-center gap-2.5">
          <Share2 className="h-4 w-4 text-themed-dim" aria-hidden="true" />
          <h2 className="text-body-sm font-medium text-themed">
            Connected Accounts
          </h2>
        </div>

        {accounts.length === 0 ? (
          <p className="text-sm text-themed-dim">
            No accounts connected yet.{" "}
            <a href={ACCOUNTS_SURFACE_PATH} className="text-[var(--link)] hover:underline">
              Connect one
            </a>
            .
          </p>
        ) : (
          <div className="space-y-1.5">
            {accounts.map((account) => (
              <div
                key={account.id}
                data-testid="connected-account-row"
                className="flex min-h-11 items-center gap-2 rounded-lg border border-themed px-2.5 py-1.5 surface-secondary"
              >
                <div
                  className="shrink-0 rounded-sm bg-[var(--surface-hover)] p-1 text-themed-body"
                >
                  {account.platform.toUpperCase() === "INSTAGRAM" ? (
                    <Instagram className="h-3.5 w-3.5" />
                  ) : (
                    <svg
                      className="h-3.5 w-3.5 fill-current"
                      viewBox="0 0 448 512"
                      xmlns="http://www.w3.org/2000/svg"
                    >
                      <path d="M448,209.91a210.06,210.06,0,0,1-122.77-39.25V349.38A162.55,162.55,0,1,1,185,188.31V278.2a74.62,74.62,0,1,0,52.23,71.18V0l88,0a121.18,121.18,0,0,0,1.86,22.17h0A122.18,122.18,0,0,0,381,102.39a121.43,121.43,0,0,0,67,20.14Z" />
                    </svg>
                  )}
                </div>
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium text-themed">
                    {formatHandle(account.username || account.platformUserId)}
                  </p>
                  <p className="truncate text-xs text-themed-dim">
                    {/* Was charAt(0)+slice(1).toLowerCase(), which printed
                        "Tiktok" and "Youtube" on the owner's own settings
                        page. Brand casing is not derivable from the enum, so
                        it comes from the ONE shared map. */}
                    {platformLabel(account.platform)}
                  </p>
                </div>
                <Button
                  variant="danger"
                  size="sm"
                  className="h-7 shrink-0 px-2 text-xs"
                  onClick={() => handleDisconnect(account.id)}
                >
                  Disconnect
                </Button>
              </div>
            ))}
          </div>
        )}
      </Card>


      {/* ── Danger Zone ─────────────────────────────────────── */}
      {/* The one card on this page that is allowed to carry a colour, because
          what it does cannot be undone. On the danger TOKEN, and only on the
          frame, the glyph and the heading. The dark override it used to carry
          also made that heading semi-transparent, which is not a thing a
          warning should ever be. */}
      <Card className="border-[color-mix(in_srgb,var(--color-danger)_30%,transparent)] p-4">
        <div className="mb-5 flex items-center gap-3">
          <div
            className="rounded-md border border-[color-mix(in_srgb,var(--color-danger)_30%,transparent)] bg-[color-mix(in_srgb,var(--color-danger)_12%,var(--surface))] p-2.5"
            style={{ color: "var(--color-danger)" }}
          >
            <Shield className="h-5 w-5" aria-hidden="true" />
          </div>
          <h2 className="text-body-sm font-medium text-[var(--color-danger)]">
            Danger Zone
          </h2>
        </div>

        <p className="mb-4 max-w-prose text-caption leading-relaxed text-themed-muted">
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
