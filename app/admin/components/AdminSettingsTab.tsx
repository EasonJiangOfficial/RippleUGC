"use client";

import { motion } from "framer-motion";
import { GlassCard } from "@/components/ui/GlassCard";
import {
  Settings,
  Save,
  CheckCircle2,
} from "lucide-react";
import { SettingField, type SiteSettingsData } from "./AdminUI";

// ─── Props ──────────────────────────────────────────────────────────────────

interface AdminSettingsTabProps {
  settingsForm: SiteSettingsData | null;
  saving: boolean;
  saveSuccess: boolean;
  onSetSettingsForm: (form: SiteSettingsData) => void;
  onSaveSettings: () => void;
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
        <div className="text-center py-20 text-themed-muted">
          Loading settings...
        </div>
      ) : (
        <GlassCard className="max-w-2xl">
          <h2 className="text-lg font-semibold text-themed mb-6 flex items-center gap-2">
            <Settings className="w-5 h-5 text-blue-500" />
            Site-Wide Settings
          </h2>

          <div className="space-y-5">
            {/* Engagement Bot Timing */}
            <div className="space-y-3">
              <h3 className="text-sm font-medium text-themed-muted uppercase tracking-wide">
                Engagement Bot
              </h3>
              <div className="grid grid-cols-2 gap-4">
                <SettingField
                  label="Pre-post scroll (min)"
                  value={settingsForm.prePostScrollMin}
                  onChange={(v) => onSetSettingsForm({ ...settingsForm, prePostScrollMin: v })}
                />
                <SettingField
                  label="Post-post scroll (min)"
                  value={settingsForm.postPostScrollMin}
                  onChange={(v) => onSetSettingsForm({ ...settingsForm, postPostScrollMin: v })}
                />
              </div>
            </div>

            {/* Dashboard Refreshes */}
            <div className="space-y-3">
              <h3 className="text-sm font-medium text-themed-muted uppercase tracking-wide">
                Dashboard Refreshes
              </h3>
              <div className="grid grid-cols-2 gap-4">
                <SettingField
                  label="Free plan max/day"
                  value={settingsForm.maxFreeRefreshes}
                  onChange={(v) => onSetSettingsForm({ ...settingsForm, maxFreeRefreshes: v })}
                />
                <SettingField
                  label="Pro plan max/day"
                  value={settingsForm.maxProRefreshes}
                  onChange={(v) => onSetSettingsForm({ ...settingsForm, maxProRefreshes: v })}
                />
              </div>
            </div>

            {/* View Freeze */}
            <div className="space-y-3">
              <h3 className="text-sm font-medium text-themed-muted uppercase tracking-wide">
                View Tracking
              </h3>
              <SettingField
                label="Freeze views after (days)"
                value={settingsForm.viewFreezeDays}
                onChange={(v) => onSetSettingsForm({ ...settingsForm, viewFreezeDays: v })}
              />
            </div>

            {/* Inspiration Settings */}
            <div className="space-y-3">
              <h3 className="text-sm font-medium text-themed-muted uppercase tracking-wide">
                Inspiration (Public Creators)
              </h3>
              <label className="flex items-center gap-3 cursor-pointer">
                <div
                  className={`w-11 h-6 rounded-full transition-colors relative ${
                    settingsForm.inspirationAutoRefresh ? "bg-emerald-500" : "bg-zinc-600"
                  }`}
                  onClick={() => onSetSettingsForm({ ...settingsForm, inspirationAutoRefresh: !settingsForm.inspirationAutoRefresh })}
                >
                  <div className={`absolute top-0.5 w-5 h-5 rounded-full bg-white transition-transform ${
                    settingsForm.inspirationAutoRefresh ? "translate-x-[22px]" : "translate-x-0.5"
                  }`} />
                </div>
                <span className="text-sm text-themed">Daily auto-refresh</span>
              </label>
              <div className="grid grid-cols-2 gap-4">
                <SettingField
                  label="Refresh hour (0-23)"
                  value={settingsForm.inspirationRefreshHour}
                  onChange={(v) => onSetSettingsForm({ ...settingsForm, inspirationRefreshHour: Math.max(0, Math.min(23, v)) })}
                />
                <SettingField
                  label="Max creators per run"
                  value={settingsForm.inspirationMaxScrapePerRun}
                  onChange={(v) => onSetSettingsForm({ ...settingsForm, inspirationMaxScrapePerRun: v })}
                />
              </div>
            </div>

            {/* Auto View Refresh */}
            <div className="space-y-3">
              <h3 className="text-sm font-medium text-themed-muted uppercase tracking-wide">
                Daily Auto View Refresh
              </h3>
              <p className="text-xs text-themed-dim">
                Automatically syncs view counts for all users once a day. Does not count towards their manual refresh limit.
              </p>
              <label className="flex items-center gap-3 cursor-pointer">
                <div
                  className={`w-11 h-6 rounded-full transition-colors relative ${
                    settingsForm.autoRefreshEnabled ? "bg-emerald-500" : "bg-zinc-600"
                  }`}
                  onClick={() => onSetSettingsForm({ ...settingsForm, autoRefreshEnabled: !settingsForm.autoRefreshEnabled })}
                >
                  <div className={`absolute top-0.5 w-5 h-5 rounded-full bg-white transition-transform ${
                    settingsForm.autoRefreshEnabled ? "translate-x-[22px]" : "translate-x-0.5"
                  }`} />
                </div>
                <span className="text-sm text-themed">Enable daily auto-refresh</span>
              </label>
              <SettingField
                label="Refresh hour (0-23 UTC)"
                value={settingsForm.autoRefreshHour}
                onChange={(v) => onSetSettingsForm({ ...settingsForm, autoRefreshHour: Math.max(0, Math.min(23, v)) })}
              />
            </div>

            {/* Maintenance Mode */}
            <div className="space-y-3">
              <h3 className="text-sm font-medium text-themed-muted uppercase tracking-wide">
                System
              </h3>
              <label className="flex items-center gap-3 cursor-pointer">
                <div
                  className={`w-11 h-6 rounded-full transition-colors relative ${
                    settingsForm.maintenanceMode ? "bg-red-500" : "bg-zinc-600"
                  }`}
                  onClick={() => onSetSettingsForm({ ...settingsForm, maintenanceMode: !settingsForm.maintenanceMode })}
                >
                  <div className={`absolute top-0.5 w-5 h-5 rounded-full bg-white transition-transform ${
                    settingsForm.maintenanceMode ? "translate-x-[22px]" : "translate-x-0.5"
                  }`} />
                </div>
                <span className="text-sm text-themed">Maintenance Mode</span>
                {settingsForm.maintenanceMode && (
                  <span className="text-xs text-red-400 font-medium">Bot sessions disabled</span>
                )}
              </label>
            </div>
          </div>

          {/* Save button */}
          <div className="mt-8 flex items-center gap-3">
            <button
              onClick={onSaveSettings}
              disabled={saving}
              className="px-6 py-2.5 rounded-xl bg-blue-700 hover:bg-blue-600 text-white text-sm font-medium transition-colors disabled:opacity-50 flex items-center gap-2"
            >
              <Save className="w-4 h-4" />
              {saving ? "Saving..." : "Save Settings"}
            </button>
            {saveSuccess && (
              <motion.span
                initial={{ opacity: 0, x: -10 }}
                animate={{ opacity: 1, x: 0 }}
                className="text-sm text-emerald-400 flex items-center gap-1"
              >
                <CheckCircle2 className="w-4 h-4" />
                Saved
              </motion.span>
            )}
          </div>
        </GlassCard>
      )}
    </motion.div>
  );
}
