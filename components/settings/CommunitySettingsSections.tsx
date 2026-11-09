"use client";

/**
 * COMMUNITY facet group for the unified settings page (feature #71).
 *
 * Moved verbatim from the old app/community/settings/page.tsx (composition/
 * reflow, NOT a rewrite): community profile + logo, brand colors, creator-alert
 * email, and visibility. Community is metrics-only — NO program details, payout,
 * posting, or delete-account danger zone. The unified page (app/settings/page.tsx)
 * mounts this group only for a community LEADER (session role BRAND, orgType
 * COMMUNITY).
 *
 * Two changes vs the original community page, both to fit the unified page:
 *  - the page <h1>Community settings</h1> header moved up to the composer, and
 *  - Visibility became the self-contained VisibilitySettingsCard (identical
 *    request shape).
 * Talks to PATCH/GET /api/community/settings; logo reuses /api/brand/logo.
 * See docs/plans/community-routing.md.
 */
import { useEffect, useState, useCallback } from "react";
import { Card } from "@/components/shadcn/card";
import { ImageWithFallback } from "@/components/ui/ImageWithFallback";
import { RippleLoader } from "@/components/shadcn/ripple-loader";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { Spinner } from "@/components/ui/Spinner";
import { CreatorAlertEmailCard } from "@/components/settings/CreatorAlertEmailCard";
import { DiscordLeaderboardCard } from "@/components/settings/DiscordLeaderboardCard";
import { InspoChannelCard } from "@/components/settings/InspoChannelCard";
import { VisibilitySettingsCard } from "@/components/settings/VisibilitySettingsCard";
import { AudienceVisibilityCard } from "@/components/settings/AudienceVisibilityCard";
import { MemberStatusSettings } from "@/components/settings/MemberStatusSettings";
import { TrackerPhaseSettings } from "@/components/settings/TrackerPhaseSettings";
import { COMMUNITY_CREATOR_HIDEABLE_NAV_ITEMS } from "@/lib/org/hideable-nav-items";
import { useToast } from "@/lib/toast-context";
import { safeJson } from "@/lib/safe-json";
import { OwnerOnlyBadge, OWNER_ONLY_TITLE } from "@/components/settings/OwnerOnlyBadge";
import { cn } from "@/lib/utils";
import {
  Building2,
  Globe,
  Image as ImageIcon,
  Upload,
  Palette,
  Save,
  User,
} from "lucide-react";
import {
  SettingsColumns,
  SettingsStack,
} from "@/components/settings/SettingsLayout";
import { SettingsCardHeader } from "@/components/settings/SettingsCardHeader";

// ─── Helpers ────────────────────────────────────────────────────────────────

/** Pick readable preview text (light or dark) for a given hex background. */
function readableText(hex: string): string {
  const m = /^#?([a-f\d]{2})([a-f\d]{2})([a-f\d]{2})$/i.exec(hex);
  if (!m) return "var(--foreground)";
  const [r, g, b] = [1, 2, 3].map((i) => parseInt(m[i], 16) / 255);
  const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  return lum < 0.5 ? "#f4f4f5" : "#111111";
}

// ─── Types ──────────────────────────────────────────────────────────────────

interface CommunitySettings {
  brandName: string;
  name: string;
  brandWebsite: string;
  brandLogo: string;
  brandColors: {
    primary: string;
    secondary: string;
    background?: string | null;
  };
}

// ─── Main Component ─────────────────────────────────────────────────────────

/**
 * @param isOwner  Whether the acting session OWNS the community org (vs. a
 *                 MANAGER seat — see sessionOwnsCommunityOrg, app/settings/page.tsx).
 *                 This group renders for OWNER *or* MANAGER (requireCommunityLeader
 *                 grants both), and PATCH /api/community/settings is leader-wide
 *                 for MOST fields (name/branding/visibility) — so the Community
 *                 Profile + Brand Colors cards below stay fully enabled for a
 *                 manager. The ONE owner-only exception in this file: the logo
 *                 upload/delete reuses POST/DELETE /api/brand/logo, which is
 *                 requireBrandOwner (OWNER-only) regardless of org kind — so only
 *                 that sub-section disables. FeaturesSettingsCard /
 *                 AudienceVisibilityCard get
 *                 `disabled` too: those fields ARE in the community route's
 *                 explicit owner-only allowlist (see app/api/community/settings/route.ts).
 *                 Defaults to true (owner) so a caller that forgets the prop
 *                 fails safe to today's behavior.
 */
export function CommunitySettingsSections({ isOwner = true }: { isOwner?: boolean }) {
  const toast = useToast();
  const disabled = !isOwner;

  // Loading states
  const [isLoading, setIsLoading] = useState(true);
  const [isSavingProfile, setIsSavingProfile] = useState(false);
  const [isSavingColors, setIsSavingColors] = useState(false);

  // Community profile
  const [settings, setSettings] = useState<CommunitySettings>({
    brandName: "",
    name: "",
    brandWebsite: "",
    brandLogo: "",
    brandColors: { primary: "#0a66ed", secondary: "#06B6D4" },
  });

  // Color editing (separate from profile to allow independent save)
  const [colors, setColors] = useState<{
    primary: string;
    secondary: string;
    background: string | null;
  }>({ primary: "#0a66ed", secondary: "#06B6D4", background: null });

  // Logo upload
  const [isUploadingLogo, setIsUploadingLogo] = useState(false);
  const [logoPreview, setLogoPreview] = useState<string | null>(null);

  // ── Fetch ───────────────────────────────────────────────────────────────

  const fetchSettings = useCallback(async () => {
    try {
      const res = await fetch("/api/community/settings");
      if (!res.ok) throw new Error("Failed to fetch settings");
      const raw = await safeJson<Partial<CommunitySettings>>(res);
      if (raw === null) throw new Error("Settings API returned an empty/invalid body");
      const normalized: CommunitySettings = {
        brandName: raw.brandName ?? "",
        name: raw.name ?? "",
        brandWebsite: raw.brandWebsite ?? "",
        brandLogo: raw.brandLogo ?? "",
        brandColors: raw.brandColors ?? {
          primary: "#0a66ed",
          secondary: "#06B6D4",
        },
      };
      setSettings(normalized);
      setColors({
        primary: normalized.brandColors.primary,
        secondary: normalized.brandColors.secondary,
        background: normalized.brandColors.background ?? null,
      });
      if (normalized.brandLogo) {
        setLogoPreview(`/api/brand/logo?v=${Date.now()}`);
      } else {
        setLogoPreview(null);
      }
    } catch {
      toast.error("Failed to load community settings");
    }
  }, [toast]);

  useEffect(() => {
    fetchSettings().finally(() => setIsLoading(false));
  }, [fetchSettings]);

  // ── Profile Handlers ──────────────────────────────────────────────────

  const handleSaveProfile = async () => {
    if (!settings.brandName.trim()) {
      toast.error("Community name is required");
      return;
    }
    setIsSavingProfile(true);
    try {
      const payload: Record<string, string> = {
        brandName: settings.brandName.trim(),
      };
      const contactName = settings.name.trim();
      if (contactName) payload.name = contactName;
      const website = settings.brandWebsite.trim();
      if (website) payload.brandWebsite = website;

      const res = await fetch("/api/community/settings", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });

      if (!res.ok) {
        const data = await res
          .json()
          .catch(() => ({ error: "Request failed" }));
        throw new Error(
          typeof data.error === "string" ? data.error : "Failed to save",
        );
      }

      const raw = (await res.json()) as Partial<CommunitySettings>;
      setSettings((prev) => ({
        ...prev,
        brandName: raw.brandName ?? prev.brandName,
        name: raw.name ?? prev.name,
        brandWebsite: raw.brandWebsite ?? prev.brandWebsite,
        brandLogo: raw.brandLogo ?? prev.brandLogo,
        brandColors: raw.brandColors ?? prev.brandColors,
      }));
      toast.success("Community profile saved");
    } catch (err: unknown) {
      const message =
        err instanceof Error ? err.message : "Failed to save profile";
      toast.error(message);
    } finally {
      setIsSavingProfile(false);
    }
  };

  // ── Logo Upload Handlers ──────────────────────────────────────────────

  const handleLogoUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    if (disabled) return; // defense in depth — the file input is also disabled below.
    const file = e.target.files?.[0];
    if (!file) return;

    setIsUploadingLogo(true);
    try {
      const formData = new FormData();
      formData.append("file", file);
      const res = await fetch("/api/brand/logo", {
        method: "POST",
        body: formData,
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(
          typeof err.error === "string" ? err.error : "Upload failed",
        );
      }
      const { imageUrl } = (await res.json()) as { imageUrl: string };
      setLogoPreview(imageUrl);
      // Mark settings.brandLogo as present (actual storage path is managed server-side)
      setSettings((prev) => ({ ...prev, brandLogo: imageUrl }));
      // Notify sidebar + other listeners so they re-fetch the logo
      window.dispatchEvent(new CustomEvent("brand-logo-updated"));
      toast.success("Logo uploaded");
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : "Upload failed";
      toast.error(message);
    } finally {
      setIsUploadingLogo(false);
      e.target.value = ""; // allow re-selecting the same file
    }
  };

  const handleLogoDelete = async () => {
    if (disabled) return; // defense in depth — the Remove logo control is also disabled below.
    try {
      const res = await fetch("/api/brand/logo", { method: "DELETE" });
      if (!res.ok) throw new Error("Failed to remove logo");
      setLogoPreview(null);
      setSettings((prev) => ({ ...prev, brandLogo: "" }));
      window.dispatchEvent(new CustomEvent("brand-logo-updated"));
      toast.success("Logo removed");
    } catch {
      toast.error("Could not remove logo");
    }
  };

  // ── Color Handlers ────────────────────────────────────────────────────

  const handleSaveColors = async () => {
    setIsSavingColors(true);
    try {
      const res = await fetch("/api/community/settings", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ brandColors: colors }),
      });
      if (!res.ok) {
        const data = await res
          .json()
          .catch(() => ({ error: "Request failed" }));
        throw new Error(
          typeof data.error === "string" ? data.error : "Failed to save",
        );
      }
      const raw = (await res.json()) as Partial<CommunitySettings>;
      const nextColors = {
        primary: raw.brandColors?.primary ?? colors.primary,
        secondary: raw.brandColors?.secondary ?? colors.secondary,
        background: raw.brandColors?.background ?? null,
      };
      setSettings((prev) => ({ ...prev, brandColors: nextColors }));
      setColors(nextColors);
      // Notify theme injector to re-fetch colors immediately
      window.dispatchEvent(new CustomEvent("brand-colors-updated"));
      toast.success("Brand colors saved");
    } catch (err: unknown) {
      const message =
        err instanceof Error ? err.message : "Failed to save colors";
      toast.error(message);
    } finally {
      setIsSavingColors(false);
    }
  };

  // ── Loading State ─────────────────────────────────────────────────────

  if (isLoading) {
    return (
      <div className="relative flex h-[50vh] items-center justify-center">
        <RippleLoader variant="drop" className="absolute" />
      </div>
    );
  }

  // ── Render ────────────────────────────────────────────────────────────

  return (
    <SettingsStack>
      {/* Rule 2 — packed, not paired. Only TWO cards, so today this lays out
          exactly like the old pair did: with two cards, "balanced columns" and
          "one card per column" are the same split. It is a packing group
          anyway so that a third card, or a Community Profile that grows,
          rebalances instead of stretching or ending early.

          MEASURED, so nobody repeats the experiment: the creator-alert card
          (133.9px) was folded into this group to give column 2 something to
          continue with, and it made things WORSE — column 2 became 616.7 to
          column 1's 530.7, an 86px seam, where the two cards alone leave 63.9.
          Folding a short card in only helps when the tall card DOMINATES, as
          on the Brand facet (867 vs 467). Here it overshoots. */}
      <SettingsColumns>
      {/* ── Community Profile ──────────────────────────────────────── */}
      <Card className="p-4">
        <SettingsCardHeader
          icon={Building2}
          meaning="brand"
          title="Community Profile"
        />

        <div className="space-y-4">
          {/* Community Name */}
          <div>
            <label className="text-sm text-themed-muted mb-1.5 block">
              Community Name
            </label>
            <Input
              icon={Building2}
              value={settings.brandName}
              onChange={(e) =>
                setSettings({ ...settings, brandName: e.target.value })
              }
              placeholder="Acme Creators"
            />
          </div>

          {/* Contact Name */}
          <div>
            <label className="text-sm text-themed-muted mb-1.5 block">
              Contact Name
            </label>
            <Input
              icon={User}
              value={settings.name}
              onChange={(e) =>
                setSettings({ ...settings, name: e.target.value })
              }
              placeholder="Jane Doe"
            />
          </div>

          {/* Website URL */}
          <div>
            <label className="text-sm text-themed-muted mb-1.5 block">
              Website URL
            </label>
            <Input
              icon={Globe}
              value={settings.brandWebsite}
              onChange={(e) =>
                setSettings({ ...settings, brandWebsite: e.target.value })
              }
              placeholder="https://example.com"
            />
          </div>

          {/* Logo Upload — OWNER-ONLY: reuses POST/DELETE /api/brand/logo
              (requireBrandOwner) regardless of org kind, unlike the rest of
              this card's fields (leader-wide on the community route). */}
          <div>
            <label className="flex items-center gap-2 text-sm text-themed-muted mb-1.5">
              Community Logo
              {disabled && <OwnerOnlyBadge />}
            </label>
            <div className={cn("flex items-center gap-4", disabled && "opacity-60")}>
              {/* Current logo preview (clickable to upload) */}
              <label className={cn("relative group", disabled ? "cursor-not-allowed" : "cursor-pointer")}>
                <input
                  type="file"
                  accept="image/jpeg,image/png,image/webp"
                  onChange={handleLogoUpload}
                  disabled={isUploadingLogo || disabled}
                  className="hidden"
                />
                <div className="h-20 w-20 rounded-xl overflow-hidden surface-card border border-themed flex items-center justify-center">
                  {/* /api/brand/logo 404s once a logo is removed, and a
                      broken img paints its alt text — which ignores the
                      frame's radius and clip. Fall back to the same glyph the
                      no-logo branch renders. */}
                  <ImageWithFallback
                    src={logoPreview}
                    alt="Community logo"
                    className="h-full w-full object-contain"
                    fallback={<ImageIcon className="h-8 w-8 text-themed-dim" />}
                  />
                </div>
                <div className="absolute inset-0 rounded-xl bg-black/50 opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center">
                  <Upload className="h-5 w-5 text-white" />
                </div>
              </label>
              <div className="flex-1">
                <p className="text-sm text-themed-muted">
                  JPEG, PNG, or WebP. Transparent PNG recommended.
                </p>
                <p className="text-xs text-themed-dim mt-1">
                  Works with any shape: icon marks, wordmarks, or combination
                  logos. The sidebar scales your logo to fit 32px height with
                  unlimited width, so horizontal wordmarks display correctly.
                </p>
                <p className="text-xs text-themed-dim mt-1">
                  Recommended: at least 256px on the longest side. Max 10 MB.
                </p>
                {settings.brandLogo && (
                  <button
                    type="button"
                    onClick={handleLogoDelete}
                    disabled={disabled}
                    title={disabled ? OWNER_ONLY_TITLE : undefined}
                    className="mt-2 text-xs text-[var(--color-danger)] hover:text-[color-mix(in_srgb,var(--color-danger)_80%,var(--foreground))] disabled:opacity-50 disabled:hover:text-[var(--color-danger)] disabled:cursor-not-allowed"
                  >
                    Remove logo
                  </button>
                )}
              </div>
              {isUploadingLogo && <Spinner size="sm" />}
            </div>
          </div>

          <div className="pt-2">
            <Button
              variant="primary"
              size="sm"
              onClick={handleSaveProfile}
              isLoading={isSavingProfile}
              disabled={!settings.brandName.trim()}
            >
              <Save className="h-4 w-4 mr-1.5" />
              Save Profile
            </Button>
          </div>
        </div>
      </Card>

      {/* ── Brand Colors ───────────────────────────────────────────── */}
      <Card className="p-4">
        <SettingsCardHeader icon={Palette} meaning="brand" title="Brand Colors" />

        <div className="space-y-5">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            {/* Primary Color */}
            <div>
              <label className="text-sm text-themed-muted mb-1.5 block">
                Primary Color
              </label>
              <div className="flex items-center gap-3">
                <div className="relative">
                  <input
                    type="color"
                    value={colors.primary}
                    onChange={(e) =>
                      setColors({ ...colors, primary: e.target.value })
                    }
                    className="h-12 w-12 cursor-pointer rounded-control border border-themed bg-transparent p-1"
                  />
                </div>
                <Input
                  value={colors.primary}
                  onChange={(e) =>
                    setColors({ ...colors, primary: e.target.value })
                  }
                  placeholder="#0a66ed"
                  className="font-mono text-sm"
                />
              </div>
            </div>

            {/* Secondary Color */}
            <div>
              <label className="text-sm text-themed-muted mb-1.5 block">
                Secondary Color
              </label>
              <div className="flex items-center gap-3">
                <div className="relative">
                  <input
                    type="color"
                    value={colors.secondary}
                    onChange={(e) =>
                      setColors({ ...colors, secondary: e.target.value })
                    }
                    className="h-12 w-12 cursor-pointer rounded-control border border-themed bg-transparent p-1"
                  />
                </div>
                <Input
                  value={colors.secondary}
                  onChange={(e) =>
                    setColors({ ...colors, secondary: e.target.value })
                  }
                  placeholder="#06B6D4"
                  className="font-mono text-sm"
                />
              </div>
            </div>
          </div>

          {/* Page Background */}
          <div>
            <label className="text-sm text-themed-muted mb-1.5 block">
              Page Background
            </label>
            {colors.background ? (
              <div className="flex items-center gap-3">
                <input
                  type="color"
                  value={colors.background}
                  onChange={(e) =>
                    setColors({ ...colors, background: e.target.value })
                  }
                  className="h-12 w-12 cursor-pointer rounded-control border border-themed bg-transparent p-1"
                />
                <Input
                  value={colors.background}
                  onChange={(e) =>
                    setColors({ ...colors, background: e.target.value })
                  }
                  placeholder="#0B1020"
                  className="font-mono text-sm"
                />
                <Button
                  size="sm"
                  variant="ghost"
                  className="shrink-0"
                  onClick={() => setColors({ ...colors, background: null })}
                >
                  Reset
                </Button>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => setColors({ ...colors, background: "#0B1020" })}
                className="w-full rounded-xl border border-dashed border-themed px-4 py-3 text-sm text-themed-muted hover:text-themed hover:border-[color-mix(in_srgb,var(--color-primary)_50%,transparent)] transition-colors"
              >
                + Use a custom background
              </button>
            )}
            <p className="mt-1.5 text-xs text-themed-dim">
              Applies to every community page. Text and cards automatically
              adjust for contrast so everything stays readable.
            </p>
          </div>

          {/* Live Preview */}
          <div>
            <label className="text-sm text-themed-muted mb-2 block">
              Preview
            </label>
            <div
              className="rounded-card p-4 border border-themed"
              style={
                colors.background
                  ? { backgroundColor: colors.background }
                  : undefined
              }
            >
              <div
                className={`flex items-center gap-4 ${colors.background ? "" : "p-0"}`}
              >
                <div
                  className="h-10 w-10 rounded-lg shadow-md border border-themed-strong"
                  style={{ backgroundColor: colors.primary }}
                />
                <div
                  className="h-10 w-10 rounded-lg shadow-md border border-themed-strong"
                  style={{ backgroundColor: colors.secondary }}
                />
                <div
                  className="h-10 flex-1 rounded-lg shadow-md border border-themed-strong"
                  style={{
                    background: `linear-gradient(135deg, ${colors.primary}, ${colors.secondary})`,
                  }}
                />
              </div>
              {colors.background && (
                <p
                  className="mt-3 text-sm font-medium"
                  style={{ color: readableText(colors.background) }}
                >
                  Sample heading and body text on your background.
                </p>
              )}
            </div>
          </div>

          <div className="pt-1">
            <Button
              variant="primary"
              size="sm"
              onClick={handleSaveColors}
              isLoading={isSavingColors}
            >
              <Save className="h-4 w-4 mr-1.5" />
              Save Colors
            </Button>
          </div>
        </div>
      </Card>

      </SettingsColumns>

      <SettingsStack data-testid="settings-copy-card-stack">
      {/* Discord (daily digest + alert routing) moved to the Alerts page,
          where alert routing now lives. */}

      {/* ── Inspo channel (Ripple's daily drops into the community's own
          Discord). Leader-wide: requireCommunityLeader on every verb. */}
      <InspoChannelCard />
      <DiscordLeaderboardCard />

      {/* ── Email Notifications (creator alert digest) ─────────────── */}
      {/* Self-gating: isOrgAccount (role === "BRAND") is already false for a
          MANAGER session, so this renders null for managers with no change. */}
      <CreatorAlertEmailCard />

      {/* ── Visibility ──────────────────────────────────────────────── */}
      {/* Manager-OK on COMMUNITY: showDashboardAlerts/showNotificationBell are
          NOT in the community route's owner-only field allowlist (leader-wide),
          unlike the BRAND mount — no `disabled` passed. */}
      <VisibilitySettingsCard endpoint="/api/community/settings" />
      </SettingsStack>

      {/* ── What people see (Creators | Members) ─────────────────────── */}
      {/* One card, inner tabs. Owner-only: hiddenNavItems, member-dashboard
          flags, and hiddenMemberBlocks are all in the community allowlist. */}
      <AudienceVisibilityCard
        endpoint="/api/community/settings"
        items={COMMUNITY_CREATOR_HIDEABLE_NAV_ITEMS}
        disabled={disabled}
      />

      {/* Rule 1 — BOTH FULL WIDTH. Two list editors are never peers: their
          heights come from ROW COUNT, i.e. the org's data. Paired, this org
          (8 statuses, 0 phases) left a 363.7px dead column at 1440. See
          components/settings/SettingsLayout.tsx for the rule. */}
      {/* ── Creator status (custom card statuses) ─────────────────── */}
      {/* Manager-OK: /api/org/member-statuses uses requireOrgSession (owner OR
          manager) with no owner-only field gate. */}
      <MemberStatusSettings orgKind="community" />

      {/* ── Tracker phases (creator progress-tracker phases) ───────── */}
      <TrackerPhaseSettings orgKind="community" />
    </SettingsStack>
  );
}
