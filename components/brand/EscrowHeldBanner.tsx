"use client";

/**
 * HELD-cycle banner (spec §3.3/§4.2): a cycle that couldn't close because
 * escrow was short stays open as an ESTIMATE — no money moves, nothing is
 * paid — until the brand tops up. This banner names the shortfall and offers
 * two CTAs: "Add funds" (opens the deposit modal) and "Retry close" (re-runs
 * the close now that the brand may have topped up — idempotent per spec).
 */

import { AlertTriangle, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { formatCents, type EscrowHeldCycle } from "@/components/brand/EscrowTypes";

export interface EscrowHeldBannerProps {
  heldCycles: EscrowHeldCycle[];
  currency: string;
  onAddFunds: () => void;
  onRetry: (payCycleId: string) => void;
  retryingId?: string | null;
}

export function EscrowHeldBanner({
  heldCycles,
  currency,
  onAddFunds,
  onRetry,
  retryingId = null,
}: EscrowHeldBannerProps) {
  if (heldCycles.length === 0) return null;

  const totalShortfall = heldCycles.reduce((sum, c) => sum + c.shortfallCents, 0);

  return (
    <div
      role="alert"
      className="rounded-2xl border border-[color-mix(in_srgb,var(--color-warning)_30%,transparent)] bg-[color-mix(in_srgb,var(--color-warning)_10%,transparent)] px-4 py-4 space-y-3"
    >
      <div className="flex items-start gap-3">
        <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-[var(--color-warning)]" />
        <div className="flex-1 min-w-0">
          <p className="font-semibold text-themed">
            Fund your balance to release payouts — short by{" "}
            {formatCents(totalShortfall, currency)}
          </p>
          <p className="mt-0.5 text-sm text-themed-muted">
            {heldCycles.length === 1
              ? "1 pay cycle is waiting on funds."
              : `${heldCycles.length} pay cycles are waiting on funds.`}{" "}
            Earnings still show as estimates — nothing has been paid or
            charged.
          </p>
        </div>
        <Button size="sm" onClick={onAddFunds} className="shrink-0">
          Add funds
        </Button>
      </div>

      <div className="space-y-2 pl-8">
        {heldCycles.map((cycle) => (
          <div
            key={cycle.payCycleId}
            className="flex items-center justify-between gap-3 rounded-xl bg-black/5 dark:bg-white/5 px-3 py-2 text-sm"
          >
            <div className="min-w-0">
              <p className="font-medium text-themed truncate">
                {cycle.campaignName}
              </p>
              <p className="text-xs text-themed-dim">
                Short {formatCents(cycle.shortfallCents, currency)} · payday{" "}
                {new Date(cycle.periodEnd).toLocaleDateString("en-US", {
                  month: "short",
                  day: "numeric",
                })}
              </p>
            </div>
            <Button
              variant="ghost"
              size="sm"
              onClick={() => onRetry(cycle.payCycleId)}
              isLoading={retryingId === cycle.payCycleId}
              className="shrink-0"
            >
              <RefreshCw className="mr-1.5 h-3.5 w-3.5" />
              Retry close
            </Button>
          </div>
        ))}
      </div>
    </div>
  );
}
