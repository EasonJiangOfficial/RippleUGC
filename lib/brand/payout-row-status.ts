/**
 * Pure helper for the brand Payments table: whether a payment row's "Pay Now" /
 * retry action should be DISABLED, and why. Extracted from the (client) page so it
 * can be unit-tested without loading the React tree.
 */

/** The minimal Payment shape the retry-gating decision needs. */
export interface PayoutRowStatusInput {
  status: string;
  provider: string | null;
  providerPayoutId: string | null;
}

/**
 * Returns a human reason to DISABLE the row's payout action, or null when it is
 * actionable.
 *
 * Codex G3(d)(F4): a Wise row that FAILED but carries a providerPayoutId reached
 * Wise — a transfer was created (a funding rejection, or a reconciled state). Blindly
 * retrying can't clear/re-fund that created transfer, and the manual route 409s a
 * non-PENDING row anyway, so we DISABLE it and point the brand at support. A FAILED
 * Wise row WITHOUT a providerPayoutId never touched Wise → still safe to retry.
 */
export function payoutRowDisabledReason(p: PayoutRowStatusInput): string | null {
  if (p.status === "CONFIRMED") return "Already confirmed";
  if (p.status === "SENT") return "Payout in flight, check back soon";
  if (p.status === "FAILED") {
    if (p.provider === "WISE" && p.providerPayoutId) {
      return "Payout reached Wise — being reconciled; contact support";
    }
    return null; // allow retry
  }
  return null;
}
