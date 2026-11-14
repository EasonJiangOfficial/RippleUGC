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
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useSession } from "next-auth/react";
import { sessionIsEditor } from "@/lib/editor/session";
import { notifyOnboardingDisplayChanged } from "@/lib/onboarding/display-sync";
import { Card } from "@/components/shadcn/card";
import { RippleLoader } from "@/components/shadcn/ripple-loader";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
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
import { CreatorEditorRoster } from "@/components/editor/CreatorEditorRoster";
import { useToast } from "@/lib/toast-context";
import { useTheme } from "@/lib/theme-context";
import { safeJson } from "@/lib/safe-json";
import { ACCOUNTS_SURFACE_PATH } from "@/lib/accounts-surface";
import {
  User,
  Mail,
  LifeBuoy,
  Instagram,
  Share2,
  Crown,
  CalendarDays,
  Sun,
  Moon,
  Camera,
  X,
  Map as MapIcon,
  PlayCircle,
  RotateCcw,
  Pencil,
} from "lucide-react";
import { format } from "date-fns";
import { formatHandle } from "@/lib/platform-display";
import {
  SettingsColumns,
  SettingsShareRow,
  SettingsStack,
} from "@/components/settings/SettingsLayout";
import { SettingsCardHeader } from "@/components/settings/SettingsCardHeader";
import { PLAN_BILLING_HREF } from "@/lib/plan/refusal-action";
import { CREATOR_ROADMAP_PATH } from "@/lib/creator/onboarding-roadmap-shared";

interface UserProfile {
  id: string;
  name: string | null;
  email: string;
  image: string | null;
  /**
   * ⚠️ THE RAW COLUMN — registration writes "MAX" for every signup, so this is
   * NOT an entitlement. Never render it as one; read `effectivePlan` /
   * `softwareFeaturesAvailable` below. Kept on the type because it is still
   * what the PATCH response echoes back.
   */
  plan: string;
  /** The plan the server's own gates enforce (a lapsed trial reads FREE). */
  effectivePlan?: string;
  /** May this account use the PRO/MAX feature set? Excludes a trial. */
  proFeaturesAvailable?: boolean;
  /**
   * May this account use the SOFTWARE feature set — every SOLD tier including
   * LITE, still excluding a trial? This, not `proFeaturesAvailable`, is what
   * separates "paying" from "trialing": a paying LITE subscriber has
   * `proFeaturesAvailable === false`.
   */
  softwareFeaturesAvailable?: boolean;
  /** Is there a Stripe customer for `POST /api/stripe/portal` to open? */
  hasBillingAccount?: boolean;
  role: string;
  isEditorStaff?: boolean;
  createdAt: string;
  /** Set when the creator put the onboarding page away. Presentation only. */
  roadmapDismissedAt?: string | null;
  creatorHeadline: string | null;
  creatorBio: string | null;
  /** SELF-ONLY marketplace About source for the "Use my marketplace bio" prefill. */
  marketplaceAbout: { headline: string | null; bio: string | null } | null;
  emailOnPostSuccess: boolean;
  emailOnPostFailure: boolean;
  emailOnPostReminder: boolean;
  emailOnCreatorAlerts: boolean;
  emailOnPerformance: boolean;
  emailOnDailyTarget: boolean;
  /** Creator self-hide preferences for the two /dashboard blocks (reversible). */
  hideDashboardRoadmap: boolean;
  hideDashboardTodos: boolean;
  /** The creator's own auto-editing switch. Defaults ON. */
  autoEditingEnabled: boolean;
  /** "Require approval by default" (owner 2026-10-23). Defaults false. */
  requireApprovalByDefault?: boolean;
  /** Auto-add empty planner rows from each deal's daily target. Defaults ON. */
  autoDailyRowsEnabled?: boolean;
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
  const { data: session, update: updateSession } = useSession();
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
  // Every value here is transported, not computed: GET /api/user/profile runs
  // the same lib/plan.ts + lib/plan-entitlement.ts helpers every route guard
  // uses. The only local logic is the fallback for an OLDER BUNDLE / an
  // in-flight profile — `effectivePlan` absent means "we do not know yet", and
  // the honest render for that is the least-entitled one (FREE), never the raw
  // `plan` column, which registration sets to MAX for every signup.
  const shownPlan = profile?.effectivePlan ?? "FREE";
  const softwareFeaturesAvailable =
    profile?.softwareFeaturesAvailable === true;
  const planIsAdmin = shownPlan === "ADMIN";
  const planIsLite = shownPlan === "LITE";
  /**
   * Trial-funded: the server resolved a paid-tier plan (an ACTIVE trial reads
   * MAX) yet withheld the feature set. That pairing is what a trial IS.
   *
   * ⚠️ Tested on `softwareFeaturesAvailable`, NOT `proFeaturesAvailable`: that
   * field narrowed to the VA-seat gate, so a paying LITE subscriber is false
   * on it and would be mislabelled a trial.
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
    <SettingsStack>
      {/* Rule 2 — ONE packing group of four account forms. They are NOT
          two fixed pairs any more: a pair row starts level, so the shorter
          card of each pair ended early and left the air the owner reported
          three times. Packed, column 1 simply continues with the next card.
          See components/settings/SettingsLayout.tsx. */}
      <SettingsColumns>
      {/* ── Profile ─────────────────────────────────────────── */}
      <Card className="p-4" data-tutorial="settings-profile">
        <SettingsCardHeader icon={User} title="Profile" />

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
            <div className="flex items-center gap-3 h-12 px-4 glass-input rounded-control">
              <Mail className="h-4 w-4 text-themed-dim" />
              <span className="text-sm text-themed-muted">{profile?.email}</span>
            </div>
          </div>

          <div>
            <label className="text-sm text-themed-muted mb-1.5 block">
              Member since
            </label>
            <div className="flex items-center gap-3 h-12 px-4 glass-input rounded-control">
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

      <EmailNotificationsCard
        prefs={{
          emailOnPostSuccess: profile?.emailOnPostSuccess ?? true,
          emailOnPostFailure: profile?.emailOnPostFailure ?? true,
          emailOnPostReminder: profile?.emailOnPostReminder ?? true,
          emailOnPerformance: profile?.emailOnPerformance ?? true,
          emailOnDailyTarget: profile?.emailOnDailyTarget ?? true,
        }}
        savingPref={savingPref}
        onToggle={handleToggleEmailPref}
      />

      {/* THE ORDER OF THIS GROUP IS MEASURED, NOT AESTHETIC, and it changed
          again in the owner’s FOURTH report. A CSS column flow breaks only
          BETWEEN cards, so the order decides where the break lands and
          therefore how far apart the two columns end. At 1440, all four cards
          at 536px wide (Profile 439, Password 385, About you 416, Email
          notifications 345):

            Profile/About/Password/Email .....  871 vs 746, 125px ragged
            Profile/Password/About/Email .....  840 vs 777,  63px ragged  <- was
            Profile/Email/Password/About .....  800 vs 817,  17px ragged  <- is

          63px under Email notifications is the second card in the owner’s
          report-4 screenshots. Putting the SHORT card second is what lets the
          break land near the half; every other order leaves a big block that
          must go wholly in one column or the other.

          Reading order at 390 is the single-column document order, so it is
          now Profile, Email notifications, Password, About you. No card
          depends on the one before it, and the two you are most likely to
          have come here to change (identity, then alerts) are still first;
          About you is the least urgent and goes last. Re-run
          e2e/visual/tools/settingsgap.mjs before reordering again. */}
      <PasswordSection />

      {/* ── About you (creator-written, shown on the community roster) ───── */}
      <Card className="p-4">
        <SettingsCardHeader
          icon={Pencil}
          title="About you"
          description="Shown to community leaders on your creator card."
          action={
            profile?.marketplaceAbout &&
            (profile.marketplaceAbout.headline ||
              profile.marketplaceAbout.bio) ? (
              <button
                type="button"
                onClick={handleUseMarketplaceBio}
                className="text-label font-medium text-[var(--link)] transition-colors duration-state ease-state hover:underline"
              >
                Use my marketplace bio
              </button>
            ) : undefined
          }
        />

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
      {/* THE LAYOUT RULE FOR THIS PAGE AND EVERY OTHER SETTINGS FACET LIVES
          IN components/settings/SettingsLayout.tsx. Read it before adding a
          card, and change it there rather than inventing a fifth scheme here
          — three authors already did that, which is why the owner kept
          finding new gaps. Each group below names the rule it applies. */}


      </SettingsColumns>

      {/* ── My planner — rule 1, full width. Two toggle ROWS, i.e.
          list-shaped, and by far the tallest preference card; beside a
          one-row card it is what left the column short. Its own inner grid
          is already two-up, so the extra width makes it shorter. ── */}
      <MyDashboardVisibilityCard
        hideRoadmap={profile?.hideDashboardRoadmap ?? false}
        hideTodos={profile?.hideDashboardTodos ?? false}
        requireApprovalByDefault={profile?.requireApprovalByDefault ?? false}
        autoDailyRowsEnabled={profile?.autoDailyRowsEnabled ?? true}
      />

      {/* ── Preferences — rule 3, a share row of three short cards. NOT
          packed: measured at 1440, packing these three at 2 columns made the
          row TALLER (251px vs 185px) and MORE ragged (82px vs 67px), because
          three short cards already get a column each here and packing only
          takes the third column away. See rule 3 in
          components/settings/SettingsLayout.tsx for the full numbers.

          ORDER IS LOAD-BEARING, and not the way you would guess. Auto editing
          is the TALLEST of the three and it sits in the MIDDLE on purpose: it
          separates the air under Appearance from the air under Setup Guide.
          Moved to the end, those two pockets become adjacent and merge into
          one rectangle — measured at 1440, the largest empty rectangle on this
          facet went from 30 802px² to 49 754px² on that move alone, with no
          other change. Air split into two small pockets reads as rhythm; the
          same air in one wide block reads as a hole.

          Auto editing renders null for a creator with no assigned editor, and
          a share row leaves NO empty cell when it does — the other two simply
          re-share the width. ── */}
      <SettingsShareRow>
      {/* ── Appearance ──────────────────────────────────────── */}
      <Card className="p-4" data-tutorial="settings-appearance">
        <SettingsCardHeader icon={theme === "dark" ? Moon : Sun} title="Appearance" />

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

      {/* ── Setup guide ─────────────────────────────────────── */}
      {profile && !profile.isEditorStaff && !sessionIsEditor(session?.user as { role?: string; teamMemberships?: { role?: string }[] } | undefined) && <Card className="p-4" data-tutorial="replay-tutorial">
        <SettingsCardHeader icon={RotateCcw} title="Setup Guide" />
        <div className="flex items-center justify-between gap-3">
          <div className="min-w-0">
            <p className="text-sm font-medium text-themed">Replay Setup Guide</p>
            <p className="text-xs text-themed-muted mt-0.5">
              Walk through the guided UGC deal setup again.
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

        {/* ── The welcome video ─────────────────────────────────────────
            Owner, 2026-09-06: *"You should be able to dismiss it. This page
            should not stay there. Videos will always be in settings."*

            ⚠️ ALWAYS RENDERED, dismissed or not — "always in settings" is the
            sentence, and a door that only appears after you have used the
            dismiss button is not always.

            ⛳ ONE VIDEO SINCE 2026-09-16, and it plays at the TOP of /roadmap
            (owner: *"replace all the entire onboarding vids with just this
            video, put it above the roadmap"*). The per-step players and their
            play route are gone, so this is a link to the one surface that has
            it. `/roadmap` renders for a dismissed creator on purpose — see
            `creatorRoadmapHidden`, which hides the NAV ROW and never the page.

            ⛔ IT DOES NOT CLEAR THE STAMP. Watching the video is not the same
            request as putting the page back in the nav; that is the row below,
            and conflating them would re-add a row the creator removed every
            time they wanted to re-watch it. */}
        <div className="mt-4 flex items-center justify-between gap-3 border-t border-themed pt-4">
          <div className="min-w-0">
            <p className="text-sm font-medium text-themed">Welcome video</p>
            <p className="mt-0.5 text-xs text-themed-muted">
              Re-watch the Ripple walkthrough any time.
            </p>
          </div>
          <Button
            variant="secondary"
            size="sm"
            className="shrink-0"
            data-testid="settings-onboarding-videos"
            onClick={() => router.push(CREATOR_ROADMAP_PATH)}
          >
            <PlayCircle className="mr-2 h-4 w-4 shrink-0" />
            Watch video
          </Button>
        </div>

        {/* ── Bring onboarding back ─────────────────────────────────────
            Owner, 2026-08-28: *"after onboaridng is put away the onboarding
            page sho8uld no longer show up"*, restated 2026-09-06. Putting it
            away removes the Onboarding NAV ROW, so the undo cannot live behind
            that row — it lives here, beside "Replay Setup Guide", because this
            card is already where a creator comes to re-open setup.

            Only rendered once it has actually been put away: a "bring it
            back" button for something that never went away is noise.

            ⚠️ It clears a DISPLAY stamp and nothing else. Every step still
            reads live setup, so bringing it back shows exactly where the
            creator stands rather than a list that was frozen when they
            dismissed it. */}
        {profile?.roadmapDismissedAt && (
          <div className="mt-4 flex items-center justify-between gap-3 border-t border-themed pt-4">
            <div className="min-w-0">
              <p className="text-sm font-medium text-themed">Onboarding</p>
              <p className="mt-0.5 text-xs text-themed-muted">
                You put it away. Bring it back to check your setup.
              </p>
            </div>
            <Button
              variant="secondary"
              size="sm"
              className="shrink-0"
              onClick={async () => {
                const res = await fetch("/api/user/profile", {
                  method: "PATCH",
                  headers: { "Content-Type": "application/json" },
                  body: JSON.stringify({ roadmapDismissed: false }),
                }).catch(() => null);
                // Brings the Sidebar row back without a reload — only on an
                // accepted write. See lib/onboarding/display-sync.ts.
                if (res?.ok) notifyOnboardingDisplayChanged();
                router.push(CREATOR_ROADMAP_PATH);
              }}
            >
              <MapIcon className="mr-2 h-4 w-4 shrink-0" />
              Bring back
            </Button>
          </div>
        )}
      </Card>}

      {/* ── Auto editing (owner 2026-08-18) — default ON; off removes the
          clips hand-off from every composer and planner surface. ── */}
      <AutoEditingCard
        autoEditingEnabled={profile?.autoEditingEnabled ?? true}
      />
      </SettingsShareRow>

      {/* ── Plan & Billing ──────────────────────────────────── */}
      <Card className="p-4">
        <SettingsCardHeader icon={Crown} meaning="money" title="Plan & Billing" />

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
            {/* ENTITLEMENT, NOT THE COLUMN. Registration writes `plan: "MAX"`
                for every signup, so the old `profile.plan` read here showed a
                green "MAX · full access to all features" badge to every
                trialing creator — and to every creator whose trial had lapsed
                undecided — while the server's own gates said no. This is the
                loudest entitlement claim in the product; it renders the
                server's answers and re-derives nothing.

                DESIGN: status is TYPOGRAPHIC — a 7px square dot plus a micro
                caps label (Inter) in the status colour, never a filled pill.
                Same recipe as components/posts/BoostedMark.tsx. NOT
                colour-alone: the plan word and the sentence beside it carry
                the meaning in greyscale. */}
            <span
              data-testid="settings-plan-mark"
              className={`inline-flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-[0.14em] ${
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
                  ? // LITE posts like any plan but has no Ripple editing pool.
                    // "Full access" would over-promise editing it cannot buy.
                    "Lite: every posting feature. Ripple editors are on Pro and Max, or with an editor assigned to you."
                  : shownPlan === "PRO" && softwareFeaturesAvailable
                    ? // ⚠️ PRO IS SPLIT OUT FROM MAX ON PURPOSE. PRO used to
                      // share MAX's "You have full access to all features.",
                      // which is false — the Inspiration research agent is
                      // `lite: false, pro: false, max: true`
                      // (lib/plan/upgrade-offer.ts:133), and Max carries higher
                      // limits besides. It also contradicted the sidebar, which
                      // now offers a PRO creator an upgrade in the same
                      // viewport: the app telling them they have everything
                      // next to a button selling more. Reported by a live user
                      // 2026-09-07.
                      "Ripple Max adds the Inspiration research agent, AI video feedback and higher limits."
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
              Subscription" to every creator who had never paid a cent. Its
              only possible outcome for them was an error toast.
              `hasBillingAccount` is the server's boolean answer to exactly the
              question the route asks. Anyone without one gets the action that
              DOES work: pick a plan. */}
          {profile?.hasBillingAccount ? (
            <Link
              href={PLAN_BILLING_HREF}
              data-testid="settings-manage-billing"
              className="inline-flex h-8 shrink-0 items-center justify-center whitespace-nowrap px-3 text-control font-medium glass-button text-themed hover:text-themed [@media(pointer:coarse)]:min-h-11"
            >
              Manage subscription
            </Link>
          ) : (
            <Button
              variant="primary"
              size="sm"
              className="shrink-0"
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
            <p className="text-xs text-themed-dim mt-1">UGC Deals</p>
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

      {/* Org editor queue + avg time. Self-hides when the creator has none. */}
      <CreatorEditorRoster />

      {/* ── Payouts (Stripe Connect) ────────────────────────────
          Self-gating: renders nothing unless STRIPE_CONNECT_ENABLED is on
          (the endpoint 404s otherwise). Skipped for BRAND/org accounts —
          payouts are a creator surface; brands fund cycles on the payments
          page. */}
      {profile?.role !== "BRAND" && <ConnectPayoutsCard />}

      {/* ── Connected Accounts ──────────────────────────────── */}
      <Card className="p-4" data-testid="connected-accounts-card">
        <SettingsCardHeader icon={Share2} title="Connected Accounts" />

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


      {/* ── Closing your account ────────────────────────────── */}
      {/* Owner ruling 2026-09-03: creators do not delete their own accounts.
          There is no self-serve control here and no route behind one; the
          request goes through support, on the same /support link the billing
          and payout surfaces already use. The card stays so the stack does not
          end on a dangling gap where the old red card was. */}
      <Card className="p-4">
        <SettingsCardHeader icon={LifeBuoy} title="Account help" />

        <p className="max-w-prose text-caption leading-relaxed text-themed-muted">
          Need to close your account, or change something you cannot change
          here?{" "}
          <Link
            href="/support"
            className="text-[var(--link)] hover:text-[var(--color-primary-hover)]"
          >
            Contact support
          </Link>{" "}
          and the team will take it from there.
        </p>
      </Card>

    </SettingsStack>
  );
}
