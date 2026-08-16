/**
 * POST /api/brand/payments/[id]/remind — send a real in-app + email nudge
 * so the creator adds payout details. Replaces the 400ms toast stub.
 */
import { NextRequest, NextResponse } from "next/server";
import { requireBrandSession } from "@/lib/brand-auth";
import { guardAdminImpersonation } from "@/lib/admin/impersonation";
import { prisma } from "@/lib/prisma";
import { blockIfCommunityOrg } from "@/lib/community";
import { createNotification } from "@/lib/notification-service";

const ALREADY_PAID = new Set(["SENT", "CONFIRMED"]);

export async function POST(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const { brandId, teamRole, error } = await requireBrandSession();
  if (error) return error;
  if (teamRole !== "OWNER") {
    return NextResponse.json(
      { error: "Only owners can remind a creator." },
      { status: 403 },
    );
  }
  const guarded = await guardAdminImpersonation();
  if (guarded) return guarded;
  const communityBlocked = await blockIfCommunityOrg(brandId!);
  if (communityBlocked) return communityBlocked;

  const { id } = await params;
  const payment = await prisma.payment.findUnique({
    where: { id },
    select: {
      id: true,
      brandId: true,
      status: true,
      creatorId: true,
      campaignId: true,
      creator: { select: { id: true, name: true } },
      brand: { select: { name: true } },
    },
  });
  if (!payment || payment.brandId !== brandId!) {
    return NextResponse.json({ error: "Payment not found" }, { status: 404 });
  }
  if (!payment.creatorId || !payment.creator) {
    return NextResponse.json(
      { error: "No creator to remind." },
      { status: 400 },
    );
  }
  if (ALREADY_PAID.has(payment.status)) {
    return NextResponse.json(
      { error: "This payment is already paid." },
      { status: 409 },
    );
  }

  const brandName = payment.brand?.name ?? "the brand";
  const linkUrl = payment.campaignId
    ? `/campaigns/${payment.campaignId}`
    : "/settings";
  const result = await createNotification({
    userId: payment.creatorId,
    type: "PAYOUT_REMIND",
    title: "Add your payout details",
    body: `${brandName} is ready to pay you. Add PayPal or Wise on your campaign page.`,
    linkUrl,
    dedupeKey: `payout-remind:${payment.id}`,
  });
  if (!result.ok) {
    return NextResponse.json(
      { error: result.error ?? "Could not send the reminder." },
      { status: 500 },
    );
  }
  return NextResponse.json({
    ok: true,
    deduped: result.deduped === true,
  });
}
