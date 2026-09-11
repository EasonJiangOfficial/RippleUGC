"use client";

import { useState } from "react";
import { motion } from "framer-motion";
import { Card } from "@/components/shadcn/card";
import { Button } from "@/components/ui/Button";
import {
  Settings,
  Save,
  CheckCircle2,
  Sparkles,
  RefreshCw,
  Clock,
  Bot,
  Power,
  Mail,
  Banknote,
  DollarSign,
  Pencil,
  Check,
  X,
  Send,
  CalendarClock,
  ShieldCheck,
} from "lucide-react";
import {
  SettingField,
  SettingTextField,
  type SiteSettingsData,
} from "./AdminUI";
import { AdminSectionHeader } from "./AdminSectionHeader";
import { AdminToggle } from "./AdminPrimitives";
import { DiscordTrendingFeedSettings } from "@/components/alerts/DiscordTrendingFeedSettings";
import { AdminDiscordHealthCard } from "./AdminDiscordHealthCard";
import { ToastProvider } from "@/lib/toast-context";
import { ToastWrapper } from "@/components/ui/ToastWrapper";

// ─── Props ──────────────────────────────────────────────────────────────────

interface AdminSettingsTabProps {
  settingsForm: SiteSettingsData | null;
  saving: boolean;
  saveSuccess: boolean;
  onSetSettingsForm: (form: SiteSettingsData) => void;
  onSaveSettings: () => void;
}

// ─── Sub-card ───────────────────────────────────────────────────────────────

interface SettingsGroupProps {
  icon: typeof Bot;
  iconBg: string;
  iconColor: string;
  title: string;
  hint?: string;
  className?: string;
  children: React.ReactNode;
}

function SettingsGroup({
  icon: Icon,
  iconBg,
  iconColor,
  title,
  hint,
  className,
  children,
}: SettingsGroupProps) {
  return (
    <Card className={`p-5 space-y-4 ${className ?? ""}`}>
      <div className="flex items-start gap-3 border-b border-themed pb-4">
        <span
          className={`flex h-9 w-9 items-center justify-center rounded-lg ${iconBg}`}
          aria-hidden
        >
          <Icon className={`h-4 w-4 ${iconColor}`} />
        </span>
        <div>
          <h3 className="text-body-sm text-themed">{title}</h3>
          {hint && <p className="text-xs text-themed-muted">{hint}</p>}
        </div>
      </div>
      {children}
    </Card>
  );
}


// ─── Brand billing defaults (relocated off the retired Brand Billing tab) ────

interface BrandBillingSettingsGroupProps {
  settingsForm: SiteSettingsData;
  onSetSettingsForm: (form: SiteSettingsData) => void;
}

/**
 * One brand row as returned by GET /api/admin/brand-billing — the same
 * payload the Invoices tab consumes. `seatCount` drives the invoice amount
 * (seatCount x brandSeatPriceUsd), computed authoritatively server-side by
 * POST /api/admin/brand-billing/invoice.
 */
interface BrandBillingRow {
  id: string;
  email: string;
  brandName: string | null;
  stripeCustomerId: string | null;
  seatCount: number;
  createdAt: string;
}

/**
 * Brand billing defaults — per-seat price + Calendly URL used by the brand
 * "Contact Sales" CTA and by the invoice sender's amount calculation.
 *
 * Unlike the sibling `SettingsGroup`s on this tab (which stage edits in
 * `settingsForm` and only persist on the page-level "Save settings" button),
 * these two fields keep their ORIGINAL inline edit-and-immediately-PATCH
 * behavior from the retired AdminBrandBillingTab: each field PATCHes
 * `/api/admin/settings` with only itself in the body the moment the admin
 * confirms an edit. That preserves the exact payload shapes the backend
 * validates (`{ brandSeatPriceUsd }` / `{ brandCalendlyUrl }`) and means a
 * brand's seat price can be corrected without touching (or being blocked by)
 * unrelated unsaved edits elsewhere on this tab.
 */
function BrandBillingSettingsGroup({
  settingsForm,
  onSetSettingsForm,
}: BrandBillingSettingsGroupProps) {
  const [editingPrice, setEditingPrice] = useState(false);
  const [editPrice, setEditPrice] = useState("");
  const [editingCalendly, setEditingCalendly] = useState(false);
  const [editCalendly, setEditCalendly] = useState("");
  const [savingSeatPrice, setSavingSeatPrice] = useState(false);
  const [savingCalendly, setSavingCalendly] = useState(false);

  // Stripe "Send invoice" sender (restored from the retired AdminBrandBillingTab).
  // Brands are loaded lazily the first time the admin opens the selector, so
  // this card adds no fetch on the Settings tab's initial render.
  const [brands, setBrands] = useState<BrandBillingRow[] | null>(null);
  const [loadingBrands, setLoadingBrands] = useState(false);
  const [loadBrandsError, setLoadBrandsError] = useState<string | null>(null);
  const [selectedBrandId, setSelectedBrandId] = useState("");
  const [sendingInvoice, setSendingInvoice] = useState(false);
  const [invoiceResult, setInvoiceResult] = useState<string | null>(null);

  const seatPrice = settingsForm.brandSeatPriceUsd;
  const calendlyUrl = settingsForm.brandCalendlyUrl ?? "";

  // On failure, `brands` is deliberately left `null` (not `[]`) so the
  // `brands !== null || loadingBrands` guard below still allows a retry the
  // next time the selector gains focus, instead of silently bricking the
  // feature until a full page reload.
  const loadBrands = async () => {
    if (brands !== null || loadingBrands) return;
    setLoadingBrands(true);
    setLoadBrandsError(null);
    try {
      const res = await fetch("/api/admin/brand-billing");
      if (res.ok) {
        const data = await res.json();
        setBrands(data.brands ?? []);
      } else {
        setLoadBrandsError("Error: Failed to load brands. Click the selector to retry.");
      }
    } catch {
      setLoadBrandsError("Error: Failed to load brands. Click the selector to retry.");
    } finally {
      setLoadingBrands(false);
    }
  };

  const handleSendInvoice = async () => {
    const brand = (brands ?? []).find((b) => b.id === selectedBrandId);
    if (!brand) return;

    const amount = brand.seatCount * seatPrice;
    if (amount <= 0) {
      setInvoiceResult(
        "Error: Cannot send invoice. Amount is $0. Check seat count and per-seat price.",
      );
      return;
    }

    if (
      !confirm(
        `Send invoice to ${brand.brandName ?? brand.email}?\n\n${brand.seatCount} seats x $${seatPrice.toFixed(2)} = $${amount.toFixed(2)}`,
      )
    ) {
      return;
    }

    setSendingInvoice(true);
    setInvoiceResult(null);
    try {
      const res = await fetch("/api/admin/brand-billing/invoice", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ brandId: brand.id }),
      });
      const data = await res.json();
      if (!res.ok) {
        setInvoiceResult(`Error: ${data.error ?? "Failed to send invoice"}`);
      } else {
        setInvoiceResult(
          `Invoice sent to ${brand.brandName ?? brand.email}: $${(data.amountCents / 100).toFixed(2)}`,
        );
      }
    } catch {
      setInvoiceResult("Error: Network error");
    } finally {
      setSendingInvoice(false);
    }
  };

  const handleSaveSeatPrice = async () => {
    const newPrice = parseFloat(editPrice);
    if (isNaN(newPrice) || newPrice < 0) return;

    setSavingSeatPrice(true);
    try {
      const res = await fetch("/api/admin/settings", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ brandSeatPriceUsd: newPrice }),
      });
      if (res.ok) {
        onSetSettingsForm({ ...settingsForm, brandSeatPriceUsd: newPrice });
        setEditingPrice(false);
      }
    } catch {
      // ignore
    } finally {
      setSavingSeatPrice(false);
    }
  };

  const handleSaveCalendly = async () => {
    setSavingCalendly(true);
    try {
      const res = await fetch("/api/admin/settings", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ brandCalendlyUrl: editCalendly || null }),
      });
      if (res.ok) {
        onSetSettingsForm({
          ...settingsForm,
          brandCalendlyUrl: editCalendly || null,
        });
        setEditingCalendly(false);
      }
    } catch {
      // ignore
    } finally {
      setSavingCalendly(false);
    }
  };

  return (
    <SettingsGroup
      icon={DollarSign}
      iconBg="bg-[color-mix(in_srgb,var(--color-success)_12%,transparent)]"
      iconColor="text-[var(--color-success)]"
      title="Brand billing defaults"
      hint="Per-seat price and Calendly link used by brand invoicing"
      className="lg:col-span-2"
    >
      {/* Per-seat price */}
      <div className="flex items-center justify-between">
        <div>
          <p className="text-sm font-medium text-themed">Per-seat price</p>
          <p className="text-xs text-themed-muted">
            Charged per creator linked to a brand
          </p>
        </div>
        {editingPrice ? (
          <div className="flex items-center gap-2">
            <span className="text-sm text-themed-muted">$</span>
            <input
              type="number"
              step="0.01"
              min="0"
              value={editPrice}
              onChange={(e) => setEditPrice(e.target.value)}
              className="w-24 rounded-lg border border-themed bg-[var(--surface-secondary)] h-8 px-2 text-sm text-themed"
              autoFocus
            />
            <button
              onClick={handleSaveSeatPrice}
              disabled={savingSeatPrice}
              aria-label="Save seat price"
              className="p-1.5 rounded-lg hover:bg-[color-mix(in_srgb,var(--color-success)_20%,transparent)] text-[var(--color-success)] transition-colors disabled:opacity-50"
            >
              <Check className="w-4 h-4" />
            </button>
            <button
              onClick={() => setEditingPrice(false)}
              aria-label="Cancel seat price edit"
              className="p-1.5 rounded-lg hover:bg-[color-mix(in_srgb,var(--color-danger)_20%,transparent)] text-[var(--color-danger)] transition-colors"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        ) : (
          <div className="flex items-center gap-2">
            <span className="text-lg font-bold font-mono tabular-nums text-themed">
              ${seatPrice.toFixed(2)}
            </span>
            <button
              onClick={() => {
                setEditPrice(seatPrice.toString());
                setEditingPrice(true);
              }}
              aria-label="Edit seat price"
              className="p-1.5 rounded-lg hover:bg-[var(--surface-hover)] text-themed-muted hover:text-themed transition-colors"
            >
              <Pencil className="w-3.5 h-3.5" />
            </button>
          </div>
        )}
      </div>

      {/* Calendly URL */}
      <div className="flex items-center justify-between">
        <div>
          <p className="text-sm font-medium text-themed">Calendly URL</p>
          <p className="text-xs text-themed-muted">
            Link for brand &quot;Contact Sales&quot; CTA
          </p>
        </div>
        {editingCalendly ? (
          <div className="flex items-center gap-2">
            <input
              type="url"
              value={editCalendly}
              onChange={(e) => setEditCalendly(e.target.value)}
              placeholder="https://calendly.com/..."
              className="w-64 rounded-lg border border-themed bg-[var(--surface-secondary)] h-8 px-2 text-sm text-themed"
              autoFocus
            />
            <button
              onClick={handleSaveCalendly}
              disabled={savingCalendly}
              aria-label="Save Calendly URL"
              className="p-1.5 rounded-lg hover:bg-[color-mix(in_srgb,var(--color-success)_20%,transparent)] text-[var(--color-success)] transition-colors disabled:opacity-50"
            >
              <Check className="w-4 h-4" />
            </button>
            <button
              onClick={() => setEditingCalendly(false)}
              aria-label="Cancel Calendly URL edit"
              className="p-1.5 rounded-lg hover:bg-[color-mix(in_srgb,var(--color-danger)_20%,transparent)] text-[var(--color-danger)] transition-colors"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        ) : (
          <div className="flex items-center gap-2">
            <span className="text-sm text-themed truncate max-w-[200px]">
              {calendlyUrl || "Not set"}
            </span>
            <button
              onClick={() => {
                setEditCalendly(calendlyUrl);
                setEditingCalendly(true);
              }}
              aria-label="Edit Calendly URL"
              className="p-1.5 rounded-lg hover:bg-[var(--surface-hover)] text-themed-muted hover:text-themed transition-colors"
            >
              <Pencil className="w-3.5 h-3.5" />
            </button>
          </div>
        )}
      </div>

      {/* Send Stripe invoice — restored capability from the retired tab */}
      <div className="space-y-3 border-t border-themed pt-4">
        <div>
          <p className="text-sm font-medium text-themed">Send Stripe invoice</p>
          <p className="text-xs text-themed-muted">
            Bill a brand for its current seat count at the per-seat price above.
            The invoice is finalized and emailed via Stripe.
          </p>
        </div>
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
          <select
            aria-label="Brand to invoice"
            value={selectedBrandId}
            onChange={(e) => setSelectedBrandId(e.target.value)}
            onFocus={loadBrands}
            className="glass-input h-9 w-full rounded-lg border border-themed bg-[var(--surface-secondary)] px-3 text-sm text-themed sm:max-w-sm"
          >
            <option value="">
              {loadingBrands ? "Loading brands…" : "Select a brand…"}
            </option>
            {(brands ?? []).map((b) => (
              <option key={b.id} value={b.id}>
                {(b.brandName ?? b.email) +
                  ` · ${b.seatCount} seat${b.seatCount === 1 ? "" : "s"}`}
              </option>
            ))}
          </select>
          <button
            type="button"
            onClick={handleSendInvoice}
            disabled={!selectedBrandId || sendingInvoice}
            className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-[var(--color-primary)] px-3 py-1.5 text-xs font-medium text-[var(--color-primary-foreground)] transition-colors hover:bg-[var(--color-primary-hover)] disabled:opacity-50"
          >
            <Send className="h-3.5 w-3.5" />
            {sendingInvoice ? "Sending…" : "Send invoice"}
          </button>
        </div>
        {loadBrandsError && (
          <div className="rounded-lg px-3 py-2 text-sm font-medium bg-[color-mix(in_srgb,var(--color-danger)_12%,transparent)] text-[var(--color-danger)]">
            {loadBrandsError}
          </div>
        )}
        {invoiceResult && (
          <div
            className={`rounded-lg px-3 py-2 text-sm font-medium ${
              invoiceResult.startsWith("Error")
                ? "bg-[color-mix(in_srgb,var(--color-danger)_12%,transparent)] text-[var(--color-danger)]"
                : "bg-[color-mix(in_srgb,var(--color-success)_12%,transparent)] text-[var(--color-success)]"
            }`}
          >
            {invoiceResult}
          </div>
        )}
      </div>
    </SettingsGroup>
  );
}

// ─── Creator onboarding — the forced partner-call booking link ───────────────

interface CreatorOnboardingSettingsGroupProps {
  settingsForm: SiteSettingsData;
  onSetSettingsForm: (form: SiteSettingsData) => void;
}

/**
 * The booking link a PRO/MAX creator is pushed to after they create a campaign
 * (owner directive 2026-08-08). On those plans a scheduled post is published by
 * a HUMAN (lib/plan/publish-routing.ts), so a Ripple partner has to get on a
 * call and attach the creator's accounts first.
 *
 * ⚠️ THIS IS NOT `brandCalendlyUrl`, and it is a separate group on purpose so
 * nobody edits one thinking they are editing the other. That field books a
 * BRAND demo and lives with brand invoicing; this one books an operations call
 * with a paying creator.
 *
 * BLANKING THIS FIELD TURNS THE GATE OFF, it does not break it: with no URL the
 * onboarding step is skipped entirely rather than blocking anyone (see
 * lib/creator/partner-call.ts). That is the intended kill switch, and the hint
 * says so, because an admin clearing a field should know whether they are
 * disabling a feature or stranding users behind it.
 *
 * Same inline PATCH-just-this-field behaviour as the brand billing group above,
 * for the same reason: it must be correctable without being blocked by
 * unrelated unsaved edits elsewhere on the tab.
 */
function CreatorOnboardingSettingsGroup({
  settingsForm,
  onSetSettingsForm,
}: CreatorOnboardingSettingsGroupProps) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const bookingUrl = settingsForm.partnerCallBookingUrl ?? "";

  const handleSave = async () => {
    setSaving(true);
    setError(null);
    try {
      const res = await fetch("/api/admin/settings", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ partnerCallBookingUrl: draft || null }),
      });
      if (res.ok) {
        onSetSettingsForm({
          ...settingsForm,
          partnerCallBookingUrl: draft || null,
        });
        setEditing(false);
      } else {
        // The brand-billing group above swallows failures silently. That was
        // survivable there (a wrong seat price is visible on the next invoice);
        // here a rejected URL that appears to save would leave the admin
        // believing the gate is live when it is off.
        setError("Couldn't save that link. It must start with http:// or https://.");
      }
    } catch {
      setError("Couldn't save that link. Check your connection and try again.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <SettingsGroup
      icon={CalendarClock}
      iconBg="bg-[color-mix(in_srgb,var(--color-primary)_10%,transparent)]"
      iconColor="text-[var(--color-primary)]"
      title="Creator onboarding"
      hint="Partner call booking link. Clearing it turns the forced step off."
    >
      <div className="flex items-center justify-between">
        <div>
          <p className="text-sm font-medium text-themed">Partner call booking link</p>
          <p className="text-xs text-themed-muted">
            Where PRO and MAX creators are sent to book the call that attaches
            their accounts. Not the brand demo link.
          </p>
        </div>
        {editing ? (
          <div className="flex items-center gap-2">
            <input
              type="url"
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              placeholder="https://calendar.app.google/..."
              className="w-64 rounded-lg border border-themed bg-[var(--surface-secondary)] h-8 px-2 text-sm text-themed"
              autoFocus
            />
            <button
              onClick={handleSave}
              disabled={saving}
              aria-label="Save partner call booking link"
              className="p-1.5 rounded-lg hover:bg-[color-mix(in_srgb,var(--color-success)_15%,transparent)] text-[var(--color-success)] transition-colors disabled:opacity-50"
            >
              <Check className="w-4 h-4" />
            </button>
            <button
              onClick={() => {
                setEditing(false);
                setError(null);
              }}
              aria-label="Cancel partner call booking link edit"
              className="p-1.5 rounded-lg hover:bg-[color-mix(in_srgb,var(--color-danger)_15%,transparent)] text-[var(--color-danger)] transition-colors"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        ) : (
          <div className="flex items-center gap-2">
            <span className="text-sm text-themed truncate max-w-[200px]">
              {bookingUrl || "Not set"}
            </span>
            <button
              onClick={() => {
                setDraft(bookingUrl);
                setError(null);
                setEditing(true);
              }}
              aria-label="Edit partner call booking link"
              className="p-1.5 rounded-lg hover:bg-[color-mix(in_srgb,var(--color-primary)_15%,transparent)] text-[var(--color-primary)] transition-colors"
            >
              <Pencil className="w-3.5 h-3.5" />
            </button>
          </div>
        )}
      </div>

      {error && (
        <p role="alert" className="text-xs text-[var(--color-danger)]">
          {error}
        </p>
      )}

      {!bookingUrl && (
        <p className="text-xs text-themed-muted">
          No link set, so creators are never asked to book and the onboarding
          step is skipped. Nobody is blocked.
        </p>
      )}
    </SettingsGroup>
  );
}

function syncOrchestratorHour(
  settingsForm: SiteSettingsData,
  hour: number,
): SiteSettingsData {
  const clamped = Math.max(0, Math.min(23, hour));
  return {
    ...settingsForm,
    refreshOrchestratorHour: clamped,
    inspirationRefreshHour: clamped,
    autoRefreshHour: clamped,
  };
}

// ─── Component ──────────────────────────────────────────────────────────────

export default function AdminSettingsTab({
  settingsForm,
  saving,
  saveSuccess,
  onSetSettingsForm,
  onSaveSettings,
}: AdminSettingsTabProps) {
  return (
    <motion.div
      key="settings"
      initial={{ opacity: 0, y: 10 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, y: -10 }}
      className="space-y-6"
    >
      {!settingsForm ? (
        <Card className="flex items-center justify-center py-20 text-themed-muted">
          Loading settings…
        </Card>
      ) : (
        <>
          <AdminSectionHeader
            eyebrow="Site config"
            title={
              <>
                Site-wide <em>settings</em>
              </>
            }
            description="Tunable knobs for dashboard refresh limits, view tracking, the inspiration scraper, and the daily auto-refresh job."
            icon={Settings}
            accent="blue"
          />

          <div className="grid gap-6 lg:grid-cols-2">
            {/* Engagement bot (pre/post scroll windows) card removed — the
                engagement/warm-up bot feature is disabled, so exposing its
                knobs in the admin panel was misleading. The prePostScrollMin /
                postPostScrollMin settings remain in the form state/schema but
                are no longer surfaced. */}
            <SettingsGroup
              icon={RefreshCw}
              iconBg="bg-[var(--surface-secondary)]"
              iconColor="text-themed-muted"
              title="Dashboard refreshes"
              hint="Daily caps per plan tier"
            >
              <div className="grid grid-cols-3 gap-4">
                <SettingField
                  label="Free plan max/day"
                  value={settingsForm.maxFreeRefreshes}
                  onChange={(v) =>
                    onSetSettingsForm({ ...settingsForm, maxFreeRefreshes: v })
                  }
                />
                <SettingField
                  label="Pro plan max/day"
                  value={settingsForm.maxProRefreshes}
                  onChange={(v) =>
                    onSetSettingsForm({ ...settingsForm, maxProRefreshes: v })
                  }
                />
                <SettingField
                  label="Max plan max/day"
                  value={settingsForm.maxMaxRefreshes}
                  onChange={(v) =>
                    onSetSettingsForm({ ...settingsForm, maxMaxRefreshes: v })
                  }
                />
              </div>
            </SettingsGroup>

            <SettingsGroup
              icon={Clock}
              iconBg="bg-[var(--surface-secondary)]"
              iconColor="text-themed-muted"
              title="View tracking"
              hint="Stop refreshing views after this many days"
            >
              <SettingField
                label="Freeze views after (days)"
                value={settingsForm.viewFreezeDays}
                onChange={(v) =>
                  onSetSettingsForm({ ...settingsForm, viewFreezeDays: v })
                }
              />
              {/* Pay stack 3 (cycle payout maturity window) — owner ruling:
                  "the brand can also turn this off so the tracking window is
                  only in the cycle... or set a maturity window ... 14 days or
                  however many days after the cycle closes, the creator can
                  still earn money on that post". This is the PLATFORM
                  default a campaign inherits absent its own override
                  (lib/pay-cycle-maturity.ts's resolveCyclePayoutMode /
                  resolveMaturityWindowDays); brands can override per-campaign
                  on the payments page. */}
              <div className="mt-4 border-t border-themed pt-4">
                <AdminToggle
                  checked={settingsForm.cyclePayoutMode === "MATURITY_WINDOW"}
                  onChange={(next) =>
                    onSetSettingsForm({
                      ...settingsForm,
                      cyclePayoutMode: next ? "MATURITY_WINDOW" : "CYCLE_ONLY",
                    })
                  }
                  label="Cycle payout maturity window (default)"
                  description="When on, a post keeps earning bonuses/CPM for a window after its pay cycle closes. When off, earnings stop the moment the cycle closes."
                />
                {settingsForm.cyclePayoutMode === "MATURITY_WINDOW" && (
                  <div className="mt-3 max-w-xs">
                    <SettingField
                      label="Maturity window (days after close)"
                      value={settingsForm.maturityWindowDays}
                      onChange={(v) =>
                        onSetSettingsForm({
                          ...settingsForm,
                          maturityWindowDays: v,
                        })
                      }
                    />
                  </div>
                )}
              </div>
            </SettingsGroup>

            <SettingsGroup
              icon={Sparkles}
              iconBg="bg-[var(--surface-secondary)]"
              iconColor="text-themed-muted"
              title="Inspiration scraper"
              hint="Public creator content refresh schedule"
            >
              <AdminToggle
                checked={settingsForm.inspirationAutoRefresh}
                onChange={(next) =>
                  onSetSettingsForm({
                    ...settingsForm,
                    inspirationAutoRefresh: next,
                  })
                }
                label="Daily auto-refresh"
                description="Runs once a day at the hour below"
              />
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <div>
                  <SettingField
                    label="Max creators per run"
                    value={settingsForm.inspirationMaxScrapePerRun}
                    onChange={(v) =>
                      onSetSettingsForm({
                        ...settingsForm,
                        inspirationMaxScrapePerRun: v,
                      })
                    }
                  />
                  {/* Per-run cap, not a rotation-wide total — every tick can
                      only cover this many oldest-scraped stray creators. If
                      the stray-creator pool exceeds this number, EVERY tick
                      saturates it and fires a daily
                      INSPIRATION_ROTATION_SATURATED alert. Raise this above
                      the current stray count to clear a persistent warning. */}
                  <p className="mt-1 text-xs text-themed-dim">
                    Per run, not total. Raise above your stray-creator count
                    if you see recurring &quot;rotation saturated&quot;
                    alerts.
                  </p>
                </div>
              </div>
            </SettingsGroup>

            <SettingsGroup
              icon={RefreshCw}
              iconBg="bg-[var(--surface-secondary)]"
              iconColor="text-themed-muted"
              title="Daily auto view refresh"
              hint="Free pass: doesn't count against user limit"
            >
              <AdminToggle
                checked={settingsForm.autoRefreshEnabled}
                onChange={(next) =>
                  onSetSettingsForm({
                    ...settingsForm,
                    autoRefreshEnabled: next,
                  })
                }
                label="Enable daily auto-refresh"
                description="Syncs view counts for every user once a day"
              />
            </SettingsGroup>

            <SettingsGroup
              icon={Clock}
              iconBg="bg-[var(--surface-secondary)]"
              iconColor="text-themed-muted"
              title="Refresh orchestrator"
              hint="Single UTC hour for daily inspiration scrape and auto view sync"
              className="lg:col-span-2"
            >
              <SettingField
                label="Orchestrator hour (0 to 23 UTC)"
                value={
                  settingsForm.refreshOrchestratorHour ??
                  settingsForm.inspirationRefreshHour ??
                  settingsForm.autoRefreshHour
                }
                onChange={(v) =>
                  onSetSettingsForm(syncOrchestratorHour(settingsForm, v))
                }
              />
              <p className="text-xs text-themed-muted">
                Replaces separate inspiration and auto-refresh hours. Saving
                writes all three fields until the unified orchestrator cron
                ships in Phase 2.
              </p>
            </SettingsGroup>

            <SettingsGroup
              icon={Mail}
              iconBg="bg-[var(--surface-secondary)]"
              iconColor="text-themed-muted"
              title="Ops-alert recipients"
              hint="Who receives system-health, capacity & anomaly alerts"
              className="lg:col-span-2"
            >
              <SettingTextField
                label="Recipient emails (comma-separated)"
                value={settingsForm.opsAlertEmails ?? ""}
                onChange={(v) =>
                  onSetSettingsForm({ ...settingsForm, opsAlertEmails: v })
                }
                placeholder="you@yourdomain.com, oncall@yourdomain.com"
              />
              <p className="text-xs text-themed-muted">
                When set, ops-alert emails go{" "}
                <span className="font-medium text-themed">only</span> to these
                addresses. Leave empty to fall back to the{" "}
                <code className="rounded bg-[var(--surface-secondary)] px-1 py-0.5">
                  ADMIN_ALERT_EMAILS
                </code>{" "}
                env var, then all admin users. Applies to both the app and the
                background worker.
              </p>
            </SettingsGroup>

            <BrandBillingSettingsGroup
              settingsForm={settingsForm}
              onSetSettingsForm={onSetSettingsForm}
            />

            <CreatorOnboardingSettingsGroup
              settingsForm={settingsForm}
              onSetSettingsForm={onSetSettingsForm}
            />

            <SettingsGroup
              icon={Power}
              iconBg="bg-[color-mix(in_srgb,var(--color-danger)_12%,transparent)]"
              iconColor="text-[var(--color-danger)]"
              title="System mode"
              hint="Disable bot sessions site-wide when on"
              className="lg:col-span-2"
            >
              <AdminToggle
                checked={settingsForm.maintenanceMode}
                onChange={(next) =>
                  onSetSettingsForm({
                    ...settingsForm,
                    maintenanceMode: next,
                  })
                }
                label="Maintenance mode"
                description={
                  settingsForm.maintenanceMode
                    ? "Bot sessions are disabled."
                    : "Bot sessions run normally."
                }
                tone="danger"
              />
            </SettingsGroup>

            <SettingsGroup
              icon={Banknote}
              iconBg="bg-[color-mix(in_srgb,var(--color-success)_12%,transparent)]"
              iconColor="text-[var(--color-success)]"
              title="Stripe Connect automatic payouts"
              hint="Master switch for the automatic ACH-debit + Connect transfer payout pipeline"
              className="lg:col-span-2"
            >
              <AdminToggle
                checked={settingsForm.stripeConnectEnabled}
                onChange={(next) =>
                  onSetSettingsForm({
                    ...settingsForm,
                    stripeConnectEnabled: next,
                  })
                }
                label="Automatic Connect payouts"
                description={
                  settingsForm.stripeConnectEnabled
                    ? "ON: closing a pay cycle debits the brand's bank via ACH and pays Connect-eligible creators automatically."
                    : "OFF: new cycles fall back to manual PayPal/Wise payouts (the brand pays each creator with Pay Now)."
                }
              />
              <p className="mt-2 text-xs leading-relaxed text-themed-muted">
                Turning this off routes newly closed cycles to manual payout AND
                pauses the automatic creator transfers of already-debited cycles
                (funds collected, creators not yet paid). Those stay paused until
                you re-enable, then resume. It does not claw back transfers already
                sent. While off, stranded cycles are surfaced as admin alerts, not
                advanced.
              </p>
            </SettingsGroup>

            <SettingsGroup
              icon={Banknote}
              iconBg="bg-[color-mix(in_srgb,var(--color-primary)_12%,transparent)]"
              iconColor="text-[var(--color-primary)]"
              title="Wise payouts (launch gate)"
              hint="Automatic-batch switch, global emergency stop, and the per-brand launch allowlist"
              className="lg:col-span-2"
            >
              <AdminToggle
                checked={settingsForm.wiseAutoBatchEnabled}
                onChange={(next) =>
                  onSetSettingsForm({
                    ...settingsForm,
                    wiseAutoBatchEnabled: next,
                  })
                }
                label="Automatic Wise batch payouts"
                description={
                  settingsForm.wiseAutoBatchEnabled
                    ? "ON: closing a Wise-routed pay cycle pays eligible creators from the brand's own Wise balance in one batch."
                    : "OFF: new Wise-routed cycles fall back to the manual Wise/PayPal lane and no batch is sent."
                }
              />
              <p className="mt-2 text-xs leading-relaxed text-themed-muted">
                Gates the AUTOMATIC lane only. Turning it off stops NEW batch
                sends. It does not cancel Wise transfers already sent for an
                in-flight batch, nor does it stop a manual Pay Now (that is the
                emergency stop below).
              </p>

              <div className="mt-4">
                <AdminToggle
                  checked={settingsForm.wiseAllSendsEnabled}
                  onChange={(next) =>
                    onSetSettingsForm({
                      ...settingsForm,
                      wiseAllSendsEnabled: next,
                    })
                  }
                  label="Allow Wise sends (emergency stop)"
                  description={
                    settingsForm.wiseAllSendsEnabled
                      ? "ON: Wise sends are permitted. This is the FINAL gate checked immediately before every transfer create and fund."
                      : "OFF: EVERY Wise send is halted right now, including manual Pay Now and any in-flight batch's next transfer. Flip this off first to stop all Wise money."
                  }
                />
                <p className="mt-2 text-xs leading-relaxed text-themed-muted">
                  Global kill switch for ALL Wise money movement. Distinct from
                  the automatic-batch switch above. This also stops manual Pay
                  Now. Seeded OFF (fail-closed): no Wise money moves until you
                  turn it on.
                </p>
              </div>

              <div className="mt-4">
                <SettingTextField
                  label="Optional: restrict Wise to specific brand IDs (leave empty to allow all brands)"
                  value={(settingsForm.payoutLaunchAllowlist ?? []).join(", ")}
                  onChange={(v) =>
                    onSetSettingsForm({
                      ...settingsForm,
                      payoutLaunchAllowlist: v
                        .split(",")
                        .map((s) => s.trim())
                        .filter((s) => s.length > 0),
                    })
                  }
                  placeholder="brand_abc123, brand_def456"
                />
                <p className="mt-2 text-xs leading-relaxed text-themed-muted">
                  Leave EMPTY to allow ALL brands to use Wise. The two switches
                  above are the only gate. Add brand ids ONLY to run a restricted
                  canary: Wise is then limited to the listed brands and every other
                  brand is blocked. Ids are trimmed and de-duped on save.
                </p>
              </div>
            </SettingsGroup>

            <SettingsGroup
              icon={Banknote}
              iconBg="bg-[color-mix(in_srgb,var(--color-primary)_12%,transparent)]"
              iconColor="text-[var(--color-primary)]"
              title="PayPal payouts (emergency stop)"
              hint="Global kill switch for every brand-credentialed PayPal send"
              className="lg:col-span-2"
            >
              <AdminToggle
                checked={settingsForm.paypalAllSendsEnabled}
                onChange={(next) =>
                  onSetSettingsForm({
                    ...settingsForm,
                    paypalAllSendsEnabled: next,
                  })
                }
                label="Allow PayPal sends (emergency stop)"
                description={
                  settingsForm.paypalAllSendsEnabled
                    ? "ON: PayPal sends are permitted. This is the FINAL gate checked immediately before every payout dispatch."
                    : "OFF: EVERY brand-credentialed PayPal send is halted right now, including manual Pay Now. Flip this back on to resume PayPal money."
                }
              />
              <p className="mt-2 text-xs leading-relaxed text-themed-muted">
                Global kill switch for brand-credentialed PayPal money movement
                only. Ripple&apos;s own escrow PayPal sends are stopped
                separately by the escrow kill switch. Unlike the Wise switch
                above, this one is seeded ON: PayPal payouts are live today, so
                turning this off is a deliberate brake, not restoring a safe
                default.
              </p>
            </SettingsGroup>

            <SettingsGroup
              icon={Banknote}
              iconBg="bg-[var(--surface-secondary)]"
              iconColor="text-themed-muted"
              title="Discord trending drops"
              hint="Platform kill switch for automated + /trending video drops into Discord servers"
              className="lg:col-span-2"
            >
              <AdminToggle
                checked={settingsForm.trendingDropsEnabled}
                onChange={(next) =>
                  onSetSettingsForm({
                    ...settingsForm,
                    trendingDropsEnabled: next,
                  })
                }
                label="Allow Discord trending drops"
                description={
                  settingsForm.trendingDropsEnabled
                    ? "ON: enabled org feeds may post trending videos to their Discord channel, checked fresh at the point of every send."
                    : "OFF: no trending-video drop is posted anywhere, scheduled or /trending, right now. Fails closed by default: this must be turned on deliberately."
                }
              />
              <p className="mt-2 text-xs leading-relaxed text-themed-muted">
                Global switch for the whole feature. Seeded OFF: shipping this
                does not start posting into any server. Per-org feeds also
                need their own opt-in before anything is delivered.
              </p>
            </SettingsGroup>

            <SettingsGroup
              icon={Send}
              iconBg="bg-[color-mix(in_srgb,var(--color-primary)_12%,transparent)]"
              iconColor="text-[var(--color-primary)]"
              title="Swello publishing"
              hint="Single kill switch for every Swello path: publishing, account import, receipts, status and metrics"
              className="lg:col-span-2"
            >
              <AdminToggle
                checked={settingsForm.swelloEnabled}
                onChange={(next) => {
                  // ⛳ OFF IS ONE CLICK. ON ASKS.
                  // Turning a kill switch OFF must never be gated behind a
                  // dialog — the moment you want to stop a partner integration
                  // is the moment you cannot afford a second step. Turning it
                  // ON starts publishing creators' videos to a third party and
                  // debiting their credits for it, which is not a thing to do
                  // by mis-clicking a toggle, so the ON direction names exactly
                  // what begins.
                  if (
                    next &&
                    !confirm(
                      "Turn Swello ON?\n\nThis immediately lets Ripple publish creators' scheduled videos through Swello and debit their credits for each one, and starts the account-import, receipt, status and metrics sweeps against Swello's API.\n\nTurning it back off takes effect within one dispatch and within 30 seconds for the read sweeps.",
                    )
                  )
                    return;
                  onSetSettingsForm({ ...settingsForm, swelloEnabled: next });
                }}
                label="Enable Swello"
                description={
                  settingsForm.swelloEnabled
                    ? "ON: posts may be handed to Swello to publish, and the account, receipt, status and metrics sweeps run. Turn this off to stop every Swello path at once."
                    : "OFF: nothing reaches Swello — no publish, no account import, no receipt, status or metrics call. Posts stay on the normal publishing rail and are charged and published there as usual."
                }
              />
              <p className="mt-2 text-xs leading-relaxed text-themed-muted">
                One switch for the whole integration; it replaced five
                environment flags, which is what used to let &ldquo;publishing
                off, metrics on&rdquo; happen. Seeded OFF, so nothing started
                when this shipped. The Swello API key still lives in the server
                environment and is never shown or stored here &mdash; this
                switch decides whether Ripple may talk to Swello, not what it
                authenticates with.
              </p>
            </SettingsGroup>

            <SettingsGroup
              icon={ShieldCheck}
              iconBg="bg-[var(--surface-secondary)]"
              iconColor="text-themed-muted"
              title="Discord health"
              hint="Live, read-only checks against Ripple's own Discord server"
              className="lg:col-span-2"
            >
              <AdminDiscordHealthCard />
            </SettingsGroup>

            <div className="lg:col-span-2">
              {/* DiscordTrendingFeedSettings calls useToast(), and app/admin has
                  no ToastProvider ancestor (AppLayout — which mounts one — is
                  not used under /admin). A LOCAL provider + renderer keeps this
                  card self-contained without adding a global one. */}
              <ToastProvider>
                <DiscordTrendingFeedSettings
                  apiBase="/api/admin/discord-trending-feed"
                  title="Platform trending feed (Ripple's own Discord)"
                  description="Automatically post trending videos into a channel in Ripple's own Discord server. Off by default: nothing posts until you turn it on below. The kill switch above still gates every send."
                  notConnectedMessage="Set the platform Discord bot's env vars to enable."
                />
                <ToastWrapper />
              </ToastProvider>
            </div>
          </div>

          {/* Save action */}
          <Card className="flex items-center justify-between gap-3 px-5 py-4">
            <div className="text-xs text-themed-muted">
              Changes apply immediately after saving.
            </div>
            <div className="flex items-center gap-3">
              {saveSuccess && (
                <motion.span
                  initial={{ opacity: 0, x: -10 }}
                  animate={{ opacity: 1, x: 0 }}
                  className="inline-flex items-center gap-1 text-sm font-medium text-[var(--color-success)]"
                >
                  <CheckCircle2 className="h-4 w-4" />
                  Saved
                </motion.span>
              )}
              <Button
                type="button"
                variant="primary"
                size="sm"
                onClick={onSaveSettings}
                isLoading={saving}
                disabled={saving}
              >
                <Save className="mr-2 h-4 w-4" />
                Save settings
              </Button>
            </div>
          </Card>
        </>
      )}
    </motion.div>
  );
}
