/**
 * POST /api/brand/maturity-payments/[id]/payout/paypal
 *
 * Triggers a PayPal Payouts call for a PENDING/APPROVED
 * PayCycleMaturityPayment (the maturity-window equivalent of
 * app/api/brand/payments/[id]/payout/paypal). A NEW dedicated route — NOT a
 * branch inside the hardened Payment route.
 *
 * ESCROW-BACKED maturity payments (an EscrowMaturityReservation exists for the
 * settlement) are PERMANENTLY HELD on PayPal: there is no reusable "read
 * Ripple's PayPal balance" call (lib/escrow/treasury.ts:checkPlatformPayPalBalance
 * always returns UNVERIFIABLE when configured), so a platform-credential PayPal
 * disbursement can never pass the treasury pre-check a HIGH-RISK money router
 * requires. This route returns a clear, disclosed error rather than faking
 * success or bypassing the check. (Accepted risk, flagged in the PR: closes
 * once real PayPal balance-read scopes are granted to the platform app.)
 *
 * NON-ESCROW maturity payments pay from the BRAND'S OWN PayPal credentials,
 * exactly like the legacy per-Payment manual lane, with ZERO escrow ledger
 * writes.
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
 */
import { NextRequest, NextResponse } from "next/server";
import { requireBrandSession } from "@/lib/brand-auth";
import { prisma } from "@/lib/prisma";
import { toNum } from "@/lib/money";
import { decrypt } from "@/lib/encrypt";
import { createNotification } from "@/lib/notification-service";
import { sendPayPalPayout } from "@/lib/payout/paypal-payouts";
import { getPayPalAllSendsEnabled } from "@/lib/site-settings";
import { blockIfCommunityOrg } from "@/lib/community";
import { guardAdminImpersonation } from "@/lib/admin/impersonation";
import {
  isEscrowBackedMaturityPayment,
  claimMaturityPayment,
  revertMaturityClaim,
  freezeOrVerifyMaturityRecipientFingerprint,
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

  // ── ESCROW-BACKED PayPal is permanently held (no platform balance read) ────
  // Detect BEFORE any claim or provider call so an escrow-backed row is never
  // claimed/SENT on a rail that cannot verify treasury coverage.
  if (await isEscrowBackedMaturityPayment(maturityPaymentId)) {
    return NextResponse.json(
      {
        error:
          "Escrow-backed maturity payouts cannot be sent via PayPal yet — Ripple's PayPal treasury balance can't be verified, so this rail is held to avoid moving money it can't confirm. Ask the creator to receive this payout via Wise.",
        reason: "ESCROW_PAYPAL_UNSUPPORTED",
      },
      { status: 409 },
    );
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
  // Deliberately placed AFTER the escrow-backed 409 above, not before it: an
  // escrow-backed row can never be sent on this rail at all, so answering it
  // with "temporarily paused" would be a less truthful — and less actionable —
  // error than the permanent hold it actually is. No money moves on that branch
  // either way.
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
