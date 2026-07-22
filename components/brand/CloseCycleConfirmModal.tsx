"use client";

/**
 * WISE-DESIGN-SPEC §4.1 — the close-confirm modal. Its button label, enabled state, and
 * body copy are chosen from the SERVER-RESOLVED route + balanceState (never the brand's
 * chosen rail) via {@link resolveCloseCycleState}, and a payable preview is never silently
 * downgraded to close-only. Extracted from app/brand/payments/page.tsx so the eight-row
 * §4.1 contract is testable in isolation.
 *
 * States covered (spec 4.1):
 *  - LEGACY_MANUAL / zero-eligible / zero-debit → "Close Cycle" (nobody paid now)
 *  - CONNECT positive debit / WISE_BATCH sufficient → "Close and Pay Cycle" (enabled)
 *  - WISE_BATCH insufficient|unknown balance → "Close and Pay Cycle" DISABLED + Refresh
 *  - preview loading / preview error / unresolved route → DISABLED (never auto-pay copy)
 *  - 409 drift → re-preview copy + disabled until a fresh preview arrives
 */
import { useRef } from "react";
import { Lock } from "lucide-react";
import { Modal } from "@/components/ui/Modal";
import { Button } from "@/components/ui/Button";
import { CycleFundsCheck } from "@/components/brand/CycleFundsCheck";
import {
  resolveCloseCycleState,
  manualPayoutRemainderLine,
  type ResolvedPayoutRoute,
  type WiseBalanceState,
} from "@/lib/brand/close-cycle-label";

function formatCurrency(n: number): string {
  if (!Number.isFinite(n)) return "$0.00";
  return n.toLocaleString("en-US", { style: "currency", currency: "USD" });
}

/** The Wise-eligible split + balance observation carried by a WISE_BATCH preview. */
export interface CloseCycleWiseSplit {
  wiseEligibleTotalCents: number;
  eligibleCount: number;
  ineligibleCount: number;
  digest?: string;
  balanceState?: WiseBalanceState;
  /** Observed available USD balance in cents, or null when the probe failed. */
  availableBalanceCents?: number | null;
}

/** The Connect fee breakdown carried by a CONNECT preview (Int cents). */
export interface CloseCycleConnectPreview {
  breakdown: {
    creatorAmountCents: number;
    achFeeCents: number;
    payoutFeesCents: number;
    crossBorderFeesCents: number;
    fxEstimateCents: number;
  } | null;
  totalDebitCents: number;
}

export interface CloseCycleConfirmModalProps {
  isOpen: boolean;
  /** Total owed to creators (dollars) — the header amount. */
  cycleTotalOwed: number | null;
  /** The server-resolved payout route, or null while loading / never previewed. */
  route: ResolvedPayoutRoute | null;
  /** The brand's chosen rail — only used to NAME the lapsed rail in LEGACY_MANUAL copy. */
  chosenPayoutMethod: string;
  wiseSplit: CloseCycleWiseSplit | null;
  connectPreview: CloseCycleConnectPreview | null;
  /** Funding preview still loading. */
  loading: boolean;
  /** A genuine preview failure (5xx/network) — blocks an auto-pay close. */
  previewError: boolean;
  /** Set on a 409 drift close; shows re-preview copy and disables until a fresh preview. */
  driftMessage: string | null;
  /** The close POST for THIS cycle is in flight. */
  closing: boolean;
  onRefreshPreview: () => void;
  onConfirm: () => void | Promise<void>;
  onClose: () => void;
}

export function CloseCycleConfirmModal({
  isOpen,
  cycleTotalOwed,
  route,
  chosenPayoutMethod,
  wiseSplit,
  connectPreview,
  loading,
  previewError,
  driftMessage,
  closing,
  onRefreshPreview,
  onConfirm,
  onClose,
}: CloseCycleConfirmModalProps) {
  // wave-2.5 addendum item 10 / b2: SYNCHRONOUS re-entrancy guard. The confirm button's
  // `disabled` prop is DEFERRED (it only applies on the next render), so two synchronous
  // native clicks both fire before the button visually disables → two close POSTs. This ref
  // blocks the second call immediately, in the same tick.
  const inFlightRef = useRef(false);

  // §4.1: normalize the resolver inputs per route. WISE_BATCH keys on the eligible split;
  // CONNECT has no separate eligible count in the preview, so derive it from the debit (a
  // positive debit ⇒ ≥1 payable creator). LEGACY_MANUAL / null resolve regardless.
  const totalDebitCents =
    route === "WISE_BATCH"
      ? wiseSplit?.wiseEligibleTotalCents ?? 0
      : connectPreview?.totalDebitCents ?? 0;
  const eligibleCount =
    route === "WISE_BATCH"
      ? wiseSplit?.eligibleCount ?? 0
      : totalDebitCents > 0
        ? 1
        : 0;

  const closeState = resolveCloseCycleState({
    route,
    eligibleCount,
    totalDebitCents,
    balanceState: wiseSplit?.balanceState,
    previewError,
  });

  // The CTA is disabled by the resolved state, while the preview loads, and while a 409
  // drift is unresolved (§4.1: "Disabled until fresh preview").
  const disabled = loading || driftMessage !== null || !closeState.enabled;

  const availableUsd =
    wiseSplit?.availableBalanceCents != null
      ? wiseSplit.availableBalanceCents / 100
      : null;
  const requiredUsd = totalDebitCents / 100;
  const lapsedRail =
    chosenPayoutMethod === "WISE" ? "Wise" : "Stripe bank auto-debit";

  const handleConfirm = () => {
    if (inFlightRef.current) return;
    inFlightRef.current = true;
    Promise.resolve(onConfirm()).finally(() => {
      inFlightRef.current = false;
    });
  };

  const key = closeState.bodyCopyKey;
  const paysNow = key === "connectReady" || key === "wiseSufficient";

  return (
    <Modal
      isOpen={isOpen}
      onClose={closing ? () => {} : onClose}
      title="Close pay cycle & pay?"
    >
      <div className="space-y-5">
        <div className="flex gap-3">
          <div className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-amber-500/15 text-amber-500">
            <Lock className="h-5 w-5" />
          </div>
          <p className="text-sm leading-relaxed text-themed-muted">
            {paysNow ? (
              <>
                This closes the cycle and{" "}
                <span className="font-semibold text-themed">
                  pays {formatCurrency(cycleTotalOwed ?? 0)}
                </span>{" "}
                to its creators.{" "}
                {key === "connectReady"
                  ? "Creators on Stripe Connect are debited from your bank via ACH and paid automatically — this can't be undone."
                  : "Eligible creators are paid automatically from your Wise balance — this can't be undone."}
              </>
            ) : (
              <>
                This closes the cycle.{" "}
                <span className="font-semibold text-themed">
                  {formatCurrency(cycleTotalOwed ?? 0)}
                </span>{" "}
                is owed to its creators — review the details below before
                confirming.
              </>
            )}
          </p>
        </div>

        {/* LEGACY_MANUAL: the chosen rail's prerequisites lapsed → this close pays NOBODY. */}
        {key === "legacyManual" && (
          <div className="rounded-xl border border-amber-500/40 bg-amber-500/10 px-4 py-3 text-sm text-amber-700 dark:text-amber-300">
            <p>
              This records each creator&apos;s payment as pending.{" "}
              <span className="font-semibold">No creators will be paid now</span>{" "}
              — pay them manually from their configured method. {lapsedRail} is
              currently unavailable (the integration is disconnected or its payout
              switch is off).
            </p>
          </div>
        )}

        {/* Zero eligible / zero debit on an auto-pay route → nobody is paid now. */}
        {key === "zeroEligible" && (
          <div className="rounded-xl border border-themed px-4 py-3 text-sm text-themed-muted">
            <p>
              No creators are eligible for automatic payout.{" "}
              <span className="font-semibold text-themed">
                Closing records payments as pending
              </span>{" "}
              for manual payout.
            </p>
          </div>
        )}

        {/* WISE_BATCH sufficient: paid from the Wise balance; show total + remainder + balance. */}
        {key === "wiseSufficient" && (
          <div className="rounded-xl border border-themed px-4 py-3 text-sm">
            <p className="text-themed-muted">
              Pay{" "}
              <span className="font-semibold text-themed">
                {eligibleCount} creator{eligibleCount === 1 ? "" : "s"}
              </span>{" "}
              <span className="font-semibold text-themed">
                {formatCurrency(totalDebitCents / 100)}
              </span>{" "}
              from your Wise balance now. Wise&apos;s transfer fees, if any, are
              deducted from each transfer.
            </p>
            {wiseSplit &&
              manualPayoutRemainderLine(wiseSplit.ineligibleCount) && (
                <p className="mt-2 text-[11px] leading-snug text-themed-dim">
                  {manualPayoutRemainderLine(wiseSplit.ineligibleCount)}
                </p>
              )}
            {availableUsd != null && (
              <p className="mt-2 text-[11px] leading-snug text-emerald-600 dark:text-emerald-400">
                Wise available: {formatCurrency(availableUsd)} (sufficient)
              </p>
            )}
          </div>
        )}

        {/* WISE_BATCH insufficient/unknown balance: blocked, with a Refresh-preview action. */}
        {key === "wiseInsufficientOrUnknown" && (
          <div className="rounded-xl border border-amber-500/40 bg-amber-500/10 px-4 py-3 text-sm text-amber-700 dark:text-amber-300">
            <p>
              {wiseSplit?.balanceState === "insufficient" && availableUsd != null
                ? `Your Wise balance is insufficient (${formatCurrency(availableUsd)} available, ${formatCurrency(requiredUsd)} required).`
                : "Your Wise balance is unknown — we couldn't confirm it."}{" "}
              Top up Wise and refresh before paying this cycle.
            </p>
            <button
              type="button"
              onClick={onRefreshPreview}
              disabled={loading}
              className="mt-2 inline-flex items-center gap-1 text-xs font-semibold underline disabled:opacity-50"
            >
              Refresh preview
            </button>
          </div>
        )}

        {/* CONNECT: the brand-borne fee breakdown + ACH total + funds check. */}
        {route === "CONNECT" && (loading || connectPreview !== null) && (
          <div className="rounded-xl border border-themed px-4 py-3 text-sm">
            {connectPreview === null || connectPreview.breakdown === null ? (
              <p className="text-themed-muted">Calculating platform fees…</p>
            ) : (
              <div className="space-y-1.5">
                <div className="flex justify-between text-themed-muted">
                  <span>Creator payouts</span>
                  <span>
                    {formatCurrency(
                      connectPreview.breakdown.creatorAmountCents / 100,
                    )}
                  </span>
                </div>
                <div className="flex justify-between text-themed-muted">
                  <span>Payout fees</span>
                  <span>
                    {formatCurrency(
                      connectPreview.breakdown.payoutFeesCents / 100,
                    )}
                  </span>
                </div>
                <div className="flex justify-between text-themed-muted">
                  <span>Cross-border fees</span>
                  <span>
                    {formatCurrency(
                      connectPreview.breakdown.crossBorderFeesCents / 100,
                    )}
                  </span>
                </div>
                <div className="flex justify-between text-themed-muted">
                  <span>FX (estimate)</span>
                  <span>
                    {formatCurrency(
                      connectPreview.breakdown.fxEstimateCents / 100,
                    )}
                  </span>
                </div>
                <div className="flex justify-between text-themed-muted">
                  <span>ACH debit fee</span>
                  <span>
                    {formatCurrency(connectPreview.breakdown.achFeeCents / 100)}
                  </span>
                </div>
                <div className="mt-1 flex justify-between border-t border-themed pt-1.5 font-semibold text-themed">
                  <span>Total debited from your bank</span>
                  <span>{formatCurrency(connectPreview.totalDebitCents / 100)}</span>
                </div>
                <p className="pt-1 text-[11px] leading-snug text-themed-dim">
                  FX is an estimate — Stripe applies the real rate at payout.
                  Cross-border &amp; FX apply only to creators paid outside the US.
                </p>
              </div>
            )}
          </div>
        )}
        {route === "CONNECT" &&
          connectPreview !== null &&
          connectPreview.breakdown !== null && (
            <CycleFundsCheck
              cycleTotalDollars={connectPreview.totalDebitCents / 100}
            />
          )}

        {/* 409 drift: the cycle changed since preview — re-preview before confirming. */}
        {driftMessage && (
          <div className="rounded-xl border border-amber-500/40 bg-amber-500/10 px-4 py-3 text-sm text-amber-700 dark:text-amber-300">
            <p>{driftMessage}</p>
          </div>
        )}

        {/* A genuine preview failure on an auto-pay route blocks the close with a retry. */}
        {key === "previewError" && !driftMessage && (
          <div className="rounded-xl border border-amber-500/40 bg-amber-500/10 px-4 py-3 text-sm text-amber-700 dark:text-amber-300">
            <p>
              We couldn&apos;t determine the payout route, so closing is paused to
              avoid an unconfirmed debit. Retry the preview.
            </p>
            <button
              type="button"
              onClick={onRefreshPreview}
              disabled={loading}
              className="mt-2 inline-flex items-center gap-1 text-xs font-semibold underline disabled:opacity-50"
            >
              Retry preview
            </button>
          </div>
        )}

        <div className="flex justify-end gap-3">
          <Button
            variant="secondary"
            size="sm"
            onClick={onClose}
            disabled={closing}
          >
            Cancel
          </Button>
          <Button
            variant="primary"
            size="sm"
            onClick={handleConfirm}
            disabled={disabled}
            isLoading={closing}
          >
            <Lock className="w-3.5 h-3.5 mr-1.5" />
            {closeState.label}
          </Button>
        </div>
      </div>
    </Modal>
  );
}
