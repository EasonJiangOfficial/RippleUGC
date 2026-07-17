import { NextResponse } from "next/server";
import { getStripeConnectEnabled } from "@/lib/site-settings";
import { requireBrandSession } from "@/lib/brand-auth";
import { guardAdminImpersonation } from "@/lib/admin/impersonation";
import { blockIfCommunityOrg } from "@/lib/community";
import { createBrandFundingSetupIntent } from "@/lib/stripe/connect-funding";

function notFound() {
  return NextResponse.json({ error: "Not found" }, { status: 404 });
}

export async function POST() {
  if (!(await getStripeConnectEnabled())) return notFound();

  const { brandId, teamRole, error } = await requireBrandSession();
  if (error) return error;

  // Codex G13(c): starting the brand ACH bank setup is a money-config mutation —
  // OWNER-only (VA seats must not) + community-org block, mirroring payout-method.
  if (teamRole !== "OWNER") {
    return NextResponse.json(
      { error: "Only owners can manage the payout bank" },
      { status: 403 },
    );
  }

  // Codex D5: block admin act-as.
  const guarded = await guardAdminImpersonation();
  if (guarded) return guarded;

  // COMMUNITY orgs are metrics-only — no funding configuration.
  const communityBlocked = await blockIfCommunityOrg(brandId!);
  if (communityBlocked) return communityBlocked;

  try {
    const setupIntent = await createBrandFundingSetupIntent(brandId);
    return NextResponse.json({
      setupIntentId: setupIntent.id,
      clientSecret: setupIntent.client_secret,
    });
  } catch (err) {
    // Surface the real cause (e.g. a Stripe activation error like ACH Direct
    // Debit / Financial Connections not enabled on the platform account) so the
    // brand sees an actionable message instead of the generic client fallback.
    // Mirrors the /confirm route's error handling.
    console.error("[connect-funding] setup-intent create failed:", err);
    return NextResponse.json(
      {
        error:
          err instanceof Error
            ? err.message
            : "Could not start bank connection",
      },
      { status: 400 },
    );
  }
}
