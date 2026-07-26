/**
 * POST /api/brand/maturity-payments/[id]/payout/paypal
 *
 * Triggers a PayPal Payouts call for a PENDING/APPROVED
 * PayCycleMaturityPayment (the maturity-window equivalent of
 * app/api/brand/payments/[id]/payout/paypal). A NEW dedicated route — NOT a
 * branch inside the hardened Payment route.
 *
 * Two dispatch modes, chosen by the FROZEN settlement state (see
 * lib/escrow/maturity-dispatch.ts:isEscrowBackedMaturityPayment), exactly like
 * the maturity WISE sibling:
 *   - ESCROW-BACKED: paid from RIPPLE'S OWN PayPal app (platform credentials)
 *     under the SAME "PAYPAL" treasury lock + platform-balance pre-check the
 *     escrow disburse router uses. The money was pre-consumed from the maturity
 *     reservation at settle time, so a first-attempt success posts NO ledger
 *     entry; a failure posts a MATURITY_PAYOUT_REVERSAL that reopens the
 *     reservation; a RETRY re-consumes it BEFORE the provider call (FUND BEFORE
 *     SEND — see `dispatchEscrowBackedPayPal`).
 *   - NON-ESCROW: paid from the BRAND'S OWN PayPal credentials, exactly like
 *     the legacy per-Payment manual lane, with ZERO escrow ledger writes.
 *
 * ─── The escrow lane's PERMANENT HOLD is GONE (2026-07-26) ──────────────────
 * This route used to answer every escrow-backed row with a 409
 * `ESCROW_PAYPAL_UNSUPPORTED`, on the premise that "there is no reusable read
 * Ripple's PayPal balance call — `checkPlatformPayPalBalance` always returns
 * UNVERIFIABLE when configured, so a platform-credential PayPal disbursement can
 * never pass the treasury pre-check a HIGH-RISK money router requires."
 *
 * THAT PREMISE IS NO LONGER TRUE. `checkPlatformPayPalBalance`
 * (lib/escrow/treasury.ts) performs a REAL `GET /v1/reporting/balances` read via
 * `paypalGetBalances` and returns `ok: true` with the spendable USD figure once
 * a balance is actually read; the escrow disburse router already pre-flights its
 * PayPal leg against it. UNVERIFIABLE survives only as a DETECTED outcome (the
 * REST app authenticates but PayPal refuses the balance read for want of the
 * "Transaction Search" feature) — and, exactly as before, it HOLDS. Nothing
 * about failing closed was relaxed: NOT_CONFIGURED, SHORT, UNVERIFIABLE and
 * PROVIDER_ERROR all still refuse without claiming the row. The only new
 * outcome is that a VERIFIED, sufficient balance now lets the leg send.
 *
 * ─── EMERGENCY STOP (SiteSettings.paypalAllSendsEnabled) ────────────────────
 * This route dispatches real brand-credentialed PayPal money and, until now,
 * had NO runtime stop of any kind — halting it required a deploy. It is now
 * gated by `paypalAllSendsEnabled`, the PayPal analogue of
 * `wiseAllSendsEnabled`, enforced at the SAME two points the maturity Wise
 * route enforces its own:
 *   1. a PRE-DISPATCH check, before the payout-info read, the claim and the
 *      send — a refusal leaves the row completely untouched (still
 *      PENDING/APPROVED) and it pays normally once the stop is lifted; and
 *   2. a `beforeSend` hook re-read immediately before the provider call, which
 *      closes the window the claim + fingerprint round-trips open, and which
 *      FAILS CLOSED if the read throws.
 *
 * It is a BRAKE, not a launch gate: it DEFAULTS TO ALLOWING sends and this
 * route deliberately does NOT call `assertPayoutLaunchAllowed` — the owner
 * uncapped PayPal on purpose, and re-gating it here would undo that.
 *
 * The ESCROW-BACKED lane consults it too, IN ADDITION to the escrow payout
 * emergency stop (`assertEscrowMaturityDispatchAllowed`, the switch the Wise
 * escrow sibling and the disburse router use). Two brakes, deliberately: an
 * operator who pulls the PayPal-rail stop means "stop sending PayPal money",
 * and Ripple's own PayPal balance is still PayPal money. Neither switch can
 * ever cause a send — each can only refuse one — so carrying both is strictly
 * more conservative than the Wise sibling, never less.
 */
import { NextRequest, NextResponse } from "next/server";
import { requireBrandSession } from "@/lib/brand-auth";
import { prisma } from "@/lib/prisma";
import { toNum } from "@/lib/money";
import { decrypt } from "@/lib/encrypt";
import { createNotification } from "@/lib/notification-service";
import {
  sendPayPalPayout,
  sendPayPalPayoutWithCredentials,
  type PayPalCredentials,
} from "@/lib/payout/paypal-payouts";
import { isUnresolvedPayPalSend } from "@/lib/payout/paypal-send-outcome";
import { FUNDING_INDETERMINATE } from "@/lib/payout-status";
import { getPayPalAllSendsEnabled } from "@/lib/site-settings";
import { blockIfCommunityOrg } from "@/lib/community";
import { guardAdminImpersonation } from "@/lib/admin/impersonation";
import { recordAlert } from "@/lib/alerts/record";
import { ALERT_SOURCES, ALERT_CODES } from "@/lib/alerts/registry";
import { getPlatformPayPalCredentials } from "@/lib/payout/platform-credentials";
import {
  checkPlatformPayPalBalance,
  checkPlatformCredentialModeCoherence,
} from "@/lib/escrow/treasury";
import { withTreasuryCheckLock } from "@/lib/escrow/disburse-lock";
import {
  isEscrowBackedMaturityPayment,
  getMaturityEscrowContext,
  assertEscrowMaturityDispatchAllowed,
  claimMaturityPayment,
  revertMaturityClaim,
  freezeOrVerifyMaturityRecipientFingerprint,
  reopenMaturityEscrowOnFailure,
  consumeMaturityEscrowForRetryDispatch,
  upsertMaturityPaymentTransaction,
} from "@/lib/escrow/maturity-dispatch";

interface CreatorPayoutDetails {
  paypalEmail?: string;
  wiseEmail?: string;
  wisePaymentLink?: string;
}

export async function POST(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
): Promise<NextResponse> {
  const { brandId, teamRole, error } = await requireBrandSession();
  if (error) return error;

  if (teamRole !== "OWNER") {
    return NextResponse.json({ error: "Only owners can send a payout" }, { status: 403 });
  }
  const guarded = await guardAdminImpersonation();
  if (guarded) return guarded;
  const communityBlocked = await blockIfCommunityOrg(brandId!);
  if (communityBlocked) return communityBlocked;

  const { id: maturityPaymentId } = await params;

  const payment = await prisma.payCycleMaturityPayment.findFirst({
    where: { id: maturityPaymentId, brandId: brandId! },
    include: {
      brand: { select: { id: true, name: true, email: true } },
      creator: { select: { id: true, name: true, email: true } },
    },
  });
  if (!payment) {
    return NextResponse.json({ error: "Maturity payment not found" }, { status: 404 });
  }

  if (!payment.creatorId || !payment.creator || !payment.brand) {
    return NextResponse.json(
      { error: "This payment's creator or brand account no longer exists." },
      { status: 409 },
    );
  }
  if (payment.creatorId && payment.brandId && payment.creatorId === payment.brandId) {
    return NextResponse.json({ error: "This payment is not payable." }, { status: 422 });
  }
  if (payment.status !== "PENDING" && payment.status !== "APPROVED") {
    return NextResponse.json(
      { error: `Payment cannot be paid out from status ${payment.status}` },
      { status: 409 },
    );
  }
  if (payment.currency !== "USD") {
    return NextResponse.json(
      { error: "This payment is not denominated in USD and cannot be paid out." },
      { status: 422 },
    );
  }

  // ── ESCROW-BACKED lane ────────────────────────────────────────────────────
  // Detected BEFORE any claim or provider call, from the state FROZEN at settle
  // time — never the campaign's live escrowEnabled flag.
  if (await isEscrowBackedMaturityPayment(maturityPaymentId)) {
    const escrow = await getMaturityEscrowContext(maturityPaymentId);
    if (!escrow) {
      // Marked escrow-backed, but no EscrowMaturityReservation backs the
      // settlement. FAIL CLOSED rather than falling through to the brand lane:
      // paying a row the books consider escrow-funded out of the BRAND'S OWN
      // PayPal account would move the wrong party's money and leave the escrow
      // reservation permanently un-consumed. Nothing is claimed, so an operator
      // who repairs the reservation can simply retry.
      await recordAlert({
        severity: "CRITICAL",
        source: ALERT_SOURCES.ESCROW_DISBURSEMENT,
        code: ALERT_CODES.ESCROW_PAYOUT_HELD,
        message: `Maturity PayPal payout ${maturityPaymentId} HELD: the row is marked escrow-backed but no EscrowMaturityReservation was found for its settlement. Refused rather than paid from brand credentials; nothing was claimed or sent.`,
        entityType: "payment",
        entityId: maturityPaymentId,
        context: { maturityPaymentId },
      });
      return NextResponse.json(
        {
          error:
            "This payout is on hold — it is recorded as escrow-funded, but Ripple could not find the escrow reservation backing it. No money was sent. Contact support so this settlement can be reconciled.",
          reason: "ESCROW_RESERVATION_MISSING",
        },
        { status: 409 },
      );
    }
    return dispatchEscrowBackedPayPal({
      maturityPaymentId,
      brandId: brandId!,
      creatorId: payment.creatorId,
      creatorName: payment.creator.name,
      brandDisplayName: payment.brand.name ?? "RippleUGC",
      amountUsd: toNum(payment.amount),
      amountCents: Math.round(toNum(payment.amount) * 100),
      escrow,
    });
  }

  // ── EMERGENCY STOP (pre-dispatch) ─────────────────────────────────────────
  // Everything below this line can move real brand money. Asked BEFORE the
  // payout-info read, the decrypt, the atomic claim and the provider call, so a
  // refusal does zero work and leaves the row exactly as it was — still
  // PENDING/APPROVED, no fingerprint frozen, no transaction row — and it pays
  // normally once the stop is lifted, with no operator cleanup.
  //
  // Read FRESH (never the 30 s cache): an operator pulling this must halt sends
  // within one payment.
  //
  // Deliberately placed AFTER the escrow-backed branch above, not before it:
  // this check governs the BRAND-credential lane, and the escrow lane asks the
  // same switch itself (plus the escrow payout emergency stop) inside
  // `dispatchEscrowBackedPayPal`. Keeping it here would give the escrow lane a
  // brand-lane-worded refusal before it could reach its own, better-scoped one.
  if (!(await getPayPalAllSendsEnabled({ fresh: true }))) {
    return NextResponse.json(
      {
        error:
          "PayPal payouts are temporarily paused by Ripple. No money was sent and nothing about this payment changed — it can be paid once payouts resume.",
        reason: "PAYPAL_SENDS_HALTED",
      },
      { status: 403 },
    );
  }

  // ── NON-ESCROW: brand-credential PayPal payout ─────────────────────────────
  const payoutInfo = await prisma.creatorPayoutInfo.findUnique({
    where: { creatorId_brandId: { creatorId: payment.creatorId, brandId: brandId! } },
  });
  if (!payoutInfo || payoutInfo.method !== "PAYPAL") {
    return NextResponse.json(
      { error: "Creator hasn't provided PayPal info for this brand" },
      { status: 400 },
    );
  }
  let paypalEmail: string | undefined;
  try {
    const parsed = JSON.parse(decrypt(payoutInfo.details)) as CreatorPayoutDetails;
    paypalEmail = parsed.paypalEmail?.trim();
  } catch {
    return NextResponse.json(
      { error: "Creator PayPal info could not be decrypted" },
      { status: 500 },
    );
  }
  if (!paypalEmail) {
    return NextResponse.json(
      { error: "Creator hasn't provided PayPal info for this brand" },
      { status: 400 },
    );
  }

  const brandDisplayName = payment.brand.name ?? "RippleUGC";

  // Atomic claim.
  const claimed = await claimMaturityPayment(maturityPaymentId, "PAYPAL");
  if (!claimed) {
    return NextResponse.json(
      { error: "Payment is already being processed or has changed state" },
      { status: 409 },
    );
  }

  // Freeze-on-first-dispatch / verify-on-retry.
  const fingerprintCheck = await freezeOrVerifyMaturityRecipientFingerprint({
    maturityPaymentId,
    method: "PAYPAL",
    paypalEmail,
  });
  if (!fingerprintCheck.ok) {
    await revertMaturityClaim({ maturityPaymentId, failureReason: fingerprintCheck.reason });
    return NextResponse.json({ error: fingerprintCheck.reason }, { status: 409 });
  }

  const result = await sendPayPalPayout(
    brandId!,
    {
      paymentId: maturityPaymentId,
      recipientEmail: paypalEmail,
      amount: toNum(payment.amount),
      currency: "USD",
      note: "Maturity-window payout",
      emailSubject: "You got paid!",
      emailMessage: `${brandDisplayName} sent you a payout via RippleUGC.`,
    },
    {
      // The SECOND enforcement point: re-read the stop immediately before the
      // provider call, closing the window the claim + fingerprint round-trips
      // opened after the pre-dispatch check above. Fails CLOSED inside the
      // client if this read throws.
      beforeSend: () => getPayPalAllSendsEnabled({ fresh: true }),
    },
  );

  // The stop was pulled mid-dispatch: NO PayPal request was made, so money
  // definitively did not move and there is no batch id to reconcile. Walk the
  // claim back so the row is retryable the moment the stop is lifted, and stay
  // OFF the failure path below — no PaymentTransaction row (nothing was
  // attempted at the provider) and no "Payout failed" notification to the
  // brand, because nothing failed. 503, not 502: this is Ripple pausing, not
  // PayPal rejecting.
  if (result.haltedBeforeSend) {
    await revertMaturityClaim({
      maturityPaymentId,
      failureReason: "PayPal payouts are paused by Ripple's emergency stop — nothing was sent",
    });
    return NextResponse.json(
      {
        error:
          "PayPal payouts are temporarily paused by Ripple. No money was sent — this payment can be paid once payouts resume.",
        reason: "PAYPAL_SENDS_HALTED",
      },
      { status: 503 },
    );
  }

  if (!result.ok) {
    const failureReason = (result.error ?? "PayPal payout failed").slice(0, 500);

    // INDETERMINATE / DUPLICATE — PayPal may already have the batch (a timeout,
    // an unreachable host, a 5xx, or an explicit duplicate refusal that PROVES an
    // earlier attempt landed). Leave the row SENT, stamp FUNDING_INDETERMINATE so
    // lib/payout-status.ts shows PROCESSING rather than a false "Failed", and do
    // NOT tell the brand the payout failed — it may well have succeeded.
    if (isUnresolvedPayPalSend(result.sendOutcome)) {
      await upsertMaturityPaymentTransaction({
        maturityPaymentId,
        provider: "PAYPAL",
        providerPayoutId: "",
        providerStatus: FUNDING_INDETERMINATE,
        responsePayload: result.responsePayload ?? { error: failureReason },
      });
      await recordAlert({
        severity: "CRITICAL",
        source: ALERT_SOURCES.API_BRAND_PAYPAL_PAYOUT,
        code: ALERT_CODES.PAYPAL_SEND_INDETERMINATE,
        message:
          result.sendOutcome === "DUPLICATE"
            ? `Maturity PayPal payout ${maturityPaymentId} was refused by PayPal as a DUPLICATE batch, which proves an EARLIER attempt was accepted. Row left SENT and marked FUNDING_INDETERMINATE — never FAILED. MANUAL RECONCILIATION REQUIRED: look up sender_batch_id "ripple-${maturityPaymentId}" in PayPal and settle the row by hand.`
            : `Maturity PayPal payout ${maturityPaymentId} has an INDETERMINATE outcome (${failureReason}) — PayPal may have accepted the batch and moved the money. Row left SENT and marked FUNDING_INDETERMINATE (never guessed FAILED, never guessed PAID). MANUAL RECONCILIATION REQUIRED: look up sender_batch_id "ripple-${maturityPaymentId}" in PayPal. Do NOT blind-retry — if the batch exists the retry is refused as a duplicate.`,
        entityType: "payment",
        entityId: maturityPaymentId,
        context: {
          maturityPaymentId,
          brandId: brandId!,
          senderBatchId: `ripple-${maturityPaymentId}`,
          sendOutcome: result.sendOutcome ?? null,
        },
      });
      // No creator notification: the money is unconfirmed. 202, not 502 —
      // this is in flight / reconciling, not a rejection.
      return NextResponse.json(
        {
          ok: true,
          maturityPaymentId,
          status: "SENT",
          reconciling: true,
        },
        { status: 202 },
      );
    }

    // Definitively REJECTED (or never sent at all): money did not move.
    // Unchanged behaviour.
    await revertMaturityClaim({ maturityPaymentId, failureReason });
    await upsertMaturityPaymentTransaction({
      maturityPaymentId,
      provider: "PAYPAL",
      providerPayoutId: "",
      providerStatus: "FAILED",
      responsePayload: result.responsePayload ?? { error: failureReason },
    });
    const creatorDisplayName = payment.creator.name ?? "the creator";
    await createNotification({
      userId: brandId!,
      type: "PAYOUT_FAILED",
      title: "Payout failed",
      body: `Maturity payout to ${creatorDisplayName} failed: ${failureReason}`,
      linkUrl: "/brand/payments",
    });
    return NextResponse.json({ error: failureReason }, { status: 502 });
  }

  await prisma.payCycleMaturityPayment.update({
    where: { id: maturityPaymentId },
    data: { providerPayoutId: result.payoutBatchId ?? null, failureReason: null },
  });
  await upsertMaturityPaymentTransaction({
    maturityPaymentId,
    provider: "PAYPAL",
    providerPayoutId: result.payoutBatchId ?? "",
    providerStatus: "PENDING",
    responsePayload: result.responsePayload ?? {},
  });
  await createNotification({
    userId: payment.creatorId,
    type: "PAYOUT_SENT",
    title: "Payout on the way",
    body: `Your payout of $${toNum(payment.amount).toFixed(2)} from ${brandDisplayName} is on the way!`,
    linkUrl: "/creator/earnings",
  });
  return NextResponse.json({ ok: true, payoutBatchId: result.payoutBatchId });
}

// ───────────────────────────────────────────────────────────────────────────
// ESCROW-BACKED: platform credentials, "PAYPAL" treasury lock, escrow ledger.
//
// A structural port of `dispatchEscrowBackedWise`
// (app/api/brand/maturity-payments/[id]/payout/wise/route.ts) — same gates in
// the same order, same FUND-BEFORE-SEND reasoning, same fail-closed posture.
// ONE deliberate difference, at the failure branch: Wise creates a transfer and
// funds it in two calls, so it has a genuinely AMBIGUOUS outcome it must leave
// SENT for reconciliation. PayPal's payout create is a single POST, which USED
// TO BE read here as "no half-committed state, so ok:false always means the
// batch was never accepted" — and that reading was WRONG. A single POST can
// still time out after PayPal accepted it. `sendPayPalPayoutWithCredentials` now
// classifies its failures (lib/payout/paypal-send-outcome.ts) and this lane has
// the same ambiguous branch Wise does: an INDETERMINATE or DUPLICATE outcome
// leaves the row SENT + FUNDING_INDETERMINATE and, critically, does NOT reopen
// the escrow reservation — reopening on an unknown outcome re-credits cents that
// may already have left. Same fix in the escrow disburse router's PayPal leg
// (lib/escrow/disburse.ts).
// ───────────────────────────────────────────────────────────────────────────
async function dispatchEscrowBackedPayPal(p: {
  maturityPaymentId: string;
  brandId: string;
  creatorId: string;
  creatorName: string | null;
  brandDisplayName: string;
  amountUsd: number;
  amountCents: number;
  escrow: NonNullable<Awaited<ReturnType<typeof getMaturityEscrowContext>>>;
}): Promise<NextResponse> {
  // ── EMERGENCY STOP 1/2: the ESCROW payout stop ────────────────────────────
  // This path moves RIPPLE'S OWN money on a brand's click, bypassing the
  // Railway worker entirely, so it must consult the same switch the disburse
  // router does — a kill switch the brand UI can route around is not a kill
  // switch. Asked BEFORE the claim (and before the balance probe), so a refusal
  // leaves the row PENDING and the reservation untouched.
  const stopped = await assertEscrowMaturityDispatchAllowed({
    maturityPaymentId: p.maturityPaymentId,
    rail: "PAYPAL",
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

  // ── EMERGENCY STOP 2/2: the PayPal-rail brake, read FRESH ─────────────────
  // See the file header: Ripple's own PayPal balance is still PayPal money, so
  // an operator who stops the PayPal rail stops this lane too.
  if (!(await getPayPalAllSendsEnabled({ fresh: true }))) {
    return NextResponse.json(
      {
        error:
          "PayPal payouts are temporarily paused by Ripple. No money was sent and nothing about this payment changed — it can be paid once payouts resume.",
        reason: "PAYPAL_SENDS_HALTED",
      },
      { status: 403 },
    );
  }

  // ── H11/M16 live/sandbox parity ───────────────────────────────────────────
  // The disburse router refuses its WHOLE tick on an incoherent config; this
  // route is the same dispatch by a different trigger, so it refuses too rather
  // than silently routing a real disbursement at the wrong PayPal environment.
  const coherence = checkPlatformCredentialModeCoherence();
  if (!coherence.coherent) {
    await recordAlert({
      severity: "CRITICAL",
      source: ALERT_SOURCES.ESCROW_DISBURSEMENT,
      code: ALERT_CODES.ESCROW_PAYOUT_HELD,
      message:
        `Escrow-backed maturity PayPal payout ${p.maturityPaymentId} REFUSED: live/sandbox mode ` +
        `MISMATCH — app PAYMENT_MODE is "${coherence.appMode}" but PLATFORM_PAYPAL_MODE resolves ` +
        `"${coherence.platformMode}". Fix the env config; nobody was paid.`,
      entityType: "payment",
      entityId: p.maturityPaymentId,
      context: { maturityPaymentId: p.maturityPaymentId, ...coherence },
    });
    return NextResponse.json(
      {
        error:
          "This payout is on hold — Ripple's PayPal environment is misconfigured. No money was sent.",
        reason: "PLATFORM_MODE_MISMATCH",
      },
      { status: 409 },
    );
  }

  // ── Destination ───────────────────────────────────────────────────────────
  // Read before the treasury probe: a missing destination is cheaper to refuse
  // than two round-trips to PayPal, and neither touches the row.
  const payoutInfo = await prisma.creatorPayoutInfo.findUnique({
    where: { creatorId_brandId: { creatorId: p.creatorId, brandId: p.brandId } },
  });
  if (!payoutInfo || payoutInfo.method !== "PAYPAL") {
    return NextResponse.json(
      { error: "Creator hasn't provided PayPal info for this brand" },
      { status: 400 },
    );
  }
  let paypalEmail: string | undefined;
  try {
    const parsed = JSON.parse(decrypt(payoutInfo.details)) as CreatorPayoutDetails;
    paypalEmail = parsed.paypalEmail?.trim();
  } catch {
    return NextResponse.json(
      { error: "Creator PayPal info could not be decrypted" },
      { status: 500 },
    );
  }
  if (!paypalEmail) {
    return NextResponse.json(
      { error: "Creator hasn't provided PayPal info for this brand" },
      { status: 400 },
    );
  }

  // ── Physical platform-balance pre-check, under the SAME "PAYPAL" treasury
  // lock the escrow disburse router serializes on ─────────────────────────────
  // Never send unless Ripple's own PayPal cash covers it. Every not-ok reason
  // HOLDS: no claim, the row stays PENDING (still committed in escrow), and it
  // is retryable. UNVERIFIABLE is included on purpose — a balance we are not
  // permitted to read is not a balance we may spend against.
  const decision = await withTreasuryCheckLock("PAYPAL", async () => {
    const balance = await checkPlatformPayPalBalance(p.amountCents);
    return balance.ok
      ? { proceed: true as const }
      : { proceed: false as const, reason: balance.reason };
  });
  if (!decision.proceed) {
    await recordAlert({
      severity: "CRITICAL",
      source: ALERT_SOURCES.ESCROW_DISBURSEMENT,
      code: ALERT_CODES.ESCROW_TREASURY_SHORT,
      message: `Escrow-backed maturity PayPal payout ${p.maturityPaymentId} HELD: platform PayPal balance ${decision.reason} for ${p.amountCents}c. No money moved; row left PENDING for retry.`,
      entityType: "payment",
      entityId: p.maturityPaymentId,
      context: { maturityPaymentId: p.maturityPaymentId, reason: decision.reason },
    });
    return NextResponse.json(
      {
        error:
          "This payout is temporarily on hold — Ripple's PayPal treasury balance could not cover it right now. No money was sent. Try again shortly.",
        reason: decision.reason,
      },
      { status: 409 },
    );
  }

  const platformCreds = getPlatformPayPalCredentials();
  if (!platformCreds.configured) {
    // Unreachable after an ok balance check (which requires configured creds) —
    // defense in depth, mirroring the Wise sibling.
    return NextResponse.json(
      { error: "Ripple's PayPal treasury is not configured for payouts.", reason: "NOT_CONFIGURED" },
      { status: 409 },
    );
  }
  const creds: PayPalCredentials = {
    clientId: platformCreds.value.clientId,
    clientSecret: platformCreds.value.clientSecret,
    live: platformCreds.value.mode === "live",
  };

  // Atomic claim — PENDING/APPROVED → SENT — before any provider call.
  const claimed = await claimMaturityPayment(p.maturityPaymentId, "PAYPAL");
  if (!claimed) {
    return NextResponse.json(
      { error: "Payment is already being processed or has changed state" },
      { status: 409 },
    );
  }

  // Freeze-on-first-dispatch / verify-on-retry the payout destination.
  const fingerprintCheck = await freezeOrVerifyMaturityRecipientFingerprint({
    maturityPaymentId: p.maturityPaymentId,
    method: "PAYPAL",
    paypalEmail,
  });
  if (!fingerprintCheck.ok) {
    await revertMaturityClaim({
      maturityPaymentId: p.maturityPaymentId,
      failureReason: fingerprintCheck.reason,
    });
    // Money never left. If a consume still stands for this payment (the
    // settle-time one, on a first attempt), reopen the reservation so the ledger
    // un-commits this creator's cents. On a retry the reversal already outnumbers
    // the consumes and this is a state-guarded no-op — we bail out above the
    // pre-send consume, so there is nothing new to give back.
    await reopenMaturityEscrowOnFailure({
      maturityPaymentId: p.maturityPaymentId,
      escrowAccountId: p.escrow.escrowAccountId,
      settlementId: p.escrow.settlementId,
      amountCents: p.escrow.amountCents,
    });
    return NextResponse.json({ error: fingerprintCheck.reason }, { status: 409 });
  }

  // ── FUND BEFORE SEND ──────────────────────────────────────────────────────
  // Called UNCONDITIONALLY, and BEFORE the provider call — see the Wise
  // sibling's long-form comment for the incident this ordering prevents. In
  // short: a retry after a reversal has no standing escrow debit, and a LATER
  // settlement wave can consume this payment's re-opened cents first. Consuming
  // after the send meant PayPal had already paid when the consume threw, leaving
  // real money out the door with no MATURITY_PAYOUT entry behind it. Consuming
  // first turns that into a clean refusal with zero money moved. The callee
  // re-derives `isFunded` under `acquireEscrowAccountLock` and no-ops when the
  // debit still stands, so asking unconditionally is both safe and required.
  try {
    await consumeMaturityEscrowForRetryDispatch({
      maturityPaymentId: p.maturityPaymentId,
      escrowAccountId: p.escrow.escrowAccountId,
      settlementId: p.escrow.settlementId,
      amountCents: p.escrow.amountCents,
    });
  } catch (err: unknown) {
    const reason = err instanceof Error ? err.message : "Escrow reservation unavailable";
    await revertMaturityClaim({
      maturityPaymentId: p.maturityPaymentId,
      failureReason: `Escrow reservation could not fund this retry: ${reason}`,
    });
    await recordAlert({
      severity: "ERROR",
      source: ALERT_SOURCES.ESCROW_DISBURSEMENT,
      code: ALERT_CODES.ESCROW_PAYOUT_HELD,
      message: `Escrow-backed maturity PayPal payout ${p.maturityPaymentId} HELD: the settlement's escrow reservation could no longer fund its ${p.amountCents}c (${reason}). NO money moved; row left FAILED.`,
      entityType: "payment",
      entityId: p.maturityPaymentId,
      context: {
        maturityPaymentId: p.maturityPaymentId,
        settlementId: p.escrow.settlementId,
        amountCents: p.escrow.amountCents,
        reason,
      },
    });
    return NextResponse.json(
      {
        error:
          "This payout could not be sent — the escrow funds reserved for it were already " +
          "drawn down by a later settlement wave, so this settlement's escrow reservation " +
          "no longer covers it. No money was sent. Top the brand's escrow balance up so a " +
          "later settlement wave can re-cover this amount.",
        reason: "ESCROW_UNFUNDED",
        detail: reason,
      },
      { status: 409 },
    );
  }

  // `sendPayPalPayoutWithCredentials` never throws — its own last-resort catch
  // turns any unexpected error into a classified `{ ok: false }`. This catch is
  // defense-in-depth for a throw that escapes it anyway.
  //
  // It used to classify such a throw as a DEFINITIVE pre-send failure, so that a
  // consume could not stand against a send that never happened. That is now
  // INDETERMINATE instead: the throw escapes from at-or-after the POST, so we
  // cannot prove the batch never landed, and the definitive path below REOPENS
  // the escrow reservation — re-crediting cents that may already have left is a
  // strictly worse error than leaving a debit standing, which the CRITICAL alert
  // makes recoverable.
  let result: Awaited<ReturnType<typeof sendPayPalPayoutWithCredentials>>;
  try {
    result = await sendPayPalPayoutWithCredentials(creds, {
      paymentId: p.maturityPaymentId,
      recipientEmail: paypalEmail,
      amount: p.amountUsd,
      currency: "USD",
      note: "Maturity-window payout",
      emailSubject: "You got paid!",
      emailMessage: `${p.brandDisplayName} sent you a payout via RippleUGC.`,
    });
  } catch (err: unknown) {
    result = {
      ok: false,
      error: err instanceof Error ? err.message : "Unknown PayPal error",
      sendOutcome: "INDETERMINATE",
    };
  }

  if (result.ok) {
    await prisma.payCycleMaturityPayment.update({
      where: { id: p.maturityPaymentId },
      data: { providerPayoutId: result.payoutBatchId ?? null, failureReason: null },
    });
    await upsertMaturityPaymentTransaction({
      maturityPaymentId: p.maturityPaymentId,
      provider: "PAYPAL",
      providerPayoutId: result.payoutBatchId ?? "",
      providerStatus: "PENDING",
      responsePayload: result.responsePayload ?? {},
    });
    // NO ledger op here. The escrow debit for this attempt is already durable:
    // either the settle-time consume (first attempt) or the pre-send consume
    // above (retry after a reversal). Success only records the provider result.
    await createNotification({
      userId: p.creatorId,
      type: "PAYOUT_SENT",
      title: "Your payout is on the way!",
      body: `$${p.amountUsd.toFixed(2)} USD has been sent to your PayPal account.`,
      linkUrl: "/creator/payments",
    });
    return NextResponse.json({
      ok: true,
      maturityPaymentId: p.maturityPaymentId,
      status: "SENT",
      payoutBatchId: result.payoutBatchId,
    });
  }

  const failureReason = (result.error ?? "PayPal payout failed").slice(0, 500);

  // INDETERMINATE / DUPLICATE — the money's fate is unknown, or PayPal has told
  // us the batch already exists (proving an earlier attempt was accepted).
  //
  // This is the sharpest edge of the whole bug: the definitive path below calls
  // `reopenMaturityEscrowOnFailure`, which puts the cents BACK — a literal
  // re-credit of money that may already have left PayPal. Reopening on an
  // unknown outcome would make those cents spendable by a later settlement wave
  // while the creator has, in fact, been paid. So: leave the claim alone (row
  // stays SENT), do NOT reopen the reservation, stamp FUNDING_INDETERMINATE, and
  // hand it to a human.
  if (isUnresolvedPayPalSend(result.sendOutcome)) {
    await upsertMaturityPaymentTransaction({
      maturityPaymentId: p.maturityPaymentId,
      provider: "PAYPAL",
      providerPayoutId: "",
      providerStatus: FUNDING_INDETERMINATE,
      responsePayload: result.responsePayload ?? { error: failureReason },
    });
    await recordAlert({
      severity: "CRITICAL",
      source: ALERT_SOURCES.ESCROW_DISBURSEMENT,
      code: ALERT_CODES.PAYPAL_SEND_INDETERMINATE,
      message:
        result.sendOutcome === "DUPLICATE"
          ? `Escrow-backed maturity PayPal payout ${p.maturityPaymentId} was refused by PayPal as a DUPLICATE batch, which proves an EARLIER attempt was accepted and the money left. Row left SENT and marked FUNDING_INDETERMINATE; the escrow reservation was deliberately NOT reopened (reopening would re-credit money that already left). MANUAL RECONCILIATION REQUIRED: look up sender_batch_id "ripple-${p.maturityPaymentId}" in PayPal and settle this row and its escrow debit by hand.`
          : `Escrow-backed maturity PayPal payout ${p.maturityPaymentId} has an INDETERMINATE outcome (${failureReason}) — PayPal may have accepted the batch and moved the money. Row left SENT and marked FUNDING_INDETERMINATE (never guessed FAILED, never guessed PAID); the escrow reservation was deliberately NOT reopened, so these cents cannot be re-spent. MANUAL RECONCILIATION REQUIRED: look up sender_batch_id "ripple-${p.maturityPaymentId}" in PayPal. Do NOT blind-retry — if the batch exists the retry is refused as a duplicate.`,
      entityType: "payment",
      entityId: p.maturityPaymentId,
      context: {
        maturityPaymentId: p.maturityPaymentId,
        settlementId: p.escrow.settlementId,
        senderBatchId: `ripple-${p.maturityPaymentId}`,
        sendOutcome: result.sendOutcome ?? null,
        amountCents: p.escrow.amountCents,
      },
    });
    // No creator notification (money unconfirmed) and no brand "payout failed"
    // notice (nothing has been shown to have failed). 202 — in flight.
    return NextResponse.json(
      {
        ok: true,
        maturityPaymentId: p.maturityPaymentId,
        status: "SENT",
        reconciling: true,
      },
      { status: 202 },
    );
  }

  // Definitive failure: the batch was never accepted, so money never left →
  // FAILED + reopen the reservation (idempotent). Unchanged behaviour.
  await revertMaturityClaim({ maturityPaymentId: p.maturityPaymentId, failureReason });
  await reopenMaturityEscrowOnFailure({
    maturityPaymentId: p.maturityPaymentId,
    escrowAccountId: p.escrow.escrowAccountId,
    settlementId: p.escrow.settlementId,
    amountCents: p.escrow.amountCents,
  });
  await upsertMaturityPaymentTransaction({
    maturityPaymentId: p.maturityPaymentId,
    provider: "PAYPAL",
    providerPayoutId: "",
    providerStatus: "FAILED",
    responsePayload: result.responsePayload ?? { error: failureReason },
  });
  await recordAlert({
    severity: "ERROR",
    source: ALERT_SOURCES.ESCROW_DISBURSEMENT,
    code: ALERT_CODES.ESCROW_PAYOUT_HELD,
    message: `Escrow-backed maturity PayPal payout ${p.maturityPaymentId} DEFINITIVELY rejected (${failureReason}). Marked FAILED; reservation reopened; no money moved.`,
    entityType: "payment",
    entityId: p.maturityPaymentId,
    context: { maturityPaymentId: p.maturityPaymentId },
  });
  await createNotification({
    userId: p.brandId,
    type: "PAYOUT_FAILED",
    title: "Payout failed",
    body: `Maturity payout to ${p.creatorName ?? "the creator"} failed: ${failureReason}`,
    linkUrl: "/brand/payments",
  });
  return NextResponse.json(
    { error: failureReason, maturityPaymentId: p.maturityPaymentId },
    { status: 502 },
  );
}
