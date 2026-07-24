/**
 * Maturity payments dispatch — the payout-rail primitives for
 * PayCycleMaturityPayment rows (the maturity-window equivalent of
 * lib/escrow/disburse.ts's per-Payment claim/revert/fingerprint helpers).
 *
 * These back the NEW dedicated maturity-payout route family
 * (app/api/brand/maturity-payments/[id]/payout/{wise,paypal} + the PATCH
 * recovery), kept SEPARATE from the hardened Payment routes so the money-moved
 * Payment paths are never widened to a second parent table.
 *
 * ESCROW-BACKED vs NON-ESCROW is decided by the FROZEN settlement state, not
 * the campaign's live escrowEnabled flag: a maturity payment is escrow-backed
 * iff an `EscrowMaturityReservation` exists for its settlementId (created inside
 * the settle transaction). See `isEscrowBackedMaturityPayment`.
 *
 * Escrow ledger model across the dispatch lifecycle (drift-free by
 * construction — computeDerivedBalances folds MATURITY_PAYOUT / _REVERSAL into
 * the same reserved/available accumulators):
 *   - At SETTLE: the whole settlement's totalDeltaCents is consumed once
 *     (`maturity-settle:${settlementId}`), so the reservation is already
 *     CONSUMED before any per-creator dispatch.
 *   - First dispatch SUCCESS: money already left at settle → NO ledger op.
 *   - Definitive dispatch FAILURE: post ONE reversal
 *     (`maturity-reversal:${maturityPaymentId}`) that credits this creator's
 *     cents back into the reservation (reopening it OPEN) and decrements
 *     lifetimePaidOutCents. Idempotent — a repeat failure after the reversal
 *     finds the key already used and is a no-op.
 *   - Retry (PATCH FAILED→PENDING) SUCCESS: the reservation was reopened by the
 *     reversal, so a successful retry RE-CONSUMES this creator's cents under a
 *     fresh key (`maturity-payout-retry:${maturityPaymentId}`). Because a
 *     consume only happens on SUCCESS (terminal SENT) and a reversal only when
 *     something is currently consumed, arbitrarily many retry cycles stay
 *     drift-free.
 *
 * NON-ESCROW maturity payments write ZERO escrow ledger entries: the brand pays
 * from its OWN Wise/PayPal credentials, exactly like the legacy per-Payment
 * manual payout.
 */
import { prisma } from "@/lib/prisma";
import { toNum } from "@/lib/money";
import { recipientFingerprint } from "@/lib/payout/recipient-fingerprint";
import { ESCROW_TX_OPTIONS } from "@/lib/escrow/tx";
import {
  postMaturityPayoutLedgerEntryInTx,
  postMaturityPayoutReversalLedgerEntryInTx,
} from "@/lib/escrow/maturity-reservation";

/** Idempotency key for the one-shot reversal posted when an escrow-backed
 * maturity payout fails definitively. Fixed per maturity payment. */
export function maturityReversalKey(maturityPaymentId: string): string {
  return `maturity-reversal:${maturityPaymentId}`;
}

/** Idempotency key for the re-consume posted when a retry (after a reversal
 * reopened the reservation) succeeds. Distinct from the settle-time consume
 * (`maturity-settle:${settlementId}`) so it is a fresh ledger entry. */
export function maturityRetryConsumeKey(maturityPaymentId: string): string {
  return `maturity-payout-retry:${maturityPaymentId}`;
}

/** Whole-cents value of a maturity payment's Decimal(12,2) amount. */
export function maturityPaymentAmountCents(amount: {
  toNumber?: () => number;
} | number): number {
  return Math.round(toNum(amount as never) * 100);
}

export interface MaturityEscrowContext {
  /** The EscrowMaturityReservation backing this settlement. */
  escrowAccountId: string;
  settlementId: string;
  /** Whole cents this specific maturity payment moves. */
  amountCents: number;
  /** True once the reversal ledger entry for this payment exists — i.e. a
   * prior definitive failure reopened the reservation, so a successful retry
   * must re-consume. */
  alreadyReversed: boolean;
}

/**
 * Escrow-backed detection (brief item 2): read the per-payment `escrowBacked`
 * marker set at materialisation — the state FROZEN at settle time, NOT the
 * campaign's live escrowEnabled flag (which can flip after settlement without
 * moving the already-reserved money).
 *
 * Rolling settlement made the reservation SPAN MULTIPLE settlement waves, so
 * "a reservation exists for this settlementId" no longer implies THIS payment
 * was escrow-funded (a later wave could be off-escrow, or vice versa). The
 * marker is now the source of truth. A NULL marker is only a LEGACY row created
 * before this column existed — fall back to the old reservation probe for those
 * (backward compatible, fail-open toward the pre-rolling behaviour).
 */
export async function isEscrowBackedMaturityPayment(
  maturityPaymentId: string,
): Promise<boolean> {
  const payment = await prisma.payCycleMaturityPayment.findUnique({
    where: { id: maturityPaymentId },
    select: { settlementId: true, escrowBacked: true },
  });
  if (!payment) return false;
  if (payment.escrowBacked !== null && payment.escrowBacked !== undefined) {
    return payment.escrowBacked;
  }
  // Legacy (null marker): probe for a reservation, as before.
  const reservation = await prisma.escrowMaturityReservation.findUnique({
    where: { settlementId: payment.settlementId },
    select: { id: true },
  });
  return reservation != null;
}

/**
 * Load the escrow context needed to consume/reverse for one maturity payment,
 * or null when the payment is NOT escrow-backed. Reads the per-payment
 * `escrowBacked` marker first: an explicit `false` means off-escrow, so return
 * null even if the settlement's (now multi-wave) reservation exists for some
 * OTHER wave. `true` or NULL (legacy) falls through to loading the shared
 * reservation. `amountCents` is this payment's own cents; `alreadyReversed`
 * distinguishes a first attempt from a post-reversal retry.
 */
export async function getMaturityEscrowContext(
  maturityPaymentId: string,
): Promise<MaturityEscrowContext | null> {
  const payment = await prisma.payCycleMaturityPayment.findUnique({
    where: { id: maturityPaymentId },
    select: { settlementId: true, amount: true, escrowBacked: true },
  });
  if (!payment) return null;
  if (payment.escrowBacked === false) return null;
  const reservation = await prisma.escrowMaturityReservation.findUnique({
    where: { settlementId: payment.settlementId },
    select: { escrowAccountId: true },
  });
  if (!reservation) return null;
  const reversal = await prisma.escrowLedgerEntry.findUnique({
    where: { idempotencyKey: maturityReversalKey(maturityPaymentId) },
    select: { id: true },
  });
  return {
    escrowAccountId: reservation.escrowAccountId,
    settlementId: payment.settlementId,
    amountCents: maturityPaymentAmountCents(payment.amount),
    alreadyReversed: reversal != null,
  };
}

/**
 * Atomic claim: PENDING/APPROVED → SENT, so two concurrent dispatch requests
 * can never both send the same maturity payment. Returns false if already
 * claimed (count !== 1). Mirrors lib/escrow/disburse.ts:claimPayment.
 */
export async function claimMaturityPayment(
  maturityPaymentId: string,
  provider: string,
): Promise<boolean> {
  const claim = await prisma.payCycleMaturityPayment.updateMany({
    where: { id: maturityPaymentId, status: { in: ["PENDING", "APPROVED"] } },
    data: { status: "SENT", provider, sentAt: new Date() },
  });
  return claim.count === 1;
}

/**
 * Revert a claim on a definitive send failure: SENT → FAILED. Mirrors
 * lib/escrow/disburse.ts:revertClaim — this only flips the payment row; the
 * escrow reservation (if any) is reopened SEPARATELY via the reversal ledger
 * entry so the two writes stay independently idempotent.
 */
export async function revertMaturityClaim(params: {
  maturityPaymentId: string;
  failureReason: string;
}): Promise<void> {
  await prisma.payCycleMaturityPayment.updateMany({
    where: { id: params.maturityPaymentId, status: "SENT" },
    data: { status: "FAILED", failureReason: params.failureReason },
  });
}

/**
 * Freeze-on-first-dispatch / verify-on-retry of the payout destination
 * (brief item 5, mirrors lib/escrow/disburse.ts:freezeOrVerifyRecipientFingerprint).
 * The first dispatch of a maturity payment fingerprints its current
 * CreatorPayoutInfo-derived destination onto
 * `PayCycleMaturityPayment.recipientFingerprint`; every retry recomputes and
 * must match, so a payout destination that changed between the first commit and
 * a retry is rejected rather than silently paid to the new destination.
 */
export async function freezeOrVerifyMaturityRecipientFingerprint(params: {
  maturityPaymentId: string;
  method: "WISE" | "PAYPAL";
  wiseEmail?: string;
  paypalEmail?: string;
}): Promise<{ ok: true } | { ok: false; reason: string }> {
  let current: string;
  try {
    current = recipientFingerprint({
      method: params.method,
      wiseEmail: params.wiseEmail,
      paypalEmail: params.paypalEmail,
    });
  } catch (err: unknown) {
    // fingerprintKey() throws fail-closed on a missing/malformed
    // ENCRYPTION_KEY — never silently skip the drift check.
    return {
      ok: false,
      reason: err instanceof Error ? err.message : "Unable to fingerprint recipient",
    };
  }

  const existing = await prisma.payCycleMaturityPayment.findUnique({
    where: { id: params.maturityPaymentId },
    select: { recipientFingerprint: true },
  });
  if (!existing) return { ok: false, reason: "Maturity payment not found" };

  if (!existing.recipientFingerprint) {
    await prisma.payCycleMaturityPayment.update({
      where: { id: params.maturityPaymentId },
      data: { recipientFingerprint: current },
    });
    return { ok: true };
  }

  if (existing.recipientFingerprint !== current) {
    return {
      ok: false,
      reason:
        "Payout destination changed since it was first committed for dispatch — refusing to send to the new destination",
    };
  }
  return { ok: true };
}

/**
 * Reopen the escrow reservation after a definitive escrow-backed failure: post
 * the MATURITY_PAYOUT_REVERSAL ledger entry (idempotent on
 * `maturity-reversal:${id}`), crediting this payment's cents back into the
 * reservation and decrementing lifetimePaidOutCents. Safe to call more than
 * once — the second call is a keyed no-op.
 */
export async function reopenMaturityEscrowOnFailure(params: {
  maturityPaymentId: string;
  escrowAccountId: string;
  settlementId: string;
  amountCents: number;
}): Promise<void> {
  await prisma.$transaction(
    (tx) =>
      postMaturityPayoutReversalLedgerEntryInTx(tx, {
        escrowAccountId: params.escrowAccountId,
        settlementId: params.settlementId,
        amountCents: params.amountCents,
        idempotencyKey: maturityReversalKey(params.maturityPaymentId),
        refType: "PayCycleMaturityPayment",
        refId: params.maturityPaymentId,
        memo: "maturity payout definitive failure — reservation reopened",
      }),
    ESCROW_TX_OPTIONS,
  );
}

/**
 * Re-consume the escrow reservation after a successful RETRY (the reservation
 * was reopened by a prior reversal): post the MATURITY_PAYOUT consume under the
 * fresh retry key. Only called when `alreadyReversed` is true — a first-attempt
 * success needs no ledger op (the settle-time consume already covers it).
 */
export async function consumeMaturityEscrowOnRetrySuccess(params: {
  maturityPaymentId: string;
  escrowAccountId: string;
  settlementId: string;
  amountCents: number;
}): Promise<void> {
  await prisma.$transaction(
    (tx) =>
      postMaturityPayoutLedgerEntryInTx(tx, {
        escrowAccountId: params.escrowAccountId,
        settlementId: params.settlementId,
        amountCents: params.amountCents,
        idempotencyKey: maturityRetryConsumeKey(params.maturityPaymentId),
        refType: "PayCycleMaturityPayment",
        refId: params.maturityPaymentId,
        memo: "maturity payout retry succeeded — reservation re-consumed",
      }),
    ESCROW_TX_OPTIONS,
  );
}

/**
 * Audit-log the provider call on `PayCycleMaturityPaymentTransaction`
 * (structural mirror of lib/escrow/disburse.ts:upsertPaymentTransaction).
 */
export async function upsertMaturityPaymentTransaction(params: {
  maturityPaymentId: string;
  provider: string;
  providerPayoutId: string;
  providerStatus: string;
  responsePayload?: object;
}): Promise<void> {
  await prisma.payCycleMaturityPaymentTransaction.upsert({
    where: { maturityPaymentId: params.maturityPaymentId },
    create: {
      maturityPaymentId: params.maturityPaymentId,
      provider: params.provider,
      providerPayoutId: params.providerPayoutId,
      providerStatus: params.providerStatus,
      responsePayload: params.responsePayload ?? undefined,
    },
    update: {
      provider: params.provider,
      providerPayoutId: params.providerPayoutId,
      providerStatus: params.providerStatus,
      responsePayload: params.responsePayload ?? undefined,
    },
  });
}
