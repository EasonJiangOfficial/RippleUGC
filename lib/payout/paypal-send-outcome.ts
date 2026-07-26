/**
 * PayPal payout SEND-OUTCOME classification — "did the money leave?"
 *
 * ── Why this exists ─────────────────────────────────────────────────────────
 * Every PayPal caller in this repo used to read a bare `ok: false` as "the batch
 * was never accepted, so money never left", and acted on it: revert the claim,
 * mark the Payment FAILED, and (on the escrow rails) post NO ledger debit —
 * leaving the brand's escrow still counting those cents as available/reservable.
 *
 * That premise is FALSE. A POST that times out, is cut off mid-flight, or comes
 * back 5xx may have been fully accepted by PayPal. The failure mode was:
 *
 *   batch accepted -> our read times out -> retry times out -> `!ok`
 *     -> row marked FAILED, reservation left OPEN, no PAYOUT debit ever posted
 *     -> those cents become spendable AGAIN (a re-credit of money that left)
 *     -> and the creator reads "unpaid" despite having been paid.
 *
 * So a failure has to say WHICH KIND it is. This module is the single place
 * that decides, shared by the direct/platform client (lib/payout/paypal-payouts.ts)
 * and the Partner/OAuth client (lib/payout/paypal-partner.ts) so the two can
 * never drift.
 *
 * The vocabulary deliberately mirrors Wise's `fundingOutcome`
 * (lib/payout/wise-payouts.ts): Wise already models this correctly and its
 * AMBIGUOUS rows land on the SAME brand-facing marker this one does —
 * `FUNDING_INDETERMINATE` (lib/payout-status.ts), which renders PROCESSING and
 * keeps the amount in `totalOwed`. This is not a parallel vocabulary; it is the
 * PayPal rail finally joining the existing one.
 */

/**
 * What we know about the fate of the money after one send attempt.
 *
 *  - `ACCEPTED`      — PayPal answered 2xx with a batch id. Money is moving.
 *  - `REJECTED`      — PayPal answered with a definitive business rejection, or
 *                      we never issued the payout POST at all. The batch was NOT
 *                      accepted; money did NOT move. Safe to revert and retry.
 *  - `INDETERMINATE` — we never got a decisive answer (timeout, connection
 *                      failure, 5xx, or a 2xx we could not read). The money's
 *                      fate is UNKNOWN. Never guess FAILED and never guess PAID.
 *  - `DUPLICATE`     — PayPal refused because this `sender_batch_id` /
 *                      `PayPal-Request-Id` already exists. That is EVIDENCE OF
 *                      SUCCESS: an earlier attempt WAS accepted. Never FAILED.
 */
export type PayPalSendOutcome =
  | "ACCEPTED"
  | "REJECTED"
  | "INDETERMINATE"
  | "DUPLICATE";

/**
 * PayPal refused the batch because `sender_batch_id` / `PayPal-Request-Id`
 * already exists. Phrased as EVIDENCE OF SUCCESS rather than a failure, because
 * that is what it is: PayPal does not process duplicate payouts, so a refusal on
 * these grounds proves an EARLIER attempt was accepted and the money left.
 */
export const PAYPAL_DUPLICATE_BATCH_ERROR =
  "PayPal already has this payout batch — an earlier attempt was accepted, so this send was NOT reissued";

/** The subset of a PayPal error body this module inspects. */
export interface PayPalErrorBody {
  name?: string;
  message?: string;
  details?: Array<{ issue?: string; description?: string }>;
}

/**
 * Markers that mean "PayPal already has this batch".
 *
 * ── Confidence, stated honestly ─────────────────────────────────────────────
 * PayPal's Payouts v1 reference documents the BEHAVIOUR unambiguously — "PayPal
 * does not process duplicate payouts. If you specify a `sender_batch_id` that was
 * used in the last 30 days, the API rejects the request" — but does NOT pin the
 * exact `name`/`issue` token in the error body it returns, and the two plausible
 * spellings (`BATCH_ID_ALREADY_EXISTS` and `SENDER_BATCH_ID_ALREADY_EXISTS`)
 * could not be told apart from the docs.
 *
 * So this matches a FAMILY by case-insensitive substring rather than pinning one
 * literal we cannot verify. `BATCH_ID_ALREADY_EXISTS` is itself a substring of
 * `SENDER_BATCH_ID_ALREADY_EXISTS`, so both spellings hit the same entry.
 *
 * Getting this wrong is not dangerous in either direction, by construction:
 *  - a duplicate we FAIL to recognise inside the retry loop is still sticky-
 *    INDETERMINATE (the attempt that provoked it was itself indeterminate), so
 *    it can never be reverted to FAILED; and
 *  - a genuine business rejection (INSUFFICIENT_FUNDS, RECEIVER_UNREGISTERED,
 *    SENDER_EMAIL_UNCONFIRMED, …) contains none of these substrings, so today's
 *    revert path is untouched.
 */
const DUPLICATE_BATCH_MARKERS: readonly string[] = [
  // Reused sender_batch_id. Covers SENDER_BATCH_ID_ALREADY_EXISTS by substring.
  "BATCH_ID_ALREADY_EXISTS",
  "BATCH_ALREADY_EXISTS",
  // Reused PayPal-Request-Id (the transport-level idempotency key).
  "DUPLICATE_REQUEST_ID",
  "DUPLICATE_REQUEST",
  // PayPal's generic replay guard.
  "DUPLICATE_TRANSACTION",
];

/**
 * True when a PayPal error body says the batch/request already exists — i.e. an
 * EARLIER attempt was accepted and this one is a refused replay.
 *
 * Checks `name`, every `details[].issue`, and (as a last resort, for the
 * documented human-readable form) `message` + `details[].description` when they
 * name the batch id AND say it already exists. The description is explicitly
 * documented as not-to-be-depended-upon, so it only ever ADDS a match — it can
 * never turn a recognised code into a non-match.
 */
export function isDuplicateBatchRejection(
  body: PayPalErrorBody | null | undefined,
): boolean {
  if (!body) return false;

  const codes: string[] = [];
  if (typeof body.name === "string") codes.push(body.name);
  for (const detail of body.details ?? []) {
    if (typeof detail.issue === "string") codes.push(detail.issue);
  }
  const upperCodes = codes.map((c) => c.toUpperCase());
  if (
    upperCodes.some((code) =>
      DUPLICATE_BATCH_MARKERS.some((marker) => code.includes(marker)),
    )
  ) {
    return true;
  }

  // Prose fallback: "...sender_batch_id ... already exists/used/processed...".
  const prose = [
    body.message,
    ...(body.details ?? []).map((d) => d.description),
  ]
    .filter((s): s is string => typeof s === "string")
    .join(" ")
    .toLowerCase();
  if (!prose) return false;
  const namesBatch =
    prose.includes("sender_batch_id") || prose.includes("batch id");
  const saysExists =
    prose.includes("already exists") ||
    prose.includes("already used") ||
    prose.includes("already been used") ||
    prose.includes("already processed") ||
    prose.includes("duplicate");
  return namesBatch && saysExists;
}

/**
 * Classify a PayPal payout POST that did not yield a usable batch id.
 *
 * Ordering is deliberate — DUPLICATE is checked first, because it is the one
 * 4xx that proves money DID move and must never be swept into the generic
 * business-rejection bucket.
 *
 * `429` is classified REJECTED, not INDETERMINATE: a throttle is a DECISIVE
 * answer ("I did not process this"), it arrives before the batch is created, and
 * treating it as indeterminate would park plainly-unsent rows in manual
 * reconciliation forever. It also keeps a genuine 4xx behaving exactly as it
 * does today, which is a hard requirement of this change.
 *
 * `5xx` is INDETERMINATE, and PayPal's own docs back that: they tell integrators
 * to retry with the SAME sender_batch_id after a 5nn precisely because the first
 * one may have landed.
 */
export function classifyPayPalHttpFailure(params: {
  status: number;
  body?: PayPalErrorBody | null;
}): PayPalSendOutcome {
  if (isDuplicateBatchRejection(params.body)) return "DUPLICATE";
  if (params.status >= 500) return "INDETERMINATE";
  // Every other 4xx (including 429) is a decisive refusal: not accepted.
  if (params.status >= 400) return "REJECTED";
  // A non-4xx/5xx that still produced no batch id: PayPal answered OK but we
  // could not read what it said. It very likely accepted the batch.
  return "INDETERMINATE";
}

/**
 * Classify a thrown transport error from the payout POST. Both branches are
 * INDETERMINATE: a timeout may have been accepted and a connection error can
 * strike AFTER the request bytes were written and accepted.
 *
 * NOTE: this is only for the PAYOUT POST. A transport failure on the OAuth token
 * call is `REJECTED` at the call site — no payout request was ever issued, so
 * money definitively did not move.
 */
export function classifyPayPalTransportError(err: unknown): {
  outcome: "INDETERMINATE";
  error: string;
} {
  const name = err instanceof Error ? err.name : "";
  return {
    outcome: "INDETERMINATE",
    error:
      name === "TimeoutError"
        ? "PayPal request timed out"
        : "Unable to reach PayPal",
  };
}

/**
 * The money's fate is unknown or it provably already moved — the caller must NOT
 * revert the claim, must NOT mark the row FAILED, and must NOT re-credit or
 * reopen any escrow reservation.
 *
 * Fails OPEN on `undefined` so that any caller/result predating this
 * classification keeps its exact previous behaviour.
 */
export function isUnresolvedPayPalSend(
  outcome: PayPalSendOutcome | undefined,
): boolean {
  return outcome === "INDETERMINATE" || outcome === "DUPLICATE";
}

/**
 * The deterministic transport-level idempotency key for a payout.
 *
 * PayPal's payouts endpoint honours `PayPal-Request-Id`; we sent none and leaned
 * entirely on `sender_batch_id`. Derived from the paymentId (the same seed as
 * `sender_batch_id`) so a retried POST — including the automatic in-process
 * retry — is idempotent at the transport layer rather than relying on the
 * batch-id duplicate check to catch it after the fact.
 */
export function payPalRequestId(paymentId: string): string {
  return `ripple-${paymentId}`;
}
