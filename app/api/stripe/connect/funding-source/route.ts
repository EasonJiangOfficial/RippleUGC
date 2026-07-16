import { NextResponse } from "next/server";
import { getStripeConnectEnabled } from "@/lib/site-settings";
import { requireBrandSession } from "@/lib/brand-auth";
import { guardAdminImpersonation } from "@/lib/admin/impersonation";
import { blockIfCommunityOrg } from "@/lib/community";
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

  const { brandId, teamRole, error } = await requireBrandSession();
  if (error) return error;

  // Codex G13(c): detaching the ACH bank is a money-config mutation — OWNER-only
  // (VA seats must not) + community-org block, mirroring payout-method.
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
