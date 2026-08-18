/**
 * POST /api/brand/payments/[id]/payout/paypal
 *
 * Triggers a real PayPal Payouts API call for an existing Payment row.
 * Preconditions:
 *   - The payout LAUNCH GATE must allow the PAYPAL rail for this brand —
 *     checked FIRST, before any read/decrypt/claim/send, so a refused call does
 *     zero DB/provider work. PayPal is no longer banned wholesale; the gate now
 *     refuses only when the (optional, empty-by-default) launch allowlist
 *     excludes this brand, which surfaces as 409 `NOT_ALLOWLISTED`.
 *   - Caller must be an authenticated brand user (OWNER or MANAGER)
 *   - Payment must belong to the caller's brand
 *   - Payment status must be PENDING or APPROVED
 *   - Payment provider, if set, must equal "PAYPAL"
 *   - The creator must have CreatorPayoutInfo for this brand with method=PAYPAL
 *
 * On success: updates Payment to SENT with providerPayoutId, upserts
 * PaymentTransaction with redacted request/response payloads, notifies
 * the creator, and returns `{ ok: true, payoutBatchId }`.
 *
 * On failure: updates Payment to FAILED with failureReason, notifies
 * the brand, and returns 500 with the error message.
 *
 * ─── EMERGENCY STOP (SiteSettings.paypalAllSendsEnabled) ────────────────────
 * This route dispatches real brand-credentialed PayPal money and, until now,
 * had NO runtime stop of any kind — halting it required a deploy, even though
 * the sibling maturity-payments PayPal route (and the sibling wise/ route's
 * own `wiseAllSendsEnabled`) were already gated. It is now gated by
 * `paypalAllSendsEnabled` at the SAME two points those routes enforce their
 * own stop:
 *   1. a PRE-DISPATCH check, before the payout-info read, the claim and the
 *      send — a refusal leaves the row completely untouched (still
 *      PENDING/APPROVED) and it pays normally once the stop is lifted; and
 *   2. a `beforeSend` hook re-read immediately before the provider call, which
 *      closes the window the claim round-trip opens, and which FAILS CLOSED
 *      if the read throws. A halt at this second point has already flipped
 *      the row to SENT via the atomic claim below, so it is walked back to
 *      its pre-claim status/provider rather than left SENT (PayPal's send is
 *      a single POST with no partial-commit window, unlike Wise's
 *      create-then-fund — nothing was ever attempted at the provider).
 *
 * It is a BRAKE, not a launch gate — it DEFAULTS TO ALLOWING sends (schema
 * `@default(true)`), so shipping it does not stop a single send that works
 * today.
 */
import { NextRequest, NextResponse } from "next/server";
import { requireBrandSession } from "@/lib/brand-auth";
import { prisma } from "@/lib/prisma";
import { toNum } from "@/lib/money";
import { decrypt } from "@/lib/encrypt";
import { createNotification } from "@/lib/notification-service";
import { sendPayPalPayout } from "@/lib/payout/paypal-payouts";
import { isUnresolvedPayPalSend } from "@/lib/payout/paypal-send-outcome";
import { FUNDING_INDETERMINATE } from "@/lib/payout-status";
import { recordAlert } from "@/lib/alerts/record";
import { ALERT_SOURCES, ALERT_CODES } from "@/lib/alerts/registry";
import { getPayPalAllSendsEnabled } from "@/lib/site-settings";
import { blockIfCommunityOrg } from "@/lib/community";
import { refuseHiddenNavFeature } from "@/lib/org/nav-feature-guard";
import { guardAdminImpersonation } from "@/lib/admin/impersonation";
import { isConnectManagedPayout } from "@/lib/stripe/connect-guard";
import { acquirePayCycleBoundaryLock } from "@/lib/pay-cycle-boundary-lock";
import {
  assertPayoutLaunchAllowed,
  PayoutLaunchBlockedError,
} from "@/lib/payout/launch-gate";

interface CreatorPayoutDetails {
  paypalEmail?: string;
  wiseEmail?: string;
  wisePaymentLink?: string;
}

export async function POST(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const { brandId, teamRole, userId, error } = await requireBrandSession();
  if (error) return error;

  // Codex G13(b): a manual Pay-Now moves REAL money — gate it with the same
  // money-action stack as the retry-wise-batch / payout-method routes. OWNER-only:
  // VA seats (teamRole=MANAGER) must not initiate a payout.
  if (teamRole !== "OWNER") {
    return NextResponse.json(
      { error: "Only owners can send a payout" },
      { status: 403 },
    );
  }

  // An admin acting-AS a brand must never initiate that brand's real payout.
  const guarded = await guardAdminImpersonation();
  if (guarded) return guarded;

  const disabled = await refuseHiddenNavFeature(brandId!, userId!, "payments");
  if (disabled) return disabled;

  // COMMUNITY orgs are metrics-only — no payouts.
  const communityBlocked = await blockIfCommunityOrg(brandId!);
  if (communityBlocked) return communityBlocked;

  // ── Payout launch gate (lib/payout/launch-gate.ts) ──────────────────────
  // This route never asked the gate — only the Wise/config routes did — so a
  // manual "Pay Now" bypassed the launch policy entirely. Mirrors the
  // MANUAL_WISE check in the sibling wise/ route: resolved BEFORE the payment
  // read, the decrypt and the claim, so a refused call does zero DB/provider
  // work and moves no money.
  //
  // NOTE (deliberate, per brief): a gate refusal maps to 409 here, whereas the
  // sibling wise/ route maps the SAME PayoutLaunchBlockedError to 403. The
  // machine-readable `reason` is identical on both, so a client can still
  // distinguish this from the two other 409s this route returns ("already
  // being processed", "paid out via Stripe Connect") without parsing prose.
  try {
    await assertPayoutLaunchAllowed(brandId!, "PAYPAL");
  } catch (err) {
    if (err instanceof PayoutLaunchBlockedError) {
      return NextResponse.json(
        { error: err.message, reason: err.reason },
        { status: 409 },
      );
    }
    throw err;
  }

  const { id: paymentId } = await params;

  const payment = await prisma.payment.findUnique({
    where: { id: paymentId },
    include: {
      brand: { select: { id: true, name: true, email: true } },
      creator: { select: { id: true, name: true, email: true } },
      campaign: { select: { id: true, name: true } },
      // The OWNING cycle's campaignId — the key for the boundary lock the claim
      // takes so a concurrent capture-extend on this campaign can't interleave
      // between the capture's settled-count and this PENDING->SENT flip (C3).
      payCycle: { select: { campaignId: true } },
    },
  });

  if (!payment || payment.brandId !== brandId) {
    return NextResponse.json({ error: "Payment not found" }, { status: 404 });
  }

  // #830 detached-row guard FIRST: a Payment whose brand or creator was deleted
  // is detached (brandId/creatorId SET NULL) and kept only for audit — it can
  // never be routed as a live payout. Ordered AHEAD of the self-payment guard
  // below so a fully-detached row (both FKs null) returns this 409, never a
  // misclassified `null === null → 422`.
  if (!payment.creatorId || !payment.creator || !payment.brand) {
    return NextResponse.json(
      { error: "This payment's creator or brand account no longer exists." },
      { status: 409 },
    );
  }

  // Money-lens (task #75): never move real money on an org-root self-payment
  // (creatorId === brandId — the org paying its own owner, the F1/#821 leak).
  // The pay-cycle calc skips these, but fail closed here on the actual payout
  // write path too so a leaked row can never trigger a PayPal transfer. Both FKs
  // are non-null here (the detached guard above returned on any null); we assert
  // it explicitly so a both-null row is never read as a self-payment.
  if (
    payment.creatorId &&
    payment.brandId &&
    payment.creatorId === payment.brandId
  ) {
    return NextResponse.json(
      { error: "This payment is not payable." },
      { status: 422 },
    );
  }

  if (payment.status !== "PENDING" && payment.status !== "APPROVED") {
    return NextResponse.json(
      { error: `Payment cannot be paid out from status ${payment.status}` },
      { status: 400 },
    );
  }

  // S3 (spec §6 invariant 3) belt-and-braces: the send always uses currency "USD", so a
  // stored non-USD row would ship the numeric amount as USD. The create schema now pins
  // USD, but verify the STORED currency here too — BEFORE the claim or any provider call —
  // so a legacy/side-channel non-USD row can never be paid out.
  if (payment.currency !== "USD") {
    return NextResponse.json(
      { error: "This payment is not denominated in USD and cannot be paid out." },
      { status: 422 },
    );
  }

  // This creator is paid via Stripe Connect for this cycle (they have a
  // PayoutTransfer row) — a PayPal payout on the still-PENDING legacy Payment
  // would double-pay them. Block it. (Creators with no transfer — ineligible
  // for Connect — are NOT blocked and can still be paid via PayPal.)
  if (await isConnectManagedPayout(payment.payCycleId, payment.creatorId)) {
    return NextResponse.json(
      {
        error:
          "This pay cycle is paid out via Stripe Connect — PayPal payout is disabled for it.",
      },
      { status: 409 },
    );
  }

  if (payment.provider && payment.provider !== "PAYPAL") {
    return NextResponse.json(
      {
        error: `Payment is already assigned to provider ${payment.provider}`,
      },
      { status: 400 },
    );
  }

  // ── EMERGENCY STOP (pre-dispatch) ─────────────────────────────────────────
  // Everything below this line can move real brand money. Asked BEFORE the
  // payout-info read, the decrypt and the atomic claim, so a refusal does zero
  // work and leaves the row exactly as it was — still PENDING/APPROVED — and
  // it pays normally once the stop is lifted, with no operator cleanup.
  //
  // Read FRESH (never the 30 s cache): an operator pulling this must halt
  // sends within one payment.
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

  const payoutInfo = await prisma.creatorPayoutInfo.findUnique({
    where: {
      creatorId_brandId: { creatorId: payment.creatorId, brandId: brandId! },
    },
  });

  if (!payoutInfo || payoutInfo.method !== "PAYPAL") {
    return NextResponse.json(
      { error: "Creator hasn't provided PayPal info for this brand" },
      { status: 400 },
    );
  }

  let paypalEmail: string | undefined;
  try {
    const raw = decrypt(payoutInfo.details);
    const parsed = JSON.parse(raw) as CreatorPayoutDetails;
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

  // ── Atomic claim: flip status to SENT only if still PENDING/APPROVED ──
  // Prevents duplicate provider calls under concurrent "Pay Now" clicks (the
  // first claim wins; concurrent requests see count=0 and bail) AND — under the
  // campaign boundary lock — serializes against a capture-extend on the same
  // campaign so the settled payment can't slip in between the capture's
  // settled-count read and its boundary write (panel C3, double-pay).
  const campaignIdForLock = payment.payCycle?.campaignId ?? null;
  const claim = await prisma.$transaction(async (tx) => {
    if (campaignIdForLock) {
      await acquirePayCycleBoundaryLock(tx, campaignIdForLock);
    }
    return tx.payment.updateMany({
      where: {
        id: payment.id,
        brandId: brandId!,
        status: { in: ["PENDING", "APPROVED"] },
        OR: [{ provider: null }, { provider: "PAYPAL" }],
      },
      data: { status: "SENT", provider: "PAYPAL", sentAt: new Date() },
    });
  });

  if (claim.count === 0) {
    return NextResponse.json(
      { error: "Payment is already being processed or has changed state" },
      { status: 409 },
    );
  }

  const brandDisplayName = payment.brand.name ?? "RippleUGC";
  // campaign is nullable — it is SET NULL when the campaign is deleted, so a
  // payout triggered for a payment whose campaign was removed still works.
  const campaignName = payment.campaign?.name ?? "your campaign";

  const result = await sendPayPalPayout(
    brandId!,
    {
      paymentId: payment.id,
      recipientEmail: paypalEmail,
      amount: toNum(payment.amount),
      currency: "USD",
      note: `Payout for ${campaignName}`,
      emailSubject: "You got paid!",
      emailMessage: `${brandDisplayName} sent you a payout via RippleUGC.`,
    },
    {
      // The SECOND enforcement point: re-read the stop immediately before the
      // provider call, closing the window the claim round-trip opened after
      // the pre-dispatch check above. Fails CLOSED inside sendPayPalPayout if
      // this read throws.
      beforeSend: () => getPayPalAllSendsEnabled({ fresh: true }),
    },
  );

  // The stop was pulled mid-dispatch: NO PayPal request was made, so money
  // definitively did not move and there is no batch id to reconcile. Walk the
  // atomic claim back to its pre-claim status/provider so the row is
  // retryable the moment the stop is lifted, and stay OFF the failure path
  // below — no PaymentTransaction row (nothing was attempted at the
  // provider) and no "Payout failed" notification to the brand, because
  // nothing failed. 503, not 500: this is Ripple pausing, not PayPal
  // rejecting.
  if (result.haltedBeforeSend) {
    await prisma.payment.update({
      where: { id: payment.id },
      data: {
        status: payment.status,
        provider: payment.provider,
        sentAt: null,
      },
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

    // INDETERMINATE / DUPLICATE — PayPal may already have this batch. A payout
    // POST that times out, is cut off, returns 5xx, or comes back 2xx-unreadable
    // may have been fully accepted; a duplicate refusal PROVES an earlier attempt
    // was. Marking the row FAILED here told the brand a creator was unpaid, and
    // invited a re-send, for money that had already left their PayPal account.
    //
    // Leave the row SENT (the atomic claim above set it), stamp the
    // PaymentTransaction FUNDING_INDETERMINATE so lib/payout-status.ts renders
    // PROCESSING and keeps the amount in totalOwed — never a green "Paid", never
    // a false "Failed" — alert for manual reconciliation, and do NOT tell the
    // brand the payout failed. 202: in flight, not rejected.
    if (isUnresolvedPayPalSend(result.sendOutcome)) {
      await prisma.paymentTransaction.upsert({
        where: { paymentId: payment.id },
        update: {
          provider: "PAYPAL",
          requestPayload: (result.requestPayload ?? {}) as unknown as never,
          responsePayload: (result.responsePayload ?? {
            error: failureReason,
          }) as unknown as never,
          providerStatus: FUNDING_INDETERMINATE,
        },
        create: {
          paymentId: payment.id,
          provider: "PAYPAL",
          providerStatus: FUNDING_INDETERMINATE,
          requestPayload: (result.requestPayload ?? {}) as unknown as never,
          responsePayload: (result.responsePayload ?? {
            error: failureReason,
          }) as unknown as never,
        },
      });
      await recordAlert({
        severity: "CRITICAL",
        source: ALERT_SOURCES.API_BRAND_PAYPAL_PAYOUT,
        code: ALERT_CODES.PAYPAL_SEND_INDETERMINATE,
        message:
          result.sendOutcome === "DUPLICATE"
            ? `Payment ${payment.id}: manual PayPal payout was refused by PayPal as a DUPLICATE batch, which proves an EARLIER attempt was accepted and the money left. Row left SENT and marked FUNDING_INDETERMINATE — never FAILED, and the creator was NOT notified twice. MANUAL RECONCILIATION REQUIRED: look up sender_batch_id "ripple-${payment.id}" in PayPal and settle this row by hand.`
            : `Payment ${payment.id}: manual PayPal payout outcome INDETERMINATE (${failureReason}) — PayPal may have accepted the batch and moved the money. Row left SENT and marked FUNDING_INDETERMINATE (never guessed FAILED, never guessed PAID); the brand was NOT told it failed and the creator was NOT told it succeeded. MANUAL RECONCILIATION REQUIRED: look up sender_batch_id "ripple-${payment.id}" in PayPal. Do NOT blind-retry — if the batch exists the retry is refused as a duplicate.`,
        entityType: "payment",
        entityId: payment.id,
        context: {
          paymentId: payment.id,
          brandId: brandId!,
          senderBatchId: `ripple-${payment.id}`,
          sendOutcome: result.sendOutcome ?? null,
        },
      });
      return NextResponse.json(
        {
          ok: true,
          paymentId: payment.id,
          status: "SENT",
          reconciling: true,
        },
        { status: 202 },
      );
    }

    // Definitively REJECTED (or never sent at all): money did not move.
    // Unchanged behaviour.
    await prisma.payment.update({
      where: { id: payment.id },
      data: {
        status: "FAILED",
        failureReason,
        provider: "PAYPAL",
      },
    });

    await prisma.paymentTransaction.upsert({
      where: { paymentId: payment.id },
      update: {
        provider: "PAYPAL",
        requestPayload: (result.requestPayload ?? {}) as unknown as never,
        responsePayload: (result.responsePayload ?? {
          error: failureReason,
        }) as unknown as never,
        providerStatus: "FAILED",
      },
      create: {
        paymentId: payment.id,
        provider: "PAYPAL",
        providerStatus: "FAILED",
        requestPayload: (result.requestPayload ?? {}) as unknown as never,
        responsePayload: (result.responsePayload ?? {
          error: failureReason,
        }) as unknown as never,
      },
    });

    const creatorDisplayName = payment.creator.name ?? "the creator";
    await createNotification({
      userId: brandId!,
      type: "PAYOUT_FAILED",
      title: "Payout failed",
      body: `Payout to ${creatorDisplayName} failed: ${failureReason}`,
      linkUrl: "/brand/payments",
    });

    return NextResponse.json({ error: failureReason }, { status: 500 });
  }

  const now = new Date();

  // Status already flipped to SENT atomically above — just attach the
  // providerPayoutId now that PayPal returned success.
  await prisma.payment.update({
    where: { id: payment.id },
    data: {
      approvedAt: payment.approvedAt ?? now,
      providerPayoutId: result.payoutBatchId,
      failureReason: null,
    },
  });

  await prisma.paymentTransaction.upsert({
    where: { paymentId: payment.id },
    update: {
      provider: "PAYPAL",
      providerPayoutId: result.payoutBatchId,
      providerStatus: "PENDING",
      requestPayload: (result.requestPayload ?? {}) as unknown as never,
      responsePayload: (result.responsePayload ?? {}) as unknown as never,
    },
    create: {
      paymentId: payment.id,
      provider: "PAYPAL",
      providerPayoutId: result.payoutBatchId,
      providerStatus: "PENDING",
      requestPayload: (result.requestPayload ?? {}) as unknown as never,
      responsePayload: (result.responsePayload ?? {}) as unknown as never,
    },
  });

  await createNotification({
    userId: payment.creatorId,
    type: "PAYOUT_SENT",
    title: "Payout on the way",
    body: `Your payout of $${payment.amount.toFixed(2)} from ${brandDisplayName} is on the way!`,
    linkUrl: "/creator/earnings",
  });

  return NextResponse.json({
    ok: true,
    payoutBatchId: result.payoutBatchId,
  });
}
