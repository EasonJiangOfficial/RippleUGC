"use client";

/**
 * Lightweight unread creator-trend-alerts feed — shared by the dashboard
 * notification strip and the sidebar nav badges.
 *
 * Fetches `GET /api/{variant}/alerts?status=unread&limit=N` on mount and
 * every 5 minutes. Failures are SILENT (alerts are secondary to whatever
 * surface mounts this — never break a dashboard over a badge): the hook just
 * reports zero. `enabled: false` skips fetching entirely (e.g. the sidebar
 * only polls the workspace(s) it is actually showing).
 */
import { useCallback, useEffect, useRef, useState } from "react";
import type { CreatorTrendAlertDTO } from "@/lib/alerts/creator-trends/types";

export type AlertsVariant = "brand" | "community";

const POLL_MS = 5 * 60 * 1000;

export function alertsApiBase(variant: AlertsVariant): string {
  return variant === "brand" ? "/api/brand/alerts" : "/api/community/alerts";
}

export interface UseUnreadAlertsResult {
  unreadCount: number;
  alerts: CreatorTrendAlertDTO[];
  loading: boolean;
  refetch: () => void;
  /** Optimistic badge decrement after a mark-read (floors at 0). */
  decrementUnread: (by?: number) => void;
}

export function useUnreadAlerts(
  variant: AlertsVariant,
  opts: { enabled?: boolean; limit?: number } = {},
): UseUnreadAlertsResult {
  const { enabled = true, limit = 3 } = opts;
  const [unreadCount, setUnreadCount] = useState(0);
  const [alerts, setAlerts] = useState<CreatorTrendAlertDTO[]>([]);
  const [loading, setLoading] = useState(enabled);
  const mountedRef = useRef(true);

  const fetchUnread = useCallback(() => {
    if (!enabled) return;
    fetch(`${alertsApiBase(variant)}?status=unread&limit=${limit}`)
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (!mountedRef.current) return;
        // Failure contract: report zero. A non-OK poll (expired session,
        // revoked membership) must not leave a stale badge from an earlier
        // successful poll; a transient blip recovers on the next interval.
        setUnreadCount(
          typeof data?.unreadCount === "number" ? data.unreadCount : 0,
        );
        setAlerts(Array.isArray(data?.alerts) ? data.alerts : []);
      })
      .catch(() => {
        // silent — alerts are secondary; same report-zero contract
        if (!mountedRef.current) return;
        setUnreadCount(0);
        setAlerts([]);
      })
      .finally(() => {
        if (mountedRef.current) setLoading(false);
      });
  }, [enabled, variant, limit]);

  useEffect(() => {
    mountedRef.current = true;
    if (!enabled) {
      setLoading(false);
      return;
    }
    fetchUnread();
    const interval = setInterval(fetchUnread, POLL_MS);
    return () => {
      mountedRef.current = false;
      clearInterval(interval);
    };
  }, [enabled, fetchUnread]);

  const decrementUnread = useCallback((by = 1) => {
    setUnreadCount((n) => Math.max(0, n - by));
  }, []);

  return { unreadCount, alerts, loading, refetch: fetchUnread, decrementUnread };
}
