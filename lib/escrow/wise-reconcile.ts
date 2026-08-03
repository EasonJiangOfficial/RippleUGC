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
 * STRANDED ROWS WITH NO PROVIDER ID. The candidate query used to require
 * `transaction.providerPayoutId != null`, which made this module structurally
 * incapable of selecting the rows most in need of rescue: an escrow Wise send
 * that left the row SENT with no id persisted anywhere. Those rows were
 * invisible to the one job that exists to find them. They are now selected by a
 * SECOND, separate query and reported — but NEVER acted on, because acting
 * would mean guessing.
 *
 * Why guessing is not allowed here, and what the database can and cannot tell
 * us. A SENT escrow Wise row with no provider id is one of two things:
 *   (a) a transfer WAS created and we lost track of its outcome, or
 *   (b) no transfer was ever created (the process died during recipient/quote
 *       creation, before Wise had been asked for anything).
 * (a) means real money may be in flight; (b) means none is. Treating (b) as (a)
 * strands a payment forever; treating (a) as (b) FAILs a row whose money left.
 * NOTHING PERSISTED IN THE DATABASE DISTINGUISHES THEM — the router's only
 * record of intent is the `SENT` status itself, which both cases share.
 *
 * The distinction is nonetheless recoverable, and needs NO schema change: Wise
 * transfers are created with a `customerTransactionId` that is a PURE
 * DETERMINISTIC function of the paymentId (sha256 -> UUIDv4 shape, see
 * `customerTransactionIdFor` in lib/payout/wise-payouts.ts). Asking Wise
 * whether a transfer exists under that id answers (a)-vs-(b) authoritatively.
 * Automating it needs two things that live in lib/payout/wise-payouts.ts — that
 * private helper exported, and a find-by-customerTransactionId lookup — which
 * is owned by another change in flight, so this module surfaces the derived key
 * in its alert (see `escrowWiseCustomerTransactionId`) and leaves the lookup to
 * an operator rather than shipping a guess. That export + lookup is the whole
 * of the follow-up.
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
import crypto from "crypto";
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
  /**
   * SENT escrow Wise rows carrying NO provider transfer id anywhere — the
   * strand this module used to be blind to. Counted and alerted, never acted
   * on: see the file header for why the database cannot tell "created, outcome
   * unknown" from "never created".
   */
  strandedNoProviderId: number;
  skippedNotConfigured: boolean;
}

/**
 * Bounded per run — mirrors worker/escrow-disburse.ts's MAX_PER_TICK
 * convention so one slow run can't monopolize the worker loop.
 */
const MAX_PER_RUN = 100;

/** Cap on how many stranded payment ids one alert enumerates. */
const MAX_STRANDED_IDS_IN_ALERT = 20;

/**
 * Recomputes the `customerTransactionId` Wise's transfer-create call used for a
 * payment, so an operator resolving a stranded row can search Wise for it.
 *
 * This MIRRORS the private `customerTransactionIdFor` in
 * lib/payout/wise-payouts.ts (deterministic sha256(paymentId) reshaped as a
 * UUID v4). It is duplicated rather than imported ONLY because that file is
 * owned by another change in flight and cannot be edited to export it; the
 * follow-up is to export the original and delete this copy. The duplication is
 * pinned by a test that drives the REAL client with a mocked fetch and asserts
 * the id it puts on the wire equals this function's output — so a divergence
 * fails the suite instead of silently printing a key that finds nothing.
 */
export function escrowWiseCustomerTransactionId(paymentId: string): string {
  const hash = crypto.createHash("sha256").update(paymentId).digest("hex");
  const p1 = hash.slice(0, 8);
  const p2 = hash.slice(8, 12);
  const p3 = "4" + hash.slice(13, 16);
  const yHexRaw = parseInt(hash.slice(16, 17), 16);
  const yHex = ((yHexRaw & 0x3) | 0x8).toString(16);
  const p4 = yHex + hash.slice(17, 20);
  const p5 = hash.slice(20, 32);
  return `${p1}-${p2}-${p3}-${p4}-${p5}`;
}

export async function reconcileEscrowWiseAmbiguousPayouts(): Promise<WiseReconcileResult> {
  const platformCreds = getPlatformWiseCredentials();
  if (!platformCreds.configured) {
    return {
      scanned: 0,
      confirmed: 0,
      failed: 0,
      stillPending: 0,
      strandedNoProviderId: 0,
      skippedNotConfigured: true,
    };
  }
  const creds: WiseCredentials = {
    token: platformCreds.value.apiToken,
    profileId: platformCreds.value.profileId,
    live: true,
  };

  // Rows this run can RESOLVE: SENT via the escrow Wise leg with a transfer id
  // persisted somewhere (a transfer WAS created — AMBIGUOUS/create-then-
  // lost-track), and no ledger PAYOUT posted for them yet. escrowReservation is
  // not null so this only ever touches escrow-router-dispatched Payments —
  // never a legacy brand-scoped Wise send (a totally separate lane with its own
  // hourly track backstop).
  //
  // The id is read from EITHER row: `dispatchWiseLeg`'s pre-fund hook writes
  // both `Payment.providerPayoutId` and `PaymentTransaction.providerPayoutId`,
  // but rows persisted before that hook existed carry only one of them, and a
  // partially-applied write must not hide a live transfer from this poll.
  const ID_PRESENT = [
    { transaction: { providerPayoutId: { not: null } } },
    { providerPayoutId: { not: null } },
  ];
  const ESCROW_WISE_SENT = {
    status: "SENT" as const,
    provider: "WISE",
    payCycle: { escrowReservation: { isNot: null } },
  };

  // ── WHY THE orderBy IS LOAD-BEARING, NOT COSMETIC ────────────────────────
  // The candidate set is SELF-REPLENISHING: the loop below leaves a row that
  // maps to neither CONFIRMED nor FAILED exactly as it found it (`stillPending`
  // — it stays SENT), and lib/payout/wise-batch.ts documents that a state like
  // `incoming_payment_waiting` maps back to a non-terminal SENT INDEFINITELY.
  // So the pool of unresolvable rows is real and it grows. With `take: 100` and
  // NO ordering key, Postgres is free to hand back the SAME 100 unresolvable
  // rows on every tick forever, and a genuinely-delivered payout ranked #101
  // never reaches `resolveConfirmed` — the ONLY writer of the deferred
  // `escrow-payout:<paymentId>` PAYOUT ledger entry. Real cash leaves the Wise
  // balance while the reservation is never consumed.
  //
  // Oldest-sent-first is the ordering that matches WHY a row is in the set.
  // `sentAt` is nullable (legacy/partially-written rows), and those are the
  // MOST stranded, so they sort FIRST rather than being pushed behind every
  // dated row by Postgres's default NULLS LAST. `id` breaks ties so the scan is
  // a total order and successive ticks advance deterministically.
  const candidates = await prisma.payment.findMany({
    where: { ...ESCROW_WISE_SENT, OR: ID_PRESENT },
    select: {
      id: true,
      brandId: true,
      payCycleId: true,
      amount: true,
      providerPayoutId: true,
      transaction: { select: { providerPayoutId: true } },
    },
    orderBy: [{ sentAt: { sort: "asc", nulls: "first" } }, { id: "asc" }],
    take: MAX_PER_RUN,
  });

  // Rows this run can only REPORT. Queried SEPARATELY, not merged into the
  // scan above, for two reasons: a growing pile of unresolvable rows must never
  // consume the MAX_PER_RUN budget that resolvable ones need, and keeping them
  // in their own result set makes it structurally impossible for the resolve
  // loop below to touch one by accident.
  const stranded = await prisma.payment.findMany({
    where: {
      ...ESCROW_WISE_SENT,
      providerPayoutId: null,
      OR: [{ transaction: { is: null } }, { transaction: { providerPayoutId: null } }],
    },
    select: { id: true, payCycleId: true },
    // Same reason as the candidate scan: a capped read with no ordering key
    // reports a non-deterministic slice, so the alert below could name a
    // different 20 payments every tick while never mentioning the oldest.
    orderBy: [{ sentAt: { sort: "asc", nulls: "first" } }, { id: "asc" }],
    take: MAX_PER_RUN,
  });

  let confirmed = 0;
  let failed = 0;
  let stillPending = 0;

  for (const payment of candidates) {
    const transferIdRaw = payment.transaction?.providerPayoutId ?? payment.providerPayoutId;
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

  // ONE aggregate alert per run, not one per row: this job runs on the worker
  // loop, so per-row alerting would emit the same CRITICAL every few minutes
  // forever and train an operator to ignore it. No status is changed and no
  // ledger entry is posted for ANY of these — see the file header.
  if (stranded.length > 0) {
    const shown = stranded.slice(0, MAX_STRANDED_IDS_IN_ALERT);
    await recordAlert({
      severity: "CRITICAL",
      source: ALERT_SOURCES.ESCROW_DISBURSEMENT,
      code: ALERT_CODES.ESCROW_PAYOUT_HELD,
      message:
        `${stranded.length} escrow Wise payment(s) are SENT with NO Wise transfer id persisted — ` +
        `real money may be in flight with nothing to poll. This job CANNOT resolve them: the ` +
        `database cannot tell a created-but-unknown-outcome transfer from one that was never ` +
        `created, and guessing either way loses money or strands a creator. Resolve by hand: for ` +
        `each payment, search Wise for the transfer whose customerTransactionId is listed below ` +
        `(it is derived deterministically from the payment id). If Wise has it, poll its state ` +
        `and settle the row; if Wise does not, the transfer was never created and the row is ` +
        `safe to FAIL and retry.`,
      entityType: "payment",
      entityId: shown[0]!.id,
      context: {
        strandedCount: stranded.length,
        shownCount: shown.length,
        stranded: shown.map((p) => ({
          paymentId: p.id,
          payCycleId: p.payCycleId,
          customerTransactionId: escrowWiseCustomerTransactionId(p.id),
        })),
      },
    });
  }

  // SATURATION = the starvation signal. Ordering guarantees the oldest rows are
  // polled first, but it cannot create budget: if every one of MAX_PER_RUN
  // candidates came back non-terminal, the run resolved NOTHING and there may be
  // resolvable rows beyond the cap that this job structurally cannot reach. That
  // is the condition under which a delivered payout's PAYOUT ledger entry is
  // being delayed indefinitely, and it is invisible from the result counters
  // alone. One alert per run (this job runs on the worker loop).
  if (stillPending >= MAX_PER_RUN) {
    await recordAlert({
      severity: "WARN",
      source: ALERT_SOURCES.ESCROW_DISBURSEMENT,
      code: ALERT_CODES.ESCROW_PAYOUT_HELD,
      message:
        `The escrow Wise AMBIGUOUS reconciler spent its ENTIRE ${MAX_PER_RUN}-row budget on ` +
        `payments that are still non-terminal at Wise, so it resolved none this run. Rows are ` +
        `polled oldest-sent-first, but any resolvable payment ranked beyond the cap cannot be ` +
        `reached until this backlog drains — and a payout Wise has already delivered stays SENT ` +
        `with NO PAYOUT ledger entry, leaving its escrow reservation unconsumed. Check whether ` +
        `these transfers are genuinely stuck at Wise (e.g. incoming_payment_waiting) before ` +
        `raising the per-run cap.`,
      entityType: "payCycle",
      entityId: candidates[0]?.payCycleId ?? candidates[0]?.id ?? "unknown",
      context: {
        maxPerRun: MAX_PER_RUN,
        scanned: candidates.length,
        stillPending,
        confirmed,
        failed,
      },
    });
  }

  return {
    scanned: candidates.length,
    confirmed,
    failed,
    stillPending,
    strandedNoProviderId: stranded.length,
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
