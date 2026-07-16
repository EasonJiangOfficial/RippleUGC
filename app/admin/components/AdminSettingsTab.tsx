"use client";

import { useState } from "react";
import { motion } from "framer-motion";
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
} from "lucide-react";
import {
  SettingField,
  SettingTextField,
  type SiteSettingsData,
} from "./AdminUI";
import { AdminSectionHeader } from "./AdminSectionHeader";
import { AdminToggle } from "./AdminPrimitives";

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
    <div
      className={`rounded-xl border border-themed bg-[var(--surface)] p-6 space-y-4 ${className ?? ""}`}
    >
      <div className="flex items-start gap-3 border-b border-themed pb-4">
        <span
          className={`flex h-9 w-9 items-center justify-center rounded-lg ${iconBg}`}
          aria-hidden
        >
          <Icon className={`h-4 w-4 ${iconColor}`} />
        </span>
        <div>
          <h3 className="text-base font-semibold text-themed">{title}</h3>
          {hint && <p className="text-xs text-themed-muted">{hint}</p>}
        </div>
      </div>
      {children}
    </div>
  );
}


// ─── Brand billing defaults (relocated off the retired Brand Billing tab) ────

interface BrandBillingSettingsGroupProps {
  settingsForm: SiteSettingsData;
  onSetSettingsForm: (form: SiteSettingsData) => void;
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

  const seatPrice = settingsForm.brandSeatPriceUsd;
  const calendlyUrl = settingsForm.brandCalendlyUrl ?? "";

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
      iconBg="bg-emerald-500/10"
      iconColor="text-emerald-500"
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
              className="p-1.5 rounded-lg hover:bg-emerald-500/20 text-emerald-400 transition-colors disabled:opacity-50"
            >
              <Check className="w-4 h-4" />
            </button>
            <button
              onClick={() => setEditingPrice(false)}
              aria-label="Cancel seat price edit"
              className="p-1.5 rounded-lg hover:bg-red-500/20 text-red-400 transition-colors"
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
              className="p-1.5 rounded-lg hover:bg-blue-500/20 text-blue-400 transition-colors"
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
              className="p-1.5 rounded-lg hover:bg-emerald-500/20 text-emerald-400 transition-colors disabled:opacity-50"
            >
              <Check className="w-4 h-4" />
            </button>
            <button
              onClick={() => setEditingCalendly(false)}
              aria-label="Cancel Calendly URL edit"
              className="p-1.5 rounded-lg hover:bg-red-500/20 text-red-400 transition-colors"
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
              className="p-1.5 rounded-lg hover:bg-blue-500/20 text-blue-400 transition-colors"
            >
              <Pencil className="w-3.5 h-3.5" />
            </button>
          </div>
        )}
      </div>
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
        <div className="surface-card flex items-center justify-center py-20 text-themed-muted">
          Loading settings…
        </div>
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

            <SettingsGroup
              icon={Power}
              iconBg="bg-red-500/10"
              iconColor="text-red-600 dark:text-red-400"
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
              iconBg="bg-emerald-500/10"
              iconColor="text-emerald-600 dark:text-emerald-400"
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
                    ? "ON — closing a pay cycle debits the brand's bank via ACH and pays Connect-eligible creators automatically."
                    : "OFF — new cycles fall back to manual PayPal/Wise payouts (the brand pays each creator with Pay Now)."
                }
              />
              <p className="mt-2 text-xs leading-relaxed text-themed-muted">
                Turning this off routes newly closed cycles to manual payout AND
                pauses the automatic creator transfers of already-debited cycles
                (funds collected, creators not yet paid) — those stay paused until
                you re-enable, then resume. It does not claw back transfers already
                sent. While off, stranded cycles are surfaced as admin alerts, not
                advanced.
              </p>
            </SettingsGroup>

            <SettingsGroup
              icon={Banknote}
              iconBg="bg-sky-500/10"
              iconColor="text-sky-600 dark:text-sky-400"
              title="Wise automatic payouts"
              hint="Master switch for the Wise batch-payout lane (brands whose payout rail is Wise)"
              className="lg:col-span-2"
            >
              <AdminToggle
                checked={settingsForm.wisePayoutsEnabled}
                onChange={(next) =>
                  onSetSettingsForm({
                    ...settingsForm,
                    wisePayoutsEnabled: next,
                  })
                }
                label="Automatic Wise batch payouts"
                description={
                  settingsForm.wisePayoutsEnabled
                    ? "ON — closing a Wise-routed pay cycle pays eligible creators from the brand's own Wise balance in one batch."
                    : "OFF — new Wise-routed cycles fall back to the manual Wise/PayPal lane and no batch is sent."
                }
              />
              <p className="mt-2 text-xs leading-relaxed text-themed-muted">
                Turning this off stops NEW batch sends — it does not cancel Wise
                transfers already sent to Wise for an in-flight batch.
              </p>
            </SettingsGroup>
          </div>

          {/* Save action */}
          <div className="surface-card flex items-center justify-between gap-3 px-5 py-4">
            <div className="text-xs text-themed-muted">
              Changes apply immediately after saving.
            </div>
            <div className="flex items-center gap-3">
              {saveSuccess && (
                <motion.span
                  initial={{ opacity: 0, x: -10 }}
                  animate={{ opacity: 1, x: 0 }}
                  className="inline-flex items-center gap-1 text-sm font-medium text-emerald-600 dark:text-emerald-400"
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
          </div>
        </>
      )}
    </motion.div>
  );
}
