import { NextResponse } from "next/server";
import { STRIPE_CONNECT_ENABLED } from "@/lib/feature-flags";
import { requireBrandSession } from "@/lib/brand-auth";
import {
  getBrandFundingSourceStatus,
  disconnectBrandFundingSource,
} from "@/lib/stripe/connect-funding";

function notFound() {
  return NextResponse.json({ error: "Not found" }, { status: 404 });
}

export async function GET() {
  if (!STRIPE_CONNECT_ENABLED) return notFound();

  const { brandId, error } = await requireBrandSession();
  if (error) return error;

  const source = await getBrandFundingSourceStatus(brandId);
  return NextResponse.json(source);
}

/** Detach the connected bank (no more ACH debits) and clear the stored source. */
export async function DELETE() {
  if (!STRIPE_CONNECT_ENABLED) return notFound();

  const { brandId, error } = await requireBrandSession();
  if (error) return error;

  try {
    const source = await disconnectBrandFundingSource(brandId);
    return NextResponse.json(source);
  } catch (err) {
    console.error("[connect-funding] disconnect failed:", err);
    return NextResponse.json(
      {
        error:
          err instanceof Error ? err.message : "Could not disconnect the bank",
      },
      { status: 400 },
    );
  }
}
