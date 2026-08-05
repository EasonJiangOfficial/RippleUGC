"use client";

/**
 * Ledger history table (spec §4.2): typed entries with a running balance,
 * cursor-paginated via "Load more" (GET /api/brand/escrow/ledger?cursor=).
 */

import { GlassCard } from "@/components/ui/GlassCard";
import { Badge, type BadgeProps } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Receipt } from "lucide-react";
import { format } from "date-fns";
import {
  ESCROW_ENTRY_TYPE_LABEL,
  formatCents,
  formatSignedCents,
  type EscrowEntryType,
  type EscrowLedgerEntryRow,
} from "@/components/brand/EscrowTypes";

const TYPE_BADGE_VARIANT: Record<EscrowEntryType, BadgeProps["variant"]> = {
  DEPOSIT: "success",
  DEPOSIT_FEE: "glass",
  PAYOUT: "default",
  PAYOUT_FEE: "glass",
  REFUND_TO_BRAND: "warning",
  ADJUSTMENT: "warning",
};

export interface EscrowLedgerTableProps {
  entries: EscrowLedgerEntryRow[];
  currency: string;
  hasMore: boolean;
  loading: boolean;
  loadingMore: boolean;
  onLoadMore: () => void;
  onAddFunds: () => void;
}

export function EscrowLedgerTable({
  entries,
  currency,
  hasMore,
  loading,
  loadingMore,
  onLoadMore,
  onAddFunds,
}: EscrowLedgerTableProps) {
  return (
    <GlassCard className="!p-0 overflow-hidden">
      <div className="flex items-center justify-between px-6 py-4 border-b border-themed">
        <h2 className="text-base font-semibold text-themed">Ledger history</h2>
      </div>

      {loading ? (
        <div className="px-6 py-10 text-center text-sm text-themed-muted">
          Loading ledger…
        </div>
      ) : entries.length === 0 ? (
        <div className="flex flex-col items-center gap-3 px-6 py-12 text-center">
          <div className="rounded-full bg-[color-mix(in_srgb,var(--color-primary)_10%,transparent)] p-3 text-[var(--color-primary)]">
            <Receipt className="h-6 w-6" />
          </div>
          <p className="font-medium text-themed">No activity yet</p>
          <p className="max-w-sm text-sm text-themed-muted">
            Once you add funds, every deposit, payout, and fee will show up
            here with a running balance.
          </p>
          <Button size="sm" onClick={onAddFunds} className="mt-1">
            Add funds
          </Button>
        </div>
      ) : (
        <>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="text-left text-xs font-medium text-themed-dim border-b border-themed">
                  <th className="px-6 py-3 font-medium">Type</th>
                  <th className="px-6 py-3 font-medium">Memo</th>
                  <th className="px-6 py-3 font-medium">Date</th>
                  <th className="px-6 py-3 font-medium text-right">Amount</th>
                  <th className="px-6 py-3 font-medium text-right">Balance after</th>
                </tr>
              </thead>
              <tbody>
                {entries.map((entry) => (
                  <tr
                    key={entry.id}
                    className="border-b border-themed last:border-0 hover:bg-themed-hover transition-colors"
                  >
                    <td className="px-6 py-3">
                      <Badge variant={TYPE_BADGE_VARIANT[entry.type]}>
                        {ESCROW_ENTRY_TYPE_LABEL[entry.type]}
                      </Badge>
                    </td>
                    <td className="px-6 py-3 text-themed-muted max-w-xs truncate">
                      {entry.memo ?? "—"}
                    </td>
                    <td className="px-6 py-3 text-themed-dim whitespace-nowrap">
                      {format(new Date(entry.createdAt), "MMM d, yyyy")}
                    </td>
                    <td
                      className={`px-6 py-3 text-right font-medium whitespace-nowrap ${
                        entry.amountCents > 0
                          ? "text-[var(--color-success)]"
                          : entry.amountCents < 0
                            ? "text-themed"
                            : "text-themed-muted"
                      }`}
                    >
                      {formatSignedCents(entry.amountCents, entry.currency ?? currency)}
                    </td>
                    <td className="px-6 py-3 text-right text-themed-dim whitespace-nowrap">
                      {formatCents(entry.balanceAfterCents, entry.currency ?? currency)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {hasMore && (
            <div className="flex justify-center px-6 py-4 border-t border-themed">
              <Button
                variant="secondary"
                size="sm"
                onClick={onLoadMore}
                isLoading={loadingMore}
              >
                Load more
              </Button>
            </div>
          )}
        </>
      )}
    </GlassCard>
  );
}
