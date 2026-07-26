/**
 * Per-creator-per-cycle payout status, derived from the matching Payment row
 * (joined on payCycleId + creatorId) and that Payment's PaymentTransaction.
 * Shared by GET /api/brand/pay-cycles (the cycle list's entry enrichment +
 * totalOwed) and the payments-page creator roster (GET
 * /api/brand/pay-cycles/[id]/roster) so the two surfaces can never disagree on
 * what "paid" means.
 *
 * "PAID" means money has actually left (SENT or CONFIRMED **and** the provider
 * transfer was funded) — those entries are NOT counted in a cycle's "total
 * owed". Everything else is still owed.
 *
 * ── Why Payment.status alone is not enough ──────────────────────────────────
 * Two Wise paths DELIBERATELY leave a row `SENT` with **no money moved**, because
 * a transfer exists at Wise and guessing FAILED could cause a double-send:
 *
 *   - `haltedBeforeFund` — the `wiseAllSendsEnabled` emergency stop flipped OFF
 *     between transfer-create and fund, so funding was skipped on purpose.
 *   - `fundingOutcome === "AMBIGUOUS"` — a network error/timeout/5xx after create
 *     left us unable to confirm whether Wise moved the money.
 *
 * Both are recorded on the row's PaymentTransaction as an explicit
 * "created but funding NOT confirmed" `providerStatus`. Reading ONLY
 * Payment.status showed the brand a green "Paid" badge and silently REMOVED the
 * amount from what they are owed, for money that provably never moved. These
 * rows are surfaced as `PROCESSING` instead and stay in `totalOwed` until
 * settlement is confirmed.
 *
 * Note the deliberately NARROW deny-list below: `"CREATED"` is NOT on it. The
 * escrow disbursement lane (lib/escrow/disburse.ts) writes `"CREATED"` as its
 * TERMINAL success marker for Connect/Wise/PayPal sends, so demoting `"CREATED"`
 * would strip "Paid" from genuinely-sent escrow payouts. Only the two explicit
 * unfunded markers demote, and an absent/unknown providerStatus never does —
 * a normal successful send behaves exactly as it did before.
 */
export type PayoutStatus =
  | "PAID"
  | "PROCESSING"
  | "PENDING"
  | "APPROVED"
  | "FAILED"
  | "UNPAID";

/**
 * The marker for "we asked the provider to move the money and never got a
 * decisive answer". Exported so the writers spell it exactly once rather than
 * repeating a string literal a typo could silently break.
 *
 * Written by:
 *   - the Wise lanes' AMBIGUOUS branch (lib/payout/wise-batch.ts + both manual
 *     Pay-Now routes), and
 *   - every PayPal lane's INDETERMINATE/DUPLICATE send outcome
 *     (lib/payout/paypal-send-outcome.ts) — the escrow disbursement router and
 *     the manual + maturity PayPal routes.
 */
export const FUNDING_INDETERMINATE = "FUNDING_INDETERMINATE";

/**
 * PaymentTransaction.providerStatus values that mean "the provider transfer was
 * CREATED but its funding was never confirmed". Money may or may not have moved,
 * so the row is neither PAID nor FAILED — it is reconciling.
 *
 * Written by:
 *   - `HALTED_BEFORE_FUND`     — lib/payout/wise-batch.ts + the manual Pay-Now route
 *   - `FUNDING_INDETERMINATE`  — both Wise lanes' AMBIGUOUS branch, and every
 *                                PayPal lane's indeterminate send outcome
 */
const UNFUNDED_PROVIDER_STATUSES: ReadonlySet<string> = new Set([
  "HALTED_BEFORE_FUND",
  FUNDING_INDETERMINATE,
]);

/**
 * True when the row's provider transaction says the transfer was created but its
 * funding was NEVER confirmed. Unknown/absent values return false (fail-open):
 * legacy rows and every non-Wise rail keep their existing meaning.
 */
export function isUnfundedProviderStatus(
  providerStatus?: string | null,
): boolean {
  return providerStatus != null && UNFUNDED_PROVIDER_STATUSES.has(providerStatus);
}

/**
 * A payout counts as settled (not owed) once it is SENT or CONFIRMED **and** its
 * provider transfer was actually funded. `providerStatus` is the row's
 * PaymentTransaction.providerStatus; omitting it preserves the legacy
 * status-only behaviour.
 */
export function isSettled(
  status: string,
  providerStatus?: string | null,
): boolean {
  if (status !== "SENT" && status !== "CONFIRMED") return false;
  return !isUnfundedProviderStatus(providerStatus);
}

/**
 * Map a raw Payment.status (+ its PaymentTransaction.providerStatus) to the
 * creator-facing payout status.
 *
 * A SENT/CONFIRMED row whose transfer was never funded maps to `PROCESSING`, not
 * `PAID` — an honest intermediate state that keeps the amount in `totalOwed`.
 */
export function toPayoutStatus(
  paymentStatus: string | undefined,
  providerStatus?: string | null,
): PayoutStatus {
  if (!paymentStatus) return "UNPAID";
  if (isSettled(paymentStatus, providerStatus)) return "PAID";
  // SENT/CONFIRMED but the transfer's funding was never confirmed — reconciling.
  if (paymentStatus === "SENT" || paymentStatus === "CONFIRMED") {
    return "PROCESSING";
  }
  if (paymentStatus === "PENDING") return "PENDING";
  if (paymentStatus === "APPROVED") return "APPROVED";
  if (paymentStatus === "FAILED") return "FAILED";
  return "UNPAID";
}
