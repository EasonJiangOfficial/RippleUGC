/**
 * PATCH /api/brand/payout-method
 *
 * Persist the brand's chosen creator-payout RAIL (`User.brandPayoutMethod`):
 *   STRIPE_CONNECT — brand's connected bank auto-debited at close (brand covers fees).
 *   WISE           — automatic batch payout at close from the brand's own Wise balance.
 *
 * Guards (money-config seam):
 *  - requireBrandSession — a brand session; the write targets the SESSION's brandId,
 *    so brand A can never set brand B (session-scoped, no id in the body).
 *  - guardAdminImpersonation — an admin acting-AS a brand must not change its payout
 *    rail (same posture as closing a cycle / previewing its debit).
 *  - blockIfCommunityOrg — community orgs are metrics-only, no payouts.
 *  - zod enum validation — only the two known rails are accepted (400 otherwise).
 *  - server-side prerequisite — WISE is rejected 400 unless a CONNECTED Wise
 *    integration exists (the UI greys the option; the server ENFORCES it, so a
 *    crafted request can't select a rail the brand can't actually use).
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireBrandSession } from "@/lib/brand-auth";
import { guardAdminImpersonation } from "@/lib/admin/impersonation";
import { blockIfCommunityOrg } from "@/lib/community";
import { brandHasUsableConnectFundingSource } from "@/lib/stripe/connect-funding";
import { prisma } from "@/lib/prisma";

const bodySchema = z.object({
  method: z.enum(["STRIPE_CONNECT", "WISE"]),
});

/**
 * GET — the brand's current payout rail + the prerequisite flags the payments-page
 * "Payout method" card uses to grey each option (WISE needs a CONNECTED Wise
 * integration; STRIPE_CONNECT needs a usable ACTIVE funding source).
 */
export async function GET(): Promise<NextResponse> {
  const { brandId, error } = await requireBrandSession();
  if (error) return error;

  const [brand, wiseIntegration, hasActiveConnectFunding] = await Promise.all([
    prisma.user.findUnique({
      where: { id: brandId! },
      select: { brandPayoutMethod: true },
    }),
    prisma.paymentIntegration.findFirst({
      where: { brandId: brandId!, provider: "WISE", status: "CONNECTED" },
      select: { id: true },
    }),
    brandHasUsableConnectFundingSource(brandId!),
  ]);

  return NextResponse.json({
    method: brand?.brandPayoutMethod ?? "STRIPE_CONNECT",
    hasConnectedWise: wiseIntegration !== null,
    hasActiveConnectFunding,
  });
}

export async function PATCH(req: NextRequest): Promise<NextResponse> {
  const { brandId, error } = await requireBrandSession();
  if (error) return error;

  // Act-as must not change a brand's payout rail.
  const guarded = await guardAdminImpersonation();
  if (guarded) return guarded;

  // COMMUNITY orgs are metrics-only — no payout configuration.
  const communityBlocked = await blockIfCommunityOrg(brandId!);
  if (communityBlocked) return communityBlocked;

  let json: unknown;
  try {
    json = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const parsed = bodySchema.safeParse(json);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "method must be STRIPE_CONNECT or WISE" },
      { status: 400 },
    );
  }
  const { method } = parsed.data;

  // Server-side prerequisite: WISE requires a CONNECTED Wise integration. Status is
  // re-checked live (a soft-disconnect keeps creds but flips status → DISCONNECTED),
  // so a stale/greyed UI can't set a rail the brand can't use.
  if (method === "WISE") {
    const integration = await prisma.paymentIntegration.findFirst({
      where: { brandId: brandId!, provider: "WISE", status: "CONNECTED" },
      select: { id: true },
    });
    if (!integration) {
      return NextResponse.json(
        { error: "Connect Wise before choosing it as your payout method" },
        { status: 400 },
      );
    }
  }

  await prisma.user.update({
    where: { id: brandId! },
    data: { brandPayoutMethod: method },
  });

  return NextResponse.json({ ok: true, method });
}
