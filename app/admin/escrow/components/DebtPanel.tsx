"use client";
import { RippleLoader } from "@/components/shadcn/ripple-loader";

/**
 * U6 fast-follow (H12, step 4) — surfaces a brand's OPEN `EscrowBrandDebt`
 * rows (a post-payout clawback the account couldn't fully absorb; see
 * lib/escrow/debt.ts) with a repay action. Posts to
 * POST /api/admin/escrow/[brandId]/debt/repay, which calls
 * `repayBrandDebtInTx` directly — single-admin, NOT the adjustment-proposal
 * path (see that route's doc comment for why).
 */
import { useState } from "react";
import { AlertOctagon } from "lucide-react";
import { readAdminApiResponse, describeAdminApiError } from "@/lib/admin/api-fetch";
import { formatUsd, formatDateTime } from "./format";

export interface OpenDebtRow {
  id: string;
  amountCents: number;
  repaidCents: number;
  reason: string | null;
  createdAt: string;
}

interface Props {
  brandId: string;
  debts: OpenDebtRow[];
  onRepaid: () => void;
}

export function DebtPanel({ brandId, debts, onRepaid }: Props) {
  const [openDebtId, setOpenDebtId] = useState<string | null>(null);
  const [dollars, setDollars] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (debts.length === 0) return null;

  const submit = async (debtId: string) => {
    const n = Number(dollars);
    if (!Number.isFinite(n) || n <= 0) {
      setError("Enter a positive dollar amount.");
      return;
    }
    const amountCents = Math.round(n * 100);
    setSubmitting(true);
    setError(null);
    try {
      const res = await fetch(`/api/admin/escrow/${brandId}/debt/repay`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ debtId, amountCents }),
      });
      await readAdminApiResponse(res);
      setOpenDebtId(null);
      setDollars("");
      onRepaid();
    } catch (err) {
      setError(describeAdminApiError(err));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <section className="mb-8">
      <h2 className="mb-2 flex items-center gap-1.5 text-caption uppercase tracking-wide text-[var(--color-danger)]">
        <AlertOctagon className="h-4 w-4" />
        Outstanding brand debt
      </h2>
      <div className="space-y-2">
        {debts.map((d) => {
          const outstanding = d.amountCents;
          const isOpen = openDebtId === d.id;
          return (
            <div
              key={d.id}
              className="rounded-xl border border-[color-mix(in_srgb,var(--color-danger)_30%,transparent)] bg-[color-mix(in_srgb,var(--color-danger)_12%,transparent)] p-3"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <p className="text-sm font-semibold text-themed">
                    {formatUsd(outstanding)} outstanding
                    {d.repaidCents > 0 && (
                      <span className="ml-1 font-normal text-themed-dim">
                        ({formatUsd(d.repaidCents)} already repaid)
                      </span>
                    )}
                  </p>
                  <p className="text-xs text-themed-muted">{d.reason ?? "Post-payout clawback"}</p>
                  <p className="text-xs text-themed-dim">Opened {formatDateTime(d.createdAt)}</p>
                </div>
                {!isOpen && (
                  <button
                    type="button"
                    onClick={() => {
                      setOpenDebtId(d.id);
                      setError(null);
                    }}
                    className="rounded-lg bg-[var(--danger-fill)] px-3 py-1.5 text-xs font-semibold text-[var(--danger-fill-label)]"
                  >
                    Record repayment
                  </button>
                )}
              </div>
              {isOpen && (
                <div className="mt-2 flex flex-wrap items-center gap-2">
                  <div className="flex items-center gap-1">
                    <span className="text-sm text-themed-muted">$</span>
                    <input
                      type="number"
                      min="0.01"
                      step="0.01"
                      value={dollars}
                      onChange={(e) => setDollars(e.target.value)}
                      placeholder={(outstanding / 100).toFixed(2)}
                      className="w-28 rounded-lg border border-themed bg-[var(--input-bg)] px-2 py-1.5 text-sm"
                    />
                  </div>
                  <button
                    type="button"
                    disabled={submitting}
                    onClick={() => void submit(d.id)}
                    className="flex items-center gap-1.5 rounded-lg bg-[var(--danger-fill)] px-3 py-1.5 text-xs font-semibold text-[var(--danger-fill-label)] disabled:opacity-60"
                  >
                    {submitting && <RippleLoader variant="inline" hideLabel color="current" label="Loading" size={14} />}
                    Confirm repayment
                  </button>
                  <button
                    type="button"
                    disabled={submitting}
                    onClick={() => {
                      setOpenDebtId(null);
                      setDollars("");
                      setError(null);
                    }}
                    className="rounded-lg px-3 py-1.5 text-xs font-medium text-themed-muted hover:text-themed disabled:opacity-60"
                  >
                    Cancel
                  </button>
                  {error && <p className="w-full text-xs text-[var(--color-danger)]">{error}</p>}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </section>
  );
}
