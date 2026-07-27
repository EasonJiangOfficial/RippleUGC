/**
 * POST /api/brand/escrow/deposit/preview
 *
 * Fee preview (spec §4.1) — shown BEFORE confirm. Pure/stateless: no money
 * moves, no row is created. `amountCents` is the GROSS amount the brand would
 * be charged/debited; the response shows the fee and what would actually land
 * in escrow (netCreditedCents).
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireBrandSession } from "@/lib/brand-auth";
import { previewEscrowDeposit } from "@/lib/escrow/deposits";

// Hard cap so a fat-fingered amount cannot compute an absurd fee preview.
// $1,000,000 in cents.
const MAX_DEPOSIT_AMOUNT_CENTS = 100_000_000;

const previewSchema = z.object({
  method: z.enum(["CARD", "ACH_DEBIT"]),
  amountCents: z
    .number()
    .int("amountCents must be an integer number of cents")
    .positive("amountCents must be positive")
    .max(MAX_DEPOSIT_AMOUNT_CENTS, "Amount is too large"),
});

export async function POST(req: NextRequest) {
  // READ-ONLY: any team member may preview fees — no money moves here.
  const brand = await requireBrandSession();
  if (brand.error) return brand.error;

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const parsed = previewSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.flatten().fieldErrors },
      { status: 400 },
    );
  }

  const preview = previewEscrowDeposit(parsed.data);
  return NextResponse.json(preview);
}
