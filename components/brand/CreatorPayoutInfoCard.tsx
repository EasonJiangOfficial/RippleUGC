"use client";

/**
 * CreatorPayoutInfoCard — brand-side view of a creator's payout info
 * (redacted: masked emails only, never raw payout destinations).
 *
 * Extracted from app/brand/creators/[id]/page.tsx (file-size cap) — fetches
 * /api/brand/creators/[id]/payout-info, which enforces the brand authz and
 * masking server-side.
 */
import { useEffect, useState } from "react";
import { DollarSign } from "lucide-react";
import { GlassCard } from "@/components/ui/GlassCard";

interface PayoutInfo {
  method: string | null;
  paypalEmailMasked?: string;
  wiseEmailMasked?: string;
  hasPaymentLink?: boolean;
}

/** The old stat strip's money format: dollars and cents. */
function formatPaid(n: number): string {
  return n.toLocaleString("en-US", { style: "currency", currency: "USD" });
}

export function CreatorPayoutInfoCard({
  creatorId,
  totalPaid,
}: {
  creatorId: string;
  /**
   * This brand's SENT + CONFIRMED payments to the creator, from the page's
   * own GET (the figure the pre-2026-10-23 stat strip showed as "Total Paid").
   * Omitted: no total.
   */
  totalPaid?: number;
}) {
  const [info, setInfo] = useState<PayoutInfo | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    fetch(`/api/brand/creators/${creatorId}/payout-info`)
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => setInfo(data))
      .catch(() => setInfo(null))
      .finally(() => setLoading(false));
  }, [creatorId]);

  if (loading) return null;

  return (
    <GlassCard>
      <div className="flex items-start gap-2.5 mb-6 pb-4 border-b border-themed">
        <DollarSign className="h-5 w-5 text-[var(--color-success)]" />
        <h2 className="text-base font-semibold text-themed">Payout Info</h2>
        {totalPaid !== undefined && (
          <p className="ml-auto self-center text-sm text-themed-muted" data-testid="payout-total-paid">
            <span className="nums font-semibold text-themed">{formatPaid(totalPaid)}</span> paid
          </p>
        )}
      </div>
      {info?.method ? (
        <div className="space-y-2">
          <div className="flex items-center gap-2">
            <span className="inline-flex items-center rounded-full bg-[var(--surface-secondary)] px-2.5 py-0.5 text-xs font-medium text-themed">
              {info.method === "PAYPAL" ? "PayPal" : "Wise"}
            </span>
          </div>
          <p className="text-sm text-themed-muted">
            {info.method === "PAYPAL"
              ? info.paypalEmailMasked
              : info.wiseEmailMasked}
          </p>
          {info.method === "WISE" && info.hasPaymentLink && (
            <p className="text-xs text-themed-dim">Wise payment link on file</p>
          )}
        </div>
      ) : (
        <p className="text-sm text-themed-dim">
          Creator hasn&apos;t set up payout info yet.
        </p>
      )}
    </GlassCard>
  );
}
