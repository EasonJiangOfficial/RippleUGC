"use client";

/**
 * BrandFundingSection — chooses the brand's payments-page funding card based on
 * the STRIPE_CONNECT_ENABLED flag, which is server-only and surfaced to the
 * client purely through the funding-source endpoint's 404.
 *
 *   - flag OFF (GET /api/stripe/connect/funding-source → 404): render the
 *     existing greyed-out Wise/PayPal PaymentIntegrationsCard exactly as before
 *     (zero visible change).
 *   - flag ON (200): render the real Stripe Connect ConnectBankCard (ACH bank
 *     connect + mandate), and DON'T show the greyed card.
 *
 * The decision is made by probing the same endpoint ConnectBankCard uses, so
 * the two can never disagree. While probing we render the greyed card (the
 * safe default) to avoid a flash of the new surface before we know.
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
}

export function BrandFundingSection({
  onFundingChanged,
}: BrandFundingSectionProps = {}) {
  // null = probing; true = Connect live; false = flag off (legacy card).
  const [connectEnabled, setConnectEnabled] = useState<boolean | null>(null);

  useEffect(() => {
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
  }, []);

  if (connectEnabled === true)
    return <ConnectBankCard onFundingChanged={onFundingChanged} />;
  return <PaymentIntegrationsCard />;
}
