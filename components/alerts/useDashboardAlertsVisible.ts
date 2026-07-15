"use client";

/**
 * Dashboard-alerts-strip visibility — reads the org's `showDashboardAlerts`
 * preference (Settings → Visibility) so AlertNotificationStrip can gate
 * itself without either dashboard page needing to know about the setting.
 *
 * Also folds in the org's `alertsEnabled` MASTER toggle (Settings →
 * Features): disabling Alerts entirely SUPERSEDES showDashboardAlerts — the
 * strip must hide even if showDashboardAlerts is still true, since Alerts
 * being off means alerts are not in effect at all. Both flags come off the
 * SAME settings endpoint, so no extra fetch is needed.
 *
 * Fetched ONCE per mount (unlike useUnreadAlerts, this does not poll — the
 * preference only changes via the settings page, and a fresh page load
 * already picks up the new value; no staleness window worth polling for).
 *
 * Returns `null` while unresolved so the caller can withhold rendering until
 * BOTH the alert count AND this preference are known — otherwise a
 * pref-false org would see the strip flash on before disappearing.
 */
import { useEffect, useRef, useState } from "react";
import type { AlertsVariant } from "./useUnreadAlerts";

function settingsApiBase(variant: AlertsVariant): string {
  return variant === "brand" ? "/api/brand/settings" : "/api/community/settings";
}

export function useDashboardAlertsVisible(
  variant: AlertsVariant,
): boolean | null {
  const [visible, setVisible] = useState<boolean | null>(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    fetch(settingsApiBase(variant))
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (!mountedRef.current) return;
        // Fail-open on a missing/failed fetch: default TRUE, matching the
        // schema's @default(true) and "current behavior preserved" contract.
        // Only an explicit `false` from the settings API hides the strip.
        // alertsEnabled=false SUPERSEDES showDashboardAlerts — both must be
        // true (or absent/fail-open) for the strip to show.
        const showPref =
          data && typeof data.showDashboardAlerts === "boolean"
            ? data.showDashboardAlerts
            : true;
        const alertsEnabled =
          data && typeof data.alertsEnabled === "boolean"
            ? data.alertsEnabled
            : true;
        setVisible(showPref && alertsEnabled);
      })
      .catch(() => {
        if (!mountedRef.current) return;
        setVisible(true);
      });
    return () => {
      mountedRef.current = false;
    };
  }, [variant]);

  return visible;
}
