/**
 * POST /api/brand/maturity-payments/[id]/payout/wise
 *
 * Triggers a Wise Business transfer for a PENDING/APPROVED
 * PayCycleMaturityPayment (the maturity-window equivalent of
 * app/api/brand/payments/[id]/payout/wise). A NEW, dedicated route family —
 * NOT a branch inside the hardened Payment route — so the money-moved Payment
 * paths stay untouched.
 *
 * Two dispatch modes, chosen by the FROZEN settlement state (see
 * lib/escrow/maturity-dispatch.ts:isEscrowBackedMaturityPayment), NOT the
 * campaign's live escrowEnabled flag:
 *   - ESCROW-BACKED (an EscrowMaturityReservation exists for the settlement):
 *     paid from RIPPLE'S OWN Wise profile (platform credentials) under the
 *     SAME "WISE" treasury lock + platform-balance pre-check the escrow
 *     disburse router uses. The money was pre-consumed from the reservation at
 *     settle time, so a first-attempt success posts NO ledger entry; a
 *     definitive failure posts a MATURITY_PAYOUT_REVERSAL that reopens the
 *     reservation; a successful RETRY (after a reversal) re-consumes it.
 *   - NON-ESCROW: paid from the BRAND'S OWN Wise credentials exactly like the
 *     legacy per-Payment manual lane (launch gate, kill-switch, per-brand
 *     manual spend reservation). ZERO escrow ledger writes.
 */
import { NextRequest, NextResponse } from "next/server";
import { requireBrandSession } from "@/lib/brand-auth";
import { prisma } from "@/lib/prisma";
import { toNum } from "@/lib/money";
import { decrypt } from "@/lib/encrypt";
import { createNotification } from "@/lib/notification-service";
import {
  sendWisePayout,
  sendWisePayoutWithCredentials,
  getWiseAvailableBalance,
  type WiseCredentials,
} from "@/lib/payout/wise-payouts";
import {
  acquireManualSpendReservation,
  commitReservation,
  releaseReservation,
} from "@/lib/payout/wise-spend-reservation";
import { blockIfCommunityOrg } from "@/lib/community";
import { guardAdminImpersonation } from "@/lib/admin/impersonation";
import { recordAlert } from "@/lib/alerts/record";
import { ALERT_SOURCES, ALERT_CODES } from "@/lib/alerts/registry";
import {
  assertPayoutLaunchAllowed,
  PayoutLaunchBlockedError,
} from "@/lib/payout/launch-gate";
import { getWiseAllSendsEnabled } from "@/lib/site-settings";
import { getPlatformWiseCredentials } from "@/lib/payout/platform-credentials";
import { checkPlatformWiseBalance } from "@/lib/escrow/treasury";
import { withTreasuryCheckLock } from "@/lib/escrow/disburse-lock";
import {
  getMaturityEscrowContext,
  claimMaturityPayment,
  revertMaturityClaim,
  freezeOrVerifyMaturityRecipientFingerprint,
  reopenMaturityEscrowOnFailure,
  consumeMaturityEscrowOnRetrySuccess,
  upsertMaturityPaymentTransaction,
  assertEscrowMaturityDispatchAllowed,
} from "@/lib/escrow/maturity-dispatch";

interface WisePayoutDetails {
  wiseEmail?: string;
  wisePaymentLink?: string;
  paypalEmail?: string;
}

function parsePayoutDetails(json: string): WisePayoutDetails | null {
  try {
    const parsed = JSON.parse(json);
    if (parsed && typeof parsed === "object") return parsed as WisePayoutDetails;
    return null;
  } catch {
    return null;
  }
}

export async function POST(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
): Promise<NextResponse> {
  const { brandId, teamRole, error } = await requireBrandSession();
  if (error) return error;

  // OWNER-only, same money-action stack as the per-Payment manual lane.
  if (teamRole !== "OWNER") {
    return NextResponse.json({ error: "Only owners can send a payout" }, { status: 403 });
  }
  const guarded = await guardAdminImpersonation();
  if (guarded) return guarded;
  const communityBlocked = await blockIfCommunityOrg(brandId!);
  if (communityBlocked) return communityBlocked;

  const { id: maturityPaymentId } = await params;

  // ── Load the maturity payment ─────────────────────────────────────────────
  const payment = await prisma.payCycleMaturityPayment.findFirst({
    where: { id: maturityPaymentId, brandId: brandId! },
    include: { creator: { select: { id: true, name: true, email: true } } },
  });
  if (!payment) {
    return NextResponse.json({ error: "Maturity payment not found" }, { status: 404 });
  }

  // Detached row (creator deleted → creatorId SET NULL): audit-only, never payable.
  if (!payment.creatorId || !payment.creator) {
    return NextResponse.json(
      { error: "This payment's creator account no longer exists." },
      { status: 409 },
    );
  }
  // Never move real money on an org-root self-payment.
  if (payment.creatorId && payment.brandId && payment.creatorId === payment.brandId) {
    return NextResponse.json({ error: "This payment is not payable." }, { status: 422 });
  }
  if (payment.status !== "PENDING" && payment.status !== "APPROVED") {
    return NextResponse.json(
      { error: `Payment is in status ${payment.status} and cannot be paid out` },
      { status: 409 },
    );
  }
  // Belt-and-braces USD guard (the send always ships "USD").
  if (payment.currency !== "USD") {
    return NextResponse.json(
      { error: "This payment is not denominated in USD and cannot be paid out." },
      { status: 422 },
    );
  }

  // ── Load CreatorPayoutInfo (must be WISE with a wiseEmail) ─────────────────
  const payoutInfo = await prisma.creatorPayoutInfo.findUnique({
    where: { creatorId_brandId: { creatorId: payment.creatorId, brandId: brandId! } },
  });
  if (!payoutInfo) {
    return NextResponse.json(
      { error: "Creator has not provided payout details for this brand" },
      { status: 400 },
    );
  }
  if (payoutInfo.method !== "WISE") {
    return NextResponse.json(
      { error: `Creator's preferred payout method is ${payoutInfo.method}, not WISE` },
      { status: 400 },
    );
  }
  let details: WisePayoutDetails | null;
  try {
    details = parsePayoutDetails(decrypt(payoutInfo.details));
  } catch {
    return NextResponse.json(
      { error: "Unable to read creator payout details. Ask the creator to re-enter them" },
      { status: 500 },
    );
  }
  const wiseEmail = details?.wiseEmail?.trim();
  if (!wiseEmail) {
    return NextResponse.json({ error: "Creator has not provided a Wise email" }, { status: 400 });
  }
  const recipientName = payment.creator.name?.trim() || payment.creator.email || "Creator";
  const amountCents = Math.round(toNum(payment.amount) * 100);

  // Escrow-backed detection FROM the frozen settlement state.
  const escrow = await getMaturityEscrowContext(maturityPaymentId);

  if (escrow) {
    return dispatchEscrowBackedWise({
      maturityPaymentId,
      brandId: brandId!,
      creatorId: payment.creatorId,
      wiseEmail,
      recipientName,
      amountCents,
      amountUsd: toNum(payment.amount),
      escrow,
    });
  }

  return dispatchNonEscrowWise({
    maturityPaymentId,
    brandId: brandId!,
    creatorId: payment.creatorId,
    wiseEmail,
    wisePaymentLink: details?.wisePaymentLink,
    recipientName,
    amountCents,
    amountUsd: toNum(payment.amount),
  });
}

// ───────────────────────────────────────────────────────────────────────────
// ESCROW-BACKED: platform credentials, "WISE" treasury lock, escrow ledger.
// ───────────────────────────────────────────────────────────────────────────
async function dispatchEscrowBackedWise(p: {
  maturityPaymentId: string;
  brandId: string;
  creatorId: string;
  wiseEmail: string;
  recipientName: string;
  amountCents: number;
  amountUsd: number;
  escrow: NonNullable<Awaited<ReturnType<typeof getMaturityEscrowContext>>>;
}): Promise<NextResponse> {
  // ── EMERGENCY STOP ── This route moves RIPPLE'S OWN money on a brand's
  // click, bypassing the Railway worker entirely, so it must consult the same
  // switch the disburse router does — a kill switch the brand UI can route
  // around is not a kill switch. Asked BEFORE the claim (and before the
  // balance probe), so a refusal leaves the row PENDING and the reservation
  // untouched; it pays normally once the switch is lifted.
  const stopped = await assertEscrowMaturityDispatchAllowed({
    maturityPaymentId: p.maturityPaymentId,
    rail: "WISE",
  });
  if (stopped) {
    return NextResponse.json(
      {
        error:
          "Payouts are temporarily paused by Ripple. No money was sent and nothing about this payment changed — it will be paid once payouts resume.",
        reason: "ESCROW_KILL_SWITCH",
      },
      { status: 503 },
    );
  }

  // Physical platform-balance pre-check under the SAME "WISE" treasury lock the
  // escrow disburse router serializes on — never send unless Ripple's own Wise
  // cash covers it. Unknown/short balance HOLDS: no claim, payment stays
  // PENDING (still committed in escrow), retryable.
  const decision = await withTreasuryCheckLock("WISE", async () => {
    const balance = await checkPlatformWiseBalance(p.amountCents);
    return balance.ok
      ? { proceed: true as const }
      : { proceed: false as const, reason: balance.reason };
  });
  if (!decision.proceed) {
    await recordAlert({
      severity: "CRITICAL",
      source: ALERT_SOURCES.ESCROW_DISBURSEMENT,
      code: ALERT_CODES.ESCROW_TREASURY_SHORT,
      message: `Escrow-backed maturity Wise payout ${p.maturityPaymentId} HELD: platform Wise balance ${decision.reason} for ${p.amountCents}c. No money moved; row left PENDING for retry.`,
      entityType: "payment",
      entityId: p.maturityPaymentId,
      context: { maturityPaymentId: p.maturityPaymentId, reason: decision.reason },
    });
    return NextResponse.json(
      {
        error:
          "This payout is temporarily on hold — Ripple's Wise treasury balance could not cover it right now. No money was sent. Try again shortly.",
        reason: decision.reason,
      },
      { status: 409 },
    );
  }

  const platformCreds = getPlatformWiseCredentials();
  if (!platformCreds.configured) {
    // Unreachable after an ok balance check (which requires configured creds) —
    // defense in depth.
    return NextResponse.json(
      { error: "Ripple's Wise treasury is not configured for payouts.", reason: "NOT_CONFIGURED" },
      { status: 409 },
    );
  }
  const creds: WiseCredentials = {
    token: platformCreds.value.apiToken,
    profileId: platformCreds.value.profileId,
    live: true,
  };

  // Atomic claim — PENDING/APPROVED → SENT — before any provider call.
  const claimed = await claimMaturityPayment(p.maturityPaymentId, "WISE");
  if (!claimed) {
    return NextResponse.json(
      { error: "Payment is already being processed or has changed state" },
      { status: 409 },
    );
  }

  // Freeze-on-first-dispatch / verify-on-retry the payout destination.
  const fingerprintCheck = await freezeOrVerifyMaturityRecipientFingerprint({
    maturityPaymentId: p.maturityPaymentId,
    method: "WISE",
    wiseEmail: p.wiseEmail,
  });
  if (!fingerprintCheck.ok) {
    await revertMaturityClaim({
      maturityPaymentId: p.maturityPaymentId,
      failureReason: fingerprintCheck.reason,
    });
    // Money never left, but the settle-time consume still stands — reopen the
    // reservation (idempotent) so the ledger un-commits this creator's cents.
    await reopenMaturityEscrowOnFailure({
      maturityPaymentId: p.maturityPaymentId,
      escrowAccountId: p.escrow.escrowAccountId,
      settlementId: p.escrow.settlementId,
      amountCents: p.escrow.amountCents,
    });
    return NextResponse.json({ error: fingerprintCheck.reason }, { status: 409 });
  }

  const result = await sendWisePayoutWithCredentials(creds, {
    paymentId: p.maturityPaymentId,
    recipientEmail: p.wiseEmail,
    recipientName: p.recipientName,
    amount: p.amountUsd,
    currency: "USD",
  });

  if (result.ok) {
    const transferIdStr = result.transferId != null ? String(result.transferId) : "";
    await prisma.payCycleMaturityPayment.update({
      where: { id: p.maturityPaymentId },
      data: { providerPayoutId: transferIdStr || null, failureReason: null },
    });
    await upsertMaturityPaymentTransaction({
      maturityPaymentId: p.maturityPaymentId,
      provider: "WISE",
      providerPayoutId: transferIdStr,
      providerStatus: "SENT",
      responsePayload: {
        transferId: result.transferId,
        quoteId: result.quoteId,
        recipientId: result.recipientId,
      },
    });
    // First-attempt success needs NO ledger op (money consumed at settle). A
    // success AFTER a prior reversal must RE-CONSUME the reopened reservation.
    if (p.escrow.alreadyReversed) {
      await consumeMaturityEscrowOnRetrySuccess({
        maturityPaymentId: p.maturityPaymentId,
        escrowAccountId: p.escrow.escrowAccountId,
        settlementId: p.escrow.settlementId,
        amountCents: p.escrow.amountCents,
      });
    }
    await createNotification({
      userId: p.creatorId,
      type: "PAYOUT_SENT",
      title: "Your payout is on the way!",
      body: `$${p.amountUsd.toFixed(2)} USD has been sent to your Wise account.`,
      linkUrl: `/creator/payments`,
    });
    return NextResponse.json({
      ok: true,
      maturityPaymentId: p.maturityPaymentId,
      status: "SENT",
      transferId: result.transferId,
    });
  }

  const failureReason = result.error ?? "Unknown Wise error";

  // AMBIGUOUS (or a create-failure that still returned a transferId): outcome
  // genuinely unknown / a transfer WAS created — leave the row SENT for
  // reconciliation, NO reversal (money may have moved). Never guess FAILED.
  if (result.fundingOutcome === "AMBIGUOUS" || result.transferId != null) {
    await upsertMaturityPaymentTransaction({
      maturityPaymentId: p.maturityPaymentId,
      provider: "WISE",
      providerPayoutId: result.transferId != null ? String(result.transferId) : "",
      providerStatus: "FUNDING_INDETERMINATE",
      responsePayload: { error: failureReason },
    });
    await recordAlert({
      severity: "ERROR",
      source: ALERT_SOURCES.ESCROW_DISBURSEMENT,
      code: ALERT_CODES.ESCROW_PAYOUT_HELD,
      message: `Escrow-backed maturity Wise payout ${p.maturityPaymentId} has an INDETERMINATE outcome (${failureReason}). Left SENT for reconciliation — no reversal posted.`,
      entityType: "payment",
      entityId: p.maturityPaymentId,
      context: { maturityPaymentId: p.maturityPaymentId, transferId: result.transferId ?? null },
    });
    return NextResponse.json(
      { ok: true, maturityPaymentId: p.maturityPaymentId, status: "SENT", reconciling: true },
      { status: 202 },
    );
  }

  // Definitive REJECTED (or pre-transfer failure, no transferId): money never
  // moved → FAILED + reopen the reservation (idempotent).
  await revertMaturityClaim({ maturityPaymentId: p.maturityPaymentId, failureReason });
  await reopenMaturityEscrowOnFailure({
    maturityPaymentId: p.maturityPaymentId,
    escrowAccountId: p.escrow.escrowAccountId,
    settlementId: p.escrow.settlementId,
    amountCents: p.escrow.amountCents,
  });
  await upsertMaturityPaymentTransaction({
    maturityPaymentId: p.maturityPaymentId,
    provider: "WISE",
    providerPayoutId: result.transferId != null ? String(result.transferId) : "",
    providerStatus: "FAILED",
    responsePayload: { error: failureReason },
  });
  await recordAlert({
    severity: "ERROR",
    source: ALERT_SOURCES.ESCROW_DISBURSEMENT,
    code: ALERT_CODES.ESCROW_PAYOUT_HELD,
    message: `Escrow-backed maturity Wise payout ${p.maturityPaymentId} DEFINITIVELY rejected (${failureReason}). Marked FAILED; reservation reopened; no money moved.`,
    entityType: "payment",
    entityId: p.maturityPaymentId,
    context: { maturityPaymentId: p.maturityPaymentId, errorCode: result.errorCode ?? null },
  });
  return NextResponse.json({ error: failureReason, maturityPaymentId: p.maturityPaymentId }, {
    status: 502,
  });
}

// ───────────────────────────────────────────────────────────────────────────
// NON-ESCROW: brand credentials, launch gate + kill-switch + manual spend
// reservation, ZERO escrow ledger writes.
// ───────────────────────────────────────────────────────────────────────────
async function dispatchNonEscrowWise(p: {
  maturityPaymentId: string;
  brandId: string;
  creatorId: string;
  wiseEmail: string;
  wisePaymentLink?: string;
  recipientName: string;
  amountCents: number;
  amountUsd: number;
}): Promise<NextResponse> {
  // Launch gate (MANUAL_WISE allowlist), fail-closed.
  try {
    await assertPayoutLaunchAllowed(p.brandId, "MANUAL_WISE");
  } catch (err) {
    if (err instanceof PayoutLaunchBlockedError) {
      return NextResponse.json({ error: err.message, reason: err.reason }, { status: 403 });
    }
    throw err;
  }

  // Global Wise emergency stop, read FRESH.
  if (!(await getWiseAllSendsEnabled({ fresh: true }))) {
    return NextResponse.json(
      { error: "Wise payouts are temporarily paused. Try again shortly." },
      { status: 403 },
    );
  }

  // Per-brand spend serialization: reserve this amount under the advisory lock.
  const balanceProbe = await getWiseAvailableBalance(p.brandId, "USD");
  const availableBalanceCents = balanceProbe.ok
    ? Math.round(balanceProbe.availableUsd * 100)
    : null;
  const reservation = await acquireManualSpendReservation({
    brandId: p.brandId,
    paymentId: p.maturityPaymentId,
    amountCents: p.amountCents,
    availableBalanceCents,
  });
  if (!reservation.ok) {
    const requiredUsd = (p.amountCents / 100).toFixed(2);
    return NextResponse.json(
      {
        error:
          reservation.reason === "unknown_balance"
            ? "We couldn't confirm your Wise balance, so no payout was sent. Check your Wise connection and try again."
            : `Your available Wise balance is short of the $${requiredUsd} needed for this payout. No money was sent — top up your Wise balance and try again.`,
        reason: reservation.reason,
      },
      { status: 409 },
    );
  }

  // Atomic claim.
  const claimed = await claimMaturityPayment(p.maturityPaymentId, "WISE");
  if (!claimed) {
    await releaseReservation(reservation.reservationId);
    return NextResponse.json(
      { error: "Payment is already being processed or has changed state" },
      { status: 409 },
    );
  }

  // Freeze-on-first-dispatch / verify-on-retry.
  const fingerprintCheck = await freezeOrVerifyMaturityRecipientFingerprint({
    maturityPaymentId: p.maturityPaymentId,
    method: "WISE",
    wiseEmail: p.wiseEmail,
  });
  if (!fingerprintCheck.ok) {
    await revertMaturityClaim({
      maturityPaymentId: p.maturityPaymentId,
      failureReason: fingerprintCheck.reason,
    });
    await releaseReservation(reservation.reservationId);
    return NextResponse.json({ error: fingerprintCheck.reason }, { status: 409 });
  }

  const result = await sendWisePayout(
    p.brandId,
    {
      paymentId: p.maturityPaymentId,
      recipientEmail: p.wiseEmail,
      recipientWiseLink: p.wisePaymentLink,
      recipientName: p.recipientName,
      amount: p.amountUsd,
      currency: "USD",
    },
    {
      onTransferCreated: async (transferId, environment) => {
        const idStr = String(transferId);
        await prisma.payCycleMaturityPayment.update({
          where: { id: p.maturityPaymentId },
          data: { providerPayoutId: idStr },
        });
        await upsertMaturityPaymentTransaction({
          maturityPaymentId: p.maturityPaymentId,
          provider: "WISE",
          providerPayoutId: idStr,
          providerStatus: "CREATED",
          responsePayload: { transferId, environment },
        });
      },
      beforeFund: () => getWiseAllSendsEnabled({ fresh: true }),
    },
  );

  if (!result.ok) {
    const failureReason = result.error ?? "Unknown Wise error";

    // Kill-switch flipped OFF between create and fund — transfer created, left
    // SENT for reconciliation. Commit the hold (money may move).
    if (result.haltedBeforeFund && result.transferId != null) {
      await commitReservation(reservation.reservationId);
      return NextResponse.json(
        { ok: true, maturityPaymentId: p.maturityPaymentId, status: "SENT", reconciling: true, halted: true },
        { status: 202 },
      );
    }

    // AMBIGUOUS after the transfer was created — outcome unknown, leave SENT.
    if (result.fundingOutcome === "AMBIGUOUS" && result.transferId != null) {
      const transferIdStr = String(result.transferId);
      await prisma.payCycleMaturityPayment.update({
        where: { id: p.maturityPaymentId },
        data: { providerPayoutId: transferIdStr },
      });
      await upsertMaturityPaymentTransaction({
        maturityPaymentId: p.maturityPaymentId,
        provider: "WISE",
        providerPayoutId: transferIdStr,
        providerStatus: "FUNDING_INDETERMINATE",
        responsePayload: { error: failureReason },
      });
      await recordAlert({
        severity: "ERROR",
        source: ALERT_SOURCES.API_BRAND_WISE_PAYOUT,
        code: ALERT_CODES.WISE_FUND_INDETERMINATE,
        message: `Maturity payment ${p.maturityPaymentId}: manual Wise payout funding INDETERMINATE (${failureReason}) after transfer ${transferIdStr}. Left SENT for reconciliation; creator NOT notified.`,
        entityType: "payment",
        entityId: p.maturityPaymentId,
        context: { maturityPaymentId: p.maturityPaymentId, brandId: p.brandId, transferId: result.transferId },
      });
      await commitReservation(reservation.reservationId);
      return NextResponse.json(
        { ok: true, maturityPaymentId: p.maturityPaymentId, status: "SENT", reconciling: true },
        { status: 202 },
      );
    }

    // Definitive REJECTED / create failure → FAILED, release the hold.
    await revertMaturityClaim({ maturityPaymentId: p.maturityPaymentId, failureReason });
    await upsertMaturityPaymentTransaction({
      maturityPaymentId: p.maturityPaymentId,
      provider: "WISE",
      providerPayoutId: result.transferId != null ? String(result.transferId) : "",
      providerStatus: "FAILED",
      responsePayload: { error: failureReason },
    });
    if (result.fundingOutcome === "REJECTED") {
      await recordAlert({
        severity: "ERROR",
        source: ALERT_SOURCES.API_BRAND_WISE_PAYOUT,
        code: ALERT_CODES.WISE_FUND_REJECTED,
        message: `Maturity payment ${p.maturityPaymentId}: Wise DEFINITIVELY rejected funding (${failureReason}${result.errorCode ? `, errorCode ${result.errorCode}` : ""}). Marked FAILED; no money moved.`,
        entityType: "payment",
        entityId: p.maturityPaymentId,
        context: { maturityPaymentId: p.maturityPaymentId, brandId: p.brandId, errorCode: result.errorCode ?? null },
      });
    }
    await createNotification({
      userId: p.brandId,
      type: "PAYOUT_FAILED",
      title: "Wise payout failed",
      body: `Maturity payout to creator could not be sent: ${failureReason}`,
      linkUrl: `/brand/payments`,
    });
    await releaseReservation(reservation.reservationId);
    return NextResponse.json({ error: failureReason, maturityPaymentId: p.maturityPaymentId }, {
      status: 502,
    });
  }

  const transferIdStr = result.transferId != null ? String(result.transferId) : "";
  await prisma.payCycleMaturityPayment.update({
    where: { id: p.maturityPaymentId },
    data: { providerPayoutId: transferIdStr || null, failureReason: null },
  });
  await upsertMaturityPaymentTransaction({
    maturityPaymentId: p.maturityPaymentId,
    provider: "WISE",
    providerPayoutId: transferIdStr,
    providerStatus: "SENT",
    responsePayload: {
      transferId: result.transferId,
      quoteId: result.quoteId,
      recipientId: result.recipientId,
    },
  });
  await commitReservation(reservation.reservationId);
  await createNotification({
    userId: p.creatorId,
    type: "PAYOUT_SENT",
    title: "Your payout is on the way!",
    body: `$${p.amountUsd.toFixed(2)} USD has been sent to your Wise account.`,
    linkUrl: `/creator/payments`,
  });
  return NextResponse.json({
    ok: true,
    maturityPaymentId: p.maturityPaymentId,
    status: "SENT",
    transferId: result.transferId,
  });
}
