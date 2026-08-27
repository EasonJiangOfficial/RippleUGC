"use client";

/**
 * BRAND facet group for the unified settings page (feature #71).
 *
 * Moved verbatim from the old app/brand/settings/page.tsx (composition/reflow,
 * NOT a rewrite): program details + logo, brand colors, payout cycle, post
 * approval, creator-alert email, visibility, and the brand danger zone. The
 * unified page (app/settings/page.tsx) mounts this group only for a brand ORG
 * owner (session role BRAND, orgType !== COMMUNITY).
 *
 * Three changes vs the original brand page, all to fit the unified page:
 *  - the page <h1>Brand settings</h1> header moved up to the composer,
 *  - Payout Cycle + Visibility became the self-contained PayoutCycleCard /
 *    VisibilitySettingsCard (identical request shapes), and
 *  - the CreatorAccountCard dual-account opt-in was REMOVED — adding a creator
 *    account now has a single home, the sidebar "Add creator account" button
 *    (feature #71). Program Details + Brand Colors stay together here so the
 *    "save program details also writes campaign color from brandColors.primary"
 *    coupling is preserved exactly.
 */
import { useEffect, useState, useCallback } from "react";
import { fullLogout } from "@/lib/auth/logout";
import { Card } from "@/components/shadcn/card";
import { ImageWithFallback } from "@/components/ui/ImageWithFallback";
import { RippleLoader } from "@/components/shadcn/ripple-loader";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { Spinner } from "@/components/ui/Spinner";
import { useToast } from "@/lib/toast-context";
import { safeJson } from "@/lib/safe-json";
import { ApprovalModeCard } from "@/components/brand/approval/ApprovalModeCard";
import { RequiredPlatformsCard } from "@/components/brand/RequiredPlatformsCard";
import { CreatorAlertEmailCard } from "@/components/settings/CreatorAlertEmailCard";
import { PayoutCycleCard } from "@/components/settings/PayoutCycleCard";
import { VisibilitySettingsCard } from "@/components/settings/VisibilitySettingsCard";
import { AudienceVisibilityCard } from "@/components/settings/AudienceVisibilityCard";
import { MemberStatusSettings } from "@/components/settings/MemberStatusSettings";
import { TrackerPhaseSettings } from "@/components/settings/TrackerPhaseSettings";
import { BRAND_CREATOR_HIDEABLE_NAV_ITEMS } from "@/lib/org/hideable-nav-items";
import { OwnerOnlyBadge, OWNER_ONLY_TITLE } from "@/components/settings/OwnerOnlyBadge";
import { cn } from "@/lib/utils";
import {
  Building2,
  Globe,
  Image as ImageIcon,
  Upload,
  Palette,
  Shield,
  Trash2,
  Save,
  User,
  Hash,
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

interface BrandSettings {
  brandName: string;
  name: string;
  brandWebsite: string;
  brandLogo: string;
  brandColors: {
    primary: string;
    secondary: string;
    background?: string | null;
  };
  programDescription: string;
  programHashtags: string;
  programDailyVideos: number;
}

interface BrandCampaignResponse {
  name?: string | null;
  description?: string | null;
  color?: string | null;
  defaultHashtags?: string | null;
  dailyVideos?: number | null;
}

// ─── Main Component ─────────────────────────────────────────────────────────

/**
 * @param isOwner  Whether the acting session OWNS the brand org (vs. a MANAGER
 *                 seat — see sessionOwnsBrandOrg, app/settings/page.tsx). This
 *                 whole group now renders for OWNER *or* MANAGER, but several
 *                 cards here stay OWNER-only server-side:
 *                  - Program Details: brandName/name/brandWebsite AND the logo
 *                    upload/delete both hit OWNER-only routes (requireBrandOwner
 *                    on PATCH /api/brand/settings and POST/DELETE /api/brand/logo).
 *                    The card's Save ALSO fires a parallel PATCH /api/brand/campaign
 *                    (description/hashtags/dailyVideos — manager-OK) — mixing an
 *                    owner-only and a manager-ok route behind ONE Save button is
 *                    exactly the cross-route PARTIAL SAVE this prop exists to
 *                    prevent, so for a manager the WHOLE card disables rather
 *                    than splitting the form.
 *                  - Brand Colors: PATCH /api/brand/settings only — owner-only.
 *                  - Danger Zone: DELETE /api/brand/delete — owner-only.
 *                 Defaults to true (owner) so any caller that forgets the prop
 *                 fails safe to today's behavior rather than silently locking
 *                 an actual owner out.
 */
export function BrandSettingsSections({ isOwner = true }: { isOwner?: boolean }) {
  const toast = useToast();
  const disabled = !isOwner;

  // Loading states
  const [isLoading, setIsLoading] = useState(true);
  const [isSavingProfile, setIsSavingProfile] = useState(false);
  const [isSavingColors, setIsSavingColors] = useState(false);
  const [isDeleting, setIsDeleting] = useState(false);

  // Brand profile
  const [settings, setSettings] = useState<BrandSettings>({
    brandName: "",
    name: "",
    brandWebsite: "",
    brandLogo: "",
    brandColors: { primary: "#0a66ed", secondary: "#06B6D4" },
    programDescription: "",
    programHashtags: "",
    programDailyVideos: 1,
  });

  // Color editing (separate from profile to allow independent save)
  const [colors, setColors] = useState<{
    primary: string;
    secondary: string;
    background: string | null;
  }>({ primary: "#0a66ed", secondary: "#06B6D4", background: null });

  // Brand logo upload
  const [isUploadingLogo, setIsUploadingLogo] = useState(false);
  const [logoPreview, setLogoPreview] = useState<string | null>(null);

  // Danger zone
  const [deleteConfirm, setDeleteConfirm] = useState("");

  // ── Fetch ───────────────────────────────────────────────────────────────

  const fetchSettings = useCallback(async () => {
    try {
      const [settingsRes, campaignRes] = await Promise.all([
        fetch("/api/brand/settings"),
        fetch("/api/brand/campaign"),
      ]);
      if (!settingsRes.ok) throw new Error("Failed to fetch settings");
      const raw = await safeJson<Partial<BrandSettings>>(settingsRes);
      if (raw === null) throw new Error("Settings API returned an empty/invalid body");
      const campaign: BrandCampaignResponse = campaignRes.ok
        ? ((await safeJson<BrandCampaignResponse>(campaignRes)) ?? {})
        : {};
      const normalized: BrandSettings = {
        brandName: raw.brandName ?? "",
        name: raw.name ?? "",
        brandWebsite: raw.brandWebsite ?? "",
        brandLogo: raw.brandLogo ?? "",
        brandColors: raw.brandColors ?? { primary: "#0a66ed", secondary: "#06B6D4" },
        programDescription: campaign.description ?? "",
        programHashtags: campaign.defaultHashtags ?? "",
        programDailyVideos:
          typeof campaign.dailyVideos === "number" ? campaign.dailyVideos : 1,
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
      toast.error("Failed to load brand settings");
    }
  }, [toast]);

  useEffect(() => {
    fetchSettings().finally(() => setIsLoading(false));
  }, [fetchSettings]);

  // ── Profile Handlers ──────────────────────────────────────────────────

  const handleSaveProfile = async () => {
    if (disabled) return; // defense in depth — inputs/Save are also disabled below.
    if (!settings.brandName.trim()) {
      toast.error("Brand name is required");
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

      // Keep at most 5 tags, each with a leading "#", joined by spaces.
      const cappedHashtags =
        settings.programHashtags
          .split(/\s+/)
          .map((t) => t.trim())
          .filter((t) => t.length > 0)
          .slice(0, 5)
          .map((t) => (t.startsWith("#") ? t : `#${t}`))
          .join(" ") || null;

      // Unify campaign name/color with brand identity so creators see consistent
      // naming and colors (campaign.name = brandName, campaign.color = brandColors.primary).
      const campaignPayload = {
        name: settings.brandName.trim(),
        color: settings.brandColors.primary,
        description: settings.programDescription,
        defaultHashtags: cappedHashtags,
        dailyVideos: Math.max(
          0,
          Math.min(50, Math.floor(settings.programDailyVideos || 0)),
        ),
      };

      const [settingsRes, campaignRes] = await Promise.all([
        fetch("/api/brand/settings", {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        }),
        fetch("/api/brand/campaign", {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(campaignPayload),
        }),
      ]);

      if (!settingsRes.ok) {
        const data = await settingsRes
          .json()
          .catch(() => ({ error: "Request failed" }));
        throw new Error(
          typeof data.error === "string" ? data.error : "Failed to save",
        );
      }
      if (!campaignRes.ok) {
        const data = await campaignRes
          .json()
          .catch(() => ({ error: "Request failed" }));
        throw new Error(
          typeof data.error === "string"
            ? data.error
            : "Failed to save program details",
        );
      }

      const raw = (await settingsRes.json()) as Partial<BrandSettings>;
      const campaign = (await campaignRes.json()) as BrandCampaignResponse;
      setSettings((prev) => ({
        ...prev,
        brandName: raw.brandName ?? prev.brandName,
        name: raw.name ?? prev.name,
        brandWebsite: raw.brandWebsite ?? prev.brandWebsite,
        brandLogo: raw.brandLogo ?? prev.brandLogo,
        brandColors: raw.brandColors ?? prev.brandColors,
        programDescription: campaign.description ?? prev.programDescription,
        programHashtags: campaign.defaultHashtags ?? "",
        programDailyVideos:
          typeof campaign.dailyVideos === "number"
            ? campaign.dailyVideos
            : prev.programDailyVideos,
      }));
      toast.success("Program details saved");
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : "Failed to save profile";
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
    if (disabled) return; // defense in depth — the Save button is also disabled below.
    setIsSavingColors(true);
    try {
      const res = await fetch("/api/brand/settings", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ brandColors: colors }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({ error: "Request failed" }));
        throw new Error(data.error ?? "Failed to save");
      }
      const raw = (await res.json()) as Partial<BrandSettings>;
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
      const message = err instanceof Error ? err.message : "Failed to save colors";
      toast.error(message);
    } finally {
      setIsSavingColors(false);
    }
  };

  // ── Delete Account ────────────────────────────────────────────────────

  const handleDeleteAccount = async () => {
    if (disabled) return; // defense in depth — the Delete Account button is also disabled below.
    if (deleteConfirm !== "DELETE") return;
    setIsDeleting(true);
    try {
      const res = await fetch("/api/brand/delete", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ confirm: "DELETE" }),
      });
      if (res.ok) {
        toast.success("Account deleted");
        fullLogout({ callbackUrl: "/" });
      } else {
        const data = await res.json().catch(() => ({ error: "Failed to delete" }));
        toast.error(data.error ?? "Failed to delete account");
      }
    } catch {
      toast.error("Failed to delete account");
    } finally {
      setIsDeleting(false);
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
      {/* Rule 2 — ONE packing group: the two org forms AND the three short
          preference cards. Split into a pair row plus a share row they were
          two separate level starts, so each left its own ragged bottom.
          Packed together the browser balances all five into two columns.
          Payout cycle can grow a day picker and Post approval a radio group;
          that just makes their own column taller, it cannot leave a hole. */}
      <SettingsColumns>
      {/* ── Program Details ────────────────────────────────────────── */}
      <Card className="p-4">
        <SettingsCardHeader
          icon={Building2}
          meaning="brand"
          title="Program Details"
          action={disabled ? <OwnerOnlyBadge /> : undefined}
        />

        <div className={cn("space-y-4", disabled && "opacity-60")}>
          {/* Brand Name */}
          <div>
            <label className="text-body-sm text-themed-muted mb-1.5 block">
              Brand Name
            </label>
            <Input
              icon={Building2}
              value={settings.brandName}
              onChange={(e) =>
                setSettings({ ...settings, brandName: e.target.value })
              }
              placeholder="Acme Corp"
              disabled={disabled}
            />
          </div>

          {/* Contact Name */}
          <div>
            <label className="text-body-sm text-themed-muted mb-1.5 block">
              Contact Name
            </label>
            <Input
              icon={User}
              value={settings.name}
              onChange={(e) =>
                setSettings({ ...settings, name: e.target.value })
              }
              placeholder="Jane Doe"
              disabled={disabled}
            />
          </div>

          {/* Website URL */}
          <div>
            <label className="text-body-sm text-themed-muted mb-1.5 block">
              Website URL
            </label>
            <Input
              icon={Globe}
              value={settings.brandWebsite}
              onChange={(e) =>
                setSettings({ ...settings, brandWebsite: e.target.value })
              }
              placeholder="https://example.com"
              disabled={disabled}
            />
          </div>

          {/* Logo Upload */}
          <div>
            <label className="block text-body-sm text-themed-muted mb-1.5">
              Brand Logo
            </label>
            <div className="flex items-center gap-4">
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
                    alt="Brand logo"
                    className="h-full w-full object-contain"
                    fallback={<ImageIcon className="h-8 w-8 text-themed-dim" />}
                  />
                </div>
                <div className="absolute inset-0 rounded-xl bg-black/50 opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center">
                  <Upload className="h-5 w-5 text-white" />
                </div>
              </label>
              <div className="flex-1">
                <p className="text-body-sm text-themed-muted">
                  JPEG, PNG, or WebP. Transparent PNG recommended.
                </p>
                <p className="text-caption text-themed-muted mt-1">
                  Works with any shape: icon marks, wordmarks, or combination
                  logos. The sidebar scales your logo to fit 32px height with
                  unlimited width, so horizontal wordmarks display correctly.
                </p>
                <p className="text-caption text-themed-muted mt-1">
                  Recommended: at least 256px on the longest side. Max 10 MB.
                </p>
                {settings.brandLogo && (
                  <button
                    type="button"
                    onClick={handleLogoDelete}
                    disabled={disabled}
                    className="mt-2 text-control text-[var(--color-danger)] hover:text-[color-mix(in_srgb,var(--color-danger)_80%,var(--foreground))] disabled:opacity-50 disabled:hover:text-[var(--color-danger)] disabled:cursor-not-allowed"
                  >
                    Remove logo
                  </button>
                )}
              </div>
              {isUploadingLogo && <Spinner size="sm" />}
            </div>
          </div>

          {/* Description */}
          <div>
            <label className="text-body-sm text-themed-muted mb-1.5 block">
              Description
            </label>
            <textarea
              rows={3}
              value={settings.programDescription}
              onChange={(e) =>
                setSettings({ ...settings, programDescription: e.target.value })
              }
              className="glass-input w-full resize-none rounded-xl px-4 py-3 text-body-sm"
              placeholder="Describe your program, goals, creator expectations..."
              disabled={disabled}
            />
          </div>

          {/* Default Hashtags */}
          <div>
            <label className="text-body-sm text-themed-muted mb-1.5 block">
              Default Hashtags
            </label>
            <Input
              icon={Hash}
              value={settings.programHashtags}
              onChange={(e) =>
                setSettings({ ...settings, programHashtags: e.target.value })
              }
              placeholder="#brand #ugc #fyp"
              disabled={disabled}
            />
            {(() => {
              const tagCount = settings.programHashtags
                .split(/\s+/)
                .filter((t) => t.trim().length > 0).length;
              const overLimit = tagCount > 5;
              return (
                <p
                  className={`mt-1 text-caption ${
                    overLimit ? "text-[var(--color-danger)]" : "text-themed-muted"
                  }`}
                >
                  {tagCount}/5 hashtags · used on every creator post in this program
                </p>
              );
            })()}
          </div>

          {/* Daily Video Target */}
          <div>
            <label className="text-body-sm text-themed-muted mb-1.5 block">
              Daily Video Target
            </label>
            <Input
              type="number"
              min={0}
              max={50}
              value={settings.programDailyVideos}
              onChange={(e) =>
                setSettings({
                  ...settings,
                  programDailyVideos: parseInt(e.target.value, 10) || 0,
                })
              }
              disabled={disabled}
            />
          </div>

          <div className="pt-2">
            <Button
              variant="primary"
              size="sm"
              onClick={handleSaveProfile}
              isLoading={isSavingProfile}
              disabled={disabled || !settings.brandName.trim()}
              title={disabled ? OWNER_ONLY_TITLE : undefined}
            >
              <Save className="h-4 w-4 mr-1.5" />
              Save Program Details
            </Button>
          </div>
        </div>
      </Card>

      {/* ── Payout Cycle ───────────────────────────────────────────── */}
      {/* Manager-OK: PATCH /api/brand/campaign uses requireBrandSession (owner
          OR manager) — no owner-only field gate. */}
      <PayoutCycleCard />

      {/* ── Post Approval (Auto Feedback) ──────────────────────────── */}
      {/* Manager-OK: same /api/brand/campaign route as PayoutCycleCard. */}
      <ApprovalModeCard />

      {/* ── Required platforms ────────────────────────────────────── */}
      <RequiredPlatformsCard />

      {/* ── Brand Colors ───────────────────────────────────────────── */}
      {/* LAST in the group, and that is measured, not aesthetic. Program
          Details is 867px — far the tallest card here — so with Brand Colors
          next to it the browser filled column 1 to 1350 and column 2 to 925,
          a 425px void that was the worst dead space on any facet. Splitting
          the two tall cards across the columns gives 1124 and 1151, a 26px
          one. Config first, branding last. */}
      <Card className="p-4">
        <SettingsCardHeader
          icon={Palette}
          meaning="brand"
          title="Brand Colors"
          action={disabled ? <OwnerOnlyBadge /> : undefined}
        />

        <div className={cn("space-y-5", disabled && "opacity-60")}>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            {/* Primary Color */}
            <div>
              <label className="text-body-sm text-themed-muted mb-1.5 block">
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
                    disabled={disabled}
                    className="h-12 w-12 cursor-pointer rounded-xl border border-themed bg-transparent p-1 disabled:cursor-not-allowed"
                  />
                </div>
                <Input
                  value={colors.primary}
                  onChange={(e) =>
                    setColors({ ...colors, primary: e.target.value })
                  }
                  placeholder="#0a66ed"
                  className="font-mono text-mono-data"
                  disabled={disabled}
                />
              </div>
            </div>

            {/* Secondary Color */}
            <div>
              <label className="text-body-sm text-themed-muted mb-1.5 block">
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
                    disabled={disabled}
                    className="h-12 w-12 cursor-pointer rounded-xl border border-themed bg-transparent p-1 disabled:cursor-not-allowed"
                  />
                </div>
                <Input
                  value={colors.secondary}
                  onChange={(e) =>
                    setColors({ ...colors, secondary: e.target.value })
                  }
                  placeholder="#06B6D4"
                  className="font-mono text-mono-data"
                  disabled={disabled}
                />
              </div>
            </div>
          </div>

          {/* Page Background */}
          <div>
            <label className="text-body-sm text-themed-muted mb-1.5 block">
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
                  disabled={disabled}
                  className="h-12 w-12 cursor-pointer rounded-xl border border-themed bg-transparent p-1 disabled:cursor-not-allowed"
                />
                <Input
                  value={colors.background}
                  onChange={(e) =>
                    setColors({ ...colors, background: e.target.value })
                  }
                  placeholder="#0B1020"
                  className="font-mono text-mono-data"
                  disabled={disabled}
                />
                <Button
                  size="sm"
                  variant="ghost"
                  className="shrink-0"
                  onClick={() => setColors({ ...colors, background: null })}
                  disabled={disabled}
                >
                  Reset
                </Button>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => setColors({ ...colors, background: "#0B1020" })}
                disabled={disabled}
                className="w-full rounded-xl border border-dashed border-themed px-4 py-3 text-control text-themed-muted hover:text-themed hover:border-[color-mix(in_srgb,var(--color-primary)_50%,transparent)] transition-colors disabled:cursor-not-allowed disabled:hover:text-themed-muted disabled:hover:border-themed"
              >
                + Use a custom background
              </button>
            )}
            <p className="mt-1.5 text-caption text-themed-muted">
              Applies to every brand page. Text and cards automatically adjust
              for contrast so everything stays readable.
            </p>
          </div>

          {/* Live Preview */}
          <div>
            <label className="text-body-sm text-themed-muted mb-2 block">
              Preview
            </label>
            <div
              className="rounded-lg p-4 border border-themed"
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
                  className="mt-3 text-body-sm font-medium"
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
              disabled={disabled}
              title={disabled ? OWNER_ONLY_TITLE : undefined}
            >
              <Save className="h-4 w-4 mr-1.5" />
              Save Colors
            </Button>
          </div>
        </div>
      </Card>
      </SettingsColumns>

      <SettingsStack data-testid="settings-copy-card-stack">
      {/* Messaging Integrations (Discord / Slack) moved to the Alerts page,
          where alert routing now lives. */}

      {/* ── Email Notifications (creator alert digest) ─────────────── */}
      {/* Self-gating: renders only for the org account itself (session role
          BRAND === teamRole OWNER in this system, see CreatorAlertEmailCard's
          isOrgAccount check) — a MANAGER session's role is never "BRAND", so
          this already renders null for managers with no change needed here. */}
      <CreatorAlertEmailCard />

      {/* ── Visibility ──────────────────────────────────────────────── */}
      {/* Owner-only on the BRAND surface: the whole PATCH /api/brand/settings
          route is requireBrandOwner. */}
      <VisibilitySettingsCard endpoint="/api/brand/settings" disabled={disabled} />
      </SettingsStack>

      {/* ── What people see (Creators | Members) ─────────────────────── */}
      {/* Member blocks stay `inert` on brand: no /brand-view member surface. */}
      <AudienceVisibilityCard
        endpoint="/api/brand/settings"
        items={BRAND_CREATOR_HIDEABLE_NAV_ITEMS}
        disabled={disabled}
        memberBlocksInert
      />

      {/* Rule 1 — BOTH FULL WIDTH, and they must never be paired again.
          They look like peers (two list editors of the same structural class)
          and are not: their heights come from ROW COUNT, which is the org's
          data. The Community facet shipped this exact pairing and left a
          363.7px dead column at 1440 on an org with 8 statuses and 0 phases.
          The empty variant is the one that decides, and it is unbounded. */}
      <MemberStatusSettings orgKind="brand" />
      <TrackerPhaseSettings orgKind="brand" />

      {/* ── Danger Zone ────────────────────────────────────────────── */}
      <Card className="p-4 border-[color-mix(in_srgb,var(--color-danger)_20%,transparent)]">
        <SettingsCardHeader
          icon={Shield}
          tone="danger"
          title="Danger Zone"
          action={disabled ? <OwnerOnlyBadge /> : undefined}
        />

        <p className="text-body-sm text-themed-muted mb-4">
          Permanently delete your brand account and all associated data including
          UGC deals, payment history, and creator relationships. This action cannot
          be undone.
        </p>

        <div className={cn("flex gap-3", disabled && "opacity-60")}>
          <Input
            value={deleteConfirm}
            onChange={(e) => setDeleteConfirm(e.target.value)}
            placeholder='Type "DELETE" to confirm'
            disabled={disabled}
          />
          <Button
            variant="danger"
            size="sm"
            className="shrink-0 h-12"
            onClick={handleDeleteAccount}
            isLoading={isDeleting}
            disabled={disabled || deleteConfirm !== "DELETE"}
            title={disabled ? OWNER_ONLY_TITLE : undefined}
          >
            <Trash2 className="h-4 w-4 mr-1.5" />
            Delete Account
          </Button>
        </div>
      </Card>
    </SettingsStack>
  );
}
