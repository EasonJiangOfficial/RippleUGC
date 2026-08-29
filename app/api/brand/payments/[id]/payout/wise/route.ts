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
import { sendWisePayout, getWiseAvailableBalance } from "@/lib/payout/wise-payouts";
import { classifyPayoutCurrency } from "@/lib/payout/payout-currencies";
import {
  acquireManualSpendReservation,
  commitReservation,
  releaseReservation,
} from "@/lib/payout/wise-spend-reservation";
import { blockIfCommunityOrg } from "@/lib/community";
import { refuseHiddenNavFeature } from "@/lib/org/nav-feature-guard";
import { guardAdminImpersonation } from "@/lib/admin/impersonation";
import { isConnectManagedPayout } from "@/lib/stripe/connect-guard";
import { acquirePayCycleBoundaryLock } from "@/lib/pay-cycle-boundary-lock";
import { recordAlert } from "@/lib/alerts/record";
import { ALERT_SOURCES, ALERT_CODES } from "@/lib/alerts/registry";
import {
  assertPayoutLaunchAllowed,
  PayoutLaunchBlockedError,
} from "@/lib/payout/launch-gate";
import { getWiseAllSendsEnabled } from "@/lib/site-settings";

interface WisePayoutDetails {
  wiseEmail?: string;
  wisePaymentLink?: string;
  paypalEmail?: string;
  /** Optional creator-chosen DELIVERY currency; absent ⇒ USD (see below). */
  wisePayoutCurrency?: string;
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

  // C1 (spec 3.1 / §6 invariant 1): the LAUNCH GATE, fail-closed, BEFORE any Payment read
  // or credential decrypt. A brand not in the per-brand Wise allowlist can never initiate a
  // manual Wise send — the manual Pay Now lane is subject to the SAME allowlist as the
  // automatic batch (rail MANUAL_WISE). A blocked call does zero DB/provider work.
  try {
    await assertPayoutLaunchAllowed(brandId!, "MANUAL_WISE");
  } catch (err) {
    if (err instanceof PayoutLaunchBlockedError) {
      return NextResponse.json(
        { error: err.message, reason: err.reason },
        { status: 403 },
      );
    }
    throw err;
  }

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

  // S3 (spec §6 invariant 3) belt-and-braces: the send always uses currency "USD", so a
  // stored non-USD row would ship the numeric amount as USD (the 100,000-JPY→USD exploit).
  // The create schema now pins USD, but verify the STORED currency here too — BEFORE the
  // balance probe, the claim, or any provider call — so a legacy/side-channel non-USD row
  // can never be paid out.
  if (payment.currency !== "USD") {
    return NextResponse.json(
      { error: "This payment is not denominated in USD and cannot be paid out." },
      { status: 422 },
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
          "This pay cycle is paid out via Stripe Connect. Wise payout is disabled for it.",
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

  // The creator's chosen DELIVERY currency, or undefined when they never chose
  // one — which is every creator who predates this feature, and which resolves
  // to the exact legacy USD→USD send inside sendWisePayout. Deliberately passed
  // through as `undefined` rather than defaulted to "USD" here, so the no-choice
  // case takes `resolveTargetCurrency`'s default branch untouched.
  const wisePayoutCurrency = details?.wisePayoutCurrency?.trim() || undefined;

  // Refuse a currency we already KNOW Wise won't pay to an email recipient
  // BEFORE the balance probe, the spend reservation and the atomic SENT claim.
  // The send-time account-requirements probe would also refuse it (and is still
  // the authority — it catches corridors this table doesn't know about), but by
  // then we'd have claimed the row SENT and have to walk it back to FAILED for a
  // condition that was knowable up front. Stored currencies are validated at
  // save time, so reaching this guard means legacy or side-channel data.
  if (wisePayoutCurrency) {
    const verdict = classifyPayoutCurrency(wisePayoutCurrency);
    if (!verdict.ok) {
      return NextResponse.json({ error: verdict.message }, { status: 422 });
    }
  }

  // C1 (spec 3.1/§5): the GLOBAL Wise emergency stop (`wiseAllSendsEnabled`), read FRESH as
  // the pre-send "before transfer create" gate. When OFF, NO manual send starts — no SENT
  // claim, no transfer created. The `beforeFund` hook below re-checks it immediately before
  // funding so an operator flip mid-send still halts the fund (fail-closed on throw). This
  // is the manual-lane analogue of the batch's final kill gates (spec 3.3).
  if (!(await getWiseAllSendsEnabled({ fresh: true }))) {
    return NextResponse.json(
      { error: "Wise payouts are temporarily paused. Try again shortly." },
      { status: 403 },
    );
  }

  // ── G5 closure (spec 3.3/§5): per-brand SPEND serialization on the manual lane ──
  // A manual "Pay Now" moves REAL money exactly like the automatic batch, so it must be
  // serialized against every OTHER active Wise reservation for this brand — a concurrent
  // batch OR another manual send. Preflight the AVAILABLE USD balance OUTSIDE any lock
  // (never pin a DB connection across the Wise HTTP call), then reserve THIS payment's
  // whole amount under the per-brand advisory lock. The reservation compares the balance
  // against every OTHER active reservation, so a concurrent batch counts this manual hold
  // as an "other" and can't pass the SAME balance snapshot a second time (the G5 manual-vs-
  // batch partial-cycle race). Unknown balance FAILS CLOSED. On decline: send NOTHING (no
  // claim, no transfer) and 409 with truthful copy — this is the manual-lane analogue of
  // the batch's all-or-nothing preflight (`lib/payout/wise-batch.ts`).
  const amountCents = Math.round(toNum(payment.amount) * 100);
  const balanceProbe = await getWiseAvailableBalance(brandId!, "USD");
  const availableBalanceCents = balanceProbe.ok
    ? Math.round(balanceProbe.availableUsd * 100)
    : null;
  const reservation = await acquireManualSpendReservation({
    brandId: brandId!,
    paymentId: payment.id,
    amountCents,
    availableBalanceCents,
  });
  if (!reservation.ok) {
    const requiredUsd = (amountCents / 100).toFixed(2);
    return NextResponse.json(
      {
        error:
          reservation.reason === "unknown_balance"
            ? "We couldn't confirm your Wise balance, so no payout was sent. Check your Wise connection and try again."
            : `Your available Wise balance is short of the $${requiredUsd} needed for this payout. No money was sent. Top up your Wise balance and try again.`,
        reason: reservation.reason,
      },
      { status: 409 },
    );
  }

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
    // Lost the claim race (a peer already flipped it SENT) — nothing was sent by us, so
    // free the reservation immediately (idempotent) rather than leaking a durable hold.
    await releaseReservation(reservation.reservationId);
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
      // The uncap, actually reaching a creator. `currency` (what we DEBIT) stays
      // USD forever; this is what they RECEIVE. Undefined for a creator who
      // chose nothing, which is byte-identical to the pre-uncap send. The USD
      // amount remains the obligation either way — Payment.amount and the ledger
      // are untouched by this (see the FX contract on WisePayoutInput).
      targetCurrency: wisePayoutCurrency,
    },
    {
      // M1/M2 (spec 3.5, S4): 2-arg hook — persist the transfer id AND the IMMUTABLE
      // providerEnvironment (SANDBOX|LIVE) the transfer executed against, at create time, so
      // a sandbox send can never flip a live obligation and reconciliation polls the right env.
      onTransferCreated: async (transferId, environment) => {
        const idStr = String(transferId);
        await prisma.$transaction(async (db) => {
          await db.payment.update({
            where: { id: payment.id },
            data: { providerPayoutId: idStr, providerEnvironment: environment },
          });
          await db.paymentTransaction.upsert({
            where: { paymentId: payment.id },
            create: {
              paymentId: payment.id,
              provider: "WISE",
              providerPayoutId: idStr,
              providerStatus: "CREATED",
              providerEnvironment: environment,
              responsePayload: { transferId } as unknown as object,
            },
            update: {
              providerPayoutId: idStr,
              providerStatus: "CREATED",
              providerEnvironment: environment,
            },
          });
        });
      },
      // C1 (spec 3.1/§5): the FINAL emergency-stop gate, re-checked FRESH immediately BEFORE
      // funding. Return false to ABORT the fund (a mid-send kill-switch flip). The transfer
      // was already created + its id/env persisted above, so the row stays SENT for
      // reconciliation (result.haltedBeforeFund). A throwing gate FAILS CLOSED (never funds).
      beforeFund: () => getWiseAllSendsEnabled({ fresh: true }),
    },
  );

  // M1/M2 (S4): the environment the send executed against — stamped on every terminal write
  // below so Payment + PaymentTransaction carry the immutable provenance.
  const sendEnvironment = result.providerEnvironment ?? null;

  const now = new Date();

  if (!result.ok) {
    const failureReason = result.error ?? "Unknown Wise error";

    // C1 (spec 3.1/§5): the emergency stop (`wiseAllSendsEnabled`) flipped OFF BETWEEN
    // transfer-create and fund, so funding was DELIBERATELY skipped by the beforeFund gate.
    // The transfer WAS created and its id + env were already persisted by onTransferCreated;
    // the claim left the row SENT. Leave it SENT for reconciliation (NEVER guess FAILED —
    // distinct from an AMBIGUOUS network failure), do NOT notify the creator (money
    // unconfirmed), and surface a 202 so the operator can retry once the stop is lifted.
    //
    // The row's PaymentTransaction is stamped HALTED_BEFORE_FUND (matching the batch lane,
    // lib/payout/wise-batch.ts) rather than being left at the onTransferCreated hook's
    // "CREATED". That distinction is load-bearing: "CREATED" is ALSO the escrow lane's
    // terminal success marker, so leaving it here made "created but never funded"
    // indistinguishable from "sent successfully" and the brand was shown PAID — with the
    // amount removed from total owed — for money that never moved. lib/payout-status.ts
    // reads this marker to render PROCESSING and keep the amount owed.
    if (result.haltedBeforeFund && result.transferId != null) {
      const haltedTransferId = String(result.transferId);
      await prisma.paymentTransaction.upsert({
        where: { paymentId: payment.id },
        create: {
          paymentId: payment.id,
          provider: "WISE",
          providerPayoutId: haltedTransferId,
          providerStatus: "HALTED_BEFORE_FUND",
          ...(sendEnvironment ? { providerEnvironment: sendEnvironment } : {}),
          responsePayload: { error: failureReason } as unknown as object,
        },
        update: {
          providerPayoutId: haltedTransferId,
          providerStatus: "HALTED_BEFORE_FUND",
          ...(sendEnvironment ? { providerEnvironment: sendEnvironment } : {}),
          responsePayload: { error: failureReason } as unknown as object,
        },
      });
      await recordAlert({
        severity: "WARN",
        source: ALERT_SOURCES.API_BRAND_WISE_PAYOUT,
        code: ALERT_CODES.WISE_FUND_INDETERMINATE,
        message: `Payment ${payment.id}: manual Wise payout HALTED before funding — the wiseAllSendsEnabled emergency stop was OFF at the fund gate. Transfer ${result.transferId} exists at Wise UNFUNDED and the row is left SENT; creator NOT notified (money unconfirmed). MANUAL RECONCILIATION REQUIRED: an unfunded transfer emits no webhook and Wise reports it as non-terminal indefinitely, so nothing will resolve this row on its own — fund/re-drive or cancel transfer ${result.transferId} in Wise. Do NOT blind-retry (the id is live).`,
        entityType: "payment",
        entityId: payment.id,
        context: {
          paymentId: payment.id,
          brandId: brandId!,
          transferId: result.transferId,
        },
      });
      // The transfer WAS created and left SENT for reconciliation — money may yet move, so
      // COMMIT the durable hold (reconciliation releases it on CONFIRM/definitive failure).
      await commitReservation(reservation.reservationId);
      return NextResponse.json(
        {
          ok: true,
          paymentId: payment.id,
          status: "SENT",
          reconciling: true,
          halted: true,
        },
        { status: 202 },
      );
    }

    // Codex G3(F4): AMBIGUOUS funding AFTER the transfer was created — outcome
    // unknown. LEAVE the row SENT (the claim set it; the pre-fund hook persisted the
    // id). Never guess FAILED; never notify the creator (money unconfirmed).
    //
    // The hourly track sweep (lib/payout/wise-reconcile.ts, wired at
    // worker/index.ts's "track-payouts" tick) polls this row and settles it to
    // CONFIRMED/FAILED once Wise reaches a terminal state. It CANNOT resolve a
    // transfer that was never funded: Wise reports that as `incoming_payment_waiting`,
    // which maps back to non-terminal SENT forever. For that case the sweep's stuck
    // alert fires past the 6h threshold and an operator must reconcile by hand. Until
    // then the row reads PROCESSING to the brand and stays in total owed
    // (lib/payout-status.ts) — it is never shown as PAID.
    if (result.fundingOutcome === "AMBIGUOUS" && result.transferId != null) {
      const transferIdStr = String(result.transferId);
      await prisma.$transaction(async (db) => {
        await db.payment.update({
          where: { id: payment.id },
          data: {
            providerPayoutId: transferIdStr,
            ...(sendEnvironment ? { providerEnvironment: sendEnvironment } : {}),
          },
        });
        await db.paymentTransaction.upsert({
          where: { paymentId: payment.id },
          create: {
            paymentId: payment.id,
            provider: "WISE",
            providerPayoutId: transferIdStr,
            providerStatus: "FUNDING_INDETERMINATE",
            ...(sendEnvironment ? { providerEnvironment: sendEnvironment } : {}),
            responsePayload: { error: failureReason } as unknown as object,
          },
          update: {
            providerPayoutId: transferIdStr,
            providerStatus: "FUNDING_INDETERMINATE",
            ...(sendEnvironment ? { providerEnvironment: sendEnvironment } : {}),
            responsePayload: { error: failureReason } as unknown as object,
          },
        });
      });
      await recordAlert({
        severity: "ERROR",
        source: ALERT_SOURCES.API_BRAND_WISE_PAYOUT,
        code: ALERT_CODES.WISE_FUND_INDETERMINATE,
        message: `Payment ${payment.id}: manual Wise payout funding outcome INDETERMINATE (${failureReason}) after transfer ${transferIdStr} was created. Left SENT (never guessed FAILED) — the hourly track sweep settles it if Wise reaches a terminal state. If the transfer was never funded Wise reports it non-terminal indefinitely and the sweep CANNOT resolve it: MANUAL RECONCILIATION REQUIRED — check transfer ${transferIdStr} in Wise and fund or cancel it. Creator NOT notified (money unconfirmed).`,
        entityType: "payment",
        entityId: payment.id,
        context: {
          paymentId: payment.id,
          brandId: brandId!,
          transferId: result.transferId,
        },
      });
      // In flight — the transfer exists and money MAY have moved, so COMMIT the hold; the
      // reconciliation sweep releases it once the transfer resolves.
      await commitReservation(reservation.reservationId);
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
          ...(sendEnvironment ? { providerEnvironment: sendEnvironment } : {}),
        },
      });
      await db.paymentTransaction.upsert({
        where: { paymentId: payment.id },
        create: {
          paymentId: payment.id,
          provider: "WISE",
          providerPayoutId: result.transferId ? String(result.transferId) : null,
          providerStatus: "FAILED",
          ...(sendEnvironment ? { providerEnvironment: sendEnvironment } : {}),
          responsePayload: { error: failureReason } as unknown as object,
        },
        update: {
          providerPayoutId: result.transferId ? String(result.transferId) : null,
          providerStatus: "FAILED",
          ...(sendEnvironment ? { providerEnvironment: sendEnvironment } : {}),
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
      // The list, not `/brand/payments/${payment.id}` — there is no per-payment
      // page (`app/brand/payments/[id]` has never existed), so the deep link
      // this used to build 404'd.
      linkUrl: "/brand/payments",
    });

    // Money did NOT move (definitive REJECTED / transfer-create failure / no-id) — RELEASE
    // the hold so the brand's next spend sees this balance again.
    await releaseReservation(reservation.reservationId);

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
        ...(sendEnvironment ? { providerEnvironment: sendEnvironment } : {}),
      },
    });
    await db.paymentTransaction.upsert({
      where: { paymentId: payment.id },
      create: {
        paymentId: payment.id,
        provider: "WISE",
        providerPayoutId: transferIdStr,
        providerStatus: "SENT",
        ...(sendEnvironment ? { providerEnvironment: sendEnvironment } : {}),
        responsePayload: {
          transferId: result.transferId,
          quoteId: result.quoteId,
          recipientId: result.recipientId,
        } as unknown as object,
      },
      update: {
        providerPayoutId: transferIdStr,
        providerStatus: "SENT",
        ...(sendEnvironment ? { providerEnvironment: sendEnvironment } : {}),
        responsePayload: {
          transferId: result.transferId,
          quoteId: result.quoteId,
          recipientId: result.recipientId,
        } as unknown as object,
      },
    });
  });

  // Money moved — COMMIT the durable hold so a concurrent process can't re-spend the same
  // balance; the reconciliation sweep releases it once the transfer CONFIRMs.
  await commitReservation(reservation.reservationId);

  await createNotification({
    userId: payment.creatorId,
    type: "PAYMENT_SENT",
    title: "Your payout is on the way!",
    body: `$${payment.amount.toFixed(2)} ${payment.currency} has been sent to your Wise account.`,
    linkUrl: "/finances",
  });

  return NextResponse.json({
    ok: true,
    paymentId: payment.id,
    status: "SENT",
    transferId: result.transferId,
  });
}
