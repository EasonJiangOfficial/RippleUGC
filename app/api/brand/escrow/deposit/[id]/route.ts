/**
 * GET /api/brand/escrow/deposit/[id]
 *
 * Poll a deposit's status (spec §4.1) — for the UI (U5) to show "processing" /
 * "pending settlement (1-3 business days)" / "available" / a failure reason
 * after `POST /deposit` kicks off the PaymentIntent.
 */
import { NextRequest, NextResponse } from "next/server";
import { requireBrandSession } from "@/lib/brand-auth";
import { getEscrowDepositForBrand } from "@/lib/escrow/deposits";

export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const { brandId, error } = await requireBrandSession();
  if (error) return error;

  const { id } = await params;
  const deposit = await getEscrowDepositForBrand(id, brandId);
  if (!deposit) {
    return NextResponse.json({ error: "Deposit not found" }, { status: 404 });
  }

  return NextResponse.json({ deposit });
}
