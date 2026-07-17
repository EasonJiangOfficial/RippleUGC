/**
 * POST /api/brand/payments/[id]/payout/wise
 *
 * Triggers a Wise Business transfer for a pending/approved Payment.
 *
 * Flow:
 *   1. Auth: brand session (owner or team member)
 *   2. Load Payment — must belong to this brand, status PENDING or APPROVED
 *   3. Load creator's CreatorPayoutInfo for this brand — method must be WISE
 *   4. Decrypt payout details (wiseEmail required, wisePaymentLink optional)
 *   5. Delegate to sendWisePayout() — 4-step Wise flow
 *   6. On success: Payment.status = SENT, sentAt, provider = WISE,
 *      providerPayoutId = transferId. Notify creator.
 *   7. On failure: Payment.status = FAILED, failureReason. Notify brand.
 */
import { NextRequest, NextResponse } from "next/server";
import { requireBrandSession } from "@/lib/brand-auth";
import { prisma } from "@/lib/prisma";
import { toNum } from "@/lib/money";
import { decrypt } from "@/lib/encrypt";
import { createNotification } from "@/lib/notification-service";
import { sendWisePayout } from "@/lib/payout/wise-payouts";
import { blockIfCommunityOrg } from "@/lib/community";
import { guardAdminImpersonation } from "@/lib/admin/impersonation";
import { isConnectManagedPayout } from "@/lib/stripe/connect-guard";
import { acquirePayCycleBoundaryLock } from "@/lib/pay-cycle-boundary-lock";
import { recordAlert } from "@/lib/alerts/record";
import { ALERT_SOURCES, ALERT_CODES } from "@/lib/alerts/registry";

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

  // COMMUNITY orgs are metrics-only — no payouts.
  const communityBlocked = await blockIfCommunityOrg(brandId!);
  if (communityBlocked) return communityBlocked;

  const { id: paymentId } = await params;

  // ── Load Payment ────────────────────────────────────────────────────────
  const payment = await prisma.payment.findFirst({
    where: { id: paymentId, brandId: brandId! },
    include: {
      creator: { select: { id: true, name: true, email: true } },
      // The OWNING cycle's campaignId — the boundary-lock key the claim takes to
      // serialize against a capture-extend on this campaign (panel C3).
      payCycle: { select: { campaignId: true } },
    },
  });

  if (!payment) {
    return NextResponse.json({ error: "Payment not found" }, { status: 404 });
  }

  // #830 detached-row guard FIRST: a Payment whose creator was deleted is
  // detached (creatorId SET NULL) and kept only for audit — it can never be
  // routed as a live payout. Ordered AHEAD of the self-payment guard below so a
  // fully-detached row (both FKs null) returns this 409, never a misclassified
  // `null === null → 422`.
  if (!payment.creatorId || !payment.creator) {
    return NextResponse.json(
      { error: "This payment's creator account no longer exists." },
      { status: 409 },
    );
  }

  // Money-lens (task #75): never move real money on an org-root self-payment
  // (creatorId === brandId — the org paying its own owner, the F1/#821 leak).
  // The pay-cycle calc skips these, but fail closed here on the actual payout
  // write path too so a leaked row can never trigger a Wise transfer. Both FKs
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
      { error: `Payment is in status ${payment.status} and cannot be paid out` },
      { status: 409 },
    );
  }

  // This creator is paid via Stripe Connect for this cycle (they have a
  // PayoutTransfer row) — a Wise payout on the still-PENDING legacy Payment
  // would double-pay them. Block it. (Creators with no transfer — ineligible
  // for Connect — are NOT blocked and can still be paid via Wise.)
  if (await isConnectManagedPayout(payment.payCycleId, payment.creatorId)) {
    return NextResponse.json(
      {
        error:
          "This pay cycle is paid out via Stripe Connect — Wise payout is disabled for it.",
      },
      { status: 409 },
    );
  }

  // ── Load CreatorPayoutInfo ──────────────────────────────────────────────
  const payoutInfo = await prisma.creatorPayoutInfo.findUnique({
    where: {
      creatorId_brandId: {
        creatorId: payment.creatorId,
        brandId: brandId!,
      },
    },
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
    const plain = decrypt(payoutInfo.details);
    details = parsePayoutDetails(plain);
  } catch {
    return NextResponse.json(
      { error: "Unable to read creator payout details. Ask the creator to re-enter them" },
      { status: 500 },
    );
  }

  const wiseEmail = details?.wiseEmail?.trim();
  if (!wiseEmail) {
    return NextResponse.json(
      { error: "Creator has not provided a Wise email" },
      { status: 400 },
    );
  }

  const recipientName = payment.creator.name?.trim() || payment.creator.email || "Creator";

  // ── Atomic claim: flip status to SENT only if still PENDING/APPROVED ────
  // Prevents duplicate Wise transfer attempts under concurrent "Pay Now" clicks
  // AND — under the campaign boundary lock — serializes against a capture-extend
  // on the same campaign so the settled payment can't slip in between the
  // capture's settled-count read and its boundary write (panel C3, double-pay).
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
        OR: [{ provider: null }, { provider: "WISE" }],
      },
      data: { status: "SENT", provider: "WISE", sentAt: new Date() },
    });
  });

  if (claim.count === 0) {
    return NextResponse.json(
      { error: "Payment is already being processed or has changed state" },
      { status: 409 },
    );
  }

  // ── Execute Wise payout ─────────────────────────────────────────────────
  // Codex G3(c)(F4): pass the SAME pre-fund onTransferCreated persist hook the batch
  // lane passes, so a crash between transfer-create and fund leaves a SENT row with
  // its providerPayoutId set (covered by the 6h stuck alert) — never an invisible
  // SENT/null-id strand that the null-id sweep would otherwise flag as lost.
  const result = await sendWisePayout(
    brandId!,
    {
      paymentId: payment.id,
      recipientEmail: wiseEmail,
      recipientWiseLink: details?.wisePaymentLink,
      recipientName,
      amount: toNum(payment.amount),
      currency: "USD",
    },
    {
      onTransferCreated: async (transferId) => {
        const idStr = String(transferId);
        await prisma.$transaction(async (db) => {
          await db.payment.update({
            where: { id: payment.id },
            data: { providerPayoutId: idStr },
          });
          await db.paymentTransaction.upsert({
            where: { paymentId: payment.id },
            create: {
              paymentId: payment.id,
              provider: "WISE",
              providerPayoutId: idStr,
              providerStatus: "CREATED",
              responsePayload: { transferId } as unknown as object,
            },
            update: { providerPayoutId: idStr, providerStatus: "CREATED" },
          });
        });
      },
    },
  );

  const now = new Date();

  if (!result.ok) {
    const failureReason = result.error ?? "Unknown Wise error";

    // Codex G3(F4): AMBIGUOUS funding AFTER the transfer was created — outcome
    // unknown. LEAVE the row SENT (the claim set it; the pre-fund hook persisted the
    // id) so the hourly track backstop + the 6h stuck alert reconcile it. Never guess
    // FAILED; never notify the creator (money unconfirmed).
    if (result.fundingOutcome === "AMBIGUOUS" && result.transferId != null) {
      const transferIdStr = String(result.transferId);
      await prisma.$transaction(async (db) => {
        await db.payment.update({
          where: { id: payment.id },
          data: { providerPayoutId: transferIdStr },
        });
        await db.paymentTransaction.upsert({
          where: { paymentId: payment.id },
          create: {
            paymentId: payment.id,
            provider: "WISE",
            providerPayoutId: transferIdStr,
            providerStatus: "FUNDING_INDETERMINATE",
            responsePayload: { error: failureReason } as unknown as object,
          },
          update: {
            providerPayoutId: transferIdStr,
            providerStatus: "FUNDING_INDETERMINATE",
            responsePayload: { error: failureReason } as unknown as object,
          },
        });
      });
      await recordAlert({
        severity: "ERROR",
        source: ALERT_SOURCES.API_BRAND_WISE_PAYOUT,
        code: ALERT_CODES.WISE_FUND_INDETERMINATE,
        message: `Payment ${payment.id}: manual Wise payout funding outcome INDETERMINATE (${failureReason}) after transfer ${transferIdStr} was created. Left SENT for reconciliation — the track backstop + 6h stuck alert resolve it. Creator NOT notified (money unconfirmed).`,
        entityType: "payment",
        entityId: payment.id,
        context: {
          paymentId: payment.id,
          brandId: brandId!,
          transferId: result.transferId,
        },
      });
      // The row is in flight / being reconciled — 202 Accepted, no creator notice.
      return NextResponse.json(
        { ok: true, paymentId: payment.id, status: "SENT", reconciling: true },
        { status: 202 },
      );
    }

    // Definitive REJECTED (money did NOT move), OR a transfer-CREATE failure /
    // no-id ambiguous → FAILED.
    await prisma.$transaction(async (db) => {
      await db.payment.update({
        where: { id: payment.id },
        data: {
          status: "FAILED",
          provider: "WISE",
          failureReason,
        },
      });
      await db.paymentTransaction.upsert({
        where: { paymentId: payment.id },
        create: {
          paymentId: payment.id,
          provider: "WISE",
          providerPayoutId: result.transferId ? String(result.transferId) : null,
          providerStatus: "FAILED",
          responsePayload: { error: failureReason } as unknown as object,
        },
        update: {
          providerPayoutId: result.transferId ? String(result.transferId) : null,
          providerStatus: "FAILED",
          responsePayload: { error: failureReason } as unknown as object,
        },
      });
    });

    if (result.fundingOutcome === "REJECTED") {
      await recordAlert({
        severity: "ERROR",
        source: ALERT_SOURCES.API_BRAND_WISE_PAYOUT,
        code: ALERT_CODES.WISE_FUND_REJECTED,
        message: `Payment ${payment.id}: Wise DEFINITIVELY rejected funding (${failureReason}${result.errorCode ? `, errorCode ${result.errorCode}` : ""})${result.transferId != null ? ` for transfer ${result.transferId}` : ""}. Marked FAILED; no money moved.`,
        entityType: "payment",
        entityId: payment.id,
        context: {
          paymentId: payment.id,
          brandId: brandId!,
          transferId: result.transferId ?? null,
          errorCode: result.errorCode ?? null,
        },
      });
    }

    await createNotification({
      userId: brandId!,
      type: "PAYMENT_FAILED",
      title: "Wise payout failed",
      body: `Payment to creator could not be sent: ${failureReason}`,
      linkUrl: `/brand/payments/${payment.id}`,
    });

    return NextResponse.json(
      { error: failureReason, paymentId: payment.id },
      { status: 502 },
    );
  }

  const transferIdStr = result.transferId != null ? String(result.transferId) : null;

  await prisma.$transaction(async (db) => {
    // Status already flipped to SENT atomically in the claim above — just
    // attach the providerPayoutId now that Wise returned success.
    await db.payment.update({
      where: { id: payment.id },
      data: {
        providerPayoutId: transferIdStr,
        failureReason: null,
      },
    });
    await db.paymentTransaction.upsert({
      where: { paymentId: payment.id },
      create: {
        paymentId: payment.id,
        provider: "WISE",
        providerPayoutId: transferIdStr,
        providerStatus: "SENT",
        responsePayload: {
          transferId: result.transferId,
          quoteId: result.quoteId,
          recipientId: result.recipientId,
        } as unknown as object,
      },
      update: {
        providerPayoutId: transferIdStr,
        providerStatus: "SENT",
        responsePayload: {
          transferId: result.transferId,
          quoteId: result.quoteId,
          recipientId: result.recipientId,
        } as unknown as object,
      },
    });
  });

  await createNotification({
    userId: payment.creatorId,
    type: "PAYMENT_SENT",
    title: "Your payout is on the way!",
    body: `$${payment.amount.toFixed(2)} ${payment.currency} has been sent to your Wise account.`,
    linkUrl: `/creator/payments`,
  });

  return NextResponse.json({
    ok: true,
    paymentId: payment.id,
    status: "SENT",
    transferId: result.transferId,
  });
}
