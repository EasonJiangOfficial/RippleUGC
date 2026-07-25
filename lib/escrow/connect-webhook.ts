/**
 * Escrow — the Stripe Connect `transfer.reversed` escrow-reversal handler.
 *
 * THE GAP THIS CLOSES. `transfer.reversed` was already handled for the LEGACY
 * Connect payout lane (`handlePayoutTransferEvent`, lib/stripe/connect-payouts-
 * worker.ts): it terminalizes the `PayoutTransfer` row to REVERSED/FAILED,
 * couples the sentinel Payment, and alerts. But the ESCROW Connect leg
 * (lib/escrow/disburse.ts `dispatchConnectLeg`) does not create a
 * `PayoutTransfer` row at all — it calls `createTransfer` directly and records a
 * `PaymentTransaction`. So an escrow Connect transfer that Stripe reversed
 * matched ZERO PayoutTransfer rows, `handlePayoutTransferEvent` returned
 * `{count: 0}` silently, and NO escrow reversal was posted: the brand's escrow
 * stayed debited while the money sat back in Ripple's balance, with no ledger
 * record of the return. The PayPal rail had this covered
 * (lib/escrow/paypal-webhook.ts); Connect did not.
 *
 * ATTRIBUTION. Purely from the webhook payload: `dispatchConnectLeg` stamps
 * every escrow transfer with `metadata: { escrowPaymentId, payCycleId }`, so a
 * reversed transfer names its own escrow Payment. Handling is scoped STRICTLY
 * to transfers carrying `escrowPaymentId` — only the escrow leg sets it — which
 * keeps this path and the legacy `PayoutTransfer` path completely disjoint: no
 * transfer is ever processed by both, in either order.
 *
 * The reversal itself goes through the SHARED core in
 * lib/escrow/payout-reversal.ts, so this rail and PayPal post an identical
 * reversal shape (same key derivation, same read-back-the-original-amount rule).
 */
import type Stripe from "stripe";
import { prisma } from "@/lib/prisma";
import { recordAlert } from "@/lib/alerts/record";
import { ALERT_SOURCES, ALERT_CODES } from "@/lib/alerts/registry";
import { postEscrowPayoutReversal } from "@/lib/escrow/payout-reversal";

export interface EscrowConnectReversalOutcome {
  /** True when this transfer was an ESCROW transfer this handler owns. */
  matched: boolean;
  /** True when a PAYOUT_REVERSAL was actually posted by THIS call. */
  reversed: boolean;
}

/**
 * Handles a `transfer.reversed` (or a `transfer.updated`/`created` snapshot that
 * reports `reversed`) for an ESCROW Connect payout. Never throws — the webhook
 * route must still ack.
 */
export async function handleEscrowConnectTransferReversed(
  transfer: Stripe.Transfer,
  eventType: string,
): Promise<EscrowConnectReversalOutcome> {
  try {
    const paymentId = transfer.metadata?.escrowPaymentId;
    // Not an escrow transfer — the legacy PayoutTransfer lane owns it.
    if (!paymentId || typeof paymentId !== "string") {
      return { matched: false, reversed: false };
    }

    // O-4 parity: `transfer.reversed` fires for BOTH a full and a partial
    // reversal. Stripe sets `reversed=true` (with `amount_reversed == amount`)
    // only on a FULL reversal; a PARTIAL leaves `reversed=false` with
    // `0 < amount_reversed < amount`. An ambiguous/stale snapshot (the event
    // says reversed but `amount_reversed` is 0) is treated as FULL — strictly
    // safer, since reversing can only restore the brand's escrow, never spend it.
    const transferAmount =
      typeof transfer.amount === "number" ? transfer.amount : null;
    const amountReversed =
      typeof transfer.amount_reversed === "number" ? transfer.amount_reversed : 0;
    const partiallyReversed =
      transfer.reversed !== true &&
      transferAmount != null &&
      amountReversed > 0 &&
      amountReversed < transferAmount;

    const payment = await prisma.payment.findUnique({
      where: { id: paymentId },
      select: { id: true, payCycleId: true },
    });
    if (!payment || !payment.payCycleId) {
      return { matched: true, reversed: false };
    }

    if (partiallyReversed) {
      // Deliberate scope cut (see lib/escrow/payout-reversal.ts): a partial
      // reversal needs a per-event idempotency key and a "partially returned"
      // reservation model. Posting the FULL original amount here would
      // over-credit the brand's escrow, so alert for manual reconciliation
      // instead — the same treatment the legacy Connect lane gives a partial.
      await recordAlert({
        severity: "ERROR",
        source: ALERT_SOURCES.ESCROW_DISBURSEMENT,
        code: ALERT_CODES.ESCROW_PAYOUT_HELD,
        message:
          `Escrow Stripe Connect transfer ${transfer.id ?? "(unknown)"} for payment ${paymentId} ` +
          `was PARTIALLY reversed (${amountReversed}c of ${transferAmount ?? "?"}c). No escrow ` +
          `PAYOUT_REVERSAL was posted — partial reversals are not modelled. Reconcile by hand.`,
        entityType: "payment",
        entityId: paymentId,
        context: {
          payCycleId: payment.payCycleId,
          stripeTransferId: transfer.id,
          amountReversedCents: amountReversed,
          transferAmountCents: transferAmount,
          partialReversal: true,
        },
      });
      return { matched: true, reversed: false };
    }

    // FAILED (not PENDING): `createTransfer` uses a DETERMINISTIC idempotency
    // key, so a reopened Payment would replay the ORIGINAL reversed transfer
    // rather than send new money. See postEscrowPayoutReversal's doc.
    const reversal = await postEscrowPayoutReversal({
      paymentId,
      payCycleId: payment.payCycleId,
      railLabel: "Stripe Connect",
      eventLabel: eventType,
      paymentStatusAfter: "FAILED",
    });
    if (!reversal.posted) return { matched: true, reversed: false };

    await recordAlert({
      severity: "ERROR",
      source: ALERT_SOURCES.ESCROW_DISBURSEMENT,
      code: ALERT_CODES.ESCROW_PAYOUT_HELD,
      message:
        `Escrow Stripe Connect payout for payment ${paymentId} was REVERSED (${eventType}) after ` +
        `already being sent — posted a PAYOUT_REVERSAL of ${reversal.reversedCents}c back to the ` +
        `brand's reservation and marked the Payment FAILED. The creator is unpaid; re-pay is a ` +
        `manual decision (the transfer's idempotency key makes an automatic retry a no-op).`,
      entityType: "payment",
      entityId: paymentId,
      context: {
        payCycleId: payment.payCycleId,
        stripeTransferId: transfer.id,
        reversedCents: reversal.reversedCents,
        reservationId: reversal.reservationId,
      },
    });

    return { matched: true, reversed: true };
  } catch (err: unknown) {
    console.error(
      "[escrow-connect-webhook] handleEscrowConnectTransferReversed error:",
      err instanceof Error ? err.message : "unknown",
    );
    return { matched: false, reversed: false };
  }
}
