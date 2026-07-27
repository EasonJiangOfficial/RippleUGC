"use client";

/**
 * BrandFundingSection — chooses the brand's payments-page funding card. It respects
 * the brand's CHOSEN payout rail first, then the STRIPE_CONNECT_ENABLED flag (which
 * is server-only and surfaced to the client purely through the funding-source
 * endpoint's 404):
 *
 *   - chosen method WISE: always render the Wise/PayPal PaymentIntegrationsCard so
 *     the brand can connect/manage the Wise integration their payouts run on —
 *     regardless of the Connect flag (Wise is an independent rail). That card now
 *     also carries a Stripe row (owner request 2026-07-23 — a WISE-routed brand had
 *     NO reachable path to the Stripe/bank funding card at all); clicking its
 *     Connect/Manage action calls `onManageStripe`, and `showStripeConnect` reveals
 *     the real ConnectBankCard alongside it — the mirror of the showWiseConnect
 *     reachability fix below, for the opposite direction.
 *   - chosen method STRIPE_CONNECT (or unset): keep the original probe behaviour —
 *     flag ON (200) → the real Stripe ConnectBankCard (ACH bank connect + mandate);
 *     flag OFF (404) / error → the greyed-out legacy PaymentIntegrationsCard.
 *
 * While probing we render the greyed card (the safe default) to avoid a flash of the
 * new surface before we know.
 */

import { useEffect, useState } from "react";
import { PaymentIntegrationsCard } from "@/components/brand/PaymentIntegrationsCard";
import { ConnectBankCard } from "@/components/brand/ConnectBankCard";

interface BrandFundingSectionProps {
  /**
   * Codex D9 — fired after the brand connects or disconnects its ACH bank, so a
   * parent (the payments page) can re-probe the funding source and keep its
   * auto-pay label in sync with the server's fresh routing decision. Passes the
   * new funding status through from ConnectBankCard.
   */
  onFundingChanged?: (status: string) => void;
  /**
   * The brand's chosen payout rail. When WISE, the Wise integrations card is shown
   * regardless of the Connect probe (Wise is an independent rail). Defaults to
   * STRIPE_CONNECT so the pre-existing probe behaviour is unchanged when unset.
   */
  payoutMethod?: "STRIPE_CONNECT" | "WISE";
  /**
   * Reveal the Wise/PayPal integrations card even for a STRIPE_CONNECT brand whose
   * bank card is showing. Fixes the circular trap: a Stripe-selected, Wise-unconnected
   * brand otherwise had NO reachable path to the Wise connect UI (the WISE rail needed
   * a connected integration whose card only rendered once already on WISE). The
   * payments page flips this on when the brand clicks the "Connect Wise first" chip.
   * Default false keeps the standard Stripe funding view uncluttered.
   */
  showWiseConnect?: boolean;
  /**
   * Reveal the real Stripe ConnectBankCard alongside the Wise/PayPal
   * integrations card for a WISE-routed brand — the mirror of
   * `showWiseConnect` for the opposite rail. Fixes the same class of
   * reachability gap: a WISE-selected brand's PaymentIntegrationsCard shows a
   * Stripe row (owner request 2026-07-23), but with this false the card it
   * points at isn't mounted yet. The payments page flips this on when the
   * brand clicks Connect/Manage on that row. Default false keeps the
   * standard Wise funding view uncluttered.
   */
  showStripeConnect?: boolean;
  /**
   * Forwarded to PaymentIntegrationsCard's Stripe row Connect/Manage action.
   * See that component's `onManageStripe` prop doc.
   */
  onManageStripe?: () => void;
}

export function BrandFundingSection({
  onFundingChanged,
  payoutMethod = "STRIPE_CONNECT",
  showWiseConnect = false,
  showStripeConnect = false,
  onManageStripe,
}: BrandFundingSectionProps = {}) {
  // null = probing; true = Connect live; false = flag off (legacy card).
  const [connectEnabled, setConnectEnabled] = useState<boolean | null>(null);

  useEffect(() => {
    // A WISE-routed brand never needs the Connect probe — it always shows the Wise
    // integration card. Skip the fetch entirely.
    if (payoutMethod === "WISE") return;
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch("/api/stripe/connect/funding-source", {
          method: "GET",
        });
        if (cancelled) return;
        // Any OK response means the flag is on. A 404 means the flag is off;
        // any other error (401/403/network) also falls back to the legacy card.
        setConnectEnabled(res.ok);
      } catch {
        if (!cancelled) setConnectEnabled(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [payoutMethod]);

  // WISE brands manage their rail through the Wise/PayPal integrations card.
  if (payoutMethod === "WISE")
    return (
      <>
        <PaymentIntegrationsCard onManageStripe={onManageStripe} />
        {/* Reachability (mirror of the Wise fix below): a WISE-selected brand
            that wants to check/connect Stripe reveals the real ConnectBankCard
            here, so the new Stripe row's Connect/Manage action has a real
            destination instead of pointing at nothing. */}
        {showStripeConnect && (
          <ConnectBankCard onFundingChanged={onFundingChanged} />
        )}
      </>
    );

  if (connectEnabled === true)
    return (
      <>
        <ConnectBankCard onFundingChanged={onFundingChanged} />
        {/* Reachability: a Stripe-selected brand that wants to switch to Wise
            reveals the Wise/PayPal connect card on demand, so the "Connect Wise
            first" chip on the payout selector has a real destination. */}
        {showWiseConnect && <PaymentIntegrationsCard />}
      </>
    );
  return <PaymentIntegrationsCard />;
}
