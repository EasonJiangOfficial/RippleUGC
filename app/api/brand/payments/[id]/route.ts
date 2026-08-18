/**
 * PATCH /api/brand/payments/[id] — update a payment's status (approve / mark sent / confirm / fail)
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireBrandSession } from "@/lib/brand-auth";
import { guardAdminImpersonation } from "@/lib/admin/impersonation";
import { prisma } from "@/lib/prisma";
import { toNum } from "@/lib/money";
import { blockIfCommunityOrg } from "@/lib/community";
import { refuseHiddenNavFeature } from "@/lib/org/nav-feature-guard";
import { isConnectManagedPayout } from "@/lib/stripe/connect-guard";
import { CONNECT_PAYMENT_PROVIDER } from "@/lib/stripe/connect-constants";
import { createNotification } from "@/lib/notification-service";

const PAYMENT_STATUSES = [
  "PENDING",
  "APPROVED",
  "SENT",
  "CONFIRMED",
  "FAILED",
] as const;

const patchSchema = z.object({
  status: z.enum(PAYMENT_STATUSES),
  referenceId: z.string().max(200).optional(),
});

export async function PATCH(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const { brandId, teamRole, userId, error } = await requireBrandSession();
  if (error) return error;

  // F10: a paid-state PATCH advances a MONEY state, and a provider-null CONFIRMED
  // manual payment left flippable back to APPROVED enables a SECOND real Pay-Now
  // send. Gate it with the same money-action stack as the Pay-Now routes:
  //   - OWNER-only: a VA seat (teamRole=MANAGER) must not mutate payment money state;
  //   - block admin act-as (an admin acting AS a brand must never move its money);
  //   - block community orgs (metrics-only).
  if (teamRole !== "OWNER") {
    return NextResponse.json(
      { error: "Only owners can update a payment's status" },
      { status: 403 },
    );
  }

  const guarded = await guardAdminImpersonation();
  if (guarded) return guarded;

  const disabled = await refuseHiddenNavFeature(brandId!, userId!, "payments");
  if (disabled) return disabled;

  // COMMUNITY orgs are metrics-only — no payment status mutations.
  const communityBlocked = await blockIfCommunityOrg(brandId!);
  if (communityBlocked) return communityBlocked;

  const { id } = await params;

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const parsed = patchSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Invalid input" },
      { status: 400 },
    );
  }

  const existing = await prisma.payment.findUnique({
    where: { id },
    select: {
      brandId: true,
      status: true,
      payCycleId: true,
      creatorId: true,
    },
  });

  if (!existing || existing.brandId !== brandId!) {
    return NextResponse.json(
      { error: "Payment not found" },
      { status: 404 },
    );
  }

  // Money-lens (task #75): a Payment whose creatorId === brandId is the org
  // paying its own owner (org-root self-payment — the F1/#821 leak). It should
  // never exist (the pay-cycle calc skips creatorId === brandId), but if one
  // leaked in upstream, fail closed here and refuse to mutate/advance it rather
  // than let it be approved or marked sent. Defensive backstop on the write path.
  //
  // Null-safe (post-#830, brandId/creatorId are nullable): only a row where BOTH
  // FKs are non-null AND equal is an org-root self-payment. A detached/system
  // row (either FK null) must NOT be misread as `null === null → self-payment`.
  // The ownership check above already 404s a null-brand row, so this is
  // defense-in-depth for a detached-creator row.
  if (
    existing.creatorId &&
    existing.brandId &&
    existing.creatorId === existing.brandId
  ) {
    return NextResponse.json(
      { error: "This payment is not payable." },
      { status: 422 },
    );
  }

  const { status, referenceId } = parsed.data;

  // A Connect-managed payout (this creator has a Stripe PayoutTransfer for the
  // cycle) must not be manually flipped to a paid/approve state via the legacy
  // lane — it would corrupt the audit trail and misrepresent how the creator
  // was paid. PENDING/FAILED recovery transitions stay allowed.
  if (
    (status === "SENT" || status === "CONFIRMED" || status === "APPROVED") &&
    (await isConnectManagedPayout(existing.payCycleId, existing.creatorId))
  ) {
    return NextResponse.json(
      {
        error:
          "This pay cycle is paid out via Stripe Connect — manual status changes are disabled for it.",
      },
      { status: 409 },
    );
  }

  // S6 (spec §6 invariant 6): a MANUAL advance into a money-moved state (SENT/CONFIRMED)
  // is real payout evidence — it MUST carry a non-empty external reference (e.g. a wire
  // confirmation / transfer id). Refuse the transition BEFORE the claim when none is given,
  // so an owner cannot mark a creator paid with no proof. Checked after the payability
  // guards (ownership / self-payment / Connect) so those conflicts still take precedence.
  const isManualMoneyEvidence = status === "SENT" || status === "CONFIRMED";
  const trimmedReference = referenceId?.trim();
  if (isManualMoneyEvidence && !trimmedReference) {
    return NextResponse.json(
      {
        error:
          "Marking a payment as sent or confirmed requires a non-empty external reference (e.g. a transfer or confirmation id).",
      },
      { status: 400 },
    );
  }

  const data: Record<string, unknown> = { status };
  if (referenceId !== undefined) data.referenceId = referenceId;
  if (status === "APPROVED") data.approvedAt = new Date();
  if (status === "SENT") data.sentAt = new Date();
  if (status === "CONFIRMED") data.confirmedAt = new Date();

  // Codex F2 (two-lane double-pay race): the isConnectManagedPayout check above
  // is a READ, then this is an unconditional write — a classic check-then-act. In
  // the window between the close-commit (which sentinel-stamps Payment.provider =
  // STRIPE_CONNECT) and the prep-commit (which creates the PayoutTransfer) there
  // is NO transfer yet, so the guard passes; a brand could pay out-of-band and
  // mark this Payment SENT here, and prep would then ALSO pay it via Connect. A
  // crash between close and prep stretches that window to hours.
  //
  // Close it ATOMICALLY: a paid-state transition (APPROVED/SENT/CONFIRMED) is a
  // guarded updateMany that refuses a Connect-sentinel row in the SAME statement,
  // mirroring the PayPal/Wise `provider IN (null, PAYPAL/WISE)` claim. count === 0
  // ⇒ the row is Connect-claimed (or gone) → 409, never a silent double-pay. The
  // isConnectManagedPayout guard above is kept as defense-in-depth (it 409s the
  // already-has-transfer case earlier). PENDING/FAILED recovery stays
  // unconditional — those are not payable states and carry no double-pay risk.
  const isPaidStateTransition =
    status === "APPROVED" || status === "SENT" || status === "CONFIRMED";
  if (isPaidStateTransition) {
    // F10: paid-state transitions are FORWARD-ONLY (APPROVED → SENT → CONFIRMED),
    // mirroring the recovery-branch status CAS below. A target paid state is
    // reachable ONLY from a strictly-earlier (or equal, for an idempotent re-write)
    // NON-FAILED state:
    //   → APPROVED  from {PENDING, APPROVED}
    //   → SENT      from {PENDING, APPROVED, SENT}
    //   → CONFIRMED from {PENDING, APPROVED, SENT, CONFIRMED}
    // so any transition OUT of SENT/CONFIRMED matches 0 rows → 409, and CONFIRMED is
    // terminal. This closes the money bug in the defect: a provider-null CONFIRMED
    // manual payment could otherwise be PATCHed back to APPROVED and then sent a
    // SECOND time via Pay Now (which re-claims a PENDING/APPROVED row). The provider
    // exclusion below (the pre-existing Connect double-pay guard) is kept in the SAME
    // statement, so a 0-row claim is either an illegal transition or a Connect row.
    const paidAllowedFrom =
      status === "APPROVED"
        ? (["PENDING", "APPROVED"] as const)
        : status === "SENT"
          ? (["PENDING", "APPROVED", "SENT"] as const)
          : (["PENDING", "APPROVED", "SENT", "CONFIRMED"] as const); // CONFIRMED
    const claimed = await prisma.payment.updateMany({
      where: {
        id,
        // Forward-only status CAS (F10) — a transition out of SENT/CONFIRMED (or from
        // FAILED) is not in the legal source set → 0 rows.
        status: { in: [...paidAllowedFrom] },
        // Everything EXCEPT the Connect sentinel — explicit null branch because a
        // Prisma `not` on a nullable column must not silently exclude null rows.
        OR: [
          { provider: null },
          { provider: { not: CONNECT_PAYMENT_PROVIDER } },
        ],
      },
      data,
    });
    if (claimed.count === 0) {
      return NextResponse.json(
        {
          error:
            "This payment cannot be updated to that status — it is either paid out via Stripe Connect or no longer in a state that allows this change.",
        },
        { status: 409 },
      );
    }
  } else {
    // Codex G13(e): the PENDING/FAILED recovery branch was a bare, unconditional
    // update — a Payment already SENT/CONFIRMED could be flipped back to PENDING,
    // re-arming the Pay-Now claim and enabling a SECOND real transfer (SENT → PATCH
    // PENDING → Pay-Now again → double transfer). Guard it with a status CAS enforcing
    // the legal recovery matrix:
    //   → PENDING  allowed only from FAILED (retry) or APPROVED (un-approve)
    //   → FAILED   allowed only from PENDING or APPROVED
    // Transitions OUT of SENT/CONFIRMED are FORBIDDEN via this route (count === 0 →
    // 409, matching the paid-state CAS idiom above). Provider-aware: a Connect-sentinel
    // row is never hand-flipped here either (it is managed by the Connect lane).
    const allowedFrom =
      status === "PENDING"
        ? (["FAILED", "APPROVED"] as const)
        : (["PENDING", "APPROVED"] as const);
    const recovered = await prisma.payment.updateMany({
      where: {
        id,
        status: { in: [...allowedFrom] },
        OR: [
          { provider: null },
          { provider: { not: CONNECT_PAYMENT_PROVIDER } },
        ],
      },
      data,
    });
    if (recovered.count === 0) {
      return NextResponse.json(
        {
          error: `Payment cannot transition to ${status} from its current state.`,
        },
        { status: 409 },
      );
    }
  }

  // S6: the transition claimed successfully (any 0-row claim returned 409 above). For a
  // money-moved transition, record the MANUAL payout evidence — a PaymentTransaction stamped
  // provider=MANUAL with the external reference — and notify the creator that they were paid.
  // trimmedReference is guaranteed non-empty here (the pre-claim guard rejected an empty one).
  if (isManualMoneyEvidence) {
    await prisma.paymentTransaction.upsert({
      where: { paymentId: id },
      create: {
        paymentId: id,
        provider: "MANUAL",
        providerPayoutId: trimmedReference,
        providerStatus: status,
        responsePayload: {
          manual: true,
          reference: trimmedReference,
          status,
        } as unknown as object,
      },
      update: {
        provider: "MANUAL",
        providerPayoutId: trimmedReference,
        providerStatus: status,
        responsePayload: {
          manual: true,
          reference: trimmedReference,
          status,
        } as unknown as object,
      },
    });

    // Notify the creator (a deleted/detached creator has a null id — nothing to notify).
    if (existing.creatorId) {
      const confirmed = status === "CONFIRMED";
      await createNotification({
        userId: existing.creatorId,
        type: confirmed ? "PAYMENT_CONFIRMED" : "PAYMENT_SENT",
        title: confirmed
          ? "Your payment is confirmed"
          : "Your payout is on the way!",
        body: confirmed
          ? `Your payment has been confirmed (reference ${trimmedReference}).`
          : `Your payout has been marked sent (reference ${trimmedReference}).`,
        linkUrl: "/creator/payments",
      });
    }
  }

  const updated = await prisma.payment.findUniqueOrThrow({
    where: { id },
    include: {
      creator: { select: { id: true, name: true, email: true } },
      campaign: { select: { id: true, name: true } },
    },
  });

  // Serialize the Decimal `amount` to a plain number (audit P1-8).
  return NextResponse.json({ ...updated, amount: toNum(updated.amount) });
}
