import { NextResponse } from "next/server";
import { STRIPE_FC_BALANCES_ENABLED } from "@/lib/feature-flags";
import { getStripeConnectEnabled } from "@/lib/site-settings";
import { requireBrandSession } from "@/lib/brand-auth";
import { guardAdminImpersonation } from "@/lib/admin/impersonation";
import { blockIfCommunityOrg } from "@/lib/community";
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

  const { brandId, teamRole, error } = await requireBrandSession();
  if (error) return error;

  // F14: a Financial Connections balance refresh is BILLABLE (Stripe charges per
  // refresh) and reads the linked bank's balance — gate it with the SAME money-action
  // stack as the sibling funding-source routes (setup / confirm / DELETE):
  //   - OWNER-only: a VA seat (teamRole=MANAGER) must not incur refresh charges or
  //     read the balance;
  //   - block admin act-as (an admin acting AS a brand must not spend the brand's money);
  //   - block community orgs (metrics-only, never a funding configuration).
  if (teamRole !== "OWNER") {
    return NextResponse.json(
      { error: "Only owners can manage the payout bank" },
      { status: 403 },
    );
  }

  const guarded = await guardAdminImpersonation();
  if (guarded) return guarded;

  const communityBlocked = await blockIfCommunityOrg(brandId!);
  if (communityBlocked) return communityBlocked;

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
