"use client";

import { motion } from "framer-motion";
import { GlassCard } from "@/components/ui/GlassCard";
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
} from "lucide-react";
import { SettingField, type SiteSettingsData } from "./AdminUI";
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
    <GlassCard className={`space-y-4 ${className ?? ""}`}>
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
    </GlassCard>
  );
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
            description="Tunable knobs for the engagement bot, dashboard refresh limits, view tracking, the inspiration scraper, and the daily auto-refresh job."
            icon={Settings}
            accent="blue"
          />

          <div className="grid gap-6 lg:grid-cols-2">
            <SettingsGroup
              icon={Bot}
              iconBg="bg-blue-500/10"
              iconColor="text-blue-600 dark:text-blue-400"
              title="Engagement bot"
              hint="Pre / post scroll windows in minutes"
            >
              <div className="grid grid-cols-2 gap-4">
                <SettingField
                  label="Pre-post scroll (min)"
                  value={settingsForm.prePostScrollMin}
                  onChange={(v) =>
                    onSetSettingsForm({ ...settingsForm, prePostScrollMin: v })
                  }
                />
                <SettingField
                  label="Post-post scroll (min)"
                  value={settingsForm.postPostScrollMin}
                  onChange={(v) =>
                    onSetSettingsForm({ ...settingsForm, postPostScrollMin: v })
                  }
                />
              </div>
            </SettingsGroup>

            <SettingsGroup
              icon={RefreshCw}
              iconBg="bg-amber-500/10"
              iconColor="text-amber-600 dark:text-amber-400"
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
              iconBg="bg-violet-500/10"
              iconColor="text-violet-600 dark:text-violet-400"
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
              iconBg="bg-amber-500/10"
              iconColor="text-amber-600 dark:text-amber-400"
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
              <div className="grid grid-cols-2 gap-4">
                <SettingField
                  label="Refresh hour (0–23)"
                  value={settingsForm.inspirationRefreshHour}
                  onChange={(v) =>
                    onSetSettingsForm({
                      ...settingsForm,
                      inspirationRefreshHour: Math.max(0, Math.min(23, v)),
                    })
                  }
                />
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
              iconBg="bg-emerald-500/10"
              iconColor="text-emerald-600 dark:text-emerald-400"
              title="Daily auto view refresh"
              hint="Free pass — doesn't count against user limit"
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
              <SettingField
                label="Refresh hour (0–23 UTC)"
                value={settingsForm.autoRefreshHour}
                onChange={(v) =>
                  onSetSettingsForm({
                    ...settingsForm,
                    autoRefreshHour: Math.max(0, Math.min(23, v)),
                  })
                }
              />
            </SettingsGroup>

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
