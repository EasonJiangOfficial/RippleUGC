"use client";

import { useEffect, useState, useCallback } from "react";
import { useSession } from "next-auth/react";
import { fullLogout } from "@/lib/auth/logout";
import { GlassCard } from "@/components/ui/GlassCard";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { Spinner } from "@/components/ui/Spinner";
import { useToast } from "@/lib/toast-context";
import { safeJson } from "@/lib/safe-json";
import { ApprovalModeCard } from "@/components/brand/approval/ApprovalModeCard";
import { CreatorAlertEmailCard } from "@/components/settings/CreatorAlertEmailCard";
import { CreatorAccountCard } from "@/components/settings/CreatorAccountCard";
import { Toggle } from "@/components/ui/Toggle";
import {
  cadenceEnumToLabel,
  cadenceLabelToEnum,
  PAYOUT_CADENCE_LABELS,
  type PayoutCadenceLabel,
} from "@/lib/payout-cadence";
import { DaysOfMonthPicker } from "@/components/brand/DaysOfMonthPicker";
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
  CalendarClock,
  Eye,
} from "lucide-react";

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
  showDashboardAlerts: boolean;
  showNotificationBell: boolean;
}

interface BrandCampaignResponse {
  name?: string | null;
  description?: string | null;
  color?: string | null;
  defaultHashtags?: string | null;
  dailyVideos?: number | null;
  payCycleFrequency?: string | null;
  payCycleAnchorDays?: number[] | null;
}

// ─── Main Component ─────────────────────────────────────────────────────────

export default function BrandSettingsPage() {
  const { data: session } = useSession();
  const toast = useToast();

  // Loading states
  const [isLoading, setIsLoading] = useState(true);
  const [isSavingProfile, setIsSavingProfile] = useState(false);
  const [isSavingColors, setIsSavingColors] = useState(false);
  const [isSavingVisibility, setIsSavingVisibility] = useState(false);
  const [isDeleting, setIsDeleting] = useState(false);

  // Brand profile
  const [settings, setSettings] = useState<BrandSettings>({
    brandName: "",
    name: "",
    brandWebsite: "",
    brandLogo: "",
    brandColors: { primary: "#3B82F6", secondary: "#06B6D4" },
    programDescription: "",
    programHashtags: "",
    programDailyVideos: 1,
    showDashboardAlerts: true,
    showNotificationBell: true,
  });

  // Color editing (separate from profile to allow independent save)
  const [colors, setColors] = useState<{
    primary: string;
    secondary: string;
    background: string | null;
  }>({ primary: "#3B82F6", secondary: "#06B6D4", background: null });

  // Brand logo upload
  const [isUploadingLogo, setIsUploadingLogo] = useState(false);
  const [logoPreview, setLogoPreview] = useState<string | null>(null);

  // Payout cadence (persisted to Campaign.payCycleFrequency via /api/brand/campaign)
  const [payoutCadence, setPayoutCadence] =
    useState<PayoutCadenceLabel>("Monthly");
  // DAYS_OF_MONTH pay days (only used when cadence === "Specific days").
  const [anchorDays, setAnchorDays] = useState<number[]>([]);
  const [isSavingCadence, setIsSavingCadence] = useState(false);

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
        brandColors: raw.brandColors ?? { primary: "#3B82F6", secondary: "#06B6D4" },
        programDescription: campaign.description ?? "",
        programHashtags: campaign.defaultHashtags ?? "",
        programDailyVideos:
          typeof campaign.dailyVideos === "number" ? campaign.dailyVideos : 1,
        showDashboardAlerts: raw.showDashboardAlerts ?? true,
        showNotificationBell: raw.showNotificationBell ?? true,
      };
      setSettings(normalized);
      setPayoutCadence(cadenceEnumToLabel(campaign.payCycleFrequency));
      setAnchorDays(
        Array.isArray(campaign.payCycleAnchorDays)
          ? [...campaign.payCycleAnchorDays].sort((a, b) => a - b)
          : [],
      );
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

  // ── Payout Cadence ────────────────────────────────────────────────────

  const handleSaveCadence = async () => {
    const isDaysOfMonth = payoutCadence === "Specific days";
    if (isDaysOfMonth && anchorDays.length === 0) {
      toast.error("Pick at least one pay day of the month");
      return;
    }
    setIsSavingCadence(true);
    try {
      // Map the friendly label to the Campaign.payCycleFrequency enum and
      // persist via the existing campaign PATCH (no new endpoint, no schema
      // change). The brand's single campaign drives autoCreatePayCycles.
      // For "Specific days" we also send the chosen days-of-month.
      const res = await fetch("/api/brand/campaign", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          payCycleFrequency: cadenceLabelToEnum(payoutCadence),
          ...(isDaysOfMonth ? { payCycleAnchorDays: anchorDays } : {}),
        }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({ error: "Request failed" }));
        throw new Error(
          typeof data.error === "string" ? data.error : "Failed to save",
        );
      }
      const campaign = (await res.json()) as BrandCampaignResponse;
      setPayoutCadence(cadenceEnumToLabel(campaign.payCycleFrequency));
      if (Array.isArray(campaign.payCycleAnchorDays)) {
        setAnchorDays(
          [...campaign.payCycleAnchorDays].sort((a, b) => a - b),
        );
      }
      toast.success("Payout cycle saved");
    } catch (err: unknown) {
      const message =
        err instanceof Error ? err.message : "Failed to save payout cycle";
      toast.error(message);
    } finally {
      setIsSavingCadence(false);
    }
  };

  // ── Visibility ─────────────────────────────────────────────────────────

  const handleSaveVisibility = async () => {
    setIsSavingVisibility(true);
    try {
      const res = await fetch("/api/brand/settings", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          showDashboardAlerts: settings.showDashboardAlerts,
          showNotificationBell: settings.showNotificationBell,
        }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({ error: "Request failed" }));
        throw new Error(
          typeof data.error === "string" ? data.error : "Failed to save",
        );
      }
      const raw = (await res.json()) as Partial<BrandSettings>;
      setSettings((prev) => ({
        ...prev,
        showDashboardAlerts: raw.showDashboardAlerts ?? prev.showDashboardAlerts,
        showNotificationBell: raw.showNotificationBell ?? prev.showNotificationBell,
      }));
      toast.success("Visibility settings saved");
    } catch (err: unknown) {
      const message =
        err instanceof Error ? err.message : "Failed to save visibility settings";
      toast.error(message);
    } finally {
      setIsSavingVisibility(false);
    }
  };

  // ── Delete Account ────────────────────────────────────────────────────

  const handleDeleteAccount = async () => {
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
      <div className="flex h-[50vh] items-center justify-center">
        <Spinner size="lg" />
      </div>
    );
  }

  // ── Render ────────────────────────────────────────────────────────────

  return (
    <div className="space-y-6">
      {/* Header */}
      <div>
        <h1 className="text-2xl font-bold tracking-tight text-themed">
          Brand <span className="font-display italic text-blue-600 dark:text-blue-400">settings</span>
        </h1>
        <p className="mt-1 text-sm text-themed-muted">
          Manage your brand profile and colors.
        </p>
      </div>

      {/* ── Program Details ────────────────────────────────────────── */}
      <GlassCard>
        <div className="flex items-center gap-3 mb-6 pb-4 border-b border-themed">
          <Building2 className="h-5 w-5 text-blue-500 dark:text-blue-400" />
          <h2 className="text-base font-semibold text-themed">Program Details</h2>
        </div>

        <div className="space-y-4">
          {/* Brand Name */}
          <div>
            <label className="text-sm text-themed-muted mb-1.5 block">
              Brand Name
            </label>
            <Input
              icon={Building2}
              value={settings.brandName}
              onChange={(e) =>
                setSettings({ ...settings, brandName: e.target.value })
              }
              placeholder="Acme Corp"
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

          {/* Logo Upload */}
          <div>
            <label className="block text-sm text-themed-muted mb-1.5">
              Brand Logo
            </label>
            <div className="flex items-center gap-4">
              {/* Current logo preview (clickable to upload) */}
              <label className="relative cursor-pointer group">
                <input
                  type="file"
                  accept="image/jpeg,image/png,image/webp"
                  onChange={handleLogoUpload}
                  disabled={isUploadingLogo}
                  className="hidden"
                />
                <div className="h-20 w-20 rounded-xl overflow-hidden surface-card border border-themed flex items-center justify-center">
                  {logoPreview ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img
                      src={logoPreview}
                      alt="Brand logo"
                      className="h-full w-full object-contain"
                    />
                  ) : (
                    <ImageIcon className="h-8 w-8 text-themed-dim" />
                  )}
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
                    className="mt-2 text-xs text-red-500 hover:text-red-400"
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
            <label className="text-sm text-themed-muted mb-1.5 block">
              Description
            </label>
            <textarea
              rows={3}
              value={settings.programDescription}
              onChange={(e) =>
                setSettings({ ...settings, programDescription: e.target.value })
              }
              className="glass-input w-full resize-none rounded-xl px-4 py-3 text-sm"
              placeholder="Describe your program, goals, creator expectations..."
            />
          </div>

          {/* Default Hashtags */}
          <div>
            <label className="text-sm text-themed-muted mb-1.5 block">
              Default Hashtags
            </label>
            <Input
              icon={Hash}
              value={settings.programHashtags}
              onChange={(e) =>
                setSettings({ ...settings, programHashtags: e.target.value })
              }
              placeholder="#brand #ugc #fyp"
            />
            {(() => {
              const tagCount = settings.programHashtags
                .split(/\s+/)
                .filter((t) => t.trim().length > 0).length;
              const overLimit = tagCount > 5;
              return (
                <p
                  className={`mt-1 text-xs ${
                    overLimit ? "text-red-500" : "text-themed-dim"
                  }`}
                >
                  {tagCount}/5 hashtags · used on every creator post in this program
                </p>
              );
            })()}
          </div>

          {/* Daily Video Target */}
          <div>
            <label className="text-sm text-themed-muted mb-1.5 block">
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
            />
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
              Save Program Details
            </Button>
          </div>
        </div>
      </GlassCard>

      {/* ── Brand Colors ───────────────────────────────────────────── */}
      <GlassCard>
        <div className="flex items-center gap-3 mb-6 pb-4 border-b border-themed">
          <Palette className="h-5 w-5 text-cyan-500 dark:text-cyan-400" />
          <h2 className="text-base font-semibold text-themed">Brand Colors</h2>
        </div>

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
                    className="h-12 w-12 cursor-pointer rounded-xl border border-themed bg-transparent p-1"
                  />
                </div>
                <Input
                  value={colors.primary}
                  onChange={(e) =>
                    setColors({ ...colors, primary: e.target.value })
                  }
                  placeholder="#3B82F6"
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
                    className="h-12 w-12 cursor-pointer rounded-xl border border-themed bg-transparent p-1"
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
                  className="h-12 w-12 cursor-pointer rounded-xl border border-themed bg-transparent p-1"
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
                className="w-full rounded-xl border border-dashed border-themed px-4 py-3 text-sm text-themed-muted hover:text-themed hover:border-blue-500/50 transition-colors"
              >
                + Use a custom background
              </button>
            )}
            <p className="mt-1.5 text-xs text-themed-dim">
              Applies to every brand page. Text and cards automatically adjust
              for contrast so everything stays readable.
            </p>
          </div>

          {/* Live Preview */}
          <div>
            <label className="text-sm text-themed-muted mb-2 block">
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
                  className="h-10 w-10 rounded-lg shadow-md border border-white/20"
                  style={{ backgroundColor: colors.primary }}
                />
                <div
                  className="h-10 w-10 rounded-lg shadow-md border border-white/20"
                  style={{ backgroundColor: colors.secondary }}
                />
                <div
                  className="h-10 flex-1 rounded-lg shadow-md border border-white/20"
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
      </GlassCard>

      {/* ── Payout Cycle ───────────────────────────────────────────── */}
      <GlassCard>
        <div className="flex items-center gap-3 mb-6 pb-4 border-b border-themed">
          <CalendarClock className="h-5 w-5 text-pink-500 dark:text-pink-400" />
          <h2 className="text-base font-semibold text-themed">Payout Cycle</h2>
        </div>

        <div className="space-y-4">
          <div>
            <label className="text-sm text-themed-muted mb-1.5 block">
              How often creators are paid
            </label>
            <select
              value={payoutCadence}
              onChange={(e) =>
                setPayoutCadence(e.target.value as PayoutCadenceLabel)
              }
              className="glass-input w-full px-4 py-2.5 text-sm rounded-xl sm:max-w-xs"
            >
              {PAYOUT_CADENCE_LABELS.map((label) => (
                <option key={label} value={label}>
                  {label}
                </option>
              ))}
            </select>
            <p className="mt-1.5 text-xs text-themed-dim">
              Pay cycles automatically aggregate each creator&apos;s earnings
              into a payout on this schedule.
            </p>
          </div>

          {payoutCadence === "Specific days" && (
            <DaysOfMonthPicker value={anchorDays} onChange={setAnchorDays} />
          )}

          <div className="pt-1">
            <Button
              variant="primary"
              size="sm"
              onClick={handleSaveCadence}
              isLoading={isSavingCadence}
            >
              <Save className="h-4 w-4 mr-1.5" />
              Save Payout Cycle
            </Button>
          </div>
        </div>
      </GlassCard>

      {/* ── Post Approval (Auto Feedback) ──────────────────────────── */}
      <ApprovalModeCard />

      {/* Messaging Integrations (Discord / Slack) moved to the Alerts page,
          where alert routing now lives. */}

      {/* ── Email Notifications (creator alert digest) ─────────────── */}
      <CreatorAlertEmailCard />

      {/* ── Dual-account: also be a creator on this login ──────────── */}
      <CreatorAccountCard />

      {/* ── Visibility ──────────────────────────────────────────────── */}
      <GlassCard>
        <div className="flex items-center gap-3 mb-6 pb-4 border-b border-themed">
          <Eye className="h-5 w-5 text-indigo-500 dark:text-indigo-400" />
          <h2 className="text-base font-semibold text-themed">Visibility</h2>
        </div>

        <div className="space-y-5">
          <Toggle
            checked={settings.showDashboardAlerts}
            onChange={(next) =>
              setSettings((prev) => ({ ...prev, showDashboardAlerts: next }))
            }
            tone="blue"
            testId="show-dashboard-alerts-toggle"
            label="Show alerts on dashboard"
            description="The team-alerts strip at the top of your dashboard. Turning this off only hides the strip — alerts still record and the full Alerts page is unaffected."
          />
          <Toggle
            checked={settings.showNotificationBell}
            onChange={(next) =>
              setSettings((prev) => ({ ...prev, showNotificationBell: next }))
            }
            tone="blue"
            testId="show-notification-bell-toggle"
            label="Show notification bell"
            description="The bell icon in the top-right of every page. It's your only way to open the notifications inbox, so turning it off removes inbox access for your team's sessions. Changes can take up to 5 minutes to reach sessions already signed in."
          />

          <div className="pt-1">
            <Button
              variant="primary"
              size="sm"
              onClick={handleSaveVisibility}
              isLoading={isSavingVisibility}
            >
              <Save className="h-4 w-4 mr-1.5" />
              Save Visibility
            </Button>
          </div>
        </div>
      </GlassCard>

      {/* ── Danger Zone ────────────────────────────────────────────── */}
      <GlassCard className="border-red-500/20">
        <div className="flex items-center gap-3 mb-6 pb-4 border-b border-themed">
          <Shield className="h-5 w-5 text-red-500 dark:text-red-400" />
          <h2 className="text-base font-semibold text-red-500 dark:text-red-300/90">
            Danger Zone
          </h2>
        </div>

        <p className="text-sm text-themed-muted mb-4">
          Permanently delete your brand account and all associated data including
          campaigns, payment history, and creator relationships. This action cannot
          be undone.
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
