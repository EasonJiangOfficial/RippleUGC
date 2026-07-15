import { NextResponse } from "next/server";
import { getStripeConnectEnabled } from "@/lib/site-settings";
import { requireBrandSession } from "@/lib/brand-auth";
import { guardAdminImpersonation } from "@/lib/admin/impersonation";
import {
  getBrandFundingSourceStatus,
  disconnectBrandFundingSource,
} from "@/lib/stripe/connect-funding";

function notFound() {
  return NextResponse.json({ error: "Not found" }, { status: 404 });
}

export async function GET() {
  if (!(await getStripeConnectEnabled())) return notFound();

  const { brandId, error } = await requireBrandSession();
  if (error) return error;

  const source = await getBrandFundingSourceStatus(brandId);
  return NextResponse.json(source);
}

/** Detach the connected bank (no more ACH debits) and clear the stored source. */
export async function DELETE() {
  if (!(await getStripeConnectEnabled())) return notFound();

  const { brandId, error } = await requireBrandSession();
  if (error) return error;

  // Codex D5: detaching the ACH bank is a brand money-config mutation — block admin act-as.
  const guarded = await guardAdminImpersonation();
  if (guarded) return guarded;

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
