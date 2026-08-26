"use client";

/**
 * U6 fast-follow (H12) — the second-approver queue. Shared between the
 * all-brands overview page (every PENDING proposal, cross-brand) and the
 * per-brand drill-in (this brand's PENDING proposals only, `showBrand=false`
 * since the page header already names the brand).
 *
 * Approve/reject buttons are disabled for the proposer (client-side UX only
 * — the actual enforcement is server-side in `lib/escrow/proposal.ts`, this
 * is just so a proposer doesn't click a button that's guaranteed to 403).
 */
import { useState } from "react";
import { useSession } from "next-auth/react";
import { Check, X, Clock, Snowflake } from "lucide-react";
import { readAdminApiResponse, describeAdminApiError } from "@/lib/admin/api-fetch";
import { formatUsd, formatAge } from "./format";

export interface ProposalRow {
  id: string;
  brandId: string;
  brandName?: string;
  action: "ADJUSTMENT" | "UNFREEZE";
  amountCents: number;
  reason: string;
  proposedByUserId: string;
  proposedByName?: string;
  createdAt: string;
  expired: boolean;
}

interface Props {
  proposals: ProposalRow[];
  onResolved: () => void;
  /** Show the brand name column — false on the drill-in page, where the
   * brand is implied by the page itself. */
  showBrand?: boolean;
  emptyLabel?: string;
}

export function ProposalQueue({
  proposals,
  onResolved,
  showBrand = true,
  emptyLabel = "No pending proposals.",
}: Props) {
  const { data: session } = useSession();
  const currentUserId = (session?.user as { id?: string } | undefined)?.id;

  const [actingId, setActingId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const resolve = async (proposalId: string, action: "approve" | "reject") => {
    setActingId(proposalId);
    setError(null);
    try {
      const res = await fetch(`/api/admin/escrow/proposals/${proposalId}/${action}`, {
        method: "POST",
      });
      await readAdminApiResponse(res);
      onResolved();
    } catch (err) {
      setError(describeAdminApiError(err));
    } finally {
      setActingId(null);
    }
  };

  if (proposals.length === 0) {
    return (
      <div className="rounded-xl border border-themed p-4 text-sm text-themed-dim">
        {emptyLabel}
      </div>
    );
  }

  return (
    <div className="space-y-2">
      {error && (
        <div className="rounded-lg border border-[color-mix(in_srgb,var(--color-danger)_30%,transparent)] bg-[color-mix(in_srgb,var(--color-danger)_12%,transparent)] p-2 text-sm text-[var(--color-danger)]">
          {error}
        </div>
      )}
      {proposals.map((p) => {
        const isProposer = currentUserId != null && p.proposedByUserId === currentUserId;
        const disabled = actingId === p.id || isProposer;
        return (
          <div
            key={p.id}
            data-testid="proposal-row"
            className={`rounded-xl border p-3 ${
              p.expired
                ? "border-themed/50 opacity-60"
                : "border-[color-mix(in_srgb,var(--color-warning)_30%,transparent)] bg-[color-mix(in_srgb,var(--color-warning)_12%,transparent)]"
            }`}
          >
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2 text-sm">
                  {showBrand && p.brandName && (
                    <span className="font-semibold text-themed">{p.brandName}</span>
                  )}
                  {p.action === "UNFREEZE" ? (
                    <span className="flex items-center gap-1 rounded-full bg-[var(--surface-secondary)] px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide text-themed-muted">
                      <Snowflake className="h-3 w-3" />
                      Unfreeze
                    </span>
                  ) : (
                    <span
                      className={`font-bold tabular-nums ${
                        p.amountCents >= 0
                          ? "text-[var(--color-success)]"
                          : "text-[var(--color-danger)]"
                      }`}
                    >
                      {p.amountCents >= 0 ? "+" : ""}
                      {formatUsd(p.amountCents)}
                    </span>
                  )}
                  {p.expired && (
                    <span className="rounded-full bg-[color-mix(in_srgb,var(--color-danger)_12%,transparent)] px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide text-[var(--color-danger)]">
                      Expired
                    </span>
                  )}
                </div>
                <p className="mt-1 text-xs text-themed-muted">{p.reason}</p>
                <p className="mt-1 flex items-center gap-1 text-xs text-themed-dim">
                  <Clock className="h-3 w-3" />
                  Proposed by {p.proposedByName ?? p.proposedByUserId} · {formatAge(p.createdAt)} ago
                </p>
              </div>
              <div className="flex shrink-0 gap-1.5">
                <button
                  type="button"
                  disabled={disabled}
                  onClick={() => resolve(p.id, "approve")}
                  title={
                    isProposer
                      ? "You proposed this. A different admin must approve it"
                      : "Approve"
                  }
                  className="flex items-center gap-1 rounded-lg bg-[var(--success-fill)] px-2.5 py-1.5 text-xs font-semibold text-[var(--success-fill-label)] disabled:cursor-not-allowed disabled:opacity-40"
                >
                  <Check className="h-3.5 w-3.5" />
                  Approve
                </button>
                <button
                  type="button"
                  disabled={disabled}
                  onClick={() => resolve(p.id, "reject")}
                  title={
                    isProposer ? "You proposed this. A different admin must reject it" : "Reject"
                  }
                  className="flex items-center gap-1 rounded-lg border border-themed px-2.5 py-1.5 text-xs font-semibold text-themed-muted disabled:cursor-not-allowed disabled:opacity-40"
                >
                  <X className="h-3.5 w-3.5" />
                  Reject
                </button>
              </div>
            </div>
          </div>
        );
      })}
    </div>
  );
}
