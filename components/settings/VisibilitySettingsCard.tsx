"use client";

/**
 * Visibility settings card (dashboard-alert strip + notification bell).
 *
 * Extracted verbatim from the IDENTICAL blocks in app/brand/settings/page.tsx
 * and app/community/settings/page.tsx so the unified settings page (feature #71)
 * can compose ONE card in both the brand and community facet groups. Self-
 * contained: it reads/writes its own two flags via the `endpoint` passed by the
 * facet group (/api/brand/settings or /api/community/settings) — same request
 * shapes the two pages used, so no behavior changed.
 */
import { useEffect, useState } from "react";
import { Card } from "@/components/shadcn/card";
import { Button } from "@/components/ui/Button";
import { Toggle } from "@/components/ui/Toggle";
import { useToast } from "@/lib/toast-context";
import { safeJson } from "@/lib/safe-json";
import { Eye, Save } from "lucide-react";

interface VisibilityShape {
  showDashboardAlerts?: boolean;
  showNotificationBell?: boolean;
}

export function VisibilitySettingsCard({ endpoint }: { endpoint: string }) {
  const toast = useToast();
  const [showDashboardAlerts, setShowDashboardAlerts] = useState(true);
  const [showNotificationBell, setShowNotificationBell] = useState(true);
  const [isSaving, setIsSaving] = useState(false);

  useEffect(() => {
    let cancelled = false;
    fetch(endpoint)
      .then((r) => (r.ok ? safeJson<VisibilityShape>(r) : null))
      .then((raw) => {
        if (cancelled || !raw) return;
        setShowDashboardAlerts(raw.showDashboardAlerts ?? true);
        setShowNotificationBell(raw.showNotificationBell ?? true);
      })
      .catch(() => {
        /* leave defaults; the parent surfaces load errors for its own fields */
      });
    return () => {
      cancelled = true;
    };
  }, [endpoint]);

  const handleSave = async () => {
    setIsSaving(true);
    try {
      const res = await fetch(endpoint, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ showDashboardAlerts, showNotificationBell }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({ error: "Request failed" }));
        throw new Error(
          typeof data.error === "string" ? data.error : "Failed to save",
        );
      }
      const raw = (await res.json()) as VisibilityShape;
      setShowDashboardAlerts(raw.showDashboardAlerts ?? showDashboardAlerts);
      setShowNotificationBell(raw.showNotificationBell ?? showNotificationBell);
      toast.success("Visibility settings saved");
    } catch (err: unknown) {
      const message =
        err instanceof Error ? err.message : "Failed to save visibility settings";
      toast.error(message);
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <Card className="p-5">
      <div className="flex items-center gap-3 mb-6 pb-4 border-b border-themed">
        <Eye className="h-5 w-5 text-indigo-500 dark:text-indigo-400" />
        <h2 className="text-base font-semibold text-themed">Visibility</h2>
      </div>

      <div className="space-y-5">
        <Toggle
          checked={showDashboardAlerts}
          onChange={setShowDashboardAlerts}
          tone="blue"
          testId="show-dashboard-alerts-toggle"
          label="Show alerts on dashboard"
          description="The team-alerts strip at the top of your dashboard. Turning this off only hides the strip — alerts still record and the full Alerts page is unaffected."
        />
        <Toggle
          checked={showNotificationBell}
          onChange={setShowNotificationBell}
          tone="blue"
          testId="show-notification-bell-toggle"
          label="Show notification bell"
          description="The bell icon in the top-right of every page. It's your only way to open the notifications inbox, so turning it off removes inbox access for your team's sessions. Changes can take up to 5 minutes to reach sessions already signed in."
        />

        <div className="pt-1">
          <Button
            variant="primary"
            size="sm"
            onClick={handleSave}
            isLoading={isSaving}
          >
            <Save className="h-4 w-4 mr-1.5" />
            Save Visibility
          </Button>
        </div>
      </div>
    </Card>
  );
}
