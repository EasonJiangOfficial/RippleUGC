/**
 * POST /api/brand/payments/[id]/remind
 *
 * Sends a real in-app + email reminder asking the creator to add PayPal/Wise
 * details. The PayNow modal "Remind creator" button used to fake this.
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireBrandManager } from "@/lib/brand-auth";
import { parseJsonBody } from "@/lib/api/json-boundary";
import {
  remindCreatorToAddPayoutInfo,
  type RemindCreatorKind,
} from "@/lib/payout/remind-creator";

const bodySchema = z.object({
  kind: z.enum(["PAYMENT", "MATURITY_PAYMENT"]).optional(),
});

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const { brandId, error } = await requireBrandManager();
  if (error) return error;

  const { id } = await params;
  const parsed = bodySchema.safeParse(await parseJsonBody(req));
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid request." }, { status: 400 });
  }

  const result = await remindCreatorToAddPayoutInfo({
    brandId: brandId!,
    paymentId: id,
    kind: parsed.data.kind as RemindCreatorKind | undefined,
  });

  if (!result.ok) {
    return NextResponse.json(
      { error: result.message, reason: result.reason },
      { status: result.status },
    );
  }

  return NextResponse.json({
    ok: true,
    deduped: result.deduped,
    notificationId: result.notificationId,
  });
}
