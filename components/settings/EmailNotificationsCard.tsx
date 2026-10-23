"use client";

/**
 * Creator/account email-notification preferences (post success / failure /
 * warm-up reminder / performance check-ins). Extracted verbatim from the old
 * app/settings/page.tsx so the unified settings page (feature #71) can compose
 * it under the CREATOR facet group without that page ballooning past the
 * file-size budget.
 *
 * The org-only "Creator alert emails" (`emailOnCreatorAlerts`) toggle that used
 * to live here (role === "BRAND" only) was REMOVED: it targets the same
 * User.emailOnCreatorAlerts field as the standalone {@link CreatorAlertEmailCard}
 * which the brand/community facet groups always render for a joint owner — so on
 * the unified page it would have rendered twice for the exact same setting.
 *
 * Pure presentational + optimistic-toggle callback: the parent owns `profile`
 * state and the persistence (`onToggle`), mirroring the original page so no
 * behavior changed for the four surviving toggles.
 */
import { Card } from "@/components/shadcn/card";
import { Bell } from "lucide-react";
import { SettingsCardHeader } from "@/components/settings/SettingsCardHeader";

export type EmailPrefKey =
  | "emailOnPostSuccess"
  | "emailOnPostFailure"
  | "emailOnPostReminder"
  | "emailOnPerformance"
  | "emailOnDailyTarget";

interface EmailNotificationsCardProps {
  prefs: Record<EmailPrefKey, boolean>;
  savingPref: EmailPrefKey | null;
  onToggle: (key: EmailPrefKey, next: boolean) => void;
}

export function EmailNotificationsCard({
  prefs,
  savingPref,
  onToggle,
}: EmailNotificationsCardProps) {
  return (
    <Card id="emails" className="p-4" data-tutorial="settings-email-notifications">
      <SettingsCardHeader icon={Bell} title="Email notifications" />

      <div className="grid grid-cols-1 gap-2 md:grid-cols-2">
        <div className="flex min-h-11 items-start justify-between gap-3 rounded-lg border border-themed px-2.5 py-2">
          <div>
            <p className="text-sm font-medium text-themed">
              Email me when a post is successfully published
            </p>
            <p className="text-xs text-themed-muted mt-0.5">
              Sent once every target in a scheduled post lands live.
            </p>
          </div>
          <input
            type="checkbox"
            checked={prefs.emailOnPostSuccess}
            disabled={savingPref === "emailOnPostSuccess"}
            onChange={(e) => onToggle("emailOnPostSuccess", e.target.checked)}
            aria-label="Email on post success"
            className="h-5 w-5 shrink-0 cursor-pointer accent-[var(--foreground)] disabled:opacity-50"
          />
        </div>

        <div className="flex min-h-11 items-start justify-between gap-3 rounded-lg border border-themed px-2.5 py-2">
          <div>
            <p className="text-sm font-medium text-themed">
              Email me when a post fails to publish
            </p>
            <p className="text-xs text-themed-muted mt-0.5">
              Sent when at least one target fails or the post is only partially
              published.
            </p>
          </div>
          <input
            type="checkbox"
            checked={prefs.emailOnPostFailure}
            disabled={savingPref === "emailOnPostFailure"}
            onChange={(e) => onToggle("emailOnPostFailure", e.target.checked)}
            aria-label="Email on post failure"
            className="h-5 w-5 shrink-0 cursor-pointer accent-[var(--foreground)] disabled:opacity-50"
          />
        </div>

        <div className="flex min-h-11 items-start justify-between gap-3 rounded-lg border border-themed px-2.5 py-2">
          <div>
            <p className="text-sm font-medium text-themed">
              Remind me to warm up my accounts before a post goes live
            </p>
            <p className="text-xs text-themed-muted mt-0.5">
              Sent about 5 minutes before a scheduled post publishes, listing the
              accounts to open and warm up first.
            </p>
          </div>
          <input
            type="checkbox"
            checked={prefs.emailOnPostReminder}
            disabled={savingPref === "emailOnPostReminder"}
            onChange={(e) => onToggle("emailOnPostReminder", e.target.checked)}
            aria-label="Email warm-up reminder before a post goes live"
            className="h-5 w-5 shrink-0 cursor-pointer accent-[var(--foreground)] disabled:opacity-50"
          />
        </div>

        <div className="flex min-h-11 items-start justify-between gap-3 rounded-lg border border-themed px-2.5 py-2">
          <div>
            <p className="text-sm font-medium text-themed">
              Performance check-ins and milestone celebrations
            </p>
            <p className="text-xs text-themed-muted mt-0.5">
              A weekly coaching email when your numbers dip, plus a congrats email
              when a post crosses a big view milestone.
            </p>
          </div>
          <input
            type="checkbox"
            checked={prefs.emailOnPerformance}
            disabled={savingPref === "emailOnPerformance"}
            onChange={(e) => onToggle("emailOnPerformance", e.target.checked)}
            aria-label="Email performance check-ins and milestone celebrations"
            className="h-5 w-5 shrink-0 cursor-pointer accent-[var(--foreground)] disabled:opacity-50"
          />
        </div>

        <div className="flex min-h-11 items-start justify-between gap-3 rounded-lg border border-themed px-2.5 py-2">
          <div>
            <p className="text-sm font-medium text-themed">
              Daily video target reminders
            </p>
            <p className="text-xs text-themed-muted mt-0.5">
              Morning email, then email and Ripple nudges at 2 PM and 7 PM if a UGC deal is behind.
            </p>
          </div>
          <input
            type="checkbox"
            checked={prefs.emailOnDailyTarget}
            disabled={savingPref === "emailOnDailyTarget"}
            onChange={(e) => onToggle("emailOnDailyTarget", e.target.checked)}
            aria-label="Daily video target reminders"
            className="h-5 w-5 shrink-0 cursor-pointer accent-[var(--foreground)] disabled:opacity-50"
          />
        </div>
      </div>
    </Card>
  );
}
