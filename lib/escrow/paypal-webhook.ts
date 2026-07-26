/**
 * Escrow epic (U4, round 2 — H7/H8) — the platform PayPal webhook handler.
 *
 * A DIFFERENT webhook from the existing brand-scoped `lib/payout/
 * paypal-webhook.ts`: this one is registered against RIPPLE'S OWN PayPal
 * REST app (a distinct app/credential pair — see lib/payout/
 * platform-credentials.ts), so every event arriving here is inherently a
 * platform-scoped (escrow disbursement) event, never a brand's own manual
 * Pay-Now send — no extra attribution logic is needed to tell them apart,
 * the ROUTE is the attribution.
 *
 * Reuses `verifyPayPalWebhookSignature` (lib/payout/paypal-webhook.ts)
 * VERBATIM — signature verification is provider-account-agnostic (it just
 * needs an access token minted from the SAME app the webhook ID belongs
 * to), so no new crypto/verification code is written here.
 *
 * Event handling (spec §3.2's PayPal re-credit case, now buildable thanks
 * to U1 round 2's PAYOUT_REVERSAL primitive):
 *   - `PAYMENT.PAYOUTS-ITEM.SUCCEEDED` — the payout was already ledgered
 *     PAYOUT at send time (this router posts PAYOUT the instant PayPal's
 *     batch-create call returns ok:true, since no ambiguous/indeterminate
 *     state is exposed by this thin wrapper — see disburse.ts). This event
 *     only needs a status bookkeeping bump SENT -> CONFIRMED; no ledger
 *     action.
 *   - `PAYMENT.PAYOUTS-ITEM.DENIED` / `.RETURNED` / `.FAILED` / `.BLOCKED`
 *     — a REVERSAL of a payout that WAS already accepted+ledgered (PayPal's
 *     batch-accepted signal is not a per-item guarantee — an item can still
 *     fail after the batch itself was created). Posts a `PAYOUT_REVERSAL`
 *     against the SAME reservation (idempotency key deterministic on the
 *     paymentId, so a redelivered webhook is a safe no-op replay, never a
 *     double-reversal) and marks the Payment `FAILED`. NOT `PENDING`: the
 *     reservation reopens, but an automatic retry could not have been
 *     ledgered (the PAYOUT key is deterministic on the paymentId, so the
 *     second send would post nothing) — re-paying is an operator decision.
 *   - `PAYMENT.PAYOUTS-ITEM.UNCLAIMED` — alert only (ERROR). A full 30-day
 *     strand observer (auto-return after unclaimed) is EXPLICITLY NOT
 *     built in this unit (documented scope cut, see the PR description) —
 *     this only makes the unclaimed state visible the instant PayPal
 *     reports it.
 *   - Anything else — ignored (ack 200, no state change), same policy as
 *     the brand-scoped handler.
 */
import { prisma } from "@/lib/prisma";
import { recordAlert } from "@/lib/alerts/record";
import { ALERT_SOURCES, ALERT_CODES } from "@/lib/alerts/registry";
import { postEscrowPayoutReversal } from "@/lib/escrow/payout-reversal";

export interface PlatformPayPalWebhookResource {
  payout_item_id?: string;
  sender_item_id?: string;
  sender_batch_id?: string;
  payout_item?: { sender_item_id?: string };
  batch_header?: { sender_batch_header?: { sender_batch_id?: string } };
  transaction_status?: string;
  errors?: { message?: string; name?: string };
}

export interface PlatformPayPalWebhookEvent {
  id?: string;
  event_type?: string;
  resource?: PlatformPayPalWebhookResource;
  summary?: string;
}

const REVERSAL_EVENT_TYPES = new Set([
  "PAYMENT.PAYOUTS-ITEM.DENIED",
  "PAYMENT.PAYOUTS-ITEM.RETURNED",
  "PAYMENT.PAYOUTS-ITEM.FAILED",
  "PAYMENT.PAYOUTS-ITEM.BLOCKED",
]);

/** Mirrors the (unexported, duplicated-by-convention) extractor in
 * app/api/webhooks/paypal/route.ts and lib/payout/paypal-webhook.ts. */
export function extractPlatformPaymentId(event: PlatformPayPalWebhookEvent): string | null {
  const r = event.resource;
  if (!r) return null;
  const sid = r.sender_item_id ?? r.payout_item?.sender_item_id;
  if (sid && typeof sid === "string") return sid;
  const batchId = r.sender_batch_id ?? r.batch_header?.sender_batch_header?.sender_batch_id;
  if (batchId && batchId.startsWith("ripple-")) return batchId.slice("ripple-".length);
  return null;
}

/**
 * Dispatches a VERIFIED platform PayPal webhook event. Never throws — every
 * failure is caught, alerted, and swallowed so the route can always ack 200
 * (PayPal aggressively retries non-200 responses).
 */
export async function handlePlatformPayPalWebhookEvent(
  event: PlatformPayPalWebhookEvent,
): Promise<void> {
  try {
    const eventType = event.event_type;
    if (!eventType) return;

    const paymentId = extractPlatformPaymentId(event);
    if (!paymentId) return;

    const payment = await prisma.payment.findUnique({
      where: { id: paymentId },
      select: { id: true, status: true, payCycleId: true, provider: true },
    });
    if (!payment || payment.provider !== "PAYPAL") return; // not ours / not this rail

    if (eventType === "PAYMENT.PAYOUTS-ITEM.SUCCEEDED") {
      await prisma.payment.updateMany({
        where: { id: paymentId, status: { notIn: ["CONFIRMED", "FAILED", "PENDING"] } },
        data: { status: "CONFIRMED", confirmedAt: new Date() },
      });
      return;
    }

    if (eventType === "PAYMENT.PAYOUTS-ITEM.UNCLAIMED") {
      await recordAlert({
        severity: "ERROR",
        source: ALERT_SOURCES.ESCROW_DISBURSEMENT,
        code: ALERT_CODES.ESCROW_PAYOUT_HELD,
        message: `Escrow PayPal payout for payment ${paymentId} is UNCLAIMED. No automated 30-day strand observer exists yet (documented scope cut) — track manually.`,
        entityType: "payment",
        entityId: paymentId,
      });
      return;
    }

    if (!REVERSAL_EVENT_TYPES.has(eventType)) return; // ignored event type

    if (!payment.payCycleId) return; // detached row — nothing to reverse against

    // Posts the PAYOUT_REVERSAL and settles the Payment FAILED — via the
    // SHARED core (lib/escrow/payout-reversal.ts) that the Stripe Connect
    // `transfer.reversed` path also uses, so both rails reverse with one shape.
    //
    // FAILED, not PENDING. Reopening for automatic retry looked safe because
    // each PayPal send derives a fresh batch id, so a later tick really would
    // re-send — but `postPayoutLedgerEntries` keys the PAYOUT on the paymentId,
    // so that real second send would have posted NOTHING to the ledger, netting
    // PAYOUT + PAYOUT_REVERSAL + retry to $0 debited against cash that actually
    // left twice. See the `paymentStatusAfter` doc in the reversal core.
    // Every failure mode is alerted inside the helper.
    const reversal = await postEscrowPayoutReversal({
      paymentId,
      payCycleId: payment.payCycleId,
      railLabel: "PayPal",
      eventLabel: eventType,
      paymentStatusAfter: "FAILED",
    });
    if (!reversal.posted) return;

    await recordAlert({
      severity: "ERROR",
      source: ALERT_SOURCES.ESCROW_DISBURSEMENT,
      code: ALERT_CODES.ESCROW_PAYOUT_HELD,
      message: `Escrow PayPal payout for payment ${paymentId} was reversed (${eventType}) after already being sent — reopened the reservation via PAYOUT_REVERSAL and marked the payment FAILED. The creator is unpaid: re-paying is an operator decision, not an automatic retry.`,
      entityType: "payment",
      entityId: paymentId,
    });
  } catch (err: unknown) {
    console.error(
      "[escrow-paypal-webhook] handlePlatformPayPalWebhookEvent error:",
      err instanceof Error ? err.message : "unknown",
    );
  }
}
