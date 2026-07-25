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
 *   - At SETTLE: this wave's owedCents is consumed once
 *     (`maturity-settle:${settlementId}:${wave}`), so every payment it minted
 *     starts life ALREADY FUNDED — the reservation is drawn before any
 *     per-creator dispatch.
 *   - First dispatch SUCCESS: money already left at settle → NO ledger op.
 *   - Definitive dispatch FAILURE: post ONE reversal that credits this
 *     payment's cents back into the reservation (reopening it OPEN) and
 *     decrements lifetimePaidOutCents.
 *   - Retry (PATCH FAILED→PENDING): the reversal handed this payment's cents
 *     back to the reservation, so the retry must RE-CONSUME them — and it does
 *     so BEFORE the provider call, never after (see FUND-BEFORE-SEND below).
 *
 * ── FUND-BEFORE-SEND, and why the keys are ATTEMPT-SCOPED ──────────────────
 * Rolling settlement broke the old model's core assumption. It used to be true
 * that cents re-opened by a reversal had exactly ONE possible consumer — the
 * retry of the payment they belonged to — because a settlement was settled in
 * exactly one wave. Now a LATER wave can consume them first:
 * `evaluateMaturityWaveGate` tops up only the shortfall between the new wave's
 * owedCents and the reservation's `remaining`, and reversal-re-opened cents are
 * indistinguishable from free headroom. So a retry can find its funding GONE.
 *
 * Two consequences are encoded here:
 *
 *   1. The consume happens BEFORE the send, and a failed consume aborts the
 *      dispatch. Consuming afterwards meant the Wise transfer left Ripple's
 *      balance and only then threw `MaturityReservationNotOpenError` /
 *      `MaturityReservationOverdrawError` — a SENT row with a real
 *      providerPayoutId, no MATURITY_PAYOUT entry, and an escrow account that
 *      was never debited. Money must never move before the debit is recorded.
 *
 *   2. The idempotency keys carry an ATTEMPT INDEX. The old fixed keys
 *      (`maturity-reversal:${id}` / `maturity-payout-retry:${id}`) were only
 *      safe for ONE retry cycle: attempt 3's consume, and attempt 2's reversal,
 *      re-used a key that was already spent, so the ledger write silently
 *      no-opped — either stranding the payment's cents inside the reservation
 *      forever, or (far worse) letting a send proceed against a consume that
 *      never actually happened. Attempt N's pair is now
 *      `maturity-payout-retry:${id}:${N}` / `maturity-reversal:${id}:${N}`,
 *      and N is DERIVED FROM THE LEDGER ITSELF under the escrow-account lock
 *      (`countMaturityPaymentLegs`), so attempt N can never collide with
 *      attempt N-1.
 *
 * The count is deliberately key-AGNOSTIC — it filters on `refType`/`refId`, not
 * on the key shape — so rows written by the old un-suffixed scheme still count.
 * A payment that already carries a legacy `maturity-reversal:${id}` entry has
 * reversalCount 1, so its NEXT reversal is index 2 and cannot collide with it.
 *
 * That same count is the authoritative FUNDED/UNFUNDED state machine. Counting
 * the settle-time consume as an implicit +1, a payment is currently funded iff
 * `1 + consumeCount > reversalCount`. Both wrappers below re-derive it under the
 * lock and no-op when the requested move would be redundant — so "reverse a
 * payment that is already reversed" and "consume a payment that is already
 * funded" are state-guarded no-ops rather than key collisions. That is what
 * makes them safe to call unconditionally from any failure branch.
 *
 * NON-ESCROW maturity payments write ZERO escrow ledger entries: the brand pays
 * from its OWN Wise/PayPal credentials, exactly like the legacy per-Payment
 * manual payout.
 */
import { prisma } from "@/lib/prisma";
import { toNum } from "@/lib/money";
import { recipientFingerprint } from "@/lib/payout/recipient-fingerprint";
import { acquireEscrowAccountLock, ESCROW_TX_OPTIONS, type PrismaTx } from "@/lib/escrow/tx";
import { checkEscrowKillSwitch, type EscrowKillSwitchRefusal } from "@/lib/escrow/kill-switch";
import {
  DuplicateMaturityLedgerEntryError,
  postMaturityPayoutLedgerEntryInTx,
  postMaturityPayoutReversalLedgerEntryInTx,
} from "@/lib/escrow/maturity-reservation";

/**
 * EMERGENCY STOP for the ESCROW-BACKED maturity dispatch path.
 *
 * Why this exists separately from the disburse router's per-candidate check:
 * `app/api/brand/maturity-payments/[id]/payout/wise/route.ts` dispatches a
 * REAL platform-credentialed Wise transfer directly from a brand's "Pay Now"
 * click — Ripple's own money, moved on a Vercel request, never touching the
 * Railway worker. A kill switch the brand UI can walk around is not a kill
 * switch, so that route asks this before its atomic claim.
 *
 * SCOPE — escrow-backed dispatch ONLY, deliberately. A NON-escrow maturity
 * payout draws on the BRAND'S own Wise balance, not Ripple's treasury, and
 * already has its own global emergency stop (`getWiseAllSendsEnabled`,
 * checked fresh by that branch and again before funding). Widening THIS
 * switch over brand-funded money would make one control mean two different
 * things and would stop payouts an escrow incident has no business stopping.
 *
 * Call it BEFORE `claimMaturityPayment`, for the same reason the disburse
 * router checks before its claim: a refusal must leave the row untouched
 * (still PENDING/APPROVED, reservation untouched) so it pays normally once
 * the switch is lifted, with no half-claimed state to unwind.
 */
export async function assertEscrowMaturityDispatchAllowed(params: {
  maturityPaymentId: string;
  rail: "WISE" | "PAYPAL";
}): Promise<EscrowKillSwitchRefusal | null> {
  return checkEscrowKillSwitch({
    rail: `MATURITY_${params.rail}`,
    entityType: "payment",
    entityId: params.maturityPaymentId,
    context: { maturityPaymentId: params.maturityPaymentId, path: "maturity-dispatch" },
  });
}

/** `refType` every PER-PAYMENT escrow leg is stamped with. The settle-time
 * consume uses "PayCycleMaturitySettlement" instead, which is exactly what
 * keeps it out of the per-payment counts below. */
const MATURITY_PAYMENT_REF_TYPE = "PayCycleMaturityPayment";

/** Idempotency key for the reversal posted when an escrow-backed maturity
 * payout fails (definitively, or before its send ever happened). ATTEMPT-SCOPED
 * — see the file header: a fixed per-payment key silently no-ops on the second
 * failure and strands the payment's cents inside the reservation. */
export function maturityReversalKey(maturityPaymentId: string, attempt: number): string {
  return `maturity-reversal:${maturityPaymentId}:${attempt}`;
}

/** Idempotency key for the re-consume a retry posts BEFORE its send, drawing
 * back the cents a prior reversal returned to the reservation. ATTEMPT-SCOPED
 * for the same reason, and distinct from the settle-time consume
 * (`maturity-settle:${settlementId}:${wave}`). */
export function maturityRetryConsumeKey(maturityPaymentId: string, attempt: number): string {
  return `maturity-payout-retry:${maturityPaymentId}:${attempt}`;
}

/** This payment's own escrow legs, split by direction. Key-agnostic on purpose
 * (legacy un-suffixed entries carry the same refType/refId and must count), and
 * cheap: `EscrowLedgerEntry` is indexed on `[refType, refId]` and the row count
 * is bounded by how many times this one payout has been retried. */
async function countMaturityPaymentLegs(
  tx: PrismaTx,
  maturityPaymentId: string,
): Promise<{ consumeCount: number; reversalCount: number }> {
  const legs = await tx.escrowLedgerEntry.findMany({
    where: {
      refType: MATURITY_PAYMENT_REF_TYPE,
      refId: maturityPaymentId,
      type: { in: ["MATURITY_PAYOUT", "MATURITY_PAYOUT_REVERSAL"] },
    },
    select: { type: true },
  });
  let consumeCount = 0;
  let reversalCount = 0;
  for (const leg of legs) {
    if (leg.type === "MATURITY_PAYOUT") consumeCount += 1;
    else reversalCount += 1;
  }
  return { consumeCount, reversalCount };
}

/**
 * Is this payment's amount CURRENTLY drawn from the reservation?
 *
 * The settle-time consume funded it once (the implicit +1), every reversal
 * hands the cents back, every re-consume takes them again — and the two
 * strictly alternate, because a reversal only ever follows a claim and a claim
 * only ever follows a re-arm out of FAILED. So the whole state machine is a
 * comparison of two counts.
 */
function isFunded(counts: { consumeCount: number; reversalCount: number }): boolean {
  return 1 + counts.consumeCount > counts.reversalCount;
}

/** Outcome of {@link checkMaturityRearmEscrowHeadroomInTx}. */
export type MaturityRearmEscrowHeadroom =
  | {
      ok: true;
      /** `FUNDED` — the payment's escrow debit still stands (nothing reversed
       * it, or a crash landed the row in FAILED before the reversal), so the
       * retry will not consume anything and needs no headroom.
       * `NO_RESERVATION` — no reservation for this settlement, so dispatch will
       * take the non-escrow lane and touch no ledger.
       * `HEADROOM` — un-consumed cents cover this payment. */
      reason: "FUNDED" | "NO_RESERVATION" | "HEADROOM";
    }
  | { ok: false; remainingCents: number; requiredCents: number };

/**
 * Can the settlement's reservation still FUND this payment's next dispatch?
 *
 * Read-only, and takes NO lock of its own — it is meant to run inside a caller's
 * existing transaction (the PATCH re-arm guard's boundary-locked one). It is an
 * EARLINESS check, not the safety boundary: the authoritative refusal is the
 * pre-send consume in the dispatch route, which fails closed with zero money
 * moved. Its job is to turn "re-arm succeeds, then the retry 409s at dispatch"
 * into one honest refusal at the moment the owner asks.
 *
 * A FAILED escrow-backed row has normally had its cents reversed back into the
 * reservation, so they sit in `remaining` waiting for it. Under rolling
 * settlement a LATER WAVE can consume them first (see the file header), and
 * then there is nothing left to re-arm against.
 */
export async function checkMaturityRearmEscrowHeadroomInTx(
  tx: PrismaTx,
  params: { maturityPaymentId: string; settlementId: string; amountCents: number },
): Promise<MaturityRearmEscrowHeadroom> {
  const counts = await countMaturityPaymentLegs(tx, params.maturityPaymentId);
  // Still drawn from the reservation → the retry re-consumes nothing.
  if (isFunded(counts)) return { ok: true, reason: "FUNDED" };

  const reservation = await tx.escrowMaturityReservation.findUnique({
    where: { settlementId: params.settlementId },
    select: { amountCents: true, consumedCents: true, releasedCents: true },
  });
  if (!reservation) return { ok: true, reason: "NO_RESERVATION" };

  const remainingCents =
    reservation.amountCents - reservation.consumedCents - reservation.releasedCents;
  if (remainingCents < params.amountCents) {
    return { ok: false, remainingCents, requiredCents: params.amountCents };
  }
  return { ok: true, reason: "HEADROOM" };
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
  // NO `needsConsume` HINT — deliberately (round 5, FIX 3). This context is
  // loaded BEFORE the claim and OUTSIDE every lock, so any funded/unfunded flag
  // computed here is stale the instant it is returned. It used to gate the
  // dispatch route's pre-send consume, and a STALE FALSE skipped the debit
  // outright: R1 reads "funded", stalls; R0 fails definitively and posts its
  // reversal (row → FAILED); an owner PATCHes it back to PENDING; R1 resumes,
  // claims PENDING→SENT, skips the consume on its stale flag, and Wise sends
  // with no MATURITY_PAYOUT leg and no escrow debit. The gate bought nothing in
  // the true direction either, because
  // {@link consumeMaturityEscrowForRetryDispatch} re-derives `isFunded` under
  // `acquireEscrowAccountLock` and no-ops when funded. Callers must simply call
  // the consume unconditionally on the escrow-backed path and let that
  // under-lock check decide. Do not reintroduce a pre-lock hint here.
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
 * reservation. `amountCents` is this payment's own cents.
 *
 * ROUTING ONLY — it answers "escrow lane or non-escrow lane?" and nothing else.
 * It takes no lock and runs before the dispatch claim, so it must never be the
 * source of a funded/unfunded decision (see {@link MaturityEscrowContext}).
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
  return {
    escrowAccountId: reservation.escrowAccountId,
    settlementId: payment.settlementId,
    amountCents: maturityPaymentAmountCents(payment.amount),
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
 * Hand this payment's cents back to the reservation after an escrow-backed
 * dispatch failed: post the MATURITY_PAYOUT_REVERSAL entry, crediting them into
 * the reservation (reopening it OPEN) and decrementing lifetimePaidOutCents.
 *
 * STATE-GUARDED, not key-guarded. Under the escrow-account lock it re-derives
 * whether the payment is currently funded and returns `{ posted: false }`
 * without writing when it is not — so calling it on a payment whose cents are
 * ALREADY back (a retry that failed its fingerprint check before consuming
 * anything, say) cannot double-credit. That replaces the old fixed-key no-op,
 * which happened to be safe for the second call and silently WRONG for the
 * fourth: it also swallowed the reversal that attempt 2 genuinely owed,
 * stranding those cents in the reservation permanently.
 *
 * Safe to call unconditionally from any failure branch.
 */
export async function reopenMaturityEscrowOnFailure(params: {
  maturityPaymentId: string;
  escrowAccountId: string;
  settlementId: string;
  amountCents: number;
}): Promise<{ posted: boolean }> {
  return prisma.$transaction(async (tx) => {
    await acquireEscrowAccountLock(tx, params.escrowAccountId);
    const counts = await countMaturityPaymentLegs(tx, params.maturityPaymentId);
    if (!isFunded(counts)) return { posted: false };
    const key = maturityReversalKey(params.maturityPaymentId, counts.reversalCount + 1);
    const posted = await postMaturityPayoutReversalLedgerEntryInTx(tx, {
      escrowAccountId: params.escrowAccountId,
      settlementId: params.settlementId,
      amountCents: params.amountCents,
      idempotencyKey: key,
      refType: MATURITY_PAYMENT_REF_TYPE,
      refId: params.maturityPaymentId,
      memo: "maturity payout failed — reservation reopened",
    });
    // Round 5 (FIX 4): a duplicate short-circuits BEFORE the account and the
    // reservation are touched, so `{ posted: true }` here would claim a credit
    // that never happened. Unreachable while `reversalCount` is derived from
    // the same refType/refId legs the key is built from (both under this lock)
    // — raise rather than report success if that ever stops holding.
    if (posted.duplicate) {
      throw new DuplicateMaturityLedgerEntryError(
        key,
        `reversal for maturity payment ${params.maturityPaymentId}`,
      );
    }
    return { posted: true };
  }, ESCROW_TX_OPTIONS);
}

/**
 * Draw this payment's cents back OUT of the reservation so a retry can send.
 *
 * Called BEFORE the provider call, never after (see the file header). THROWS
 * when the reservation can no longer fund it — `MaturityReservationNotOpenError`
 * when a later wave consumed the row outright, `MaturityReservationOverdrawError`
 * when it left less than this payment needs. Both are the caller's signal to
 * abort the dispatch with NO send, which is the entire point: after the send
 * they were unrecoverable, because the money had already gone.
 *
 * State-guarded like its counterpart — an already-funded payment (a first
 * attempt, or a duplicate call) is a no-op rather than a second draw.
 */
export async function consumeMaturityEscrowForRetryDispatch(params: {
  maturityPaymentId: string;
  escrowAccountId: string;
  settlementId: string;
  amountCents: number;
}): Promise<{ posted: boolean }> {
  return prisma.$transaction(async (tx) => {
    await acquireEscrowAccountLock(tx, params.escrowAccountId);
    const counts = await countMaturityPaymentLegs(tx, params.maturityPaymentId);
    if (isFunded(counts)) return { posted: false };
    const key = maturityRetryConsumeKey(params.maturityPaymentId, counts.consumeCount + 1);
    const posted = await postMaturityPayoutLedgerEntryInTx(tx, {
      escrowAccountId: params.escrowAccountId,
      settlementId: params.settlementId,
      amountCents: params.amountCents,
      idempotencyKey: key,
      refType: MATURITY_PAYMENT_REF_TYPE,
      refId: params.maturityPaymentId,
      memo: "maturity payout retry — reservation re-consumed before send",
    });
    // Round 5 (FIX 4): THE dangerous direction. A duplicate returns without
    // debiting anything, so reporting `{ posted: true }` would hand the Wise
    // dispatch a green light to send against a draw that never happened —
    // precisely the send-without-debit class this PR exists to close. Raise
    // instead: the throw rolls this tx back and the route's catch reverts the
    // claim, alerts, and returns 409 with zero money moved.
    if (posted.duplicate) {
      throw new DuplicateMaturityLedgerEntryError(
        key,
        `retry consume for maturity payment ${params.maturityPaymentId}`,
      );
    }
    return { posted: true };
  }, ESCROW_TX_OPTIONS);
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
