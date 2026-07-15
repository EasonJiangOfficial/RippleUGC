import { NextResponse } from "next/server";
import { STRIPE_FC_BALANCES_ENABLED } from "@/lib/feature-flags";
import { getStripeConnectEnabled } from "@/lib/site-settings";
import { requireBrandSession } from "@/lib/brand-auth";
import { refreshBrandBankBalance } from "@/lib/stripe/connect-funding";

function notFound() {
  return NextResponse.json({ error: "Not found" }, { status: 404 });
}

/**
 * POST /api/stripe/connect/funding-source/balance
 *
 * Refreshes the connected bank's Financial Connections balance and returns the
 * snapshot, for the pre-cycle funds check. POST (not GET) because it triggers a
 * billable Stripe FC refresh — call it on explicit user intent (opening the
 * close-cycle modal / a Refresh button), not on every render.
 */
export async function POST() {
  if (!(await getStripeConnectEnabled()) || !STRIPE_FC_BALANCES_ENABLED)
    return notFound();

  const { brandId, error } = await requireBrandSession();
  if (error) return error;

  try {
    const balance = await refreshBrandBankBalance(brandId);
    return NextResponse.json(balance);
  } catch (err) {
    console.error("[connect-funding] balance refresh failed:", err);
    return NextResponse.json(
      {
        error:
          err instanceof Error ? err.message : "Could not load bank balance",
      },
      { status: 400 },
    );
  }
}
