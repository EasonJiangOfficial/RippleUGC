"use client";

/**
 * EscrowPointerCard — Escrow epic (U5 follow-on), RIPPLE-ESCROW-PAYMENTS-
 * SPEC.md. Once a brand is escrow-enabled (`GET /api/brand/escrow` resolves
 * instead of 404ing — the SAME gate `app/brand/balance/page.tsx` checks),
 * they fund a Ripple-held balance instead of connecting PayPal/Wise/Stripe
 * payout rails themselves: creators get paid on THEIR OWN chosen method out
 * of that balance. `PaymentIntegrationsCard` swaps its entire body for this
 * compact pointer in that state — this component intentionally does not
 * reimplement any balance/funding UI, it only points at `/brand/balance`
 * (the real surface, shipped in this same PR).
 *
 * Legacy (non-escrow) brands never see this — `PaymentIntegrationsCard`
 * keeps rendering its existing connect-provider rows unchanged.
 */

import Link from "next/link";
import { ArrowRight, Wallet } from "lucide-react";
import { GlassCard } from "@/components/ui/GlassCard";
import { Button } from "@/components/ui/Button";

export function EscrowPointerCard() {
  return (
    <GlassCard>
      <div className="flex items-start gap-2.5 mb-6 pb-4 border-b border-themed">
        <Wallet className="h-5 w-5 text-violet-500 dark:text-violet-400" />
        <h2 className="text-base font-semibold text-themed">
          Payment Integrations
        </h2>
      </div>

      <p className="text-sm text-themed-muted">
        Creator payouts are handled by Ripple — you don&apos;t need to
        connect any payment accounts. Fund your balance and creators get
        paid on their chosen method.
      </p>

      <Link href="/brand/balance" className="mt-5 inline-block">
        <Button variant="primary" size="sm">
          Go to your balance
          <ArrowRight className="h-3.5 w-3.5 ml-1.5" />
        </Button>
      </Link>
    </GlassCard>
  );
}
