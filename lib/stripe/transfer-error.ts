/**
 * Codex D1/D6 — classify a `transfers.create` failure as DEFINITELY-not-created vs
 * INDETERMINATE, shared by the pay-cycle transfer job and referral withdrawals.
 *
 * Stripe documents connection/API errors as INDETERMINATE: the request may have been
 * processed even though we never saw the response. A blind requeue / claim-release of
 * an indeterminate transfer is the double-pay path — within Stripe's ~24h idempotency
 * retention a reissue is safe (same key → same transfer), but once the key is pruned a
 * reissue creates a SECOND transfer. So only a POSITIVE Stripe rejection (the API
 * answered "no") is safe to treat as "no transfer exists"; everything else must be held
 * and reconciled against Stripe by transfer_group/metadata before any retry or release.
 *
 * See https://docs.stripe.com/error-handling and
 * https://docs.stripe.com/api/idempotent_requests.
 */
export type TransferCreateErrorClass = "definite_not_created" | "indeterminate";

export function classifyStripeTransferCreateError(
  err: unknown,
): TransferCreateErrorClass {
  const type = (err as { type?: unknown } | null)?.type;
  if (
    type === "StripeInvalidRequestError" ||
    type === "StripeCardError" ||
    type === "StripeAuthenticationError" ||
    type === "StripePermissionError" ||
    type === "StripeRateLimitError"
  ) {
    // Stripe positively rejected (400/401/402/403/429) — the request was never
    // processed, so no transfer exists. Safe to fail/retry with a fresh key.
    return "definite_not_created";
  }
  // StripeConnectionError / StripeAPIError (5xx) / StripeIdempotencyError / timeouts /
  // ANY unknown error: the transfer MAY exist. Hold, never blind-retry or blind-fail.
  return "indeterminate";
}
