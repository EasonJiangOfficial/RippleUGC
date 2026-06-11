/**
 * Per-creator-per-cycle payout status, derived from the matching Payment row
 * (joined on payCycleId + creatorId). Shared by GET /api/brand/pay-cycles
 * (the cycle list's entry enrichment + totalOwed) and the payments-page
 * creator roster (GET /api/brand/pay-cycles/[id]/roster) so the two surfaces
 * can never disagree on what "paid" means.
 *
 * "PAID" means money has actually left (SENT or CONFIRMED) — those entries
 * are NOT counted in a cycle's "total owed". Everything else is still owed.
 */
export type PayoutStatus = "PAID" | "PENDING" | "APPROVED" | "FAILED" | "UNPAID";

/** A payout counts as settled (not owed) once it is SENT or CONFIRMED. */
export function isSettled(status: string): boolean {
  return status === "SENT" || status === "CONFIRMED";
}

/** Map a raw Payment.status to the creator-facing payout status. */
export function toPayoutStatus(
  paymentStatus: string | undefined,
): PayoutStatus {
  if (!paymentStatus) return "UNPAID";
  if (isSettled(paymentStatus)) return "PAID";
  if (paymentStatus === "PENDING") return "PENDING";
  if (paymentStatus === "APPROVED") return "APPROVED";
  if (paymentStatus === "FAILED") return "FAILED";
  return "UNPAID";
}
