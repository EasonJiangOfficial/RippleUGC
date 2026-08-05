"use client";

/**
 * Add Funds modal (spec §4.2): method choice (ACH debit — the cheap default;
 * Card — instant), amount, a LIVE fee preview fetched from
 * POST /api/brand/escrow/deposit/preview, then confirm
 * (POST /api/brand/escrow/deposit). ACH shows a "1-3 business days" note;
 * card shows "available instantly" (spec §3.1 — card credits `availableCents`
 * immediately, ACH only credits `pendingCents` until settlement).
 *
 * The fee math itself is NEVER computed client-side — this modal only
 * displays whatever the server's preview endpoint returns, so it can never
 * drift from the real charged fee (spec: "fee preview matches charged fee").
 *
 * Idempotency (U2 contract, POST /api/brand/escrow/deposit requires a
 * caller-supplied `idempotencyKey`, min 8 chars — see
 * app/api/brand/escrow/deposit/route.ts's `createDepositSchema` /
 * lib/escrow/deposits.ts's `createEscrowDeposit` on the deposits branch): a
 * fresh UUID is minted per deposit ATTEMPT, not per confirm click. It's
 * generated once (lazily) and again every time the modal fully closes (a
 * confirmed success calls `onClose`, and an abandoned close resets the same
 * way) — but NEVER regenerated while the modal stays open after a failed or
 * ambiguous submit (`onConfirm` resolving `false` does not close it), so a
 * double-click or a client-side network retry within one open session
 * resubmits the SAME key and the server dedups it to the same deposit
 * instead of creating a duplicate PaymentIntent.
 */

import { useEffect, useState } from "react";
import { Modal } from "@/components/ui/Modal";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { Landmark, CreditCard, Info } from "lucide-react";
import { cn } from "@/lib/utils";
import {
  formatCents,
  minimumDepositCents,
  type EscrowDepositMethod,
  type EscrowDepositPreview,
} from "@/components/brand/EscrowTypes";

export interface EscrowAddFundsModalProps {
  isOpen: boolean;
  onClose: () => void;
  currency: string;
  /** Highest of $50 or the upcoming cycle's estimate (spec D6). */
  nextCycleEstimateCents?: number;
  onFetchPreview: (
    method: EscrowDepositMethod,
    amountCents: number,
  ) => Promise<EscrowDepositPreview | null>;
  /**
   * `idempotencyKey` is stable across retries of the SAME attempt (see the
   * file-header note) — the caller forwards it verbatim in the deposit
   * create request body.
   */
  onConfirm: (
    method: EscrowDepositMethod,
    amountCents: number,
    idempotencyKey: string,
  ) => Promise<boolean>;
}

const METHODS: {
  value: EscrowDepositMethod;
  label: string;
  icon: typeof Landmark;
  tag: string;
  note: string;
}[] = [
  {
    value: "ACH_DEBIT",
    label: "Bank (ACH)",
    icon: Landmark,
    tag: "Recommended — cheap",
    note: "0.8% fee, capped at $5. Funds available in 1–3 business days.",
  },
  {
    value: "CARD",
    label: "Card",
    icon: CreditCard,
    tag: "Instant",
    note: "Higher fee, but funds are available instantly.",
  },
];

export function EscrowAddFundsModal({
  isOpen,
  onClose,
  currency,
  nextCycleEstimateCents = 0,
  onFetchPreview,
  onConfirm,
}: EscrowAddFundsModalProps) {
  const [method, setMethod] = useState<EscrowDepositMethod>("ACH_DEBIT");
  const [amountInput, setAmountInput] = useState("");
  const [preview, setPreview] = useState<EscrowDepositPreview | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // One idempotency key per deposit ATTEMPT — see the file-header note.
  const [idempotencyKey, setIdempotencyKey] = useState(() => crypto.randomUUID());

  const minCents = minimumDepositCents(nextCycleEstimateCents);
  const amountCents = Math.round((parseFloat(amountInput) || 0) * 100);
  const amountValid = amountCents >= minCents;

  useEffect(() => {
    if (!isOpen) {
      setMethod("ACH_DEBIT");
      setAmountInput("");
      setPreview(null);
      setError(null);
      setConfirming(false);
      // A confirmed success closes the modal (see handleConfirm) and an
      // abandoned close resets the same way — either way the NEXT open
      // starts a fresh attempt with a fresh key. A failed/ambiguous submit
      // never reaches here (the modal stays open), so the retry path above
      // keeps reusing the SAME key.
      setIdempotencyKey(crypto.randomUUID());
    }
  }, [isOpen]);

  // Live fee preview, debounced — re-fetches whenever the method or a valid
  // amount changes.
  useEffect(() => {
    if (!isOpen || !amountValid) {
      setPreview(null);
      return;
    }
    let cancelled = false;
    setPreviewLoading(true);
    const timer = setTimeout(async () => {
      try {
        const result = await onFetchPreview(method, amountCents);
        if (!cancelled) setPreview(result);
      } finally {
        if (!cancelled) setPreviewLoading(false);
      }
    }, 300);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen, method, amountCents, amountValid]);

  const handleConfirm = async () => {
    if (!amountValid) {
      setError(`Minimum deposit is ${formatCents(minCents, currency)}`);
      return;
    }
    setError(null);
    setConfirming(true);
    try {
      const ok = await onConfirm(method, amountCents, idempotencyKey);
      if (ok) onClose();
    } finally {
      setConfirming(false);
    }
  };

  return (
    <Modal isOpen={isOpen} onClose={onClose} title="Add funds">
      <div className="space-y-5">
        <div>
          <label className="block text-xs font-medium text-themed-muted mb-2">
            Method
          </label>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            {METHODS.map((m) => {
              const Icon = m.icon;
              const selected = method === m.value;
              return (
                <button
                  key={m.value}
                  type="button"
                  onClick={() => setMethod(m.value)}
                  aria-pressed={selected}
                  className={cn(
                    "flex flex-col gap-1.5 rounded-xl border p-4 text-left transition-colors",
                    selected
                      ? "border-[color-mix(in_srgb,var(--color-primary)_60%,transparent)] bg-[color-mix(in_srgb,var(--color-primary)_10%,transparent)]"
                      : "border-themed hover:bg-themed-hover",
                  )}
                >
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-2">
                      <Icon
                        className={cn(
                          "h-4 w-4",
                          selected ? "text-[var(--color-primary)]" : "text-themed-dim",
                        )}
                      />
                      <span className="font-medium text-themed text-sm">
                        {m.label}
                      </span>
                    </div>
                    <span
                      className={cn(
                        "text-[10px] font-semibold uppercase tracking-wide",
                        m.value === "ACH_DEBIT"
                          ? "text-[var(--color-success)]"
                          : "text-[var(--color-primary)]",
                      )}
                    >
                      {m.tag}
                    </span>
                  </div>
                  <p className="text-xs text-themed-dim leading-relaxed">
                    {m.note}
                  </p>
                </button>
              );
            })}
          </div>
        </div>

        <div>
          <label className="block text-xs font-medium text-themed-muted mb-1.5">
            Amount
          </label>
          <Input
            type="number"
            min={minCents / 100}
            step={0.01}
            value={amountInput}
            placeholder="0.00"
            aria-label="Amount in dollars"
            onChange={(e) => setAmountInput(e.target.value)}
          />
          <p className="mt-1.5 text-[11px] text-themed-dim">
            Minimum deposit is {formatCents(minCents, currency)}.
          </p>
        </div>

        {amountValid && (
          <div className="rounded-xl bg-black/5 dark:bg-white/5 p-4 space-y-2">
            {previewLoading || !preview ? (
              <p className="text-sm text-themed-muted">
                {previewLoading ? "Calculating fee…" : "Enter an amount to see the fee."}
              </p>
            ) : (
              <>
                <div className="flex items-center justify-between text-sm">
                  <span className="text-themed-muted">You pay</span>
                  <span className="font-medium text-themed">
                    {formatCents(preview.grossCents, currency)}
                  </span>
                </div>
                <div className="flex items-center justify-between text-sm">
                  <span className="text-themed-muted">Provider fee</span>
                  <span className="text-themed-dim">
                    −{formatCents(preview.feeCents, currency)}
                  </span>
                </div>
                <div className="flex items-center justify-between text-sm pt-2 border-t border-themed">
                  <span className="font-medium text-themed">
                    Credited to balance
                  </span>
                  <span className="font-semibold text-[var(--color-success)]">
                    {formatCents(preview.netCreditedCents, currency)}
                  </span>
                </div>
              </>
            )}
          </div>
        )}

        <div className="flex items-start gap-2 text-xs text-themed-dim">
          <Info className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          <span>
            {method === "ACH_DEBIT"
              ? "Bank transfers take 1–3 business days to settle. Your balance shows the amount as Pending until then."
              : "Card deposits are available in your balance immediately."}
          </span>
        </div>

        {error && <p className="text-xs text-[var(--color-danger)] font-medium">{error}</p>}

        <Button
          className="w-full"
          onClick={handleConfirm}
          isLoading={confirming}
          disabled={!amountValid || previewLoading}
        >
          {method === "ACH_DEBIT" ? "Confirm bank transfer" : "Confirm card payment"}
        </Button>
      </div>
    </Modal>
  );
}
