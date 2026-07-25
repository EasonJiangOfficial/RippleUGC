/**
 * Escrow epic — the SHARED escrow payout-reversal core.
 *
 * A payout that Ripple already ledgered as PAYOUT (money left Ripple's balance,
 * the brand's reservation was consumed) can still be reversed by the provider
 * AFTER the fact. When that happens the money is back in Ripple's balance, so
 * the escrow ledger MUST record the return — otherwise the brand's escrow stays
 * debited for money Ripple is holding again, and the ledger's
 * `Σ|PAYOUT+PAYOUT_FEE| − ΣPAYOUT_REVERSAL` identity (lib/escrow/ledger.ts)
 * silently drifts from reality.
 *
 * This module exists because that logic was written ONCE, inline, for the
 * platform PayPal webhook (lib/escrow/paypal-webhook.ts) and NOT for Stripe
 * Connect — so a `transfer.reversed` on an escrow Connect payout posted no
 * escrow reversal at all. Both rails now post through this ONE helper, so the
 * two share a single reversal shape (same idempotency key derivation, same
 * "read the original entry back rather than recomputing the amount" rule, same
 * alert-on-failure behaviour) and cannot drift apart.
 *
 * IDEMPOTENCY. The reversal's key is derived from the ORIGINAL PAYOUT entry's
 * id (`reversal:<originalEntryId>`), which is itself keyed deterministically on
 * the paymentId (`escrow-payout:<paymentId>`, lib/escrow/disburse.ts). A
 * redelivered webhook therefore resolves to the SAME key and
 * `postLedgerEntry` de-dupes it into a no-op replay — never a double-reversal.
 * That is the durable guarantee; the webhook-level event ledgers
 * (StripeEventLedger / the PayPal route's own dedupe) are a faster outer layer,
 * not the authority.
 *
 * THE RAIL FEE IS REVERSED TOO. `dispatchConnectLeg` debits the reservation
 * TWICE for one payout: the payout itself (`escrow-payout:<paymentId>`) and the
 * modeled Stripe payout fee (`escrow-payout-fee:<paymentId>`, `payoutFeeCents`).
 * This module used to read back only the first, so a reversed Connect payout
 * returned the principal and left the FEE permanently consumed — the brand's
 * escrow stayed debited for a fee on a payout that no longer exists, and
 * `EscrowAccount.reservedCents` never came back whole. Both entries are now
 * read back and reversed, in ONE transaction, so the account is restored
 * EXACTLY to its pre-payout state or not at all. (Wise and PayPal post no fee
 * entry at all; for them the fee half is a clean no-op — see below.)
 *
 * The fee reversal's key is `reversal-fee:<feeEntryId>` — derived from the FEE
 * entry's own id exactly as the payout reversal is derived from the PAYOUT
 * entry's, so it is deterministic (a redelivered webhook de-dupes to a no-op)
 * and cannot collide with the payout reversal: the two ids are distinct cuids,
 * and a cuid contains no ":" so the two prefixes can never alias each other.
 *
 * Policy note: the fee is a MODELED cost line (0.25% + $0.25), charged against
 * the reservation for a payout that has now been undone, so it returns with the
 * principal. If Stripe genuinely retained a fee on the reversed transfer, that
 * residual is a real cost to Ripple and belongs in an AUDITED `ADJUSTMENT` by an
 * operator — never in a silent, unexplained drain on the brand's escrow.
 *
 * SCOPE — FULL reversals only. A PARTIAL reversal would need a per-event
 * idempotency key (two partials against one payout are two distinct, legitimate
 * reversals, and the single `reversal:<entryId>` key would collapse them into
 * one), plus a reservation model for "partially returned". Callers detect the
 * partial case themselves and alert for manual reconciliation rather than
 * posting a wrong amount — mirroring the existing O-4 partial-reversal
 * treatment in lib/stripe/connect-payouts-worker.ts.
 */
import { prisma } from "@/lib/prisma";
import { recordAlert } from "@/lib/alerts/record";
import { ALERT_SOURCES, ALERT_CODES } from "@/lib/alerts/registry";
import { postLedgerEntryInTx } from "@/lib/escrow/ledger";
import { ESCROW_TX_OPTIONS } from "@/lib/escrow/tx";

export type EscrowPayoutReversalResult =
  | {
      posted: true;
      reversedCents: number;
      /** Cents returned by reversing the rail FEE entry — 0 when the rail
       * posted no fee (Wise/PayPal) or the fee was already reversed. */
      reversedFeeCents: number;
      reservationId: string;
    }
  | {
      posted: false;
      reason:
        | "NO_RESERVATION"
        | "NO_ORIGINAL_PAYOUT"
        | "POST_FAILED";
    };

export interface PostEscrowPayoutReversalInput {
  /** The escrow Payment whose PAYOUT is being reversed. */
  paymentId: string;
  /** The Payment's owning cycle — the EscrowReservation is keyed on it. */
  payCycleId: string;
  /** Rail label for the memo/alert wording ("PayPal" / "Stripe Connect"). */
  railLabel: string;
  /** Provider event that reported the reversal, e.g. `transfer.reversed`. */
  eventLabel: string;
  /**
   * What the Payment becomes after a SUCCESSFUL reversal. BOTH rails use
   * `"FAILED"` today; the union keeps `"PENDING"` expressible for whichever
   * rail first earns it back (see below).
   *
   *   - `"FAILED"` (Stripe Connect) — do NOT reopen. `createTransfer` uses a
   *     DETERMINISTIC idempotency key (`transferIdempotencyKey(payCycleId,
   *     creatorId)`), so a "retry" after a reversal would replay the ORIGINAL
   *     reversed transfer instead of creating a new one: the Payment would flip
   *     back to SENT while no new money moved. FAILED keeps the creator visibly
   *     unpaid and leaves the re-pay decision to an operator.
   *   - `"FAILED"` (PayPal) — this used to be `"PENDING"`, on the reasoning
   *     that PayPal derives a FRESH batch id per attempt so a later tick
   *     genuinely re-sends. The send half of that is true; the LEDGER half is
   *     not. `postPayoutLedgerEntries` keys the PAYOUT deterministically on the
   *     paymentId, so the genuine second send would dedupe to `duplicate: true`
   *     and record NOTHING — PAYOUT + PAYOUT_REVERSAL + a successful retry nets
   *     to $0 debited while real cash left Ripple's PayPal twice and returned
   *     once. Reopening to PENDING armed exactly that; it was unreachable only
   *     because the platform PayPal balance check could never succeed, which is
   *     no longer true.
   *
   * This is defence in depth, not the load-bearing guard: `disburse.ts` also
   * REFUSES to dispatch any Payment that already has a PAYOUT entry, on every
   * rail, because a brand can move a FAILED payment back to PENDING through
   * `app/api/brand/payments/[id]/route.ts` without ever passing through here.
   */
  paymentStatusAfter: "PENDING" | "FAILED";
}

/**
 * Posts a `PAYOUT_REVERSAL` for an already-ledgered escrow payout and settles
 * the Payment row. NEVER throws — every failure is alerted and reported through
 * the return value, because both callers are webhook paths that must still ack.
 */
export async function postEscrowPayoutReversal(
  input: PostEscrowPayoutReversalInput,
): Promise<EscrowPayoutReversalResult> {
  const { paymentId, payCycleId, railLabel, eventLabel, paymentStatusAfter } = input;

  const reservation = await prisma.escrowReservation.findUnique({
    where: { payCycleId },
    select: { id: true, escrowAccountId: true },
  });
  if (!reservation) return { posted: false, reason: "NO_RESERVATION" };

  // The ORIGINAL PAYOUT entry's idempotencyKey is deterministic
  // (`escrow-payout:<paymentId>`, disburse.ts) — the amount to reverse is
  // therefore whatever that entry originally debited. Read it back from the
  // ledger rather than recomputing from Payment.amount (which could
  // theoretically drift) — the safest, most auditable source of truth for
  // "how much did we actually pay".
  const originalEntry = await prisma.escrowLedgerEntry.findUnique({
    where: { idempotencyKey: `escrow-payout:${paymentId}` },
    select: { id: true, amountCents: true },
  });
  if (!originalEntry) {
    // No PAYOUT was ever posted for this payment (e.g. it failed BEFORE
    // ledgering, or this is a legacy/non-escrow row) — nothing to reverse.
    // Alert so the reported reversal isn't silently lost.
    await recordAlert({
      severity: "ERROR",
      source: ALERT_SOURCES.ESCROW_DISBURSEMENT,
      code: ALERT_CODES.ESCROW_PAYOUT_HELD,
      message: `Escrow ${railLabel} webhook reported a reversal (${eventLabel}) for payment ${paymentId}, but no PAYOUT ledger entry was ever posted for it — nothing to reverse.`,
      entityType: "payment",
      entityId: paymentId,
    });
    return { posted: false, reason: "NO_ORIGINAL_PAYOUT" };
  }

  // The rail FEE entry is a SECOND consuming debit against the same
  // reservation, posted atomically with the payout by `postPayoutLedgerEntries`
  // (Connect only). Read it back the same way — by its deterministic key — so a
  // reversal returns the account to EXACTLY its pre-payout state. Absent for
  // Wise/PayPal, which post no fee: a clean no-op, never an error.
  const feeEntry = await prisma.escrowLedgerEntry.findUnique({
    where: { idempotencyKey: `escrow-payout-fee:${paymentId}` },
    select: { id: true, amountCents: true },
  });

  const reverseCents = Math.abs(originalEntry.amountCents);
  // A zero-cent fee entry cannot exist (`postPayoutLedgerEntries` only posts a
  // fee when feeCents > 0, and the ledger rejects amountCents === 0), but guard
  // anyway rather than let a corrupt row throw inside the reversal transaction.
  const reverseFeeCents = feeEntry ? Math.abs(feeEntry.amountCents) : 0;
  try {
    // ONE transaction: the payout and its fee are restored together or not at
    // all. A partial reversal would leave the account short by exactly the fee
    // with no record of why.
    await prisma.$transaction(async (tx) => {
      await postLedgerEntryInTx(tx, {
        escrowAccountId: reservation.escrowAccountId,
        type: "PAYOUT_REVERSAL",
        amountCents: reverseCents,
        refType: "PAYOUT_TRANSFER",
        refId: paymentId,
        idempotencyKey: `reversal:${originalEntry.id}`,
        memo: `Escrow ${railLabel} payout reversed (${eventLabel}) — pay cycle ${payCycleId}`,
        reservationId: reservation.id,
      });
      if (feeEntry && reverseFeeCents > 0) {
        await postLedgerEntryInTx(tx, {
          escrowAccountId: reservation.escrowAccountId,
          type: "PAYOUT_REVERSAL",
          amountCents: reverseFeeCents,
          refType: "PAYOUT_TRANSFER",
          refId: paymentId,
          idempotencyKey: `reversal-fee:${feeEntry.id}`,
          memo: `Escrow ${railLabel} payout rail fee reversed (${eventLabel}) — pay cycle ${payCycleId}`,
          reservationId: reservation.id,
        });
      }
    }, ESCROW_TX_OPTIONS);
  } catch (err: unknown) {
    await recordAlert({
      severity: "CRITICAL",
      source: ALERT_SOURCES.ESCROW_DISBURSEMENT,
      code: ALERT_CODES.ESCROW_PAYOUT_HELD,
      message: `Escrow ${railLabel} PAYOUT_REVERSAL failed to post for payment ${paymentId} (${eventLabel}). Nothing was posted — the payout reversal and its ${reverseFeeCents}c rail-fee reversal share ONE transaction, so the account is unchanged. MUST reconcile by hand: ${
        err instanceof Error ? err.message : String(err)
      }`,
      entityType: "payment",
      entityId: paymentId,
    });
    // Do not touch the Payment status without a successful reversal.
    return { posted: false, reason: "POST_FAILED" };
  }

  // FAILED is terminal — never resurrect a row an operator/another path already
  // failed. (The PayPal path has always carried this guard; it is preserved
  // verbatim for both rails.)
  await prisma.payment.updateMany({
    where: { id: paymentId, status: { notIn: ["FAILED"] } },
    data: {
      status: paymentStatusAfter,
      ...(paymentStatusAfter === "FAILED" ? { confirmedAt: null } : {}),
      failureReason: `${railLabel} reversal: ${eventLabel}`,
    },
  });

  return {
    posted: true,
    reversedCents: reverseCents,
    reversedFeeCents: reverseFeeCents,
    reservationId: reservation.id,
  };
}
