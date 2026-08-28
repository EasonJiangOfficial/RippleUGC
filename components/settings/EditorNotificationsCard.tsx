"use client";

/**
 * The Notifications section of the editor settings page
 * (app/editor/settings/page.tsx).
 *
 * Owner, verbatim: *"Also there should be a settings page for the editor
 * side. I already told you about the notification thing. Have notification
 * settings in there."* / *"they should get an email for every job and they
 * can choose to disable that in their settings"* / *"make it opt out"*.
 *
 * ═══ ONE PREFERENCE, TWO SURFACES, ONE SERVER-HELD VALUE ═══════════════════
 * This is the SAME `emailOnNewJobs` toggle `components/editor/EditorJobAlertCard.tsx`
 * already renders inline on the dashboard, reading and writing through the
 * SAME `/api/editor/job-alerts` route. Neither surface owns the preference —
 * the server does — so a change on one is reflected the next time the other
 * loads. Deliberately NOT sharing one React component: the dashboard card
 * folds the toggle into a job-count tile that only renders `inScope` editors,
 * while a settings page must show SOMETHING (its own honest states) even for
 * an editor who currently reaches no marketplace work, which is a genuinely
 * different presentation problem.
 *
 * Follows the same self-contained fetch/optimistic-toggle shape as
 * `EmailNotificationsCard` and `EditorJobAlertCard` — Card + icon + one row
 * per preference, optimistic write with rollback on a rejected PATCH.
 */
import { useCallback, useEffect, useState } from "react";
import { Card } from "@/components/shadcn/card";
import { Bell } from "lucide-react";
import { useEditorT } from "@/lib/i18n/useEditorLocale";

interface JobAlertPrefs {
  inScope: boolean;
  emailOnNewJobs: boolean;
}

export function EditorNotificationsCard() {
  // Mounted ONLY under app/editor/**, inside EditorLocaleProvider. Outside it
  // (the component test renders it bare) `useEditorT` hands back the English
  // translator rather than throwing, so the strings are identical there.
  const t = useEditorT("workspace");
  const [prefs, setPrefs] = useState<JobAlertPrefs | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let active = true;
    fetch("/api/editor/job-alerts")
      .then((r) => (r.ok ? r.json() : null))
      .then((d: JobAlertPrefs | null) => {
        if (!active) return;
        if (d && typeof d.emailOnNewJobs === "boolean") setPrefs(d);
        else setLoadFailed(true);
      })
      .catch(() => {
        if (active) setLoadFailed(true);
      });
    return () => {
      active = false;
    };
  }, []);

  const toggleEmail = useCallback(async (next: boolean) => {
    setSaving(true);
    // Optimistic, then reconciled: a checkbox that lags a round trip reads as
    // broken. A rejected write puts the old value back.
    setPrefs((p) => (p ? { ...p, emailOnNewJobs: next } : p));
    try {
      const res = await fetch("/api/editor/job-alerts", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ emailOnNewJobs: next }),
      });
      if (!res.ok) {
        setPrefs((p) => (p ? { ...p, emailOnNewJobs: !next } : p));
      }
    } catch {
      setPrefs((p) => (p ? { ...p, emailOnNewJobs: !next } : p));
    } finally {
      setSaving(false);
    }
  }, []);

  return (
    <Card className="p-5" data-testid="editor-notifications-card">
      <div className="flex items-center gap-3 mb-6">
        <div className="p-2.5 rounded-xl bg-[color-mix(in_srgb,var(--color-primary)_10%,transparent)] border border-themed text-[var(--color-primary)]">
          <Bell className="h-5 w-5" />
        </div>
        <h2 className="text-lg font-semibold text-themed">
          {t("settings.notifications.title")}
        </h2>
      </div>

      {loadFailed ? (
        <p className="text-sm text-themed-muted">
          {t("settings.notifications.error.load")}
        </p>
      ) : (
        <div className="flex items-center justify-between gap-4">
          <div>
            <p className="text-sm font-medium text-themed">
              {t("settings.notifications.email.label")}
            </p>
            <p className="text-xs text-themed-muted mt-0.5">
              {t("settings.notifications.email.help")}
            </p>
          </div>
          <input
            type="checkbox"
            checked={prefs?.emailOnNewJobs ?? false}
            disabled={!prefs || saving}
            onChange={(e) => void toggleEmail(e.target.checked)}
            aria-label={t("settings.notifications.email.label")}
            className="h-5 w-5 shrink-0 cursor-pointer accent-[var(--link)] disabled:opacity-50"
          />
        </div>
      )}
    </Card>
  );
}
