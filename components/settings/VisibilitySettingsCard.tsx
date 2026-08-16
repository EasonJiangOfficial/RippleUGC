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
import { OwnerOnlyBadge, OWNER_ONLY_TITLE } from "@/components/settings/OwnerOnlyBadge";
import { Eye, Save } from "lucide-react";

interface VisibilityShape {
  showDashboardAlerts?: boolean;
  showNotificationBell?: boolean;
}

/**
 * @param endpoint  The org settings endpoint (/api/brand/settings for a brand,
 *                  /api/community/settings for a community).
 * @param disabled  Render read-only-in-effect (owner-only affordance) when the
 *                  viewer's PATCH would 403 server-side. On the BRAND surface
 *                  the whole route is owner-only (requireBrandOwner), so a
 *                  manager passes true; on COMMUNITY these two fields are
 *                  leader-wide (not in the community route's owner-only field
 *                  list), so a manager there passes false/omits it.
 */
export function VisibilitySettingsCard({
  endpoint,
  disabled = false,
}: {
  endpoint: string;
  disabled?: boolean;
}) {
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
    if (disabled) return; // defense in depth — the Save button is also disabled below.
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
    <Card className="p-4">
      <div className="mb-3 flex items-center gap-2.5 border-b border-themed pb-3">
        <Eye className="h-5 w-5 text-blue-500 dark:text-blue-400" />
        <h2 className="text-base font-semibold text-themed">Visibility</h2>
        {disabled && <OwnerOnlyBadge className="ml-auto" />}
      </div>

      <div className="space-y-3">
        <div
          data-testid="settings-toggle-grid"
          className="grid grid-cols-1 gap-2"
        >
        <Toggle
          checked={showDashboardAlerts}
          onChange={setShowDashboardAlerts}
          disabled={disabled}
          tone="blue"
          size="sm"
          className="min-h-11 min-w-0 rounded-lg border border-themed px-2.5 py-1.5 !mx-0"
          testId="show-dashboard-alerts-toggle"
          label="Show alerts on dashboard"
          description="The team-alerts strip at the top of your dashboard. Turning this off only hides the strip — alerts still record and the full Alerts page is unaffected."
        />
        <Toggle
          checked={showNotificationBell}
          onChange={setShowNotificationBell}
          disabled={disabled}
          tone="blue"
          size="sm"
          className="min-h-11 min-w-0 rounded-lg border border-themed px-2.5 py-1.5 !mx-0"
          testId="show-notification-bell-toggle"
          label="Show notification bell"
          description="The bell icon in the top-right of every page. It's your only way to open the notifications inbox, so turning it off removes inbox access for your team's sessions. Changes can take up to 5 minutes to reach sessions already signed in."
        />
        </div>

        <div className="flex justify-end border-t border-themed pt-3">
          <Button
            variant="primary"
            size="sm"
            onClick={handleSave}
            isLoading={isSaving}
            disabled={disabled}
            title={disabled ? OWNER_ONLY_TITLE : undefined}
          >
            <Save className="h-4 w-4 mr-1.5" />
            Save Visibility
          </Button>
        </div>
      </div>
    </Card>
  );
}
