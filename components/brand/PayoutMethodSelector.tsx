"use client";

/**
 * PayoutMethodSelector — the "Payout method" card on the brand payments page.
 * Chooses how a brand's pay cycles pay creators at close (Stripe bank auto-debit
 * vs. Wise batch payout from the brand's own balance), and — critically — keeps
 * every piece of copy TRUTHFUL for the post-launch world:
 *
 *   - Wise is LAUNCHED. There is no "coming soon" state. An unconnected brand is
 *     one connect step away, so the Wise chip is ACTIONABLE ("· Connect Wise
 *     first") and deep-links to the connect card (`onConnectWise`) instead of
 *     being greyed out with pre-launch copy.
 *   - connected + gate ON  → the Wise chip is selectable normally.
 *   - connected + gate OFF → the amber "temporarily disabled" branch explains the
 *     admin kill switch (a real, transient state).
 *   - selected WISE but not connected → the amber branch points at the connect
 *     card above (no "not live yet" language).
 *
 * Extracted from app/brand/payments/page.tsx so the copy is unit-testable at the
 * section level (the page itself is ~2.8k lines of network-driven state).
 */

import { DollarSign } from "lucide-react";
import { GlassCard } from "@/components/ui/GlassCard";

export interface PayoutMethodSelectorProps {
  /** The brand's currently-saved payout rail. */
  payoutMethod: "STRIPE_CONNECT" | "WISE";
  /** A CONNECTED Wise integration exists (the Wise rail prerequisite). */
  hasConnectedWise: boolean;
  /** A usable ACTIVE Stripe Connect funding source exists (the Stripe prerequisite). */
  hasActiveConnectFunding: boolean;
  /** Admin master switch for the Wise batch rail (kill switch). */
  wisePayoutsEnabled: boolean;
  /** Admin master switch for the Stripe Connect rail (kill switch). */
  stripeConnectEnabled: boolean;
  /** A save (PATCH /api/brand/payout-method) is in flight. */
  saving: boolean;
  /** Inline error from the last failed save (empty string = none). */
  error: string;
  /** Persist a new rail. */
  onSelect: (method: "STRIPE_CONNECT" | "WISE") => void;
  /** Reveal + scroll to the Wise connect card (fires from the unconnected Wise chip). */
  onConnectWise: () => void;
}

const CHIP_BASE = "text-xs px-3 py-1.5 rounded-lg border transition-colors";

function chipClass(selected: boolean, disabled: boolean): string {
  if (selected) {
    return `${CHIP_BASE} border-[color-mix(in_srgb,var(--color-success)_30%,transparent)] bg-[color-mix(in_srgb,var(--color-success)_12%,transparent)] text-[var(--color-success)] font-medium`;
  }
  if (disabled) {
    return `${CHIP_BASE} border-themed text-themed-dim opacity-50 cursor-not-allowed`;
  }
  return `${CHIP_BASE} border-themed text-themed-muted hover:text-themed`;
}

export function PayoutMethodSelector({
  payoutMethod,
  hasConnectedWise,
  hasActiveConnectFunding,
  wisePayoutsEnabled,
  stripeConnectEnabled,
  saving,
  error,
  onSelect,
  onConnectWise,
}: PayoutMethodSelectorProps) {
  const stripeSelected = payoutMethod === "STRIPE_CONNECT";
  const wiseSelected = payoutMethod === "WISE";

  // Stripe chip: greyed until a usable funding source exists (unchanged) — its
  // connect UI (ConnectBankCard) is already reachable for every Stripe brand.
  const stripeDisabled = saving || (!hasActiveConnectFunding && !stripeSelected);

  // Wise chip: an unconnected brand that is NOT already on Wise is one connect
  // step away — the chip stays actionable and deep-links to the connect card
  // instead of dead-ending on a greyed "coming soon" (the circular trap). Every
  // Wise-chip click is a safe action now (connect-first scroll, select, or a
  // no-op re-select), so it is only hard-disabled while a save is in flight.
  const wiseConnectFirst = !hasConnectedWise && !wiseSelected;
  const wiseDisabled = saving;

  return (
    <GlassCard>
      <div className="flex items-start gap-2.5 mb-4 pb-4 border-b border-themed">
        <DollarSign className="h-5 w-5 text-[var(--color-success)]" />
        <h2 className="text-base font-semibold text-themed">Payout method</h2>
      </div>
      <p className="text-xs text-themed-dim mb-3">
        How your pay cycles pay creators when you close them. Stripe auto-debits
        your connected bank and covers the payout fees; Wise pays creators from
        your own Wise balance (Wise&apos;s transfer fees, if any, are deducted
        from each transfer).
      </p>
      {error && (
        <div className="mb-3 rounded-xl border border-[color-mix(in_srgb,var(--color-danger)_30%,transparent)] bg-[color-mix(in_srgb,var(--color-danger)_12%,transparent)] px-3 py-2 text-xs text-[var(--color-danger)]">
          {error}
        </div>
      )}
      {/* Codex F1: warn when the SELECTED rail can't actually auto-pay right now —
          its prerequisite is unmet OR its admin kill switch is off. A close would
          silently fall to manual payout, so say so on the card. */}
      {wiseSelected && (!hasConnectedWise || !wisePayoutsEnabled) && (
        <div className="mb-3 rounded-xl border border-[color-mix(in_srgb,var(--color-warning)_30%,transparent)] bg-[color-mix(in_srgb,var(--color-warning)_12%,transparent)] px-3 py-2 text-xs text-[var(--color-warning)]">
          {!hasConnectedWise
            ? "Connect your Wise account above to enable batch payouts. Until then, closing a cycle will leave payments for manual payout."
            : "Wise payouts are temporarily disabled. Closing a cycle will leave payments for manual payout until they're re-enabled."}
        </div>
      )}
      {stripeSelected && (!hasActiveConnectFunding || !stripeConnectEnabled) && (
        <div className="mb-3 rounded-xl border border-[color-mix(in_srgb,var(--color-warning)_30%,transparent)] bg-[color-mix(in_srgb,var(--color-warning)_12%,transparent)] px-3 py-2 text-xs text-[var(--color-warning)]">
          {!hasActiveConnectFunding
            ? "Stripe is your selected payout method, but you have no active bank funding source. Closing a cycle will leave payments for manual payout until you connect a bank."
            : "Stripe auto-debit is temporarily disabled. Closing a cycle will leave payments for manual payout until it's re-enabled."}
        </div>
      )}
      <div
        className="flex flex-wrap gap-2"
        role="group"
        aria-label="Payout method"
      >
        <button
          type="button"
          disabled={stripeDisabled}
          onClick={() => onSelect("STRIPE_CONNECT")}
          aria-pressed={stripeSelected}
          className={chipClass(stripeSelected, stripeDisabled)}
        >
          Stripe (bank auto-debit)
        </button>
        <button
          type="button"
          disabled={wiseDisabled}
          onClick={() => (wiseConnectFirst ? onConnectWise() : onSelect("WISE"))}
          aria-pressed={wiseSelected}
          className={chipClass(wiseSelected, wiseDisabled)}
        >
          Wise (batch payout)
          {wiseConnectFirst && (
            <span className="ml-1 text-themed-dim">· Connect Wise first</span>
          )}
        </button>
      </div>
      {/* Prerequisite CTAs — deep-link to the setup flows in the funding card above. */}
      {!hasConnectedWise && !wiseSelected && (
        <p className="mt-2 text-xs text-themed-dim">
          Pay creators from your own Wise balance —{" "}
          <button
            type="button"
            onClick={onConnectWise}
            className="underline underline-offset-2 hover:text-themed"
          >
            connect Wise
          </button>{" "}
          to enable.
        </p>
      )}
      {!hasActiveConnectFunding && !stripeSelected && (
        <p className="mt-2 text-xs text-themed-dim">
          Connect a bank in the card above to auto-debit via Stripe.
        </p>
      )}
    </GlassCard>
  );
}
