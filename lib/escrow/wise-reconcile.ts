/**
 * Escrow epic (U4, round 2 — H9) — the Wise AMBIGUOUS-outcome backstop.
 *
 * When `dispatchWiseLeg` (lib/escrow/disburse.ts) gets an AMBIGUOUS funding
 * outcome (network error/timeout after a transfer was created — money's
 * fate is genuinely unknown), it deliberately posts NO PAYOUT ledger debit
 * and leaves the Payment SENT for reconciliation, rather than guessing. It
 * also never re-dispatches that Payment (the `status: {in:["PENDING",
 * "APPROVED"]}` filter in `disburseEscrowCycle` structurally excludes SENT
 * rows from every future tick's candidate list).
 *
 * This module is the OTHER half: it polls Wise for the REAL, eventual
 * outcome of each such stranded transfer and resolves it EXACTLY ONCE:
 *   - Wise confirms delivery (`outgoing_payment_sent` — terminal success,
 *     see `mapWiseStateToPaymentStatus`) -> post the DEFERRED PAYOUT ledger
 *     debit now (idempotency key is the SAME `escrow-payout:<paymentId>`
 *     `dispatchWiseLeg` would have used had the outcome been immediately
 *     COMPLETED — so this can never double-post even if it somehow raced
 *     a direct confirmation) and mark the Payment CONFIRMED.
 *   - Wise confirms a terminal failure (`funds_refunded` / `cancelled` /
 *     `charged_back`) -> mark the Payment FAILED. NO ledger entry was ever
 *     posted for this row (the whole point of AMBIGUOUS handling), so
 *     there is nothing to re-credit — the reservation was never touched by
 *     this Payment and stays exactly as it was.
 *   - Still non-terminal (`bounced_back` / `processing` / etc.) -> no-op;
 *     re-checked next tick.
 *
 * KNOWN GAP (documented, not hidden): a payout that Wise eventually
 * confirms COMPLETED here consumes the reservation via the SAME
 * `postLedgerEntry` PAYOUT path `dispatchWiseLeg` uses — if the
 * reservation was already fully consumed/released by OTHER legs in the
 * meantime, this throws `ReservationOverdrawError` / a StaleEscrowVersion
 * retry, which this function surfaces as a CRITICAL alert rather than
 * silently losing the ledger trace (mirrors disburse.ts's own
 * `postPayoutLedgerEntries` fallback philosophy). A more complete fix
 * (reserving explicit AMBIGUOUS headroom) is a natural extension once U1's
 * round-2 reservation rework (reopen/un-consume primitives) lands.
 */
import { prisma } from "@/lib/prisma";
import { toNum, type MaybeDecimal } from "@/lib/money";
import { recordAlert } from "@/lib/alerts/record";
import { ALERT_SOURCES, ALERT_CODES } from "@/lib/alerts/registry";
import { postLedgerEntry } from "@/lib/escrow/ledger";
import {
  getWiseTransferStatusWithCredentials,
  type WiseCredentials,
} from "@/lib/payout/wise-payouts";
import { getPlatformWiseCredentials } from "@/lib/payout/platform-credentials";
import { mapWiseStateToPaymentStatus } from "@/lib/payout/wise-webhook";

export interface WiseReconcileResult {
  scanned: number;
  confirmed: number;
  failed: number;
  stillPending: number;
  skippedNotConfigured: boolean;
}

/**
 * Bounded per run — mirrors worker/escrow-disburse.ts's MAX_PER_TICK
 * convention so one slow run can't monopolize the worker loop.
 */
const MAX_PER_RUN = 100;

export async function reconcileEscrowWiseAmbiguousPayouts(): Promise<WiseReconcileResult> {
  const platformCreds = getPlatformWiseCredentials();
  if (!platformCreds.configured) {
    return { scanned: 0, confirmed: 0, failed: 0, stillPending: 0, skippedNotConfigured: true };
  }
  const creds: WiseCredentials = {
    token: platformCreds.value.apiToken,
    profileId: platformCreds.value.profileId,
    live: true,
  };

  // Stranded rows: SENT via the escrow Wise leg, with a transfer id
  // persisted (a transfer WAS created — AMBIGUOUS/create-then-lost-track),
  // but no ledger PAYOUT was ever posted for them. escrowReservation is not
  // null so this only ever touches escrow-router-dispatched Payments —
  // never a legacy brand-scoped Wise send (a totally separate lane with
  // its own hourly track backstop).
  const candidates = await prisma.payment.findMany({
    where: {
      status: "SENT",
      provider: "WISE",
      payCycle: { escrowReservation: { isNot: null } },
      transaction: { providerPayoutId: { not: null } },
    },
    select: {
      id: true,
      brandId: true,
      payCycleId: true,
      amount: true,
      transaction: { select: { providerPayoutId: true } },
    },
    take: MAX_PER_RUN,
  });

  let confirmed = 0;
  let failed = 0;
  let stillPending = 0;

  for (const payment of candidates) {
    const transferIdRaw = payment.transaction?.providerPayoutId;
    const transferId = transferIdRaw ? Number(transferIdRaw) : NaN;
    if (!Number.isFinite(transferId)) {
      stillPending += 1;
      continue;
    }

    const statusResult = await getWiseTransferStatusWithCredentials(creds, transferId);
    if (!statusResult) {
      stillPending += 1;
      continue;
    }

    const mapped = mapWiseStateToPaymentStatus(statusResult.status);
    if (mapped === "CONFIRMED") {
      await resolveConfirmed(payment);
      confirmed += 1;
    } else if (mapped === "FAILED") {
      await resolveFailed(payment, statusResult.status);
      failed += 1;
    } else {
      stillPending += 1;
    }
  }

  return {
    scanned: candidates.length,
    confirmed,
    failed,
    stillPending,
    skippedNotConfigured: false,
  };
}

async function resolveConfirmed(payment: {
  id: string;
  brandId: string | null;
  payCycleId: string | null;
  amount: MaybeDecimal;
}): Promise<void> {
  if (!payment.brandId || !payment.payCycleId) return; // detached row — nothing to reconcile against
  const reservation = await prisma.escrowReservation.findUnique({
    where: { payCycleId: payment.payCycleId },
    select: { id: true, escrowAccountId: true },
  });
  if (!reservation) return;

  const amountCents = Math.round(toNum(payment.amount) * 100);
  try {
    // Round 2: brandId is server-derived by postLedgerEntry (never a caller
    // input) — not passed here.
    await postLedgerEntry({
      escrowAccountId: reservation.escrowAccountId,
      type: "PAYOUT",
      amountCents: -amountCents,
      refType: "PAYOUT_TRANSFER",
      refId: payment.id,
      idempotencyKey: `escrow-payout:${payment.id}`,
      memo: `Escrow disbursement (WISE, deferred confirmation) — pay cycle ${payment.payCycleId}`,
      reservationId: reservation.id,
    });
  } catch (err: unknown) {
    await recordAlert({
      severity: "CRITICAL",
      source: ALERT_SOURCES.ESCROW_DISBURSEMENT,
      code: ALERT_CODES.ESCROW_PAYOUT_HELD,
      message: `Escrow Wise deferred-confirmation PAYOUT entry failed to post for payment ${payment.id} (Wise confirmed delivery but the ledger debit could not be recorded). MUST reconcile by hand: ${
        err instanceof Error ? err.message : String(err)
      }`,
      entityType: "payment",
      entityId: payment.id,
    });
    // Do not flip the Payment to CONFIRMED without its ledger entry —
    // leave SENT so the next run retries the ledger post (idempotent).
    return;
  }

  await prisma.payment.updateMany({
    where: { id: payment.id, status: "SENT" },
    data: { status: "CONFIRMED", confirmedAt: new Date() },
  });
}

async function resolveFailed(
  payment: { id: string },
  wiseStatus: string,
): Promise<void> {
  // No ledger entry was ever posted for an AMBIGUOUS row (that is the
  // entire point of AMBIGUOUS handling) — nothing to re-credit. The
  // reservation was never touched by this Payment.
  await prisma.payment.updateMany({
    where: { id: payment.id, status: "SENT" },
    data: {
      status: "FAILED",
      failureReason: `Wise confirmed a terminal failure after an AMBIGUOUS send outcome: ${wiseStatus}`,
    },
  });
  await recordAlert({
    severity: "ERROR",
    source: ALERT_SOURCES.ESCROW_DISBURSEMENT,
    code: ALERT_CODES.ESCROW_PAYOUT_HELD,
    message: `Escrow Wise payout for payment ${payment.id} resolved to a terminal FAILURE (${wiseStatus}) after an earlier AMBIGUOUS outcome. No money moved; retryable.`,
    entityType: "payment",
    entityId: payment.id,
  });
}
