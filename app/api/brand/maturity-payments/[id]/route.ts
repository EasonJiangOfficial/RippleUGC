/**
 * PATCH /api/brand/maturity-payments/[id] — recovery lane for a
 * PayCycleMaturityPayment.
 *
 * SCOPE is deliberately narrow (brief item 8): the ONLY transition this route
 * performs is FAILED → PENDING — re-arming a definitively-failed maturity
 * payout so the owner can retry it via the Wise/PayPal dispatch route. This is
 * the maturity-window analogue of the per-Payment PATCH recovery branch, but
 * trimmed to the one transition maturity payments actually need:
 *   - No paid-state advance (SENT/CONFIRMED) — maturity payouts reach SENT only
 *     through the atomic-claim dispatch route, never a manual hand-flip.
 *   - No APPROVED lane — maturity payments are dispatched straight from PENDING.
 *
 * Two invariants protect the money path:
 *   1. FORWARD-ONLY status CAS: the flip is an `updateMany` guarded on
 *      `status = "FAILED"`, so a SENT/PENDING row (or a row that changed under a
 *      concurrent request) matches 0 rows → 409. A SENT row can NEVER be flipped
 *      back to PENDING to re-arm a SECOND real send.
 *   2. VERIFY-ON-RETRY fingerprint (brief item 5): the recipient fingerprint was
 *      frozen at the first dispatch attempt. Before re-arming, recompute it from
 *      the CURRENT CreatorPayoutInfo and refuse the retry if the destination
 *      changed — so a failed payout cannot be re-armed toward a destination that
 *      was edited while the row sat FAILED. The fingerprint itself is LEFT frozen
 *      (never cleared), so the subsequent dispatch also verifies (not refreezes).
 *
 * Escrow reservation state is intentionally untouched here: a definitive
 * escrow-backed failure already reopened the reservation (via the reversal
 * ledger entry) in the dispatch route, and a successful retry re-consumes it
 * there. The PATCH only moves the payment row.
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireBrandSession } from "@/lib/brand-auth";
import { guardAdminImpersonation } from "@/lib/admin/impersonation";
import { prisma } from "@/lib/prisma";
import { toNum } from "@/lib/money";
import { decrypt } from "@/lib/encrypt";
import { blockIfCommunityOrg } from "@/lib/community";
import { recipientFingerprint } from "@/lib/payout/recipient-fingerprint";

const patchSchema = z.object({
  // Recovery-only: PENDING is the sole legal target on this route.
  status: z.literal("PENDING"),
});

interface CreatorPayoutDetails {
  paypalEmail?: string;
  wiseEmail?: string;
  wisePaymentLink?: string;
}

export async function PATCH(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
): Promise<NextResponse> {
  const { brandId, teamRole, error } = await requireBrandSession();
  if (error) return error;

  // Same money-action stack as the dispatch routes: re-arming a FAILED payout is
  // a money action (it makes the row payable again), so it is OWNER-only, blocks
  // admin act-as, and blocks metrics-only community orgs.
  if (teamRole !== "OWNER") {
    return NextResponse.json(
      { error: "Only owners can update a maturity payment's status" },
      { status: 403 },
    );
  }
  const guarded = await guardAdminImpersonation();
  if (guarded) return guarded;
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
      {
        error:
          parsed.error.issues[0]?.message ??
          "Only a FAILED → PENDING recovery is supported on this route",
      },
      { status: 400 },
    );
  }

  const existing = await prisma.payCycleMaturityPayment.findFirst({
    where: { id, brandId: brandId! },
    select: {
      brandId: true,
      creatorId: true,
      status: true,
      recipientFingerprint: true,
    },
  });
  if (!existing) {
    return NextResponse.json({ error: "Maturity payment not found" }, { status: 404 });
  }

  // Defensive org-root self-payment backstop (mirrors the dispatch routes).
  if (existing.creatorId && existing.brandId && existing.creatorId === existing.brandId) {
    return NextResponse.json({ error: "This payment is not payable." }, { status: 422 });
  }

  // ── VERIFY-ON-RETRY fingerprint (brief item 5) ─────────────────────────────
  // Only when a fingerprint was frozen (i.e. the row was actually dispatched
  // before). Recompute from the CURRENT payout destination and refuse if it
  // drifted. Fail-closed: an unreadable/missing destination blocks the retry
  // rather than silently re-arming toward an unknown target.
  if (existing.recipientFingerprint) {
    if (!existing.creatorId) {
      return NextResponse.json(
        { error: "This payment's creator account no longer exists." },
        { status: 409 },
      );
    }
    const payoutInfo = await prisma.creatorPayoutInfo.findUnique({
      where: { creatorId_brandId: { creatorId: existing.creatorId, brandId: brandId! } },
    });
    if (!payoutInfo || (payoutInfo.method !== "WISE" && payoutInfo.method !== "PAYPAL")) {
      return NextResponse.json(
        { error: "Creator has not provided payout details for this brand" },
        { status: 400 },
      );
    }
    let details: CreatorPayoutDetails;
    try {
      details = JSON.parse(decrypt(payoutInfo.details)) as CreatorPayoutDetails;
    } catch {
      return NextResponse.json(
        { error: "Unable to read creator payout details. Ask the creator to re-enter them" },
        { status: 500 },
      );
    }
    let current: string;
    try {
      current = recipientFingerprint({
        method: payoutInfo.method,
        wiseEmail: details.wiseEmail?.trim(),
        paypalEmail: details.paypalEmail?.trim(),
      });
    } catch (err: unknown) {
      // fingerprintKey() fails closed on a missing/malformed ENCRYPTION_KEY.
      return NextResponse.json(
        {
          error:
            err instanceof Error ? err.message : "Unable to fingerprint recipient",
        },
        { status: 500 },
      );
    }
    if (current !== existing.recipientFingerprint) {
      return NextResponse.json(
        {
          error:
            "Payout destination changed since this payout was first attempted — refusing to re-arm it toward the new destination. Ask the creator to confirm their details, then dispatch a fresh payment.",
        },
        { status: 409 },
      );
    }
  }

  // ── FORWARD-ONLY recovery CAS: FAILED → PENDING only ───────────────────────
  const recovered = await prisma.payCycleMaturityPayment.updateMany({
    where: { id, brandId: brandId!, status: "FAILED" },
    data: { status: "PENDING", failureReason: null },
  });
  if (recovered.count === 0) {
    return NextResponse.json(
      {
        error:
          "This maturity payment cannot be re-armed — it is not in a FAILED state.",
      },
      { status: 409 },
    );
  }

  const updated = await prisma.payCycleMaturityPayment.findUniqueOrThrow({
    where: { id },
    include: { creator: { select: { id: true, name: true, email: true } } },
  });
  return NextResponse.json({ ...updated, amount: toNum(updated.amount) });
}
