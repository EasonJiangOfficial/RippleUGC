import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { getStripeConnectEnabled } from "@/lib/site-settings";
import { requireBrandSession } from "@/lib/brand-auth";
import { guardAdminImpersonation } from "@/lib/admin/impersonation";
import { blockIfCommunityOrg } from "@/lib/community";
import { confirmBrandFundingSetupIntent } from "@/lib/stripe/connect-funding";

const bodySchema = z.object({
  setupIntentId: z.string().min(1),
});

function notFound() {
  return NextResponse.json({ error: "Not found" }, { status: 404 });
}

function requestIp(req: NextRequest): string | null {
  return (
    req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ||
    req.headers.get("x-real-ip") ||
    null
  );
}

export async function POST(req: NextRequest) {
  if (!(await getStripeConnectEnabled())) return notFound();

  const { brandId, teamRole, error } = await requireBrandSession();
  if (error) return error;

  // Codex G13(c): confirming the ACH mandate persists a debitable bank —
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

  const parsed = bodySchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid request body" }, { status: 400 });
  }

  try {
    const source = await confirmBrandFundingSetupIntent({
      brandId,
      setupIntentId: parsed.data.setupIntentId,
      mandateAcceptedIp: requestIp(req),
    });
    return NextResponse.json(source);
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Failed to confirm funding source" },
      { status: 400 },
    );
  }
}
