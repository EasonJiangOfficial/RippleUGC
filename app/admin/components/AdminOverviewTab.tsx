"use client";

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import type { AdminStats } from "./AdminUI";
import type { AdminTab } from "@/lib/admin/admin-tabs";

interface AlertCounts {
  info: number;
  warn: number;
  error: number;
  critical: number;
  persistentWarn?: number;
  total: number;
}

interface Props {
  stats: AdminStats | null;
  statsError?: boolean;
  onRetryStats: () => void;
  systemAlertCounts: AlertCounts | null;
  canViewSystemHealth: boolean;
  canViewEditors: boolean;
  canViewPartnerCalls: boolean;
  onSelectTab: (tab: AdminTab) => void;
  renderDetails: () => ReactNode;
  onDetailsOpen?: () => void;
}

type QueueState = { loading: true; error: false; count: null; secondary?: null; truncated?: false }
  | { loading: false; error: true; count: null; secondary?: null; truncated?: false }
  | { loading: false; error: false; count: number | null; secondary?: number | null; truncated?: boolean };

const unknown: QueueState = { loading: true, error: false, count: null };

export default function AdminOverviewTab({
  stats, statsError = false, onRetryStats, systemAlertCounts,
  canViewSystemHealth, canViewEditors, canViewPartnerCalls,
  onSelectTab, renderDetails, onDetailsOpen,
}: Props) {
  const [withdrawals, setWithdrawals] = useState<QueueState>(unknown);
  const [boosted, setBoosted] = useState<QueueState>(unknown);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const requestId = useRef(0);

  const refreshQueues = useCallback(() => {
    const id = ++requestId.current;
    if (canViewEditors) {
      setWithdrawals(unknown);
      void fetch("/api/admin/editor-withdrawals")
        .then(async (response) => {
          if (!response.ok) throw new Error("withdrawals unavailable");
          const data: unknown = await response.json();
          const rows = (data as { requests?: unknown })?.requests;
          if (!Array.isArray(rows)) throw new Error("invalid withdrawal response");
          if (id === requestId.current) setWithdrawals({ loading: false, error: false, count: rows.filter((row) => row?.status === "REQUESTED").length });
        })
        .catch(() => { if (id === requestId.current) setWithdrawals({ loading: false, error: true, count: null }); });
    }
    if (canViewPartnerCalls) {
      setBoosted(unknown);
      void fetch("/api/admin/partner-calls")
        .then(async (response) => {
          if (!response.ok) throw new Error("partner queue unavailable");
          const data: unknown = await response.json();
          const queue = data as { available?: boolean; queue?: unknown; pending?: unknown; truncated?: boolean; pendingTruncated?: boolean };
          if (queue.available === false) {
            if (id === requestId.current) setBoosted({ loading: false, error: false, count: null, secondary: null });
            return;
          }
          if (!Array.isArray(queue.queue) || !Array.isArray(queue.pending)) throw new Error("invalid partner queue response");
          if (id === requestId.current) setBoosted({ loading: false, error: false, count: queue.queue.length, secondary: queue.pending.length, truncated: Boolean(queue.truncated || queue.pendingTruncated) });
        })
        .catch(() => { if (id === requestId.current) setBoosted({ loading: false, error: true, count: null }); });
    }
  }, [canViewEditors, canViewPartnerCalls]);

  useEffect(() => {
    refreshQueues();
    return () => { requestId.current += 1; };
  }, [refreshQueues]);

  const errorCount = systemAlertCounts && Number.isFinite(systemAlertCounts.error) && Number.isFinite(systemAlertCounts.critical)
    ? systemAlertCounts.error + systemAlertCounts.critical : null;
  const totals = [
    ["Users", stats?.users.total, undefined],
    ["Posting users (7d)", stats?.users.active7d, "Unique users who created a post in the last 7 days."],
    ["Organization accounts", stats?.brands.total, "Brand and community accounts."],
    ["Published posts", stats?.posts.published, undefined],
  ] as const;

  const queueRow = (label: string, count: number | null, tab: AdminTab, note?: string) => (
    <button key={label} type="button" onClick={() => onSelectTab(tab)}
      className="flex min-h-11 w-full items-center justify-between gap-3 border-t border-themed px-3 py-2 text-left text-caption text-themed transition-colors hover:bg-[var(--surface-3)] focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-[var(--color-primary)]">
      <span>{count === null ? `${label}: unavailable` : `${count} ${label}${count === 1 ? "" : "s"}`}</span>
      <span className="text-themed-muted">{note ?? "Open queue →"}</span>
    </button>
  );

  return (
    <div className="space-y-6" data-testid="admin-overview">
      <section className="overflow-hidden rounded-xl border border-themed bg-[var(--surface-1)]" aria-labelledby="admin-attention-heading">
        <div className="px-3 py-3">
          <h2 id="admin-attention-heading" className="text-sm font-medium text-themed">Needs Attention</h2>
          <p className="mt-1 text-caption text-themed-muted">Open work across the queues you can access.</p>
        </div>
        {canViewSystemHealth && queueRow("open system error", errorCount, "system-health", errorCount === null ? "Count unavailable · Open queue →" : undefined)}
        {canViewSystemHealth && typeof systemAlertCounts?.persistentWarn === "number" && systemAlertCounts.persistentWarn > 0 &&
          queueRow("persistent system warning", systemAlertCounts.persistentWarn, "system-health")}
        {canViewEditors && (withdrawals.loading
          ? <p className="border-t border-themed px-3 py-3 text-caption text-themed-muted">Loading payout requests…</p>
          : queueRow("payout request", withdrawals.count, "editors", withdrawals.error ? "Retry below or open queue →" : undefined))}
        {canViewPartnerCalls && (boosted.loading
          ? <p className="border-t border-themed px-3 py-3 text-caption text-themed-muted">Loading boosted setup…</p>
          : <>
              {queueRow("boosted setup", boosted.count, "partner-calls", boosted.truncated ? "At least this many · Open queue →" : undefined)}
              {queueRow("boost request", boosted.secondary ?? null, "partner-calls", boosted.truncated ? "At least this many · Open queue →" : undefined)}
            </>)}
        {!canViewSystemHealth && !canViewEditors && !canViewPartnerCalls && <p className="border-t border-themed px-3 py-3 text-caption text-themed-muted">No attention queues are available with your permissions.</p>}
        {(withdrawals.error && canViewEditors || boosted.error && canViewPartnerCalls) &&
          <div className="border-t border-themed px-3 py-2"><button type="button" onClick={refreshQueues} className="min-h-11 text-caption text-[var(--color-primary)] underline underline-offset-2">Retry queue counts</button></div>}
      </section>

      <section aria-label="Business totals">
        <div className="grid grid-cols-2 gap-2 lg:grid-cols-4">
          {totals.map(([label, value, help]) => <div key={label} className="rounded-xl border border-themed bg-[var(--surface-1)] p-3">
            <p className="text-caption text-themed-muted" title={help}>{label}</p>
            <p className="mt-1 text-xl font-medium tabular-nums text-themed">{typeof value === "number" ? value.toLocaleString() : "—"}</p>
          </div>)}
        </div>
        {(statsError || !stats) && <div className="mt-2 flex items-center gap-3 text-caption text-themed-muted">
          <span>{statsError ? stats ? "Last known business totals. Refresh failed." : "Business totals unavailable." : "Loading business totals…"}</span>
          {statsError && <button type="button" onClick={onRetryStats} className="min-h-11 text-[var(--color-primary)] underline underline-offset-2">Retry</button>}
        </div>}
      </section>

      <section>
        <button type="button" aria-expanded={detailsOpen} onClick={() => { if (!detailsOpen) onDetailsOpen?.(); setDetailsOpen((open) => !open); }}
          className="min-h-11 rounded-md border border-themed px-3 py-2 text-caption text-themed hover:bg-[var(--surface-3)]">
          {detailsOpen ? "Hide detailed statistics" : "Show detailed statistics"}
        </button>
        {detailsOpen && <div className="mt-4">{renderDetails()}</div>}
      </section>
    </div>
  );
}
