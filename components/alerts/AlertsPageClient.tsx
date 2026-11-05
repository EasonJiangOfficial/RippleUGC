"use client";

/**
 * Shared client for /brand/alerts and /community/alerts (§7). The `variant`
 * controls the API base (/api/brand/alerts vs /api/community/alerts) and the
 * creator links. Layout: PageHeader → sticky filter bar → WINS group (the `ok`
 * status colour) → NEEDS ATTENTION group (`warn`) → pagination. Every
 * empty/error/disabled state is the shared `ui/EmptyState` display surface —
 * this file used to hand-roll four near-identical GlassCard variants of it.
 *
 * Actions are optimistic: mark-read flips the row + decrements the badge
 * count immediately (reverted on failure); dismiss removes the card
 * immediately (restored on failure). Both lenses are money-free.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { motion } from "framer-motion";
import { AlertOctagon, RefreshCw, Settings, Zap } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { EmptyState } from "@/components/ui/EmptyState";
import { PageHeader } from "@/components/ui/PageHeader";
import { useToast } from "@/lib/toast-context";
import type { OrgTrendAlertDTO } from "@/lib/alerts/org-trend-feed";
import type { AvailableChannel } from "@/lib/approval/messaging-types";
import { AlertCard } from "./AlertCard";
import { AlertsDiscordCard } from "./AlertsDiscordCard";
import {
  AlertsFilterBar,
  DEFAULT_ALERTS_FILTERS,
  type AlertsFilters,
  type CreatorOption,
} from "./AlertsFilterBar";
import { AlertsPagination } from "./AlertsPagination";
import { alertsApiBase, type AlertsVariant } from "./useUnreadAlerts";

const PAGE_SIZE = 20;
// Collapsed initial render (§7 follow-up): the Discord card used to sit below
// up to PAGE_SIZE alert rows. Show just the first few and let the org expand
// to today's full paginated view on demand, so Discord routing is visible
// near the top by default.
const COLLAPSED_LIMIT = 3;

interface AlertsListPayload {
  alerts: OrgTrendAlertDTO[];
  unreadCount: number;
  total: number;
  page: number;
  limit: number;
  /** Set by the API when the org's Alerts master toggle (Settings →
   *  Features) is off — Alerts is not in effect at all. */
  disabled?: boolean;
}

interface AlertsPageClientProps {
  variant: AlertsVariant;
}

export function AlertsPageClient({ variant }: AlertsPageClientProps) {
  const [data, setData] = useState<AlertsListPayload | null>(null);
  const [error, setError] = useState("");
  const [isLoading, setIsLoading] = useState(true);
  const [filters, setFilters] = useState<AlertsFilters>(DEFAULT_ALERTS_FILTERS);
  const [page, setPage] = useState(1);
  // Collapsed by default; expands to the full paginated list and stays
  // expanded for the rest of the session (no show-less).
  const [isExpanded, setIsExpanded] = useState(false);
  // Monotonic request id — a slow stale fetch never overwrites a newer one.
  const requestIdRef = useRef(0);

  const toast = useToast();
  // Discord connection state for the manual "Ping Discord" card action. Loaded
  // once from the wins-channel route (which already returns { connected,
  // channels }); an unconnected org simply never shows the Ping button.
  const [discordConnected, setDiscordConnected] = useState(false);
  const [discordChannels, setDiscordChannels] = useState<
    readonly AvailableChannel[]
  >([]);

  const base = alertsApiBase(variant);
  const dashboardHref =
    variant === "brand" ? "/brand/dashboard" : "/community/dashboard";

  const fetchAlerts = useCallback(
    async (f: AlertsFilters, p: number, signal?: AbortSignal) => {
      const reqId = ++requestIdRef.current;
      setIsLoading(true);
      try {
        const params = new URLSearchParams({
          status: f.status,
          group: f.group,
          page: String(p),
          limit: String(PAGE_SIZE),
        });
        if (f.creatorId !== "all") params.set("creatorId", f.creatorId);
        const res = await fetch(`${base}?${params.toString()}`, { signal });
        if (signal?.aborted) return;
        if (!res.ok) {
          const body = await res
            .json()
            .catch(() => ({ error: "Request failed" }));
          if (signal?.aborted) return;
          throw new Error(body.error ?? `HTTP ${res.status}`);
        }
        const json: AlertsListPayload = await res.json();
        if (signal?.aborted || reqId !== requestIdRef.current) return;
        setData(json);
        setError("");
      } catch (err: unknown) {
        // Abort is a clean exit, not a failure — never surface it as an
        // error, and never touch state a torn-down effect no longer owns.
        if (
          signal?.aborted ||
          (err instanceof DOMException && err.name === "AbortError")
        ) {
          return;
        }
        if (reqId !== requestIdRef.current) return;
        setError(err instanceof Error ? err.message : "Failed to load alerts");
      } finally {
        if (signal?.aborted) return;
        if (reqId === requestIdRef.current) setIsLoading(false);
      }
    },
    [base],
  );

  useEffect(() => {
    // A new filters/page re-run supersedes whatever is in flight, and
    // unmount must stop it outright — otherwise a still-pending response
    // resolves after teardown and calls setData/setError/setIsLoading on a
    // component that no longer exists. requestIdRef (above) still guards the
    // Retry button and refillIfPageEmptied's direct fetchAlerts calls below,
    // which aren't wrapped in their own controller.
    const controller = new AbortController();
    fetchAlerts(filters, page, controller.signal);
    return () => {
      controller.abort();
    };
  }, [fetchAlerts, filters, page]);

  // Load the org's Discord connection state once (for the per-card Ping action).
  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const res = await fetch("/api/brand/messaging/discord/wins-channel");
        if (!res.ok) return;
        const json: {
          connected?: boolean;
          channels?: readonly AvailableChannel[];
        } = await res.json();
        if (!active) return;
        setDiscordConnected(!!json.connected);
        setDiscordChannels(json.channels ?? []);
      } catch {
        // Optional feature — leave the Ping button hidden on failure.
      }
    })();
    return () => {
      active = false;
    };
  }, []);

  // Manual "Ping Discord": post one alert to a chosen channel. Best-effort —
  // always toasts the outcome; the card closes its picker on success.
  const pingDiscord = useCallback(
    async (id: string, channelId: string) => {
      try {
        const res = await fetch(`${base}/${id}/ping-discord`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ channelId }),
        });
        if (!res.ok) {
          const body = await res.json().catch(() => ({}));
          throw new Error(
            typeof body?.error === "string" ? body.error : "Failed to ping Discord",
          );
        }
        toast.success("Alert posted to Discord");
      } catch (err) {
        toast.error(
          err instanceof Error ? err.message : "Failed to ping Discord",
        );
      }
    },
    [base, toast],
  );

  const onFiltersChange = useCallback((next: AlertsFilters) => {
    setFilters(next);
    setPage(1); // filters reset pagination
  }, []);

  // Creator filter options derive from the loaded rows (no extra endpoint).
  const creatorOptions = useMemo<CreatorOption[]>(() => {
    const seen = new Map<string, CreatorOption>();
    for (const a of data?.alerts ?? []) {
      if (a.subjectKind !== "creator") continue;
      if (!seen.has(a.creatorId)) {
        seen.set(a.creatorId, { creatorId: a.creatorId, name: a.creatorName });
      }
    }
    return [...seen.values()];
  }, [data?.alerts]);

  // ── Optimistic actions ─────────────────────────────────────────────────────

  // When an optimistic removal empties the current page while matching rows
  // remain (total > 0), pull the page back into range / refill it — otherwise
  // the list shows an empty view with stale pagination until a manual change.
  const refillIfPageEmptied = useCallback(
    (next: AlertsListPayload) => {
      if (next.alerts.length > 0 || next.total <= 0) return;
      const maxPage = Math.max(1, Math.ceil(next.total / next.limit));
      if (page > maxPage) {
        setPage(maxPage); // effect refetches at the clamped page
      } else {
        fetchAlerts(filters, page);
      }
    },
    [fetchAlerts, filters, page],
  );

  const markRead = useCallback(
    async (id: string) => {
      const prev = data;
      if (!prev) return;
      const now = new Date().toISOString();
      // Under the Unread filter a just-read alert no longer matches the
      // active query — drop the card (and the filtered total) instead of
      // leaving a stale read row in the "Unread" view until the next fetch.
      const removesFromView = filters.status === "unread";
      const next: AlertsListPayload = {
        ...prev,
        unreadCount: Math.max(0, prev.unreadCount - 1),
        total: removesFromView ? Math.max(0, prev.total - 1) : prev.total,
        alerts: removesFromView
          ? prev.alerts.filter((a) => a.id !== id)
          : prev.alerts.map((a) => (a.id === id ? { ...a, readAt: now } : a)),
      };
      setData(next);
      const res = await fetch(`${base}/${id}/read`, { method: "POST" }).catch(
        () => null,
      );
      if (!res?.ok) setData(prev); // revert on failure
      else refillIfPageEmptied(next);
    },
    [base, data, filters.status, refillIfPageEmptied],
  );

  const dismiss = useCallback(
    async (id: string) => {
      const prev = data;
      if (!prev) return;
      const target = prev.alerts.find((a) => a.id === id);
      const next: AlertsListPayload = {
        ...prev,
        total: Math.max(0, prev.total - 1),
        unreadCount:
          target && !target.readAt
            ? Math.max(0, prev.unreadCount - 1)
            : prev.unreadCount,
        alerts: prev.alerts.filter((a) => a.id !== id),
      };
      setData(next);
      const res = await fetch(`${base}/${id}/dismiss`, {
        method: "POST",
      }).catch(() => null);
      if (!res?.ok) setData(prev); // restore on failure
      else refillIfPageEmptied(next);
    },
    [base, data, refillIfPageEmptied],
  );

  // ── Render states ──────────────────────────────────────────────────────────

  if (error) {
    return (
      <div className="space-y-6">
        <Header variant={variant} unreadCount={null} />
        <EmptyState
          icon={AlertOctagon}
          title="Could not load alerts"
          description={error}
        />
        <div className="flex justify-center">
          <Button
            variant="primary"
            size="sm"
            onClick={() => fetchAlerts(filters, page)}
          >
            <RefreshCw className="mr-2 h-4 w-4" />
            Retry
          </Button>
        </div>
      </div>
    );
  }

  if (isLoading && !data) {
    return (
      <div className="space-y-6" aria-busy="true" aria-label="Loading alerts">
        <Header variant={variant} unreadCount={null} />
        {/* STATIC placeholders. The old `skeleton-shimmer` runs an infinite
            sweep; motion is an event, never an ambience (visual spec § Motion,
            and the same call the Wave 0 StatCard skeleton makes). */}
        <div className="space-y-3">
          {Array.from({ length: COLLAPSED_LIMIT }).map((_, i) => (
            <div
              key={i}
              data-testid="alerts-skeleton-row"
              className="surface-card h-[120px]"
            />
          ))}
        </div>
      </div>
    );
  }

  // Master toggle off (Settings → Features → Alerts): not in effect at all —
  // a distinct state from "no alerts yet" so the org understands WHY.
  if (data?.disabled) {
    return (
      <div className="space-y-6">
        <Header variant={variant} unreadCount={null} />
        <EmptyState
          icon={Settings}
          title="Alerts is turned off"
          description="Alerts is disabled in your settings: trend evaluation, digest emails, and Discord pings are all paused. Turn it back on to resume."
          action={{ label: "Go to Settings", href: "/settings" }}
        />
      </div>
    );
  }

  const alerts = data?.alerts ?? [];
  const total = data?.total ?? 0;
  // total <= COLLAPSED_LIMIT: nothing to collapse, so behave exactly like
  // the expanded state (no button, pagination shown as before).
  const showFullList = isExpanded || total <= COLLAPSED_LIMIT;
  const visibleAlerts = showFullList
    ? alerts
    : alerts.slice(0, COLLAPSED_LIMIT);
  const wins = visibleAlerts.filter((a) => a.group === "WINS");
  const attention = visibleAlerts.filter((a) => a.group === "NEEDS_ATTENTION");
  const hasActiveFilters =
    filters.status !== DEFAULT_ALERTS_FILTERS.status ||
    filters.group !== DEFAULT_ALERTS_FILTERS.group ||
    filters.creatorId !== DEFAULT_ALERTS_FILTERS.creatorId;
  // "No alerts yet" is reserved for a genuinely empty org view — an empty
  // page with active filters (or with matching rows still counted in total,
  // e.g. mid-refill after dismissing the page's last card) gets the
  // narrower no-matches state instead.
  const isTrulyEmpty =
    alerts.length === 0 && !hasActiveFilters && (data?.total ?? 0) === 0;

  return (
    <div className="space-y-6">
      <Header variant={variant} unreadCount={data?.unreadCount ?? 0} />

      <AlertsFilterBar
        filters={filters}
        creators={creatorOptions}
        onChange={onFiltersChange}
      />

      {alerts.length === 0 ? (
        isTrulyEmpty ? (
          <EmptyState
            icon={Zap}
            title="No alerts yet"
            description="Your creators' performance is looking solid. We'll notify you here when trends shift or opportunities emerge."
            action={{ label: "Back to Dashboard", href: dashboardHref }}
          />
        ) : (
          <>
            <EmptyState
              icon={Zap}
              title="No alerts match these filters"
              description="Try widening the read-status, group, or creator filters."
            />
            {hasActiveFilters && (
              // Outside the display panel: EmptyState's one action slot is a
              // link, and this is a state reset, not a navigation.
              <div className="flex justify-center">
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => onFiltersChange({ ...DEFAULT_ALERTS_FILTERS })}
                >
                  Clear filters
                </Button>
              </div>
            )}
          </>
        )
      ) : (
        <>
          {wins.length > 0 && (
            <AlertGroup
              heading="Wins"
              accentClass="text-[var(--color-success)]"
              alerts={wins}
              variant={variant}
              onMarkRead={markRead}
              onDismiss={dismiss}
              discordConnected={discordConnected}
              discordChannels={discordChannels}
              onPing={pingDiscord}
            />
          )}
          {attention.length > 0 && (
            <AlertGroup
              heading="Needs Attention"
              accentClass="text-[var(--color-warning)]"
              alerts={attention}
              variant={variant}
              onMarkRead={markRead}
              onDismiss={dismiss}
              discordConnected={discordConnected}
              discordChannels={discordChannels}
              onPing={pingDiscord}
            />
          )}
          {showFullList ? (
            <AlertsPagination
              page={data?.page ?? page}
              limit={data?.limit ?? PAGE_SIZE}
              total={total}
              onPageChange={setPage}
            />
          ) : (
            <div className="flex justify-center">
              <Button
                variant="secondary"
                size="sm"
                onClick={() => setIsExpanded(true)}
              >
                Show all {total} alerts
              </Button>
            </div>
          )}
        </>
      )}

      {/* Discord connection + alert routing (moved here from Settings). */}
      <AlertsDiscordCard variant={variant} />
    </div>
  );
}

function Header({
  variant,
  unreadCount,
}: {
  variant: AlertsVariant;
  unreadCount: number | null;
}) {
  return (
    <div>
      {/* The eyebrow sits ABOVE PageHeader — same call the primitive makes for
          back-links: not common enough across pages to be a prop. */}
      <p className="mb-1.5 text-[11px] font-semibold uppercase tracking-[0.14em] text-[var(--link)]">
        {variant === "brand" ? "Brand analytics" : "Community analytics"}
      </p>
      <PageHeader
        title={
          <span className="flex items-center gap-3">
            Alerts
            {unreadCount !== null && unreadCount > 0 && (
              // Tag, not a filled pill: 1px current-colour border, 2px radius,
              // tabular figures (visual spec § Status). Day #BE123C 6.02:1 /
              // Night #F26D7E 6.89:1 on their grounds.
              <span className="nums inline-flex items-center rounded-sm border border-current px-1.5 py-0.5 text-micro text-[var(--color-danger)]">
                {unreadCount > 99 ? "99+" : unreadCount}
              </span>
            )}
          </span>
        }
        description="Creator trend shifts from the nightly evaluation: wins worth amplifying and declines worth a check-in."
      />
    </div>
  );
}

function AlertGroup({
  heading,
  accentClass,
  alerts,
  variant,
  onMarkRead,
  onDismiss,
  discordConnected,
  discordChannels,
  onPing,
}: {
  heading: string;
  accentClass: string;
  alerts: OrgTrendAlertDTO[];
  variant: AlertsVariant;
  onMarkRead: (id: string) => void;
  onDismiss: (id: string) => void;
  discordConnected: boolean;
  discordChannels: readonly AvailableChannel[];
  onPing: (id: string, channelId: string) => Promise<void>;
}) {
  return (
    <section aria-label={heading}>
      <h2 className={`mb-3 text-[11px] font-semibold uppercase tracking-[0.14em] ${accentClass}`}>
        {heading}
        <span className="nums ml-2 text-themed-dim">{alerts.length}</span>
      </h2>
      <div className="space-y-3">
        {alerts.map((a, i) => (
          <motion.div
            key={a.id}
            initial={{ opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.25, ease: "easeOut", delay: i * 0.04 }}
          >
            <AlertCard
              alert={a}
              variant={variant}
              onMarkRead={onMarkRead}
              onDismiss={onDismiss}
              discordConnected={discordConnected}
              discordChannels={discordChannels}
              onPing={onPing}
            />
          </motion.div>
        ))}
      </div>
    </section>
  );
}
